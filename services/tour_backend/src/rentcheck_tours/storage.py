from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

import httpx

from .config import ASSET_BUCKET, SIGNED_ASSET_SECONDS, SOURCE_BUCKET, Settings, TourError


def _object_missing(response: httpx.Response) -> bool:
    if response.status_code not in (400, 404):
        return False
    try:
        response.read()
        details = response.json()
    except ValueError:
        details = None
    code = details.get("code") if isinstance(details, dict) else None
    # Some Storage versions encode a missing key as HTTP 400 with NoSuchKey.
    # Other typed errors, such as NoSuchBucket, indicate a dependency problem.
    return code == "NoSuchKey" if code else response.status_code == 404


class Supabase:
    def __init__(self, settings: Settings, *, transport: httpx.BaseTransport | None = None):
        self.settings = settings
        self.storage_url = f"{settings.supabase_url}/storage/v1"
        self.client = httpx.Client(timeout=httpx.Timeout(20.0, connect=5.0), transport=transport)
        self.service_headers = {
            "apikey": settings.service_role_key,
            "Authorization": f"Bearer {settings.service_role_key}",
        }

    def user(self, access_token: str) -> UUID:
        response = self.client.get(
            f"{self.settings.supabase_url}/auth/v1/user",
            headers={**self.service_headers, "Authorization": f"Bearer {access_token}"},
        )
        if response.status_code in (400, 401, 403):
            raise TourError(401, "authentication_required")
        response.raise_for_status()
        try:
            return UUID(response.json()["id"])
        except (ValueError, TypeError, KeyError) as error:
            raise TourError(503, "auth_unavailable") from error

    def sign_upload(self, path: str) -> dict:
        response = self.client.post(
            f"{self.storage_url}/object/upload/sign/{SOURCE_BUCKET}/{path}",
            headers={**self.service_headers, "x-upsert": "false"},
            json={},
        )
        response.raise_for_status()
        try:
            token = parse_qs(urlsplit(response.json()["url"]).query)["token"][0]
        except (ValueError, TypeError, KeyError, IndexError) as error:
            raise TourError(503, "storage_unavailable") from error
        return {
            "endpoint": self.settings.resumable_endpoint,
            "bucket": SOURCE_BUCKET,
            "objectPath": path,
            "token": token,
        }

    def size(self, path: str) -> int | None:
        response = self.client.get(
            f"{self.storage_url}/object/info/{SOURCE_BUCKET}/{path}", headers=self.service_headers,
        )
        if _object_missing(response):
            return None
        response.raise_for_status()
        try:
            return int(response.json()["size"])
        except (ValueError, TypeError, KeyError) as error:
            raise TourError(503, "storage_unavailable") from error

    def sign_asset(self, path: str) -> str:
        response = self.client.post(
            f"{self.storage_url}/object/sign/{ASSET_BUCKET}/{path}",
            headers=self.service_headers,
            json={"expiresIn": SIGNED_ASSET_SECONDS},
        )
        if _object_missing(response):
            raise TourError(404, "not_found")
        response.raise_for_status()
        try:
            uri = response.json()["signedURL"]
            if not uri.startswith(f"/object/sign/{ASSET_BUCKET}/"):
                raise ValueError("Invalid signing response")
        except (ValueError, TypeError, AttributeError, KeyError) as error:
            raise TourError(503, "storage_unavailable") from error
        return f"{self.storage_url}{uri}"

    def download_source(self, path: str, target: Path, expected_size: int) -> None:
        with self.client.stream(
            "GET", f"{self.storage_url}/object/{SOURCE_BUCKET}/{path}", headers=self.service_headers,
        ) as response:
            if _object_missing(response):
                raise TourError(404, "source_missing")
            response.raise_for_status()
            size = 0
            with target.open("wb") as output:
                for chunk in response.iter_bytes(chunk_size=65536):
                    size += len(chunk)
                    if size > expected_size:
                        raise TourError(422, "invalid_video")
                    output.write(chunk)
            if size != expected_size:
                raise TourError(422, "invalid_video")

    def upload_asset(self, path: str, source: Path, content_type: str) -> None:
        with source.open("rb") as data:
            response = self.client.post(
                f"{self.storage_url}/object/{ASSET_BUCKET}/{path}",
                headers={
                    **self.service_headers,
                    "content-type": content_type,
                    "content-length": str(source.stat().st_size),
                    "cache-control": "max-age=0",
                    "x-upsert": "false",
                },
                content=data,
            )
        response.raise_for_status()

    def delete_object(self, bucket: str, path: str) -> None:
        response = self.client.request(
            "DELETE", f"{self.storage_url}/object/{bucket}",
            headers=self.service_headers, json={"prefixes": [path]},
        )
        if not _object_missing(response):
            response.raise_for_status()
