import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { alertSaveErrorText, listAlerts, saveAlert, turnOffAlert } from '../../src/lib/alertStore';

// The price-alert migration in local Postgres with the same minimal Supabase Auth shims as
// rls.test.ts. The app's own alertStore functions run through a small stand-in for PostgREST that
// issues the SQL PostgREST would, as the signed-in role, so row-level security is what's tested.
const db = new PGlite();
const owner = '11111111-1111-4111-8111-111111111111';
const renter = '22222222-2222-4222-8222-222222222222';
const stranger = '33333333-3333-4333-8333-333333333333';
const noEmail = '44444444-4444-4444-8444-444444444444';
const threeBed = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; // $2,000 total, 3 beds: $667 per bed
const studio = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'; // $1,500 total, studio
const rented = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

async function asUser(id: string | null, claims: Record<string, unknown> = {}) {
  await db.exec('reset role');
  const all = id ? { sub: id, role: 'authenticated', email: `${id}@example.com`, ...claims } : {};
  await db.query("select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', $2, false)", [id ?? '', JSON.stringify(all)]);
  await db.exec(id ? 'set role authenticated' : 'set role anon');
}
async function asAdmin<T>(sql: string, params: unknown[] = []) {
  await db.exec('reset role');
  return (await db.query<T>(sql, params)).rows;
}

type Result = { data: unknown; error: { message: string; code?: string } | null };
const ident = (name: string) => { if (!/^[a-z_]+$/.test(name)) throw new Error(`bad identifier ${name}`); return name; };
const columns = (list: string) => list.split(',').map(column => ident(column.trim())).join(', ');
async function run(sql: string, params: unknown[]): Promise<Result> {
  try { return { data: (await db.query(sql, params)).rows, error: null }; }
  catch (error) { return { data: null, error: { message: (error as Error).message, code: (error as { code?: string }).code } }; }
}

/** Just the supabase-js calls alertStore makes, translated to PostgREST's SQL. */
function localClient(failAfterCommit = { times: 0 }): SupabaseClient {
  return {
    from(table: string) {
      const target = `public.${ident(table)}`;
      return {
        upsert(row: Record<string, unknown>, { onConflict }: { onConflict: string }) {
          const keys = Object.keys(row).map(ident);
          const sql = `insert into ${target} (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')})
            on conflict (${columns(onConflict)}) do update set ${keys.map(key => `${key} = excluded.${key}`).join(', ')}`;
          return { select: (cols: string) => ({ single: async (): Promise<Result> => {
            const result = await run(`${sql} returning ${columns(cols)}`, Object.values(row));
            if (!result.error && failAfterCommit.times > 0) {
              failAfterCommit.times -= 1; // the save reached the database, but the response was lost
              return { data: null, error: { message: 'TypeError: Failed to fetch' } };
            }
            return result.error ? result : { data: (result.data as unknown[])[0], error: null };
          } }) };
        },
        select(cols: string) {
          return { order: (column: string, { ascending }: { ascending: boolean }) =>
            run(`select ${columns(cols)} from ${target} order by ${ident(column)} ${ascending ? 'asc' : 'desc'}`, []) };
        },
        delete() {
          return { eq: (column: string, value: unknown) => ({ select: (cols: string) =>
            run(`delete from ${target} where ${ident(column)} = $1 returning ${columns(cols)}`, [value]) }) };
        },
      };
    },
  } as unknown as SupabaseClient;
}
const client = localClient();
const alertCount = async () => (await asAdmin<{ n: number }>('select count(*)::int as n from public.rentcheck_price_alerts'))[0].n;

beforeAll(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users (id uuid primary key, email text, aud text, role text);
    insert into auth.users(id) values ('${owner}'), ('${renter}'), ('${stranger}'), ('${noEmail}');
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
  for (const file of ['202611070001_initial_rentcheck.sql', '202611260001_rentcheck_tours.sql', '202612040001_rentcheck_price_alerts.sql']) {
    await db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  await asUser(owner);
  const insert = `insert into public.rentcheck_listings
    (id,owner_id,title,description,address,city,state,price,beds,baths,sqft,listing_type,available_from,images,host_name,status)
    values ($1,$2,$3,'A spacious and comfortable apartment with plenty of natural light.',$4,'New Brunswick','NJ',$5,$6,1,780,'Lease','2026-12-01',array['https://example.com/photo.jpg'],'Alex',$7)`;
  await db.query(insert, [threeBed, owner, 'Three bedrooms on Maple', '42 Maple Street', 2000, 3, 'published']);
  await db.query(insert, [studio, owner, 'Bright studio on Oak', '7 Oak Street', 1500, 0, 'published']);
  await db.query(insert, [rented, owner, 'Rented place on Elm', '9 Elm Street', 1700, 1, 'rented']);
}, 30000);
afterAll(async () => { await db.close(); });

describe('price-drop alerts: saving', () => {
  it('signed-out visitors can’t save or read alerts', async () => {
    await asUser(null);
    await expect(saveAlert(client, { userId: renter, listingId: threeBed, basis: 'total', threshold: 1900 })).rejects.toMatchObject({ code: '42501' });
    await expect(listAlerts(client)).rejects.toMatchObject({ code: '42501' });
    await expect(db.query('insert into public.rentcheck_price_alerts(user_id,listing_id,basis,threshold) values ($1,$2,$3,$4)', [renter, threeBed, 'total', 1900])).rejects.toThrow(/permission denied/);
    expect(alertSaveErrorText({ code: '42501', message: 'permission denied for table rentcheck_price_alerts' })).toMatch(/^RentCheck couldn’t save this alert/);
    expect(await alertCount()).toBe(0);
  });

  it('saves the account ID, listing ID, basis and threshold, and nothing else', async () => {
    await asUser(renter);
    const saved = await saveAlert(client, { userId: renter, listingId: threeBed, basis: 'per_bed', threshold: 600 });
    expect(saved).toMatchObject({ listing_id: threeBed, basis: 'per_bed', threshold: 600 });
    const rows = await asAdmin<Record<string, unknown>>('select * from public.rentcheck_price_alerts');
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(['basis', 'created_at', 'id', 'listing_id', 'threshold', 'user_id']);
    expect(rows[0]).toMatchObject({ user_id: renter, listing_id: threeBed, basis: 'per_bed', threshold: 600 });
  });

  it('accepts today’s price as the “any drop” baseline and fires only strictly below it', async () => {
    await asUser(renter);
    // $2,000 / 3 beds rounds to $667 per bed, as the site shows it.
    await saveAlert(client, { userId: renter, listingId: threeBed, basis: 'per_bed', threshold: 667 });
    await expect(saveAlert(client, { userId: renter, listingId: threeBed, basis: 'per_bed', threshold: 668 })).rejects.toMatchObject({ code: '42501' });
    await saveAlert(client, { userId: renter, listingId: studio, basis: 'total', threshold: 1500 });
    const due = `select a.listing_id, public.rentcheck_listed_price(l.price, l.beds, a.basis) < a.threshold as due
      from public.rentcheck_price_alerts a join public.rentcheck_listings l on l.id = a.listing_id order by l.price`;
    expect(await asAdmin(due)).toEqual([{ listing_id: studio, due: false }, { listing_id: threeBed, due: false }]);
    await asAdmin('update public.rentcheck_listings set price = 1499 where id = $1', [studio]);
    expect(await asAdmin(due)).toEqual([{ listing_id: studio, due: true }, { listing_id: threeBed, due: false }]);
    await asAdmin('update public.rentcheck_listings set price = 1500 where id = $1', [studio]);
  });

  it('won’t save an alert on a rented place, or for anonymous or email-less accounts', async () => {
    await asUser(renter);
    await expect(saveAlert(client, { userId: renter, listingId: rented, basis: 'total', threshold: 1600 })).rejects.toMatchObject({ code: '42501' });
    await asUser(stranger, { is_anonymous: true });
    await expect(saveAlert(client, { userId: stranger, listingId: studio, basis: 'total', threshold: 1400 })).rejects.toMatchObject({ code: '42501' });
    await asUser(noEmail, { email: '' });
    await expect(saveAlert(client, { userId: noEmail, listingId: studio, basis: 'total', threshold: 1400 })).rejects.toMatchObject({ code: '42501' });
  });
});

describe('price-drop alerts: duplicates, retries and failures', () => {
  it('saving the same alert twice keeps one alert', async () => {
    await asUser(renter);
    const before = await alertCount();
    const first = await saveAlert(client, { userId: renter, listingId: studio, basis: 'total', threshold: 1400 });
    const second = await saveAlert(client, { userId: renter, listingId: studio, basis: 'total', threshold: 1400 });
    expect(second.id).toBe(first.id);
    const [a, b] = await Promise.all([1, 2].map(() => saveAlert(client, { userId: renter, listingId: studio, basis: 'total', threshold: 1400 })));
    expect(a.id).toBe(first.id);
    expect(b.id).toBe(first.id);
    expect(await alertCount()).toBe(before);
    // Saving again with new settings replaces the alert instead of adding one.
    const changed = await saveAlert(client, { userId: renter, listingId: studio, basis: 'total', threshold: 1300 });
    expect(changed).toMatchObject({ id: first.id, threshold: 1300 });
    expect(await alertCount()).toBe(before);
    // The database itself refuses a second row for the same renter and listing.
    await expect(db.query('insert into public.rentcheck_price_alerts(user_id,listing_id,basis,threshold) values ($1,$2,$3,$4)', [renter, studio, 'total', 1200])).rejects.toThrow(/duplicate key/);
  });

  it('a failed save stores nothing, and its retry saves once', async () => {
    await asUser(stranger);
    // Rejected: the threshold is above today's price (as if the price fell since the preview).
    const failed = saveAlert(client, { userId: stranger, listingId: studio, basis: 'total', threshold: 1600 });
    await expect(failed).rejects.toMatchObject({ code: '42501' });
    expect(alertSaveErrorText(await failed.catch(error => error))).toBe('RentCheck couldn’t save this alert. The place may have been taken down or its price may have changed. Refresh the page and try again.');
    expect(await listAlerts(client)).toEqual([]);

    // The save reaches the database but the response is lost; the retry must not add a second alert.
    const flaky = localClient({ times: 1 });
    const lost = await saveAlert(flaky, { userId: stranger, listingId: studio, basis: 'total', threshold: 1450 }).catch(error => error);
    expect(alertSaveErrorText(lost)).toBe('Couldn’t reach RentCheck. Check your connection and try again.');
    const retried = await saveAlert(flaky, { userId: stranger, listingId: studio, basis: 'total', threshold: 1450 });
    expect(await listAlerts(client)).toEqual([expect.objectContaining({ id: retried.id, listing_id: studio, threshold: 1450 })]);
  });

  it('rejects invalid thresholds before sending', async () => {
    await asUser(renter);
    for (const threshold of [0, 1100.5, 200000]) {
      await expect(saveAlert(client, { userId: renter, listingId: studio, basis: 'total', threshold })).rejects.toThrow('That alert price isn’t valid.');
    }
  });
});

describe('price-drop alerts: privacy and turning off', () => {
  it('one renter can’t read, change, take over or cancel another renter’s alerts', async () => {
    await asUser(renter);
    const mine = await listAlerts(client);
    expect(mine.map(alert => alert.listing_id).sort()).toEqual([threeBed, studio].sort());

    await asUser(stranger);
    expect((await listAlerts(client)).every(alert => !mine.some(other => other.id === alert.id))).toBe(true);
    for (const alert of mine) await turnOffAlert(client, alert.id); // silently matches nothing
    expect((await db.query('update public.rentcheck_price_alerts set threshold = 1 where user_id = $1 returning id', [renter])).rows).toHaveLength(0);
    await expect(saveAlert(client, { userId: renter, listingId: threeBed, basis: 'total', threshold: 1000 })).rejects.toMatchObject({ code: '42501' });

    await asUser(renter);
    expect((await listAlerts(client)).map(alert => alert.id).sort()).toEqual(mine.map(alert => alert.id).sort());
    expect((await listAlerts(client)).find(alert => alert.listing_id === threeBed)?.threshold).toBe(667);
    // Nor can a renter hand their alert to someone else.
    await expect(db.query('update public.rentcheck_price_alerts set user_id = $1 where listing_id = $2', [stranger, threeBed])).rejects.toThrow(/row-level security/);
  });

  it('a renter can turn off their own alert', async () => {
    await asUser(renter);
    const [first, ...rest] = await listAlerts(client);
    await turnOffAlert(client, first.id);
    expect((await listAlerts(client)).map(alert => alert.id)).toEqual(rest.map(alert => alert.id));
    await turnOffAlert(client, first.id); // turning it off again is harmless
  });

  it('removes alerts when the listing is deleted', async () => {
    await asUser(owner);
    await db.query('delete from public.rentcheck_listings where id in ($1, $2)', [threeBed, studio]);
    expect(await alertCount()).toBe(0);
  });
});
