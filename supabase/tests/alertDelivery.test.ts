import { describe, expect, it } from 'vitest';
import { createResendProvider, ProviderError } from '../jobs/emailProvider.ts';
import { dispatchDeliveries, idempotencyKey, MAX_ATTEMPTS, prepareDeliveries, priceDropEmail, RETRY_MINUTES } from '../jobs/priceAlertCheck.ts';
import type { Query } from '../jobs/priceAlertCheck.ts';
import { maple, renter, SENDER, SITE, setup } from './alertFixture.ts';

// Email delivery for price-drop alerts through the Resend adapter, against a mocked Resend API.
// No network, no real email, test data only.
const API_KEY = 're_test_not_a_real_key';
const FROM = SENDER;

type Step = 'ok' | 'network' | 'accept-then-drop' | { status: number; name: string };
/** Resend's POST /emails as its docs describe it, with failures on cue. */
function mockResend(...script: Step[]) {
  const requests: { url: string; headers: Record<string, string>; body: { from: string; to: string[]; subject: string; text: string } }[] = [];
  const delivered: { to: string[]; subject: string; key: string }[] = [];
  const keys = new Map<string, { body: string; id: string }>();
  const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetch = (async (url: string, init: RequestInit) => {
    const headers = Object.fromEntries(new Headers(init.headers));
    const raw = String(init.body);
    requests.push({ url, headers, body: JSON.parse(raw) });
    const step = script.shift() ?? 'ok';
    if (step === 'network') throw new TypeError('fetch failed');
    if (typeof step === 'object') return json(step.status, { statusCode: step.status, name: step.name, message: 'mocked failure' });
    if (!headers['user-agent']) return json(403, { statusCode: 403, name: 'validation_error', message: 'missing user agent' });
    if (headers.authorization !== `Bearer ${API_KEY}`) return json(401, { statusCode: 401, name: 'validation_error', message: 'API key is invalid' });
    const key = headers['idempotency-key'];
    const seen = keys.get(key);
    if (seen && seen.body !== raw) return json(409, { statusCode: 409, name: 'invalid_idempotent_request', message: 'body modified' });
    if (seen) return json(200, { id: seen.id }); // same key, same body: not sent again
    const id = `msg_${keys.size + 1}`;
    keys.set(key, { body: raw, id });
    delivered.push({ to: JSON.parse(raw).to, subject: JSON.parse(raw).subject, key });
    if (step === 'accept-then-drop') throw new TypeError('connection reset'); // Resend took it; we never heard back
    return json(200, { id });
  }) as typeof globalThis.fetch;
  return { requests, delivered, provider: createResendProvider({ apiKey: API_KEY, from: FROM, fetch }) };
}

/** A drop below a saved alert: renter saves "below $1,900 total", the owner lowers the rent to $1,850. */
async function dropReady() {
  const t = await setup();
  const alertId = await t.saveAlert(renter, 'total', 1900);
  await t.editListing({ price: 1850 });
  const email = priceDropEmail({ alert_id: alertId, user_id: renter, listing_id: maple, basis: 'total', threshold: 1900, title: 'Sunny apartment',
    address: '42 Maple Street', listed_price: 1850, previous_listed_price: 2000, email: 'renter.one@example.test' }, SITE, FROM);
  return { ...t, alertId, key: idempotencyKey(alertId, 1850, email) };
}

describe('Resend adapter', () => {
  it('posts the email with the API key, a User-Agent and the idempotency key', async () => {
    const resend = mockResend();
    expect(await resend.provider.send({ from: FROM, to: 'renter.one@example.test', subject: 'Price drop', text: 'Body' }, 'key-1')).toEqual({ id: 'msg_1' });
    expect(resend.requests).toEqual([{
      url: 'https://api.resend.com/emails',
      headers: { authorization: `Bearer ${API_KEY}`, 'content-type': 'application/json', 'idempotency-key': 'key-1', 'user-agent': 'rentcheck-alerts/1.0' },
      body: { from: FROM, to: ['renter.one@example.test'], subject: 'Price drop', text: 'Body' },
    }]);
  });

  it.each([
    [{ status: 429, name: 'rate_limit_exceeded' }, 'retry'],
    [{ status: 500, name: 'application_error' }, 'retry'],
    [{ status: 503, name: 'service_unavailable' }, 'retry'],
    [{ status: 409, name: 'concurrent_idempotent_requests' }, 'retry'],
    ['network', 'retry'],
    [{ status: 409, name: 'invalid_idempotent_request' }, 'reject'],
    [{ status: 422, name: 'invalid_parameter' }, 'reject'],
    [{ status: 401, name: 'missing_api_key' }, 'config'],
    [{ status: 403, name: 'validation_error' }, 'config'],
  ] as [Step, string][])('treats %j as %s', async (step, kind) => {
    const failure = await mockResend(step).provider.send({ from: FROM, to: 'a@example.test', subject: 's', text: 't' }, 'key-1').catch(error => error);
    expect(failure).toBeInstanceOf(ProviderError);
    expect(failure.kind).toBe(kind);
    expect(failure.message).not.toMatch(/a@example\.test|re_test/);
  });

  it('refuses to start without its settings', () => {
    expect(() => createResendProvider({ apiKey: '', from: FROM })).toThrow(ProviderError);
  });
});

describe('worker restart', () => {
  it('resumes an email the provider accepted before the worker stopped, without sending it twice', async () => {
    const t = await dropReady();
    const resend = mockResend();
    // The worker stops right after Resend accepts the email, before recording it.
    let stopped = false;
    const dying = (async (sql: string, params?: unknown[]) => {
      if (!stopped && sql.includes("status = 'accepted'")) { stopped = true; throw new Error('worker stopped'); }
      return t.query(sql, params);
    }) as Query;
    await expect(t.run({ provider: resend.provider, query: dying })).rejects.toThrow('worker stopped');
    expect(resend.delivered).toHaveLength(1);
    expect(await t.deliveries()).toEqual([expect.objectContaining({ status: 'pending', attempts: 1, idempotency_key: t.key, provider_message_id: null })]);

    // A new worker starts at once: the email is still held by the stopped worker's lease.
    expect((await t.run({ provider: resend.provider })).accepted).toEqual([]);
    expect(resend.requests).toHaveLength(1);

    // After the lease, it resends the same email with the same key; Resend doesn't send it again.
    t.advance(6);
    expect((await t.run({ provider: resend.provider })).accepted).toHaveLength(1);
    expect(resend.requests.map(request => request.headers['idempotency-key'])).toEqual([t.key, t.key]);
    expect(resend.requests[1].body).toEqual(resend.requests[0].body);
    expect(resend.delivered).toHaveLength(1);
    expect(await t.deliveries()).toEqual([expect.objectContaining({ status: 'accepted', attempts: 2, provider_message_id: 'msg_1', locked_until: null })]);
  });

  it('resumes an email the worker claimed but never sent', async () => {
    const t = await dropReady();
    const resend = mockResend();
    const dying = (async (sql: string, params?: unknown[]) => {
      if (sql.includes('as published')) throw new Error('worker stopped'); // after claiming, before sending
      return t.query(sql, params);
    }) as Query;
    await expect(t.run({ provider: resend.provider, query: dying })).rejects.toThrow('worker stopped');
    expect(resend.requests).toHaveLength(0);
    t.advance(6);
    expect((await t.run({ provider: resend.provider })).accepted).toHaveLength(1);
    expect(resend.delivered).toHaveLength(1);
  });
});

describe('provider failure, then retry', () => {
  it('keeps the email pending after an outage and sends it once on the retry', async () => {
    const t = await dropReady();
    const resend = mockResend({ status: 503, name: 'service_unavailable' });
    const first = await t.run({ provider: resend.provider });
    expect(first.retrying).toEqual([{ alertId: t.alertId, code: 'service_unavailable', nextAttemptAt: new Date(t.now().getTime() + RETRY_MINUTES[0] * 60_000) }]);
    expect(await t.deliveries()).toEqual([expect.objectContaining({ status: 'pending', attempts: 1, last_error: 'service_unavailable' })]);

    expect((await t.run({ provider: resend.provider })).accepted).toEqual([]); // not due yet
    t.advance(RETRY_MINUTES[0]);
    expect((await t.run({ provider: resend.provider })).accepted).toHaveLength(1);
    expect(resend.requests.map(request => request.headers['idempotency-key'])).toEqual([t.key, t.key]);
    expect(resend.delivered).toHaveLength(1);
    expect(await t.deliveries()).toEqual([expect.objectContaining({ status: 'accepted', attempts: 2, last_error: null, provider_message_id: 'msg_1' })]);
  });

  it('doesn’t send twice when the provider accepted but the response was lost', async () => {
    const t = await dropReady();
    const resend = mockResend('accept-then-drop');
    expect((await t.run({ provider: resend.provider })).retrying).toEqual([expect.objectContaining({ code: 'network_error' })]);
    t.advance(RETRY_MINUTES[0]);
    expect((await t.run({ provider: resend.provider })).accepted).toHaveLength(1);
    expect(resend.requests).toHaveLength(2);
    expect(resend.delivered).toHaveLength(1);
  });

  it('gives up after the last retry, and doesn’t retry a rejected email', async () => {
    const t = await dropReady();
    const outage = mockResend(...Array.from({ length: MAX_ATTEMPTS }, () => ({ status: 500, name: 'application_error' })));
    for (const minutes of [0, ...RETRY_MINUTES]) { t.advance(minutes); await t.run({ provider: outage.provider }); }
    expect(outage.requests).toHaveLength(MAX_ATTEMPTS);
    expect(await t.deliveries()).toEqual([expect.objectContaining({ status: 'failed', attempts: MAX_ATTEMPTS, last_error: 'application_error' })]);
    // Every retry stays inside Resend's 24-hour idempotency window.
    expect(RETRY_MINUTES.reduce((sum, minutes) => sum + minutes, 0)).toBeLessThan(24 * 60);

    const u = await dropReady();
    const invalid = mockResend({ status: 422, name: 'invalid_parameter' });
    expect((await u.run({ provider: invalid.provider })).failed).toEqual([{ alertId: u.alertId, code: 'invalid_parameter' }]);
    u.advance(24 * 60);
    await u.run({ provider: invalid.provider });
    expect(invalid.requests).toHaveLength(1);
  });

  it('stops on wrong provider settings and keeps the email pending for when they’re fixed', async () => {
    const t = await dropReady();
    const wrongKey = mockResend({ status: 401, name: 'missing_api_key' });
    const run = await t.run({ provider: wrongKey.provider });
    expect(run).toMatchObject({ stopped: 'missing_api_key', accepted: [], failed: [] });
    expect(await t.deliveries()).toEqual([expect.objectContaining({ status: 'pending', attempts: 0, last_error: 'missing_api_key' })]);
    const fixed = mockResend();
    expect((await t.run({ provider: fixed.provider })).accepted).toHaveLength(1);
  });
});

describe('alert turned off before dispatch', () => {
  it('sends nothing when the renter turns the alert off after the drop was found', async () => {
    const t = await dropReady();
    const resend = mockResend();
    expect(await prepareDeliveries({ query: t.query, siteUrl: SITE, from: FROM, now: t.now })).toBe(1);
    await t.turnOffAlert(renter, t.alertId);
    expect(await dispatchDeliveries({ query: t.query, provider: resend.provider, now: t.now })).toEqual({ accepted: [], retrying: [], failed: [], canceled: [], uncertain: [] });
    expect(resend.requests).toEqual([]);
    expect(await t.deliveries()).toEqual([]);
  });

  it('sends nothing when it’s turned off while a retry is waiting', async () => {
    const t = await dropReady();
    const resend = mockResend({ status: 503, name: 'service_unavailable' });
    await t.run({ provider: resend.provider });
    await t.turnOffAlert(renter, t.alertId);
    t.advance(RETRY_MINUTES[0]);
    await t.run({ provider: resend.provider });
    expect(resend.requests).toHaveLength(1);
    expect(resend.delivered).toEqual([]);
  });

  it('cancels an email whose listing was unpublished or whose price went back up, and sends a later drop once', async () => {
    const t = await dropReady();
    const resend = mockResend();
    await prepareDeliveries({ query: t.query, siteUrl: SITE, from: FROM, now: t.now });
    await t.editListing({ price: 1950 });
    expect((await dispatchDeliveries({ query: t.query, provider: resend.provider, now: t.now })).canceled).toEqual([{ alertId: t.alertId, reason: 'price_not_below' }]);
    expect(await t.deliveries()).toEqual([expect.objectContaining({ status: 'canceled', attempts: 0 })]);

    await t.editListing({ price: 1850 }); // the same drop again
    await t.editListing({ status: 'rented' });
    expect((await t.run({ provider: resend.provider })).accepted).toEqual([]);
    await t.editListing({ status: 'published' });
    const [sent] = (await t.run({ provider: resend.provider })).accepted;
    expect((await t.run({ provider: resend.provider })).accepted).toHaveLength(0);
    // It now drops from $1,950, so it's a different email, and a different email never reuses a key.
    expect(sent.text).toContain('dropped from $1,950/month to $1,850/month');
    const [row] = await t.deliveries();
    expect(row.idempotency_key).not.toBe(t.key);
    expect(resend.delivered).toEqual([{ to: ['renter.one@example.test'], subject: 'Price drop: Sunny apartment is now $1,850/month', key: row.idempotency_key }]);
  });
});
