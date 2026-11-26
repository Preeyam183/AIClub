begin;

create table public.rentcheck_tour_jobs (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.rentcheck_listings(id) on delete cascade,
  client_upload_id uuid not null,
  content_type text not null check (content_type in ('video/mp4', 'video/quicktime')),
  file_size bigint not null check (file_size between 1 and 41943040),
  source_path text not null unique,
  state text not null check (state in ('awaiting_upload', 'queued', 'processing', 'ready', 'failed')),
  stage text,
  error_code text,
  attempt smallint not null default 0 check (attempt between 0 and 2),
  lease_token uuid,
  lease_until timestamptz,
  glb_path text,
  manifest_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (listing_id, client_upload_id),
  unique (listing_id, id),
  check ((state = 'processing') = (lease_token is not null and lease_until is not null)),
  check ((glb_path is null) = (manifest_path is null)),
  check (glb_path is null or state = 'ready')
);

create unique index rentcheck_tour_one_active_job on public.rentcheck_tour_jobs (listing_id)
where state in ('awaiting_upload', 'queued', 'processing');
create index rentcheck_tour_jobs_queue on public.rentcheck_tour_jobs (created_at, id)
where state in ('queued', 'processing');
create index rentcheck_tour_jobs_upload_expiry on public.rentcheck_tour_jobs (created_at)
where state = 'awaiting_upload';

create table public.rentcheck_published_tours (
  listing_id uuid primary key references public.rentcheck_listings(id) on delete cascade,
  job_id uuid not null,
  foreign key (listing_id, job_id) references public.rentcheck_tour_jobs(listing_id, id) on delete cascade
);

create table public.rentcheck_tour_cleanup (
  bucket text not null,
  object_path text not null,
  due_at timestamptz not null,
  primary key (bucket, object_path)
);
create index rentcheck_tour_cleanup_due on public.rentcheck_tour_cleanup (due_at);

-- Authenticated and anonymous clients reach tours through the API. These tables
-- and both buckets intentionally have no client-facing grants or RLS policies.
alter table public.rentcheck_tour_jobs enable row level security;
alter table public.rentcheck_published_tours enable row level security;
alter table public.rentcheck_tour_cleanup enable row level security;
revoke all on public.rentcheck_tour_jobs, public.rentcheck_published_tours, public.rentcheck_tour_cleanup from public, anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('rentcheck-tour-sources', 'rentcheck-tour-sources', false, 41943040, array['video/mp4', 'video/quicktime']),
  ('rentcheck-tour-assets', 'rentcheck-tour-assets', false, 41943040, array['model/gltf-binary', 'application/json']);

-- Before a parent listing deletion cascades, preserve durable cleanup work even
-- though the database cannot delete the corresponding files through SQL.
create function public.rentcheck_queue_deleted_tour_cleanup()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.rentcheck_tour_cleanup (bucket, object_path, due_at)
  values ('rentcheck-tour-sources', old.source_path, greatest(now(), old.created_at + interval '30 hours'))
  on conflict (bucket, object_path) do nothing;

  if old.glb_path is not null then
    insert into public.rentcheck_tour_cleanup (bucket, object_path, due_at)
    values ('rentcheck-tour-assets', old.glb_path, now()),
           ('rentcheck-tour-assets', old.manifest_path, now())
    on conflict (bucket, object_path) do nothing;
  end if;
  return old;
end;
$$;
revoke execute on function public.rentcheck_queue_deleted_tour_cleanup() from public, anon, authenticated;
create trigger rentcheck_deleted_tour_cleanup after delete on public.rentcheck_tour_jobs
for each row execute procedure public.rentcheck_queue_deleted_tour_cleanup();

commit;
