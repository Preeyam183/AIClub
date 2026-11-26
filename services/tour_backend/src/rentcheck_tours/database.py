from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from uuid import UUID, uuid4

from psycopg import Connection
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from .config import ASSET_BUCKET, SOURCE_BUCKET, TourError

ACTIVE_STATES = ("awaiting_upload", "queued", "processing")


@dataclass(frozen=True)
class Claim:
    id: UUID
    listing_id: UUID
    source_path: str
    token: UUID
    attempt: int
    file_size: int

    @property
    def artifact_paths(self) -> tuple[str, str]:
        prefix = f"{self.listing_id}/{self.id}/{self.token}"
        return f"{prefix}/tour.glb", f"{prefix}/tour.json"


def _owned(db: Connection, listing: UUID, owner: UUID, *, lock: bool = False) -> None:
    sql = "select id from public.rentcheck_listings where id = %s and owner_id = %s"
    if lock:
        sql += " for update"
    if not db.execute(sql, (listing, owner)).fetchone():
        raise TourError(404, "not_found")


def _job(db: Connection, listing: UUID, job: UUID) -> dict:
    row = db.execute(
        "select * from public.rentcheck_tour_jobs where listing_id = %s and id = %s",
        (listing, job),
    ).fetchone()
    if not row:
        raise TourError(404, "not_found")
    return row


def _schedule_source_cleanup(db: Connection, job: UUID) -> None:
    # A signed TUS session can remain valid after the upload ticket expires.
    # Keep the immutable object until any session started by that ticket has expired.
    db.execute(
        """
        insert into public.rentcheck_tour_cleanup (bucket, object_path, due_at)
        select %s, source_path, greatest(now(), created_at + interval '30 hours')
        from public.rentcheck_tour_jobs where id = %s
        on conflict (bucket, object_path) do nothing
        """,
        (SOURCE_BUCKET, job),
    )


def _expire_uploads(db: Connection, listing: UUID | None = None) -> None:
    sql = """
        update public.rentcheck_tour_jobs
        set state = 'failed', stage = null, error_code = 'upload_expired', updated_at = now()
        where state = 'awaiting_upload' and created_at <= now() - interval '2 hours'
    """
    result = db.execute(sql + (" and listing_id = %s" if listing else "") + " returning id",
                        (listing,) if listing else ())
    for row in result:
        _schedule_source_cleanup(db, row["id"])


def _queue_assets(db: Connection, paths: tuple[str, str], *, delay_seconds: int = 0) -> None:
    for path in paths:
        db.execute(
            """
            insert into public.rentcheck_tour_cleanup (bucket, object_path, due_at)
            values (%s, %s, now() + %s * interval '1 second')
            on conflict (bucket, object_path) do nothing
            """,
            (ASSET_BUCKET, path, delay_seconds),
        )


def _retire_assets(db: Connection, listing: UUID) -> None:
    # Keep the most recent preview and the current public revision.
    rows = db.execute(
        """
        select id, glb_path, manifest_path from public.rentcheck_tour_jobs
        where listing_id = %s and glb_path is not null
        order by created_at desc, id desc
        """,
        (listing,),
    ).fetchall()
    published = db.execute(
        "select job_id from public.rentcheck_published_tours where listing_id = %s", (listing,)
    ).fetchone()
    for row in rows[1:]:
        if published and row["id"] == published["job_id"]:
            continue
        _queue_assets(db, (row["glb_path"], row["manifest_path"]))
        db.execute(
            "update public.rentcheck_tour_jobs set glb_path = null, manifest_path = null where id = %s",
            (row["id"],),
        )


class TourDatabase:
    def __init__(self, url: str):
        self.pool = ConnectionPool(url, min_size=1, max_size=5, open=False,
                                   kwargs={"row_factory": dict_row, "connect_timeout": 5})

    @contextmanager
    def connect(self) -> Iterator[Connection]:
        with self.pool.connection(timeout=5) as connection:
            yield connection

    def allocate(self, listing: UUID, owner: UUID, upload_id: UUID, content_type: str,
                 file_size: int) -> dict:
        with self.connect() as db:
            _owned(db, listing, owner, lock=True)
            _expire_uploads(db, listing)
            previous = db.execute(
                """
                select *, created_at > now() - interval '2 hours' as upload_open
                from public.rentcheck_tour_jobs where listing_id = %s and client_upload_id = %s
                """,
                (listing, upload_id),
            ).fetchone()
            if previous:
                if previous["file_size"] != file_size or previous["content_type"] != content_type:
                    raise TourError(409, "upload_id_conflict")
                if previous["state"] != "awaiting_upload" or not previous["upload_open"]:
                    raise TourError(409, "upload_closed")
                return previous
            active = db.execute(
                "select id from public.rentcheck_tour_jobs where listing_id = %s and state = any(%s)",
                (listing, list(ACTIVE_STATES)),
            ).fetchone()
            if active:
                raise TourError(409, "job_active")
            job = uuid4()
            extension = "mp4" if content_type == "video/mp4" else "mov"
            return db.execute(
                """
                insert into public.rentcheck_tour_jobs
                    (id, listing_id, client_upload_id, content_type, file_size, source_path, state, stage)
                values (%s, %s, %s, %s, %s, %s, 'awaiting_upload', 'uploading')
                returning *
                """,
                (job, listing, upload_id, content_type, file_size, f"{listing}/{job}/source.{extension}"),
            ).fetchone()

    def status(self, listing: UUID, owner: UUID) -> tuple[dict | None, UUID | None]:
        with self.connect() as db:
            _owned(db, listing, owner, lock=True)
            _expire_uploads(db, listing)
            job = db.execute(
                """
                select * from public.rentcheck_tour_jobs
                where listing_id = %s order by created_at desc, id desc limit 1
                """,
                (listing,),
            ).fetchone()
            published = db.execute(
                "select job_id from public.rentcheck_published_tours where listing_id = %s", (listing,)
            ).fetchone()
            return job, published["job_id"] if published else None

    def owner_job(self, listing: UUID, owner: UUID, job: UUID) -> dict:
        with self.connect() as db:
            _owned(db, listing, owner)
            return _job(db, listing, job)

    def complete(self, listing: UUID, owner: UUID, job: UUID) -> dict:
        with self.connect() as db:
            _owned(db, listing, owner, lock=True)
            existing = _job(db, listing, job)
            if existing["state"] == "queued" or existing["attempt"] > 0:
                return existing
            updated = db.execute(
                """
                update public.rentcheck_tour_jobs
                set state = 'queued', stage = 'queued', updated_at = now()
                where id = %s and state = 'awaiting_upload' and created_at > now() - interval '2 hours'
                returning *
                """,
                (job,),
            ).fetchone()
            if not updated:
                raise TourError(409, "upload_closed")
            return updated

    def cancel(self, listing: UUID, owner: UUID, job: UUID) -> dict:
        with self.connect() as db:
            _owned(db, listing, owner, lock=True)
            existing = _job(db, listing, job)
            if existing["error_code"] == "upload_canceled":
                return existing
            updated = db.execute(
                """
                update public.rentcheck_tour_jobs
                set state = 'failed', stage = null, error_code = 'upload_canceled', updated_at = now()
                where id = %s and state = 'awaiting_upload' returning *
                """, (job,),
            ).fetchone()
            if not updated:
                raise TourError(409, "upload_closed")
            _schedule_source_cleanup(db, job)
            return updated

    def publish(self, listing: UUID, owner: UUID, job: UUID) -> dict:
        with self.connect() as db:
            _owned(db, listing, owner, lock=True)
            row = _job(db, listing, job)
            if row["state"] != "ready" or not row["glb_path"]:
                raise TourError(409, "tour_not_ready")
            db.execute(
                """
                insert into public.rentcheck_published_tours (listing_id, job_id) values (%s, %s)
                on conflict (listing_id) do update set job_id = excluded.job_id
                """,
                (listing, job),
            )
            _retire_assets(db, listing)
            return row

    def unpublish(self, listing: UUID, owner: UUID) -> None:
        with self.connect() as db:
            _owned(db, listing, owner, lock=True)
            db.execute("delete from public.rentcheck_published_tours where listing_id = %s", (listing,))
            _retire_assets(db, listing)

    def published(self, listing: UUID) -> dict:
        with self.connect() as db:
            job = db.execute(
                """
                select job.id, job.glb_path from public.rentcheck_published_tours as tour
                join public.rentcheck_listings as listing on listing.id = tour.listing_id
                join public.rentcheck_tour_jobs as job on job.id = tour.job_id
                where listing.id = %s and listing.status = 'published'
                    and job.state = 'ready' and job.glb_path is not null
                """,
                (listing,),
            ).fetchone()
            if not job:
                raise TourError(404, "not_found")
            return job

    def claim(self) -> Claim | None:
        with self.connect() as db:
            _expire_uploads(db)
            abandoned = db.execute(
                """
                update public.rentcheck_tour_jobs set state = 'failed', stage = null,
                    error_code = 'worker_unavailable', lease_token = null, lease_until = null, updated_at = now()
                where state = 'processing' and attempt = 2 and lease_until <= now()
                returning id
                """
            )
            for row in abandoned:
                _schedule_source_cleanup(db, row["id"])
            token = uuid4()
            row = db.execute(
                """
                with next_job as (
                    select id from public.rentcheck_tour_jobs
                    where state = 'queued' or (state = 'processing' and lease_until <= now() and attempt < 2)
                    order by created_at, id for update skip locked limit 1
                )
                update public.rentcheck_tour_jobs as job set state = 'processing', stage = 'downloading',
                    attempt = attempt + 1, lease_token = %s, lease_until = now() + interval '2 minutes',
                    updated_at = now()
                from next_job where job.id = next_job.id
                returning job.id, job.listing_id, job.source_path, job.attempt, job.file_size
                """,
                (token,),
            ).fetchone()
            if not row:
                return None
            claim = Claim(token=token, **row)
            _queue_assets(db, claim.artifact_paths, delay_seconds=2400)
            return claim

    def heartbeat(self, claim: Claim, stage: str) -> bool:
        with self.connect() as db:
            return bool(db.execute(
                """
                update public.rentcheck_tour_jobs set stage = %s, lease_until = now() + interval '2 minutes',
                    updated_at = now()
                where id = %s and lease_token = %s and lease_until > now()
                """,
                (stage, claim.id, claim.token),
            ).rowcount)

    def finish(self, claim: Claim, error: str | None, *, retry: bool = False) -> bool:
        glb, manifest = claim.artifact_paths
        if not error:
            state, stage = "ready", "ready"
        elif retry and claim.attempt < 2:
            state, stage = "queued", "queued"
        else:
            state, stage = "failed", None
        with self.connect() as db:
            db.execute("select id from public.rentcheck_listings where id = %s for update", (claim.listing_id,))
            updated = db.execute(
                """
                update public.rentcheck_tour_jobs set state = %s, stage = %s, error_code = %s,
                    lease_token = null, lease_until = null, glb_path = %s, manifest_path = %s, updated_at = now()
                where id = %s and lease_token = %s and lease_until > now()
                """,
                (state, stage, error if state == "failed" else None,
                 glb if state == "ready" else None, manifest if state == "ready" else None, claim.id, claim.token),
            ).rowcount
            if not updated:
                return False
            if state == "ready":
                db.execute(
                    "delete from public.rentcheck_tour_cleanup where bucket = %s and object_path = any(%s)",
                    (ASSET_BUCKET, [glb, manifest]),
                )
                _retire_assets(db, claim.listing_id)
            if state in ("ready", "failed"):
                _schedule_source_cleanup(db, claim.id)
            return True

    @contextmanager
    def cleanup(self) -> Iterator[tuple[str, str] | None]:
        with self.connect() as db:
            entry = db.execute(
                """
                select bucket, object_path from public.rentcheck_tour_cleanup
                where due_at <= now() order by due_at for update skip locked limit 1
                """
            ).fetchone()
            if not entry:
                yield None
                return
            yield entry["bucket"], entry["object_path"]
            db.execute(
                "delete from public.rentcheck_tour_cleanup where bucket = %s and object_path = %s",
                (entry["bucket"], entry["object_path"]),
            )
