# Run the tour pilot in staging

Use a checkout of the integrated repository. Compose builds the backend and layers its worker on the reconstruction image. To test a separate backend revision, set `TOUR_BACKEND_WORKTREE` to its checkout path.

Full acceptance needs Linux x86-64 with an NVIDIA GPU, Docker with GPU container support, Node.js 20.19+ or 22.12+, PostgreSQL client tools, a disposable Supabase project, and consented walkthroughs. The control API binds to loopback on the Linux host. For a browser on a different host, tunnel that port or put it behind HTTPS and configure the actual frontend origin in `TOUR_CORS_ORIGINS`.

## Prepare the database and environment

Copy `staging/.env.example` to `staging/.env.local` and provide the staging database connection, Supabase project URL, and server-only service-role key. Set the optional TUS URL when a custom storage hostname is required. Use a database connection that can run the migrations and serves the API and its worker. Check that the project's Storage upload limits allow files up to 40 MiB.

On a fresh disposable project, apply the marketplace, tour, and imported-catalog migrations in filename order. Run the following from `staging` after setting the database URL in your shell.

```sh
for migration in ../supabase/migrations/*.sql; do
  psql "$TOUR_DATABASE_URL" -v ON_ERROR_STOP=1 -f "$migration" || exit 1
done
```

To test a live mixed catalog, run the [curated import](../rentcheck-pipeline/README.md) against the same disposable project.

Copy the repository root's `.env.example` to `.env.local`. Set the staging project URL and publishable key, and add these feature settings for a browser on the Linux host.

```dotenv
VITE_TOUR_ENABLED=true
VITE_TOUR_API_ORIGIN=http://localhost:8000
```

## Build and start

From `staging`, build the reconstruction image first. Record all revisions with the acceptance results. Run Compose against the same reconstruction image for every repetition of the benchmark.

```sh
reconstruction_revision="$(git rev-parse HEAD)"
docker build --platform linux/amd64 \
  --label "org.opencontainers.image.revision=$reconstruction_revision" \
  -t "rentcheck-reconstruction:$reconstruction_revision" \
  -f ../services/ai/spatial/Dockerfile ..
TOUR_RECONSTRUCTION_IMAGE="rentcheck-reconstruction:$reconstruction_revision" \
  docker compose --env-file .env.local up --build -d
```

From the repository root, run `npm ci` and `npm run dev -- --host 127.0.0.1`. Sign in to staging as the listing owner, create a listing, upload a permitted clip, and watch the job reach ready. Preview and explicitly publish it. Open the listing in a signed-out browser and verify that the scene loads. Move through the owner, second-account, rented, and unpublished cases in the acceptance procedures. Use the listing's ordinary photos to verify fallback behavior.

Use `docker compose --env-file .env.local logs api worker` for progress and failures. Inspect the GPU and image versions before benchmarking. Run `docker compose --env-file .env.local down` to stop staging services.

## CPU-only host

COLMAP's dense stage needs CUDA. A host without an NVIDIA GPU can run the dense, mesh and texture stages with OpenMVS on the CPU instead (`services/ai/spatial/cpu_dense.py`). The output goes through the same Blender export, glTF validation and backend checks. Build the GPU image as above, then the CPU image on top of it:

```sh
docker build --platform linux/amd64 \
  --build-arg BASE_IMAGE="rentcheck-reconstruction:$reconstruction_revision" \
  -t "rentcheck-reconstruction:$reconstruction_revision-cpu" \
  -f ../services/ai/spatial/Dockerfile.cpu ..
TOUR_RECONSTRUCTION_IMAGE="rentcheck-reconstruction:$reconstruction_revision-cpu" \
  docker compose -f compose.yaml -f compose.cpu.yaml --env-file .env.local up --build -d
```

For the benchmark, pass `--reconstruct staging/cpu-reconstruct.sh`. `RENTCHECK_RECONSTRUCTION_BACKEND` selects `gpu`, `cpu`, or `auto` (the default: COLMAP dense when an NVIDIA GPU is visible, otherwise OpenMVS if installed). On the CPU backend, SIFT extraction and matching are forced onto the CPU, since COLMAP's GPU SIFT can crash rather than fall back on a host without a GPU. The manifest records `"backend": "cpu"` and `pipelineVersion` `rentcheck-openmvs-cpu-1`.

On a 2-core test machine with CPU-only COLMAP, a 20 s synthetic room clip took about 8 minutes: 100 s for sparse and 384 s for OpenMVS dense, mesh and texture. Real clips at full resolution will take longer; check the 30-minute limit with the benchmark on the target host. OpenMVS (v2.3.0, pinned, with a small fortify fix in `services/ai/spatial/openmvs/`) is AGPL-3.0 and runs as separate command-line tools. The current container inherits the Linux amd64 base. An ARM64 image and a held-out furnished-room benchmark are release checks for the CPU pilot.
