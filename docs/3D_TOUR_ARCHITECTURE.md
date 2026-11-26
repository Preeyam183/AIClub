# RentCheck 3D tour pilot

A landlord uploads one room walkthrough from a saved listing, watches its processing status, previews the finished tour, and chooses whether to publish it. Renters can orbit, pan, zoom, and reset the view on the listing page. The existing gallery remains available throughout. Tour geometry is for exploration and has unverified real-world scale.

## Workstreams

| Branch | Base | Responsibility |
| --- | --- | --- |
| `tour/frontend` | `main` | React owner controls and Three.js viewer. The bundled fixture and live tour use the same viewer. |
| `tour/backend` | `main` | FastAPI, Supabase migration, private asset access, and reconstruction job orchestration. |
| `tour/reconstruction` | `cv-pipeline` | Standalone OpenCV/COLMAP/Blender reconstruction command and Linux/NVIDIA image. |
| `tour/reliability` | `cv-pipeline` | Validation harness, staging assembly, and acceptance record. |

Develop and test in independent worktrees. Stage exact revisions side by side with the backend runner invoking the reconstruction executable. After the acceptance report is available, maintainers review whether to merge.

## Upload, reconstruction, and publication

1. The owner selects an MP4 or MOV of 15–45 seconds and up to 40 MiB. Capture guidance asks them to walk slowly with steady lighting and show each surface from multiple positions. The video is uploaded directly to a private Supabase bucket via a signed resumable upload. The owner confirms completion to queue the job.
2. A worker leases the job and downloads the object to an attempt-specific temporary directory. Repeated completion requests return the existing job. The worker retries a transient failure once. A stale attempt cannot commit results.
3. FFmpeg normalizes orientation and timing. OpenCV selects sharp overlapping views at 3 fps. COLMAP 4.0.1 matches frames in sequence, reconstructs the component with the most registered frames, and builds a textured mesh on Linux/NVIDIA. Headless Blender 4.5 LTS exports the self-contained GLB. The worker validates output and uploads immutable, attempt-specific assets before marking the job ready. [COLMAP CLI](https://colmap.github.io/legacy/4.0/cli.html)
4. The landlord opens an owner-only preview and explicitly publishes that revision. A replacement stays private until the owner publishes it. The public read endpoint follows listing visibility and the publication pointer. Removing a tour or marking a listing rented stops new public links. Existing signed links may remain usable until expiration.
5. Storage cleanup removes expired uploads, source media after terminal jobs, and superseded or deleted artifacts. Local processing files are temporary. Log stage timings and failure codes without recording credentials, signed URLs, or user media.

## v1 interfaces

All routes below are relative to `/api/v1/listings/{listingId}`. Owner operations use the existing Supabase session as a bearer token. The API authorizes each operation against the listing owner. Owner-only jobs, source videos, and previews are kept private. UUIDs identify listings, jobs, and the client upload request.

| Method and path | Body | Success response |
| --- | --- | --- |
| `POST /tour-jobs` | `{clientUploadId, contentType, fileSize}` | `{job, upload: {endpoint, bucket, objectPath, token}}` |
| `GET /tour-jobs` | | `{job, publishedRevisionId}`, either value may be null |
| `POST /tour-jobs/{jobId}/complete` | | `{job}` |
| `POST /tour-jobs/{jobId}/cancel` | | `{job}`; only while awaiting upload |
| `GET /tour-jobs/{jobId}/preview` | | Tour asset for the ready job |
| `PUT /tour` | `{jobId}` | Tour asset for the published revision |
| `DELETE /tour` | | HTTP 204 |
| `GET /tour` | | Tour asset, or HTTP 404 if unavailable |

A job is `{id, status, stage, errorCode}`. Poll active jobs while the owner editor is open. Status transitions are `awaiting_upload → queued → processing → ready | failed`. A cancellation is recorded as `failed` with `upload_canceled`. Stage and error code can be null. A terminal failure can be retried by uploading a new video. An operation conflicting with job state returns HTTP 409.

The client sends `video/mp4` or `video/quicktime` and a byte count. TUS uploads use the signed `/storage/v1/upload/resumable/sign` endpoint, an `x-signature` header, 6 MiB chunks, and metadata keys `bucketName`, `objectName`, and `contentType`. Upload paths are unique and uploads cannot overwrite existing objects. [Supabase resumable uploads](https://supabase.com/docs/guides/storage/uploads/resumable-uploads)

A tour asset is `{revisionId, glbUrl, expiresAt}` with an ISO 8601 expiration. The GLB contains its mesh and textures, with no external dependencies. The viewer is Y-up and frames the mesh from its bounds. Camera viewpoints and dimensions are outside v1.

The backend runner invokes `rentcheck-reconstruct VIDEO OUTPUT_DIR` as an argument vector. On success the command exits zero and writes `tour.glb` and `tour.json`. The manifest has `schemaVersion: 1`, `assetKind: "textured_mesh"`, `scale: "unverified"`, and a `metrics` object. Failures exit nonzero with a JSON line `{code,message}` on stderr. The command can emit JSON stage updates as `{stage,progress}` on stdout. Pipeline error codes include `invalid_video`, `insufficient_overlap`, `invalid_artifact`, `processing_timeout`, `worker_unavailable`, and `reconstruction_failed`.

## Verification and staging

Keep the frontend flag off by default. Use `VITE_TOUR_ENABLED=true` and `VITE_TOUR_API_ORIGIN` for the staging frontend. Keep credentials and database connection strings blank in committed examples. Apply the existing marketplace schema and the isolated backend migration only to a disposable staging project for acceptance.

- Run normal frontend tests and the production build, offline worker tests, and database authorization tests. Check the viewer with keyboard and touch and confirm the gallery survives WebGL or GLB load errors.
- Tune on two consented development clips, then freeze configuration and run five held-out walkthroughs from separate properties on the documented GPU. Cover portrait or variable-frame-rate video, low texture, and mirrors. At least four must produce a validator-clean GLB in 30 minutes of worker processing and at most 40 MiB. Three.js must load each accepted result and a reviewer must see at least three of four pre-marked room regions without major holes or disconnected geometry.
- Exercise corrupt video, insufficient overlap, interrupted jobs, and attempts to access a different owner's jobs or preview. Repeat a successful reconstruction. Run one real upload through GPU processing, owner preview, publication, and signed-out viewing. Confirm rented, deleted, and unpublished listings stop issuing public links.
- Record exact branch and image revisions, GPU, registration ratio, reprojection error, runtime, artifact size, and scene review. Keep test footage private. The small benchmark supports a pilot decision.

See the staging runbook and acceptance procedures on `tour/reliability` with `git show tour/reliability:staging/README.md` and `git show tour/reliability:verification/README.md`.
