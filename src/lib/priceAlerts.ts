import type { Listing } from '../types';
import { isPostedListing } from './alertStore';
import { money } from './listings';
import { listingName, listingPrice, normalizePlace } from './rentalSearch';
import type { ListingPrice, RentBasis } from './rentalSearch';
import type { AlertRequest, ParsedSearch } from './searchInterpreter';

/**
 * The conversational part of price-drop alerts: work out which listing, what price and which basis,
 * get consent, and show a preview. Nothing is saved or emailed here; the preview says so.
 */

/** Where an alert would be emailed. Only a verified address is used. */
export interface AlertAccount { email: string | null; emailVerified: boolean }

export function alertAccount(user: { email?: string | null; email_confirmed_at?: string | null } | null): AlertAccount | null {
  if (!user) return null;
  return { email: user.email ?? null, emailVerified: Boolean(user.email && user.email_confirmed_at) };
}

/** What's known so far. `below` undefined means any drop below the current listed price. */
export interface AlertDraft { listingId?: string; below?: number; basis?: RentBasis; consented: boolean }

export interface AlertPreview {
  listing: Listing;
  price: ListingPrice;
  basis: RentBasis;
  /** The price to watch for, or null for any drop below `current`. */
  below: number | null;
  current: number;
  /** The verified address it would go to, or null until the renter signs in. */
  email: string | null;
  /**
   * 'saveable': a place posted on RentCheck, saved when the renter confirms. 'market': a bundled
   * listing from another site, a preview until its price refreshes from the source. 'off': saving
   * isn't connected (demo mode).
   */
  saving: 'saveable' | 'market' | 'off';
}

export type AlertStep = 'listing' | 'consent' | 'basis' | 'roomPrice' | 'threshold' | 'signIn';
export type AlertReply =
  | { kind: 'question'; text: string; options: string[] }
  | { kind: 'help'; text: string }
  | { kind: 'alert-preview'; text: string; preview: AlertPreview };
export interface AlertState { draft: AlertDraft; asked: AlertStep; reply: AlertReply; choices?: { label: string; id: string }[] }
export interface AlertTurn { alert?: AlertState; reply: AlertReply }
export interface AlertDeps { listings: Listing[]; shownIds?: string[]; account?: AlertAccount | null; savingEnabled?: boolean }

export const ALERT_NOT_SET = 'It isn’t set yet, because saving alerts isn’t connected.';
export const ALERT_MARKET_ONLY = 'It stays a preview: this listing comes from another site and its price isn’t refreshed automatically yet, so RentCheck can’t watch it.';
export const ALERT_READY_TO_SAVE = 'It isn’t saved yet. Check the details, then save it.';
export const ALERT_SAVED = 'Alert saved. Email delivery isn’t enabled yet.';

/** What a preview says about saving. Never claims it's saved: that only comes from a successful save. */
export function previewStatus(preview: Pick<AlertPreview, 'saving' | 'email'>): string {
  if (preview.saving === 'off') return ALERT_NOT_SET;
  if (preview.saving === 'market') return ALERT_MARKET_ONLY;
  return preview.email ? ALERT_READY_TO_SAVE : 'It isn’t saved yet.';
}

/** The threshold a save writes. "Any drop" uses today's listed price as the baseline; "below" is strict. */
export const alertThreshold = (preview: Pick<AlertPreview, 'below' | 'current'>) => preview.below ?? preview.current;
export const ALERT_OPTIONS = ['Yes, email me', 'No thanks'];
export const ROOM_PRICE_OPTIONS = ['Yes, track per bed', 'No thanks'];
const WHICH_LISTING = 'Which listing should I watch? Give its address, like “66 Sicard St”.';
const CHOICE_LIMIT = 5;

export const amountLabel = (amount: number, basis: RentBasis) => basis === 'per_bed' ? `${money(amount)} per bed` : `${money(amount)}/month`;

/** "Below $X" is strict: a listing at exactly $X today hasn't dropped below it yet. */
export const alertTriggers = (listed: number, below: number) => listed < below;

/** "the listed rent drops below $1,100 per bed" */
export function alertCondition({ below, current, basis }: Pick<AlertPreview, 'below' | 'current' | 'basis'>) {
  return below != null ? `the listed rent drops below ${amountLabel(below, basis)}` : `the listed rent drops below today’s ${amountLabel(current, basis)}`;
}

const REFERENCE_NOISE = new Set(['the', 'a', 'an', 'one', 'at', 'on', 'for', 'place', 'listing', 'apartment', 'apt', 'rent', 'price', 'please', 'watch', 'this', 'that', 'it']);
const streetAddress = (address: string) => normalizePlace(address.replace(/\s+(?:unit|apt|suite|#).*$/i, ''));

/** Published listings whose address or title matches what the renter said, e.g. "66 Sicard". */
export function findListingsByReference(listings: Listing[], reference: string): Listing[] {
  const key = normalizePlace(reference).split(' ').filter(Boolean);
  const meaningful = key.filter(word => !REFERENCE_NOISE.has(word));
  if (!meaningful.length || meaningful.join('').length < 3) return [];
  const padded = ` ${key.join(' ')} `;
  const matches = listings.filter(listing => listing.status === 'published').filter(listing => {
    const fields = [listing.address, listing.title].map(value => ` ${normalizePlace(value)} `);
    const street = streetAddress(listing.address);
    // Either the listing contains what they said ("66 sicard"), or what they said contains the street address.
    return fields.some(field => field.includes(` ${meaningful.join(' ')} `)) || (/\d/.test(street) && padded.includes(` ${street} `));
  });
  return [...new Map(matches.map(listing => [listing.id, listing])).values()];
}

function choicesFor(listings: Listing[]) {
  const used = new Map<string, number>();
  return listings.slice(0, CHOICE_LIMIT).map(listing => {
    const price = listingPrice(listing);
    const base = `${listingName(listing)} · ${money(price.monthly ?? price.perBed ?? listing.price)}`;
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    return { label: count > 1 ? `${base} (${count})` : base, id: listing.id };
  });
}

function ask(draft: AlertDraft, asked: AlertStep, reply: AlertReply, choices?: AlertState['choices']): AlertTurn {
  return { alert: { draft, asked, reply, choices }, reply };
}

function askListing(draft: AlertDraft, candidates: Listing[], text = WHICH_LISTING): AlertTurn {
  const choices = candidates.length ? choicesFor(candidates) : undefined;
  return ask(draft, 'listing', { kind: 'question', text: choices ? 'Which listing should I watch?' : text, options: choices?.map(choice => choice.label) ?? [] }, choices);
}

/** Moves the alert forward, asking only for what's missing or ambiguous. */
function advance(draft: AlertDraft, deps: AlertDeps): AlertTurn {
  const listing = deps.listings.find(item => item.id === draft.listingId);
  if (!listing) return askListing({ ...draft, listingId: undefined }, []);
  if (!draft.consented) {
    return ask(draft, 'consent', { kind: 'question', text: `Want me to email you if the listed rent for ${listingName(listing)} drops?`, options: ALERT_OPTIONS });
  }
  const price = listingPrice(listing);
  let basis = draft.basis;
  if (price.monthly == null) {
    // Only a room price is listed. If they asked for total rent, explain and ask before switching.
    if (basis === 'total') {
      return ask(draft, 'roomPrice', { kind: 'question', options: ROOM_PRICE_OPTIONS,
        text: `${listingName(listing)} only lists a room price (${amountLabel(price.perBed!, 'per_bed')}), not a total rent, so I can’t watch the total. Want me to track the per-bed price instead?` });
    }
    basis = 'per_bed';
  } else if (price.perBed == null) {
    if (basis === 'per_bed') {
      return ask({ ...draft, basis: 'total', below: undefined }, 'threshold', { kind: 'question', text: `${listingName(listing)} doesn’t list its bedrooms, so I can only watch the total rent (${amountLabel(price.monthly, 'total')} now). What total rent should I watch for?`, options: [] });
    }
    basis = 'total';
  } else if (!basis) {
    if (draft.below === undefined || price.perBed === price.monthly) basis = 'total';
    else return ask(draft, 'basis', { kind: 'question', text: `Is ${money(draft.below)} the total rent or rent per bed for ${listingName(listing)}?`, options: ['Total rent', 'Rent per bed'] });
  }
  const current = (basis === 'per_bed' ? price.perBed : price.monthly)!;
  // Today's price already below their number means the alert would fire at once. Exactly equal is fine.
  if (draft.below !== undefined && alertTriggers(current, draft.below)) {
    return ask({ ...draft, basis, below: undefined }, 'threshold', { kind: 'question', text: `${listingName(listing)} is already listed at ${amountLabel(current, basis)}, below ${money(draft.below)}. What lower price should I watch for?`, options: [] });
  }
  const email = deps.account?.emailVerified ? deps.account.email : null;
  const saving = !deps.savingEnabled ? 'off' : isPostedListing(listing) ? 'saveable' : 'market';
  const preview: AlertPreview = { listing, price, basis, below: draft.below ?? null, current, email, saving };
  // A market listing stays a preview whoever is signed in, so there's nothing to sign in for.
  if (email || saving === 'market') {
    return { reply: { kind: 'alert-preview', preview, text: `Here’s a preview of your price-drop alert. ${previewStatus(preview)}` } };
  }
  const signIn = deps.account ? 'Alerts go to a verified email address, and this account doesn’t have one. Sign in with your email to choose where it goes.' : 'Sign in so I know where to email you.';
  return ask({ ...draft, basis }, 'signIn', { kind: 'alert-preview', preview, text: `Here’s a preview of your price-drop alert. ${signIn} ${previewStatus(preview)}` });
}

export function startAlert(request: AlertRequest, deps: AlertDeps): AlertTurn {
  const draft: AlertDraft = { consented: request.kind === 'request', below: request.below, basis: request.basis };
  const shown = (deps.shownIds ?? []).map(id => deps.listings.find(listing => listing.id === id)).filter((listing): listing is Listing => Boolean(listing));
  let candidates = shown;
  if (request.listing) {
    candidates = findListingsByReference(deps.listings, request.listing);
    const onScreen = candidates.filter(listing => deps.shownIds?.includes(listing.id));
    if (candidates.length > 1 && onScreen.length === 1) candidates = onScreen;
  }
  if (candidates.length === 1) return advance({ ...draft, listingId: candidates[0].id }, deps);
  if (candidates.length > 1) return askListing(draft, candidates);
  return askListing(draft, [], request.listing ? `I couldn’t find a listing matching “${request.listing}”. ${WHICH_LISTING}` : WHICH_LISTING);
}

/** Handles a message while an alert question is open. Null means it wasn't an answer: search as usual. */
export function continueAlert(alert: AlertState, parsed: ParsedSearch, message: string, deps: AlertDeps): AlertTurn | null {
  const bare = message.trim().toLowerCase().replace(/[.!?]+$/, '');
  if (parsed.alert) return startAlert(parsed.alert, deps);
  if (parsed.answer === 'no' || /^(?:cancel|stop|never\s*mind|no alert)$/.test(bare)) {
    return { reply: { kind: 'help', text: 'Okay, no alert. What kind of place are you looking for?' } };
  }
  const repeat = (): AlertTurn => ({ alert, reply: alert.reply });
  const nothingElse = !Object.keys(parsed).length;
  const { draft } = alert;
  switch (alert.asked) {
    case 'consent':
      if (parsed.answer === 'yes') return advance({ ...draft, consented: true }, deps);
      return nothingElse ? repeat() : null;
    case 'listing': {
      const choice = alert.choices?.find(item => item.label.toLowerCase() === bare);
      if (choice) return advance({ ...draft, listingId: choice.id }, deps);
      const found = findListingsByReference(deps.listings, message);
      if (found.length === 1) return advance({ ...draft, listingId: found[0].id }, deps);
      if (found.length > 1) return askListing(draft, found);
      return nothingElse || parsed.answer ? repeat() : null;
    }
    case 'basis': {
      if (parsed.rentBasis) return advance({ ...draft, basis: parsed.rentBasis, below: parsed.maxRent ?? draft.below }, deps);
      return nothingElse || parsed.answer ? repeat() : null;
    }
    case 'roomPrice': {
      if (parsed.answer === 'yes' || parsed.rentBasis === 'per_bed' || bare === ROOM_PRICE_OPTIONS[0].toLowerCase()) {
        const listing = deps.listings.find(item => item.id === draft.listingId);
        const perBed = listing ? listingPrice(listing).perBed : null;
        // A total-rent number doesn't carry over to a room price; ask for a per-bed one if they gave a number.
        if (draft.below !== undefined && listing && perBed != null) {
          return ask({ ...draft, basis: 'per_bed', below: undefined }, 'threshold', { kind: 'question', options: [],
            text: `What per-bed price should I watch for? ${listingName(listing)} is ${amountLabel(perBed, 'per_bed')} now.` });
        }
        return advance({ ...draft, basis: 'per_bed' }, deps);
      }
      return nothingElse || parsed.answer ? repeat() : null;
    }
    case 'threshold': {
      if (parsed.maxRent !== undefined) return advance({ ...draft, below: parsed.maxRent, basis: parsed.rentBasis ?? draft.basis }, deps);
      return nothingElse || parsed.answer ? repeat() : null;
    }
    case 'signIn':
      if (deps.account?.emailVerified) return advance(draft, deps);
      return nothingElse || parsed.answer ? repeat() : null;
  }
}

/**
 * Whether the posted listings are known yet. Signing in reloads them, so a verified account can
 * arrive while the list is still empty. Only a successful load ('ready') can say a listing is gone.
 */
export type ListingsStatus = 'loading' | 'error' | 'ready';
export const ALERT_LISTING_GONE = 'Welcome back. The place you asked me to watch is no longer listed on RentCheck, so there’s no alert to set up. What kind of place are you looking for?';

/** Finishes a consented draft once the account is verified, or waits (null) while its listing may still arrive. */
function finishAfterSignIn(draft: AlertDraft, deps: AlertDeps, status: ListingsStatus): AlertTurn | null {
  if (!deps.listings.some(listing => listing.id === draft.listingId)) {
    return status === 'ready' ? { reply: { kind: 'help', text: ALERT_LISTING_GONE } } : null;
  }
  return advance(draft, deps);
}

/** After the renter signs in, finish an alert that was waiting for their email. */
export function resumeAlertAfterSignIn(alert: AlertState | undefined, deps: AlertDeps, status: ListingsStatus = 'ready'): AlertTurn | null {
  return alert?.asked === 'signIn' && deps.account?.emailVerified ? finishAfterSignIn(alert.draft, deps, status) : null;
}

export const ALERT_QUESTION_KINDS = {
  listing: 'alertListing', consent: 'alertConsent', basis: 'alertBasis', roomPrice: 'alertRoomPrice', threshold: 'alertThreshold', signIn: 'alertSignIn',
} as const;

/**
 * Returning from an email sign-in link. The link opens RentCheck again (often in a new tab), so a
 * consented alert waiting only for the renter's email is kept in this browser's localStorage for a
 * short time: the listing id, threshold and basis, nothing else. No message text, no email address.
 */
export const ALERT_DRAFT_KEY = 'rentcheck.alertDraft.v1';
/** Supabase email links expire after an hour by default; a draft is no use after that. */
export const ALERT_DRAFT_TTL_MS = 60 * 60 * 1000;
export interface StoredAlertDraft { listingId: string; basis: RentBasis; below?: number; expires: number }
type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function browserStorage(): DraftStorage | null {
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
}

/** Keeps a consented draft that is waiting for sign-in; returns false when there's nothing to keep. */
export function saveAlertDraft(storage: DraftStorage | null, alert: AlertState | undefined, now = Date.now()): boolean {
  const { draft } = alert ?? {};
  if (!storage || alert?.asked !== 'signIn' || !draft?.consented || !draft.listingId || !draft.basis) return false;
  const stored: StoredAlertDraft = { listingId: draft.listingId, basis: draft.basis, expires: now + ALERT_DRAFT_TTL_MS };
  if (draft.below !== undefined) stored.below = draft.below;
  try { storage.setItem(ALERT_DRAFT_KEY, JSON.stringify(stored)); return true; } catch { return false; }
}

export function clearAlertDraft(storage: DraftStorage | null) {
  try { storage?.removeItem(ALERT_DRAFT_KEY); } catch { /* storage unavailable */ }
}

/** Reads the stored draft if it is valid and unexpired. Expired or malformed drafts are removed. */
export function peekAlertDraft(storage: DraftStorage | null, now = Date.now()): StoredAlertDraft | null {
  let raw: string | null = null;
  try { raw = storage?.getItem(ALERT_DRAFT_KEY) ?? null; } catch { return null; }
  if (!raw) return null;
  let value: Partial<Record<keyof StoredAlertDraft, unknown>> | null = null;
  try { value = JSON.parse(raw); } catch { /* malformed */ }
  const { listingId, basis, below, expires } = value ?? {};
  const valid = typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).every(key => ['listingId', 'basis', 'below', 'expires'].includes(key))
    && typeof listingId === 'string' && (basis === 'total' || basis === 'per_bed')
    && (below === undefined || (typeof below === 'number' && below >= 100 && below <= 100000))
    && typeof expires === 'number' && expires > now && expires <= now + ALERT_DRAFT_TTL_MS;
  if (!valid) { clearAlertDraft(storage); return null; }
  return { listingId, basis, expires, ...(below !== undefined ? { below: below as number } : {}) };
}

/**
 * After a verified sign-in, turns the stored draft back into the alert preview with the account's
 * email, and removes it. While listings are loading or the load failed (and can be retried), the
 * draft is kept and nothing is shown yet. A successful load without the listing clears it and says so.
 */
export function restoreAlertDraft(storage: DraftStorage | null, deps: AlertDeps, status: ListingsStatus, now = Date.now()): AlertTurn | null {
  if (!deps.account?.emailVerified) return null;
  const stored = peekAlertDraft(storage, now);
  if (!stored) return null;
  const turn = finishAfterSignIn({ listingId: stored.listingId, basis: stored.basis, below: stored.below, consented: true }, deps, status);
  if (!turn) return null; // still waiting for the listing: keep the draft
  clearAlertDraft(storage);
  if (turn.reply.kind !== 'alert-preview') return turn; // gone, or the price moved and the threshold needs a new number
  return { ...turn, reply: { ...turn.reply, text: `Welcome back. Here’s the price-drop alert you started before signing in. ${previewStatus(turn.reply.preview)}` } };
}

/**
 * What the chat runs whenever the account or the listings change: finish an alert from this
 * conversation, otherwise one kept while the renter followed an email link. Null means nothing to show yet.
 */
export function recoverAlertAfterSignIn(alert: AlertState | undefined, storage: DraftStorage | null, deps: AlertDeps, status: ListingsStatus, now = Date.now()): AlertTurn | null {
  if (alert?.asked === 'signIn') {
    const turn = resumeAlertAfterSignIn(alert, deps, status);
    if (turn) clearAlertDraft(storage);
    return turn;
  }
  return restoreAlertDraft(storage, deps, status, now);
}

/** Whether a stored draft can be shown now, so the bubble only opens when there's something to show. */
export function alertDraftReady(storage: DraftStorage | null, deps: AlertDeps, status: ListingsStatus, now = Date.now()): boolean {
  const stored = deps.account?.emailVerified ? peekAlertDraft(storage, now) : null;
  return Boolean(stored && (status === 'ready' || deps.listings.some(listing => listing.id === stored.listingId)));
}
