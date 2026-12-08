import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { demoListings } from '../data/demo';
import { marketListings } from '../lib/sources';
import { ChatSession } from '../lib/chatSession';
import type { ChatContext } from '../lib/chatSession';
import { ALERT_DRAFT_KEY } from '../lib/priceAlerts';
import type { AlertAccount, AlertPreview } from '../lib/priceAlerts';
import { interpretLocally } from '../lib/searchInterpreter';
import type { SearchInterpreter } from '../lib/searchInterpreter';
import type { Listing } from '../types';
import { GREETING, RentalSearchChat } from './RentalSearchChat';

// A place posted on RentCheck, so its alert can be saved.
const posted: Listing = { ...demoListings.find(item => item.id === 'college-avenue')!, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'Sunny apartment', address: '42 Maple Street', price: 2000, beds: 3 };
const listings = [posted, ...marketListings];
type Renter = { id: string; account: AlertAccount };
const FIRST: Renter = { id: '11111111-1111-4111-8111-111111111111', account: { email: 'first.renter@example.edu', emailVerified: true } };
const SECOND: Renter = { id: '22222222-2222-4222-8222-222222222222', account: { email: 'second.renter@example.edu', emailVerified: true } };

function memoryStorage() {
  const items = new Map<string, string>();
  return { items, getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value), removeItem: (key: string) => void items.delete(key) };
}
function deferred<T = void>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
/** One browser: the same storage and the same bubble conversation, whoever is signed in. */
function browser(onSaveAlert: (preview: AlertPreview) => Promise<unknown>, interpret: SearchInterpreter = interpretLocally) {
  const storage = memoryStorage();
  const context = (renter: Renter | null, extra: Partial<ChatContext> = {}): ChatContext =>
    ({ listings, accountId: renter?.id ?? null, account: renter?.account ?? null, onSaveAlert, interpret, storage, ...extra });
  return { storage, context };
}
const html = (session: ChatSession, renter: Renter | null) => renderToString(<MemoryRouter>
  <RentalSearchChat session={session} listings={listings} accountId={renter?.id ?? null} account={renter?.account ?? null} headingId="chat" onSaveAlert={async () => undefined} />
</MemoryRouter>);
const cardOf = (session: ChatSession) => session.getView().messages.find(message => message.reply?.kind === 'alert-preview');

describe('two accounts in the same browser', () => {
  it('the second account can’t see or act on the first account’s alert card, even when the first save finishes late', async () => {
    const pending = deferred();
    const onSaveAlert = vi.fn((_preview: AlertPreview) => pending.promise);
    const { context } = browser(onSaveAlert);
    const session = new ChatSession(context(FIRST));

    // The first renter asks for an alert and clicks Save; the save is still on its way.
    await session.send('Notify me if 42 Maple drops');
    const card = cardOf(session)!;
    expect(html(session, FIRST)).toContain('first.renter@example.edu');
    expect(html(session, FIRST)).toContain('>Save alert</button>');
    const firstSave = session.save(card.id);
    expect(session.getView().saves[card.id]).toEqual({ status: 'saving' });
    expect(onSaveAlert).toHaveBeenCalledTimes(1);

    // The second renter signs in on the same browser.
    expect(session.update(context(SECOND))).toBe('reset');
    const seen = html(session, SECOND);
    expect(session.getView()).toEqual({ messages: [], saves: {}, busy: false, generation: 1 });
    expect(seen).toContain(GREETING);
    for (const leaked of ['Sunny apartment', 'first.renter@example.edu', 'Price-drop alert', 'Notify me if 42 Maple drops', 'Saving…']) {
      expect(seen).not.toContain(leaked);
    }

    // Acting on the first renter's card does nothing.
    await session.save(card.id);
    expect(onSaveAlert).toHaveBeenCalledTimes(1);

    // The first renter's save finishes late; the second renter's chat doesn't change.
    pending.resolve();
    await firstSave;
    expect(session.getView()).toEqual({ messages: [], saves: {}, busy: false, generation: 1 });
    expect(html(session, SECOND)).not.toContain('Alert saved');

    // The second renter's own alert works normally, with their own email.
    onSaveAlert.mockImplementation(async () => undefined);
    await session.send('Notify me if 42 Maple drops');
    const own = cardOf(session)!;
    await session.save(own.id);
    expect(onSaveAlert).toHaveBeenLastCalledWith(expect.objectContaining({ email: 'second.renter@example.edu' }));
    expect(session.getView().saves[own.id]).toEqual({ status: 'saved' });
  });

  it('drops a late failed save and a late reply from the previous account', async () => {
    const failing = deferred();
    const reply = deferred<Awaited<ReturnType<SearchInterpreter>>>();
    let slow = false;
    const interpret: SearchInterpreter = (message, ctx) => slow ? reply.promise : interpretLocally(message, ctx);
    const { context } = browser(() => failing.promise, interpret);
    const session = new ChatSession(context(FIRST));
    await session.send('Notify me if 42 Maple drops');
    const save = session.save(cardOf(session)!.id);
    slow = true;
    const answer = session.send('Two bedrooms near College Ave up to $1,200 per bed');

    session.update(context(SECOND));
    failing.reject(new TypeError('Failed to fetch'));
    reply.resolve({ beds: { min: 2, max: 2 }, area: 'College Ave', maxRent: 1200, rentBasis: 'per_bed' });
    await Promise.all([save, answer]);
    expect(session.getView()).toEqual({ messages: [], saves: {}, busy: false, generation: 1 });
  });

  it('signing out clears the conversation, its previews and any stored alert draft', async () => {
    const { context, storage } = browser(async () => undefined);
    storage.setItem(ALERT_DRAFT_KEY, JSON.stringify({ listingId: posted.id, basis: 'total', expires: Date.now() + 60_000 }));
    const session = new ChatSession(context(FIRST));
    await session.send('Notify me if 42 Maple drops');
    await session.save(cardOf(session)!.id);
    expect(session.update(context(null))).toBe('reset');
    expect(session.getView()).toEqual({ messages: [], saves: {}, busy: false, generation: 1 });
    expect(storage.items.has(ALERT_DRAFT_KEY)).toBe(false);
    expect(html(session, null)).not.toContain('Sunny apartment');
  });

  it('can’t save a card that wasn’t made for the account signed in now', async () => {
    const onSaveAlert = vi.fn(async () => undefined);
    const { context } = browser(onSaveAlert);
    const session = new ChatSession(context(null));
    await session.send('Notify me if 42 Maple drops below $1,900 total'); // signed out: no email on the card
    await session.save(cardOf(session)!.id);
    expect(onSaveAlert).not.toHaveBeenCalled();
  });
});

describe('what’s kept for the same renter', () => {
  it('signing in keeps the conversation and finishes the consented alert with the verified email', async () => {
    const { context, storage } = browser(async () => undefined);
    const session = new ChatSession(context(null));
    await session.send('Notify me if 42 Maple drops below $1,900 total');
    expect(storage.items.has(ALERT_DRAFT_KEY)).toBe(true);

    expect(session.update(context(FIRST))).toBe('kept');
    expect(session.recover()).toBe(true);
    const { messages } = session.getView();
    expect(messages[0]).toMatchObject({ role: 'user', text: 'Notify me if 42 Maple drops below $1,900 total' });
    expect(messages[messages.length - 1].reply).toMatchObject({ kind: 'alert-preview', preview: { email: 'first.renter@example.edu', below: 1900, saving: 'saveable' } });
    expect(storage.items.has(ALERT_DRAFT_KEY)).toBe(false);
  });

  it('a renter back from a sign-in link (a new page) gets their consented draft back', async () => {
    const { context, storage } = browser(async () => undefined);
    await new ChatSession(context(null)).send('Notify me if 42 Maple drops below $1,900 total');
    const page = new ChatSession({ ...context(null), storage }); // the link opens RentCheck again, signed out at first
    page.update(context(FIRST));
    expect(page.recover()).toBe(true);
    expect(cardOf(page)?.reply).toMatchObject({ preview: { listing: { id: posted.id }, email: 'first.renter@example.edu', below: 1900 } });
  });

  it('opening a listing and returning to Browse keeps the conversation', async () => {
    const { context } = browser(async () => undefined);
    const session = new ChatSession(context(FIRST));
    await session.send('Notify me if 42 Maple drops');
    await session.save(cardOf(session)!.id);
    const before = session.getView();
    // Pages change and listings reload; the account (and its session) stays the same.
    expect(session.update(context(FIRST, { listings: [...listings] }))).toBe('kept');
    expect(session.update(context({ ...FIRST, account: { ...FIRST.account } }))).toBe('kept');
    expect(session.getView()).toBe(before);
    expect(html(session, FIRST)).toContain('Alert saved. Email delivery isn’t enabled yet.');
  });
});
