# Price-alert email worker: deployment and live test runbook

Status: **prepared, nothing applied.** Every command below is for a person with the right access to run on purpose. Nothing here was run against hosted Supabase or Resend. Placeholders are in `<angle brackets>`; never paste real secrets into chat, tickets or Git.

## 1. What exists, and what does not

| Piece | Where | State |
| --- | --- | --- |
| Worker logic (find drops, queue, claim, revalidate, send, retry) | `supabase/jobs/priceAlertCheck.ts` | Implemented, tested locally with a fake provider |
| Resend adapter (idempotency keys, error classification) | `supabase/jobs/emailProvider.ts` | Implemented, tested with a fake `fetch` |
| Edge Function wrapper | `supabase/functions/price-alert-worker/index.ts` (`verify_jwt = false`, bearer job token) | Implemented, **not deployed** |
| Tables, price-change trigger, deliveries | `202612040001`, `202612040002` | Written, **hosted state unverified** |
| Worker database role (`rentcheck_alert_worker`, login disabled) | `20261210054802_rentcheck_alert_worker_role.sql` | Written, **hosted state unverified** |
| Database enforces verified email on alerts | `20261210063820_rentcheck_alerts_require_verified_email.sql` | Written, **hosted state unverified** |
| One-recipient test | `npm run alerts:send-test` | Implemented, tested locally |
| **Scheduler** | nothing | **Does not exist in the repository.** No `pg_cron`, `pg_net`, GitHub Actions or other schedule. Section 7 prepares one. |

Local evidence: `npm run alerts:dry-run` sends one email through a fake provider; the nine `supabase/tests` files (126 tests) pass. Supabase CLI and Deno are not installed on the development machine, so the function itself has not been type-checked by Deno here.

Two behaviours to know before anything is switched on:

1. **An unscoped worker run emails every due alert, for every user** (up to 10 per run). The scoped test in section 6 is the only safe first send.
2. Delivery is at most once per idempotency key, not exactly once (see the header of `priceAlertCheck.ts`).

## 2. Permissions and prerequisites

| Step | Needs | Why |
| --- | --- | --- |
| Apply migrations | The database owner role (`postgres`) via the CLI with the database password | `create role`, `alter policy`, a view over `auth.users` |
| Give the worker role a login | `postgres` in the SQL editor | `alter role ... login password` |
| Enable `pg_cron`, `pg_net`, Vault | Project owner/admin in the Dashboard | Extensions |
| Set secrets, deploy the function | A project member allowed to manage Edge Functions and secrets | `supabase secrets set`, `functions deploy` |
| Resend sending domain | Whoever controls the domain's DNS | SPF and DKIM records |
| Vercel flag `VITE_ALERT_EMAILS_ENABLED` | Whoever owns the Vercel project | Build-time variable |

Tools on the machine that runs the commands: Supabase CLI (`supabase --version`), logged in (`supabase login`), linked (`supabase link --project-ref <project-ref>`), Node 24 for the test script.

Required Edge Function secrets: `RENTCHECK_ALERT_JOB_TOKEN`, `ALERT_DATABASE_URL` (the **worker role's** pooled URL), `RESEND_API_KEY`, `RENTCHECK_SITE_URL` (must be `https://`), `ALERT_EMAIL_FROM`, and the kill switch `RENTCHECK_ALERT_DELIVERY_ENABLED` (must be exactly `true` to send; the function returns 503 `delivery_unavailable` otherwise).

## 3. Resend's sending restrictions

- Without a verified domain, Resend only lets you send from its shared `onboarding@resend.dev` address, and only **to the email address of the Resend account itself**. The send-test script defaults to that sender, so the test recipient must be the Resend account's own address, and it must also be a verified RentCheck account.
- Any other recipient is refused by Resend with an HTTP 403 validation error. The provider adapter treats 403 as a settings problem (`config`): the worker stops and leaves the email pending. That is safe, and it also means a misconfigured sender never burns retries.
- To email real renters, verify a sending domain in Resend (DNS records for SPF and DKIM, then wait for "Verified"), then set `ALERT_EMAIL_FROM="RentCheck <alerts@<your-verified-domain>>"`. The domain's owner has to do this; confirm who that is.
- Confirm these two points against Resend's current documentation when you do it; they are Resend's rules, not this repository's.

## 4. Read-only verification SQL

Run in the SQL editor (or `supabase db query --linked`). Every statement is a `select`.

```sql
-- A. Which of these migrations are recorded as applied on the hosted project?
select version, name from supabase_migrations.schema_migrations
where version >= '202612040001' order by version;
-- Expect, in order: 202612040001, 202612040002, 202612050001, 202612100001, 20261210054802, 20261210063820.

-- B. Objects the worker needs
select to_regclass('public.rentcheck_price_alerts')            as alerts,
       to_regclass('public.rentcheck_price_alert_deliveries')  as deliveries,
       to_regclass('rentcheck_private.alert_recipients')       as recipients_view,
       to_regprocedure('public.rentcheck_listed_price(integer,integer,text)') as price_fn,
       to_regprocedure('rentcheck_policies.email_verified()')  as verified_fn;
select column_name from information_schema.columns
where table_schema = 'public' and table_name = 'rentcheck_listings'
  and column_name in ('previous_price', 'previous_beds', 'price_changed_at');   -- expect 3 rows
select tgname from pg_trigger
where tgrelid = 'public.rentcheck_listings'::regclass and not tgisinternal;      -- expect rentcheck_listings_track_price

-- C. The worker role: no superuser, no bypassrls; rolcanlogin false until step 5.2
select rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolreplication
from pg_roles where rolname = 'rentcheck_alert_worker';

-- D. What the worker can touch
select table_schema, table_name, privilege_type
from information_schema.role_table_grants where grantee = 'rentcheck_alert_worker' order by 1, 2, 3;
select table_name, column_name, privilege_type
from information_schema.column_privileges where grantee = 'rentcheck_alert_worker' and table_schema = 'public' order by 1, 2, 3;
select tablename, policyname, cmd from pg_policies where 'rentcheck_alert_worker' = any (roles) order by 1, 2;
select has_table_privilege('rentcheck_alert_worker', 'auth.users', 'select')                       as can_read_auth_users,   -- expect false
       has_table_privilege('rentcheck_alert_worker', 'rentcheck_private.alert_recipients', 'select') as can_read_recipients; -- expect true

-- E. Alert saving requires a verified email in the database itself
select policyname, cmd, with_check like '%email_verified%' as checks_verified_email
from pg_policies where schemaname = 'public' and tablename = 'rentcheck_price_alerts' order by 1;
select relname, relrowsecurity from pg_class
where relname in ('rentcheck_price_alerts', 'rentcheck_price_alert_deliveries') and relnamespace = 'public'::regnamespace;

-- F. Who would be emailed if the worker ran right now (counts and ids only, no addresses)
select a.id as alert_id, a.listing_id, a.basis, a.threshold,
       public.rentcheck_listed_price(l.price, l.beds, a.basis) as listed_price
from public.rentcheck_price_alerts a
join public.rentcheck_listings l on l.id = a.listing_id
where l.status = 'published' and public.rentcheck_listed_price(l.price, l.beds, a.basis) < a.threshold;
select status, count(*) from public.rentcheck_price_alert_deliveries group by 1;
select count(*) as saved_alerts from public.rentcheck_price_alerts;

-- G. Scheduler (after section 7)
select extname, extversion from pg_extension where extname in ('pg_cron', 'pg_net', 'supabase_vault');
select jobid, jobname, schedule, active from cron.job;
select status, return_message, start_time from cron.job_run_details order by start_time desc limit 10;
select id, status_code, error_msg, created from net._http_response order by created desc limit 10;
```

Secrets are not readable by SQL. Check names only: `supabase secrets list --project-ref <project-ref>`.

**Stop and ask before continuing** if A shows a migration missing in the middle of the list, C shows `rolbypassrls` or `rolsuper` true, D shows `can_read_auth_users` true, or F lists alerts you did not expect.

## 5. Deployment (all of it needs approval; see section 9)

Order matters. Nothing sends email until step 5.5.

```bash
# 5.0 Read-only: compare local and hosted migrations
supabase link --project-ref <project-ref>
supabase migration list
supabase db push --dry-run          # prints what would be applied; applies nothing

# 5.1 Apply the pending alert migrations (WRITES to the hosted database)
supabase db push
```

```sql
-- 5.2 Give the worker role a login (SQL editor, postgres role). Generate the password in a password
-- manager; do not reuse one. The migration deliberately left login disabled.
alter role rentcheck_alert_worker login password '<generated-password>';
```

Build `ALERT_DATABASE_URL` from Dashboard → Connect → the transaction pooler string, replacing the user with `rentcheck_alert_worker.<project-ref>` and the password with the one above. The worker already uses `prepare: false`, which the transaction pooler needs.

```bash
# 5.3 Secrets. Put them in a file outside the repository, readable only by you, then delete it.
umask 077; $EDITOR ~/rentcheck-worker.secrets.env     # one NAME=value per line, never commit
#   RENTCHECK_ALERT_JOB_TOKEN=<openssl rand -hex 32>
#   ALERT_DATABASE_URL=<worker-role pooled url>
#   RESEND_API_KEY=<key>
#   RENTCHECK_SITE_URL=https://<production-site>
#   ALERT_EMAIL_FROM=RentCheck <alerts@<verified-domain>>   (or onboarding@resend.dev while testing, to your own address only)
#   RENTCHECK_ALERT_DELIVERY_ENABLED=false                  # stays false until 5.5
supabase secrets set --project-ref <project-ref> --env-file ~/rentcheck-worker.secrets.env
shred -u ~/rentcheck-worker.secrets.env 2>/dev/null || rm -P ~/rentcheck-worker.secrets.env

# 5.4 Deploy (config.toml already sets verify_jwt = false for this function)
supabase functions deploy price-alert-worker --project-ref <project-ref> --no-verify-jwt
```

Check the function is closed before enabling anything. Type the token at the hidden prompt rather than into the command:

```bash
read -rs TOKEN; echo
curl -s -o /dev/null -w "no token: %{http_code}\n" -X POST https://<project-ref>.supabase.co/functions/v1/price-alert-worker          # expect 401
curl -s -w "\nwith token: %{http_code}\n" -X POST -H "Authorization: Bearer $TOKEN" https://<project-ref>.supabase.co/functions/v1/price-alert-worker   # expect 503 delivery_unavailable
unset TOKEN
```

`5.5` is the last step and happens only after section 6 passes: `supabase secrets set --project-ref <project-ref> RENTCHECK_ALERT_DELIVERY_ENABLED=true`. Turning it back to `false` is the kill switch.

## 6. Controlled live email test (one listing, one recipient)

Prerequisites: migrations applied (the worker query reads `rentcheck_private.alert_recipients`); a published listing you are authorised to edit; a RentCheck account whose verified email is the **Resend account's own address**. Use placeholders below.

1. **Local rehearsal**, no network: `npm run alerts:dry-run`.
2. **Settings file** `.env.alerts.local` in the repository root (Git-ignored, server-only; never a `VITE_` name). The script reads `auth.users`, so `ALERT_DATABASE_URL` here is a privileged (`postgres`) URL, unlike the function's worker-role URL. Set `RESEND_API_KEY` and `RENTCHECK_SITE_URL`; leave `ALERT_EMAIL_FROM` unset to use `onboarding@resend.dev`.
3. **Check arguments, connect to nothing:** `npm run alerts:send-test -- --listing <listing-uuid> --to <resend-account-email>` (without `--send`).
4. **Create the alert in the live app** (the frontend flag stays off, so the chat says email is not enabled; that is correct): signed in as the recipient, open the test listing, ask "Notify me if this apartment drops below $<current rent>", then choose Save alert.
5. **Make the price drop:** as the listing's owner, lower the rent by at least $1 and save. The database trigger records the previous price.
6. **Read-only check** that exactly one alert is due: query F in section 4, filtered to the listing.
7. **Send:** `npm run alerts:send-test -- --listing <listing-uuid> --to <resend-account-email> --send`. It confirms the recipient is one verified account with an alert on that listing, runs one pass scoped to that pair, and sends at most one email.
8. **Verify:** the script prints a delivery record with `status: accepted` and a `provider_message_id`; the message appears in the Resend dashboard and arrives; query `select status, attempts, last_error, provider_message_id from public.rentcheck_price_alert_deliveries where listing_id = '<listing-uuid>' order by updated_at desc;`.
9. **Rerun step 7:** it must send nothing new (same drop, same key).
10. **Clean up:** turn the alert off on the Saved page and restore the rent.

Expected failures and meaning: `403` from Resend means the recipient is not the Resend account's address or the sender domain is not verified (nothing was sent; the email stays pending); "no account uses …" or "hasn't verified" means the recipient is wrong; "no price-drop alert on listing" means step 4 was skipped.

## 7. Scheduler (does not exist yet; prepared, not applied)

Apply only after section 6 passes and the function is deployed. Create the Vault secret in Dashboard → Vault (so the token never enters SQL history), named `rentcheck_alert_job_token`, with the same value as `RENTCHECK_ALERT_JOB_TOKEN`.

```sql
create extension if not exists pg_net;                 -- enable pg_cron from Dashboard → Database → Extensions
select cron.schedule('rentcheck-price-alerts', '*/15 * * * *', $job$
  select net.http_post(
    url := 'https://<project-ref>.supabase.co/functions/v1/price-alert-worker',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'rentcheck_alert_job_token')),
    body := '{}'::jsonb,
    timeout_milliseconds := 20000);
$job$);
-- Rollback: select cron.unschedule('rentcheck-price-alerts');
```

Each run handles up to 10 emails; fifteen minutes is a starting point, not a requirement. Watch queries G in section 4 for the first runs.

## 8. Switching it on for everyone

Only after sections 5 and 6 pass, and query F shows only alerts you expect:

1. `supabase secrets set --project-ref <project-ref> RENTCHECK_ALERT_DELIVERY_ENABLED=true` (and `ALERT_EMAIL_FROM` on the verified domain).
2. Schedule section 7.
3. Set `VITE_ALERT_EMAILS_ENABLED=true` in Vercel and redeploy. This is the only change that makes the chat, Saved page and notification bell say emails are sent, so it goes last.

Rollback, fastest first: set `RENTCHECK_ALERT_DELIVERY_ENABLED=false`; `cron.unschedule`; unset the Vercel flag and redeploy.

## 9. Needs Preeyam's approval (shared project)

- Applying migrations `202612040001` to `20261210063820` to the shared AIClub database, in particular creating a database role and altering the alert policies other features read.
- Providing the worker role's password and connection string, and who holds it.
- Setting Edge Function secrets and deploying `price-alert-worker`.
- Enabling `pg_cron`, `pg_net` and Vault, and creating the schedule.
- Who owns the Resend account and the sending domain's DNS, and the production sender address.
- The Vercel environment flag and redeploy.
- Whether the hosted database already has some of these migrations applied by another route (the worker-role migration mentions older deployments that recorded the delivery migration earlier): run query A first.

## 10. Known limits

- No unsubscribe header or link beyond "Turn it off" on the Saved page.
- Retries resend with the same key only inside 23 hours of the first possibly-delivered attempt; after that the email is held rather than risk a duplicate.
- Price history is the listing's previous price only, so a second edit before the worker runs can hide the first drop's "from" price (the email then says "is now").
- The function type-checks only under Deno; run `supabase functions deploy` in a staging project, or `deno check supabase/functions/price-alert-worker/index.ts`, before production if either is available.

## 11. Hosted verification modes of the deployed function

The function accepts an optional JSON body `{"mode": ...}`. Every mode needs the job token first (constant-time comparison); a missing body, `{}` and `"run"` are the normal worker pass. Any other field, including a listing or recipient, is refused with 400.

| Mode | Sends email? | Needs kill switch on? | What it does |
| --- | --- | --- | --- |
| `connectivity` | Never (no provider is created; only `select` statements run) | No | Connects as the worker role and returns `{ok, role, readsAuthUsers, dueAlerts, dueAlertsScope, deliveryEnabled, testMode}`. Counts only. A failure returns `502 database_unreachable` with a short code (`28P01` bad password, `42501` missing grant, `ECONNREFUSED`...), never a message. |
| `test` | At most 1 | **Yes** | One worker pass limited to `ALERT_TEST_LISTING_ID` and `ALERT_TEST_RECIPIENT` (secrets, not request fields). |
| `run` (default) | Up to 10, any user | **Yes** | The normal pass. **Refused with `503 test_mode_active` while either test secret exists**, so the scoped test settings can't sit beside an unrestricted run (this also pauses the schedule during a test). |

Failure codes: `401 authentication_required`, `400 invalid_request`, `503 connectivity_unavailable` (database URL missing or not postgres://), `503 delivery_unavailable` (kill switch not exactly `true`, or a setting missing, or the site URL not https), `503 test_not_configured` / `test_config_invalid` (test mode with no, partial or malformed test secrets).

Controlled test, in order (each secret change needs approval):

```bash
read -rs TOKEN; echo
URL=https://<project-ref>.supabase.co/functions/v1/price-alert-worker
call() { curl -s -w "\n%{http_code}\n" -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d "$1" "$URL"; }

call '{"mode":"connectivity"}'   # delivery still off: expect 200, role rentcheck_alert_worker, readsAuthUsers false
supabase secrets set --project-ref <project-ref> ALERT_TEST_LISTING_ID=<test-listing-uuid> ALERT_TEST_RECIPIENT=<resend-account-email>
call '{"mode":"connectivity"}'   # expect testMode "on", dueAlertsScope "test pair", dueAlerts 1 (after the alert is saved and the rent lowered)
call '{"mode":"test"}'           # kill switch still off: expect 503 delivery_unavailable
call '{}'                        # expect 503 test_mode_active
supabase secrets set --project-ref <project-ref> RENTCHECK_ALERT_DELIVERY_ENABLED=true
call '{"mode":"test"}'           # expect 200 sent 1
call '{"mode":"test"}'           # expect 200 sent 0 (idempotent)
supabase secrets set --project-ref <project-ref> RENTCHECK_ALERT_DELIVERY_ENABLED=false
supabase secrets unset --project-ref <project-ref> ALERT_TEST_LISTING_ID ALERT_TEST_RECIPIENT
unset TOKEN
```
