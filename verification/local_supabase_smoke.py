"""Verify the API and stub worker against a disposable local Supabase project."""

import argparse
import base64
from contextlib import contextmanager
import os
from pathlib import Path
import subprocess
import time
import tomllib
from urllib.parse import urljoin, urlsplit
from uuid import uuid4

import httpx

CHUNK_SIZE = 6 * 1024 * 1024
FRONTEND_ORIGIN = "http://localhost:5173"


def check(response, statuses):
    if response.status_code not in statuses:
        try:
            code = response.json().get("errorCode", "")
        except (AttributeError, ValueError):
            code = ""
        raise AssertionError(f"{response.request.method}: expected {statuses}, got {response.status_code} {code}")
    return response


def same_origin(url, origin):
    target, expected = urlsplit(url), urlsplit(origin)
    if (target.scheme, target.hostname, target.port) != (expected.scheme, expected.hostname, expected.port):
        raise ValueError("Received a URL outside the disposable Supabase project.")


def local_status(cli, project):
    config = tomllib.loads((project / "supabase" / "config.toml").read_text())
    if not config["project_id"].startswith("rentcheck-reliability-"):
        raise ValueError("Use a disposable project named rentcheck-reliability-<suffix>.")
    process = subprocess.run(
        [cli, "status", "--workdir", str(project), "--output", "env"],
        check=True, capture_output=True, text=True,
    )
    env = dict(line.split("=", 1) for line in process.stdout.splitlines() if "=" in line)
    status = {key: value.strip('"') for key, value in env.items()}
    for key, host in (("API_URL", urlsplit(status["API_URL"]).hostname),
                      ("DB_URL", urlsplit(status["DB_URL"]).hostname)):
        if host not in {"localhost", "127.0.0.1", "::1"}:
            raise ValueError(f"{key} must be local.")
    return status


@contextmanager
def service(executable, environment, log):
    with log.open("wb") as output:
        process = subprocess.Popen([str(executable)], env=environment, stdout=output, stderr=subprocess.STDOUT)
        try:
            yield
        finally:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def create_user(client, auth_root, status, email):
    password = str(uuid4())
    key = status["SERVICE_ROLE_KEY"]
    created = check(client.post(
        f"{auth_root}/admin/users",
        headers={"apikey": key, "Authorization": f"Bearer {key}"},
        json={"email": email, "password": password, "email_confirm": True},
    ), {200, 201}).json()
    access = check(client.post(
        f"{auth_root}/token", params={"grant_type": "password"},
        headers={"apikey": status["ANON_KEY"]},
        json={"email": email, "password": password},
    ), {200}).json()["access_token"]
    return created["id"], access


def create_listing(client, endpoint, owner_id, headers):
    listing_id = str(uuid4())
    check(client.post(endpoint, headers=headers, json={
        "id": listing_id, "owner_id": owner_id, "title": "Test room walkthrough",
        "description": "Synthetic listing for the local acceptance smoke test.",
        "address": "44 Test Lane", "city": "Test City", "state": "NJ",
        "price": 1500, "beds": 1, "baths": 1, "sqft": 500, "listing_type": "Rental",
        "available_from": "2026-11-26", "images": ["https://example.invalid/fixture.jpg"],
        "host_name": "Test Host",
    }), {201})
    return listing_id


def expect_cors(client, url, method, names):
    response = check(client.options(url, headers={
        "Origin": FRONTEND_ORIGIN,
        "Access-Control-Request-Method": method,
        "Access-Control-Request-Headers": ",".join(names),
    }), {200, 204})
    assert response.headers.get("Access-Control-Allow-Origin") in {"*", FRONTEND_ORIGIN}
    allowed = {name.strip() for name in response.headers.get("Access-Control-Allow-Headers", "").lower().split(",")}
    assert "*" in allowed or set(names) <= allowed, "Browser preflight did not permit the requested headers."


def upload_in_two_sessions(client, destination, origin):
    endpoint = destination["endpoint"]
    same_origin(endpoint, origin)
    expect_cors(client, endpoint, "POST", ("tus-resumable", "upload-length", "upload-metadata", "x-signature"))
    metadata = {
        "bucketName": destination["bucket"],
        "objectName": destination["objectPath"],
        "contentType": "video/mp4",
    }
    headers = {"Tus-Resumable": "1.0.0", "x-signature": destination["token"]}
    result = check(client.post(endpoint, headers={
        **headers,
        "Upload-Length": str(CHUNK_SIZE + 128),
        "Upload-Metadata": ",".join(
            key + " " + base64.b64encode(value.encode()).decode() for key, value in metadata.items()
        ),
    }), {201})
    upload_url = urljoin(endpoint, result.headers["Location"])
    same_origin(upload_url, origin)
    patch_headers = {**headers, "Content-Type": "application/offset+octet-stream"}
    first_chunk = check(client.patch(
        upload_url, headers={**patch_headers, "Upload-Offset": "0"}, content=b"a" * CHUNK_SIZE,
    ), {204})
    assert int(first_chunk.headers["Upload-Offset"]) == CHUNK_SIZE

    with httpx.Client(timeout=15.0) as resumed_client:
        position = check(resumed_client.head(upload_url, headers=headers), {200, 204}).headers["Upload-Offset"]
        assert int(position) == CHUNK_SIZE
        complete = check(resumed_client.patch(
            upload_url, headers={**patch_headers, "Upload-Offset": position}, content=b"b" * 128,
        ), {204})
        assert int(complete.headers["Upload-Offset"]) == CHUNK_SIZE + 128


def wait_until(predicate):
    started = time.monotonic()
    while time.monotonic() - started < 30:
        if predicate():
            return
        time.sleep(0.25)
    raise AssertionError("Timed out waiting for the local API or worker.")


def smoke(client, api, status, project, executables, environment, fixture):
    origin = status["API_URL"].rstrip("/")
    auth_url = f"{origin}/auth/v1"
    rest_url = f"{origin}/rest/v1/rentcheck_listings"
    test_id = uuid4().hex
    owner_id, token = create_user(client, auth_url, status, f"owner-{test_id}@example.test")
    renter_id, other_token = create_user(client, auth_url, status, f"renter-{test_id}@example.test")
    owner = {"Authorization": f"Bearer {token}"}
    renter = {"Authorization": f"Bearer {other_token}"}
    owner_rest = {**owner, "apikey": status["ANON_KEY"]}
    listing_id = create_listing(client, rest_url, owner_id, owner_rest)
    tour = f"{api}/api/v1/listings/{listing_id}/tour"
    jobs = f"{tour}-jobs"

    try:
        expect_cors(client, jobs, "POST", ("authorization", "content-type"))
        check(client.get(tour), {404})
        check(client.get(jobs), {401})
        check(client.get(jobs, headers=renter), {404})
        payload = {"clientUploadId": str(uuid4()), "contentType": "video/mp4", "fileSize": CHUNK_SIZE + 128}
        allocated = check(client.post(jobs, headers=owner, json=payload), {200}).json()
        job_id = allocated["job"]["id"]
        assert allocated["job"]["status"] == "awaiting_upload"
        assert check(client.post(jobs, headers=owner, json=payload), {200}).json()["job"]["id"] == job_id
        job = f"{jobs}/{job_id}"
        check(client.post(f"{job}/complete", headers=owner), {409})
        check(client.post(f"{job}/complete", headers=renter), {404})
        upload_in_two_sessions(client, allocated["upload"], origin)
        source_path = f'{allocated["upload"]["bucket"]}/{allocated["upload"]["objectPath"]}'
        check(client.get(f"{origin}/storage/v1/object/public/{source_path}"), {400, 403, 404})
        for _ in range(2):
            completed = check(client.post(f"{job}/complete", headers=owner), {200}).json()["job"]
            assert completed["status"] == "queued" and completed["id"] == job_id
        check(client.get(f"{job}/preview", headers=owner), {409})
        print("PASS owner-only allocation, real signed TUS resume, private source, and idempotent queue completion")

        with service(executables / "rentcheck-tour-worker", environment, project / "smoke-worker.log"):
            def ready():
                current = check(client.get(jobs, headers=owner), {200}).json()["job"]
                if current["status"] == "failed":
                    raise AssertionError(f"Worker failed: {current['errorCode']}")
                return current["status"] == "ready"

            wait_until(ready)
            check(client.get(tour), {404})
            check(client.get(f"{job}/preview", headers=renter), {404})
            preview = check(client.get(f"{job}/preview", headers=owner), {200}).json()
            same_origin(preview["glbUrl"], origin)
            signed_preview = check(client.get(preview["glbUrl"]), {200})
            assert signed_preview.content == fixture.read_bytes()
            check(client.put(tour, headers=renter, json={"jobId": job_id}), {404})
            assert check(client.put(tour, headers=owner, json={"jobId": job_id}), {200}).json()["revisionId"] == job_id
            visible = check(client.get(tour), {200})
            assert "no-store" in visible.headers["Cache-Control"]
            assert visible.json()["revisionId"] == job_id
            public_url = visible.json()["glbUrl"]
            same_origin(public_url, origin)
            public_asset = check(client.get(public_url, headers={"Origin": FRONTEND_ORIGIN}), {200})
            assert public_asset.headers.get("Access-Control-Allow-Origin") in {"*", FRONTEND_ORIGIN}
            assert public_asset.content == fixture.read_bytes()
            print("PASS worker download/upload, private preview, explicit publication, and anonymous signed GLB download")

            change = {"id": f"eq.{listing_id}"}
            check(client.patch(rest_url, headers=owner_rest, params=change, json={"status": "rented"}), {204})
            check(client.get(tour), {404})
            check(client.patch(rest_url, headers=owner_rest, params=change, json={"status": "published"}), {204})
            check(client.get(tour), {200})
            check(client.delete(tour, headers=owner), {204})
            check(client.get(tour), {404})
            check(client.put(tour, headers=owner, json={"jobId": job_id}), {200})
            check(client.delete(rest_url, headers=owner_rest, params=change), {204})
            check(client.get(tour), {404})
            check(client.get(jobs, headers=owner), {404})
            print("PASS rented, unpublished, and deleted listings stop issuing public links")
    finally:
        check(client.delete(rest_url, headers=owner_rest, params={"id": f"eq.{listing_id}"}), {204})
        key = status["SERVICE_ROLE_KEY"]
        for user_id in (owner_id, renter_id):
            check(client.delete(
                f"{auth_url}/admin/users/{user_id}",
                headers={"apikey": key, "Authorization": f"Bearer {key}"},
            ), {200, 204})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path, help="Disposable project with the marketplace and tour migrations")
    parser.add_argument("--supabase", default="supabase")
    parser.add_argument("--backend", type=Path, default=Path("../backend/services/tour_backend"))
    parser.add_argument("--fixture", type=Path, default=Path("../frontend/public/tours/maple-loft.glb"))
    parser.add_argument("--api-port", type=int, default=18080)
    args = parser.parse_args()
    project = args.project.resolve()
    status = local_status(args.supabase, project)
    executables = args.backend.resolve() / ".venv" / "bin"
    fixture = args.fixture.resolve()
    assert fixture.is_file(), "The worker needs a valid textured fixture."
    environment = {
        **os.environ,
        "SUPABASE_URL": status["API_URL"],
        "SUPABASE_SERVICE_ROLE_KEY": status["SERVICE_ROLE_KEY"],
        "SUPABASE_RESUMABLE_ENDPOINT": "",
        "TOUR_DATABASE_URL": status["DB_URL"],
        "TOUR_RECONSTRUCT_COMMAND": str(executables / "rentcheck-tour-stub"),
        "TOUR_STUB_GLB_PATH": str(fixture),
        "TOUR_PORT": str(args.api_port),
        "TOUR_CORS_ORIGINS": FRONTEND_ORIGIN,
    }
    api = f"http://127.0.0.1:{args.api_port}"
    with httpx.Client(timeout=15.0) as client:
        def online():
            try:
                return client.get(f"{api}/healthz").status_code == 200
            except httpx.ConnectError:
                return False

        assert not online(), "Choose an unused API port."
        with service(executables / "rentcheck-tour-api", environment, project / "smoke-api.log"):
            wait_until(online)
            smoke(client, api, status, project, executables, environment, fixture)


if __name__ == "__main__":
    main()
