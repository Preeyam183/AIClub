/**
 * One-time email test against a real database, for one listing and one verified recipient:
 * `npm run alerts:send-test -- --listing <id> --to <email> [--send]`.
 *
 * Without --send it only checks the arguments and settings and connects to nothing. With --send it
 * confirms the recipient is a verified account with an alert on that listing, then runs one worker pass
 * scoped to that pair, sending at most one email. A rerun sends nothing new.
 *
 * Settings (server-only, from .env.alerts.local, never printed): ALERT_DATABASE_URL (privileged, because
 * the worker reads auth.users), RESEND_API_KEY, RENTCHECK_SITE_URL and optionally ALERT_EMAIL_FROM.
 */
import type { EmailProvider } from './emailProvider.ts';
import { runPriceAlertWorker } from './priceAlertCheck.ts';
import type { Query } from './priceAlertCheck.ts';

export interface Connection { query: Query; close(): Promise<void> }
export interface SendTestDeps {
  args: string[];
  env: Record<string, string | undefined>;
  connect: (databaseUrl: string) => Promise<Connection>;
  createProvider: (settings: { apiKey: string; from: string }) => EmailProvider;
  log: (line: string) => void;
  now?: () => Date;
}

const USAGE = 'Usage: npm run alerts:send-test -- --listing <listing id> --to <verified recipient email> [--send]';
const DEFAULT_FROM = 'RentCheck alerts <onboarding@resend.dev>';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REQUIRED = ['ALERT_DATABASE_URL', 'RESEND_API_KEY', 'RENTCHECK_SITE_URL'] as const;

function parseArgs(args: string[]): { listingId: string; email: string; send: boolean } | string {
  const values: Record<string, string> = {};
  let send = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--send') { send = true; continue; }
    if (arg !== '--listing' && arg !== '--to') return `Unknown argument: ${arg}`;
    if (arg in values) return `${arg} was given twice; this test takes one listing and one recipient.`;
    const value = args[++i]?.trim();
    if (!value || value.startsWith('--')) return `${arg} needs a value.`;
    values[arg] = value;
  }
  if (!values['--listing'] || !values['--to']) return 'Give both --listing and --to.';
  if (!UUID.test(values['--listing'])) return '--listing must be a listing ID (a UUID).';
  if (!EMAIL.test(values['--to'])) return '--to must be one email address.';
  return { listingId: values['--listing'].toLowerCase(), email: values['--to'], send };
}

/** Hides the database URL, its password and the API key in anything printed. */
function redactor(env: SendTestDeps['env']) {
  const secrets = [env.ALERT_DATABASE_URL, env.RESEND_API_KEY].map(value => value?.trim()).filter((value): value is string => Boolean(value));
  try {
    const password = env.ALERT_DATABASE_URL ? new URL(env.ALERT_DATABASE_URL.trim()).password : '';
    if (password) secrets.push(password, decodeURIComponent(password));
  } catch { /* not a URL; the whole value is still hidden */ }
  return (text: string) => secrets.sort((a, b) => b.length - a.length).reduce((out, secret) => out.split(secret).join('[hidden]'), text);
}

interface Recipient { id: string; verified: boolean }
interface PairAlert { basis: 'total' | 'per_bed'; threshold: number; listed_price: number; status: string }
interface Delivery { status: string; attempts: number; last_error: string | null; provider_message_id: string | null }

/** Returns the process exit code: 0 done, 1 stopped (settings, data or a failure), 2 bad arguments. */
export async function runSendTest({ args, env, connect, createProvider, log, now }: SendTestDeps): Promise<number> {
  const parsed = parseArgs(args);
  if (typeof parsed === 'string') {
    log(parsed);
    log(USAGE);
    return 2;
  }
  const { listingId, email, send } = parsed;
  const setting = (name: string) => env[name]?.trim() || '';
  const from = setting('ALERT_EMAIL_FROM') || DEFAULT_FROM;
  const siteUrl = setting('RENTCHECK_SITE_URL');
  const missing = REQUIRED.filter(name => !setting(name));
  const hide = redactor(env);

  log(`One-time alert email test. Listing: ${listingId}. Recipient: ${email}.`);
  log(`Settings: ${REQUIRED.map(name => `${name} ${setting(name) ? 'set' : 'missing'}`).join(', ')}. Sender: ${from}.`);
  if (missing.length) {
    log(`Add ${missing.join(', ')} to .env.alerts.local (server-only, ignored by Git), then run this again. Nothing was connected or sent.`);
    return 1;
  }
  // Vite sends every VITE_ setting to the browser.
  const secrets = [setting('ALERT_DATABASE_URL'), setting('RESEND_API_KEY')];
  const exposed = Object.keys(env).filter(name => name.startsWith('VITE_') && secrets.includes(env[name]?.trim() ?? ''));
  if (exposed.length) {
    log(`Stopped: ${exposed.join(', ')} holds a server-only secret, and VITE_ settings reach the browser. Remove it. Nothing was connected or sent.`);
    return 1;
  }
  if (!/^postgres(?:ql)?:\/\//.test(setting('ALERT_DATABASE_URL'))) {
    log('Stopped: ALERT_DATABASE_URL must be a postgres:// or postgresql:// connection string. Nothing was connected or sent.');
    return 1;
  }
  if (!/^https?:\/\/[^\s/]+/.test(siteUrl)) {
    log('Stopped: RENTCHECK_SITE_URL must start with http:// or https://. Nothing was connected or sent.');
    return 1;
  }
  if (!send) {
    log('Settings look complete. Nothing was connected or sent. Add --send to queue and send at most one email for this listing and recipient.');
    return 0;
  }

  let connection: Connection | undefined;
  try {
    const provider = createProvider({ apiKey: setting('RESEND_API_KEY'), from });
    connection = await connect(setting('ALERT_DATABASE_URL'));
    const { query } = connection;

    const recipients = (await query<Recipient>(
      `select id, email_confirmed_at is not null as verified from auth.users where lower(email) = lower($1::text)`, [email])).rows;
    if (recipients.length !== 1) {
      log(recipients.length ? `Stopped: more than one account uses ${email}. Nothing was queued or sent.` : `Stopped: no account uses ${email}. Nothing was queued or sent.`);
      return 1;
    }
    if (!recipients[0].verified) {
      log(`Stopped: ${email} hasn’t verified its email address. Nothing was queued or sent.`);
      return 1;
    }
    const alert = (await query<PairAlert>(
      `select a.basis, a.threshold, l.status, public.rentcheck_listed_price(l.price, l.beds, a.basis) as listed_price
       from public.rentcheck_price_alerts a join public.rentcheck_listings l on l.id = a.listing_id
       where a.listing_id = $1::uuid and a.user_id = $2::uuid`, [listingId, recipients[0].id])).rows[0];
    if (!alert) {
      log(`Stopped: ${email} has no price-drop alert on listing ${listingId}. Nothing was queued or sent.`);
      return 1;
    }
    const unit = alert.basis === 'per_bed' ? ' per bed' : '/month';
    log(`Alert: below $${alert.threshold}${unit}. Listing is ${alert.status}, listed at $${alert.listed_price}${unit}.`);

    const result = await runPriceAlertWorker({ query, provider, siteUrl, now, limit: 1, scope: { listingId, email } });
    const notes = [
      result.retrying.length && `retrying: ${result.retrying.map(item => item.code).join(', ')}`,
      result.failed.length && `failed: ${result.failed.map(item => item.code).join(', ')}`,
      result.canceled.length && `canceled: ${result.canceled.map(item => item.reason).join(', ')}`,
      result.uncertain.length && `stopped, an earlier attempt may have been delivered (outcome unknown): ${result.uncertain.map(item => item.reason).join(', ')}`,
      result.stopped && `stopped, provider settings: ${result.stopped}`,
    ].filter(Boolean);
    log(`Queued: ${result.prepared}. Accepted by Resend: ${result.accepted.length}.${notes.length ? ` ${notes.join('; ')}.` : ''}`);
    const latest = (await query<Delivery>(
      `select status, attempts, last_error, provider_message_id from public.rentcheck_price_alert_deliveries
       where listing_id = $1::uuid and user_id = $2::uuid order by updated_at desc limit 1`, [listingId, recipients[0].id])).rows[0];
    log(latest ? `Delivery record: ${JSON.stringify(latest)}` : 'No delivery recorded: the listed price isn’t below the alert’s threshold, or this drop was already handled.');
    return result.stopped || result.failed.length || result.retrying.length || result.uncertain.length ? 1 : 0;
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    log(hide(`Stopped: ${error instanceof Error ? error.message : String(error)}${typeof code === 'string' ? ` (${code})` : ''}`));
    return 1;
  } finally {
    await connection?.close();
  }
}

/** A privileged Postgres connection through the `postgres` driver. SSL is required except on this machine. */
export async function connectPostgres(databaseUrl: string): Promise<Connection> {
  const { default: postgres } = await import('postgres');
  const url = new URL(databaseUrl);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const sslInUrl = ['sslmode', 'ssl', 'sslrootcert'].some(name => url.searchParams.has(name));
  const sql = postgres(databaseUrl, {
    max: 1,
    prepare: false, // works through Supabase's transaction pooler too
    connect_timeout: 15,
    onnotice: () => {},
    connection: { application_name: 'rentcheck-alert-send-test' },
    ...(local || sslInUrl ? {} : { ssl: 'require' as const }),
  });
  return {
    query: (async (text: string, params: unknown[] = []) => ({ rows: [...await sql.unsafe(text, params as never[])] })) as Query,
    close: () => sql.end({ timeout: 5 }),
  };
}
