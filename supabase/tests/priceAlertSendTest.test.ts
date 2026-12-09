import { describe, expect, it, vi } from 'vitest';
import { connectPostgres, runSendTest } from '../jobs/priceAlertSendTest.ts';
import type { Connection, SendTestDeps } from '../jobs/priceAlertSendTest.ts';
import { dispatchDeliveries, prepareDeliveries, runPriceAlertWorker } from '../jobs/priceAlertCheck.ts';
import { SITE, maple, otherRenter, owner, renter, setup, unverified } from './alertFixture.ts';

// The one-time send test, run against local Postgres (PGlite) with a fake email provider. Test data only:
// the database URL and key below are made-up values that only exist to check they're never printed.
const PASSWORD = 'not-a-real-password-7Q';
const KEY = 're_not_a_real_key_5X';
const ENV = {
  ALERT_DATABASE_URL: `postgresql://postgres.testref:${PASSWORD}@db.example.test:5432/postgres`,
  RESEND_API_KEY: KEY,
  RENTCHECK_SITE_URL: SITE,
};
const oak = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'; // a second listing, 2 bedrooms, $1,800/month

async function world() {
  const local = await setup();
  const { db, asUser, query, provider } = local;
  await asUser(owner);
  await db.query(`insert into public.rentcheck_listings
    (id,owner_id,title,description,address,city,state,price,beds,baths,sqft,listing_type,available_from,images,host_name)
    values ($1,$2,'Oak flat','A bright two-bedroom flat close to campus and the train station.','7 Oak Street','New Brunswick','NJ',1800,2,1,800,'Lease','2026-12-01',array['https://example.test/photo.jpg'],'Alex')`, [oak, owner]);
  // Three alerts that all fire once prices drop; only renter.one on Maple is the test pair.
  const pair = await local.saveAlert(renter, 'per_bed', 650);
  await local.saveAlert(otherRenter, 'total', 1950);
  await asUser(renter);
  await db.query('insert into public.rentcheck_price_alerts(user_id,listing_id,basis,threshold) values ($1,$2,$3,$4)', [renter, oak, 'total', 1750]);
  await local.editListing({ price: 1900 }); // Maple: $633 per bed
  await asUser(owner);
  await db.query('update public.rentcheck_listings set price = 1700 where id = $1', [oak]);

  const send = vi.spyOn(provider, 'send');
  const connect = vi.fn(async (): Promise<Connection> => ({ query, close: async () => {} }));
  const createProvider = vi.fn(() => provider);
  const lines: string[] = [];
  const run = (args: string[], env: SendTestDeps['env'] = ENV) =>
    runSendTest({ args, env, connect, createProvider, log: line => lines.push(line), now: local.now });
  return { ...local, pair, send, connect, createProvider, lines, run };
}

const PAIR = ['--listing', maple, '--to', 'renter.one@example.test'];

describe('one-time alert email test command', () => {
  it('refuses unclear arguments before reading settings or connecting', async () => {
    const t = await world();
    for (const args of [
      ['--listing', maple],
      ['--to', 'renter.one@example.test', '--send'],
      ['--listing', 'maple', '--to', 'renter.one@example.test'],
      ['--listing', maple, '--to', 'renter.one@example.test', '--to', 'renter.two@example.test'],
      ['--listing', maple, '--to', 'renter.one@example.test,renter.two@example.test'],
      [...PAIR, '--all'],
    ]) expect(await t.run(args)).toBe(2);
    expect(t.lines.filter(line => line.startsWith('Usage:'))).toHaveLength(6);
    expect(t.connect).not.toHaveBeenCalled();
    expect(t.createProvider).not.toHaveBeenCalled();
  });

  it('names missing settings without connecting', async () => {
    const t = await world();
    expect(await t.run([...PAIR, '--send'], { RESEND_API_KEY: KEY })).toBe(1);
    expect(t.lines).toEqual([
      `One-time alert email test. Listing: ${maple}. Recipient: renter.one@example.test.`,
      'Settings: ALERT_DATABASE_URL missing, RESEND_API_KEY set, RENTCHECK_SITE_URL missing. Sender: RentCheck alerts <onboarding@resend.dev>.',
      'Add ALERT_DATABASE_URL, RENTCHECK_SITE_URL to .env.alerts.local (server-only, ignored by Git), then run this again. Nothing was connected or sent.',
    ]);
    expect(t.connect).not.toHaveBeenCalled();
  });

  it('refuses a database URL or key that is also in a VITE_ setting', async () => {
    const t = await world();
    expect(await t.run([...PAIR, '--send'], { ...ENV, VITE_ALERT_DATABASE_URL: ENV.ALERT_DATABASE_URL })).toBe(1);
    expect(t.lines.at(-1)).toBe('Stopped: VITE_ALERT_DATABASE_URL holds a server-only secret, and VITE_ settings reach the browser. Remove it. Nothing was connected or sent.');
    expect(t.connect).not.toHaveBeenCalled();
    expect(t.lines.join('\n')).not.toContain(PASSWORD);
  });

  it('without --send, checks settings only: no connection, no provider, no email', async () => {
    const t = await world();
    expect(await t.run(PAIR)).toBe(0);
    expect(t.lines).toEqual([
      `One-time alert email test. Listing: ${maple}. Recipient: renter.one@example.test.`,
      'Settings: ALERT_DATABASE_URL set, RESEND_API_KEY set, RENTCHECK_SITE_URL set. Sender: RentCheck alerts <onboarding@resend.dev>.',
      'Settings look complete. Nothing was connected or sent. Add --send to queue and send at most one email for this listing and recipient.',
    ]);
    expect(t.connect).not.toHaveBeenCalled();
    expect(t.createProvider).not.toHaveBeenCalled();
    expect(await t.deliveries()).toEqual([]);
  });

  it('with --send, queues and sends only the pair’s email, once', async () => {
    const t = await world();
    expect(await t.run([...PAIR, '--send'])).toBe(0);
    expect(t.connect).toHaveBeenCalledWith(ENV.ALERT_DATABASE_URL);
    expect(t.createProvider).toHaveBeenCalledWith({ apiKey: KEY, from: 'RentCheck alerts <onboarding@resend.dev>' });
    expect(t.send).toHaveBeenCalledTimes(1);
    expect(t.provider.outbox.map(email => [email.to, email.subject])).toEqual([['renter.one@example.test', 'Price drop: Sunny apartment is now $633 per bed']]);
    // Renter two's Maple alert and renter one's Oak alert were due too, but weren't queued.
    const rows = await t.deliveries();
    expect(rows.map(row => [row.alert_id, row.status, row.attempts])).toEqual([[t.pair, 'accepted', 1]]);
    expect(rows[0].idempotency_key).toMatch(new RegExp(`^rentcheck-price-drop-${t.pair}-633-[0-9a-f]{16}$`));
    expect(t.lines.slice(2)).toEqual([
      'Alert: below $650 per bed. Listing is published, listed at $633 per bed.',
      'Queued: 1. Accepted by Resend: 1.',
      `Delivery record: {"status":"accepted","attempts":1,"last_error":null,"provider_message_id":"fake-${rows[0].idempotency_key}"}`,
    ]);

    // Running it again sends nothing.
    t.lines.length = 0;
    expect(await t.run([...PAIR, '--send'])).toBe(0);
    expect(t.lines[3]).toBe('Queued: 0. Accepted by Resend: 0.');
    expect(t.send).toHaveBeenCalledTimes(1);
    expect(t.lines.join('\n')).not.toMatch(new RegExp(`${PASSWORD}|${KEY}`));
  });

  it('leaves other pending emails in the queue alone', async () => {
    const t = await world();
    expect(await prepareDeliveries({ query: t.query, siteUrl: SITE, from: t.provider.from, now: t.now })).toBe(3); // a full worker would send 3
    // Put the other two first in line, so an unscoped claim would take one of them.
    await t.query(`update public.rentcheck_price_alert_deliveries set next_attempt_at = next_attempt_at - interval '1 hour' where alert_id <> $1`, [t.pair]);
    expect(await t.run([...PAIR, '--send'])).toBe(0);
    expect(t.send).toHaveBeenCalledTimes(1);
    expect(t.provider.outbox.map(email => email.to)).toEqual(['renter.one@example.test']);
    const rows = await t.deliveries();
    expect(rows.filter(row => row.status === 'accepted').map(row => row.alert_id)).toEqual([t.pair]);
    expect(rows.filter(row => row.status === 'pending').map(row => row.attempts)).toEqual([0, 0]);
    expect(t.lines[3]).toBe('Queued: 0. Accepted by Resend: 1.'); // already queued by the earlier pass
  });

  it('never sends a queued email that went out of date, and never sends it to another address', async () => {
    const t = await world();
    await prepareDeliveries({ query: t.query, siteUrl: SITE, from: t.provider.from, now: t.now, scope: { listingId: maple, email: 'renter.one@example.test' } });
    // The renter changes their address before the test runs: the queued email is for the old one.
    await t.query('update auth.users set email = $1 where id = $2', ['renter.one.new@example.test', renter]);
    expect(await t.run([...PAIR, '--send'])).toBe(1); // the old address no longer has an account
    // For the new address, the queued email isn't addressed to it, so this test doesn't touch it.
    expect(await t.run(['--listing', maple, '--to', 'renter.one.new@example.test', '--send'])).toBe(0);
    expect(t.send).not.toHaveBeenCalled();
    expect((await t.deliveries()).map(row => row.status)).toEqual(['pending']);

    // A worker scoped to the new address can't claim it either: it isn't addressed there.
    const scoped = await dispatchDeliveries({ query: t.query, provider: t.provider, now: t.now, scope: { listingId: maple, email: 'renter.one.new@example.test' } });
    expect(scoped).toMatchObject({ accepted: [], canceled: [] });
    // A worker scoped to the old pair cancels it, but doesn't queue anything for an address outside its scope.
    const old = await dispatchDeliveries({ query: t.query, provider: t.provider, now: t.now, scope: { listingId: maple, email: 'renter.one@example.test' } });
    expect(old).toMatchObject({ accepted: [], canceled: [{ alertId: t.pair, reason: 'recipient_changed' }] });
    expect((await t.deliveries()).map(row => row.status)).toEqual(['canceled']);
    expect(t.send).not.toHaveBeenCalled();

    // The regular (unscoped) worker prepares the email again for the current address and sends it.
    const full = await runPriceAlertWorker({ query: t.query, provider: t.provider, siteUrl: SITE, now: t.now });
    expect(full.accepted.filter(email => email.alertId === t.pair).map(email => email.to)).toEqual(['renter.one.new@example.test']);
    expect(t.provider.outbox.filter(email => email.subject.includes('$633 per bed')).map(email => email.to)).toEqual(['renter.one.new@example.test']);
  });

  it('never resends the pair’s possibly delivered email after the retry window, and says the outcome is unknown', async () => {
    const t = await world();
    await prepareDeliveries({ query: t.query, siteUrl: SITE, from: t.provider.from, now: t.now, scope: { listingId: maple, email: 'renter.one@example.test' } });
    // An earlier attempt timed out a day ago: it may have been delivered, and Resend may no longer know its key.
    await t.query(`update public.rentcheck_price_alert_deliveries set attempts = 1, maybe_accepted_at = $1::timestamptz - interval '24 hours'`, [t.now()]);
    expect(await t.run([...PAIR, '--send'])).toBe(1);
    expect(t.send).not.toHaveBeenCalled();
    expect(t.lines.join('\n')).toContain('stopped, an earlier attempt may have been delivered (outcome unknown): idempotency_window_expired');
  });

  it('stops before queuing for an unverified, unknown or alert-less recipient', async () => {
    const t = await world();
    await t.query('insert into public.rentcheck_price_alerts(user_id,listing_id,basis,threshold) values ($1,$2,$3,$4)', [unverified, maple, 'total', 1950]);
    const cases: [string, string, string][] = [
      ['not.verified@example.test', maple, 'Stopped: not.verified@example.test hasn’t verified its email address. Nothing was queued or sent.'],
      ['nobody@example.test', maple, 'Stopped: no account uses nobody@example.test. Nothing was queued or sent.'],
      ['owner@example.test', maple, `Stopped: owner@example.test has no price-drop alert on listing ${maple}. Nothing was queued or sent.`],
      ['renter.two@example.test', oak, `Stopped: renter.two@example.test has no price-drop alert on listing ${oak}. Nothing was queued or sent.`],
    ];
    for (const [to, listing, message] of cases) {
      expect(await t.run(['--listing', listing, '--to', to, '--send'])).toBe(1);
      expect(t.lines.at(-1)).toBe(message);
    }
    expect(t.send).not.toHaveBeenCalled();
    expect(await t.deliveries()).toEqual([]);
  });

  it('reports a pair whose price isn’t below the threshold without sending', async () => {
    const t = await world();
    await t.editListing({ price: 2000 }); // back to $667 per bed
    expect(await t.run([...PAIR, '--send'])).toBe(0);
    expect(t.lines.slice(2)).toEqual([
      'Alert: below $650 per bed. Listing is published, listed at $667 per bed.',
      'Queued: 0. Accepted by Resend: 0.',
      'No delivery recorded: the listed price isn’t below the alert’s threshold, or this drop was already handled.',
    ]);
    expect(t.send).not.toHaveBeenCalled();
  });

  it('hides the database URL and password when a connection fails', async () => {
    const t = await world();
    t.connect.mockRejectedValueOnce(new Error(`could not connect to ${ENV.ALERT_DATABASE_URL} with password ${PASSWORD}`));
    expect(await t.run([...PAIR, '--send'])).toBe(1);
    expect(t.lines.at(-1)).toBe('Stopped: could not connect to [hidden] with password [hidden]');
    expect(t.send).not.toHaveBeenCalled();
  });

  it('uses the real driver and closes cleanly when nothing is listening (this machine only)', async () => {
    const lines: string[] = [];
    const url = `postgresql://postgres:${PASSWORD}@127.0.0.1:1/postgres`;
    const code = await runSendTest({ args: [...PAIR, '--send'], env: { ...ENV, ALERT_DATABASE_URL: url },
      connect: connectPostgres, createProvider: ({ from }) => ({ from, send: vi.fn() }), log: line => lines.push(line) });
    expect(code).toBe(1);
    expect(lines.at(-1)).toMatch(/^Stopped: .*ECONNREFUSED/);
    expect(lines.join('\n')).not.toContain(PASSWORD);
  });
});
