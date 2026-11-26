# RentCheck tour service

The FastAPI control plane and worker run as separate processes. The control plane verifies owner sessions with Supabase Auth. The worker uses a leased PostgreSQL job and keeps the uploaded video and generated files in a private attempt directory until it uploads the result. Only a ready revision explicitly published on an available listing can receive a public viewer URL. Issued viewer links expire after five minutes.

## Set up staging

1. Use a disposable Supabase project. Apply the existing listing migration and then the tour migration in this branch. Set the project's Storage file-size limit to at least 40 MiB.
2. Copy this directory's `.env.example` to `.env`. Fill in the project's URL, a legacy service-role key, and a trusted server-side PostgreSQL connection string. Keep them out of the frontend. If the API and frontend use different origins, set `TOUR_CORS_ORIGINS` to the exact frontend origins separated by commas. Set `SUPABASE_RESUMABLE_ENDPOINT` to override the signed TUS endpoint, whose usual path is `/storage/v1/upload/resumable/sign`.
3. Install the locked Python dependencies with `uv sync --frozen` from this directory. Run the API with `uv run --env-file .env rentcheck-tour-api` and the worker with `uv run --env-file .env rentcheck-tour-worker` in separate terminals. The API defaults to port 8080 and serves a liveness check at `/healthz`. The worker expects `rentcheck-reconstruct` on PATH and uses the Linux/NVIDIA reconstruction toolchain.
4. For an offline worker smoke test, set `TOUR_RECONSTRUCT_COMMAND=rentcheck-tour-stub` and `TOUR_STUB_GLB_PATH` to a known, self-contained textured GLB. Use real capture only with the production reconstruction command.

A claim uses a two-minute lease. A worker renews the lease while reconstructing, caps an attempt at 30 minutes, and retries transient failures once. A stale attempt cannot commit or replace a current artifact. Upload authorization has a two-hour window. Terminal source objects remain private until old upload sessions expire, with cleanup scheduled no earlier than 30 hours after job creation. Job records and the latest ready preview remain available to the owner. Removing a listing schedules source and asset cleanup.

## Checks

Run `npm test` from the repository root for embedded PostgreSQL authorization checks. Run `uv run --frozen pytest` from this directory for worker artifact tests. To include the API, worker, and database lifecycle checks, set `TOUR_TEST_DATABASE_URL` to an empty, disposable local PostgreSQL database named `rentcheck_tour_test` using a role that can create roles. The tests install minimal Auth and Storage schema shims and mock the corresponding HTTP services. They leave that test database populated, so create a fresh database for each run. Live staging is required to verify real Supabase signing, upload, and access.
