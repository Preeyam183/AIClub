# RentCheck

RentCheck is a Rutgers–New Brunswick rental marketplace. Browse landlord posts and imported listings, check asking rents, save places, contact landlords, and explore sample apartments in 3D. The root React/Vite app is the deployable frontend.

## Run the app

    npm ci
    cp .env.example .env.local
    npm run dev

Use the existing AIClub project in Supabase. Set the project URL and publishable key in the Vite variables from the example file. Add the Vite origin, normally http://localhost:5173, to the project’s Auth redirect allowlist for email-link sign-in. Leaving both variables blank opens the demo with local browser state, illustrative listings, and the bundled catalog.

Open **Sample 3D tour** from Browse to explore a sample apartment without a worker. Real walkthrough uploads are disabled until a worker is selected and verified. See [3D architecture](docs/3D_TOUR_ARCHITECTURE.md), the [CPU worker runbook](staging/README.md#cpu-only-host), and [assistant behavior](docs/ASSISTANT.md). Motion-based keyframes, listing photo selection, and face blurring are opt-in CV tools. Review blur results before using any image publicly.

## Hosted backend

Supabase Auth handles sessions. Postgres stores landlord listings, favorites, inquiries, imported offers, normalized property locations, source tiers, and tour publication records. The public catalog is a read-only projection. Raw collection records, private user records, and draft tour media have separate access controls.

The [Edge Functions](supabase/functions) handle marketplace changes, price checks, catalog import, signed tour access, and Gemini chat. Apply the [root migrations](supabase/migrations) and deploy the functions through the existing project connection. For subsequent imports use the [data pipeline](rentcheck-pipeline/README.md). Preserve the server-side and frontend upload flags in their disabled state until the worker passes the CV acceptance tests.

## Deploy the frontend on Vercel

Import this repository from GitHub using the Vite preset. The build command is `npm run build` and the output directory is `dist`. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` to the existing AIClub project's public settings. Keep `VITE_TOUR_UPLOADS_ENABLED=false` until a worker is verified.

Add the Vercel preview and production origins to the Supabase Auth redirect allowlist so email links return to the current deployment. Set Supabase's Site URL to the production domain after verifying sign-in there. The SPA rewrite in `vercel.json` handles direct listing and tour links. The deploy excludes the standalone Python and staging directories through `.vercelignore`.

## Ask RentCheck

Sign in and open **Ask RentCheck** on Browse to search by area, bedrooms, and budget. Gemini interprets each message via the `rental-search` Edge Function. RentCheck matches the returned filters against its posted and imported listings and shows the matching links.

On published RentCheck listings, **Ask about this place** sends questions to the `assistant` Edge Function, which provides Gemini with public listing fields and available price comparisons and calibrated tour measurements. See [assistant behavior](docs/ASSISTANT.md).

Set `GEMINI_API_KEY` as an Edge Function secret on the existing AIClub Supabase project and deploy `assistant` and `rental-search`. Optionally set `RENTCHECK_GEMINI_MODEL` to override the default. A frontend with the project's public Supabase settings enables chat after sign-in. The offline demo shows the chat entry points with a connection message. If Gemini is unavailable, chat reports the error and Browse remains available.

The same chat answers questions that aren't searches, by rules and without Gemini, so it works for guests:

- **A listing**: "Does 42 Maple Street allow pets?", "is the second one furnished?", "are any of them pet friendly?". Answers come only from the listing's own fields. Anything the listing doesn't say (pets on imported listings, bus stop distances) is reported as unknown. If more than one place could be meant, the chat asks which.
- **RentCheck itself**: posting and managing a listing, accounts and sign-in, saving, price checks, alerts, tours and listing sources, with links to the relevant pages. Each feature is one entry in `src/lib/chatFeatures.ts`: its question patterns, status (`available`, `in-development`, `not-configured` or `unsupported`), verified steps, links, sign-in requirement and limits. For an `in-development` feature, the chat recognises the question but gives no steps. To update a feature, edit its entry, then run `npx vitest run src/lib/chatKnowledge.test.ts`, which checks every example question and that every link points to an existing route.
- **Safety**: requests to filter by protected characteristics get a fair-housing explanation instead. The chat doesn't use email addresses, and never sends a message containing one to Gemini. The chat never reads out anyone's phone number or email; it points to the Contact the owner button (RentCheck-posted places) or the Contact the landlord panel on a listing's page, which shows a landlord or leasing office's public business contact only to logged-in users.

Switching topics keeps the current search, its filters and any open question; "go back to my earlier search" brings back the previous one. Set `VITE_ALERT_EMAILS_ENABLED=true` only once the alert worker sends email, so the chat stops saying that delivery isn't switched on.

## Price-drop alert emails

Renters can save an alert for a listing posted on RentCheck. The [worker](supabase/jobs/priceAlertCheck.ts) records each new qualifying price drop and sends it through [Resend](supabase/jobs/emailProvider.ts). It uses an idempotency key to guard against duplicate sends. The Supabase `price-alert-worker` endpoint is available for a private scheduler. Delivery requires a verified Resend sender, a least-privilege server database connection, `RENTCHECK_ALERT_JOB_TOKEN`, and `RENTCHECK_ALERT_DELIVERY_ENABLED=true`. Keep delivery disabled until the provider and schedule have been tested. Saved alerts work independently of delivery.

- `npm run alerts:dry-run` runs the worker with local test data and a fake email provider.
- `npm run alerts:send-test -- --listing <listing id> --to <verified recipient>` checks settings without connecting. Add `--send` to queue and send at most one email for that listing and recipient.

Configure `ALERT_DATABASE_URL`, `RESEND_API_KEY`, `RENTCHECK_SITE_URL`, and optionally `ALERT_EMAIL_FROM` in the Git-ignored `.env.alerts.local` for a local test. The worker uses a server-only Postgres connection to read verified addresses and write delivery records. Keep its database credentials and Resend key off the frontend. In Supabase, the `rentcheck_alert_worker` role starts with login disabled. Provision its password outside Git, then set its transaction-pooler URL as the `ALERT_DATABASE_URL` Edge Function secret.

## Verify and build

    npm test
    npm run build
    npm run preview

The tests cover catalog filtering, eligibility, idempotent imports, and Postgres authorization using an embedded test fixture. The [live SQL authorization test](supabase/tests/live-rls.sql) rolls back its synthetic records. A hosted browser pass should verify email-link sign-in, renter and landlord flows, and photo uploads.

The Vite output is **dist/**. Configure the future frontend host to serve index.html for application routes and set the same two public Supabase environment variables. Add the final frontend origin to the existing project’s Auth redirect allowlist.

## Long-lived branches

- **main** contains the integrated app and Supabase migrations.
- **cv-pipeline** holds active work on video, photos, and 3D reconstruction.
- **data-etl** holds active work on collection, cleaning, and import.

Use focused PRs for changes to each area. Keep an experiment’s branch until its PR is integrated or its unique work is recorded.

Bundled [Unsplash photography](https://unsplash.com) and sample 3D layouts illustrate the app.
