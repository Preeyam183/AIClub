import { EdgeRequestError, postEdge } from './edge';
import type { ListingType } from '../types';
import { canonicalArea, interpretLocally } from './searchInterpreter';
import type { InterpretContext, ParsedSearch, SearchInterpreter } from './searchInterpreter';
import { mentionsEmail } from './chatKnowledge';

const LISTING_TYPES: ListingType[] = ['Lease', 'Sublease', 'Rental'];
const FLAGS = ['furnished', 'pets', 'roomsOnly', 'refine', 'reset'] as const;
const KEYS = new Set(['area', 'beds', 'maxRent', 'rentBasis', 'listingType', 'answer', 'show', 'alert', 'reply', ...FLAGS]);
const isInt = (value: unknown, min: number, max: number): value is number => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Validates the service's answer field by field. Anything unexpected rejects the whole answer. */
export function sanitizeParsedSearch(raw: unknown): ParsedSearch | null {
  if (!isObject(raw) || Object.keys(raw).some(key => !KEYS.has(key))) return null;
  const search: ParsedSearch = {};
  if (raw.area !== undefined) {
    if (typeof raw.area !== 'string' || !raw.area.trim() || raw.area.length > 80) return null;
    search.area = raw.area.trim();
  }
  if (raw.beds !== undefined) {
    const beds = raw.beds;
    if (!isObject(beds) || Object.keys(beds).some(key => key !== 'min' && key !== 'max') || !isInt(beds.min, 0, 20)) return null;
    if (beds.max !== undefined && !isInt(beds.max, beds.min, 20)) return null;
    search.beds = beds.max === undefined ? { min: beds.min } : { min: beds.min, max: beds.max as number };
  }
  if (raw.maxRent !== undefined) {
    if (typeof raw.maxRent !== 'number' || !Number.isFinite(raw.maxRent) || raw.maxRent < 100 || raw.maxRent > 100000) return null;
    search.maxRent = Math.round(raw.maxRent);
  }
  if (raw.rentBasis !== undefined) {
    if (raw.rentBasis !== 'total' && raw.rentBasis !== 'per_bed') return null;
    search.rentBasis = raw.rentBasis;
  }
  if (raw.listingType !== undefined) {
    if (!LISTING_TYPES.includes(raw.listingType as ListingType)) return null;
    search.listingType = raw.listingType as ListingType;
  }
  if (raw.answer !== undefined) {
    if (raw.answer !== 'yes' && raw.answer !== 'no' && raw.answer !== 'skip-budget' && raw.answer !== 'change-budget') return null;
    search.answer = raw.answer;
  }
  if (raw.show !== undefined) {
    if (raw.show !== 'cheapest') return null;
    search.show = 'cheapest';
  }
  if (raw.alert !== undefined) {
    const alert = raw.alert;
    if (!isObject(alert) || Object.keys(alert).some(key => !['kind', 'listing', 'below', 'basis'].includes(key))) return null;
    if (alert.kind !== 'interest' && alert.kind !== 'request') return null;
    search.alert = { kind: alert.kind };
    if (alert.listing !== undefined) {
      if (typeof alert.listing !== 'string' || !alert.listing.trim() || alert.listing.length > 80) return null;
      search.alert.listing = alert.listing.trim();
    }
    if (alert.below !== undefined) {
      if (typeof alert.below !== 'number' || !Number.isFinite(alert.below) || alert.below < 100 || alert.below > 100000) return null;
      search.alert.below = Math.round(alert.below);
    }
    if (alert.basis !== undefined) {
      if (alert.basis !== 'total' && alert.basis !== 'per_bed') return null;
      search.alert.basis = alert.basis;
    }
  }
  if (raw.reply !== undefined) {
    if (typeof raw.reply !== 'string' || !raw.reply.trim() || raw.reply.length > 500) return null;
    search.reply = raw.reply.trim();
  }
  for (const flag of FLAGS) {
    if (raw[flag] === undefined) continue;
    if (typeof raw[flag] !== 'boolean') return null;
    if (raw[flag]) search[flag] = true;
    // An explicit false on a preference is the renter dropping it ("pets aren't a requirement anymore"), which is
    // different from leaving it out. It's kept so the merge can clear the filter the earlier search set.
    else if (flag === 'furnished' || flag === 'pets') search[flag] = false;
  }
  return search;
}

export const RENTAL_SEARCH_TIMEOUT_MS = 8000;

type SearchRequest = { message: string; context: Omit<InterpretContext, 'knownAreas'> };

/**
 * Gemini interpretation through the `rental-search` Edge Function. A message with an email address in
 * it (typed into alert onboarding or anywhere else) is never sent: the local rules read it instead.
 */
export function createRemoteInterpreter(
  lookup: (body: SearchRequest, signal: AbortSignal) => Promise<unknown>,
  timeoutMs = RENTAL_SEARCH_TIMEOUT_MS,
  local: SearchInterpreter = interpretLocally,
): SearchInterpreter {
  return async (message, { knownAreas, ...context }) => {
    if (mentionsEmail(message)) return local(message, { knownAreas, ...context });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const payload = await lookup({ message: message.slice(0, 300), context }, controller.signal);
      const search = sanitizeParsedSearch((payload as { search?: unknown } | null)?.search);
      if (!search || !Object.keys(search).length) throw new EdgeRequestError(502, 'assistant_unavailable');
      if (search.area === undefined) return search;
      const { area, ...rest } = search;
      const canonical = canonicalArea(area, knownAreas);
      return canonical ? { ...rest, area: canonical } : rest;
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Whether the search failed because Gemini itself didn't answer, as opposed to the server refusing the
 * request. Only these server answers are Gemini's: 502 or 429 `assistant_unavailable` (the provider
 * errored, was rate-limited, or returned nothing usable; the server's own limit is `assistant_limit`)
 * and 504 `assistant_timeout`; plus this client giving up on the wait. Everything else fails closed
 * and is shown as an error: sign-in problems (401), the per-user limit, a bad request and, notably,
 * 503 `assistant_unavailable`, which the server also uses when its key or quota check fails.
 */
export function isProviderUnavailable(error: unknown): boolean {
  if (error instanceof EdgeRequestError) {
    return (error.code === 'assistant_unavailable' && (error.status === 502 || error.status === 429))
      || (error.code === 'assistant_timeout' && error.status === 504);
  }
  return error instanceof Error && error.name === 'AbortError';
}

/** How long basic search stays on after Gemini fails, before Gemini is tried again. */
export const BASIC_SEARCH_COOLDOWN_MS = 60_000;
export const BASIC_SEARCH_NOTE = 'Gemini isn’t available right now, so I used basic search for this message.';

/** One conversation's fallback state. */
export interface BasicSearchState { until: number; used: boolean }

/**
 * Gemini first. If it fails in a way `isProviderUnavailable` accepts, the same message and context are read
 * by the built-in rules, marked `basic`, and Gemini is skipped for the cooldown. Any other error is
 * rethrown unchanged. The rules only read the message; results still come from the loaded listings.
 */
export function withBasicSearchFallback(
  remote: SearchInterpreter,
  state: BasicSearchState,
  { now = Date.now, local = interpretLocally, cooldownMs = BASIC_SEARCH_COOLDOWN_MS }: { now?: () => number; local?: SearchInterpreter; cooldownMs?: number } = {},
): SearchInterpreter {
  const basic: SearchInterpreter = async (message, context) => {
    state.used = true;
    return { ...(await local(message, context)), basic: true };
  };
  return async (message, context) => {
    if (now() < state.until) return basic(message, context);
    try {
      return await remote(message, context);
    } catch (error) {
      if (!isProviderUnavailable(error)) throw error;
      state.until = now() + cooldownMs;
      return basic(message, context);
    }
  };
}

export const rentalSearchInterpreter = createRemoteInterpreter(
  (body, signal) => postEdge('rental-search', body, { signedIn: true, signal }),
);
