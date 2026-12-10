import { describe, expect, it } from 'vitest';
import { idempotencyKey } from '../jobs/priceAlertCheck.ts';
import { owner, otherRenter, renter, SITE, maple, setup, unverified } from './alertFixture.ts';

// The price-drop alert worker with a fake provider: which drops become emails, and what they say.
type Run = Awaited<ReturnType<Awaited<ReturnType<typeof setup>>['run']>>;
const nothing = (result: Run) => expect(result).toEqual({ prepared: 0, accepted: [], retrying: [], failed: [], canceled: [], uncertain: [] });

describe('price-drop alert worker: which drops become emails', () => {
  it('does nothing when the price equals the threshold', async () => {
    const t = await setup();
    await t.saveAlert(renter, 'total', 1900);
    await t.editListing({ price: 1900 });
    nothing(await t.run());
    expect(t.provider.outbox).toEqual([]);
    expect(await t.deliveries()).toEqual([]);
  });

  it('prepares one email when the price goes strictly below, with what changed and the listing link', async () => {
    const t = await setup();
    const alertId = await t.saveAlert(renter, 'total', 1900);
    await t.editListing({ price: 1850 });
    const { accepted: prepared } = await t.run();
    expect(prepared).toHaveLength(1);
    const key = idempotencyKey(alertId, 1850, prepared[0]);
    expect(key).toMatch(new RegExp(`^rentcheck-price-drop-${alertId}-1850-[0-9a-f]{16}$`));
    expect(t.provider.outbox).toEqual(prepared.map(({ from, to, subject, text }) => ({ from, to, subject, text, idempotencyKey: key })));
    expect(prepared[0]).toEqual({
      from: 'RentCheck alerts <alerts@example.test>',
      to: 'renter.one@example.test',
      subject: 'Price drop: Sunny apartment is now $1,850/month',
      text: [
        'The listed rent for Sunny apartment (42 Maple Street) dropped from $2,000/month to $1,850/month, below your alert price of $1,900/month.',
        '',
        `See the listing: ${SITE}/listings/${maple}`,
        '',
        'Prices can change again, so confirm the rent with the landlord before applying.',
        `You’re getting this because you saved a price-drop alert on RentCheck. Turn it off: ${SITE}/saved#price-alerts`,
      ].join('\n'),
      listingUrl: `${SITE}/listings/${maple}`,
      change: { basis: 'total', from: 2000, to: 1850, threshold: 1900 },
      alertId,
      listingId: maple,
    });
    expect(await t.deliveries()).toEqual([expect.objectContaining({ alert_id: alertId, listed_price: 1850, previous_listed_price: 2000, status: 'accepted', attempts: 1, idempotency_key: key, provider_message_id: `fake-${key}` })]);
  });

  it('runs a delivery with the dedicated worker privileges without exposing other Auth users', async () => {
    const t = await setup();
    await t.saveAlert(renter, 'total', 1900);
    await t.editListing({ price: 1850 });
    await t.db.exec('reset role; set role rentcheck_alert_worker');
    try {
      const recipients = await t.db.query('select id from rentcheck_private.alert_recipients');
      expect(recipients.rows).toEqual([{ id: renter }]);
      await expect(t.db.query('select email from auth.users')).rejects.toThrow(/permission denied/);
      await expect(t.db.query('update public.rentcheck_listings set price = 1')).rejects.toThrow(/permission denied/);
      await expect(t.db.query('delete from public.rentcheck_price_alert_deliveries')).rejects.toThrow(/permission denied/);
      const result = await t.run({ query: (statement, params) => t.db.query(statement, params) });
      expect(result.accepted).toHaveLength(1);
    } finally {
      await t.db.exec('reset role');
    }
  });

  it('rerunning the check prepares no duplicate, including two checks at once and a price that bounces back', async () => {
    const t = await setup();
    await t.saveAlert(renter, 'total', 1900);
    await t.editListing({ price: 1850 });
    expect((await t.run()).accepted).toHaveLength(1);
    expect((await t.run()).accepted).toHaveLength(0);
    const [a, b] = await Promise.all([t.run(), t.run()]);
    expect(a.accepted.length + b.accepted.length).toBe(0);
    // Back up to $1,870 (still below $1,900, but higher than the price already emailed), then down again.
    await t.editListing({ price: 1870 });
    expect((await t.run()).accepted).toHaveLength(0);
    await t.editListing({ price: 1850 });
    expect((await t.run()).accepted).toHaveLength(0);
    expect(t.provider.outbox).toHaveLength(1);
    expect(await t.deliveries()).toHaveLength(1);
  });

  it('two checks racing on a new drop still prepare one email', async () => {
    const t = await setup();
    await t.saveAlert(renter, 'total', 1900);
    await t.editListing({ price: 1850 });
    const [a, b] = await Promise.all([t.run(), t.run()]);
    expect(a.accepted.length + b.accepted.length).toBe(1);
    expect(t.provider.outbox).toHaveLength(1);
  });

  it('emails again only for a further, lower drop', async () => {
    const t = await setup();
    await t.saveAlert(renter, 'total', 1900);
    await t.editListing({ price: 1850 });
    await t.run();
    await t.editListing({ price: 1800 });
    const { accepted: prepared } = await t.run();
    expect(prepared.map(email => email.change)).toEqual([{ basis: 'total', from: 1850, to: 1800, threshold: 1900 }]);
    expect(t.provider.outbox).toHaveLength(2);
  });

  it('a canceled alert produces no email', async () => {
    const t = await setup();
    const alertId = await t.saveAlert(renter, 'total', 1900);
    await t.asUser(renter);
    await t.db.query('delete from public.rentcheck_price_alerts where id = $1', [alertId]);
    await t.editListing({ price: 1500 });
    nothing(await t.run());
    expect(t.provider.outbox).toEqual([]);
  });

  it('an unpublished listing produces no email', async () => {
    const t = await setup();
    await t.saveAlert(renter, 'total', 1900);
    await t.editListing({ status: 'rented' });
    await t.editListing({ price: 1500 });
    nothing(await t.run());
    expect(t.provider.outbox).toEqual([]);
  });

  it('uses each alert’s saved price basis', async () => {
    const t = await setup();
    await t.saveAlert(renter, 'per_bed', 650); // $667 per bed today
    await t.saveAlert(otherRenter, 'total', 1950);
    await t.editListing({ price: 1949 }); // $650 per bed: not below 650; $1,949 total: below 1,950
    expect((await t.run()).accepted.map(email => [email.to, email.change])).toEqual([
      ['renter.two@example.test', { basis: 'total', from: 2000, to: 1949, threshold: 1950 }],
    ]);
    await t.editListing({ price: 1940 }); // $647 per bed, and a further drop for the total-rent alert
    const { accepted: prepared } = await t.run();
    expect(prepared.map(email => [email.to, email.change])).toEqual([
      ['renter.one@example.test', { basis: 'per_bed', from: 650, to: 647, threshold: 650 }],
      ['renter.two@example.test', { basis: 'total', from: 1949, to: 1940, threshold: 1950 }],
    ]);
    expect(prepared[0].text).toContain('dropped from $650 per bed to $647 per bed, below your alert price of $650 per bed');
  });

  it('looks up the alert owner’s verified email when the check runs', async () => {
    const t = await setup();
    await t.saveAlert(renter, 'total', 1900);
    await t.query('update auth.users set email = $1 where id = $2', ['renter.one.new@example.test', renter]);
    await t.editListing({ price: 1850 });
    expect((await t.run()).accepted.map(email => email.to)).toEqual(['renter.one.new@example.test']);

    // An owner whose email isn't verified gets nothing.
    const u = await setup();
    await u.query('update auth.users set email_confirmed_at = now() where id = $1', [unverified]);
    await u.saveAlert(unverified, 'total', 1900);
    await u.query('update auth.users set email_confirmed_at = null where id = $1', [unverified]);
    await u.editListing({ price: 1850 });
    expect((await u.run()).accepted).toEqual([]);
  });

  it('keeps delivery records and price history out of renters’ and owners’ hands', async () => {
    const t = await setup();
    await t.saveAlert(renter, 'total', 1900);
    await t.editListing({ price: 1850 });
    await t.run();
    for (const user of [null, renter, owner]) {
      await t.asUser(user);
      await expect(t.db.query('select * from public.rentcheck_price_alert_deliveries')).rejects.toThrow(/permission denied/);
    }
    // An owner can't rewrite what changed: the trigger keeps the real previous price.
    await t.asUser(owner);
    await t.db.query('update public.rentcheck_listings set previous_price = 9999, title = $1 where id = $2', ['Sunny apartment, updated', maple]);
    expect((await t.query<{ previous_price: number }>('select previous_price from public.rentcheck_listings where id = $1', [maple])).rows[0].previous_price).toBe(2000);
  });
});
