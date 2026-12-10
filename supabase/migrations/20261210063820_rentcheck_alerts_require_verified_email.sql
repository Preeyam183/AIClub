-- Saving or changing a price-drop alert now also needs a verified email address.
--
-- The policies from 202612040001 already require a signed-in, non-anonymous account with an email, a
-- published listing and a threshold no higher than today's price. They didn't check that the email was
-- verified: the app only offers saving to verified accounts and the worker only emails verified
-- addresses (rentcheck_private.alert_recipients), but the database itself allowed it. This makes the
-- database enforce it too.
--
-- Verification is read from auth.users.email_confirmed_at, which only Supabase Auth sets. It never comes
-- from user_metadata or the JWT, which users can edit or which can be stale.
--
-- Not changed: the select and delete policies (a renter can always see and turn off their own alerts),
-- the alert worker's role, grants and policies from 20261210054802, and rentcheck_private, which stays
-- closed to anon and authenticated.
begin;

-- Functions that row-level security policies call, and nothing else. Policies run as the signed-in
-- user, so `authenticated` needs usage here; the Data API doesn't expose this schema, so the function
-- can't be called over HTTP.
create schema if not exists rentcheck_policies;
revoke all on schema rentcheck_policies from public, anon;
grant usage on schema rentcheck_policies to authenticated;

-- Whether the signed-in user's email is verified. Security definer so a policy can read auth.users;
-- it only ever answers for auth.uid(), and is false when signed out.
create function rentcheck_policies.email_verified()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select u.email_confirmed_at is not null and coalesce(u.email, '') <> ''
    from auth.users u
    where u.id = (select auth.uid())
  ), false);
$$;
revoke all on function rentcheck_policies.email_verified() from public, anon;
grant execute on function rentcheck_policies.email_verified() to authenticated;

alter policy "Renters can save price alerts on available places"
  on public.rentcheck_price_alerts
  with check (
    (select auth.uid()) = user_id
    and coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false
    and coalesce((select auth.jwt()) ->> 'email', '') <> ''
    and (select rentcheck_policies.email_verified())
    and exists (
      select 1 from public.rentcheck_listings l
      where l.id = listing_id and l.status = 'published'
        and threshold <= public.rentcheck_listed_price(l.price, l.beds, basis)
    )
  );

alter policy "Renters can change their own price alerts"
  on public.rentcheck_price_alerts
  with check (
    (select auth.uid()) = user_id
    and coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false
    and coalesce((select auth.jwt()) ->> 'email', '') <> ''
    and (select rentcheck_policies.email_verified())
    and exists (
      select 1 from public.rentcheck_listings l
      where l.id = listing_id and l.status = 'published'
        and threshold <= public.rentcheck_listed_price(l.price, l.beds, basis)
    )
  );

commit;
