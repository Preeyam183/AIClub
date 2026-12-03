-- RentCheck NB: source reliability tiers (1 = most reliable, 5 = don't trust)
-- Run after 001_rentcheck_schema.sql

alter table public.listings
  add column if not exists source_tier smallint check (source_tier between 1 and 5);

-- Fill the tier automatically for sources that always have the same tier,
-- so the Reddit / RentCast / submission loaders don't need to change.
create or replace function public.default_source_tier() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.source_tier is null then
    new.source_tier := case new.source
      when 'rentcast' then 1
      when 'property_site' then 3   -- curated rows normally carry their own tier; 3 is the safe fallback
      when 'reddit' then 4
      when 'facebook_submitted' then 4
      when 'team_collected' then 4
      when 'survey' then 4
      else 4
    end;
  end if;
  return new;
end $$;

drop trigger if exists listings_default_tier on public.listings;
create trigger listings_default_tier before insert or update on public.listings
for each row execute function public.default_source_tier();

update public.listings set source_tier = null where source_tier is null; -- fires the trigger for existing rows

-- Reference table the app can show ("Why is this Tier 2?")
create table if not exists public.source_tiers (
  source        text primary key,
  tier          smallint not null check (tier between 1 and 5),
  domain        text,
  kind          text,
  why_this_tier text,
  how_we_use_it text
);
alter table public.source_tiers enable row level security;
drop policy if exists "app can read source tiers" on public.source_tiers;
create policy "app can read source tiers" on public.source_tiers for select to anon, authenticated using (true);

-- Price model only learns from tiers 1-3 and active listings
create or replace view public.listings_for_model with (security_invoker = true) as
select * from public.listings
where price_monthly between 300 and 15000
  and listing_kind <> 'seeking'
  and not income_restricted
  and coalesce(source_tier, 4) <= 3
  and coalesce(status, 'active') = 'active';

create index if not exists listings_tier_idx on public.listings (source_tier);
