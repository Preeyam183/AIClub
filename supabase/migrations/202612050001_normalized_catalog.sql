begin;

create schema if not exists rentcheck_private;
revoke all on schema rentcheck_private from public, anon, authenticated;

create table rentcheck_private.properties (
  id bigint generated always as identity primary key,
  location_key jsonb not null unique,
  address text,
  complex_name text,
  area text,
  zip_code text,
  nearest_campus text,
  latitude double precision,
  longitude double precision
);
alter table rentcheck_private.properties enable row level security;

alter table public.listings add column property_id bigint references rentcheck_private.properties (id);

-- Keep accepting the original ingest shape during the transition. Only verified
-- property-site addresses may share a key across offers. Incomplete locations
-- remain tied to their source record, and location attributes stay lossless.
create function rentcheck_private.link_imported_property()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  location jsonb;
begin
  location := jsonb_build_array(
    case when new.source = 'property_site' and new.address ~ '^[[:digit:]]+\s' and new.zip_code is not null
      then null else new.source || ':' || new.source_id end,
    new.address, new.complex_name, new.area, new.zip_code, new.nearest_campus,
    new.latitude, new.longitude
  );
  insert into rentcheck_private.properties
    (location_key, address, complex_name, area, zip_code, nearest_campus, latitude, longitude)
  values (location, new.address, new.complex_name, new.area, new.zip_code,
    new.nearest_campus, new.latitude, new.longitude)
  on conflict (location_key) do nothing
  returning id into new.property_id;
  if new.property_id is null then
    select id into strict new.property_id from rentcheck_private.properties where location_key = location;
  end if;
  return new;
end;
$$;
revoke all on function rentcheck_private.link_imported_property() from public;
create trigger listings_link_property
before insert or update of address, complex_name, area, zip_code, nearest_campus, latitude, longitude
on public.listings for each row execute function rentcheck_private.link_imported_property();

update public.listings set address = address where property_id is null;
alter table public.listings alter column property_id set not null;
create index listings_property_idx on public.listings (property_id);

-- The owner-defined view is the deliberate allowlist across the private ingest
-- boundary. The underlying raw and cleaned tables have no public grants.
create or replace view public.rentcheck_imported_catalog with (security_barrier = true) as
select
  l.source, l.source_id,
  case when l.source = 'rentcast' then 'RentCast' else coalesce(r.community, 'Property website') end as source_name,
  case when l.source_url ~ '^https://[^[:space:]@]+(/[^[:space:]]*)?$' then l.source_url else null end as source_url,
  case when l.source = 'property_site' then p.address else null end as address,
  p.complex_name, p.area, p.zip_code, p.nearest_campus,
  l.listing_kind, l.price_monthly, l.price_basis, l.price_per_bed,
  l.bedrooms, l.start_date, l.furnished, l.income_restricted, l.eligibility_restricted,
  coalesce(l.source_tier, st.tier) as source_tier,
  l.status, l.posted_at::date as checked_on,
  l.price_max, l.bathrooms, l.square_feet
from public.listings l
join public.raw_posts r on (r.source, r.source_id) = (l.source, l.source_id)
join rentcheck_private.properties p on p.id = l.property_id
left join public.source_tiers st on st.source = r.community
where l.source in ('property_site', 'rentcast')
  and l.status = 'active'
  and l.listing_kind in ('sublet', 'lease_takeover', 'room_for_rent', 'unit_for_rent');

revoke all on public.market_stats from public, anon, authenticated;
grant select on public.source_tiers to anon, authenticated;
grant all on public.rentcheck_tour_jobs, public.rentcheck_published_tours, public.rentcheck_tour_cleanup to service_role;

-- This check and write share a row lock so that publishing cannot race a
-- listing status change or another publication.
create function public.rentcheck_set_published_tour(p_listing uuid, p_owner uuid, p_job uuid)
returns boolean language plpgsql set search_path = '' as $$
declare
  listing_state text;
begin
  select status into listing_state from public.rentcheck_listings
    where id = p_listing and owner_id = p_owner for update;
  if not found then return false; end if;
  if p_job is null then
    delete from public.rentcheck_published_tours where listing_id = p_listing;
    return true;
  end if;
  if listing_state <> 'published' or not exists (
    select 1 from public.rentcheck_tour_jobs
    where listing_id = p_listing and id = p_job and state = 'ready' and glb_path is not null
  ) then return false; end if;
  insert into public.rentcheck_published_tours (listing_id, job_id) values (p_listing, p_job)
    on conflict (listing_id) do update set job_id = excluded.job_id;
  return true;
end;
$$;
revoke all on function public.rentcheck_set_published_tour(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.rentcheck_set_published_tour(uuid, uuid, uuid) to service_role;

-- One call writes a validated batch and preserves referential integrity on error.
create function public.rentcheck_import_batch(payload jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  inserted integer;
  updated integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(650120201);
  select count(*) into inserted
    from pg_catalog.jsonb_populate_recordset(null::public.listings, payload->'offers') r
    where not exists (select 1 from public.listings l where (l.source,l.source_id) = (r.source,r.source_id));

  insert into public.raw_posts as current_row (
    source, source_id, community, url, title, body, raw_json, consent, posted_at
  )
  select
    r.source, r.source_id, r.community, r.url, r.title, r.body, r.raw_json, coalesce(r.consent, false),
    r.posted_at
  from pg_catalog.jsonb_populate_recordset(null::public.raw_posts, payload->'raw') r
  on conflict (source, source_id) do update set
    community = excluded.community, url = excluded.url, title = excluded.title, body = excluded.body,
    raw_json = excluded.raw_json, consent = excluded.consent, posted_at = excluded.posted_at
  where row(
    current_row.community, current_row.url, current_row.title, current_row.body, current_row.raw_json,
    current_row.consent, current_row.posted_at
  ) is distinct from row(
    excluded.community, excluded.url, excluded.title, excluded.body, excluded.raw_json, excluded.consent,
    excluded.posted_at
  );

  insert into public.listings as current_row (
    source, source_id, listing_kind, price_monthly, price_max, price_basis, price_per_bed, bedrooms,
    bathrooms, rooms_available, square_feet, furnished, utilities_included, parking, in_unit_laundry,
    start_date, end_date, lease_months, address, complex_name, area, zip_code, latitude, longitude,
    nearest_campus, mi_to_nearest_campus, property_type, status, posted_at, parse_method,
    parse_confidence, source_url, notes, income_restricted, eligibility_restricted, source_tier
  )
  select
    r.source, r.source_id, r.listing_kind, r.price_monthly, r.price_max, r.price_basis, r.price_per_bed,
    r.bedrooms, r.bathrooms, r.rooms_available, r.square_feet, r.furnished, r.utilities_included,
    r.parking, r.in_unit_laundry, r.start_date, r.end_date, r.lease_months, r.address, r.complex_name,
    r.area, r.zip_code, r.latitude, r.longitude, r.nearest_campus, r.mi_to_nearest_campus,
    r.property_type, coalesce(r.status, 'active'), r.posted_at, r.parse_method, r.parse_confidence,
    r.source_url, r.notes, coalesce(r.income_restricted, false), coalesce(r.eligibility_restricted,
    false), coalesce(r.source_tier, case r.source when 'rentcast' then 1 when 'property_site' then 3 else
    4 end)
  from pg_catalog.jsonb_populate_recordset(null::public.listings, payload->'offers') r
  on conflict (source, source_id) do update set
    listing_kind = excluded.listing_kind, price_monthly = excluded.price_monthly, price_max =
    excluded.price_max, price_basis = excluded.price_basis, price_per_bed = excluded.price_per_bed,
    bedrooms = excluded.bedrooms, bathrooms = excluded.bathrooms, rooms_available =
    excluded.rooms_available, square_feet = excluded.square_feet, furnished = excluded.furnished,
    utilities_included = excluded.utilities_included, parking = excluded.parking, in_unit_laundry =
    excluded.in_unit_laundry, start_date = excluded.start_date, end_date = excluded.end_date,
    lease_months = excluded.lease_months, address = excluded.address, complex_name =
    excluded.complex_name, area = excluded.area, zip_code = excluded.zip_code, latitude =
    excluded.latitude, longitude = excluded.longitude, nearest_campus = excluded.nearest_campus,
    mi_to_nearest_campus = excluded.mi_to_nearest_campus, property_type = excluded.property_type, status
    = excluded.status, posted_at = excluded.posted_at, parse_method = excluded.parse_method,
    parse_confidence = excluded.parse_confidence, source_url = excluded.source_url, notes =
    excluded.notes, income_restricted = excluded.income_restricted, eligibility_restricted =
    excluded.eligibility_restricted, source_tier = excluded.source_tier
  where row(
    current_row.listing_kind, current_row.price_monthly, current_row.price_max, current_row.price_basis,
    current_row.price_per_bed, current_row.bedrooms, current_row.bathrooms, current_row.rooms_available,
    current_row.square_feet, current_row.furnished, current_row.utilities_included, current_row.parking,
    current_row.in_unit_laundry, current_row.start_date, current_row.end_date, current_row.lease_months,
    current_row.address, current_row.complex_name, current_row.area, current_row.zip_code,
    current_row.latitude, current_row.longitude, current_row.nearest_campus,
    current_row.mi_to_nearest_campus, current_row.property_type, current_row.status,
    current_row.posted_at, current_row.parse_method, current_row.parse_confidence,
    current_row.source_url, current_row.notes, current_row.income_restricted,
    current_row.eligibility_restricted, current_row.source_tier
  ) is distinct from row(
    excluded.listing_kind, excluded.price_monthly, excluded.price_max, excluded.price_basis,
    excluded.price_per_bed, excluded.bedrooms, excluded.bathrooms, excluded.rooms_available,
    excluded.square_feet, excluded.furnished, excluded.utilities_included, excluded.parking,
    excluded.in_unit_laundry, excluded.start_date, excluded.end_date, excluded.lease_months,
    excluded.address, excluded.complex_name, excluded.area, excluded.zip_code, excluded.latitude,
    excluded.longitude, excluded.nearest_campus, excluded.mi_to_nearest_campus, excluded.property_type,
    excluded.status, excluded.posted_at, excluded.parse_method, excluded.parse_confidence,
    excluded.source_url, excluded.notes, excluded.income_restricted, excluded.eligibility_restricted,
    excluded.source_tier
  );
  get diagnostics updated = row_count;

  insert into public.source_tiers as current_row (
    source, tier, domain, kind, why_this_tier, how_we_use_it
  )
  select
    r.source, r.tier, r.domain, r.kind, r.why_this_tier, r.how_we_use_it
  from pg_catalog.jsonb_populate_recordset(null::public.source_tiers, payload->'tiers') r
  on conflict (source) do update set
    tier = excluded.tier, domain = excluded.domain, kind = excluded.kind, why_this_tier =
    excluded.why_this_tier, how_we_use_it = excluded.how_we_use_it
  where row(
    current_row.tier, current_row.domain, current_row.kind, current_row.why_this_tier,
    current_row.how_we_use_it
  ) is distinct from row(
    excluded.tier, excluded.domain, excluded.kind, excluded.why_this_tier, excluded.how_we_use_it
  );

  insert into public.market_stats as current_row (
    zip_code, bedrooms, rentcast_updated_at, median_rent, average_rent, min_rent, max_rent,
    median_rent_per_sqft, total_listings
  )
  select
    r.zip_code, r.bedrooms, r.rentcast_updated_at, r.median_rent, r.average_rent, r.min_rent, r.max_rent,
    r.median_rent_per_sqft, r.total_listings
  from pg_catalog.jsonb_populate_recordset(null::public.market_stats, payload->'market') r
  on conflict (zip_code, bedrooms, rentcast_updated_at) do update set
    median_rent = excluded.median_rent, average_rent = excluded.average_rent, min_rent =
    excluded.min_rent, max_rent = excluded.max_rent, median_rent_per_sqft =
    excluded.median_rent_per_sqft, total_listings = excluded.total_listings
  where row(
    current_row.median_rent, current_row.average_rent, current_row.min_rent, current_row.max_rent,
    current_row.median_rent_per_sqft, current_row.total_listings
  ) is distinct from row(
    excluded.median_rent, excluded.average_rent, excluded.min_rent, excluded.max_rent,
    excluded.median_rent_per_sqft, excluded.total_listings
  );

  return jsonb_build_object('inserted', inserted, 'updated', updated - inserted,
    'unchanged', coalesce(jsonb_array_length(payload->'offers'), 0) - updated);
end;
$$;
revoke all on function public.rentcheck_import_batch(jsonb) from public, anon, authenticated;
grant execute on function public.rentcheck_import_batch(jsonb) to service_role;
grant select, insert, update on public.raw_posts, public.listings, public.source_tiers, public.market_stats to service_role;
grant usage, select on sequence public.raw_posts_id_seq, public.listings_id_seq, public.market_stats_id_seq to service_role;

create function public.rentcheck_allocate_tour(p_listing uuid, p_owner uuid, p_upload uuid, p_type text, p_size bigint)
returns public.rentcheck_tour_jobs language plpgsql set search_path = '' as $$
declare
  job public.rentcheck_tour_jobs;
  job_id uuid := gen_random_uuid();
begin
  perform 1 from public.rentcheck_listings where id = p_listing and owner_id = p_owner for update;
  if not found then return null; end if;
  update public.rentcheck_tour_jobs
  set state = 'failed', stage = null, error_code = 'upload_expired', updated_at = now()
  where listing_id = p_listing and state = 'awaiting_upload' and created_at <= now() - interval '2 hours';

  select * into job from public.rentcheck_tour_jobs where listing_id = p_listing and client_upload_id = p_upload;
  if found then
    if job.file_size <> p_size or job.content_type <> p_type or job.state <> 'awaiting_upload' then
      raise exception 'upload_closed' using errcode = '23505';
    end if;
    return job;
  end if;

  insert into public.rentcheck_tour_jobs
    (id, listing_id, client_upload_id, content_type, file_size, source_path, state, stage)
    values (job_id, p_listing, p_upload, p_type, p_size,
      p_listing || '/' || job_id || '/source.' || case when p_type = 'video/mp4' then 'mp4' else 'mov' end,
      'awaiting_upload', 'uploading')
  returning * into job;
  return job;
end;
$$;
revoke all on function public.rentcheck_allocate_tour(uuid, uuid, uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.rentcheck_allocate_tour(uuid, uuid, uuid, text, bigint) to service_role;

create function rentcheck_private.schedule_abandoned_upload_cleanup()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.rentcheck_tour_cleanup (bucket, object_path, due_at)
  values ('rentcheck-tour-sources', old.source_path, greatest(now(), old.created_at + interval '30 hours'))
  on conflict (bucket, object_path) do nothing;
  return new;
end;
$$;
revoke all on function rentcheck_private.schedule_abandoned_upload_cleanup() from public;
create trigger rentcheck_abandoned_upload_cleanup
after update of state on public.rentcheck_tour_jobs for each row
when (old.state = 'awaiting_upload' and new.state = 'failed')
execute function rentcheck_private.schedule_abandoned_upload_cleanup();

create function public.rentcheck_public_tour(p_listing uuid)
returns table (id uuid, glb_path text) language sql stable set search_path = '' as $$
  select job.id, job.glb_path from public.rentcheck_published_tours published
  join public.rentcheck_listings listing on listing.id = published.listing_id
  join public.rentcheck_tour_jobs job on job.id = published.job_id
  where listing.id = p_listing and listing.status = 'published' and job.state = 'ready' and job.glb_path is not null
$$;
revoke all on function public.rentcheck_public_tour(uuid) from public, anon, authenticated;
grant execute on function public.rentcheck_public_tour(uuid) to service_role;
grant select on public.rentcheck_listings to service_role;

create table rentcheck_private.assistant_requests (
  user_id uuid not null,
  requested_at timestamptz not null default now()
);
alter table rentcheck_private.assistant_requests enable row level security;

create function public.rentcheck_allow_assistant_request(p_user uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(650120202);
  delete from rentcheck_private.assistant_requests where requested_at <= now() - interval '1 day';
  if (select count(*) from rentcheck_private.assistant_requests) >= 100 or
    (select count(*) from rentcheck_private.assistant_requests
      where user_id = p_user and requested_at > now() - interval '1 hour') >= 10
  then return false; end if;
  insert into rentcheck_private.assistant_requests (user_id) values (p_user);
  return true;
end;
$$;
revoke all on function public.rentcheck_allow_assistant_request(uuid) from public, anon, authenticated;
grant execute on function public.rentcheck_allow_assistant_request(uuid) to service_role;

commit;
