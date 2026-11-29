import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID

import httpx
import uvicorn
from fastapi import APIRouter, Depends, FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from psycopg import Error as PostgresError
from psycopg_pool import PoolTimeout
from pydantic import BaseModel, Field

from .config import MAX_BYTES, SIGNED_ASSET_SECONDS, Settings, TourError
from .database import TourDatabase
from .storage import Supabase

log = logging.getLogger(__name__)
bearer = HTTPBearer(auto_error=False)
PREFIX = "/api/v1/listings/{listing_id}"


class AllocateUpload(BaseModel):
    clientUploadId: UUID
    contentType: Literal["video/mp4", "video/quicktime"]
    fileSize: int = Field(strict=True, gt=0, le=MAX_BYTES)


class PublishTour(BaseModel):
    jobId: UUID


class TourJob(BaseModel):
    id: UUID
    status: Literal["awaiting_upload", "queued", "processing", "ready", "failed"]
    stage: str | None
    errorCode: str | None


class JobResult(BaseModel):
    job: TourJob


class UploadTicket(BaseModel):
    endpoint: str
    bucket: str
    objectPath: str
    token: str


class AllocationResult(JobResult):
    upload: UploadTicket


class TourStatus(BaseModel):
    job: TourJob | None
    publishedRevisionId: UUID | None


class TourAsset(BaseModel):
    revisionId: UUID
    glbUrl: str
    expiresAt: datetime


def _public_job(row: dict) -> TourJob:
    return TourJob(id=row["id"], status=row["state"], stage=row["stage"], errorCode=row["error_code"])


def create_app(settings: Settings, *, database: TourDatabase | None = None,
               storage: Supabase | None = None) -> FastAPI:
    db = database if database is not None else TourDatabase(settings.database_url)
    supabase = storage if storage is not None else Supabase(settings)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        if database is None:
            db.pool.open()
        try:
            yield
        finally:
            if database is None:
                db.pool.close()
            if storage is None:
                supabase.client.close()

    app = FastAPI(title="RentCheck Tour API", version="1.0", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.cors_origins),
        allow_methods=["GET", "POST", "PUT", "DELETE"],
        allow_headers=["Authorization", "Content-Type"],
    )

    @app.middleware("http")
    async def prevent_caching(request: Request, call_next):
        response = await call_next(request)
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "private, no-store"
        return response

    @app.exception_handler(TourError)
    async def tour_error(_request: Request, error: TourError):
        return JSONResponse({"errorCode": error.code}, status_code=error.status)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_request: Request, _error: RequestValidationError):
        return JSONResponse({"errorCode": "invalid_request"}, status_code=422)

    @app.exception_handler(httpx.HTTPError)
    @app.exception_handler(PostgresError)
    @app.exception_handler(PoolTimeout)
    async def dependency_error(_request: Request, error: Exception):
        log.warning("Tour dependency failed (%s)", type(error).__name__)
        return JSONResponse({"errorCode": "service_unavailable"}, status_code=503)

    @app.get("/healthz", include_in_schema=False)
    def health():
        return {"status": "ok"}

    def authenticate(session: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]) -> UUID:
        if not session:
            raise TourError(401, "authentication_required")
        return supabase.user(session.credentials)

    def asset(row: dict) -> TourAsset:
        if not row["glb_path"]:
            raise TourError(409, "tour_not_ready")
        expires_at = datetime.now(UTC) + timedelta(seconds=SIGNED_ASSET_SECONDS)
        return TourAsset(revisionId=row["id"], glbUrl=supabase.sign_asset(row["glb_path"]), expiresAt=expires_at)

    routes = APIRouter(prefix=PREFIX)

    @routes.post("/tour-jobs")
    def allocate(listing_id: UUID, body: AllocateUpload, owner: UUID = Depends(authenticate)) -> AllocationResult:
        row = db.allocate(listing_id, owner, body.clientUploadId, body.contentType, body.fileSize)
        return AllocationResult(job=_public_job(row), upload=UploadTicket(**supabase.sign_upload(row["source_path"])))

    @routes.get("/tour-jobs")
    def status(listing_id: UUID, owner: UUID = Depends(authenticate)) -> TourStatus:
        row, published_id = db.status(listing_id, owner)
        return TourStatus(job=_public_job(row) if row else None, publishedRevisionId=published_id)

    @routes.post("/tour-jobs/{job_id}/complete")
    def complete(listing_id: UUID, job_id: UUID, owner: UUID = Depends(authenticate)) -> JobResult:
        row = db.owner_job(listing_id, owner, job_id)
        if row["state"] == "awaiting_upload" and supabase.size(row["source_path"]) != row["file_size"]:
            raise TourError(409, "upload_incomplete")
        return JobResult(job=_public_job(db.complete(listing_id, owner, job_id)))

    @routes.post("/tour-jobs/{job_id}/cancel")
    def cancel(listing_id: UUID, job_id: UUID, owner: UUID = Depends(authenticate)) -> JobResult:
        return JobResult(job=_public_job(db.cancel(listing_id, owner, job_id)))

    @routes.get("/tour-jobs/{job_id}/preview")
    def preview(listing_id: UUID, job_id: UUID, owner: UUID = Depends(authenticate)) -> TourAsset:
        return asset(db.owner_job(listing_id, owner, job_id))

    @routes.put("/tour")
    def publish(listing_id: UUID, body: PublishTour, owner: UUID = Depends(authenticate)) -> TourAsset:
        return asset(db.publish(listing_id, owner, body.jobId))

    @routes.delete("/tour", status_code=204)
    def unpublish(listing_id: UUID, owner: UUID = Depends(authenticate)) -> Response:
        db.unpublish(listing_id, owner)
        return Response(status_code=204)

    @routes.get("/tour")
    def public_tour(listing_id: UUID) -> TourAsset:
        return asset(db.published(listing_id))

    app.include_router(routes)
    return app


def main() -> None:
    settings = Settings.from_env()
    uvicorn.run(create_app(settings), host="0.0.0.0", port=int(os.environ.get("TOUR_PORT", "8080")),
                access_log=False)
