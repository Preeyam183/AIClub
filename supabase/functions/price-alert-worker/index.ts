import postgres from 'npm:postgres@4.3.0';
import { createResendProvider } from '../../jobs/emailProvider.ts';
import { handlePriceAlertRequest } from '../../jobs/priceAlertHandler.ts';
import type { Query } from '../../jobs/priceAlertCheck.ts';
import { equalSecret, json, serve } from '../_shared/http.ts';

// All behaviour (token check, modes, settings checks) lives in jobs/priceAlertHandler.ts, where it is tested.
serve(async req => {
  const { status, body } = await handlePriceAlertRequest({
    method: req.method,
    authorization: req.headers.get('Authorization') ?? '',
    readBody: () => req.text(),
    env: name => Deno.env.get(name),
    equalSecret,
    createProvider: createResendProvider,
    connect: async databaseUrl => {
      const sql = postgres(databaseUrl, { max: 1, prepare: false, connect_timeout: 5 });
      const query: Query = async <T>(statement: string, params: unknown[] = []) => {
        const rows = await sql.unsafe(statement, params as Parameters<typeof sql.unsafe>[1]);
        return { rows: rows as unknown as T[] };
      };
      return { query, close: () => sql.end({ timeout: 1 }) };
    },
  });
  return json(body, status);
});
