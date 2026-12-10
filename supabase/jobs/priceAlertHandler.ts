/**
 * The price-alert worker's HTTP behaviour, free of Deno globals so it can be tested. The Edge Function
 * (supabase/functions/price-alert-worker/index.ts) only supplies the real environment, secret comparison,
 * database connection and Resend provider.
 *
 * Every request needs the job token (compared in constant time) before anything else is read or done.
 * Body `mode`:
 * - omitted or "run": the normal worker pass. Needs the delivery kill switch on. Refused while a test is
 *   configured, so the test settings can never sit beside an unrestricted run.
 * - "connectivity": connects as the worker role and reads two counts. Read-only, needs no email settings
 *   and never creates a provider, so it can't send. Works with the kill switch off.
 * - "test": one worker pass limited to ALERT_TEST_LISTING_ID and ALERT_TEST_RECIPIENT, at most one email.
 *   Needs the kill switch on like any run. The listing and recipient come only from those settings, never
 *   from the request.
 */
import type { EmailProvider } from './emailProvider.ts';
import { countDueAlerts, runPriceAlertWorker } from './priceAlertCheck.ts';
import type { DeliveryScope, Query } from './priceAlertCheck.ts';

export interface HandlerDeps {
  method: string;
  authorization: string;
  /** Read only after the token is accepted. */
  readBody: () => Promise<string>;
  env: (name: string) => string | undefined;
  equalSecret: (actual: string, expected: string) => Promise<boolean>;
  connect: (databaseUrl: string) => Promise<{ query: Query; close: () => Promise<void> }>;
  createProvider: (settings: { apiKey: string; from: string }) => EmailProvider;
}
export interface HandlerResult { status: number; body: Record<string, unknown> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_BODY = 1024;
const MODES = ['run', 'connectivity', 'test'] as const;
type Mode = typeof MODES[number];

/**
 * The role, and whether it can read auth.users. The table is found through pg_catalog rather than by the
 * name 'auth.users': a name needs USAGE on schema auth, which the worker role deliberately doesn't have
 * (error 42501), while has_table_privilege with an OID checks the table's own privileges only.
 */
const IDENTITY_CHECK = `select current_user::text as role,
  coalesce((select has_table_privilege(current_user, c.oid, 'select')
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'auth' and c.relname = 'users'), false) as reads_auth_users`;

const fail = (status: number, errorCode: string): HandlerResult => ({ status, body: { errorCode } });

/** off: no test settings at all. invalid: partly or wrongly set. on: both valid. */
function testScope(env: HandlerDeps['env']): { state: 'off' } | { state: 'invalid' } | { state: 'on'; scope: DeliveryScope } {
  const listingId = env('ALERT_TEST_LISTING_ID')?.trim() ?? '';
  const email = env('ALERT_TEST_RECIPIENT')?.trim() ?? '';
  if (!listingId && !email) return { state: 'off' };
  if (!UUID.test(listingId) || !EMAIL.test(email)) return { state: 'invalid' };
  return { state: 'on', scope: { listingId: listingId.toLowerCase(), email } };
}

function parseMode(text: string): Mode | undefined | 'invalid' {
  if (!text.trim()) return 'run';
  if (text.length > MAX_BODY) return 'invalid';
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return 'invalid'; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'invalid';
  const keys = Object.keys(parsed);
  // Anything beyond `mode`, such as a listing or recipient, is refused rather than ignored.
  if (keys.some(key => key !== 'mode')) return 'invalid';
  const mode = (parsed as { mode?: unknown }).mode;
  if (mode === undefined) return 'run';
  return typeof mode === 'string' && (MODES as readonly string[]).includes(mode) ? mode as Mode : 'invalid';
}

/** A database error's short code (08006, 28P01, ECONNREFUSED...), never its message, which can name hosts. */
const errorCode = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_]{2,24}$/.test(code) ? code : 'unknown';
};

export async function handlePriceAlertRequest(deps: HandlerDeps): Promise<HandlerResult> {
  const { env } = deps;
  if (deps.method !== 'POST') return fail(405, 'method_not_allowed');
  const jobToken = env('RENTCHECK_ALERT_JOB_TOKEN');
  if (!jobToken || !await deps.equalSecret(deps.authorization, `Bearer ${jobToken}`)) return fail(401, 'authentication_required');

  const mode = parseMode(await deps.readBody());
  if (mode === 'invalid' || mode === undefined) return fail(400, 'invalid_request');
  const test = testScope(env);
  const databaseUrl = env('ALERT_DATABASE_URL')?.trim();

  if (mode === 'connectivity') {
    if (!databaseUrl || !/^postgres(?:ql)?:\/\//.test(databaseUrl)) return fail(503, 'connectivity_unavailable');
    let connection: Awaited<ReturnType<HandlerDeps['connect']>> | undefined;
    // Each step has its own code, so a failure says which one: connecting, the identity check or the due count.
    let step: 'database_unreachable' | 'identity_check_failed' | 'due_alert_count_failed' = 'database_unreachable';
    try {
      connection = await deps.connect(databaseUrl);
      step = 'identity_check_failed';
      const identity = await connection.query<{ role: string; reads_auth_users: boolean }>(IDENTITY_CHECK);
      step = 'due_alert_count_failed';
      const due = await countDueAlerts(connection.query, test.state === 'on' ? test.scope : undefined);
      return { status: 200, body: {
        ok: true, role: identity.rows[0]?.role ?? null, readsAuthUsers: Boolean(identity.rows[0]?.reads_auth_users),
        dueAlerts: due, dueAlertsScope: test.state === 'on' ? 'test pair' : 'all',
        deliveryEnabled: env('RENTCHECK_ALERT_DELIVERY_ENABLED') === 'true', testMode: test.state,
      } };
    } catch (error) {
      return { status: 502, body: { errorCode: step, detail: errorCode(error) } };
    } finally {
      await connection?.close().catch(() => {});
    }
  }

  // Both remaining modes can send, so both need the kill switch and complete settings.
  if (mode === 'run' && test.state !== 'off') return fail(503, 'test_mode_active');
  if (mode === 'test' && test.state !== 'on') return fail(503, test.state === 'off' ? 'test_not_configured' : 'test_config_invalid');
  const apiKey = env('RESEND_API_KEY');
  const siteUrl = env('RENTCHECK_SITE_URL');
  const from = env('ALERT_EMAIL_FROM');
  if (env('RENTCHECK_ALERT_DELIVERY_ENABLED') !== 'true' || !databaseUrl || !apiKey || !siteUrl || !from) return fail(503, 'delivery_unavailable');
  try {
    if (new URL(siteUrl).protocol !== 'https:') return fail(503, 'delivery_unavailable');
  } catch { return fail(503, 'delivery_unavailable'); }

  const connection = await deps.connect(databaseUrl);
  try {
    const scoped = mode === 'test' && test.state === 'on';
    const result = await runPriceAlertWorker({
      query: connection.query, siteUrl, provider: deps.createProvider({ from, apiKey }),
      limit: scoped ? 1 : 10, scope: scoped ? test.scope : undefined,
    });
    return { status: 200, body: {
      mode, prepared: result.prepared, sent: result.accepted.length, retrying: result.retrying.length,
      failed: result.failed.length, canceled: result.canceled.length, uncertain: result.uncertain.length,
      stopped: Boolean(result.stopped),
    } };
  } finally {
    await connection.close().catch(() => {});
  }
}
