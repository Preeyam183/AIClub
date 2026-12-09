-- Price-drop alerts on places posted directly on RentCheck. Apply after the earlier migrations.
-- Saving only: nothing here sends email. A later delivery step emails the renter when the listing's
-- price in the alert's basis is strictly less than `threshold`.
begin;

-- The listed price an alert compares against, in the app's own terms: total monthly rent, or rent
-- per bed rounded to whole dollars (studios count as one bed), as RentCheck shows it.
create function public.rentcheck_listed_price(price integer, beds integer, basis text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case basis
    when 'total' then price
    when 'per_bed' then round(price::numeric / greatest(beds, 1))::integer
  end
$$;

create table public.rentcheck_price_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  listing_id uuid not null references public.rentcheck_listings(id) on delete cascade,
  basis text not null check (basis in ('total', 'per_bed')),
  -- Email when the listed price is strictly below this. For "any drop" it is the price when saved.
  threshold integer not null check (threshold between 1 and 100000),
  created_at timestamptz not null default now(),
  -- One alert per renter and listing: saving again (or retrying a save) replaces it.
  unique (user_id, listing_id)
);

comment on table public.rentcheck_price_alerts is
  'Renter price-drop alerts on RentCheck-posted listings. Fires when rentcheck_listed_price(...) < threshold.';

create index rentcheck_price_alerts_listing on public.rentcheck_price_alerts(listing_id);

alter table public.rentcheck_price_alerts enable row level security;

create policy "Renters can see their own price alerts"
  on public.rentcheck_price_alerts for select to authenticated
  using ((select auth.uid()) = user_id);

-- Saving needs a signed-in, non-anonymous account with an email address, a published listing,
-- and a threshold no higher than today's price (equal is fine: "below" is strict).
create policy "Renters can save price alerts on available places"
  on public.rentcheck_price_alerts for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false
    and coalesce((select auth.jwt()) ->> 'email', '') <> ''
    and exists (
      select 1 from public.rentcheck_listings l
      where l.id = listing_id and l.status = 'published'
        and threshold <= public.rentcheck_listed_price(l.price, l.beds, basis)
    )
  );

create policy "Renters can change their own price alerts"
  on public.rentcheck_price_alerts for update to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false
    and coalesce((select auth.jwt()) ->> 'email', '') <> ''
    and exists (
      select 1 from public.rentcheck_listings l
      where l.id = listing_id and l.status = 'published'
        and threshold <= public.rentcheck_listed_price(l.price, l.beds, basis)
    )
  );

create policy "Renters can turn off their own price alerts"
  on public.rentcheck_price_alerts for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Signed-out visitors get no access at all.
revoke all on public.rentcheck_price_alerts from public, anon, authenticated;
grant select, insert, update, delete on public.rentcheck_price_alerts to authenticated;

commit;
