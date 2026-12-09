import { describe, expect, it } from 'vitest';
import { createResendProvider, ProviderError } from '../jobs/emailProvider.ts';
import type { EmailProvider, OutgoingEmail, ProviderErrorKind } from '../jobs/emailProvider.ts';
import { idempotencyKey, LEASE_MS, RETRY_MINUTES, SAFE_RETRY_WINDOW_MS } from '../jobs/priceAlertCheck.ts';
import type { Query } from '../jobs/priceAlertCheck.ts';
import { prepareDrop as prepared, SENDER } from './alertFixture.ts';

// Refused versus possibly accepted, the 23-hour retry cutoff, pricing basis in delivery history, the
// sender in the payload, and stale workers. Local Postgres, test data only, no network, no real email.

type Step = 'ok' | 'timeout' | { status: number; name: string; message?: string };
/** A provider that answers like the Resend adapter would, and keeps what actually reached a renter. */
function provider(from = SENDER, ...script: Step[]) {
  const calls: (OutgoingEmail & { key: string })[] = [];
  const delivered: (OutgoingEmail & { key: string })[] = [];
  const fail = (kind: ProviderErrorKind, code: string, maybe: boolean) => new ProviderError(kind, code, maybe);
  const send: EmailProvider['send'] = async (email, key) => {
    calls.push({ ...email, key });
    const step = script.shift() ?? 'ok';
    if (step === 'timeout') { delivered.push({ ...email, key }); throw fail('retry', 'network_error', true); } // reached it; answer lost
    if (typeof step === 'object') {
      // Classified by the real adapter, so these tests use its rules.
      const response = new Response(JSON.stringify({ statusCode: step.status, name: step.name, message: step.message ?? 'mocked' }), { status: step.status });
      await createResendProvider({ apiKey: 'k', from, fetch: (async () => response) as typeof fetch }).send(email, key);
    }
    if (!delivered.some(item => item.key === key)) delivered.push({ ...email, key });
    return { id: `msg-${key}` };
  };
  return { from, send, calls, delivered };
}

const RATE_LIMITED = { status: 429, name: 'rate_limit_exceeded' };

describe('Resend answers: refused or possibly accepted', () => {
  it.each([
    ['rate_limit_exceeded', { status: 429, name: 'rate_limit_exceeded' }, 'retry', false],
    ['daily_quota_exceeded', { status: 429, name: 'daily_quota_exceeded' }, 'retry', false],
    ['application_error', { status: 500, name: 'application_error' }, 'retry', true],
    ['service_unavailable', { status: 503, name: 'service_unavailable' }, 'retry', true],
    ['concurrent_idempotent_requests', { status: 409, name: 'concurrent_idempotent_requests' }, 'retry', true],
    ['invalid_idempotent_request', { status: 409, name: 'invalid_idempotent_request' }, 'reject', true],
    ['invalid_parameter', { status: 422, name: 'invalid_parameter' }, 'reject', false],
    ['validation_error about a field', { status: 400, name: 'validation_error', message: 'The `to` field is invalid.' }, 'reject', false],
    ['validation_error about the key', { status: 400, name: 'validation_error', message: 'API key is invalid' }, 'config', false],
    ['missing_api_key', { status: 401, name: 'missing_api_key' }, 'config', false],
    ['unverified sender domain', { status: 403, name: 'validation_error' }, 'config', false],
    ['not_found', { status: 404, name: 'not_found' }, 'config', false],
  ] as const)('%s', async (_name, step, kind, maybeAccepted) => {
    const response = new Response(JSON.stringify({ statusCode: step.status, name: step.name, message: 'message' in step ? step.message : 'x' }), { status: step.status });
    const resend = createResendProvider({ apiKey: 'k', from: SENDER, fetch: (async () => response) as typeof fetch });
    const failure = await resend.send({ from: SENDER, to: 'a@example.test', subject: 's', text: 't' }, 'key').catch(error => error);
    expect([failure.kind, failure.maybeAccepted]).toEqual([kind, maybeAccepted]);
  });

  it('no answer, or a success without an email ID, is possibly accepted', async () => {
    for (const fetch of [async () => { throw new TypeError('fetch failed'); }, async () => new Response('{}', { status: 200 })]) {
      const failure = await createResendProvider({ apiKey: 'k', from: SENDER, fetch: fetch as typeof globalThis.fetch })
        .send({ from: SENDER, to: 'a@example.test', subject: 's', text: 't' }, 'key').catch(error => error);
      expect([failure.kind, failure.maybeAccepted]).toEqual(['retry', true]);
    }
  });
});

describe('a confirmed refusal versus an unknown outcome', () => {
  it('after a refused attempt (429), a change still gets a corrected email under a new key', async () => {
    const t = await prepared();
    const resend = provider(SENDER, RATE_LIMITED);
    expect((await t.dispatch(resend)).retrying).toEqual([expect.objectContaining({ code: 'rate_limit_exceeded' })]);
    expect(await t.deliveries()).toEqual([expect.objectContaining({ attempts: 1, maybe_accepted_at: null })]);
    await t.editListing({ price: 1870 });
    t.advance(RETRY_MINUTES[0]);
    const result = await t.run({ provider: resend });
    expect(result).toMatchObject({ canceled: [{ alertId: t.alertId, reason: 'price_changed' }], uncertain: [] });
    expect(resend.delivered.map(email => email.subject)).toEqual(['Price drop: Sunny apartment is now $1,870/month']);
    expect(new Set(resend.calls.map(call => call.key)).size).toBe(2);
  });

  it('a later refusal doesn’t erase an earlier unknown outcome', async () => {
    const t = await prepared();
    const resend = provider(SENDER, 'timeout', RATE_LIMITED);
    await t.dispatch(resend); // may have been delivered
    const first = t.now();
    t.advance(RETRY_MINUTES[0]);
    await t.dispatch(resend); // refused this time
    expect(await t.deliveries()).toEqual([expect.objectContaining({ status: 'pending', attempts: 2, last_error: 'rate_limit_exceeded', maybe_accepted_at: first })]);
    await t.editListing({ price: 1870 });
    t.advance(RETRY_MINUTES[1]);
    const result = await t.run({ provider: resend });
    expect(result).toMatchObject({ accepted: [], uncertain: [{ alertId: t.alertId, reason: 'price_changed' }] });
    expect(resend.calls).toHaveLength(2);
  });

  it('a rejection after an earlier unknown outcome is reported as uncertain, not failed', async () => {
    const t = await prepared();
    const resend = provider(SENDER, 'timeout', { status: 422, name: 'invalid_parameter' });
    await t.dispatch(resend);
    t.advance(RETRY_MINUTES[0]);
    expect(await t.dispatch(resend)).toMatchObject({ failed: [], uncertain: [{ alertId: t.alertId, reason: 'invalid_parameter' }] });
    expect(await t.deliveries()).toEqual([expect.objectContaining({ status: 'failed', maybe_accepted_at: expect.any(Date) })]);
  });

  it('an idempotency conflict means an earlier email may have gone out: uncertain, never retried', async () => {
    const t = await prepared();
    const resend = provider(SENDER, { status: 409, name: 'invalid_idempotent_request' });
    expect(await t.dispatch(resend)).toMatchObject({ failed: [], retrying: [], uncertain: [{ alertId: t.alertId, reason: 'invalid_idempotent_request' }] });
    t.advance(24 * 60);
    await t.run({ provider: resend });
    expect(resend.calls).toHaveLength(1);
  });

  it('a refused email canceled when the price went back up is sent when the same drop returns', async () => {
    const t = await prepared();
    const resend = provider(SENDER, RATE_LIMITED);
    await t.dispatch(resend); // refused: never delivered
    await t.editListing({ price: 1950 });
    t.advance(RETRY_MINUTES[0]);
    expect((await t.dispatch(resend)).canceled).toEqual([{ alertId: t.alertId, reason: 'price_not_below' }]);
    expect(await t.deliveries()).toEqual([expect.objectContaining({ status: 'canceled', attempts: 1, maybe_accepted_at: null })]);
    await t.editListing({ price: 1850 }); // the same drop again
    expect((await t.run({ provider: resend })).accepted.map(email => email.change.to)).toEqual([1850]);
    expect(resend.delivered).toHaveLength(1);
  });

  it('a possibly accepted email that is later canceled still counts as sent for later drops in the same basis', async () => {
    const t = await prepared();
    const resend = provider(SENDER, 'timeout');
    await t.dispatch(resend);
    await t.editListing({ price: 1950 }); // back above the threshold
    t.advance(RETRY_MINUTES[0]);
    expect((await t.dispatch(resend)).canceled).toEqual([{ alertId: t.alertId, reason: 'price_not_below' }]);
    await t.editListing({ price: 1880 }); // below again, but higher than the price possibly emailed
    expect((await t.run({ provider: resend })).prepared).toBe(0);
    await t.editListing({ price: 1800 }); // a further drop
    expect((await t.run({ provider: resend })).accepted).toHaveLength(1);
  });
});

describe('Resend’s 24-hour idempotency window', () => {
  it('resends a possibly accepted email with the same key only within 23 hours', async () => {
    for (const [downMinutes, sent] of [[23 * 60 - 1, true], [23 * 60, false]] as const) {
      const t = await prepared();
      const resend = provider(SENDER, 'timeout');
      await t.dispatch(resend);
      t.advance(downMinutes); // the worker was down
      const result = await t.dispatch(resend);
      if (sent) {
        expect(result.accepted).toHaveLength(1);
        expect(new Set(resend.calls.map(call => call.key)).size).toBe(1);
      } else {
        expect(result).toMatchObject({ accepted: [], uncertain: [{ alertId: t.alertId, reason: 'idempotency_window_expired' }] });
        expect(resend.calls).toHaveLength(1);
        expect(await t.deliveries()).toEqual([expect.objectContaining({ status: 'failed', last_error: 'idempotency_window_expired' })]);
      }
    }
    expect(SAFE_RETRY_WINDOW_MS).toBe(23 * 60 * 60_000);
  });

  it('an email only ever refused can still go out after a long outage', async () => {
    const t = await prepared();
    const resend = provider(SENDER, RATE_LIMITED);
    await t.dispatch(resend);
    t.advance(3 * 24 * 60);
    expect((await t.dispatch(resend)).accepted).toHaveLength(1);
  });

  it('wrong settings fixed days later: a possibly accepted email isn’t resent', async () => {
    const t = await prepared();
    await t.dispatch(provider(SENDER, 'timeout'));
    t.advance(RETRY_MINUTES[0]);
    expect((await t.dispatch(provider(SENDER, { status: 401, name: 'missing_api_key' }))).stopped).toBe('missing_api_key');
    t.advance(2 * 24 * 60);
    const fixed = provider();
    expect((await t.dispatch(fixed)).uncertain).toEqual([{ alertId: t.alertId, reason: 'idempotency_window_expired' }]);
    expect(fixed.calls).toEqual([]);
  });
});

describe('pricing basis in delivery history', () => {
  it('a per-bed email doesn’t block a total-rent alert after the renter switches basis', async () => {
    const t = await prepared('per_bed', 667, 1950); // emailed at $650 per bed
    const resend = provider();
    expect((await t.dispatch(resend)).accepted).toHaveLength(1);
    await t.resave({ basis: 'total', threshold: 1900 });
    await t.editListing({ price: 1850 }); // $1,850 total, a higher number than the $650 already emailed
    const { accepted } = await t.run({ provider: resend });
    expect(accepted.map(email => email.change)).toEqual([{ basis: 'total', from: 1950, to: 1850, threshold: 1900 }]);
  });

  it('a total price equal to an earlier per-bed price is a separate email (no unique-key collision)', async () => {
    const t = await prepared('per_bed', 667, 1950); // emailed at $650 per bed
    const resend = provider();
    await t.dispatch(resend);
    await t.resave({ basis: 'total', threshold: 700 });
    await t.editListing({ price: 650 }); // $650 total: the same number in another basis
    expect((await t.run({ provider: resend })).accepted.map(email => email.change)).toEqual([{ basis: 'total', from: 1950, to: 650, threshold: 700 }]);
    expect((await t.deliveries()).map(row => [row.basis, row.listed_price, row.status])).toEqual(expect.arrayContaining([['per_bed', 650, 'accepted'], ['total', 650, 'accepted']]));
  });

  it('within one basis, a price that bounces back still adds nothing', async () => {
    const t = await prepared();
    const resend = provider();
    await t.dispatch(resend);
    await t.resave({ basis: 'per_bed', threshold: 650 });
    await t.resave({ basis: 'total', threshold: 1900 });
    await t.editListing({ price: 1870 });
    expect((await t.run({ provider: resend })).prepared).toBe(0);
  });
});

describe('the sender is part of the email', () => {
  it('the sender is in the payload and the key: a different sender is a different key', () => {
    const email = { to: 'a@example.test', subject: 's', text: 't' };
    expect(idempotencyKey('a', 1, { ...email, from: SENDER })).not.toBe(idempotencyKey('a', 1, { ...email, from: 'Other <x@example.test>' }));
  });

  it('a sender change before the first attempt prepares the email again from the new sender', async () => {
    const t = await prepared();
    const [before] = await t.deliveries();
    const renamed = provider('RentCheck <alerts@mail.example.test>');
    const result = await t.dispatch(renamed);
    expect(result.canceled).toEqual([{ alertId: t.alertId, reason: 'sender_changed' }]);
    expect(renamed.delivered.map(email => email.from)).toEqual(['RentCheck <alerts@mail.example.test>']);
    expect(renamed.delivered[0].key).not.toBe(before.idempotency_key);
  });

  it('a sender change after a possibly accepted attempt sends nothing more', async () => {
    const t = await prepared();
    await t.dispatch(provider(SENDER, 'timeout'));
    t.advance(RETRY_MINUTES[0]);
    const renamed = provider('RentCheck <alerts@mail.example.test>');
    expect((await t.dispatch(renamed)).uncertain).toEqual([{ alertId: t.alertId, reason: 'sender_changed' }]);
    expect(renamed.calls).toEqual([]);
  });
});

describe('stale workers', () => {
  it('a worker whose lease ran out before the provider call doesn’t make it', async () => {
    const t = await prepared();
    const resend = provider();
    let stalled = false;
    const slow = (async (sql: string, params?: unknown[]) => {
      if (sql.includes('as published') && !stalled) { stalled = true; t.advance(LEASE_MS / 60_000 + 1); } // stalls past its lease once
      return t.query(sql, params);
    }) as Query;
    const attemptsAtSend: number[] = [];
    const watched: EmailProvider = { from: resend.from, send: async (email, key) => {
      attemptsAtSend.push((await t.deliveries())[0].attempts);
      return resend.send(email, key);
    } };
    // The stale claim (attempt 1) skips the call; the email is claimed again with a fresh lease and sent once.
    expect((await t.dispatch(watched, slow)).accepted).toHaveLength(1);
    expect(attemptsAtSend).toEqual([2]);
    expect(await t.deliveries()).toEqual([expect.objectContaining({ status: 'accepted', attempts: 2 })]);
  });
});
