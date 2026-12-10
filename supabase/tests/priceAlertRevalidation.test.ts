import { describe, expect, it } from 'vitest';
import { ProviderError } from '../jobs/emailProvider.ts';
import type { EmailProvider, OutgoingEmail, ProviderErrorKind } from '../jobs/emailProvider.ts';
import { dispatchDeliveries, LEASE_MS, prepareDeliveries, RETRY_MINUTES } from '../jobs/priceAlertCheck.ts';
import { otherRenter, prepareDrop, renter, SENDER, SITE, setup } from './alertFixture.ts';

// What happens to a prepared price-drop email when things change before it goes out.
// Local Postgres, test data only, no network, no real email.

type Step = 'ok' | 'accept-then-lose' | { fail: ProviderErrorKind; code: string; maybeAccepted?: boolean } | { wait: Promise<void>; then?: Step };
/**
 * Behaves like Resend's idempotency: the same key with the same body isn't sent again, and the same key
 * with a different body is refused. `calls` is everything the worker handed over; `delivered`, what a
 * renter would actually receive.
 */
function resendLike(...script: Step[]) {
  const calls: (OutgoingEmail & { key: string })[] = [];
  const delivered: (OutgoingEmail & { key: string })[] = [];
  const bodies = new Map<string, string>();
  const provider: EmailProvider = {
    from: SENDER,
    async send(email, key) {
      calls.push({ ...email, key });
      let step = script.shift() ?? 'ok';
      while (typeof step === 'object' && 'wait' in step) { await step.wait; step = step.then ?? 'ok'; }
      if (typeof step === 'object') throw new ProviderError(step.fail, step.code, step.maybeAccepted);
      const body = JSON.stringify(email);
      const seen = bodies.get(key);
      if (seen !== undefined && seen !== body) throw new ProviderError('reject', 'invalid_idempotent_request');
      if (seen === undefined) { bodies.set(key, body); delivered.push({ ...email, key }); }
      if (step === 'accept-then-lose') throw new ProviderError('retry', 'network_error', true);
      return { id: `msg-${key}` };
    },
  };
  /** No idempotency key was ever handed over with two different emails. */
  const keysNeverReused = () => {
    const byKey = new Map<string, Set<string>>();
    for (const { key, ...email } of calls) byKey.set(key, (byKey.get(key) ?? new Set()).add(JSON.stringify(email)));
    return [...byKey.values()].every(set => set.size === 1);
  };
  return { calls, delivered, provider, keysNeverReused };
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(yes => { resolve = yes; });
  return { promise, resolve };
}

/** The renter saved "below $1,900 total"; the owner lowered the rent to $1,850; the email is prepared, not sent. */
async function prepared() {
  const t = await prepareDrop();
  const resend = resendLike();
  return { ...t, resend, dispatch: (provider: EmailProvider = resend.provider) => t.dispatch(provider) };
}
const subjects = (emails: { subject: string }[]) => emails.map(email => email.subject);

describe('a prepared email that becomes outdated before its first attempt', () => {
  it('price goes up but stays below the threshold: sends the current price, not the prepared one', async () => {
    const t = await prepared();
    await t.editListing({ price: 1870 });
    const result = await t.run({ provider: t.resend.provider });
    expect(result.canceled).toEqual([{ alertId: t.alertId, reason: 'price_changed' }]);
    expect(subjects(t.resend.delivered)).toEqual(['Price drop: Sunny apartment is now $1,870/month']);
    expect(t.resend.delivered[0].text).toContain('is now $1,870/month, below your alert price of $1,900/month');
    expect((await t.deliveries()).sort((a, b) => a.listed_price - b.listed_price)).toEqual([
      expect.objectContaining({ listed_price: 1850, status: 'canceled', attempts: 0, last_error: 'price_changed' }),
      expect.objectContaining({ listed_price: 1870, status: 'accepted', attempts: 1 }),
    ]);
    expect(t.resend.keysNeverReused()).toBe(true);
  });

  it('price falls further: one email, with the lower price', async () => {
    const t = await prepared();
    await t.editListing({ price: 1800 });
    const result = await t.run({ provider: t.resend.provider });
    expect(result.canceled).toEqual([{ alertId: t.alertId, reason: 'price_changed' }]);
    expect(subjects(t.resend.delivered)).toEqual(['Price drop: Sunny apartment is now $1,800/month']);
    expect(t.resend.delivered[0].text).toContain('dropped from $1,850/month to $1,800/month');
    expect((await t.run({ provider: t.resend.provider })).accepted).toEqual([]);
  });

  it.each([1900, 1950])('price goes back up to $%i (not below the 1,900 threshold): sends nothing', async price => {
    const t = await prepared();
    await t.editListing({ price });
    const result = await t.run({ provider: t.resend.provider });
    expect(result).toMatchObject({ prepared: 0, accepted: [], canceled: [{ alertId: t.alertId, reason: 'price_not_below' }] });
    expect(t.resend.calls).toEqual([]);
  });

  it('threshold changed: the email states the new alert price, under a new key', async () => {
    const t = await prepared();
    const [before] = await t.deliveries();
    await t.resave({ threshold: 1860 });
    const result = await t.run({ provider: t.resend.provider });
    expect(result.canceled).toEqual([{ alertId: t.alertId, reason: 'threshold_changed' }]);
    expect(t.resend.delivered).toHaveLength(1);
    expect(t.resend.delivered[0].text).toContain('below your alert price of $1,860/month');
    const [after] = await t.deliveries();
    expect(after).toMatchObject({ listed_price: 1850, status: 'accepted' });
    expect(after.idempotency_key).not.toBe(before.idempotency_key);
    expect(t.resend.calls.map(call => call.key)).toEqual([after.idempotency_key]);
  });

  it('threshold lowered to the current price: sends nothing (below is strict)', async () => {
    const t = await prepared();
    await t.resave({ threshold: 1850 });
    expect((await t.dispatch()).canceled).toEqual([{ alertId: t.alertId, reason: 'price_not_below' }]);
    expect(t.resend.calls).toEqual([]);
  });

  it('pricing basis changed: the email is in the new basis', async () => {
    const t = await prepared();
    await t.resave({ basis: 'per_bed', threshold: 650 }); // $1,850 over 3 bedrooms: $617 per bed
    const result = await t.run({ provider: t.resend.provider });
    expect(result.canceled).toEqual([{ alertId: t.alertId, reason: 'basis_changed' }]);
    expect(result.accepted.map(email => email.change)).toEqual([{ basis: 'per_bed', from: 667, to: 617, threshold: 650 }]);
    expect(subjects(t.resend.delivered)).toEqual(['Price drop: Sunny apartment is now $617 per bed']);
  });

  it('recipient changed their email: goes to the current address only', async () => {
    const t = await prepared();
    await t.query('update auth.users set email = $1 where id = $2', ['renter.one.new@example.test', renter]);
    const result = await t.run({ provider: t.resend.provider });
    expect(result.canceled).toEqual([{ alertId: t.alertId, reason: 'recipient_changed' }]);
    expect(t.resend.delivered.map(email => email.to)).toEqual(['renter.one.new@example.test']);
  });

  it('recipient no longer verified: sends nothing', async () => {
    const t = await prepared();
    await t.query('update auth.users set email_confirmed_at = null where id = $1', [renter]);
    const result = await t.run({ provider: t.resend.provider });
    expect(result).toMatchObject({ prepared: 0, accepted: [], canceled: [{ alertId: t.alertId, reason: 'email_unverified' }] });
    expect(t.resend.calls).toEqual([]);
  });

  it('listing title or address changed: the email shows the current details, under a new key', async () => {
    const t = await prepared();
    const [before] = await t.deliveries();
    await t.asUser((await t.query<{ owner_id: string }>('select owner_id from public.rentcheck_listings')).rows[0].owner_id);
    await t.db.query("update public.rentcheck_listings set title = 'Sunny corner apartment'");
    const result = await t.run({ provider: t.resend.provider });
    expect(result.canceled).toEqual([{ alertId: t.alertId, reason: 'details_changed' }]);
    expect(subjects(t.resend.delivered)).toEqual(['Price drop: Sunny corner apartment is now $1,850/month']);
    expect(t.resend.delivered[0].key).not.toBe(before.idempotency_key);
    expect(t.resend.keysNeverReused()).toBe(true);
  });

  it('alert deleted: sends nothing and leaves no record', async () => {
    const t = await prepared();
    await t.turnOffAlert(renter, t.alertId);
    expect(await t.dispatch()).toEqual({ accepted: [], retrying: [], failed: [], canceled: [], uncertain: [] });
    expect(t.resend.calls).toEqual([]);
    expect(await t.deliveries()).toEqual([]);
  });

  it('alert deleted and saved again: the new alert gets one email of its own', async () => {
    const t = await prepared();
    await t.turnOffAlert(renter, t.alertId);
    await t.editListing({ price: 2000 });
    const again = await t.saveAlert(renter, 'total', 1900);
    await t.editListing({ price: 1850 });
    expect((await t.run({ provider: t.resend.provider })).accepted.map(email => email.alertId)).toEqual([again]);
    expect(t.resend.delivered).toHaveLength(1);
  });

  it('listing unpublished: sends nothing', async () => {
    const t = await prepared();
    await t.editListing({ status: 'rented' });
    expect((await t.dispatch()).canceled).toEqual([{ alertId: t.alertId, reason: 'listing_unpublished' }]);
    expect(t.resend.calls).toEqual([]);
  });

  it('nothing changed: sends the prepared email exactly as prepared', async () => {
    const t = await prepared();
    const [row] = await t.deliveries();
    expect((await t.dispatch()).accepted).toHaveLength(1);
    expect(t.resend.calls.map(call => call.key)).toEqual([row.idempotency_key]);
  });
});

describe('an email that may already have been accepted by the provider', () => {
  /** The first attempt reached the provider but the answer was lost: it may have been delivered. */
  async function attempted() {
    const t = await prepared();
    const resend = resendLike('accept-then-lose');
    expect((await t.dispatch(resend.provider)).retrying).toEqual([expect.objectContaining({ code: 'network_error' })]);
    t.advance(RETRY_MINUTES[0]);
    return { ...t, resend };
  }

  it('unchanged: the retry sends the same email with the same key, and the renter gets it once', async () => {
    const t = await attempted();
    expect((await t.dispatch(t.resend.provider)).accepted).toHaveLength(1);
    expect(new Set(t.resend.calls.map(call => call.key)).size).toBe(1);
    expect(t.resend.delivered).toHaveLength(1);
  });

  it.each([
    ['price_changed', (t: Awaited<ReturnType<typeof attempted>>) => t.editListing({ price: 1870 })],
    ['threshold_changed', (t: Awaited<ReturnType<typeof attempted>>) => t.resave({ threshold: 1860 })],
    ['recipient_changed', (t: Awaited<ReturnType<typeof attempted>>) => t.query('update auth.users set email = $1 where id = $2', ['renter.one.new@example.test', renter])],
  ] as const)('%s: neither resends the old email nor sends a corrected copy, and says the outcome is unknown', async (reason, change) => {
    const t = await attempted();
    await change(t);
    const result = await t.run({ provider: t.resend.provider });
    expect(result).toMatchObject({ prepared: 0, accepted: [], canceled: [], uncertain: [{ alertId: t.alertId, reason }] });
    expect(t.resend.calls).toHaveLength(1); // only the first attempt
    expect(await t.deliveries()).toEqual([expect.objectContaining({ listed_price: 1850, status: 'failed', attempts: 1, last_error: `outdated_after_attempt:${reason}` })]);
    // Counted as possibly delivered: no new email at the same or a higher price; a further drop still gets one.
    t.advance(24 * 60);
    expect((await t.run({ provider: t.resend.provider })).accepted).toEqual([]);
    await t.editListing({ price: 1500 });
    expect((await t.run({ provider: t.resend.provider })).accepted).toHaveLength(1);
    expect(t.resend.keysNeverReused()).toBe(true);
  });

  it('basis_changed: doesn’t resend the old email; the alert in its new basis is a new comparison', async () => {
    const t = await attempted();
    await t.resave({ basis: 'per_bed', threshold: 650 });
    const result = await t.run({ provider: t.resend.provider });
    expect(result.uncertain).toEqual([{ alertId: t.alertId, reason: 'basis_changed' }]);
    // As after any email: prices in different bases aren't compared, so the per-bed drop is new.
    expect(subjects(result.accepted)).toEqual(['Price drop: Sunny apartment is now $617 per bed']);
    expect(t.resend.calls.map(call => call.subject)).toEqual(['Price drop: Sunny apartment is now $1,850/month', 'Price drop: Sunny apartment is now $617 per bed']);
    expect(t.resend.keysNeverReused()).toBe(true);
  });

  it('a worker that stopped after claiming but before the provider call sent nothing: the corrected email goes out', async () => {
    const t = await prepared();
    const stopping = (async (sql: string, params?: unknown[]) => {
      if (sql.includes('as published')) throw new Error('worker stopped'); // claimed, then stopped
      return t.query(sql, params);
    }) as typeof t.query;
    await expect(dispatchDeliveries({ query: stopping, provider: t.resend.provider, now: t.now })).rejects.toThrow('worker stopped');
    expect(await t.deliveries()).toEqual([expect.objectContaining({ attempts: 1, maybe_accepted_at: null })]);
    await t.editListing({ price: 1870 });
    t.advance(LEASE_MS / 60_000 + 1);
    const result = await t.run({ provider: t.resend.provider });
    expect(result.canceled).toEqual([{ alertId: t.alertId, reason: 'price_changed' }]);
    expect(subjects(t.resend.delivered)).toEqual(['Price drop: Sunny apartment is now $1,870/month']);
    expect(t.resend.keysNeverReused()).toBe(true);
  });

  it('a worker that stopped during the provider call may have sent it: no corrected copy, the outcome is unknown', async () => {
    const t = await prepared();
    const hanging = resendLike({ wait: new Promise<void>(() => {}) }); // the worker dies inside the call
    void t.dispatch(hanging.provider);
    await new Promise(resolve => setTimeout(resolve, 50));
    // Recorded before the call, so it's known even though this worker never comes back.
    expect(await t.deliveries()).toEqual([expect.objectContaining({ status: 'pending', attempts: 1, maybe_accepted_at: t.now() })]);
    await t.editListing({ price: 1870 });
    t.advance(LEASE_MS / 60_000 + 1);
    const result = await t.run({ provider: t.resend.provider });
    expect(result).toMatchObject({ prepared: 0, accepted: [], uncertain: [{ alertId: t.alertId, reason: 'price_changed' }] });
    expect(t.resend.calls).toEqual([]);
  });
});

describe('workers running at the same time', () => {
  it('two workers on an outdated email: one corrected email in total', async () => {
    const t = await prepared();
    await t.editListing({ price: 1870 });
    const [a, b] = await Promise.all([t.run({ provider: t.resend.provider }), t.run({ provider: t.resend.provider })]);
    expect(a.accepted.length + b.accepted.length).toBe(1);
    expect(subjects(t.resend.delivered)).toEqual(['Price drop: Sunny apartment is now $1,870/month']);
    expect(t.resend.keysNeverReused()).toBe(true);
  });

  it('a worker that outlives its lease can’t overwrite what the next worker recorded', async () => {
    const t = await prepared();
    const stuck = deferred();
    const slow = resendLike({ wait: stuck.promise, then: { fail: 'reject', code: 'invalid_parameter' } });
    const first = t.dispatch(slow.provider); // claims, checks, then hangs inside the provider call
    await new Promise(resolve => setTimeout(resolve, 20));
    t.advance(LEASE_MS / 60_000 + 1);
    expect((await t.dispatch()).accepted).toHaveLength(1); // the next worker sends it after the lease
    stuck.resolve();
    expect((await first).failed).toEqual([]); // its late answer is ignored
    expect(await t.deliveries()).toEqual([expect.objectContaining({ status: 'accepted', attempts: 2 })]);
  });

  it('another renter’s email isn’t affected by one renter’s change', async () => {
    const t = await setup();
    await t.saveAlert(renter, 'total', 1900);
    await t.saveAlert(otherRenter, 'total', 1900);
    await t.editListing({ price: 1850 });
    await prepareDeliveries({ query: t.query, siteUrl: SITE, from: SENDER, now: t.now });
    await t.query('update auth.users set email = $1 where id = $2', ['renter.one.new@example.test', renter]);
    const resend = resendLike();
    await t.run({ provider: resend.provider });
    expect(resend.delivered.map(email => email.to).sort()).toEqual(['renter.one.new@example.test', 'renter.two@example.test']);
  });
});
