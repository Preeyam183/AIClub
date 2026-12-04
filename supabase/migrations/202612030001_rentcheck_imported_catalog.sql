begin;

-- RentCheck NB: data pipeline schema
-- raw_posts     -> every post/listing exactly as collected (PII already stripped), one row per source item
-- listings      -> cleaned, structured version of each raw post, one column per field
-- market_stats  -> RentCast ZIP-level rent benchmarks by bedroom count

-- 1. Raw layer -------------------------------------------------------------
create table if not exists public.raw_posts (
    id            bigint generated always as identity primary key,
    source        text not null check (source in ('reddit', 'facebook_submitted', 'survey', 'rentcast')),
    source_id     text not null,                 -- reddit post id, rentcast listing id, submission id
    community     text,                          -- subreddit or facebook group name
    url           text,
    title         text,
    body          text,                          -- emails / phones / handles removed before insert
    raw_json      jsonb,                         -- full API record for rentcast
    consent       boolean not null default false,-- true for public API data or explicit poster consent
    posted_at     timestamptz,
    collected_at  timestamptz not null default now(),
    unique (source, source_id)
);

-- 2. Clean layer -----------------------------------------------------------
create table if not exists public.listings (
    id                  bigint generated always as identity primary key,
    source              text not null,
    source_id           text not null,
    listing_kind        text check (listing_kind in ('sublet', 'lease_takeover', 'room_for_rent', 'unit_for_rent', 'seeking', 'unknown')),
    price_monthly       numeric(8,2),
    price_basis         text check (price_basis in ('per_room', 'per_unit', 'unknown')),
    price_per_bed       numeric(8,2),
    bedrooms            numeric(3,1),          -- 0 = studio
    bathrooms           numeric(3,1),
    rooms_available     smallint,
    square_feet         integer,
    furnished           boolean,
    utilities_included  boolean,
    parking             boolean,
    in_unit_laundry     boolean,
    start_date          date,
    end_date            date,
    lease_months        smallint,
    complex_name        text,                  -- e.g. The Standard, The Yard
    area                text,                  -- e.g. College Ave, Easton Ave, Highland Park
    zip_code            text,
    latitude            double precision,
    longitude           double precision,
    nearest_campus      text,
    mi_to_nearest_campus numeric(5,2),
    property_type       text,
    status              text default 'active',
    posted_at           timestamptz,
    parse_method        text check (parse_method in ('api', 'regex', 'llm')),
    parse_confidence    numeric(3,2),          -- 0-1, share of key fields found
    created_at          timestamptz not null default now(),
    updated_at          timestamptz not null default now(),
    unique (source, source_id),
    foreign key (source, source_id) references public.raw_posts (source, source_id) on delete cascade
);

create index if not exists listings_kind_idx  on public.listings (listing_kind);
create index if not exists listings_area_idx  on public.listings (area);
create index if not exists listings_beds_idx  on public.listings (bedrooms);
create index if not exists listings_posted_idx on public.listings (posted_at desc);

-- 3. Market benchmarks -----------------------------------------------------
create table if not exists public.market_stats (
    id                    bigint generated always as identity primary key,
    zip_code              text not null,
    bedrooms              smallint not null,
    median_rent           numeric(8,2),
    average_rent          numeric(8,2),
    min_rent              numeric(8,2),
    max_rent              numeric(8,2),
    median_rent_per_sqft  numeric(6,2),
    total_listings        integer,
    rentcast_updated_at   date not null,
    pulled_at             timestamptz not null default now(),
    unique (zip_code, bedrooms, rentcast_updated_at)
);

-- Keep updated_at fresh
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;

drop trigger if exists listings_touch on public.listings;
create trigger listings_touch before update on public.listings
for each row execute function public.touch_updated_at();

-- Handy view for the price model: sane prices only
create or replace view public.listings_for_model with (security_invoker = true) as
select * from public.listings
where price_monthly between 300 and 15000
  and listing_kind <> 'seeking';

-- Security: raw posts are private (service key only); clean data is read-only for the app
alter table public.raw_posts    enable row level security;
alter table public.listings     enable row level security;
alter table public.market_stats enable row level security;

drop policy if exists "app can read listings" on public.listings;
create policy "app can read listings" on public.listings for select to anon, authenticated using (true);

drop policy if exists "app can read market stats" on public.market_stats;
create policy "app can read market stats" on public.market_stats for select to anon, authenticated using (true);
-- no policies on raw_posts = no anon/authenticated access; the pipeline writes with the service role key

-- Repair deployments that ran the earlier pipeline schema by hand.
alter table public.raw_posts drop constraint if exists raw_posts_source_check;
alter table public.raw_posts add constraint raw_posts_source_check
  check (source in ('reddit', 'facebook_submitted', 'survey', 'rentcast', 'property_site'));
alter table public.listings drop constraint if exists listings_parse_method_check;
alter table public.listings add constraint listings_parse_method_check
  check (parse_method in ('api', 'regex', 'llm', 'manual'));
alter table public.listings
  add column if not exists price_max numeric(8,2),
  add column if not exists address text,
  add column if not exists source_url text,
  add column if not exists notes text,
  add column if not exists income_restricted boolean not null default false,
  add column if not exists eligibility_restricted boolean not null default false;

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
  and not eligibility_restricted
  and coalesce(source_tier, 4) <= 3
  and status = 'active'
  and posted_at >= (current_date - interval '6 months')
  and posted_at < (current_date + interval '1 day');

create index if not exists listings_tier_idx on public.listings (source_tier);

-- Import tables are managed by the service role. The public view projects only
-- fields collected from property sites or the licensed RentCast feed.
revoke all on public.raw_posts, public.listings, public.listings_for_model from public, anon, authenticated;
drop policy if exists "app can read listings" on public.listings;

create or replace view public.rentcheck_imported_catalog with (security_barrier = true) as
select
  l.source, l.source_id,
  case when l.source = 'rentcast' then 'RentCast' else coalesce(r.community, 'Property website') end as source_name,
  case when l.source_url ~ '^https://[^[:space:]]+$' then l.source_url else null end as source_url,
  case when l.source = 'property_site' then l.address else null end as address,
  l.complex_name, l.area, l.zip_code, l.nearest_campus,
  l.listing_kind, l.price_monthly, l.price_basis, l.price_per_bed,
  l.bedrooms, l.start_date, l.furnished, l.income_restricted, l.eligibility_restricted, l.source_tier,
  l.status, l.posted_at::date as checked_on
from public.listings l
join public.raw_posts r on (r.source, r.source_id) = (l.source, l.source_id)
where l.source in ('property_site', 'rentcast')
  and l.status = 'active'
  and l.listing_kind in ('sublet', 'lease_takeover', 'room_for_rent', 'unit_for_rent');

revoke all on public.rentcheck_imported_catalog from public, anon, authenticated;
grant select on public.rentcheck_imported_catalog to anon, authenticated;

commit;
