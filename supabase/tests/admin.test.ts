import { describe, expect, it } from 'vitest';
import { createLocalDb } from './localDb.ts';

const ADMIN = '11111111-1111-4111-8111-111111111111';
const RENTER = '22222222-2222-4222-8222-222222222222';

describe('admin decisions', () => {
  it('lets everyone read, only admins write', async () => {
    const { db, asUser, query } = await createLocalDb();
    await query("insert into auth.users (id, email) values ($1, 'as4846@scarletmail.rutgers.edu'), ($2, 'renter@example.edu')", [ADMIN, RENTER]);

    await asUser(RENTER);
    expect((await db.query('select public.rentcheck_is_admin() as admin')).rows[0]).toEqual({ admin: false });
    await expect(db.query("insert into public.rentcheck_admin_reviews (listing_key, status) values ('x', 'hidden')")).rejects.toThrow();

    await asUser(ADMIN);
    expect((await db.query('select public.rentcheck_is_admin() as admin')).rows[0]).toEqual({ admin: true });
    await db.query("insert into public.rentcheck_admin_reviews (listing_key, status, photo_url) values ('x', 'hidden', 'https://example.com/a.jpg')");
    await expect(db.query("update public.rentcheck_admin_reviews set photo_url = 'http://insecure' where listing_key = 'x'")).rejects.toThrow();

    await asUser(null);
    expect((await db.query('select listing_key, status from public.rentcheck_admin_reviews')).rows).toEqual([{ listing_key: 'x', status: 'hidden' }]);
    await expect(db.query("delete from public.rentcheck_admin_reviews where listing_key = 'x'")).rejects.toThrow();

    await asUser(RENTER);
    const removed = await db.query("delete from public.rentcheck_admin_reviews where listing_key = 'x' returning listing_key");
    expect(removed.rows).toEqual([]);
    expect((await db.query('select count(*)::int as n from public.rentcheck_admins')).rows[0]).toEqual({ n: 0 });
  }, 60000);

  it('makes invited emails admins when they sign up', async () => {
    const { db, asUser, query } = await createLocalDb();
    await query("insert into auth.users (id, email) values ($1, 'atharvasasankar475@gmail.com'), ($2, 'renter@example.edu')", [ADMIN, RENTER]);
    await asUser(ADMIN);
    expect((await db.query('select public.rentcheck_is_admin() as admin')).rows[0]).toEqual({ admin: true });
    await asUser(RENTER);
    expect((await db.query('select public.rentcheck_is_admin() as admin')).rows[0]).toEqual({ admin: false });
    await expect(db.query('select * from public.rentcheck_admin_invites')).rejects.toThrow();
  }, 60000);
});
