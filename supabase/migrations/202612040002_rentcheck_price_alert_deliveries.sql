-- Price-drop alert emails. Apply after 202612040001_rentcheck_price_alerts.sql.
-- A server-side worker (supabase/jobs/priceAlertCheck.ts) finds due alerts, records one email per drop
-- here as 'pending', then hands it to the email provider and records 'accepted'. Nothing here sends
-- email or schedules anything by itself.
begin;

-- What changed: the price and bedrooms a listing had before its latest price or bedroom change.
-- Set only by the trigger below, so owners can't write them.
alter table public.rentcheck_listings
  add column previous_price integer,
  add column previous_beds integer,
  add column price_changed_at timestamptz;

create function public.rentcheck_listings_track_price()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.previous_price := null;
    new.previous_beds := null;
    new.price_changed_at := null;
  elsif new.price is distinct from old.price or new.beds is distinct from old.beds then
    new.previous_price := old.price;
    new.previous_beds := old.beds;
    new.price_changed_at := now();
  else
    new.previous_price := old.previous_price;
    new.previous_beds := old.previous_beds;
    new.price_changed_at := old.price_changed_at;
  end if;
  return new;
end;
$$;
revoke all on function public.rentcheck_listings_track_price() from public, anon, authenticated;

create trigger rentcheck_listings_track_price
  before insert or update on public.rentcheck_listings
  for each row execute function public.rentcheck_listings_track_price();

-- One row per email for an alert. The basis and listed price are part of the key: the same drop is
-- never emailed twice, a later, lower price can be, and a total price is never mistaken for a per-bed
-- one after the renter changes the alert's basis. Turning the alert off deletes its unsent emails.
create table public.rentcheck_price_alert_deliveries (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid not null references public.rentcheck_price_alerts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  listing_id uuid not null references public.rentcheck_listings(id) on delete cascade,
  basis text not null check (basis in ('total', 'per_bed')),
  threshold integer not null,
  listed_price integer not null,
  previous_listed_price integer,
  -- Sent to the provider with every attempt, so a retry of the same drop is never sent twice.
  idempotency_key text not null unique check (char_length(idempotency_key) between 1 and 256),
  -- The email as rendered when the drop was found. Retries send exactly this.
  message jsonb not null,
  -- pending: not yet accepted by the provider (new, retrying, or interrupted by a worker restart).
  -- accepted: the provider took it. failed: the provider rejected it or retries ran out.
  -- canceled: no longer true when it was due to go (listing unpublished, price back up, email unverified).
  status text not null default 'pending' check (status in ('pending', 'accepted', 'failed', 'canceled')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  -- A worker's claim. If the worker stops mid-send, another one resumes after this time.
  locked_until timestamptz,
  -- A short provider error code, never message content.
  last_error text check (char_length(last_error) <= 100),
  -- Set just before the first attempt whose outcome may be unknown (the request may reach the provider
  -- without a confirmed answer: timeout, lost connection, provider 5xx, a worker that stopped mid-send).
  -- Null while every attempt so far was definitely refused. A later refusal never clears it. Resending
  -- the same idempotency key is only safe within the provider's 24-hour key window from this time.
  maybe_accepted_at timestamptz,
  provider_message_id text,
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (alert_id, basis, listed_price)
);

create index rentcheck_price_alert_deliveries_due on public.rentcheck_price_alert_deliveries(next_attempt_at) where status = 'pending';
create index rentcheck_price_alert_deliveries_listing on public.rentcheck_price_alert_deliveries(listing_id);
create index rentcheck_price_alert_deliveries_user on public.rentcheck_price_alert_deliveries(user_id);

-- Server-side only: row-level security on, no policies, no access for the app's API roles.
alter table public.rentcheck_price_alert_deliveries enable row level security;
revoke all on public.rentcheck_price_alert_deliveries from public, anon, authenticated;

commit;
