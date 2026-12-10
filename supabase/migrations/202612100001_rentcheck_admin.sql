-- Admin portal: who is an admin, and the decisions admins make about listings.
-- Everyone can read decisions (Browse needs them to hide listings and show attached photos);
-- only admins can write them. Admin membership is managed from the SQL editor or the service role.

create table if not exists public.rentcheck_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  created_at timestamptz not null default now()
);
alter table public.rentcheck_admins enable row level security;

create or replace function public.rentcheck_is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.rentcheck_admins where user_id = (select auth.uid()));
$$;
revoke all on function public.rentcheck_is_admin() from public;
grant execute on function public.rentcheck_is_admin() to anon, authenticated;

drop policy if exists "Admins can see the admin list" on public.rentcheck_admins;
create policy "Admins can see the admin list" on public.rentcheck_admins
  for select to authenticated using (user_id = (select auth.uid()) or public.rentcheck_is_admin());
grant select on public.rentcheck_admins to authenticated;

create table if not exists public.rentcheck_admin_reviews (
  listing_key text primary key check (char_length(listing_key) between 1 and 300),
  status text check (status in ('approved', 'hidden')),
  photo_url text check (photo_url is null or (photo_url ~ '^https://' and char_length(photo_url) <= 2000)),
  tier smallint check (tier between 1 and 5),
  note text check (note is null or char_length(note) <= 1000),
  updated_by uuid references auth.users(id) on delete set null default auth.uid(),
  updated_at timestamptz not null default now()
);
alter table public.rentcheck_admin_reviews enable row level security;

drop policy if exists "Anyone can read admin decisions" on public.rentcheck_admin_reviews;
create policy "Anyone can read admin decisions" on public.rentcheck_admin_reviews
  for select to anon, authenticated using (true);
drop policy if exists "Admins can add decisions" on public.rentcheck_admin_reviews;
create policy "Admins can add decisions" on public.rentcheck_admin_reviews
  for insert to authenticated with check (public.rentcheck_is_admin());
drop policy if exists "Admins can change decisions" on public.rentcheck_admin_reviews;
create policy "Admins can change decisions" on public.rentcheck_admin_reviews
  for update to authenticated using (public.rentcheck_is_admin()) with check (public.rentcheck_is_admin());
drop policy if exists "Admins can remove decisions" on public.rentcheck_admin_reviews;
create policy "Admins can remove decisions" on public.rentcheck_admin_reviews
  for delete to authenticated using (public.rentcheck_is_admin());
revoke all on public.rentcheck_admin_reviews from anon;
revoke all on public.rentcheck_admins from anon;
grant select on public.rentcheck_admin_reviews to anon, authenticated;
grant insert, update, delete on public.rentcheck_admin_reviews to authenticated;

-- First admins: anyone with these emails who has signed in at least once. Add more the same way.
insert into public.rentcheck_admins (user_id, email)
select id, email from auth.users
where lower(email) in ('as4846@scarletmail.rutgers.edu', 'atharvasasankar475@gmail.com')
on conflict (user_id) do nothing;

-- Invited admins: anyone who later signs up with one of these emails becomes an admin automatically.
create table if not exists public.rentcheck_admin_invites (email text primary key check (email = lower(email)));
alter table public.rentcheck_admin_invites enable row level security;
revoke all on public.rentcheck_admin_invites from anon, authenticated;
insert into public.rentcheck_admin_invites (email) values ('as4846@scarletmail.rutgers.edu'), ('atharvasasankar475@gmail.com') on conflict do nothing;

create or replace function public.rentcheck_claim_admin_invite()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.rentcheck_admin_invites where email = lower(new.email)) then
    insert into public.rentcheck_admins (user_id, email) values (new.id, new.email) on conflict (user_id) do nothing;
  end if;
  return new;
end;
$$;
revoke all on function public.rentcheck_claim_admin_invite() from public, anon, authenticated;
drop trigger if exists rentcheck_claim_admin_invite on auth.users;
create trigger rentcheck_claim_admin_invite after insert or update of email on auth.users
  for each row execute function public.rentcheck_claim_admin_invite();
