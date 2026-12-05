import { createClient } from 'npm:@supabase/supabase-js@2.119.0';

export const projectUrl = Deno.env.get('SUPABASE_URL')!;
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type, x-rentcheck-import-token',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
};

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

export const json = (data: unknown, status = 200) => new Response(
  status === 204 ? null : JSON.stringify(data),
  { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
);

export function serve(handler: (req: Request) => Promise<Response>) {
  Deno.serve(async req => {
    if (req.method === 'OPTIONS') return json(null, 204);
    try { return await handler(req); }
    catch (error) {
      if (error instanceof HttpError) return json({ errorCode: error.code }, error.status);
      console.error(error instanceof Error ? error.name : 'Unhandled function error');
      return json({ errorCode: 'service_error' }, 500);
    }
  });
}

export async function readObject(req: Request, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  if (!req.body) throw new HttpError(400, 'invalid_request');
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let count = 0;
  let body = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      count += value.length;
      if (count > maxBytes) {
        await reader.cancel();
        throw new HttpError(413, 'request_too_large');
      }
      body += decoder.decode(value, { stream: true });
    }
    const parsed = JSON.parse(body + decoder.decode());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SyntaxError();
    return parsed;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'invalid_request');
  } finally {
    reader.releaseLock();
  }
}

function key(envName: string, fallback: string) {
  const keys = Deno.env.get(envName);
  return (keys && JSON.parse(keys).default) || Deno.env.get(fallback)!;
}

export const publicClient = (authorization?: string) => createClient(projectUrl,
  key('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY'),
  { auth: { persistSession: false }, global: { headers: authorization ? { Authorization: authorization } : {} } });

export const adminClient = () => createClient(projectUrl,
  key('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'),
  { auth: { persistSession: false } });

export async function requireUser(req: Request) {
  const authorization = req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) throw new HttpError(401, 'authentication_required');
  const client = publicClient(authorization);
  const { data, error } = await client.auth.getUser(authorization.slice(7));
  if (error || !data.user) throw new HttpError(401, 'authentication_required');
  return { user: data.user, client };
}

export const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);

export async function equalSecret(actual: string, expected: string) {
  const encoder = new TextEncoder();
  const digest = (value: string) => crypto.subtle.digest('SHA-256', encoder.encode(value)).then(value => new Uint8Array(value));
  const [a, b] = await Promise.all([digest(actual), digest(expected)]);
  return a.reduce((different, value, index) => different | (value ^ b[index]), 0) === 0;
}
