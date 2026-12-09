import { edgeOrigin, EdgeRequestError, postEdge } from './edge';
import type { ListingType } from '../types';
import { canonicalArea, interpretLocally } from './searchInterpreter';
import type { InterpretContext, ParsedSearch, SearchInterpreter } from './searchInterpreter';

/**
 * Gemini interpretation for Ask RentCheck, through the assistant service's /api/v1/rental-search
 * endpoint (the Gemini key stays on the server). Only the latest message and the minimal search
 * context are sent: never listings, earlier messages or account details. Any failure or invalid
 * answer falls back to the local rules, so search always works.
 */
const geminiEnabled = Boolean(edgeOrigin) && import.meta.env.VITE_ASSISTANT_ENABLED === 'true';

const LISTING_TYPES: ListingType[] = ['Lease', 'Sublease', 'Rental'];
const FLAGS = ['furnished', 'pets', 'roomsOnly', 'refine', 'reset'] as const;
const KEYS = new Set(['area', 'beds', 'maxRent', 'rentBasis', 'listingType', 'answer', 'show', 'alert', ...FLAGS]);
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
  for (const flag of FLAGS) {
    if (raw[flag] === undefined) continue;
    if (typeof raw[flag] !== 'boolean') return null;
    if (raw[flag]) search[flag] = true;
  }
  return search;
}

/** The context Gemini gets: active filters, the pending question, and whether the last search matched. */
function geminiContext({ filters, pendingQuestion, lastSearchHadMatches }: InterpretContext) {
  return Object.fromEntries(Object.entries({ filters, pendingQuestion, lastSearchHadMatches }).filter(([, value]) => value !== undefined));
}

/**
 * How long a message waits for the service, response body included, before local search answers instead.
 * The service's own deadline for Gemini (6 s by default, RENTAL_SEARCH_DEADLINE_SECONDS) ends first, so it
 * normally answers (or reports 504) before this; giving up here also closes the connection, which cancels
 * the service's Gemini call.
 */
export const RENTAL_SEARCH_TIMEOUT_MS = 8000;

export function createRemoteInterpreter({ origin = '', fetch: fetchImpl = globalThis.fetch.bind(globalThis), timeoutMs = RENTAL_SEARCH_TIMEOUT_MS,
  fallback = interpretLocally, lookup }: {
  origin?: string; fetch?: typeof fetch; timeoutMs?: number; fallback?: SearchInterpreter;
  lookup?: (body: { message: string; context: object }, signal: AbortSignal) => Promise<unknown>;
}): SearchInterpreter {
  // A 503 means the service has no Gemini key; stop asking it for the rest of the visit.
  let configured = true;
  return async (message, context) => {
    if (configured) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const body = { message: message.slice(0, 300), context: geminiContext(context) };
        const payload = lookup ? await lookup(body, controller.signal) : await (async () => {
          const response = await fetchImpl(`${origin}/api/v1/rental-search`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit',
            referrerPolicy: 'no-referrer', signal: controller.signal, body: JSON.stringify(body),
          });
          if (response.status === 503) configured = false;
          return response.ok ? await response.json() : null;
        })();
        const search = sanitizeParsedSearch((payload as { search?: unknown } | null)?.search);
        if (search) {
          if (search.area === undefined) return search;
          const area = canonicalArea(search.area, context.knownAreas);
          const { area: _area, ...rest } = search;
          return area ? { ...rest, area } : rest;
        }
      } catch (error) {
        if (error instanceof EdgeRequestError && error.status === 503) configured = false;
      } finally {
        clearTimeout(timer);
      }
    }
    return fallback(message, context);
  };
}

/** Gemini through the assistant service when it's configured, otherwise the local rules. */
const askHostedGemini = createRemoteInterpreter({
  lookup: (body, signal) => postEdge('rental-search', body, { signedIn: true, signal }),
});

export const rentalSearchInterpreter: SearchInterpreter = async (message, context) => {
  const local = await interpretLocally(message, context);
  // Explicit alert consent and its follow-ups stay in the local state machine.
  if (!geminiEnabled || local.alert || context.pendingQuestion?.kind.startsWith('alert')) return local;
  return askHostedGemini(message, context);
};
