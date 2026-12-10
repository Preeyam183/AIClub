import { supabase } from './supabase';

const root = String(import.meta.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
export const edgeOrigin = root ? `${root}/functions/v1` : '';
export const edgeKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY;

export class EdgeRequestError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super({
      assistant_timeout: 'Gemini took too long to answer. Try asking again.',
      assistant_unavailable: 'Gemini is unavailable right now. Try again in a moment.',
      assistant_limit: 'You’ve reached the chat limit. Try again later.',
      authentication_required: 'Sign in again and try once more.',
      favorite_unavailable: 'This listing is no longer available to save.',
      inquiry_unavailable: 'This listing is unavailable or you’ve already contacted the owner.',
      listing_could_not_be_saved: 'The listing could not be saved. Check the fields and try again.',
      listing_could_not_be_changed: 'The change could not be saved.',
      listing_not_found: 'This listing could not be found.',
      catalog_unavailable: 'The listing catalog is unavailable. Try again in a moment.',
    }[code] ?? 'The service could not complete the request. Please try again.');
  }
}

export async function postEdge<T>(name: string, body: object, options: { signedIn?: boolean; signal?: AbortSignal } = {}): Promise<T> {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (edgeKey) headers.set('apikey', edgeKey);
  if (options.signedIn) {
    const token = (await supabase?.auth.getSession())?.data.session?.access_token;
    if (!token) throw new EdgeRequestError(401, 'authentication_required');
    headers.set('Authorization', `Bearer ${token}`);
  }
  const response = await fetch(`${edgeOrigin}/${name}`, {
    method: 'POST', headers, body: JSON.stringify(body), signal: options.signal, cache: 'no-store',
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new EdgeRequestError(response.status, data?.errorCode);
  }
  return response.status === 204 ? undefined as T : await response.json();
}
