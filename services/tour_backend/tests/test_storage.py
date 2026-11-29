from pathlib import Path

import httpx
import pytest

from rentcheck_tours.config import Settings, TourError
from rentcheck_tours.storage import Supabase


def connect_storage(status: int, payload: dict | None = None) -> Supabase:
    def respond(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json=payload)

    settings = Settings("", "https://example.invalid", "test-key", "", (), "")
    return Supabase(settings, transport=httpx.MockTransport(respond))


@pytest.mark.parametrize(("status", "payload"), [
    (404, None),
    (400, {"statusCode": "404", "error": "not_found", "code": "NoSuchKey"}),
])
def test_missing_key_has_a_specific_outcome(status, payload, tmp_path: Path):
    storage = connect_storage(status, payload)
    with storage.client:
        assert storage.size("fixture.mp4") is None
        with pytest.raises(TourError, match="not_found"):
            storage.sign_asset("fixture.glb")
        with pytest.raises(TourError, match="source_missing"):
            storage.download_source("fixture.mp4", tmp_path / "fixture.mp4", 20)


@pytest.mark.parametrize(("status", "code"), [(400, "InvalidRequest"), (404, "NoSuchBucket")])
def test_other_storage_errors_are_still_raised(status, code):
    storage = connect_storage(status, {"code": code})
    with storage.client, pytest.raises(httpx.HTTPStatusError):
        storage.size("fixture.mp4")


def test_signed_resumable_endpoint_follows_supabase_url(monkeypatch):
    monkeypatch.setenv("TOUR_DATABASE_URL", "dbname=ignored")
    monkeypatch.setenv("SUPABASE_URL", "https://example.invalid/")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "test-key")
    monkeypatch.delenv("SUPABASE_RESUMABLE_ENDPOINT", raising=False)

    assert Settings.from_env().resumable_endpoint == "https://example.invalid/storage/v1/upload/resumable/sign"
    monkeypatch.setenv("SUPABASE_RESUMABLE_ENDPOINT", "https://direct.example.invalid/upload/resumable/sign")
    assert Settings.from_env().resumable_endpoint == "https://direct.example.invalid/upload/resumable/sign"
