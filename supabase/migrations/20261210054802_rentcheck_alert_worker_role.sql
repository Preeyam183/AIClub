-- The hosted login password is provisioned separately. This role starts with login disabled.
begin;

-- Older hosted deployments recorded the delivery migration before this retry field was added.
alter table public.rentcheck_price_alert_deliveries
  add column if not exists maybe_accepted_at timestamptz;

create role rentcheck_alert_worker nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;

grant usage on schema public, rentcheck_private to rentcheck_alert_worker;
grant select (id, user_id, listing_id, basis, threshold, created_at)
  on public.rentcheck_price_alerts to rentcheck_alert_worker;
grant select (id, title, address, status, price, beds, previous_price, previous_beds)
  on public.rentcheck_listings to rentcheck_alert_worker;
grant execute on function public.rentcheck_listed_price(integer, integer, text) to rentcheck_alert_worker;

create policy alert_worker_reads_alerts
  on public.rentcheck_price_alerts for select to rentcheck_alert_worker using (true);
create policy alert_worker_reads_alerted_listings
  on public.rentcheck_listings for select to rentcheck_alert_worker
  using (exists (select 1 from public.rentcheck_price_alerts a where a.listing_id = rentcheck_listings.id));

-- The worker needs current verification and email only for users who saved an alert.
create view rentcheck_private.alert_recipients with (security_barrier = true) as
  select u.id, u.email, u.email_confirmed_at
  from auth.users u
  where exists (select 1 from public.rentcheck_price_alerts a where a.user_id = u.id);
revoke all on rentcheck_private.alert_recipients from public, anon, authenticated;
grant select on rentcheck_private.alert_recipients to rentcheck_alert_worker;

grant select on public.rentcheck_price_alert_deliveries to rentcheck_alert_worker;
grant insert (alert_id, user_id, listing_id, basis, threshold, listed_price, previous_listed_price,
  idempotency_key, message, next_attempt_at, created_at, updated_at)
  on public.rentcheck_price_alert_deliveries to rentcheck_alert_worker;
grant update (listing_id, threshold, previous_listed_price, idempotency_key, message, next_attempt_at,
  updated_at, status, attempts, locked_until, last_error, maybe_accepted_at, provider_message_id, accepted_at)
  on public.rentcheck_price_alert_deliveries to rentcheck_alert_worker;

create policy alert_worker_reads_deliveries
  on public.rentcheck_price_alert_deliveries for select to rentcheck_alert_worker using (true);
create policy alert_worker_queues_deliveries
  on public.rentcheck_price_alert_deliveries for insert to rentcheck_alert_worker with check (true);
create policy alert_worker_updates_deliveries
  on public.rentcheck_price_alert_deliveries for update to rentcheck_alert_worker using (true) with check (true);

commit;
