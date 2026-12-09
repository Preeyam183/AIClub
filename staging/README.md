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
