import os
import threading
from pathlib import Path
from uuid import uuid4

import httpx
import psycopg
import pytest
from fastapi.testclient import TestClient

from rentcheck_tours.api import create_app
from rentcheck_tours.config import ASSET_BUCKET, SOURCE_BUCKET, Settings
from rentcheck_tours.database import TourDatabase
from rentcheck_tours.storage import Supabase
from rentcheck_tours.worker import process_claim

from test_worker import fixture_glb

ROOT = Path(__file__).resolve().parents[3]
OWNER, OTHER = uuid4(), uuid4()
AUTH = {"Authorization": "Bearer owner-token"}
OTHER_AUTH = {"Authorization": "Bearer other-token"}
SOURCE = b"fixture-video"
OBJECTS: dict[tuple[str, str], bytes] = {}


def respond(request: httpx.Request) -> httpx.Response:
    if request.url.path == "/auth/v1/user":
        user = {"Bearer owner-token": OWNER, "Bearer other-token": OTHER}.get(request.headers["Authorization"])
        return httpx.Response(200, json={"id": str(user)}) if user else httpx.Response(401)
    location = request.url.path.removeprefix("/storage/v1/")
    if location.startswith("object/upload/sign/"):
        assert request.headers["x-upsert"] == "false"
        return httpx.Response(200, json={"url": "/" + location + "?token=test-token"})
    verb = request.method
    key = location.removeprefix("object/")
    if key.startswith("info/"):
        bucket, name = key.removeprefix("info/").split("/", 1)
        value = OBJECTS.get((bucket, name))
        return (httpx.Response(200, json={"size": len(value)}) if value is not None
                else httpx.Response(400, json={"statusCode": "404", "error": "not_found", "code": "NoSuchKey"}))
    if key.startswith("sign/"):
        bucket, name = key.removeprefix("sign/").split("/", 1)
        assert bucket == ASSET_BUCKET
        return (httpx.Response(200, json={"signedURL": f"/object/sign/{bucket}/{name}?token=test-token"})
                if (bucket, name) in OBJECTS else httpx.Response(404))
    if verb == "DELETE":
        import json

        for name in json.loads(request.read())["prefixes"]:
            OBJECTS.pop((key, name), None)
        return httpx.Response(200, json=[])
    bucket, name = key.split("/", 1)
    if verb == "POST":
        assert (bucket, name) not in OBJECTS
        OBJECTS[bucket, name] = request.read()
        return httpx.Response(200)
    if verb == "GET":
        value = OBJECTS.get((bucket, name))
        return httpx.Response(200, content=value) if value is not None else httpx.Response(404)
    raise AssertionError(f"Unexpected test Storage operation: {verb} {location}")


@pytest.fixture(scope="module")
def services():
    url = os.environ.get("TOUR_TEST_DATABASE_URL")
    if not url:
        pytest.skip("Set TOUR_TEST_DATABASE_URL to run against a disposable Postgres database.")
    with psycopg.connect(url, autocommit=True) as connection:
        assert connection.execute("select current_database()").fetchone()[0] == "rentcheck_tour_test"
        assert not connection.execute("select to_regclass('public.rentcheck_listings')").fetchone()[0]
        connection.execute("""
            create role anon;
            create role authenticated;
            create schema auth;
            create table auth.users (id uuid primary key);
            create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
            create function auth.jwt() returns jsonb language sql as $$ select '{}'::jsonb $$;
            create schema storage;
            create table storage.buckets (id text primary key, name text, public boolean,
                file_size_limit bigint, allowed_mime_types text[]);
            create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
            create function storage.foldername(text) returns text[] language sql as $$
                select string_to_array($1, '/')
            $$;
            alter table storage.objects enable row level security;
            grant all on storage.objects to anon, authenticated;
        """)
        for migration in sorted((ROOT / "supabase/migrations").glob("*.sql")):
            connection.execute(migration.read_text())
        connection.execute("insert into auth.users (id) values (%s), (%s)", (OWNER, OTHER))
    settings = Settings(
        database_url=url, supabase_url="https://example.invalid", service_role_key="test-key",
        resumable_endpoint="https://example.invalid/storage/v1/upload/resumable/sign",
        cors_origins=("http://localhost:5173",), reconstruct_command="rentcheck-tour-stub",
    )
    db = TourDatabase(url)
    storage = Supabase(settings, transport=httpx.MockTransport(respond))
    db.pool.open(wait=True)
    with TestClient(create_app(settings, database=db, storage=storage)) as api:
        yield settings, db, storage, api
    db.pool.close()
    storage.client.close()


@pytest.fixture
def listing(services):
    _, database, _, _ = services
    identifier = uuid4()
    with database.connect() as connection:
        connection.execute("""
            insert into public.rentcheck_listings
                (id, owner_id, title, description, address, city, state, price, beds, baths,
                    sqft, listing_type, available_from, images, host_name)
            values (%s, %s, 'Sunny apartment', 'A comfortable and spacious apartment with sunlight',
                '42 Maple Street', 'New Brunswick', 'NJ', 1800, 1, 1, 780, 'Lease',
                '2026-12-01', array['https://example.invalid/photo.jpg'], 'Alex')
        """, (identifier, OWNER))
    try:
        yield identifier
    finally:
        with database.connect() as connection:
            connection.execute("delete from public.rentcheck_listings where id = %s", (identifier,))


def start(api: TestClient, listing, *, upload: bool = True) -> tuple[str, dict]:
    prefix = f"/api/v1/listings/{listing}"
    body = {"clientUploadId": str(uuid4()), "contentType": "video/mp4", "fileSize": len(SOURCE)}
    response = api.post(prefix + "/tour-jobs", json=body, headers=AUTH)
    assert response.status_code == 200, response.text
    job_id = response.json()["job"]["id"]
    assert api.post(prefix + "/tour-jobs", json=body, headers=AUTH).json()["job"]["id"] == job_id
    body["clientUploadId"] = str(uuid4())
    assert api.post(prefix + "/tour-jobs", json=body, headers=AUTH).status_code == 409
    ticket = response.json()["upload"]
    if upload:
        OBJECTS[SOURCE_BUCKET, ticket["objectPath"]] = SOURCE
    return f"{prefix}/tour-jobs/{job_id}", response.json()


def test_owner_upload_preview_publication_replacement_and_delete(services, listing, tmp_path, monkeypatch):
    settings, db, storage, api = services
    monkeypatch.setenv("TOUR_STUB_GLB_PATH", str(fixture_glb(tmp_path / "fixture.glb")))
    prefix = f"/api/v1/listings/{listing}"
    assert api.get(prefix + "/tour").status_code == 404
    assert api.get(prefix + "/tour-jobs").status_code == 401
    assert api.get(prefix + "/tour-jobs", headers=OTHER_AUTH).status_code == 404
    job_url, created = start(api, listing, upload=False)
    assert api.post(job_url + "/complete", headers=AUTH).status_code == 409
    OBJECTS[SOURCE_BUCKET, created["upload"]["objectPath"]] = SOURCE
    assert api.post(job_url + "/complete", headers=OTHER_AUTH).status_code == 404
    for _ in range(2):
        assert api.post(job_url + "/complete", headers=AUTH).json()["job"]["status"] == "queued"
    claim = db.claim()
    process_claim(settings, db, storage, claim, threading.Event())
    preview = api.get(job_url + "/preview", headers=AUTH)
    assert preview.status_code == 200, preview.text
    assert "no-store" in preview.headers["Cache-Control"]
    revision = preview.json()["revisionId"]
    assert api.get(job_url + "/preview", headers=OTHER_AUTH).status_code == 404
    assert api.get(prefix + "/tour").status_code == 404
    assert api.put(prefix + "/tour", json={"jobId": revision}, headers=AUTH).status_code == 200
    assert api.get(prefix + "/tour").json()["revisionId"] == revision
    replacement, _ = start(api, listing)
    assert api.post(replacement + "/complete", headers=AUTH).status_code == 200
    process_claim(settings, db, storage, db.claim(), threading.Event())
    assert api.get(prefix + "/tour").json()["revisionId"] == revision
    new_revision = api.get(replacement + "/preview", headers=AUTH).json()["revisionId"]
    assert api.put(prefix + "/tour", json={"jobId": new_revision}, headers=AUTH).status_code == 200
    assert api.get(prefix + "/tour").json()["revisionId"] == new_revision
    with db.connect() as connection:
        connection.execute("update public.rentcheck_listings set status = 'rented' where id = %s", (listing,))
    assert api.get(prefix + "/tour").status_code == 404
    assert api.get(replacement + "/preview", headers=AUTH).status_code == 200
    assert api.delete(prefix + "/tour", headers=OTHER_AUTH).status_code == 404
    assert api.delete(prefix + "/tour", headers=AUTH).status_code == 204
    with db.connect() as connection:
        connection.execute("update public.rentcheck_listings set status = 'published' where id = %s", (listing,))
    assert api.get(prefix + "/tour").status_code == 404
    assert api.put(prefix + "/tour", json={"jobId": new_revision}, headers=AUTH).status_code == 200
    with db.connect() as connection:
        connection.execute("delete from public.rentcheck_listings where id = %s", (listing,))
    assert api.get(prefix + "/tour").status_code == 404
    assert api.get(replacement + "/preview", headers=AUTH).status_code == 404
    while True:
        with db.cleanup() as target:
            if not target:
                break
            storage.delete_object(*target)
    assert all(not path.startswith(f"{listing}/") for bucket, path in OBJECTS if bucket == ASSET_BUCKET)


def test_cancel_and_reclaim_are_fenced(services, listing):
    _, db, _, api = services
    job_url, _ = start(api, listing, upload=False)
    assert api.post(job_url + "/cancel", headers=OTHER_AUTH).status_code == 404
    for _ in range(2):
        canceled = api.post(job_url + "/cancel", headers=AUTH)
        assert canceled.json()["job"]["errorCode"] == "upload_canceled"
    assert api.post(job_url + "/complete", headers=AUTH).status_code == 409

    job_url, _ = start(api, listing)
    assert api.post(job_url + "/complete", headers=AUTH).status_code == 200
    first = db.claim()
    assert first and db.claim() is None
    with db.connect() as connection:
        connection.execute(
            "update public.rentcheck_tour_jobs set lease_until = now() - interval '1 second' where id = %s",
            (first.id,),
        )
    retry = db.claim()
    assert retry.id == first.id and retry.token != first.token and retry.attempt == 2
    assert not db.heartbeat(first, "exporting_glb")
    assert not db.finish(first, None)
    assert db.finish(retry, "worker_unavailable", retry=True)
    assert db.claim() is None
    failed = api.post(job_url + "/complete", headers=AUTH)
    assert failed.json()["job"]["errorCode"] == "worker_unavailable"
    assert api.get(job_url + "/preview", headers=AUTH).status_code == 409
