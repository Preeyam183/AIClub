import { describe, expect, it } from 'vitest';
import { maple, renter, setup, unverified } from './alertFixture.ts';

// 20261210063820_rentcheck_alerts_require_verified_email.sql, in local Postgres only (localDb loads
// every migration). The live database is not touched.

type T = Awaited<ReturnType<typeof setup>>;

async function trySave(t: T, user: string) {
  try { await t.saveAlert(user, 'total', 1900); return 'saved'; }
  catch (error) { return (error as Error).message.includes('row-level security') ? 'refused' : (error as Error).message; }
}

describe('price-drop alerts need a verified email', () => {
  it('refuses an unverified account and lets a verified one save, change and turn off its alert', async () => {
    const t = await setup();
    expect(await trySave(t, unverified)).toBe('refused');
    expect(await trySave(t, renter)).toBe('saved');
    await t.asUser(renter);
    await t.db.query('update public.rentcheck_price_alerts set threshold = 1800 where user_id = $1', [renter]);
    // Verification removed later (a changed, unconfirmed address): no more changes, but turning it off still works.
    await t.query('update auth.users set email_confirmed_at = null where id = $1', [renter]);
    await t.asUser(renter);
    await expect(t.db.query('update public.rentcheck_price_alerts set threshold = 1700 where user_id = $1', [renter])).rejects.toThrow(/row-level security/);
    expect((await t.db.query('select id from public.rentcheck_price_alerts where user_id = $1', [renter])).rows).toHaveLength(1);
    await t.db.query('delete from public.rentcheck_price_alerts where user_id = $1', [renter]);
    expect((await t.db.query('select id from public.rentcheck_price_alerts where user_id = $1', [renter])).rows).toHaveLength(0);
  });

  it('ignores verification claimed in the token or user metadata', async () => {
    const t = await setup();
    const claims = { sub: unverified, role: 'authenticated', email: 'not.verified@example.test', email_verified: true, user_metadata: { email_verified: true } };
    await t.db.exec('reset role');
    await t.db.query("select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', $2, false)", [unverified, JSON.stringify(claims)]);
    await t.db.exec('set role authenticated');
    await expect(t.db.query("insert into public.rentcheck_price_alerts (user_id, listing_id, basis, threshold) values ($1, $2, 'total', 1900)", [unverified, maple]))
      .rejects.toThrow(/row-level security/);
  });

  it('answers only for the signed-in user, not for signed-out visitors, and keeps rentcheck_private closed', async () => {
    const t = await setup();
    await t.asUser(unverified);
    expect((await t.db.query<{ ok: boolean }>('select rentcheck_policies.email_verified() as ok')).rows[0].ok).toBe(false);
    await t.asUser(renter);
    expect((await t.db.query<{ ok: boolean }>('select rentcheck_policies.email_verified() as ok')).rows[0].ok).toBe(true);
    await expect(t.db.query('select * from rentcheck_private.alert_recipients')).rejects.toThrow(/permission denied/);
    await t.asUser(null);
    await expect(t.db.query('select rentcheck_policies.email_verified()')).rejects.toThrow(/permission denied/);
  });

  it('still never emails an alert an unverified account saved before this migration', async () => {
    const t = await setup();
    await t.query("insert into public.rentcheck_price_alerts (user_id, listing_id, basis, threshold) values ($1, $2, 'total', 1900)", [unverified, maple]);
    await t.editListing({ price: 1800 });
    const result = await t.run();
    expect(t.provider.outbox).toEqual([]);
    expect(result).toMatchObject({ accepted: [] });
  });
});
