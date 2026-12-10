/**
 * Price-drop alert worker. It reads every renter's alerts and auth.users emails, so it runs server-side
 * with the database's privileged role, never from the browser. Nothing here schedules itself.
 *
 * prepareDeliveries records one pending email per new drop below an alert's threshold, rendered once
 * and keyed by a fingerprint of exactly what the provider receives. dispatchDeliveries claims pending
 * emails under a lease, revalidates each against current data and hands it to the provider.
 *
 * Just before each provider call the worker sets maybe_accepted_at; only a definite refusal restores
 * the earlier value, so it is null exactly when no attempt could have delivered the email. Once set, the
 * email is never replaced by a corrected one, and is resent with the same key only within 23 hours.
 * Delivery is at most once per key, not exactly once: an email can go out stale if data changes
 * between the last check and the send, or twice if the provider loses a key early.
 */
import { createHash } from 'node:crypto';
import { ProviderError } from './emailProvider.ts';
import type { EmailProvider } from './emailProvider.ts';

export type Basis = 'total' | 'per_bed';
export type Query = <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;

export interface PriceDropEmail {
  /** The sender; part of the idempotency key. */
  from: string;
  to: string;
  subject: string;
  text: string;
  listingUrl: string;
  /** What changed, in the alert's basis. `from` is the price before the latest change, if known. */
  change: { basis: Basis; from: number | null; to: number; threshold: number };
  alertId: string;
  listingId: string;
}

interface DueAlert {
  alert_id: string;
  user_id: string;
  listing_id: string;
  basis: Basis;
  threshold: number;
  title: string;
  address: string;
  listed_price: number;
  previous_listed_price: number | null;
  email: string;
}

// Due: published listing, verified owner email, and a price strictly below the threshold and below any
// price already (possibly) emailed for this alert in the same basis, so a rerun or a bounce adds nothing.
const DUE_ALERTS = `
  select a.id as alert_id, a.user_id, a.listing_id, a.basis, a.threshold, l.title, l.address,
    public.rentcheck_listed_price(l.price, l.beds, a.basis) as listed_price,
    case when l.previous_price is null then null
      else public.rentcheck_listed_price(l.previous_price, l.previous_beds, a.basis) end as previous_listed_price,
    u.email
  from public.rentcheck_price_alerts a
  join public.rentcheck_listings l on l.id = a.listing_id
  join rentcheck_private.alert_recipients u on u.id = a.user_id
  where l.status = 'published'
    and u.email_confirmed_at is not null and coalesce(u.email, '') <> ''
    and public.rentcheck_listed_price(l.price, l.beds, a.basis) < a.threshold
    and not exists (
      select 1 from public.rentcheck_price_alert_deliveries d
      where d.alert_id = a.id and d.basis = a.basis
        and (d.status <> 'canceled' or d.maybe_accepted_at is not null)
        and d.listed_price <= public.rentcheck_listed_price(l.price, l.beds, a.basis)
    )
    and ($1::uuid is null or a.listing_id = $1::uuid)
    and ($2::text is null or lower(u.email) = lower($2::text))
    and ($3::uuid is null or a.id = $3::uuid)
  order by a.created_at, a.id limit $4::integer`;

/** The same email for the same drop gets the same key; a different email never does. */
export function idempotencyKey(alertId: string, listedPrice: number, email: Pick<PriceDropEmail, 'from' | 'to' | 'subject' | 'text'>): string {
  const fingerprint = createHash('sha256').update(JSON.stringify([email.from, email.to, email.subject, email.text])).digest('hex').slice(0, 16);
  return `rentcheck-price-drop-${alertId}-${listedPrice}-${fingerprint}`;
}

// A drop canceled before it could have reached the provider can become pending again, with the current
// email and its own key; anything else already recorded for this drop is left alone.
const RECORD = `
  insert into public.rentcheck_price_alert_deliveries as d
    (alert_id, user_id, listing_id, basis, threshold, listed_price, previous_listed_price, idempotency_key, message, next_attempt_at, created_at, updated_at)
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $10, $10)
  on conflict (alert_id, basis, listed_price) do update set
    status = 'pending', attempts = 0, locked_until = null, last_error = null, listing_id = excluded.listing_id,
    threshold = excluded.threshold, previous_listed_price = excluded.previous_listed_price, message = excluded.message,
    idempotency_key = excluded.idempotency_key,
    next_attempt_at = excluded.next_attempt_at, updated_at = excluded.updated_at
  where d.status = 'canceled' and d.maybe_accepted_at is null
  returning id`;

const money = (value: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value);
const amount = (value: number, basis: Basis) => basis === 'per_bed' ? `${money(value)} per bed` : `${money(value)}/month`;

export function priceDropEmail(alert: DueAlert, siteUrl: string, from: string): PriceDropEmail {
  const site = siteUrl.replace(/\/+$/, '');
  const listingUrl = `${site}/listings/${alert.listing_id}`;
  const now = amount(alert.listed_price, alert.basis);
  const dropped = alert.previous_listed_price != null && alert.previous_listed_price > alert.listed_price
    ? `dropped from ${amount(alert.previous_listed_price, alert.basis)} to ${now}`
    : `is now ${now}`;
  return {
    from,
    to: alert.email,
    subject: `Price drop: ${alert.title} is now ${now}`,
    text: [
      `The listed rent for ${alert.title} (${alert.address}) ${dropped}, below your alert price of ${amount(alert.threshold, alert.basis)}.`,
      '',
      `See the listing: ${listingUrl}`,
      '',
      'Prices can change again, so confirm the rent with the landlord before applying.',
      `You’re getting this because you saved a price-drop alert on RentCheck. Turn it off: ${site}/saved#price-alerts`,
    ].join('\n'),
    listingUrl,
    change: { basis: alert.basis, from: alert.previous_listed_price, to: alert.listed_price, threshold: alert.threshold },
    alertId: alert.alert_id,
    listingId: alert.listing_id,
  };
}

interface Claimed {
  id: string; alert_id: string; listing_id: string; basis: Basis; threshold: number; listed_price: number;
  idempotency_key: string; message: PriceDropEmail;
  /** Including this claim. */
  attempts: number;
  /** Set if an earlier attempt may have been accepted. */
  maybe_accepted_at: Date | null;
}

// Leases the next due pending email until $2; `skip locked` keeps two workers off the same email.
const CLAIM = `
  update public.rentcheck_price_alert_deliveries
  set attempts = attempts + 1, locked_until = $2, updated_at = $1
  where id = (
    select id from public.rentcheck_price_alert_deliveries
    where status = 'pending' and next_attempt_at <= $1 and (locked_until is null or locked_until <= $1)
      and ($3::uuid is null or listing_id = $3::uuid)
      and ($4::text is null or lower(message->>'to') = lower($4::text))
    order by next_attempt_at, created_at
    limit 1
    for update skip locked)
  returning id, alert_id, listing_id, basis, threshold, listed_price, idempotency_key, message, attempts, maybe_accepted_at`;

// The alert, listing and owner as they are now. No row: the alert was turned off.
const CURRENT = `
  select a.id as alert_id, a.user_id, a.listing_id, a.basis, a.threshold, l.title, l.address,
    l.status = 'published' as published,
    public.rentcheck_listed_price(l.price, l.beds, a.basis) as listed_price,
    case when l.previous_price is null then null
      else public.rentcheck_listed_price(l.previous_price, l.previous_beds, a.basis) end as previous_listed_price,
    coalesce(u.email, '') as email,
    (u.email_confirmed_at is not null and coalesce(u.email, '') <> '') as verified
  from public.rentcheck_price_alert_deliveries d
  join public.rentcheck_price_alerts a on a.id = d.alert_id
  join public.rentcheck_listings l on l.id = a.listing_id
  join rentcheck_private.alert_recipients u on u.id = a.user_id
  where d.id = $1`;
interface Current extends DueAlert { published: boolean; verified: boolean }

/** Why a prepared email no longer says what it would say now, or null if it still does. */
function outdatedReason(claimed: Pick<Claimed, 'listing_id' | 'basis' | 'threshold' | 'listed_price' | 'message'>, current: DueAlert, sender: string): string | null {
  const { message } = claimed;
  if (current.listing_id !== claimed.listing_id || current.listing_id !== message.listingId) return 'listing_changed';
  if (current.basis !== claimed.basis || current.basis !== message.change.basis) return 'basis_changed';
  if (current.threshold !== claimed.threshold || current.threshold !== message.change.threshold) return 'threshold_changed';
  if (current.listed_price !== claimed.listed_price || current.listed_price !== message.change.to) return 'price_changed';
  if (current.email !== message.to) return 'recipient_changed';
  if (message.from !== sender) return 'sender_changed';
  // Everything else (title, address, previous price, links), re-rendered with the original site address.
  const suffix = `/listings/${message.listingId}`;
  if (!message.listingUrl?.endsWith(suffix)) return 'details_changed';
  const fresh = priceDropEmail(current, message.listingUrl.slice(0, -suffix.length), message.from);
  const same = fresh.subject === message.subject && fresh.text === message.text && fresh.listingUrl === message.listingUrl
    && fresh.change.from === message.change.from;
  return same ? null : 'details_changed';
}

/** Minutes to wait after each failed attempt; all of them fit well inside Resend's 24-hour key window. */
export const RETRY_MINUTES = [1, 5, 30, 120, 360];
export const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;
export const LEASE_MS = 5 * 60_000;
/** Resend keeps idempotency keys for 24 hours; the hour's margin covers clock differences. */
export const SAFE_RETRY_WINDOW_MS = 23 * 60 * 60_000;

/** Limits a run to one listing and one recipient (the one-time send test). */
export interface DeliveryScope { listingId: string; email: string }
const scopeParams = (scope?: DeliveryScope) => [scope?.listingId ?? null, scope?.email ?? null];

/**
 * How many alerts are due right now, by the same query the worker uses. A select: it records and sends
 * nothing, so it is safe for a connectivity check. Counts only; no address or ID leaves it.
 */
export async function countDueAlerts(query: Query, scope?: DeliveryScope): Promise<number> {
  // $3 (one alert) and $4 (a limit) are null: no restriction beyond the scope.
  const { rows } = await query<{ due: number | string }>(`select count(*) as due from (${DUE_ALERTS}) due_alerts`, [...scopeParams(scope), null, null]);
  return Number(rows[0]?.due ?? 0);
}

export interface DispatchResult {
  accepted: PriceDropEmail[];
  retrying: { alertId: string; code: string; nextAttemptAt: Date }[];
  failed: { alertId: string; code: string }[];
  canceled: { alertId: string; reason: string }[];
  /** Recorded as failed, but an attempt may have been delivered: the renter may or may not have it. */
  uncertain: { alertId: string; reason: string }[];
  /** The provider settings are wrong: dispatch stopped and the email stays pending. */
  stopped?: string;
}

export async function prepareDeliveries({ query, siteUrl, from, now = () => new Date(), scope, alertId = null, limit = null }: {
  query: Query; siteUrl: string; from: string; now?: () => Date; scope?: DeliveryScope; alertId?: string | null; limit?: number | null;
}): Promise<number> {
  const { rows } = await query<DueAlert>(DUE_ALERTS, [...scopeParams(scope), alertId, limit]);
  let prepared = 0;
  for (const alert of rows) {
    const email = priceDropEmail(alert, siteUrl, from);
    const recorded = await query<{ id: string }>(RECORD, [alert.alert_id, alert.user_id, alert.listing_id, alert.basis, alert.threshold,
      alert.listed_price, alert.previous_listed_price, idempotencyKey(alert.alert_id, alert.listed_price, email), JSON.stringify(email), now()]);
    prepared += recorded.rows.length;
  }
  return prepared;
}

export async function dispatchDeliveries({ query, provider, now = () => new Date(), leaseMs = LEASE_MS, limit = 100, scope, siteUrl }: {
  query: Query; provider: EmailProvider; now?: () => Date; leaseMs?: number; limit?: number; scope?: DeliveryScope;
  /** Where links in a re-prepared email point; defaults to the site the outdated email was prepared with. */
  siteUrl?: string;
}): Promise<DispatchResult> {
  const result: DispatchResult = { accepted: [], retrying: [], failed: [], canceled: [], uncertain: [] };
  for (let i = 0; i < limit; i++) {
    const at = now();
    const claimed = (await query<Claimed>(CLAIM, [at, new Date(at.getTime() + leaseMs), ...scopeParams(scope)])).rows[0];
    if (!claimed) break;
    const { id, alert_id: alertId, message } = claimed;
    const prior = claimed.maybe_accepted_at; // from earlier attempts only
    // Records this claim's outcome unless another worker has since claimed (each claim adds an attempt)
    // or settled the email; that worker's record stands.
    const settle = async (set: string, params: unknown[] = []) => (await query<{ id: string }>(
      `update public.rentcheck_price_alert_deliveries set ${set}, locked_until = null, updated_at = $3
       where id = $1 and status = 'pending' and attempts = $2 returning id`, [id, claimed.attempts, at, ...params])).rows.length > 0;
    const giveUp = async (code: string) => {
      if (!await settle(`status = 'failed', last_error = $4`, [code])) return;
      if (prior) result.uncertain.push({ alertId, reason: code });
      else result.failed.push({ alertId, code });
    };

    if (claimed.attempts > MAX_ATTEMPTS) {
      await giveUp('retries_exhausted');
      continue;
    }
    const current = (await query<Current>(CURRENT, [id])).rows[0];
    if (!current) continue; // the alert was turned off; its email went with it
    const reason = !current.published ? 'listing_unpublished' : !current.verified ? 'email_unverified'
      : !(current.listed_price < current.threshold) ? 'price_not_below' : null;
    if (reason) {
      // Not an attempt. A possibly accepted email keeps its mark and still counts as sent for later drops.
      if (await settle(`status = 'canceled', attempts = attempts - 1, last_error = $4`, [reason])) result.canceled.push({ alertId, reason });
      continue;
    }
    const outdated = outdatedReason(claimed, current, provider.from);
    if (outdated && !prior) {
      // Nothing could have been delivered: replace it with the email as it would be prepared now.
      if (await settle(`status = 'canceled', attempts = 0, last_error = $4`, [outdated])) {
        result.canceled.push({ alertId, reason: outdated });
        const site = siteUrl ?? message.listingUrl.slice(0, -`/listings/${message.listingId}`.length);
        await prepareDeliveries({ query, siteUrl: site, from: provider.from, now: () => at, scope, alertId });
      }
      continue;
    }
    if (outdated) {
      // The old email may already be with the renter, and its key must never carry a different email.
      const code = `outdated_after_attempt:${outdated}`;
      if (await settle(`status = 'failed', attempts = attempts - 1, last_error = $4`, [code])) result.uncertain.push({ alertId, reason: outdated });
      continue;
    }
    if (prior && at.getTime() - new Date(prior).getTime() >= SAFE_RETRY_WINDOW_MS) {
      await giveUp('idempotency_window_expired');
      continue;
    }

    // Recorded before the call, while the lease still holds, so a worker that stops mid-send leaves it set.
    const sendAt = now();
    const marked = await query<{ id: string }>(
      `update public.rentcheck_price_alert_deliveries set maybe_accepted_at = coalesce(maybe_accepted_at, $3), updated_at = $3
       where id = $1 and status = 'pending' and attempts = $2 and locked_until > $3 returning id`, [id, claimed.attempts, sendAt]);
    if (!marked.rows.length) continue; // lease expired; another worker may have it

    let accepted: { id: string };
    try {
      accepted = await provider.send({ from: message.from, to: message.to, subject: message.subject, text: message.text }, claimed.idempotency_key);
    } catch (error) {
      const failure = error instanceof ProviderError ? error : new ProviderError('retry', 'send_error', true);
      // A refusal restores what earlier attempts left, so it never clears an earlier uncertainty.
      const mark = failure.maybeAccepted ? 'coalesce($5::timestamptz, maybe_accepted_at)' : '$5::timestamptz';
      if (failure.kind === 'config') {
        await settle(`attempts = attempts - 1, last_error = $4, maybe_accepted_at = ${mark}`, [failure.code, prior]);
        result.stopped = failure.code;
        break;
      }
      if (failure.kind === 'reject' || claimed.attempts >= MAX_ATTEMPTS) {
        if (await settle(`status = 'failed', last_error = $4, maybe_accepted_at = ${mark}`, [failure.code, prior])) {
          if (failure.maybeAccepted || prior) result.uncertain.push({ alertId, reason: failure.code });
          else result.failed.push({ alertId, code: failure.code });
        }
        continue;
      }
      const nextAttemptAt = new Date(at.getTime() + RETRY_MINUTES[claimed.attempts - 1] * 60_000);
      if (await settle(`last_error = $4, maybe_accepted_at = ${mark}, next_attempt_at = $6`, [failure.code, prior, nextAttemptAt])) {
        result.retrying.push({ alertId, code: failure.code, nextAttemptAt });
      }
      continue;
    }
    // Recorded whoever holds the claim now: the provider accepted it. If the worker stops before this, the
    // next one resends with the same key inside the window, and the provider doesn't send it twice.
    await query(`update public.rentcheck_price_alert_deliveries set status = 'accepted', provider_message_id = $2, accepted_at = $3, last_error = null, locked_until = null, updated_at = $3 where id = $1`, [id, accepted.id, at]);
    result.accepted.push(message);
  }
  return result;
}

/** One worker pass: record new drops, then dispatch everything that's due. */
export async function runPriceAlertWorker(options: {
  query: Query; provider: EmailProvider; siteUrl: string; now?: () => Date; leaseMs?: number; limit?: number; scope?: DeliveryScope;
}) {
  const prepared = await prepareDeliveries({ ...options, from: options.provider.from });
  return { prepared, ...(await dispatchDeliveries(options)) };
}
