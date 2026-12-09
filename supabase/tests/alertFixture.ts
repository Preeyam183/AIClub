import { dispatchDeliveries, prepareDeliveries, runPriceAlertWorker } from '../jobs/priceAlertCheck.ts';
import { createFakeProvider } from '../jobs/emailProvider.ts';
import type { EmailProvider } from '../jobs/emailProvider.ts';
import { createLocalDb } from './localDb.ts';
import type { Query } from '../jobs/priceAlertCheck.ts';

// Test data for the price-drop alert worker: local Postgres, example.test addresses, an adjustable clock.
export const SITE = 'http://localhost:5173';
/** The sender every test provider is configured with. */
export const SENDER = 'RentCheck alerts <alerts@example.test>';
export const owner = '11111111-1111-4111-8111-111111111111';
export const renter = '22222222-2222-4222-8222-222222222222';
export const otherRenter = '33333333-3333-4333-8333-333333333333';
export const unverified = '44444444-4444-4444-8444-444444444444';
export const maple = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; // 3 bedrooms, $2,000/month ($667 per bed)

export interface DeliveryRow {
  alert_id: string; listed_price: number; previous_listed_price: number | null; status: string; attempts: number;
  idempotency_key: string; last_error: string | null; provider_message_id: string | null; locked_until: Date | null; next_attempt_at: Date;
  basis: string; maybe_accepted_at: Date | null;
}

export async function setup() {
  const local = await createLocalDb();
  const { db, asUser, query } = local;
  await query(`insert into auth.users(id, email, email_confirmed_at) values
    ($1, 'owner@example.test', now()), ($2, 'renter.one@example.test', now()),
    ($3, 'renter.two@example.test', now()), ($4, 'not.verified@example.test', null)`, [owner, renter, otherRenter, unverified]);
  await asUser(owner);
  await db.query(`insert into public.rentcheck_listings
    (id,owner_id,title,description,address,city,state,price,beds,baths,sqft,listing_type,available_from,images,host_name)
    values ($1,$2,'Sunny apartment','A spacious and comfortable apartment with plenty of natural light.','42 Maple Street','New Brunswick','NJ',2000,3,1,980,'Lease','2026-12-01',array['https://example.test/photo.jpg'],'Alex')`, [maple, owner]);

  const provider = createFakeProvider(SENDER);
  let clock = new Date('2026-12-04T15:00:00Z');
  return {
    ...local,
    provider,
    now: () => clock,
    /** Moves the worker's clock forward. */
    advance(minutes: number) { clock = new Date(clock.getTime() + minutes * 60_000); },
    /** Saves an alert the way the app does: as the renter, through row-level security. */
    async saveAlert(user: string, basis: 'total' | 'per_bed', threshold: number) {
      await asUser(user);
      const { rows } = await db.query<{ id: string }>('insert into public.rentcheck_price_alerts(user_id,listing_id,basis,threshold) values ($1,$2,$3,$4) returning id', [user, maple, basis, threshold]);
      return rows[0].id;
    },
    async turnOffAlert(user: string, alertId: string) {
      await asUser(user);
      await db.query('delete from public.rentcheck_price_alerts where id = $1', [alertId]);
    },
    /** The owner edits the listing, as the app does. */
    async editListing(changes: { price?: number; beds?: number; status?: 'published' | 'rented' }) {
      await asUser(owner);
      for (const [column, value] of Object.entries(changes)) {
        await db.query(`update public.rentcheck_listings set ${column} = $1 where id = $2`, [value, maple]);
      }
    },
    /** One worker pass. A different provider or query function stands in for a different worker. */
    run: (options: { provider?: EmailProvider; query?: Query } = {}) =>
      runPriceAlertWorker({ query: options.query ?? query, provider: options.provider ?? provider, siteUrl: SITE, now: () => clock }),
    deliveries: async () => (await query<DeliveryRow>(
      `select alert_id, listed_price, previous_listed_price, status, attempts, idempotency_key, last_error, provider_message_id, locked_until, next_attempt_at,
         basis, maybe_accepted_at
       from public.rentcheck_price_alert_deliveries order by created_at, listed_price desc`)).rows,
  };
}

/** The renter saved an alert, the owner lowered the rent, and the email is prepared but not sent. */
export async function prepareDrop(basis: 'total' | 'per_bed' = 'total', threshold = 1900, price = 1850) {
  const t = await setup();
  const alertId = await t.saveAlert(renter, basis, threshold);
  await t.editListing({ price });
  const count = await prepareDeliveries({ query: t.query, siteUrl: SITE, from: SENDER, now: t.now });
  if (count !== 1) throw new Error(`expected one prepared email, got ${count}`);
  const dispatch = (provider: EmailProvider, query: Query = t.query) => dispatchDeliveries({ query, provider, now: t.now });
  /** The renter saves the alert again with new settings (the app upserts, so the alert keeps its ID). */
  const resave = (changes: { basis?: 'total' | 'per_bed'; threshold?: number }) =>
    t.query('update public.rentcheck_price_alerts set basis = coalesce($2, basis), threshold = coalesce($3, threshold) where id = $1', [alertId, changes.basis ?? null, changes.threshold ?? null]);
  return { ...t, alertId, dispatch, resave };
}
