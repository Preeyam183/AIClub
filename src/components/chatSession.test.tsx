import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { demoListings } from '../data/demo';
import { marketFixtures } from '../lib/rentalSearchFixtures';
import { ChatSession } from '../lib/chatSession';
import type { ChatContext } from '../lib/chatSession';
import { ALERT_DRAFT_DISCARDED, ALERT_DRAFT_KEY, ALERT_DRAFT_TTL_MS, bindAlertDraft } from '../lib/priceAlerts';
import type { AlertAccount, AlertPreview } from '../lib/priceAlerts';
import { interpretLocally } from '../lib/searchInterpreter';
import type { SearchInterpreter } from '../lib/searchInterpreter';
import type { Listing } from '../types';
import { GREETING, RentalSearchChat } from './RentalSearchChat';

// A place posted on RentCheck, so its alert can be saved.
const posted: Listing = { ...demoListings.find(item => item.id === 'college-avenue')!, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'Sunny apartment', address: '42 Maple Street', price: 2000, beds: 3 };
const listings = [posted, ...marketFixtures];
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
  <RentalSearchChat session={session} listings={listings} accountId={renter?.id ?? null} account={renter?.account ?? null} headingId="chat" />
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
    const onSaveAlert = vi.fn(async () => undefined);
    const { context, storage } = browser(onSaveAlert);
    const session = new ChatSession(context(null));
    await session.send('Notify me if 42 Maple drops below $1,900 total');
    expect(storage.items.has(ALERT_DRAFT_KEY)).toBe(true);
    await bindAlertDraft(storage, FIRST.account.email!); // the link was asked for from the alert's Sign in button

    expect(session.update(context(FIRST))).toBe('kept');
    expect(session.recover()).toBe(false); // not until the draft is shown to be this account's
    await session.draftChecked();
    expect(session.recover()).toBe(true);
    const { messages } = session.getView();
    expect(messages[0]).toMatchObject({ role: 'user', text: 'Notify me if 42 Maple drops below $1,900 total' });
    expect(messages[messages.length - 1].reply).toMatchObject({ kind: 'alert-preview', preview: { email: 'first.renter@example.edu', below: 1900, saving: 'saveable' } });
    expect(storage.items.has(ALERT_DRAFT_KEY)).toBe(false);
    expect(onSaveAlert).not.toHaveBeenCalled(); // a preview to confirm, never saved on its own
  });

  it('a renter back from a sign-in link (a new page) gets their consented draft back', async () => {
    const onSaveAlert = vi.fn(async () => undefined);
    const { context, storage } = browser(onSaveAlert);
    await new ChatSession(context(null)).send('Notify me if 42 Maple drops below $1,900 total');
    await bindAlertDraft(storage, FIRST.account.email!);
    const page = new ChatSession({ ...context(null), storage }); // the link opens RentCheck again, signed out at first
    page.update(context(FIRST));
    await page.draftChecked();
    expect(page.recover()).toBe(true);
    expect(cardOf(page)?.reply).toMatchObject({ preview: { listing: { id: posted.id }, email: 'first.renter@example.edu', below: 1900 } });
    expect(onSaveAlert).not.toHaveBeenCalled();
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

describe('an alert draft belongs to the email its sign-in link was sent to', () => {
  async function draftFor(email: string | null, message = 'Notify me if 42 Maple drops below $1,900 total') {
    const { context, storage } = browser(async () => undefined);
    const tab = new ChatSession(context(null));
    await tab.send(message);
    if (email) await bindAlertDraft(storage, email);
    return { context, storage, tab };
  }

  it('a different account signing in, in a new page, doesn’t get it, and it’s deleted', async () => {
    const { context, storage } = await draftFor(FIRST.account.email);
    const page = new ChatSession(context(SECOND));
    await page.draftChecked();
    expect(page.recover()).toBe(false);
    expect(storage.items.size).toBe(0);
    expect(html(page, SECOND)).not.toContain('Sunny apartment');
  });

  it('a different account signing in, in the same tab, doesn’t get the alert finished for it', async () => {
    const onSaveAlert = vi.fn(async () => undefined);
    const { context, storage } = browser(onSaveAlert);
    const tab = new ChatSession(context(null));
    await tab.send('Notify me if 42 Maple drops below $1,900 total');
    await bindAlertDraft(storage, FIRST.account.email!);
    expect(tab.update(context(SECOND))).toBe('kept'); // same tab, signed out → signed in
    await tab.draftChecked();
    expect(tab.recover()).toBe(false);
    const { messages } = tab.getView();
    expect(messages[messages.length - 1]).toMatchObject({ role: 'assistant', text: ALERT_DRAFT_DISCARDED });
    expect(messages.some(message => message.reply?.kind === 'alert-preview' && message.reply.preview.email)).toBe(false);
    expect(storage.items.size).toBe(0);
    // Later changes (listings arriving) don't bring it back either.
    tab.update(context(SECOND, { listings: [...listings] }));
    expect(tab.recover()).toBe(false);
    expect(onSaveAlert).not.toHaveBeenCalled();
    // The second renter can still ask for their own.
    await tab.send('Notify me if 42 Maple drops below $1,900 total');
    expect(cardOf(tab) && tab.getView().messages.at(-1)?.reply).toMatchObject({ kind: 'alert-preview', preview: { email: 'second.renter@example.edu' } });
  });

  it('a draft nobody asked a sign-in link for goes to no one', async () => {
    const { context, storage } = await draftFor(null);
    const page = new ChatSession(context(FIRST)); // even the renter who made it, signing in some other way
    await page.draftChecked();
    expect(page.recover()).toBe(false);
    expect(storage.items.size).toBe(0);
  });

  it('signing out after signing in, before the listing loads, deletes it', async () => {
    const { context, storage } = await draftFor(FIRST.account.email);
    const page = new ChatSession(context(FIRST, { listingsStatus: 'loading', listings: [...marketFixtures] }));
    await page.draftChecked();
    expect(page.recover()).toBe(false);
    expect(storage.items.has(ALERT_DRAFT_KEY)).toBe(true); // claimed, waiting for its listing
    expect(page.update(context(null))).toBe('reset');
    expect(storage.items.size).toBe(0);
    page.update(context(FIRST));
    await page.draftChecked();
    expect(page.recover()).toBe(false);
  });

  it('switching accounts before the listing loads deletes it, and the next account gets nothing', async () => {
    const { context, storage } = await draftFor(FIRST.account.email);
    const page = new ChatSession(context(FIRST, { listingsStatus: 'loading', listings: [...marketFixtures] }));
    await page.draftChecked();
    expect(page.update(context(SECOND))).toBe('reset');
    await page.draftChecked();
    expect(page.recover()).toBe(false);
    expect(storage.items.size).toBe(0);
  });

  it('a check still running when the account switches can’t hand the draft to the next account', async () => {
    const { context, storage } = await draftFor(FIRST.account.email);
    const page = new ChatSession(context(FIRST, { listingsStatus: 'loading', listings: [...marketFixtures] }));
    page.update(context(SECOND)); // before FIRST's check finishes
    await page.draftChecked();
    page.update(context(SECOND));
    expect(page.recover()).toBe(false);
    expect(storage.items.size).toBe(0);
  });

  it('waits for the listing to load, then restores it for the right account', async () => {
    const { context } = await draftFor(FIRST.account.email);
    const page = new ChatSession(context(FIRST, { listingsStatus: 'loading', listings: [...marketFixtures] }));
    await page.draftChecked();
    expect(page.recover()).toBe(false);
    page.update(context(FIRST, { listingsStatus: 'ready' }));
    expect(page.recover()).toBe(true);
    expect(cardOf(page)?.reply).toMatchObject({ preview: { email: 'first.renter@example.edu', below: 1900 } });
  });

  it('an expired draft isn’t restored', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.parse('2026-12-08T15:00:00Z'));
      const { context, storage } = await draftFor(FIRST.account.email);
      vi.setSystemTime(Date.now() + ALERT_DRAFT_TTL_MS + 1);
      const page = new ChatSession(context(FIRST));
      await page.draftChecked();
      expect(page.recover()).toBe(false);
      expect(storage.items.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
