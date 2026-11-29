# 3D tour pilot verification

The local integration checks passed on November 26, 2026. GPU reconstruction and the held-out scene-quality benchmark are pending. The workflow run below used real local Supabase Auth, Postgres, Storage, and TUS with the reconstruction stub and the bundled GLB.

## Revisions and environment

| Workstream | Tested revision | Evidence |
| --- | --- | --- |
| Frontend | `ebde887` | `npm test` passed all 31 tests and the production build succeeded. Vite reported a size warning for the lazy Three.js chunk. |
| Backend | `0647a9c` | `npm test` passed all 27 tests, including database and storage policy checks. The eight Python tests passed against a separate temporary PostgreSQL 18 database with simulated network dependencies. |
| Reconstruction | `fc4a264` | All nine reconstruction tests passed, including real FFmpeg rotation and frame-rate normalization. A textured PLY fixture exported through Blender 4.5.3 passed Khronos glTF validation. |

The workflow ran on Apple Silicon with Docker Desktop and Supabase CLI 3.1.0. The disposable project used Storage v1.90.1 and GoTrue v2.197.0. Both migrations applied to its Supabase Postgres image (17.11.0.018). The test made two synthetic accounts, isolated listings, and a synthetic upload with a 6 MiB first chunk.

## Disposable Supabase workflow

| Check | Outcome |
| --- | --- |
| Upload isolation | The owner allocated the job. Reallocation with the same client ID returned the same job. Anonymous and second-account requests could not read or complete it. |
| Resumable upload | Signed TUS creation, a first PATCH, a subsequent HEAD and final PATCH from a separate client, and browser preflight headers worked. Direct public access to the source returned an error. |
| Queue and artifacts | Completion was rejected before upload and was idempotent after upload. The stub worker fetched the source from private Storage and uploaded the GLB and manifest. |
| Preview and publication | Preview worked for the owner. The second account could neither preview nor publish. The public endpoint returned 404 before publication. Afterward an anonymous client downloaded the exact fixture bytes through a signed URL with cross-origin access. |
| Visibility | Renting the listing, unpublishing the tour, and deleting the listing each prevented new public tour links. |

Two incompatibilities in the first local run were fixed and rechecked. Supabase returned a legacy HTTP 400 response with `NoSuchKey` for missing objects, so the API now normalizes that response before rejecting incomplete uploads (`1fdfb75`). Signed TUS traffic also needed the `/sign` upload route (`0647a9c`).

## Browser integration

A separate headless Chrome run used the frontend at `ebde887`, backend at `0647a9c`, and the same disposable Supabase stack. The owner signed in through Supabase Auth and uploaded a generated MP4 through signed TUS in the listing editor. The browser observed the stub worker reach ready, rendered the owner preview, and published the tour. A signed-out browser rendered the signed GLB alongside the listing photos. Unpublishing made the public endpoint return 404. This used a temporary browser harness and the bundled model.

## Container and sparse reconstruction checks

The staging Compose configuration validated with the example environment. The API image, Linux amd64 reconstruction image, and derived Linux amd64 worker image built. The packaged API responded on `/healthz`. The derived worker entrypoint started and requested the missing staging configuration.

COLMAP ran on the CPU in the reconstruction image against 32 procedurally generated overlapping images. It registered all 32, triangulated 5,233 points, and reported a mean reprojection error of 0.213 pixels. The packaged reconstruction command rejected a corrupt input as `invalid_video` and reported `worker_unavailable` for a valid synthetic clip on the host without CUDA. Both failures left the output absent. These checks exercised the build and sparse path. The dense CUDA stages and room coverage require the held-out GPU run.

## Main integration checks

The combined checkout at `7d85399` passed 32 Vitest tests, eight Python backend tests with disposable UTF-8 PostgreSQL, and nine reconstruction tests in the Linux worker image. The rotation fixture uses an explicit display matrix supported by the worker's bundled FFmpeg. Production builds passed with the tour flag enabled and with its default settings. The API, reconstruction, and derived worker images built, and the staging Compose configuration validated.

The local Supabase smoke also passed from the combined checkout. It exercised signed resumable uploads, private previews, and publication with the reconstruction stub. The tour remains off by default while the Linux/NVIDIA acceptance checks are open.

## Open acceptance checks

- Run the dense reconstruction worker on Linux/NVIDIA. Run the frozen pipeline against the held-out corpus and record registration, reprojection error, runtime, artifact size, and visual coverage.
- Run a real recording through owner upload, GPU reconstruction, preview, publication, and signed-out viewing in the configured staging project. Exercise interrupted processing and corrupt or insufficient-overlap recordings there. Local synthetic upload results establish service compatibility. Scene quality and GPU runtime remain unverified.
