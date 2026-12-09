import { describe, expect, it } from 'vitest';
import { demoListings } from '../data/demo';
import { marketFixtures } from './rentalSearchFixtures';
import { ALERT_MARKET_ONLY, ALERT_READY_TO_SAVE, alertThreshold, ALERT_DRAFT_KEY, ALERT_DRAFT_TTL_MS, ALERT_LISTING_GONE, ALERT_NOT_SET, alertDraftReady, recoverAlertAfterSignIn, ALERT_OPTIONS, ROOM_PRICE_OPTIONS, alertAccount, alertCondition, alertTriggers, bindAlertDraft, claimAlertDraft, LEGACY_ALERT_DRAFT_KEY, restoreAlertDraft, resumeAlertAfterSignIn, saveAlertDraft } from './priceAlerts';
import type { AlertAccount, DraftClaim } from './priceAlerts';
import { createRemoteInterpreter } from './rentalSearchApi';
import { replyToRenter } from './searchChat';
import { listingName } from './rentalSearch';
import type { ChatReply, ChatState } from './searchChat';
import type { SearchInterpreter } from './searchInterpreter';
import type { Listing } from '../types';

const listings: Listing[] = [...demoListings, ...marketFixtures];
const VERIFIED: AlertAccount = { email: 'renter.one@example.edu', emailVerified: true };
const NOW = Date.parse('2026-12-03T15:00:00Z');
const OWNER = '11111111-1111-4111-8111-111111111111';
const MINE: DraftClaim = { ownerId: OWNER, mine: true };
function memoryStorage() {
  const items = new Map<string, string>();
  return { items, getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value), removeItem: (key: string) => void items.delete(key) };
}

async function converse(account: AlertAccount | null, ...messages: string[]) {
  return converseWith(undefined, account, ...messages);
}
async function converseWith(interpret: SearchInterpreter | undefined, account: AlertAccount | null, ...messages: string[]) {
  let state: ChatState = {};
  const replies: ChatReply[] = [];
  for (const message of messages) {
    const turn = await replyToRenter(state, message, { listings, account, interpret });
    state = turn.state;
    replies.push(turn.reply);
  }
  return { state, replies, last: replies[replies.length - 1] };
}
function previewOf(reply: ChatReply) {
  if (reply.kind !== 'alert-preview') throw new Error(`expected a preview, got ${reply.kind}: ${reply.text}`);
  const { listing, below, basis, current, email } = reply.preview;
  return { id: listing.id, below, basis, current, email };
}
// The chat must never claim the alert is set: saving isn't connected yet.
function expectNotClaimedSet(reply: ChatReply) {
  expect(reply.text).toContain(ALERT_NOT_SET);
  expect(reply.text).not.toMatch(/alert (?:is|has been) (?:set|saved)|you’re all set|I(?:’|')ve set|I(?:’|')ll email you when/i);
}

describe('implied price-drop request', () => {
  it('offers an alert for the listing on screen and waits for a yes before preparing it', async () => {
    const { replies, state } = await converse(VERIFIED, 'One bedroom near College Ave under $2,000', 'lowest price', 'I’d consider this place if the rent drops');
    expect(replies[1].kind === 'results' && replies[1].matches.map(match => match.listing.id)).toEqual(['college-avenue']);
    expect(replies[2]).toEqual({ kind: 'question', text: 'Want me to email you if the listed rent for 18 College Avenue drops?', options: ALERT_OPTIONS });
    expect(state.alert).toMatchObject({ asked: 'consent', draft: { listingId: 'college-avenue', consented: false } });
  });

  it('prepares the alert after yes, watching for any drop below the listed rent', async () => {
    const { last } = await converse(VERIFIED, 'One bedroom near College Ave under $2,000', 'lowest price', 'I’d consider this place if the rent drops', 'Yes, email me');
    expect(previewOf(last)).toEqual({ id: 'college-avenue', below: null, basis: 'total', current: 1200, email: 'renter.one@example.edu' });
    expectNotClaimedSet(last);
    if (last.kind === 'alert-preview') expect(alertCondition(last.preview)).toBe('the listed rent drops below today’s $1,200/month');
  });

  it('prepares nothing when the renter says no', async () => {
    const { last, state } = await converse(VERIFIED, 'One bedroom near College Ave under $2,000', 'lowest price', 'I would consider it if the price drops', 'No thanks');
    expect(last).toEqual({ kind: 'help', text: 'Okay, no alert. What kind of place are you looking for?' });
    expect(state.alert).toBeUndefined();
  });

  it('asks which listing when several are on screen, then still waits for a yes', async () => {
    const { replies } = await converse(VERIFIED, 'Two bedrooms near College Ave up to $1,200 per bed', 'I would consider it if the price drops', '2-bedroom at 66 Sicard St · $2,400');
    expect(replies[1]).toMatchObject({ kind: 'question', text: 'Which listing should I watch?' });
    expect(replies[1].kind === 'question' && replies[1].options).toHaveLength(4);
    expect(replies[2]).toMatchObject({ kind: 'question', text: 'Want me to email you if the listed rent for 2-bedroom at 66 Sicard St drops?' });
  });
});

describe('direct price-drop request', () => {
  it('treats the request as consent and prepares the alert with the listing, threshold and basis', async () => {
    const { replies, state } = await converse(VERIFIED, 'Notify me if 66 Sicard drops below $1,100 per bed');
    expect(replies).toHaveLength(1);
    expect(previewOf(replies[0])).toEqual({ id: 'nb-och-66-sicard', below: 1100, basis: 'per_bed', current: 1200, email: 'renter.one@example.edu' });
    expectNotClaimedSet(replies[0]);
    expect(state.alert).toBeUndefined();
    if (replies[0].kind === 'alert-preview') {
      expect(alertCondition(replies[0].preview)).toBe('the listed rent drops below $1,100 per bed');
      expect(replies[0].preview.price.starting).toBe(true);
    }
  });

  it('prompts a signed-out renter to sign in, then uses their verified email without asking again', async () => {
    const { last, state } = await converse(null, 'Notify me if 66 Sicard drops below $1,100 per bed');
    expect(previewOf(last)).toMatchObject({ id: 'nb-och-66-sicard', below: 1100, basis: 'per_bed', email: null });
    expect(last.text).toContain('Sign in so I know where to email you.');
    expectNotClaimedSet(last);
    expect(state.alert?.asked).toBe('signIn');

    const resumed = resumeAlertAfterSignIn(state.alert, { listings, account: VERIFIED });
    expect(resumed?.alert).toBeUndefined();
    expect(previewOf(resumed!.reply)).toMatchObject({ id: 'nb-och-66-sicard', below: 1100, email: 'renter.one@example.edu' });
  });

  it('does not use an unverified address (such as the demo account)', async () => {
    const demo = alertAccount({ email: 'you@example.com' });
    expect(demo).toEqual({ email: 'you@example.com', emailVerified: false });
    const { last, state } = await converse(demo, 'Notify me if 66 Sicard drops below $1,100 per bed');
    expect(previewOf(last).email).toBeNull();
    expect(last.text).toContain('Alerts go to a verified email address');
    expect(resumeAlertAfterSignIn(state.alert, { listings, account: demo })).toBeNull();
    expect(alertAccount({ email: 'renter.one@example.edu', email_confirmed_at: '2026-11-20T10:00:00Z' })).toEqual(VERIFIED);
  });

  it('is not confused with a search for listings', async () => {
    const { last, state } = await converse(VERIFIED, 'email me listings under $1000');
    expect(last.kind).not.toBe('alert-preview');
    expect(state.alert).toBeUndefined();
  });
});

describe('missing or ambiguous details', () => {
  it('asks whether a price is total or per bed for a multi-bedroom listing, then prepares the alert', async () => {
    const { replies } = await converse(VERIFIED, 'Notify me if 66 Sicard drops below $1,100', 'Rent per bed');
    expect(replies[0]).toEqual({ kind: 'question', text: 'Is $1,100 the total rent or rent per bed for 2-bedroom at 66 Sicard St?', options: ['Total rent', 'Rent per bed'] });
    expect(previewOf(replies[1])).toEqual({ id: 'nb-och-66-sicard', below: 1100, basis: 'per_bed', current: 1200, email: 'renter.one@example.edu' });
  });

  it('asks which listing when none is named or on screen', async () => {
    const { replies } = await converse(VERIFIED, 'Email me if the rent drops', '66 Sicard St');
    expect(replies[0]).toEqual({ kind: 'question', text: 'Which listing should I watch? Give its address, like “66 Sicard St”.', options: [] });
    expect(previewOf(replies[1])).toEqual({ id: 'nb-och-66-sicard', below: null, basis: 'total', current: 2400, email: 'renter.one@example.edu' });
  });

  it('offers choices when an address matches several listings', async () => {
    const { replies } = await converse(VERIFIED, 'Let me know if 205 Easton drops', '2-bedroom at 205 Easton Ave · $2,100');
    expect(replies[0].kind === 'question' && replies[0].options).toEqual([
      '2-bedroom at 205 Easton Ave · $2,100', 'Studio at 205 Easton Ave · $2,200', '1-bedroom at 205 Easton Ave · $2,550', '2-bedroom at 205 Easton Ave · $3,600',
    ]);
    expect(previewOf(replies[1])).toMatchObject({ id: 'nb-och-205-easton', below: null, basis: 'total' });
  });

  it('asks for a lower price when the listing already meets it', async () => {
    const { replies } = await converse(VERIFIED, 'Notify me if 66 Sicard drops below $1,300 per bed', '$1,150');
    expect(replies[0]).toMatchObject({ kind: 'question', text: '2-bedroom at 66 Sicard St is already listed at $1,200 per bed, below $1,300. What lower price should I watch for?' });
    expect(previewOf(replies[1])).toMatchObject({ below: 1150, basis: 'per_bed' });
  });

  it('says when it can’t find the listing', async () => {
    const { last } = await converse(VERIFIED, 'Notify me if Seattle Loft drops');
    expect(last.text).toBe('I couldn’t find a listing matching “seattle loft”. Which listing should I watch? Give its address, like “66 Sicard St”.');
  });
});

describe('price-drop alerts through Gemini (mocked)', () => {
  function mockService(...answers: object[]) {
    const sent: { context: Record<string, unknown> }[] = [];
    const fetch = (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ search: answers[sent.length - 1] }), { status: 200 });
    }) as typeof globalThis.fetch;
    return { sent, interpret: createRemoteInterpreter({ origin: 'http://assistant.test', fetch }) };
  }

  it('prepares a direct request Gemini read', async () => {
    const { interpret } = mockService({ alert: { kind: 'request', listing: '66 Sicard', below: 1100, basis: 'per_bed' } });
    const { last } = await converseWith(interpret, VERIFIED, 'Could you ping me should 66 Sicard ever go under 1100 a bed?');
    expect(previewOf(last)).toMatchObject({ id: 'nb-och-66-sicard', below: 1100, basis: 'per_bed' });
  });

  it('tells Gemini which question is open, and needs its yes', async () => {
    const { interpret, sent } = mockService(
      { alert: { kind: 'request', listing: '66 Sicard' } },
      { alert: { kind: 'interest', listing: '66 Sicard St' } },
      { answer: 'yes' },
    );
    const { replies } = await converseWith(interpret, VERIFIED, 'heads up on 66 Sicard price changes please', 'actually I’d only take 66 Sicard St if it got cheaper', 'go for it');
    expect(previewOf(replies[0]).id).toBe('nb-och-66-sicard');
    expect(replies[1]).toMatchObject({ kind: 'question', text: 'Want me to email you if the listed rent for 2-bedroom at 66 Sicard St drops?' });
    expect(sent[2].context.pendingQuestion).toEqual({ kind: 'alertConsent', text: 'Want me to email you if the listed rent for 2-bedroom at 66 Sicard St drops?' });
    expect(previewOf(replies[2])).toMatchObject({ id: 'nb-och-66-sicard', below: null, basis: 'total' });
  });
});

describe('“below $X” means strictly less than $X', () => {
  it('only triggers when the listed price is under the number', () => {
    expect(alertTriggers(1200, 1200)).toBe(false);
    expect(alertTriggers(1199, 1200)).toBe(true);
    expect(alertTriggers(1201, 1200)).toBe(false);
  });

  it('accepts a threshold equal to today’s price, per bed or total', async () => {
    const perBed = await converse(VERIFIED, 'Notify me if 66 Sicard drops below $1,200 per bed');
    expect(previewOf(perBed.last)).toEqual({ id: 'nb-och-66-sicard', below: 1200, basis: 'per_bed', current: 1200, email: 'renter.one@example.edu' });
    expectNotClaimedSet(perBed.last);
    if (perBed.last.kind === 'alert-preview') expect(alertCondition(perBed.last.preview)).toBe('the listed rent drops below $1,200 per bed');
    const total = await converse(VERIFIED, 'Notify me if 66 Sicard drops below $2,400 total');
    expect(previewOf(total.last)).toMatchObject({ below: 2400, basis: 'total', current: 2400 });
  });

  it('asks for a lower number only when today’s price is already under it', async () => {
    const { last } = await converse(VERIFIED, 'Notify me if 66 Sicard drops below $1,201 per bed');
    expect(last).toMatchObject({ kind: 'question', text: '2-bedroom at 66 Sicard St is already listed at $1,200 per bed, below $1,201. What lower price should I watch for?' });
  });
});

describe('total rent asked for on a listing that only publishes a room price', () => {
  const EXPLAIN = 'Room at 73 Huntington St only lists a room price ($982 per bed), not a total rent, so I can’t watch the total. Want me to track the per-bed price instead?';

  it('explains and asks before tracking the per-bed price', async () => {
    const { replies, state } = await converse(VERIFIED, 'Email me if the total rent at 73 Huntington drops');
    expect(replies[0]).toEqual({ kind: 'question', text: EXPLAIN, options: ROOM_PRICE_OPTIONS });
    expect(state.alert?.asked).toBe('roomPrice');
    const yes = await converse(VERIFIED, 'Email me if the total rent at 73 Huntington drops', 'Yes, track per bed');
    expect(previewOf(yes.last)).toEqual({ id: 'nb-och-73-huntington', below: null, basis: 'per_bed', current: 982, email: 'renter.one@example.edu' });
    expectNotClaimedSet(yes.last);
  });

  it('asks for a per-bed number when they gave a total, since it doesn’t carry over', async () => {
    const { replies } = await converse(VERIFIED, 'Email me if the total rent at 73 Huntington drops below $2,000', 'yes', '$950');
    expect(replies[0]).toEqual({ kind: 'question', text: EXPLAIN, options: ROOM_PRICE_OPTIONS });
    expect(replies[1]).toEqual({ kind: 'question', text: 'What per-bed price should I watch for? Room at 73 Huntington St is $982 per bed now.', options: [] });
    expect(previewOf(replies[2])).toMatchObject({ id: 'nb-och-73-huntington', below: 950, basis: 'per_bed' });
  });

  it('prepares nothing if they decline, and doesn’t ask when total rent wasn’t requested', async () => {
    const declined = await converse(VERIFIED, 'Email me if the total rent at 73 Huntington drops', 'No thanks');
    expect(declined.last).toEqual({ kind: 'help', text: 'Okay, no alert. What kind of place are you looking for?' });
    const plain = await converse(VERIFIED, 'Email me if 73 Huntington drops below $950');
    expect(previewOf(plain.last)).toMatchObject({ id: 'nb-och-73-huntington', below: 950, basis: 'per_bed' });
  });
});

describe('coming back from an email sign-in link', () => {
  const OTHER = '22222222-2222-4222-8222-222222222222';
  async function signedOutDraft() {
    const storage = memoryStorage();
    const { state } = await converse(null, 'Notify me if 66 Sicard drops below $1,100 per bed');
    expect(saveAlertDraft(storage, state.alert, NOW)).toBe(true);
    return storage;
  }
  /** The renter asked for the link from the alert's Sign in button, then signed in with that address. */
  async function claimedDraft() {
    const storage = await signedOutDraft();
    expect(await bindAlertDraft(storage, 'renter.one@example.edu', NOW)).toBe('bound');
    expect(await claimAlertDraft(storage, { id: OWNER, email: 'renter.one@example.edu' }, NOW + 60_000)).toBe('mine');
    return storage;
  }
  const stored = (storage: ReturnType<typeof memoryStorage>) => JSON.parse(storage.items.get(ALERT_DRAFT_KEY)!);

  it('keeps only the short-lived draft fields: no email, no message text', async () => {
    const storage = await signedOutDraft();
    expect(stored(storage)).toEqual({ listingId: 'nb-och-66-sicard', basis: 'per_bed', below: 1100, expires: NOW + ALERT_DRAFT_TTL_MS });
    expect(storage.items.get(ALERT_DRAFT_KEY)).not.toMatch(/@|Notify|Sicard drops/);
  });

  it('ties the draft to the sign-in email as a salted hash, never the address, and then to the account', async () => {
    const storage = await signedOutDraft();
    await bindAlertDraft(storage, ' Renter.One@Example.edu ', NOW);
    const bound = stored(storage);
    expect(bound).toEqual({ listingId: 'nb-och-66-sicard', basis: 'per_bed', below: 1100, expires: NOW + ALERT_DRAFT_TTL_MS,
      signIn: { salt: expect.stringMatching(/^[0-9a-f]{32}$/), digest: expect.stringMatching(/^[0-9a-f]{64}$/) } });
    expect(storage.items.get(ALERT_DRAFT_KEY)).not.toMatch(/renter|example|@/i);
    // Case and spaces don't matter; the hash goes once the account has claimed it.
    expect(await claimAlertDraft(storage, { id: OWNER, email: 'renter.one@example.edu' }, NOW)).toBe('mine');
    expect(stored(storage)).toEqual({ listingId: 'nb-och-66-sicard', basis: 'per_bed', below: 1100, expires: NOW + ALERT_DRAFT_TTL_MS, claimedBy: OWNER });
    // Each draft gets its own salt.
    const again = await signedOutDraft();
    await bindAlertDraft(again, 'renter.one@example.edu', NOW);
    expect(stored(again).signIn.digest).not.toBe(bound.signIn.digest);
  });

  it('restores the consented draft for the account that signed in with that email, once', async () => {
    const storage = await claimedDraft();
    const turn = restoreAlertDraft(storage, { listings, account: VERIFIED }, 'ready', OWNER, NOW + 10 * 60 * 1000);
    expect(turn?.alert).toBeUndefined();
    expect(previewOf(turn!.reply)).toEqual({ id: 'nb-och-66-sicard', below: 1100, basis: 'per_bed', current: 1200, email: 'renter.one@example.edu' });
    expect(turn!.reply.text).toBe(`Welcome back. Here’s the price-drop alert you started before signing in. ${ALERT_NOT_SET}`);
    expectNotClaimedSet(turn!.reply);
    expect(storage.items.has(ALERT_DRAFT_KEY)).toBe(false);
    expect(restoreAlertDraft(storage, { listings, account: VERIFIED }, 'ready', OWNER, NOW + 11 * 60 * 1000)).toBeNull();
  });

  it('never restores a draft to a different account, and deletes it', async () => {
    const storage = await signedOutDraft();
    await bindAlertDraft(storage, 'renter.one@example.edu', NOW);
    const someoneElse: AlertAccount = { email: 'someone.else@example.edu', emailVerified: true };
    expect(await claimAlertDraft(storage, { id: OTHER, email: 'someone.else@example.edu' }, NOW)).toBe('discarded');
    expect(storage.items.size).toBe(0);
    expect(restoreAlertDraft(storage, { listings, account: someoneElse }, 'ready', OTHER, NOW)).toBeNull();
    expect(recoverAlertAfterSignIn(undefined, storage, { listings, account: someoneElse }, 'ready', { ownerId: OTHER, mine: false }, NOW)).toBeNull();
    // Nor to another account once claimed: the account ID has to match.
    const claimed = await claimedDraft();
    expect(restoreAlertDraft(claimed, { listings, account: someoneElse }, 'ready', OTHER, NOW)).toBeNull();
    expect(alertDraftReady(claimed, { listings, account: someoneElse }, 'ready', OTHER, NOW)).toBe(false);
    expect(await claimAlertDraft(claimed, { id: OTHER, email: 'renter.one@example.edu' }, NOW)).toBe('discarded');
    expect(claimed.items.size).toBe(0);
  });

  it('discards a draft nobody asked a sign-in link for, or one asked for a second address', async () => {
    // Left behind without signing in; someone else signs in later.
    const abandoned = await signedOutDraft();
    expect(await claimAlertDraft(abandoned, { id: OTHER, email: 'someone.else@example.edu' }, NOW)).toBe('discarded');
    expect(abandoned.items.size).toBe(0);
    // A second sign-in link to a different address from the same alert doesn't move the draft to it.
    const twice = await signedOutDraft();
    expect(await bindAlertDraft(twice, 'renter.one@example.edu', NOW)).toBe('bound');
    expect(await bindAlertDraft(twice, 'renter.one@example.edu', NOW)).toBe('bound');
    expect(await bindAlertDraft(twice, 'someone.else@example.edu', NOW)).toBe('discarded');
    expect(twice.items.size).toBe(0);
  });

  it('discards legacy (v1) drafts, which can’t be tied to anyone', async () => {
    const storage = memoryStorage();
    storage.setItem(LEGACY_ALERT_DRAFT_KEY, JSON.stringify({ listingId: 'nb-och-66-sicard', basis: 'per_bed', below: 1100, expires: NOW + 1000 }));
    expect(await claimAlertDraft(storage, { id: OWNER, email: 'renter.one@example.edu' }, NOW)).toBe('none');
    expect(restoreAlertDraft(storage, { listings, account: VERIFIED }, 'ready', OWNER, NOW)).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it('waits for a verified account and keeps the draft until then', async () => {
    const storage = await claimedDraft();
    expect(restoreAlertDraft(storage, { listings, account: null }, 'ready', OWNER, NOW)).toBeNull();
    expect(restoreAlertDraft(storage, { listings, account: { email: 'renter.one@example.edu', emailVerified: false } }, 'ready', OWNER, NOW)).toBeNull();
    expect(recoverAlertAfterSignIn(undefined, storage, { listings, account: VERIFIED }, 'ready', null, NOW)).toBeNull(); // not checked yet
    expect(storage.items.has(ALERT_DRAFT_KEY)).toBe(true);
  });

  it('keeps the one-hour expiry: binding doesn’t extend it, and expired drafts are dropped', async () => {
    const storage = await signedOutDraft();
    await bindAlertDraft(storage, 'renter.one@example.edu', NOW + 50 * 60 * 1000);
    expect(stored(storage).expires).toBe(NOW + ALERT_DRAFT_TTL_MS);
    expect(await claimAlertDraft(storage, { id: OWNER, email: 'renter.one@example.edu' }, NOW + ALERT_DRAFT_TTL_MS + 1)).toBe('none');
    expect(storage.items.has(ALERT_DRAFT_KEY)).toBe(false);
    const claimed = await claimedDraft();
    expect(restoreAlertDraft(claimed, { listings, account: VERIFIED }, 'ready', OWNER, NOW + ALERT_DRAFT_TTL_MS + 1)).toBeNull();
    expect(claimed.items.has(ALERT_DRAFT_KEY)).toBe(false);
  });

  it('drops tampered drafts', async () => {
    for (const bad of [
      { listingId: 'nb-och-66-sicard', basis: 'per_bed', expires: NOW + 1000, email: 'someone@example.com' },
      { listingId: 'nb-och-66-sicard', basis: 'weekly', expires: NOW + 1000, claimedBy: OWNER },
      { listingId: 'nb-och-66-sicard', basis: 'total', expires: NOW + 10 * ALERT_DRAFT_TTL_MS, claimedBy: OWNER },
      { listingId: 'nb-och-66-sicard', basis: 'total', expires: NOW + 1000, claimedBy: OWNER, signIn: { salt: '0'.repeat(32), digest: '0'.repeat(64) } },
      { listingId: 'nb-och-66-sicard', basis: 'total', expires: NOW + 1000, signIn: { salt: 'x', digest: 'y' } },
      'not json',
    ]) {
      const storage = memoryStorage();
      storage.setItem(ALERT_DRAFT_KEY, typeof bad === 'string' ? bad : JSON.stringify(bad));
      expect(restoreAlertDraft(storage, { listings, account: VERIFIED }, 'ready', OWNER, NOW)).toBeNull();
      expect(storage.items.has(ALERT_DRAFT_KEY)).toBe(false);
    }
  });

  it('never keeps a draft the renter hasn’t agreed to', async () => {
    const { state } = await converse(null, 'One bedroom near College Ave under $2,000', 'lowest price', 'I’d consider this place if the rent drops');
    expect(state.alert?.asked).toBe('consent');
    const storage = memoryStorage();
    expect(saveAlertDraft(storage, state.alert, NOW)).toBe(false);
    expect(storage.items.size).toBe(0);
  });

  it('restores a claimed draft from a claim object, but only when it says the draft is this account’s', async () => {
    const storage = await claimedDraft();
    expect(recoverAlertAfterSignIn(undefined, storage, { listings, account: VERIFIED }, 'ready', { ownerId: OWNER, mine: false }, NOW)).toBeNull();
    expect(recoverAlertAfterSignIn(undefined, storage, { listings, account: VERIFIED }, 'ready', MINE, NOW)).not.toBeNull();
  });
});

describe('recovering the draft when sign-in finishes before the listings load', () => {
  const LATER = NOW + 5 * 60 * 1000;
  // Posted listings come from the database and reload on sign-in; bundled market listings are always there.
  const notLoadedYet: Listing[] = [...marketFixtures];
  async function draftForPostedListing() {
    const storage = memoryStorage();
    const { last, state } = await converse(null, 'Notify me if 18 College Avenue drops below $1,100');
    expect(previewOf(last)).toMatchObject({ id: 'college-avenue', below: 1100, basis: 'total', email: null });
    expect(saveAlertDraft(storage, state.alert, NOW)).toBe(true);
    await bindAlertDraft(storage, 'renter.one@example.edu', NOW);
    expect(await claimAlertDraft(storage, { id: OWNER, email: 'renter.one@example.edu' }, LATER)).toBe('mine');
    return { storage, alert: state.alert };
  }

  it('keeps the draft while loading, then restores the preview with the verified email once the listing arrives', async () => {
    const { storage } = await draftForPostedListing();
    // Verified account, posted listings still empty and loading.
    const loadingDeps = { listings: notLoadedYet, account: VERIFIED };
    expect(alertDraftReady(storage, loadingDeps, 'loading', OWNER, LATER)).toBe(false);
    expect(recoverAlertAfterSignIn(undefined, storage, loadingDeps, 'loading', MINE, LATER)).toBeNull();
    expect(storage.items.has(ALERT_DRAFT_KEY)).toBe(true);

    // The listing loads.
    const loadedDeps = { listings, account: VERIFIED };
    expect(alertDraftReady(storage, loadedDeps, 'ready', OWNER, LATER)).toBe(true);
    const turn = recoverAlertAfterSignIn(undefined, storage, loadedDeps, 'ready', MINE, LATER);
    expect(previewOf(turn!.reply)).toEqual({ id: 'college-avenue', below: 1100, basis: 'total', current: 1200, email: 'renter.one@example.edu' });
    expect(turn!.reply.text).toBe(`Welcome back. Here’s the price-drop alert you started before signing in. ${ALERT_NOT_SET}`);
    expectNotClaimedSet(turn!.reply);
    expect(storage.items.has(ALERT_DRAFT_KEY)).toBe(false);
  });

  it('keeps the draft when the load fails, so a retry can still restore it', async () => {
    const { storage } = await draftForPostedListing();
    expect(recoverAlertAfterSignIn(undefined, storage, { listings: notLoadedYet, account: VERIFIED }, 'error', MINE, LATER)).toBeNull();
    expect(alertDraftReady(storage, { listings: notLoadedYet, account: VERIFIED }, 'error', OWNER, LATER)).toBe(false);
    expect(storage.items.has(ALERT_DRAFT_KEY)).toBe(true);
    const retried = recoverAlertAfterSignIn(undefined, storage, { listings, account: VERIFIED }, 'ready', MINE, LATER);
    expect(previewOf(retried!.reply)).toMatchObject({ id: 'college-avenue', email: 'renter.one@example.edu' });
  });

  it('explains and clears the draft when a successful load shows the listing is gone', async () => {
    const { storage } = await draftForPostedListing();
    const gone = { listings: notLoadedYet, account: VERIFIED };
    expect(alertDraftReady(storage, gone, 'ready', OWNER, LATER)).toBe(true);
    expect(recoverAlertAfterSignIn(undefined, storage, gone, 'ready', MINE, LATER)).toEqual({ reply: { kind: 'help', text: ALERT_LISTING_GONE } });
    expect(storage.items.has(ALERT_DRAFT_KEY)).toBe(false);
  });

  it('waits the same way when the conversation is still open in this tab', async () => {
    const { storage, alert } = await draftForPostedListing();
    expect(recoverAlertAfterSignIn(alert, storage, { listings: notLoadedYet, account: VERIFIED }, 'loading', MINE, LATER)).toBeNull();
    const turn = recoverAlertAfterSignIn(alert, storage, { listings, account: VERIFIED }, 'ready', MINE, LATER);
    expect(previewOf(turn!.reply)).toMatchObject({ id: 'college-avenue', below: 1100, email: 'renter.one@example.edu' });
    expect(storage.items.has(ALERT_DRAFT_KEY)).toBe(false);
  });

  it('doesn’t finish an alert still open in this tab for an account the check didn’t match', async () => {
    const { storage, alert } = await draftForPostedListing();
    expect(recoverAlertAfterSignIn(alert, storage, { listings, account: VERIFIED }, 'ready', { ownerId: OWNER, mine: false }, LATER)).toBeNull();
    expect(recoverAlertAfterSignIn(alert, storage, { listings, account: VERIFIED }, 'ready', null, LATER)).toBeNull();
  });
});

describe('which alerts can be saved', () => {
  // A place posted on RentCheck: a database ID and no outside source.
  const posted: Listing = { ...demoListings.find(item => item.id === 'college-avenue')!, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'Sunny apartment', address: '42 Maple Street', price: 2000, beds: 3 };
  async function ask(account: AlertAccount | null, message: string) {
    const turn = await replyToRenter({}, message, { listings: [posted, ...marketFixtures], account, savingEnabled: true });
    return turn;
  }

  it('offers to save an alert on a posted listing, with “any drop” using today’s price as the baseline', async () => {
    const { reply } = await ask(VERIFIED, 'Notify me if 42 Maple drops');
    if (reply.kind !== 'alert-preview') throw new Error(reply.text);
    expect(reply.preview).toMatchObject({ saving: 'saveable', below: null, basis: 'total', current: 2000, email: 'renter.one@example.edu' });
    expect(alertThreshold(reply.preview)).toBe(2000);
    expect(reply.text).toBe(`Here’s a preview of your price-drop alert. ${ALERT_READY_TO_SAVE}`);
    expect(reply.text).not.toMatch(/saved\./i);
  });

  it('saves a per-bed baseline as the rounded per-bed price the site shows', async () => {
    const { reply } = await ask(VERIFIED, 'Notify me if the rent per bed at 42 Maple drops');
    if (reply.kind !== 'alert-preview') throw new Error(reply.text);
    expect(alertThreshold(reply.preview)).toBe(667);
    expect(alertTriggers(667, alertThreshold(reply.preview))).toBe(false);
  });

  it('keeps bundled market listings in preview mode, even for verified renters', async () => {
    for (const account of [VERIFIED, null]) {
      const { reply, state } = await ask(account, 'Notify me if 66 Sicard drops below $1,100 per bed');
      if (reply.kind !== 'alert-preview') throw new Error(reply.text);
      expect(reply.preview.saving).toBe('market');
      expect(reply.text).toBe(`Here’s a preview of your price-drop alert. ${ALERT_MARKET_ONLY}`);
      expect(state.alert).toBeUndefined(); // nothing to sign in for, so no draft is kept
    }
  });

  it('asks a signed-out renter to sign in before saving a posted listing’s alert', async () => {
    const { reply, state } = await ask(null, 'Notify me if 42 Maple drops below $1,900 total');
    expect(reply.kind === 'alert-preview' && reply.preview.saving).toBe('saveable');
    expect(reply.text).toBe('Here’s a preview of your price-drop alert. Sign in so I know where to email you. It isn’t saved yet.');
    expect(state.alert?.asked).toBe('signIn');
  });
});

describe('a misspelled price-drop request after a per-bed search (local rules)', () => {
  const SEARCH = 'Two bedrooms near College Ave up to $1,200 per bed';
  async function chat(...messages: string[]) {
    let state: ChatState = {};
    const replies: ChatReply[] = [];
    for (const message of messages) {
      const turn = await replyToRenter(state, message, { listings, account: VERIFIED, savingEnabled: true });
      state = turn.state;
      replies.push(turn.reply);
    }
    return { state, replies };
  }

  it('reads “lmk when prioce hoes below 1000” as an alert at $1,000 per bed, asks which listing, and keeps asking after “email me”', async () => {
    const first = await chat(SEARCH);
    const [results] = first.replies;
    if (results.kind !== 'results') throw new Error(`expected results, got ${results.kind}: ${results.text}`);
    expect(results.criteria).toEqual({ area: 'College Ave', beds: { min: 2, max: 2 }, budget: { max: 1200, basis: 'per_bed' } });
    expect(results.total).toBeGreaterThan(1);
    // An imported listing whose per-bed rent is still at or above $1,000, so an alert below $1,000 makes sense.
    const index = results.matches.findIndex(match => match.listing.source && (match.price.perBed ?? 0) >= 1000);
    expect(index).toBeGreaterThanOrEqual(0);

    const { replies, state } = await chat(SEARCH, 'lmk when prioce hoes below 1000', 'email me');
    const [, ask, askAgain] = replies;
    if (ask.kind !== 'question') throw new Error(`expected a question, got ${ask.kind}: ${ask.text}`);
    expect(ask.text).toBe('Which listing should I watch?');
    expect(ask.options).toHaveLength(Math.min(results.matches.length, 5));
    expect(askAgain).toEqual(ask);
    expect(state.alert).toMatchObject({ asked: 'listing', draft: { consented: true, below: 1000, basis: 'per_bed' } });

    const chosen = await chat(SEARCH, 'lmk when prioce hoes below 1000', 'email me', ask.options[index]);
    const preview = chosen.replies[3];
    expect(previewOf(preview)).toMatchObject({ id: results.matches[index].listing.id, below: 1000, basis: 'per_bed' });
    expect(preview.kind === 'alert-preview' && preview.preview.saving).toBe('market');
    expect(preview.text).toBe(`Here’s a preview of your price-drop alert. ${ALERT_MARKET_ONLY}`);
    // The whole conversation, word for word.
    const said = chosen.replies.map(reply => reply.kind === 'question' ? { text: reply.text, options: reply.options }
      : reply.kind === 'results' ? { text: reply.text, listings: reply.matches.map(match => listingName(match.listing)) } : { text: reply.text });
    const options = ['2-bedroom at 130 Easton · $2,000', '2-bedroom at 205 Easton Ave · $2,100', '2-bedroom at 10 Landing Lane · $2,270', '2-bedroom at 66 Sicard St · $2,400'];
    expect(said).toEqual([
      { text: '4 listings match 2 bedrooms near College Ave, up to $1,200 per bed. “Starting at” prices are the low end of a range, so confirm the exact unit price with the landlord.',
        listings: ['2-bedroom at 130 Easton', '2-bedroom at 205 Easton Ave', '2-bedroom at 10 Landing Lane', '2-bedroom at 66 Sicard St'] },
      { text: 'Which listing should I watch?', options },
      { text: 'Which listing should I watch?', options },
      { text: `Here’s a preview of your price-drop alert. ${ALERT_MARKET_ONLY}` },
    ]);
    expect(listingName(results.matches[index].listing)).toBe('2-bedroom at 130 Easton');
    expect(previewOf(preview)).toMatchObject({ below: 1000, current: 1000, basis: 'per_bed' });
  });

  it('asks “total or per bed?” when the alert names both, instead of reusing the search’s per-bed basis', async () => {
    const options = ['2-bedroom at 130 Easton · $2,000', '2-bedroom at 205 Easton Ave · $2,100', '2-bedroom at 10 Landing Lane · $2,270', '2-bedroom at 66 Sicard St · $2,400'];
    for (const request of ['lmk when prioce hoes below 1000 total or per bed', 'let me know when the total or per-bed price drops below $1,000']) {
      const { replies, state } = await chat(SEARCH, request, options[0]);
      expect(replies[1]).toMatchObject({ kind: 'question', text: 'Which listing should I watch?', options });
      expect(replies[2]).toMatchObject({ kind: 'question', text: 'Is $1,000 the total rent or rent per bed for 2-bedroom at 130 Easton?', options: ['Total rent', 'Rent per bed'] });
      expect(state.alert).toMatchObject({ asked: 'basis', draft: { consented: true, below: 1000 } });
      expect(state.alert?.draft.basis).toBeUndefined();
    }

    const perBed = await chat(SEARCH, 'lmk when prioce hoes below 1000 total or per bed', options[0], 'Rent per bed');
    expect(previewOf(perBed.replies[3])).toMatchObject({ below: 1000, current: 1000, basis: 'per_bed' });
    expect(perBed.replies[3].text).toBe(`Here’s a preview of your price-drop alert. ${ALERT_MARKET_ONLY}`);

    const total = await chat(SEARCH, 'lmk when prioce hoes below 1000 total or per bed', options[0], 'Total rent');
    expect(previewOf(total.replies[3])).toMatchObject({ below: 1000, current: 2000, basis: 'total' });
    expect(total.replies[3].text).toBe(`Here’s a preview of your price-drop alert. ${ALERT_MARKET_ONLY}`);
  });

  it('keeps ordinary budget follow-ups as searches', async () => {
    for (const followUp of ['under 1000', 'what about below $1,000', 'lmk if there are places under 1000']) {
      const { replies, state } = await chat(SEARCH, followUp);
      expect(replies[1]).toMatchObject({ kind: 'results', criteria: { area: 'College Ave', beds: { min: 2, max: 2 }, budget: { max: 1000, basis: 'per_bed' } } });
      expect(state.alert).toBeUndefined();
    }
  });
});
