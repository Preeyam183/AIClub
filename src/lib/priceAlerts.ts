import { isCurrentListingReference } from './chatContext';
import type { Listing } from '../types';
import { isPostedListing } from './alertStore';
import { money } from './listings';
import { listingName, listingPrice, normalizePlace } from './rentalSearch';
import type { ListingPrice, RentBasis } from './rentalSearch';
import { invalidAmountText } from './searchInterpreter';
import type { AlertRequest, InvalidAmount, ParsedSearch } from './searchInterpreter';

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
export interface AlertDraft {
  listingId?: string; below?: number; basis?: RentBasis; consented: boolean;
  /** The renter gave an impossible price ("below $50", "below -900"): ask for one instead of watching any drop. */
  invalid?: InvalidAmount;
  /** "Change my alert to $1,700": the preview says saving replaces the alert already kept for this listing. */
  update?: boolean;
}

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
  /** Price-drop emails are being sent (the worker is deployed and scheduled). When false, an alert only records the price. */
  emails: boolean;
}

export type AlertStep = 'listing' | 'consent' | 'basis' | 'roomPrice' | 'threshold' | 'signIn';
export type AlertReply =
  | { kind: 'question'; text: string; options: string[] }
  | { kind: 'help'; text: string }
  | { kind: 'alert-preview'; text: string; preview: AlertPreview };
export interface AlertState { draft: AlertDraft; asked: AlertStep; reply: AlertReply; choices?: { label: string; id: string }[] }
export interface AlertTurn { alert?: AlertState; reply: AlertReply }
export interface AlertDeps {
  listings: Listing[]; shownIds?: string[]; account?: AlertAccount | null; savingEnabled?: boolean;
  /** The listing the renter is looking at (the open page, or the one just discussed): "this apartment" means it. */
  focusId?: string;
  /** Alert emails are being sent. Unset means they aren't, and nothing says otherwise. */
  emailDelivery?: boolean;
  /** The basis of the search budget on screen. Used only for results the renter is looking at, never for the open page's listing. */
  searchBasis?: RentBasis;
}

/** Set VITE_ALERT_EMAILS_ENABLED=true only once the alert worker really sends email. */
export const ALERT_EMAILS_ENABLED = import.meta.env.VITE_ALERT_EMAILS_ENABLED === 'true';

export const ALERT_NOT_SET = 'It isn’t set yet, because saving alerts isn’t connected.';
export const ALERT_MARKET_ONLY = 'It stays a preview: this listing comes from another site and its price isn’t refreshed automatically yet, so RentCheck can’t watch it.';
export const ALERT_READY_TO_SAVE = 'It isn’t saved yet. Check the details, then save it.';
export const ALERT_NO_EMAIL = 'Email delivery isn’t switched on yet, so you won’t get an email when the rent drops.';
/** Saving is an upsert on (account, listing), so a changed price replaces the alert rather than adding a second. */
const REPLACES_ALERT = ' Saving it replaces any alert you already have for this listing.';
export const ALERT_SAVED = 'Alert saved. Email delivery isn’t enabled yet.';
/** What a successful save says. Promises an email only where emails are really sent. */
export const alertSavedText = (emails: boolean) => emails ? 'Alert saved. We’ll email you if the listed rent drops.' : ALERT_SAVED;

/** What a preview says about saving. Never claims it's saved: that only comes from a successful save. */
export function previewStatus(preview: Pick<AlertPreview, 'saving' | 'email' | 'emails'>): string {
  if (preview.saving === 'off') return ALERT_NOT_SET;
  if (preview.saving === 'market') return ALERT_MARKET_ONLY;
  const status = preview.email ? ALERT_READY_TO_SAVE : 'It isn’t saved yet.';
  return preview.emails ? status : `${status} ${ALERT_NO_EMAIL}`;
}

/** The threshold a save writes. "Any drop" uses today's listed price as the baseline; "below" is strict. */
export const alertThreshold = (preview: Pick<AlertPreview, 'below' | 'current'>) => preview.below ?? preview.current;
export const ALERT_OPTIONS = ['Yes, email me', 'No thanks'];
/** Saving works but no email is sent: consent is to an alert that is recorded, not to being emailed. */
export const ALERT_NO_EMAIL_OPTIONS = ['Yes, set the alert', 'No thanks'];
/** Where saving alerts isn't connected (demo mode), nothing is emailed, so consent is to a preview only. */
export const PREVIEW_OPTIONS = ['Yes, show the preview', 'No thanks'];
export const ROOM_PRICE_OPTIONS = ['Yes, track per bed', 'No thanks'];
const WHICH_LISTING = 'Which listing should I watch? Give the address of a place posted on RentCheck.';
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
function findListingsByReference(listings: Listing[], reference: string): Listing[] {
  const key = normalizePlace(reference).split(' ').filter(Boolean);
  const meaningful = key.filter(word => !REFERENCE_NOISE.has(word));
  if (!meaningful.length || meaningful.join('').length < 3) return [];
  const padded = ` ${key.join(' ')} `;
  const matches = listings.filter(listing => listing.status === 'published').filter(listing => {
    const fields = [listing.address, listing.title].map(value => ` ${normalizePlace(value)} `);
    const street = streetAddress(listing.address);
    // Either the listing contains what they said ("66 sicard"), or what they said contains the street address.
    // Common words ("a", "not", "one") are left out of the loose match but kept for the exact one, so a title like
    // "TEST ONLY – Not a real address" or "One Spring Street" still matches itself.
    return fields.some(field => field.includes(` ${meaningful.join(' ')} `) || field.includes(padded)) || (/\d/.test(street) && padded.includes(` ${street} `));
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

/**
 * Whether RentCheck can watch a listing's price. Listings from other sites (`source`) can't be watched:
 * their prices aren't refreshed. With saving connected, only places posted on RentCheck can be saved.
 */
export const canWatch = (listing: Listing, deps: Pick<AlertDeps, 'savingEnabled'>) =>
  !listing.source && (!deps.savingEnabled || isPostedListing(listing));

/** Said instead of offering an email RentCheck couldn't send. */
export function cantWatchText(listings: Listing[]): string {
  const subject = listings.length === 1 ? `the price of ${listingName(listings[0])}. It’s listed on another site` : 'the prices of these listings. They’re listed on other sites';
  return `I can’t watch ${subject}, and RentCheck can only track rent changes for places posted on RentCheck. Check the listing’s source page for price changes.`;
}
const cantWatch = (listings: Listing[]): AlertTurn => ({ reply: { kind: 'help', text: cantWatchText(listings) } });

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
  if (!canWatch(listing, deps)) return cantWatch([listing]);
  if (!draft.consented) {
    return deps.savingEnabled && !deps.emailDelivery
      ? ask(draft, 'consent', { kind: 'question', text: `Want me to set up a price-drop alert for ${listingName(listing)}? Email delivery isn’t switched on yet, so you won’t be emailed automatically.`, options: ALERT_NO_EMAIL_OPTIONS })
      : deps.savingEnabled
      ? ask(draft, 'consent', { kind: 'question', text: `Want me to email you if the listed rent for ${listingName(listing)} drops?`, options: ALERT_OPTIONS })
      : ask(draft, 'consent', { kind: 'question', text: `Want to see a price-drop alert preview for ${listingName(listing)}? Saving alerts isn’t connected here, so nothing will be sent.`, options: PREVIEW_OPTIONS });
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
    // A posted listing stores its total monthly rent. With no basis stated, a price above what one bed costs now can only be
    // a total (as a per-bed price it would be a rise, not a drop), so asking would be needless; only a price that fits both readings is asked about.
    if (draft.below === undefined || price.perBed === price.monthly || draft.below > price.perBed) basis = 'total';
    else return ask(draft, 'basis', { kind: 'question', text: `Is ${money(draft.below)} the total rent or rent per bed for ${listingName(listing)}?`, options: ['Total rent', 'Rent per bed'] });
  }
  const current = (basis === 'per_bed' ? price.perBed : price.monthly)!;
  if (draft.invalid) {
    return ask({ ...draft, basis, below: undefined, invalid: undefined }, 'threshold', { kind: 'question', options: [],
      text: `${invalidAmountText(draft.invalid, 'alert')} What price should I watch for? ${listingName(listing)} is listed at ${amountLabel(current, basis)} now.` });
  }
  // Today's price already below their number means the alert would fire at once. Exactly equal is fine.
  if (draft.below !== undefined && alertTriggers(current, draft.below)) {
    return ask({ ...draft, basis, below: undefined }, 'threshold', { kind: 'question', text: `${listingName(listing)} is already listed at ${amountLabel(current, basis)}, below ${money(draft.below)}. What lower price should I watch for?`, options: [] });
  }
  const email = deps.account?.emailVerified ? deps.account.email : null;
  const saving = !deps.savingEnabled ? 'off' : isPostedListing(listing) ? 'saveable' : 'market';
  const preview: AlertPreview = { listing, price, basis, below: draft.below ?? null, current, email, saving, emails: Boolean(deps.emailDelivery) };
  // A market listing stays a preview whoever is signed in, so there's nothing to sign in for.
  if (email || saving === 'market') {
    return { reply: { kind: 'alert-preview', preview, text: `Here’s a preview of your ${draft.update ? 'updated ' : ''}price-drop alert.${draft.update ? REPLACES_ALERT : ''} ${previewStatus(preview)}` } };
  }
  // Without saving (demo mode) nothing is emailed, so the reply doesn't ask for an address to email.
  const signIn = saving === 'off' ? '' : deps.account ? 'Alerts go to a verified email address, and this account doesn’t have one. Sign in with your email to choose where it goes. ' : `${ALERT_EMAIL_PROMPT} `;
  return ask({ ...draft, basis }, 'signIn', { kind: 'alert-preview', preview, text: `Here’s a preview of your ${draft.update ? 'updated ' : ''}price-drop alert.${draft.update ? REPLACES_ALERT : ''} ${signIn}${previewStatus(preview)}` });
}

/** Starts an alert. `invalid` is an impossible price the renter gave, which is asked about rather than dropped. */
export function startAlert(request: AlertRequest, deps: AlertDeps, invalid?: InvalidAmount): AlertTurn {
  // "This property" points at the open listing; only a real name can pick another one.
  const named = request.listing && !isCurrentListingReference(request.listing) ? request.listing : undefined;
  const shown = (deps.shownIds ?? []).map(id => deps.listings.find(listing => listing.id === id)).filter((listing): listing is Listing => Boolean(listing));
  // The open (or just discussed) listing, unless the renter named another one.
  const focus = named ? undefined : deps.listings.find(listing => listing.id === deps.focusId);
  let candidates = focus ? [focus] : shown;
  if (named) {
    candidates = findListingsByReference(deps.listings, named);
    const onScreen = candidates.filter(listing => deps.shownIds?.includes(listing.id));
    if (candidates.length > 1 && onScreen.length === 1) candidates = onScreen;
  }
  // A price with no basis follows the search on screen only for results from it, not for the open page or a named place:
  // a search budget and an alert's price are different things.
  const fromSearch = !focus && !named;
  const basis = request.basis ?? (fromSearch && !request.basisOpen && request.below !== undefined ? deps.searchBasis : undefined);
  const draft: AlertDraft = { consented: request.kind === 'request', below: invalid ? undefined : request.below, basis, ...(request.update ? { update: true } : {}), ...(invalid ? { invalid } : {}) };
  // Only listings RentCheck can watch are offered; if none can be, say so instead of offering an email.
  const watchable = candidates.filter(listing => canWatch(listing, deps));
  if (candidates.length && !watchable.length) return cantWatch(candidates);
  // A named listing, or the only one on screen, goes straight ahead; otherwise the renter picks.
  if (watchable.length === 1 && (candidates.length === 1 || named || focus)) return advance({ ...draft, listingId: watchable[0].id }, deps);
  if (watchable.length) return askListing(draft, watchable);
  return askListing(draft, [], named ? `I couldn’t find a listing matching “${named}”. ${WHICH_LISTING}` : WHICH_LISTING);
}

/** Handles a message while an alert question is open. Null means it wasn't an answer: search as usual. */
export function continueAlert(alert: AlertState, parsed: ParsedSearch, message: string, deps: AlertDeps): AlertTurn | null {
  const bare = message.trim().toLowerCase().replace(/[.!?]+$/, '');
  if (parsed.alert) return startAlert(parsed.alert, deps);
  if (parsed.answer === 'no' || /^(?:cancel|stop|never\s*mind|no alert)$/.test(bare)) {
    return { reply: { kind: 'help', text: 'Okay, no alert. What kind of place are you looking for?' } };
  }
  const repeat = (): AlertTurn => ({ alert, reply: alert.reply });
  const nothingElse = Object.keys(parsed).every(key => key === 'reply');
  const { draft } = alert;
  switch (alert.asked) {
    case 'consent':
      if (parsed.answer === 'yes' || bare === PREVIEW_OPTIONS[0].toLowerCase() || bare === ALERT_NO_EMAIL_OPTIONS[0].toLowerCase()) return advance({ ...draft, consented: true }, deps);
      return nothingElse ? repeat() : null;
    case 'listing': {
      const choice = alert.choices?.find(item => item.label.toLowerCase() === bare);
      if (choice) return advance({ ...draft, listingId: choice.id }, deps);
      const found = findListingsByReference(deps.listings, message);
      const watchable = found.filter(listing => canWatch(listing, deps));
      if (found.length && !watchable.length) return cantWatch(found);
      if (watchable.length === 1) return advance({ ...draft, listingId: watchable[0].id }, deps);
      if (watchable.length > 1) return askListing(draft, watchable);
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
 * An impossible price ("$50", "-900") typed while an alert question is open: say why and ask for a
 * price, keeping everything else the renter chose. The alert condition is never changed for them.
 */
export function rejectAlertAmount(alert: AlertState, invalid: InvalidAmount, deps: AlertDeps): AlertTurn {
  const { draft } = alert;
  const listing = deps.listings.find(item => item.id === draft.listingId);
  if (listing && alert.asked !== 'listing') return advance({ ...draft, below: undefined, invalid }, deps);
  return ask({ ...draft, below: undefined, invalid }, alert.asked, { kind: 'question', options: alert.reply.kind === 'question' ? alert.reply.options : [],
    text: `${invalidAmountText(invalid, 'alert')} ${alert.reply.text}` }, alert.choices);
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
 * short time: the listing id, threshold and basis. No message text and no email address.
 *
 * The draft belongs to whoever asked for it, not to whoever signs in next on this browser:
 * 1. When a sign-in link is requested from the alert's own Sign in button, the draft is tied to that
 *    email as a salted SHA-256 hash (`bindAlertDraft`); the address itself is never stored.
 * 2. After a verified sign-in, the account's email is hashed the same way (`claimAlertDraft`). A match
 *    marks the draft as claimed by that account's ID and drops the hash; anything else (another email,
 *    or a draft never tied to a sign-in, such as an old v1 draft) deletes it.
 * 3. Only a draft claimed by the account signed in now is restored, and it comes back as a preview:
 *    saving it still takes the renter's own click.
 * Google sign-in can't be tied to an email in advance (the renter picks the account on Google's page),
 * so `bindAlertDraftForGoogle` ties the draft to a random one-time value kept in this tab's
 * sessionStorage, which survives the redirect to Google and back but no other tab or browser has.
 * The account that comes back in that tab, with a verified email, claims it.
 */
export const ALERT_DRAFT_KEY = 'rentcheck.alertDraft.v2';
/** Drafts from before sign-in binding; they can't be tied to anyone, so they're discarded. */
export const LEGACY_ALERT_DRAFT_KEY = 'rentcheck.alertDraft.v1';
/** Supabase email links expire after an hour by default; a draft is no use after that. */
export const ALERT_DRAFT_TTL_MS = 60 * 60 * 1000;
/** Shown in the conversation when an alert waiting for sign-in can't be finished for the account that signed in. */
export const ALERT_DRAFT_DISCARDED = 'I couldn’t finish the price-drop alert that was waiting for sign-in. Ask again and I’ll set one up for this account.';
/** Shown when the renter signs in after the hour a draft is kept. */
export const ALERT_DRAFT_EXPIRED = 'The price-drop alert you started before signing in has expired, so it isn’t set. Ask again and I’ll set it up.';
/** At the sign-in step, for a guest: the email goes straight into the chat. */
export const ALERT_EMAIL_PROMPT = 'To save it, type your email and I’ll send a link to confirm it’s yours, or sign in with Google.';
export const alertLinkSentText = (email: string) => `I sent a link to ${email}. Open it in this browser within an hour to confirm your email, and I’ll bring this alert back for you to save. Nothing is saved until you do.`;
/** The tab's one-time value for a Google sign-in started from an alert (sessionStorage). */
export const GOOGLE_DRAFT_NONCE_KEY = 'rentcheck.alertDraft.google';
export interface StoredAlertDraft {
  listingId: string; basis: RentBasis; below?: number; expires: number;
  /** The email the sign-in link was sent to, as a salted hash. */
  signIn?: { salt: string; digest: string };
  /** A Google sign-in started from the alert: a salted hash of a one-time value kept in that tab. */
  google?: { salt: string; digest: string };
  /** The account that signed in with that email. */
  claimedBy?: string;
}
/** Whether the draft waiting in this browser belongs to the account signed in now (null: not checked yet). */
export interface DraftClaim { ownerId: string; mine: boolean }
type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function browserStorage(): DraftStorage | null {
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
}
/** This tab's sessionStorage, which keeps the Google one-time value. */
export function browserSessionStorage(): DraftStorage | null {
  try { return typeof window !== 'undefined' ? window.sessionStorage : null; } catch { return null; }
}

function writeDraft(storage: DraftStorage | null, draft: StoredAlertDraft): boolean {
  if (!storage) return false;
  try { storage.setItem(ALERT_DRAFT_KEY, JSON.stringify(draft)); return true; } catch { return false; }
}

/** Keeps a consented draft that is waiting for sign-in; returns false when there's nothing to keep. */
export function saveAlertDraft(storage: DraftStorage | null, alert: AlertState | undefined, now = Date.now()): boolean {
  const { draft } = alert ?? {};
  if (!storage || alert?.asked !== 'signIn' || !draft?.consented || !draft.listingId || !draft.basis) return false;
  // The same draft saved again (another message while it waits) keeps its expiry and sign-in binding.
  const kept = peekAlertDraft(storage, now);
  const same = kept && !kept.claimedBy && kept.listingId === draft.listingId && kept.basis === draft.basis && kept.below === draft.below;
  const stored: StoredAlertDraft = { listingId: draft.listingId, basis: draft.basis, expires: same ? kept.expires : now + ALERT_DRAFT_TTL_MS };
  if (draft.below !== undefined) stored.below = draft.below;
  if (same && kept.signIn) stored.signIn = kept.signIn;
  if (same && kept.google) stored.google = kept.google;
  return writeDraft(storage, stored);
}

export function clearAlertDraft(storage: DraftStorage | null) {
  try { storage?.removeItem(ALERT_DRAFT_KEY); storage?.removeItem(LEGACY_ALERT_DRAFT_KEY); } catch { /* storage unavailable */ }
}

const SALT = /^[0-9a-f]{32}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const ACCOUNT_ID = /^[A-Za-z0-9-]{1,64}$/;

const validBinding = (value: unknown) => {
  const binding = value as { salt?: unknown; digest?: unknown } | null;
  return typeof binding === 'object' && binding !== null && Object.keys(binding).length === 2
    && typeof binding.salt === 'string' && SALT.test(binding.salt) && typeof binding.digest === 'string' && DIGEST.test(binding.digest);
};

/**
 * The stored draft, if well formed. `expired` marks a well-formed draft whose hour is up. Malformed and
 * legacy drafts are removed; so are expired ones, after they've been reported once.
 */
function inspectAlertDraft(storage: DraftStorage | null, now = Date.now()): { draft: StoredAlertDraft | null; expired: boolean } {
  let raw: string | null = null;
  try {
    if (storage?.getItem(LEGACY_ALERT_DRAFT_KEY) != null) storage.removeItem(LEGACY_ALERT_DRAFT_KEY);
    raw = storage?.getItem(ALERT_DRAFT_KEY) ?? null;
  } catch { return { draft: null, expired: false }; }
  if (!raw) return { draft: null, expired: false };
  let value: Partial<Record<keyof StoredAlertDraft, unknown>> | null = null;
  try { value = JSON.parse(raw); } catch { /* malformed */ }
  const { listingId, basis, below, expires, signIn, google, claimedBy } = value ?? {};
  const valid = typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).every(key => ['listingId', 'basis', 'below', 'expires', 'signIn', 'google', 'claimedBy'].includes(key))
    && typeof listingId === 'string' && (basis === 'total' || basis === 'per_bed')
    && (below === undefined || (typeof below === 'number' && below >= 100 && below <= 100000))
    && typeof expires === 'number' && expires <= now + ALERT_DRAFT_TTL_MS
    && (signIn === undefined || validBinding(signIn)) && (google === undefined || validBinding(google))
    && (claimedBy === undefined || (typeof claimedBy === 'string' && ACCOUNT_ID.test(claimedBy) && signIn === undefined && google === undefined));
  if (!valid) { clearAlertDraft(storage); return { draft: null, expired: false }; }
  const binding = (item: unknown) => ({ salt: (item as { salt: string }).salt, digest: (item as { digest: string }).digest });
  const draft: StoredAlertDraft = {
    listingId, basis, expires, ...(below !== undefined ? { below: below as number } : {}),
    ...(signIn ? { signIn: binding(signIn) } : {}), ...(google ? { google: binding(google) } : {}),
    ...(claimedBy !== undefined ? { claimedBy: claimedBy as string } : {}),
  };
  if (expires > now) return { draft, expired: false };
  clearAlertDraft(storage);
  return { draft, expired: true };
}

/** Reads the stored draft if it is valid and unexpired. Expired, malformed and legacy drafts are removed. */
function peekAlertDraft(storage: DraftStorage | null, now = Date.now()): StoredAlertDraft | null {
  const { draft, expired } = inspectAlertDraft(storage, now);
  return expired ? null : draft;
}

/** Whether an alert started here is waiting for someone to sign in (for "your alert is still waiting"). */
export function hasWaitingAlertDraft(storage: DraftStorage | null, now = Date.now()): boolean {
  const draft = peekAlertDraft(storage, now);
  return Boolean(draft && !draft.claimedBy);
}

const toHex = (bytes: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');

/** Salted SHA-256 of a normalized email. Null where Web Crypto isn't available (insecure pages). */
async function emailDigest(salt: string, email: string): Promise<string | null> {
  return sha256(`rentcheck.alertDraft:${salt}:${email.trim().toLowerCase()}`);
}
async function googleDigest(salt: string, nonce: string): Promise<string | null> {
  return sha256(`rentcheck.alertDraft:${salt}:google:${nonce}`);
}
async function sha256(text: string): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  try { return toHex(await subtle.digest('SHA-256', new TextEncoder().encode(text))); } catch { return null; }
}
const NONCE = /^[0-9a-f]{64}$/;

/**
 * A Google sign-in is starting from the alert's sign-in dialog: tie the waiting draft to a new
 * one-time value kept in this tab. A draft already tied to an email keeps that too, so either way of
 * signing in finishes it for the person who started it.
 */
export async function bindAlertDraftForGoogle(storage: DraftStorage | null, session: DraftStorage | null, now = Date.now()): Promise<'bound' | 'none'> {
  const stored = peekAlertDraft(storage, now);
  if (!stored || stored.claimedBy || !session) return 'none';
  const salt = toHex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  const nonce = toHex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const digest = await googleDigest(salt, nonce);
  const current = peekAlertDraft(storage, now);
  if (!digest || !current || current.claimedBy || current.listingId !== stored.listingId || current.expires !== stored.expires) return 'none';
  try { session.setItem(GOOGLE_DRAFT_NONCE_KEY, nonce); } catch { return 'none'; }
  return writeDraft(storage, { ...current, google: { salt, digest } }) ? 'bound' : 'none';
}

/** Whether this tab holds the one-time value the draft's Google binding was made with. Used once. */
async function googleMatches(binding: StoredAlertDraft['google'], session: DraftStorage | null): Promise<boolean> {
  let nonce: string | null = null;
  try { nonce = session?.getItem(GOOGLE_DRAFT_NONCE_KEY) ?? null; session?.removeItem(GOOGLE_DRAFT_NONCE_KEY); } catch { return false; }
  return Boolean(binding && nonce && NONCE.test(nonce) && await googleDigest(binding.salt, nonce) === binding.digest);
}

/**
 * A sign-in link was just sent to `email` from the alert's Sign in button: tie the waiting draft to it.
 * A draft already tied to a different email is deleted rather than handed to a second address.
 */
export async function bindAlertDraft(storage: DraftStorage | null, email: string, now = Date.now()): Promise<'bound' | 'discarded' | 'none'> {
  const stored = peekAlertDraft(storage, now);
  if (!stored || stored.claimedBy || !email.trim()) return 'none';
  if (stored.signIn) {
    if (await emailDigest(stored.signIn.salt, email) === stored.signIn.digest) return 'bound';
    clearAlertDraft(storage);
    return 'discarded';
  }
  const salt = toHex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  const digest = await emailDigest(salt, email);
  const current = peekAlertDraft(storage, now);
  // Unchanged while hashing (another tab may have used or replaced it)?
  if (!digest || !current || current.signIn || current.claimedBy || current.listingId !== stored.listingId || current.expires !== stored.expires) return 'none';
  return writeDraft(storage, { ...current, signIn: { salt, digest } }) ? 'bound' : 'none';
}

/**
 * After a verified sign-in: is the waiting draft this account's? 'mine' marks it claimed by `owner.id`
 * (and drops the email hash); 'discarded' means it was someone else's or couldn't be tied to anyone.
 */
export async function claimAlertDraft(storage: DraftStorage | null, owner: { id: string; email: string }, now = Date.now(), session: DraftStorage | null = browserSessionStorage()): Promise<'mine' | 'discarded' | 'expired' | 'none'> {
  const { draft: stored, expired } = inspectAlertDraft(storage, now);
  if (!stored) return 'none';
  if (stored.claimedBy && !expired) {
    if (stored.claimedBy === owner.id) return 'mine';
    clearAlertDraft(storage);
    return 'discarded';
  }
  const byEmail = Boolean(stored.signIn) && ACCOUNT_ID.test(owner.id) && await emailDigest(stored.signIn!.salt, owner.email) === stored.signIn!.digest;
  const byGoogle = !byEmail && ACCOUNT_ID.test(owner.id) && await googleMatches(stored.google, session);
  // This account's draft, but its hour is up (already removed): say so rather than drop it silently.
  // Anyone else signing in later on this browser hears nothing about it.
  if (expired) return stored.claimedBy === owner.id || byEmail || byGoogle ? 'expired' : 'none';
  const current = peekAlertDraft(storage, now);
  if (!current || current.listingId !== stored.listingId || current.expires !== stored.expires) return current?.claimedBy === owner.id ? 'mine' : 'none';
  if (current.claimedBy) return current.claimedBy === owner.id ? 'mine' : (clearAlertDraft(storage), 'discarded');
  const unchanged = byEmail ? current.signIn?.digest === stored.signIn?.digest : current.google?.digest === stored.google?.digest;
  if (!(byEmail || byGoogle) || !unchanged) { clearAlertDraft(storage); return 'discarded'; }
  const { signIn: _signIn, google: _google, ...rest } = current;
  return writeDraft(storage, { ...rest, claimedBy: owner.id }) ? 'mine' : 'none';
}

/**
 * After a verified sign-in, turns this account's claimed draft back into the alert preview with the
 * account's email, and removes it. While listings are loading or the load failed (and can be retried),
 * the draft is kept and nothing is shown yet. A successful load without the listing clears it and says so.
 */
export function restoreAlertDraft(storage: DraftStorage | null, deps: AlertDeps, status: ListingsStatus, ownerId: string | null, now = Date.now()): AlertTurn | null {
  if (!deps.account?.emailVerified || !ownerId) return null;
  const stored = peekAlertDraft(storage, now);
  if (!stored || stored.claimedBy !== ownerId) return null;
  const turn = finishAfterSignIn({ listingId: stored.listingId, basis: stored.basis, below: stored.below, consented: true }, deps, status);
  if (!turn) return null; // still waiting for the listing: keep the draft
  clearAlertDraft(storage);
  if (turn.reply.kind !== 'alert-preview') return turn; // gone, or the price moved and the threshold needs a new number
  return { ...turn, reply: { ...turn.reply, text: `Welcome back. Here’s the price-drop alert you started before signing in. ${previewStatus(turn.reply.preview)}` } };
}

/**
 * What the chat runs whenever the account or the listings change: finish an alert from this
 * conversation, otherwise one kept while the renter followed an email link. Both need `claim` to say
 * the draft is this account's. Null means nothing to show yet.
 */
export function recoverAlertAfterSignIn(alert: AlertState | undefined, storage: DraftStorage | null, deps: AlertDeps, status: ListingsStatus, claim: DraftClaim | null, now = Date.now()): AlertTurn | null {
  if (!claim?.mine) return null; // not checked yet, or not this account's
  if (alert?.asked === 'signIn') {
    const turn = resumeAlertAfterSignIn(alert, deps, status);
    if (turn) clearAlertDraft(storage);
    return turn;
  }
  return restoreAlertDraft(storage, deps, status, claim.ownerId, now);
}

/** Whether this account's stored draft can be shown now, so the bubble only opens when there's something to show. */
export function alertDraftReady(storage: DraftStorage | null, deps: AlertDeps, status: ListingsStatus, ownerId: string | null, now = Date.now()): boolean {
  const stored = deps.account?.emailVerified && ownerId ? peekAlertDraft(storage, now) : null;
  return Boolean(stored && stored.claimedBy === ownerId && (status === 'ready' || deps.listings.some(listing => listing.id === stored.listingId)));
}
