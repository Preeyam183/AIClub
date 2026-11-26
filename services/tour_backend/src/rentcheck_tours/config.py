import os
from dataclasses import dataclass

SOURCE_BUCKET = "rentcheck-tour-sources"
ASSET_BUCKET = "rentcheck-tour-assets"
MAX_BYTES = 40 * 1024 * 1024
SIGNED_ASSET_SECONDS = 300


class TourError(Exception):
    def __init__(self, status: int, code: str):
        super().__init__(code)
        self.status = status
        self.code = code


@dataclass(frozen=True)
class Settings:
    database_url: str
    supabase_url: str
    service_role_key: str
    resumable_endpoint: str
    cors_origins: tuple[str, ...]
    reconstruct_command: str

    @classmethod
    def from_env(cls) -> "Settings":
        def required(name: str) -> str:
            value = os.environ.get(name, "").strip()
            if not value:
                raise SystemExit(f"Set {name} before starting the tour service.")
            return value

        supabase_url = required("SUPABASE_URL").rstrip("/")
        resumable_endpoint = os.environ.get("SUPABASE_RESUMABLE_ENDPOINT", "").strip()
        origins = os.environ.get("TOUR_CORS_ORIGINS", "").split(",")
        return cls(
            database_url=required("TOUR_DATABASE_URL"),
            supabase_url=supabase_url,
            service_role_key=required("SUPABASE_SERVICE_ROLE_KEY"),
            resumable_endpoint=resumable_endpoint or f"{supabase_url}/storage/v1/upload/resumable/sign",
            cors_origins=tuple(origin.strip() for origin in origins if origin.strip()),
            reconstruct_command=os.environ.get("TOUR_RECONSTRUCT_COMMAND", "rentcheck-reconstruct"),
        )
