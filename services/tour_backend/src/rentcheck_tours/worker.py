import json
import logging
import os
import signal
import struct
import subprocess
import tempfile
import threading
import time
from pathlib import Path

import httpx
from psycopg import Error as PostgresError
from psycopg_pool import PoolTimeout

from .config import MAX_BYTES, Settings, TourError
from .database import Claim, TourDatabase
from .storage import Supabase

log = logging.getLogger(__name__)
TIMEOUT = 30 * 60
HEARTBEAT_SECONDS = 20
WORKER_STAGES = {"normalizing", "extracting_frames", "estimating_cameras", "building_mesh", "exporting_glb"}
WORKER_ERRORS = {"invalid_video", "insufficient_overlap", "invalid_artifact", "processing_timeout",
                 "worker_unavailable", "reconstruction_failed"}
TRANSIENT_ERRORS = {"worker_unavailable", "processing_timeout", "storage_unavailable"}
CHILD_ENV = {
    "PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "LD_LIBRARY_PATH", "CUDA_VISIBLE_DEVICES",
    "NVIDIA_VISIBLE_DEVICES", "NVIDIA_DRIVER_CAPABILITIES", "TOUR_STUB_GLB_PATH", "QT_QPA_PLATFORM",
    "RENTCHECK_RECONSTRUCTION_BACKEND",
}


class LeaseLost(Exception):
    pass


def validate_artifacts(folder: Path) -> tuple[Path, Path]:
    glb, manifest = folder / "tour.glb", folder / "tour.json"
    try:
        if glb.is_symlink() or manifest.is_symlink() or manifest.stat().st_size > 1024 * 1024:
            raise ValueError
        size = glb.stat().st_size
        if size < 20 or size > MAX_BYTES:
            raise ValueError
        with glb.open("rb") as file:
            magic, version, length, json_size, chunk_type = struct.unpack("<4sIII4s", file.read(20))
            if (magic, version, length, chunk_type) != (b"glTF", 2, size, b"JSON"):
                raise ValueError
            if json_size < 4 or json_size % 4 or json_size > size - 28:
                raise ValueError
            model = json.loads(file.read(json_size))
            binary_size, binary_type = struct.unpack("<I4s", file.read(8))
        if binary_type != b"BIN\x00" or binary_size % 4 or 28 + json_size + binary_size != size:
            raise ValueError
        buffers = model.get("buffers", [])
        images = model.get("images", [])
        if not model.get("meshes") or not model.get("textures") or not images or len(buffers) != 1:
            raise ValueError
        if any("uri" in resource for resource in buffers + images):
            raise ValueError
        if not binary_size - 3 <= buffers[0].get("byteLength", 0) <= binary_size:
            raise ValueError
        if any(not isinstance(image.get("bufferView"), int) for image in images):
            raise ValueError
        document = json.loads(manifest.read_text(encoding="utf-8"))
        if type(document.get("schemaVersion")) is not int or document["schemaVersion"] != 1:
            raise ValueError
        if document.get("assetKind") != "textured_mesh" or document.get("scale") != "unverified":
            raise ValueError
        if not isinstance(document.get("metrics"), dict):
            raise ValueError
    except (OSError, ValueError, TypeError, KeyError, AttributeError, struct.error) as error:
        raise TourError(422, "invalid_artifact") from error
    return glb, manifest


def _child_error(path: Path) -> str:
    with path.open("rb") as output:
        output.seek(max(0, path.stat().st_size - 4096))
        for line in reversed(output.read().splitlines()):
            try:
                code = json.loads(line).get("code")
                if isinstance(code, str) and code in WORKER_ERRORS:
                    return code
            except (ValueError, AttributeError):
                continue
    return "reconstruction_failed"


def _terminate(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
        process.wait(timeout=2)
    except ProcessLookupError:
        process.wait()
    except subprocess.TimeoutExpired:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait()


def _assert_lease(db: TourDatabase, claim: Claim, stage: str, stop: threading.Event,
                  deadline: float) -> None:
    if stop.is_set():
        raise TourError(503, "worker_unavailable")
    if time.monotonic() >= deadline:
        raise TourError(503, "processing_timeout")
    if not db.heartbeat(claim, stage):
        raise LeaseLost


def run_reconstruction(command: str, video: Path, output: Path, db: TourDatabase, claim: Claim,
                       stop: threading.Event, deadline: float) -> None:
    stdout_path = video.parent / "reconstruction.stdout"
    stderr_path = video.parent / "reconstruction.stderr"
    stage = "reconstructing"
    _assert_lease(db, claim, stage, stop, deadline)
    now = time.monotonic()
    next_heartbeat = now + HEARTBEAT_SECONDS
    stage_time = now
    with stdout_path.open("wb") as stdout, stderr_path.open("wb") as stderr, stdout_path.open("rb") as events:
        try:
            environment = {key: value for key, value in os.environ.items() if key in CHILD_ENV}
            environment.setdefault("QT_QPA_PLATFORM", "offscreen")
            process = subprocess.Popen(
                [command, str(video), str(output)], stdout=stdout, stderr=stderr,
                cwd=video.parent, start_new_session=True, stdin=subprocess.DEVNULL,
                env=environment,
            )
        except OSError as error:
            raise TourError(503, "worker_unavailable") from error
        try:
            while process.poll() is None:
                if stop.wait(0.5):
                    raise TourError(503, "worker_unavailable")
                now = time.monotonic()
                if now >= deadline:
                    raise TourError(503, "processing_timeout")
                previous = stage
                for _ in range(25):
                    position = events.tell()
                    line = events.readline(4096)
                    if not line.endswith(b"\n"):
                        if len(line) < 4096:
                            events.seek(position)
                        break
                    try:
                        update = json.loads(line).get("stage")
                        if isinstance(update, str) and update in WORKER_STAGES:
                            stage = update
                    except (ValueError, AttributeError):
                        continue
                if stage != previous:
                    log.info("tour_job=%s stage=%s seconds=%.1f", claim.id, previous, now - stage_time)
                    stage_time = now
                if now >= next_heartbeat or stage != previous:
                    _assert_lease(db, claim, stage, stop, deadline)
                    next_heartbeat = now + HEARTBEAT_SECONDS
        finally:
            _terminate(process)
    if process.returncode:
        raise TourError(422, _child_error(stderr_path))
    log.info("tour_job=%s stage=%s seconds=%.1f", claim.id, stage, time.monotonic() - stage_time)


def process_claim(settings: Settings, db: TourDatabase, storage: Supabase, claim: Claim,
                  stop: threading.Event) -> None:
    started = time.monotonic()
    deadline = started + TIMEOUT
    error_code = None
    try:
        with tempfile.TemporaryDirectory(prefix="rentcheck-tour-") as temporary:
            folder = Path(temporary)
            video = folder / Path(claim.source_path).name
            output = folder / "result"
            storage.download_source(claim.source_path, video, claim.file_size)
            run_reconstruction(settings.reconstruct_command, video, output, db, claim, stop, deadline)
            glb, manifest = validate_artifacts(output)
            for path, local, content_type in zip(
                    claim.artifact_paths, (glb, manifest), ("model/gltf-binary", "application/json"), strict=True):
                _assert_lease(db, claim, "uploading_artifacts", stop, deadline)
                storage.upload_asset(path, local, content_type)
            _assert_lease(db, claim, "uploading_artifacts", stop, deadline)
    except LeaseLost:
        log.warning("tour_job=%s attempt=%s lease_lost", claim.id, claim.attempt)
        return
    except TourError as error:
        error_code = error.code
    except httpx.HTTPError:
        error_code = "storage_unavailable"
    except OSError:
        error_code = "worker_unavailable"

    saved = db.finish(claim, error_code, retry=error_code in TRANSIENT_ERRORS)
    log.info("tour_job=%s attempt=%s seconds=%.1f committed=%s result=%s",
             claim.id, claim.attempt, time.monotonic() - started, saved, error_code or "ready")


def run(settings: Settings, stop: threading.Event) -> None:
    db = TourDatabase(settings.database_url)
    storage = Supabase(settings)
    db.pool.open()
    try:
        while not stop.is_set():
            try:
                for _ in range(5):
                    try:
                        with db.cleanup() as target:
                            if not target:
                                break
                            storage.delete_object(*target)
                    except httpx.HTTPError:
                        log.warning("Tour cleanup Storage request failed")
                        break
                claim = db.claim()
                if claim:
                    process_claim(settings, db, storage, claim, stop)
                else:
                    stop.wait(2)
            except (PostgresError, PoolTimeout) as error:
                log.warning("Tour database request failed (%s)", type(error).__name__)
                stop.wait(5)
    finally:
        db.pool.close()
        storage.client.close()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    # Signed URLs and service credentials should never appear in transport logs.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    stop = threading.Event()

    def stop_worker(_signal, _frame):
        stop.set()

    signal.signal(signal.SIGINT, stop_worker)
    signal.signal(signal.SIGTERM, stop_worker)
    run(Settings.from_env(), stop)
