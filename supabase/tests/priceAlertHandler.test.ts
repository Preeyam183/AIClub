import { describe, expect, it, vi } from 'vitest';
import { handlePriceAlertRequest } from '../jobs/priceAlertHandler.ts';
import type { HandlerDeps } from '../jobs/priceAlertHandler.ts';
import type { Query } from '../jobs/priceAlertCheck.ts';
import { otherRenter, owner, renter, setup } from './alertFixture.ts';

// The worker function's request handling against local Postgres (PGlite) with a fake email provider.
// All tokens, URLs and keys are made-up test values.
const TOKEN = 'test-job-token-not-real';
const PASSWORD = 'not-a-real-password-9K';
const oak = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const maple = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BASE_ENV: Record<string, string> = {
  RENTCHECK_ALERT_JOB_TOKEN: TOKEN,
  ALERT_DATABASE_URL: `postgresql://rentcheck_alert_worker.testref:${PASSWORD}@pooler.example.test:6543/postgres`,
  RESEND_API_KEY: 're_not_a_real_key',
  RENTCHECK_SITE_URL: 'https://rentcheck.example.test',
  ALERT_EMAIL_FROM: 'RentCheck <alerts@example.test>',
  RENTCHECK_ALERT_DELIVERY_ENABLED: 'true',
};
const TEST_ENV = { ALERT_TEST_LISTING_ID: maple, ALERT_TEST_RECIPIENT: 'renter.one@example.test' };

async function equalSecret(actual: string, expected: string) {
  const encoder = new TextEncoder();
  const digest = (value: string) => crypto.subtle.digest('SHA-256', encoder.encode(value)).then(v => new Uint8Array(v));
  const [a, b] = await Promise.all([digest(actual), digest(expected)]);
  return a.reduce((different, value, index) => different | (value ^ b[index]), 0) === 0;
}

/** Two renters have due alerts on Maple, and one has a due alert on Oak. */
async function world() {
  const local = await setup();
  const { db, asUser, query, provider } = local;
  await asUser(owner);
  await db.query(`insert into public.rentcheck_listings
    (id,owner_id,title,description,address,city,state,price,beds,baths,sqft,listing_type,available_from,images,host_name)
    values ($1,$2,'Oak flat','A bright two-bedroom flat close to campus and the train station.','7 Oak Street','New Brunswick','NJ',1800,2,1,800,'Lease','2026-12-01',array['https://example.test/photo.jpg'],'Alex')`, [oak, owner]);
  await local.saveAlert(renter, 'total', 1900);
  await local.saveAlert(otherRenter, 'total', 1950);
  await asUser(renter);
  await db.query('insert into public.rentcheck_price_alerts(user_id,listing_id,basis,threshold) values ($1,$2,$3,$4)', [renter, oak, 'total', 1750]);
  await local.editListing({ price: 1850 });
  await asUser(owner);
  await db.query('update public.rentcheck_listings set price = 1700 where id = $1', [oak]);

  const statements: string[] = [];
  const recording: Query = (async (sql: string, params?: unknown[]) => { statements.push(sql.trim().toLowerCase()); return query(sql, params); }) as Query;
  const close = vi.fn(async () => {});
  const connect = vi.fn(async () => ({ query: recording, close }));
  const createProvider = vi.fn(() => provider);
  const readBody = vi.fn(async () => '');

  const call = (options: { env?: Record<string, string | undefined>; body?: string; method?: string; authorization?: string; connect?: HandlerDeps['connect'] } = {}) => {
    const env = { ...BASE_ENV, ...options.env };
    readBody.mockImplementation(async () => options.body ?? '');
    return handlePriceAlertRequest({
      method: options.method ?? 'POST', authorization: options.authorization ?? `Bearer ${TOKEN}`, readBody,
      env: name => env[name], equalSecret, connect: options.connect ?? connect, createProvider,
    });
  };
  return { ...local, statements, close, connect, createProvider, readBody, call };
}
const mode = (value: string) => JSON.stringify({ mode: value });

describe('authentication and request shape', () => {
  it('accepts only POST and only the exact job token, before reading the body or connecting', async () => {
    const t = await world();
    expect((await t.call({ method: 'GET' })).status).toBe(405);
    for (const authorization of ['', 'Bearer wrong', TOKEN, `bearer ${TOKEN}`, `Bearer ${TOKEN} `, `Bearer ${TOKEN}x`]) {
      const result = await t.call({ authorization, body: mode('connectivity') });
      expect(result).toEqual({ status: 401, body: { errorCode: 'authentication_required' } });
    }
    expect((await t.call({ env: { RENTCHECK_ALERT_JOB_TOKEN: '' }, authorization: 'Bearer ' })).status).toBe(401);
    expect(t.readBody).not.toHaveBeenCalled();
    expect(t.connect).not.toHaveBeenCalled();
    expect(t.createProvider).not.toHaveBeenCalled();
  });

  it('refuses unknown modes, extra fields (including a listing or recipient), bad JSON and large bodies', async () => {
    const t = await world();
    for (const body of ['nope', '[]', '"run"', mode('send'), mode(''), JSON.stringify({ mode: 7 }),
      JSON.stringify({ mode: 'test', listingId: maple }), JSON.stringify({ mode: 'test', recipient: 'a@example.test' }),
      JSON.stringify({ limit: 1000 }), JSON.stringify({ mode: 'connectivity', pad: 'x'.repeat(2000) })]) {
      const result = await t.call({ env: TEST_ENV, body });
      expect(result, body.slice(0, 40)).toEqual({ status: 400, body: { errorCode: 'invalid_request' } });
    }
    expect(t.connect).not.toHaveBeenCalled();
  });
});

describe('connectivity mode', () => {
  const OFF = { RENTCHECK_ALERT_DELIVERY_ENABLED: 'false' };

  it('reports the role and due count with delivery off, using only selects and no email provider', async () => {
    const t = await world();
    // Only the database URL and token are needed: the email settings are absent.
    const result = await t.call({ env: { ...OFF, RESEND_API_KEY: undefined, RENTCHECK_SITE_URL: undefined, ALERT_EMAIL_FROM: undefined }, body: mode('connectivity') });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ ok: true, dueAlerts: 3, dueAlertsScope: 'all', deliveryEnabled: false, testMode: 'off' });
    expect(typeof result.body.role).toBe('string');
    expect(t.statements.length).toBeGreaterThan(0);
    expect(t.statements.every(sql => sql.startsWith('select'))).toBe(true);
    expect(t.createProvider).not.toHaveBeenCalled();
    expect(t.provider.outbox).toHaveLength(0);
    expect(await t.deliveries()).toHaveLength(0);
    expect(t.close).toHaveBeenCalledTimes(1);
  });

  it('returns counts only: no addresses, IDs, token, password or listing details', async () => {
    const t = await world();
    const text = JSON.stringify((await t.call({ env: { ...OFF, ...TEST_ENV }, body: mode('connectivity') })).body);
    for (const secret of ['example.test', maple, oak, renter, otherRenter, TOKEN, PASSWORD, 'Maple', 'Oak']) expect(text).not.toContain(secret);
  });

  it('counts only the test pair when a test is configured, and says so', async () => {
    const t = await world();
    const result = await t.call({ env: { ...OFF, ...TEST_ENV }, body: mode('connectivity') });
    expect(result.body).toMatchObject({ dueAlerts: 1, dueAlertsScope: 'test pair', testMode: 'on' });
  });

  it('fails closed on a missing or malformed database URL without connecting', async () => {
    const t = await world();
    for (const url of [undefined, '', '   ', 'https://pooler.example.test', 'pooler.example.test:6543']) {
      expect(await t.call({ env: { ALERT_DATABASE_URL: url }, body: mode('connectivity') })).toEqual({ status: 503, body: { errorCode: 'connectivity_unavailable' } });
    }
    expect(t.connect).not.toHaveBeenCalled();
  });

  it('reports a connection failure by short code only, never its message, and still closes', async () => {
    const t = await world();
    const failing = async () => { throw Object.assign(new Error(`password authentication failed for ${BASE_ENV.ALERT_DATABASE_URL}`), { code: '28P01' }); };
    const result = await t.call({ body: mode('connectivity'), connect: failing });
    expect(result).toEqual({ status: 502, body: { errorCode: 'database_unreachable', detail: '28P01' } });
    expect(JSON.stringify(result)).not.toContain(PASSWORD);
    const noCode = await t.call({ body: mode('connectivity'), connect: async () => { throw new Error('boom host=pooler.example.test'); } });
    expect(noCode).toEqual({ status: 502, body: { errorCode: 'database_unreachable', detail: 'unknown' } });
    // After connecting, each query reports its own step, so a missing grant says which check hit it.
    const failOn = (fragment: string) => (async (sql: string) => {
      if (sql.includes(fragment)) throw Object.assign(new Error('permission denied for schema auth'), { code: '42501' });
      return { rows: [{ role: 'rentcheck_alert_worker', reads_auth_users: false, due: 0 }] };
    }) as Query;
    for (const [fragment, errorCode] of [['current_user', 'identity_check_failed'], ['due_alerts', 'due_alert_count_failed']]) {
      const close = vi.fn(async () => {});
      const denied = await t.call({ body: mode('connectivity'), connect: async () => ({ query: failOn(fragment), close }) });
      expect(denied).toEqual({ status: 502, body: { errorCode, detail: '42501' } });
      expect(JSON.stringify(denied)).not.toContain('schema auth');
      expect(close).toHaveBeenCalledTimes(1);
    }
  });

  it('works as the real worker role, which has no USAGE on schema auth', async () => {
    const t = await world();
    // The case that failed in production: has_table_privilege(..., 'auth.users', ...) resolves the name
    // and needs schema USAGE, so it raised 42501 for this role.
    await t.db.exec('reset role; set role rentcheck_alert_worker');
    try {
      await expect(t.db.query(`select has_table_privilege(current_user, 'auth.users', 'select')`)).rejects.toThrow(/permission denied for schema auth/);
      const asWorker = (async (sql: string, params?: unknown[]) => t.db.query(sql, params)) as Query;
      const result = await t.call({ env: { RENTCHECK_ALERT_DELIVERY_ENABLED: 'false' }, body: mode('connectivity'), connect: async () => ({ query: asWorker, close: async () => {} }) });
      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({ ok: true, role: 'rentcheck_alert_worker', readsAuthUsers: false, dueAlerts: 3 });
      expect(t.provider.outbox).toHaveLength(0);
      expect(await t.deliveries()).toHaveLength(0);
    } finally {
      await t.db.exec('reset role');
    }
  });

  it('reports readsAuthUsers true for a role that can read the table', async () => {
    const t = await world();
    expect((await t.call({ body: mode('connectivity') })).body).toMatchObject({ readsAuthUsers: true });
  });
});

describe('scoped test mode', () => {
  it('sends one email to the configured recipient for the configured listing, and nothing else', async () => {
    const t = await world();
    const result = await t.call({ env: TEST_ENV, body: mode('test') });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ mode: 'test', prepared: 1, sent: 1, failed: 0, stopped: false });
    expect(t.provider.outbox).toHaveLength(1);
    expect(t.provider.outbox[0].to).toBe('renter.one@example.test');
    expect(t.provider.outbox[0].text).toContain(`/listings/${maple}`);
    // The other renter on the same listing and the same renter on another listing are untouched.
    expect(await t.deliveries()).toHaveLength(1);
  });

  it('keeps idempotency: a repeat sends nothing new', async () => {
    const t = await world();
    await t.call({ env: TEST_ENV, body: mode('test') });
    const again = await t.call({ env: TEST_ENV, body: mode('test') });
    expect(again.body).toMatchObject({ prepared: 0, sent: 0 });
    expect(t.provider.outbox).toHaveLength(1);
  });

  it('matches the recipient regardless of case, and sends nothing when no due alert matches the pair', async () => {
    const t = await world();
    expect((await t.call({ env: { ALERT_TEST_RECIPIENT: 'Renter.One@Example.TEST', ALERT_TEST_LISTING_ID: maple.toUpperCase() }, body: mode('test') })).body).toMatchObject({ sent: 1 });
    const t2 = await world();
    const none = await t2.call({ env: { ALERT_TEST_LISTING_ID: maple, ALERT_TEST_RECIPIENT: 'nobody@example.test' }, body: mode('test') });
    expect(none.body).toMatchObject({ prepared: 0, sent: 0 });
    expect(t2.provider.outbox).toHaveLength(0);
  });

  it('does not bypass the delivery kill switch or incomplete email settings', async () => {
    const t = await world();
    for (const env of [{ RENTCHECK_ALERT_DELIVERY_ENABLED: 'false' }, { RENTCHECK_ALERT_DELIVERY_ENABLED: 'TRUE' }, { RENTCHECK_ALERT_DELIVERY_ENABLED: undefined },
      { RESEND_API_KEY: undefined }, { ALERT_EMAIL_FROM: '' }, { RENTCHECK_SITE_URL: 'http://rentcheck.example.test' }, { RENTCHECK_SITE_URL: 'not a url' }, { ALERT_DATABASE_URL: undefined }]) {
      expect(await t.call({ env: { ...TEST_ENV, ...env }, body: mode('test') }), JSON.stringify(env)).toEqual({ status: 503, body: { errorCode: 'delivery_unavailable' } });
    }
    expect(t.connect).not.toHaveBeenCalled();
    expect(t.provider.outbox).toHaveLength(0);
  });

  it('fails closed when the test settings are missing, partial or malformed', async () => {
    const t = await world();
    expect(await t.call({ body: mode('test') })).toEqual({ status: 503, body: { errorCode: 'test_not_configured' } });
    for (const env of [{ ALERT_TEST_LISTING_ID: maple }, { ALERT_TEST_RECIPIENT: 'renter.one@example.test' },
      { ...TEST_ENV, ALERT_TEST_LISTING_ID: 'not-a-uuid' }, { ...TEST_ENV, ALERT_TEST_RECIPIENT: 'a@example.test, b@example.test' },
      { ...TEST_ENV, ALERT_TEST_RECIPIENT: 'everyone' }, { ...TEST_ENV, ALERT_TEST_LISTING_ID: '*' }]) {
      expect(await t.call({ env, body: mode('test') }), JSON.stringify(env)).toEqual({ status: 503, body: { errorCode: 'test_config_invalid' } });
    }
    expect(t.connect).not.toHaveBeenCalled();
    expect(t.provider.outbox).toHaveLength(0);
  });

  it('takes the listing and recipient only from settings, never from the request', async () => {
    const t = await world();
    const result = await t.call({ env: TEST_ENV, body: JSON.stringify({ mode: 'test', listingId: oak, recipient: 'renter.two@example.test' }) });
    expect(result.status).toBe(400);
    expect(t.provider.outbox).toHaveLength(0);
  });

  it('refuses an unrestricted run while any test setting exists, so a test cannot widen into a full send', async () => {
    const t = await world();
    for (const env of [TEST_ENV, { ALERT_TEST_RECIPIENT: 'renter.one@example.test' }, { ALERT_TEST_LISTING_ID: maple }, { ALERT_TEST_LISTING_ID: 'junk' }]) {
      for (const body of ['', '{}', mode('run')]) {
        expect(await t.call({ env, body }), JSON.stringify(env)).toEqual({ status: 503, body: { errorCode: 'test_mode_active' } });
      }
    }
    expect(t.connect).not.toHaveBeenCalled();
    expect(t.provider.outbox).toHaveLength(0);
  });
});

describe('the normal worker run is unchanged', () => {
  it('stays closed while delivery is off or settings are missing', async () => {
    const t = await world();
    for (const env of [{ RENTCHECK_ALERT_DELIVERY_ENABLED: 'false' }, { RESEND_API_KEY: undefined }, { RENTCHECK_SITE_URL: 'http://x.example.test' }]) {
      expect((await t.call({ env, body: '{}' })).body).toEqual({ errorCode: 'delivery_unavailable' });
    }
    expect(t.connect).not.toHaveBeenCalled();
  });

  it('sends every due alert once when enabled, and an empty body is the same as {}', async () => {
    const t = await world();
    const result = await t.call({ body: '' });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ mode: 'run', prepared: 3, sent: 3, failed: 0, stopped: false });
    expect(t.provider.outbox).toHaveLength(3);
    expect(t.close).toHaveBeenCalledTimes(1);
    expect((await t.call({ body: '{}' })).body).toMatchObject({ prepared: 0, sent: 0 });
    expect(t.provider.outbox).toHaveLength(3);
  });
});
