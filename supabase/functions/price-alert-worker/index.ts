import postgres from 'npm:postgres@4.3.0';
import { createResendProvider } from '../../jobs/emailProvider.ts';
import { runPriceAlertWorker } from '../../jobs/priceAlertCheck.ts';
import type { Query } from '../../jobs/priceAlertCheck.ts';
import { equalSecret, HttpError, json, serve } from '../_shared/http.ts';

serve(async req => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const jobToken = Deno.env.get('RENTCHECK_ALERT_JOB_TOKEN');
  if (!jobToken || !await equalSecret(req.headers.get('Authorization') ?? '', `Bearer ${jobToken}`)) {
    throw new HttpError(401, 'authentication_required');
  }

  const databaseUrl = Deno.env.get('ALERT_DATABASE_URL');
  const apiKey = Deno.env.get('RESEND_API_KEY');
  const siteUrl = Deno.env.get('RENTCHECK_SITE_URL');
  const from = Deno.env.get('ALERT_EMAIL_FROM');
  if (Deno.env.get('RENTCHECK_ALERT_DELIVERY_ENABLED') !== 'true' || !databaseUrl || !apiKey || !siteUrl || !from) {
    throw new HttpError(503, 'delivery_unavailable');
  }
  if (new URL(siteUrl).protocol !== 'https:') throw new HttpError(503, 'delivery_unavailable');

  const sql = postgres(databaseUrl, { max: 1, prepare: false, connect_timeout: 5 });
  const query: Query = async <T>(statement: string, params: unknown[] = []) => {
    const rows = await sql.unsafe(statement, params as Parameters<typeof sql.unsafe>[1]);
    return { rows: rows as unknown as T[] };
  };
  try {
    const result = await runPriceAlertWorker({ query, siteUrl, provider: createResendProvider({ from, apiKey }), limit: 10 });
    return json({ prepared: result.prepared, sent: result.accepted.length, retrying: result.retrying.length,
      failed: result.failed.length, canceled: result.canceled.length, uncertain: result.uncertain.length,
      stopped: Boolean(result.stopped) });
  } finally {
    await sql.end({ timeout: 1 });
  }
});
