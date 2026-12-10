import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import type { Query } from '../jobs/priceAlertCheck.ts';

/**
 * Every migration in local Postgres (PGlite) with minimal Supabase Auth and Storage stand-ins,
 * including auth.users.email_confirmed_at, which marks a verified email. Test data only.
 */
export const MIGRATIONS = [
  '202611070001_initial_rentcheck.sql',
  '202611260001_rentcheck_tours.sql',
  '202612030001_rentcheck_imported_catalog.sql',
  '202612040001_rentcheck_price_alerts.sql',
  '202612040002_rentcheck_price_alert_deliveries.sql',
  '202612050001_normalized_catalog.sql',
  '202612100001_rentcheck_admin.sql',
  '20261210054802_rentcheck_alert_worker_role.sql',
  '20261210063820_rentcheck_alerts_require_verified_email.sql',
];

export async function createLocalDb() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, aud text, role text);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
    $$;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
    alter table storage.objects enable row level security;
    create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1, '/') $$;
    grant usage on schema public, auth, storage to anon, authenticated;
    grant all on storage.objects to anon, authenticated;
    -- Like Supabase: new tables in public are granted to the API roles by default.
    alter default privileges in schema public grant all on tables to anon, authenticated;
  `);
  for (const file of MIGRATIONS) await db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));

  /** Act as a signed-in user (row-level security applies), or as a signed-out visitor with null. */
  async function asUser(id: string | null) {
    await db.exec('reset role');
    const email = id ? (await db.query<{ email: string }>('select email from auth.users where id = $1', [id])).rows[0]?.email ?? '' : '';
    const claims = id ? { sub: id, role: 'authenticated', email } : {};
    await db.query("select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', $2, false)", [id ?? '', JSON.stringify(claims)]);
    await db.exec(id ? 'set role authenticated' : 'set role anon');
  }
  /** The privileged database role a server-side job would use. */
  const query = (async (sql: string, params: unknown[] = []) => {
    await db.exec('reset role');
    return db.query(sql, params);
  }) as Query;

  return { db, asUser, query };
}
