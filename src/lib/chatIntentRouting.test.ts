import { describe, expect, it, vi } from 'vitest';
import { demoListings } from '../data/demo';
import { marketFixtures } from './rentalSearchFixtures';
import { ChatSession } from './chatSession';
import type { ChatContext } from './chatSession';
import { ALERT_NO_EMAIL } from './priceAlerts';
import type { AlertAccount, AlertPreview } from './priceAlerts';
import { EdgeRequestError } from './edge';
import { isCurrentListingReference } from './chatContext';
import type { SearchInterpreter } from './searchInterpreter';
import type { Listing } from '../types';
import { interpretLocally } from './searchInterpreter';
import type { ChatReply } from './searchChat';

/**
 * The whole chat, wired as the app wires it: a ChatSession given the open page's listing the way Layout gives
 * it, the account, and the real alert, property and help rules. Only the network is replaced (the save and
 * Gemini). Listings and accounts here are made up; nothing touches a real database.
 */
const ME = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER_OWNER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const base = demoListings.find(item => item.id === 'college-avenue')!;
/** The live test listing: posted on RentCheck, 2 bedrooms, $2,000 a month in total. */
const TEST = { ...base, id: 'a935825e-a471-4f31-950d-d95ce878f315', title: 'TEST ONLY – Not a real address', address: 'TEST ONLY – Not a real address', price: 2000, beds: 2, owner_id: OTHER_OWNER, status: 'published' } as Listing;
const MAPLE = { ...base, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'Sunny apartment', address: '42 Maple Street', price: 1500, beds: 1, owner_id: OTHER_OWNER, status: 'published' } as Listing;
const MINE = { ...base, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', title: 'My sublease', address: '9 Oak Street', price: 2700, beds: 3, owner_id: ME, status: 'published' } as Listing;
const IMPORTED = marketFixtures.find(item => item.id === 'nb-och-66-sicard')!;
const listings = [TEST, MAPLE, MINE, ...marketFixtures];
const VERIFIED: AlertAccount = { email: 'renter.one@example.edu', emailVerified: true };
const UNVERIFIED: AlertAccount = { email: null, emailVerified: false };

const storage = () => { const items = new Map<string, string>(); return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value), removeItem: (key: string) => void items.delete(key) }; };
const geminiDown: SearchInterpreter = () => { throw new EdgeRequestError(503, 'assistant_unavailable'); };

/** One browser tab: the chat bubble, the account and the page, changed the way the app changes them. */
function app({ account = VERIFIED as AlertAccount | null, page = TEST.id as string | null, alertEmails = false, save = async (_preview: AlertPreview) => ({}) as unknown, interpret = interpretLocally as SearchInterpreter } = {}) {
  const onSaveAlert = vi.fn(save);
  const interpreter = vi.fn(interpret);
  const ctx = (): ChatContext => ({ listings, accountId: account ? ME : null, account, interpret: interpreter, onSaveAlert, storage: storage(), sessionStorage: storage(), pageListingId: page, features: { alertEmails, aiSearch: Boolean(account) } });
  const session = new ChatSession(ctx());
  const view = () => session.getView().messages;
  return {
    session, onSaveAlert, interpreter,
    /** The renter opens another page (Layout re-renders the chat with the new page's listing). */
    go(next: string | null) { page = next; session.update(ctx()); },
    async say(text: string) { await session.send(text); const last = view()[view().length - 1]; return last.reply as ChatReply; },
    cards: () => view().filter(message => message.reply?.kind === 'alert-preview'),
    save: (id: number) => session.save(id),
  };
}
const previewOf = (reply: ChatReply) => { if (reply.kind !== 'alert-preview') throw new Error(`expected a preview, got ${reply.kind}: ${reply.text}`); return reply.preview; };
const SEARCH_QUESTION = /total rent or rent per bed/i;

describe('the two live failures, on an open directly posted listing', () => {
  it('A: “this property” is the open listing, not an address to look up', async () => {
    const t = app();
    const reply = await t.say('Notify me when the rent for this property drops to $1,800 or below.');
    expect(reply.text).not.toMatch(/couldn.t find a listing/i);
    expect(previewOf(reply)).toMatchObject({ listing: { id: TEST.id }, below: 1800, basis: 'total', current: 2000, saving: 'saveable', email: VERIFIED.email });
    expect(t.onSaveAlert).not.toHaveBeenCalled();
  });

  it('B: a named alert for the open listing goes straight to the alert preview, with no search question', async () => {
    const t = app();
    const reply = await t.say('Set a price alert for TEST ONLY – Not a real address when rent drops to $1,800 or below.');
    expect(reply.text).not.toMatch(SEARCH_QUESTION);
    expect(reply.kind).toBe('alert-preview');
    expect(previewOf(reply)).toMatchObject({ listing: { id: TEST.id }, below: 1800, basis: 'total' });
    expect(t.onSaveAlert).not.toHaveBeenCalled();
  });

  it('writes nothing until the renter confirms on the card, then reports success only after the save resolves', async () => {
    let finish!: () => void;
    const t = app({ save: () => new Promise(resolve => { finish = () => resolve({}); }) });
    await t.say('Notify me when the rent for this property drops to $1,800 or below.');
    expect(t.onSaveAlert).not.toHaveBeenCalled();
    const card = t.cards()[0].id;
    const saving = t.save(card);
    await t.save(card); // a second click while the first is in flight
    expect(t.session.getView().saves[card]).toEqual({ status: 'saving' });
    expect(t.onSaveAlert).toHaveBeenCalledTimes(1);
    finish();
    await saving;
    expect(t.session.getView().saves[card]).toEqual({ status: 'saved' });
    expect(t.onSaveAlert.mock.calls[0][0]).toMatchObject({ listing: { id: TEST.id }, below: 1800, basis: 'total' });
  });

  it('does not use the search budget as the alert’s basis, even after a per-bed search', async () => {
    const t = app();
    await t.say('Two bedrooms near College Ave up to $1,200 per bed');
    expect(previewOf(await t.say('Alert me when it drops below $1,800.'))).toMatchObject({ listing: { id: TEST.id }, below: 1800, basis: 'total' });
  });
});

describe('natural-language alert requests on the open listing', () => {
  it.each([
    ['Let me know if this place gets cheaper.', null],
    ['Alert me when it drops below $1,800.', 1800],
    ['Watch this listing for me.', null],
    ['Can you notify me if the rent goes down to $1,800?', 1800],
    ['Set an alert here.', null],
    ['Track the price of this apartment.', null],
    ['Notify me when this property’s rent drops.', null],
    ['notify me if this house goes below $1,900', 1900],
    ['Email me if the price of this home falls under $1,700', 1700],
    ['Notify me when the one I’m looking at drops below $1,800', 1800],
  ])('“%s”', async (message, below) => {
    const t = app({ interpret: geminiDown });
    const reply = await t.say(message);
    expect(previewOf(reply)).toMatchObject({ listing: { id: TEST.id }, below, basis: 'total' });
    expect(t.interpreter).not.toHaveBeenCalled(); // read by rules: Gemini being down doesn't matter
  });

  it('“Change my alert to $1,700” makes a replacement preview and says saving replaces the old alert', async () => {
    const t = app({ interpret: geminiDown });
    const reply = await t.say('Change my alert to $1,700.');
    expect(previewOf(reply)).toMatchObject({ listing: { id: TEST.id }, below: 1700 });
    expect(reply.text).toMatch(/updated price-drop alert\. Saving it replaces any alert you already have/);
    await t.save(t.cards()[0].id);
    expect(t.onSaveAlert).toHaveBeenCalledTimes(1); // an upsert on (account, listing): there is never a second alert
  });

  it('“Stop tracking this property” is guidance, never a new alert or a search', async () => {
    const t = app({ interpret: geminiDown });
    const reply = await t.say('Stop tracking this property.');
    expect(reply.kind).toBe('answer');
    expect(reply.text).toMatch(/Saved/);
    expect(reply.text).toMatch(/can.t turn an alert off from the chat/);
    for (const message of ['Don’t email me about this place', 'Cancel my alert for this listing']) expect((await t.say(message)).kind).not.toBe('alert-preview');
    expect(t.onSaveAlert).not.toHaveBeenCalled();
  });

  it('asks for the listing when none is open, and for the basis only when the number fits both', async () => {
    const none = app({ page: null });
    expect((await none.say('Alert me when it drops below $1,800.')).text).toMatch(/which listing/i);
    const open = app();
    // $900 is under today's $1,000 per bed as well as under $2,000 total: genuinely ambiguous.
    const ask = await open.say('Alert me if the rent drops below $900.');
    expect(ask).toMatchObject({ kind: 'question', options: ['Total rent', 'Rent per bed'] });
    expect(ask.text).toMatch(/total rent or rent per bed for TEST ONLY/);
    expect(previewOf(await open.say('Rent per bed'))).toMatchObject({ below: 900, basis: 'per_bed', current: 1000 });
    // $1,500 can't be a per-bed drop from $1,000, so it can only be a total.
    expect(previewOf(await app().say('Alert me if the rent drops below $1,500.'))).toMatchObject({ below: 1500, basis: 'total' });
  });

  it('keeps an explicit basis the renter states', async () => {
    expect(previewOf(await app().say('Notify me if this apartment drops below $900 per bed'))).toMatchObject({ below: 900, basis: 'per_bed' });
  });

  it('refuses an impossible threshold and a price above today’s rent without saving', async () => {
    const t = app();
    expect((await t.say('Notify me when this property drops below $50')).text).toMatch(/less than any monthly rent/i);
    const above = await t.say('$1,900');
    expect(above.kind).toBe('alert-preview'); // a price below today's $2,000 is a valid target
    expect(t.onSaveAlert).not.toHaveBeenCalled();
    const high = app();
    expect((await high.say('Notify me if this place drops below $2,500')).text).toMatch(/already listed at \$2,000\/month, below \$2,500/);
  });
});

describe('what each kind of request is', () => {
  it('searches, alerts, asks about a place, and explains, depending on what was asked', async () => {
    const t = app({ interpret: interpretLocally });
    expect((await t.say('Find apartments below $1,800')).text).toMatch(SEARCH_QUESTION); // a search: asks its budget basis
    const alert = await t.say('Notify me when this apartment drops below $1,800');
    expect(alert.kind).toBe('alert-preview');
    const worth = await t.say('Is this apartment worth $1,800?');
    expect(worth.kind).toBe('answer');
    expect(worth.text).toMatch(/TEST ONLY/);
    expect(worth.text).not.toMatch(SEARCH_QUESTION);
    const how = await t.say('Can you explain how price alerts work?');
    expect(how.kind).toBe('answer');
    expect(how.text).toMatch(/Saved → Price-drop alerts/);
    expect(t.onSaveAlert).not.toHaveBeenCalled();
  });
});

describe('a new request interrupts what was pending', () => {
  it('a search then an alert on the open listing', async () => {
    const t = app({ interpret: interpretLocally });
    expect((await t.say('Studio near College Ave under $1,500')).kind).toBe('results');
    expect(previewOf(await t.say('Notify me when this property drops below $1,800')).listing.id).toBe(TEST.id);
  });

  it('an unanswered budget question, then an alert: the budget question does not take over', async () => {
    const t = app({ interpret: interpretLocally });
    expect((await t.say('Two bedrooms near College Ave under $1,800')).text).toMatch(SEARCH_QUESTION);
    const reply = await t.say('Alert me when this apartment drops to $1,800 or below');
    expect(reply.text).not.toMatch(SEARCH_QUESTION);
    expect(previewOf(reply)).toMatchObject({ listing: { id: TEST.id }, below: 1800, basis: 'total' });
    // The old budget question is gone: a search afterwards starts fresh rather than answering it.
    expect((await t.say('Studio near College Ave under $1,500')).kind).toBe('results');
  });

  it('a waiting “did you mean two bedrooms?” does not swallow an alert request', async () => {
    const t = app({ interpret: interpretLocally });
    const first = await t.say('5 befroom near Busch');
    if (first.kind === 'question') expect(first.text).toMatch(/Did you mean|How many/);
    expect(previewOf(await t.say('Notify me if this place drops below $1,800')).listing.id).toBe(TEST.id);
  });

  it('an alert preview, then a search, then the preview is still only a preview', async () => {
    const t = app({ interpret: interpretLocally });
    await t.say('Notify me when this property drops below $1,800');
    expect((await t.say('Studio near College Ave under $1,500')).kind).toBe('results');
    expect(t.onSaveAlert).not.toHaveBeenCalled();
  });

  it('removing a preference clears it (pets, furnished)', async () => {
    const t = app({ interpret: interpretLocally });
    await t.say('Pet friendly 2 bedroom near College Ave under $2,500 total');
    const next = await t.say('Pets are not a requirement anymore.');
    expect(next.kind === 'results' ? next.criteria.pets : 'not results').toBeUndefined();
  });
});

describe('moving between pages and listings', () => {
  it('“this” follows the page: property A, then property B', async () => {
    const t = app();
    expect(previewOf(await t.say('Watch this listing for me.')).listing.id).toBe(TEST.id);
    t.go(MAPLE.id);
    expect(previewOf(await t.say('Watch this listing for me.')).listing.id).toBe(MAPLE.id);
  });

  it('an alert question waiting about A is not answered for B after navigating', async () => {
    const t = app();
    const ask = await t.say('Alert me if the rent drops below $900.'); // asks total or per bed for A
    expect(ask.kind).toBe('question');
    t.go(MAPLE.id);
    const reply = await t.say('Rent per bed');
    expect(reply.kind).not.toBe('alert-preview');
    expect(t.onSaveAlert).not.toHaveBeenCalled();
    // "yes" to a consent question about A doesn't consent on B either.
    const consent = app();
    await consent.say('I’d consider this place if the rent drops'); // interest: asks before previewing
    consent.go(MAPLE.id);
    expect((await consent.say('yes')).kind).not.toBe('alert-preview');
  });

  it('a preview card made for A still saves A only, even after B is open', async () => {
    const t = app();
    await t.say('Watch this listing for me.');
    t.go(MAPLE.id);
    await t.say('Watch this listing for me.');
    const [cardA, cardB] = t.cards();
    await t.save(cardA.id);
    expect(t.onSaveAlert).toHaveBeenCalledTimes(1);
    expect(t.onSaveAlert.mock.calls[0][0].listing.id).toBe(TEST.id);
    expect(cardB.reply?.kind === 'alert-preview' && cardB.reply.preview.listing.id).toBe(MAPLE.id);
  });

  it('leaving the listing page: “this apartment” no longer means the old listing', async () => {
    const t = app();
    await t.say('Is it furnished?'); // discusses TEST
    t.go(null);
    const reply = await t.say('Notify me if this apartment drops below $1,800');
    expect(reply.kind).toBe('question');
    expect(reply.text).toMatch(/which listing/i);
  });

  it('an explicit address beats the open page', async () => {
    const t = app({ page: IMPORTED.id });
    expect(previewOf(await t.say('Notify me if 42 Maple Street drops below $1,400')).listing.id).toBe(MAPLE.id);
    const t2 = app();
    expect(previewOf(await t2.say('Set a price alert for 42 Maple Street when rent drops to $1,400 or below.')).listing.id).toBe(MAPLE.id);
  });

  it('an unknown address is not silently replaced by the open page', async () => {
    const t = app();
    const reply = await t.say('Set a price alert for 1 Nowhere Road when rent drops to $1,400');
    expect(reply.text).toMatch(/couldn.t find a listing matching “1 nowhere road”/i);
  });

  it('several results and no open page: asks which place rather than guessing', async () => {
    const t = app({ page: null, interpret: interpretLocally });
    const results = await t.say('Two bedrooms near College Ave');
    expect(results.kind).toBe('results');
    const reply = await t.say('Notify me when it drops below $1,000');
    expect(reply.kind).toBe('question');
    expect(reply.text).toMatch(/which listing/i);
  });

  it('a fresh page load has an empty conversation: nothing pending carries over a refresh', async () => {
    const before = app();
    await before.say('Alert me if the rent drops below $900.');
    const after = app(); // the tab reloaded: a new session, the same account and page
    expect(after.session.getView().messages).toHaveLength(0);
    expect((await after.say('Rent per bed')).kind).not.toBe('alert-preview');
  });
});

describe('safeguards', () => {
  it('signed out: a preview with a sign-in step, no save', async () => {
    const t = app({ account: null });
    const reply = await t.say('Notify me when this property drops below $1,800');
    expect(previewOf(reply)).toMatchObject({ email: null });
    await t.save(t.cards()[0].id);
    expect(t.onSaveAlert).not.toHaveBeenCalled();
  });

  it('signed in without a verified email: nothing can be saved', async () => {
    const t = app({ account: UNVERIFIED });
    const reply = await t.say('Notify me when this property drops below $1,800');
    expect(previewOf(reply).email).toBeNull();
    await t.save(t.cards()[0].id);
    expect(t.onSaveAlert).not.toHaveBeenCalled();
  });

  it('an imported listing can’t be watched', async () => {
    const t = app({ page: IMPORTED.id });
    const reply = await t.say('Notify me when this property drops below $1,000');
    expect(reply.kind).not.toBe('alert-preview');
    expect(reply.text).toMatch(/other site|can.t watch|isn.t refreshed|posted on RentCheck/i);
  });

  it('a failed save, and an expired session, are errors, never “saved”', async () => {
    for (const error of [new Error('boom'), Object.assign(new Error('JWT expired'), { status: 401, code: 'PGRST301' })]) {
      const t = app({ save: async () => { throw error; } });
      await t.say('Watch this listing for me.');
      const card = t.cards()[0].id;
      await t.save(card);
      expect(t.session.getView().saves[card].status).toBe('error');
    }
  });

  it('says whether email will be sent, the same way every time', async () => {
    const off = await app().say('Watch this listing for me.');
    expect(off.text).toContain(ALERT_NO_EMAIL);
    expect(previewOf(off).emails).toBe(false);
    const on = await app({ alertEmails: true }).say('Watch this listing for me.');
    expect(on.text).not.toContain(ALERT_NO_EMAIL);
    expect(previewOf(on).emails).toBe(true);
  });

  it('Gemini being down never turns a recognised alert into a search or an error', async () => {
    const t = app({ interpret: geminiDown });
    for (const message of ['Notify me when the rent for this property drops to $1,800 or below.', 'Watch this listing for me.']) {
      const reply = await t.say(message);
      expect(reply.kind).toBe('alert-preview');
    }
    expect(t.interpreter).not.toHaveBeenCalled();
  });
});

describe('renters and listers in one chat', () => {
  const HOW_TO: [string, RegExp][] = [
    ['How do I post my apartment?', /List a place/],
    ['How do I sublease my room?', /Sublease/],
    ['How do I edit my listing?', /Edit/],
    ['How do I change my listing’s price?', /Edit on the listing/],
    ['How do I add photos?', /Photos/],
    ['How do I create a 360-degree tour?', /Tour studio/],
    ['How do I generate a 3D reconstruction?', /3D tour/],
    ['Where can I see renter inquiries?', /Your inquiries/],
    ['How do I remove my listing?', /Delete/],
  ];

  it.each(HOW_TO)('lister: “%s” is answered from the app’s real pages, without Gemini', async (message, expected) => {
    const t = app({ page: MINE.id, interpret: geminiDown });
    const reply = await t.say(message);
    expect(reply.kind).toBe('answer');
    expect(reply.text).toMatch(expected);
    expect(t.interpreter).not.toHaveBeenCalled();
  });

  it('never claims the chat can edit, delete or create listings', async () => {
    const t = app({ page: MINE.id });
    for (const message of ['How do I edit my listing?', 'How do I remove my listing?', 'How do I change my listing’s price?', 'How do I post my apartment?']) {
      expect((await t.say(message)).text).toMatch(/can.t (?:edit|change|create)/i);
    }
  });

  it('renter questions on someone else’s listing', async () => {
    const t = app();
    expect((await t.say('Is this property overpriced?')).text).toMatch(/TEST ONLY.*per bed/);
    expect((await t.say('How much would this cost if two people shared it?')).text).toMatch(/\$1,000 per person/);
    expect((await t.say('Find me a two-bedroom apartment near College Ave.')).kind).toBe('results');
  });

  it('“my asking rent” means a listing this account posted, whatever page is open', async () => {
    const own = app({ page: MINE.id });
    expect((await own.say('Is my asking rent competitive?')).text).toMatch(/My sublease|9 Oak/);
    const elsewhere = app({ page: TEST.id }); // viewing someone else's listing
    const reply = await elsewhere.say('Is my asking rent competitive?');
    expect(reply.text).toMatch(/9 Oak|My sublease/);
    expect(reply.text).not.toMatch(/TEST ONLY/);
  });

  it('“my asking rent” with no listing posted from the account says so, and doesn’t judge someone else’s', async () => {
    const t = app({ page: TEST.id, account: VERIFIED });
    const noOwn = new ChatSession({ listings: listings.filter(item => item.owner_id !== ME), accountId: ME, account: VERIFIED, interpret: geminiDown, pageListingId: TEST.id, storage: storage(), sessionStorage: storage() });
    await noOwn.send('Is my asking rent competitive?');
    const text = noOwn.getView().messages.at(-1)!.text;
    expect(text).toMatch(/don.t see a listing posted from this account/);
    expect(text).not.toMatch(/TEST ONLY/);
    expect(t.session).toBeDefined();
  });

  it('a signed-out visitor is not told they own anything', async () => {
    const t = app({ account: null });
    expect((await t.say('Is my asking rent competitive?')).text).toMatch(/don.t see a listing posted from this account/);
  });

  it('switches between renter and lister requests in one conversation, with no role to pick', async () => {
    const t = app({ page: null, interpret: interpretLocally });
    expect((await t.say('Find me a studio near College Ave under $1,500')).kind).toBe('results');
    expect((await t.say('How do I post my apartment?')).kind).toBe('answer');
    expect((await t.say('Where can I see renter inquiries?')).kind).toBe('answer');
    t.go(TEST.id);
    expect(previewOf(await t.say('Notify me when this property drops below $1,800')).listing.id).toBe(TEST.id);
    expect((await t.say('How do I add photos?')).kind).toBe('answer');
    expect((await t.say('Studio near College Ave under $1,500')).kind).toBe('results');
  });

  it('an owner can ask for a price alert on their own listing like anyone else; the ownership is not special-cased', async () => {
    const t = app({ page: MINE.id });
    expect(previewOf(await t.say('Watch this listing for me.'))).toMatchObject({ listing: { id: MINE.id }, current: 2700 });
  });
});

describe('the shared reading of “this property”', () => {
  it.each(['this property', 'this listing', 'this apartment', 'this place', 'this house', 'this home', 'this unit', 'this one', 'it', 'here', 'the rent', 'the price', 'its rent', 'this property’s rent', 'that listing', 'the one I’m looking at', 'what I’m looking at'])('“%s” points at the open listing', phrase => {
    expect(isCurrentListingReference(phrase)).toBe(true);
  });
  it.each(['42 Maple Street', 'TEST ONLY – Not a real address', 'the Maple Street place', 'College Ave', '66 Sicard'])('“%s” names a listing', phrase => {
    expect(isCurrentListingReference(phrase)).toBe(false);
  });
});
