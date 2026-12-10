import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { demoListings } from '../data/demo';
import { ChatSession } from '../lib/chatSession';
import type { ChatContext } from '../lib/chatSession';
import type { EmailLinkResult } from '../lib/auth';
import { GOOGLE_UNAVAILABLE } from '../lib/auth';
import { ALERT_DRAFT_DISCARDED, ALERT_DRAFT_EXPIRED, ALERT_DRAFT_KEY, ALERT_DRAFT_TTL_MS, alertLinkSentText, bindAlertDraft, bindAlertDraftForGoogle, GOOGLE_DRAFT_NONCE_KEY, hasWaitingAlertDraft } from '../lib/priceAlerts';
import type { AlertAccount, AlertPreview } from '../lib/priceAlerts';
import { interpretLocally } from '../lib/searchInterpreter';
import type { Listing } from '../types';
import { AuthDialog } from './AuthModal';
import type { AuthServices } from './AuthModal';

/**
 * Sign-up, log-in and Google, and a guest's price-drop alert surviving them. A "browser" is shared
 * localStorage; each "tab" has its own sessionStorage, as in a real browser. An email link opened from
 * the inbox is a new tab; coming back from Google is the same tab.
 */
const posted: Listing = { ...demoListings.find(item => item.id === 'college-avenue')!, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'Sunny apartment', address: '42 Maple Street', price: 2000, beds: 3 };
const listings = [posted];
const REQUEST = 'Notify me if 42 Maple drops below $1,900 total';
type Renter = { id: string; account: AlertAccount };
const JO: Renter = { id: '11111111-1111-4111-8111-111111111111', account: { email: 'jo@example.edu', emailVerified: true } };
const SAM: Renter = { id: '22222222-2222-4222-8222-222222222222', account: { email: 'sam@example.edu', emailVerified: true } };
const GOOGLE_JO: Renter = { id: '33333333-3333-4333-8333-333333333333', account: { email: 'jo.personal@gmail.com', emailVerified: true } };

function memoryStorage() {
  const items = new Map<string, string>();
  return { items, getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value), removeItem: (key: string) => void items.delete(key) };
}

function browser({ linkResult = (email: string): EmailLinkResult => ({ status: 'sent', email }) } = {}) {
  const storage = memoryStorage();
  const requestEmailLink = vi.fn(async (email: string) => linkResult(email));
  const onSaveAlert = vi.fn(async (_preview: AlertPreview) => undefined);
  /** A tab: its own sessionStorage unless it's the same tab coming back (pass `session`). */
  const tab = (renter: Renter | null, session = memoryStorage(), extra: Partial<ChatContext> = {}) => {
    const context = (who: Renter | null, more: Partial<ChatContext> = {}): ChatContext => ({
      listings, accountId: who?.id ?? null, account: who?.account ?? null, interpret: interpretLocally, onSaveAlert, requestEmailLink,
      storage, sessionStorage: session, ...extra, ...more,
    });
    return { chat: new ChatSession(context(renter)), context, session };
  };
  return { storage, requestEmailLink, onSaveAlert, tab };
}
const last = (chat: ChatSession) => chat.getView().messages.at(-1)!;
const previews = (chat: ChatSession) => chat.getView().messages.filter(message => message.reply?.kind === 'alert-preview');

/** A guest asks for an alert and reaches the step where it asks for their email. */
async function guestAtSignIn(b: ReturnType<typeof browser>) {
  const guest = b.tab(null);
  await guest.chat.send(REQUEST);
  expect(last(guest.chat).reply).toMatchObject({ kind: 'alert-preview', preview: { email: null, saving: 'saveable' } });
  expect(last(guest.chat).text).toContain('type your email');
  return guest;
}
/** Signs in on a new page (the email link opens a new tab) and lets the chat finish the alert. */
async function signInNewTab(b: ReturnType<typeof browser>, renter: Renter, session?: ReturnType<typeof memoryStorage>) {
  const page = b.tab(renter, session);
  await page.chat.draftChecked();
  page.chat.recover();
  return page;
}

afterEach(() => { vi.useRealTimers(); });

describe('a guest types their email into the alert flow', () => {
  it('sends a sign-up-or-log-in link, then restores the alert only for that verified account, and saves only on Save', async () => {
    const b = browser();
    const guest = await guestAtSignIn(b);
    await guest.chat.send('sure, it’s Jo@Example.edu');
    expect(b.requestEmailLink).toHaveBeenCalledWith('jo@example.edu');
    expect(last(guest.chat)).toMatchObject({ role: 'assistant', text: alertLinkSentText('jo@example.edu') });
    // Kept in this browser for the hour, tied to the address as a hash, never the address itself.
    const stored = b.storage.items.get(ALERT_DRAFT_KEY)!;
    expect(JSON.parse(stored)).toMatchObject({ listingId: posted.id, basis: 'total', below: 1900, signIn: { digest: expect.any(String) } });
    expect(stored).not.toMatch(/jo|example|@/i);

    const page = await signInNewTab(b, JO);
    expect(previews(page.chat)).toHaveLength(1);
    expect(last(page.chat).reply).toMatchObject({ kind: 'alert-preview', preview: { email: 'jo@example.edu', below: 1900 } });
    expect(b.onSaveAlert).not.toHaveBeenCalled(); // confirmation is the renter's own click
    await page.chat.save(last(page.chat).id);
    expect(b.onSaveAlert).toHaveBeenCalledTimes(1);
    expect(page.chat.getView().saves[last(page.chat).id]).toEqual({ status: 'saved' });
  });

  it('uses the corrected address when the first had a typo', async () => {
    const b = browser();
    const guest = await guestAtSignIn(b);
    await guest.chat.send('jo@exampel.edu');
    await guest.chat.send('oops, jo@example.edu');
    expect(b.requestEmailLink.mock.calls.map(call => call[0])).toEqual(['jo@exampel.edu', 'jo@example.edu']);
    const typo: Renter = { id: '44444444-4444-4444-8444-444444444444', account: { email: 'jo@exampel.edu', emailVerified: true } };
    // The link to the misspelled address no longer brings it back...
    const wrong = await signInNewTab(b, typo);
    expect(previews(wrong.chat)).toHaveLength(0);
    expect(b.storage.items.size).toBe(0);
    // ...and with the corrected one it comes back (a fresh draft from the same conversation).
    const b2 = browser();
    const again = await guestAtSignIn(b2);
    await again.chat.send('jo@exampel.edu');
    await again.chat.send('jo@example.edu');
    expect(previews((await signInNewTab(b2, JO)).chat)).toHaveLength(1);
  });

  it('explains a failed send, keeps the alert waiting, and lets the renter try again', async () => {
    let fail = true;
    const b = browser({ linkResult: email => fail ? { status: 'error', message: 'Too many sign-in emails were requested. Wait a few minutes, then try again.' } : { status: 'sent', email } });
    const guest = await guestAtSignIn(b);
    await guest.chat.send('jo@example.edu');
    expect(last(guest.chat).text).toBe('Too many sign-in emails were requested. Wait a few minutes, then try again. Type your email again, or sign in with Google.');
    expect(guest.chat.getView().busy).toBe(false);
    // Not tied to anyone, so a sign-in elsewhere can't pick it up yet.
    expect(JSON.parse(b.storage.items.get(ALERT_DRAFT_KEY)!).signIn).toBeUndefined();
    fail = false;
    await guest.chat.send('jo@example.edu');
    expect(last(guest.chat).text).toBe(alertLinkSentText('jo@example.edu'));
    expect(previews((await signInNewTab(b, JO)).chat)).toHaveLength(1);
  });

  it('only treats an email as one at the alert’s sign-in step, and only for guests with sign-in connected', async () => {
    const b = browser();
    const guest = b.tab(null);
    await guest.chat.send('my email is jo@example.edu, 2 bedrooms near College Ave'); // no alert waiting
    expect(b.requestEmailLink).not.toHaveBeenCalled();
    // Demo mode: nothing to send the link with, so the alert keeps asking.
    const demo = b.tab(null, undefined, { requestEmailLink: undefined, onSaveAlert: undefined });
    await demo.chat.send(REQUEST);
    await demo.chat.send('jo@example.edu');
    expect(b.requestEmailLink).not.toHaveBeenCalled();
    // An account without a verified email signs in through the dialog instead.
    const unverified = b.tab({ id: SAM.id, account: { email: 'sam@example.edu', emailVerified: false } });
    await unverified.chat.send(REQUEST);
    await unverified.chat.send('sam@example.edu');
    expect(b.requestEmailLink).not.toHaveBeenCalled();
  });

  it('cancelling at the email step drops the alert', async () => {
    const b = browser();
    const guest = await guestAtSignIn(b);
    await guest.chat.send('cancel');
    expect(last(guest.chat).text).toBe('Okay, no alert. What kind of place are you looking for?');
    expect(hasWaitingAlertDraft(b.storage)).toBe(false);
    await guest.chat.send('jo@example.edu');
    expect(b.requestEmailLink).not.toHaveBeenCalled();
  });
});

describe('a guest signs in with Google from the alert', () => {
  it('comes back in the same tab and gets the alert, with the Google account’s verified email', async () => {
    const b = browser();
    const guest = await guestAtSignIn(b);
    expect(await bindAlertDraftForGoogle(b.storage, guest.session)).toBe('bound');
    expect(JSON.parse(b.storage.items.get(ALERT_DRAFT_KEY)!)).toMatchObject({ google: { digest: expect.any(String) } });
    const back = await signInNewTab(b, GOOGLE_JO, guest.session); // same tab after the redirect
    expect(last(back.chat).reply).toMatchObject({ kind: 'alert-preview', preview: { email: 'jo.personal@gmail.com', below: 1900 } });
    expect(guest.session.items.has(GOOGLE_DRAFT_NONCE_KEY)).toBe(false); // used once
    expect(b.onSaveAlert).not.toHaveBeenCalled();
  });

  it('isn’t picked up by a Google sign-in in another tab', async () => {
    const b = browser();
    const guest = await guestAtSignIn(b);
    await bindAlertDraftForGoogle(b.storage, guest.session);
    const otherTab = await signInNewTab(b, GOOGLE_JO); // its own sessionStorage
    expect(previews(otherTab.chat)).toHaveLength(0);
    expect(b.storage.items.size).toBe(0);
  });

  it('cancelled on Google’s page: the alert is still waiting, and email still works', async () => {
    const b = browser();
    const guest = await guestAtSignIn(b);
    await bindAlertDraftForGoogle(b.storage, guest.session);
    // Back from Google without signing in: nothing happens to the draft.
    expect(hasWaitingAlertDraft(b.storage)).toBe(true);
    await bindAlertDraft(b.storage, 'jo@example.edu'); // then they use the dialog's email link instead
    expect(previews((await signInNewTab(b, JO)).chat)).toHaveLength(1);
  });

  it('waits while the Google account’s email isn’t verified', async () => {
    const b = browser();
    const guest = await guestAtSignIn(b);
    await bindAlertDraftForGoogle(b.storage, guest.session);
    const back = await signInNewTab(b, { id: GOOGLE_JO.id, account: { email: 'jo.personal@gmail.com', emailVerified: false } }, guest.session);
    expect(previews(back.chat)).toHaveLength(0);
    expect(hasWaitingAlertDraft(b.storage)).toBe(true);
  });

  it('switching accounts after coming back wipes it for the next account', async () => {
    const b = browser();
    const guest = await guestAtSignIn(b);
    await bindAlertDraftForGoogle(b.storage, guest.session);
    const back = b.tab(GOOGLE_JO, guest.session, { listingsStatus: 'loading', listings: [] }); // listing not loaded yet
    await back.chat.draftChecked();
    expect(back.chat.recover()).toBe(false);
    expect(back.chat.update(back.context(SAM))).toBe('reset');
    await back.chat.draftChecked();
    back.chat.update(back.context(SAM, { listings }));
    expect(back.chat.recover()).toBe(false);
    expect(b.storage.items.size).toBe(0);
  });
});

describe('a sign-in for the wrong account or too late', () => {
  it('a different account signing in gets nothing and is told only if it was waiting in this conversation', async () => {
    const b = browser();
    const guest = await guestAtSignIn(b);
    await guest.chat.send('jo@example.edu');
    expect(guest.chat.update(guest.context(SAM))).toBe('kept'); // Sam signs in on this tab instead
    await guest.chat.draftChecked();
    expect(guest.chat.recover()).toBe(false);
    expect(last(guest.chat).text).toBe(ALERT_DRAFT_DISCARDED);
    expect(b.storage.items.size).toBe(0);
  });

  it('signing in after the hour says the alert expired, opens the chat, and shows no preview', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T15:00:00Z'));
    const b = browser();
    const guest = await guestAtSignIn(b);
    await guest.chat.send('jo@example.edu');
    vi.setSystemTime(new Date(Date.now() + ALERT_DRAFT_TTL_MS + 60_000));
    const page = b.tab(JO);
    await page.chat.draftChecked();
    expect(page.chat.recover()).toBe(false);
    expect(last(page.chat).text).toBe(ALERT_DRAFT_EXPIRED);
    expect(page.chat.needsAttention()).toBe(true);
    expect(previews(page.chat)).toHaveLength(0);
    expect(b.storage.items.size).toBe(0);
    // Someone else signing in later on this browser isn't told anything.
    const b2 = browser();
    await (await guestAtSignIn(b2)).chat.send('jo@example.edu');
    vi.setSystemTime(new Date(Date.now() + ALERT_DRAFT_TTL_MS + 60_000));
    const sam = b2.tab(SAM);
    await sam.chat.draftChecked();
    expect(sam.chat.getView().messages).toHaveLength(0);
    expect(sam.chat.needsAttention()).toBe(false);
  });
});

describe('the sign-in dialog', () => {
  const services: AuthServices = {
    sendLink: async email => ({ status: 'sent', email }),
    googleStatus: async () => 'enabled',
    startGoogle: async () => ({ status: 'redirecting' }),
  };
  const dialog = (props: Partial<Parameters<typeof AuthDialog>[0]> = {}) => renderToString(
    <AuthDialog mode="login" demo={false} services={services} onClose={() => undefined} onDemo={() => undefined} {...props} />);

  it('log in and sign up are separate journeys, each linking to the other', () => {
    const login = dialog({ initial: { google: 'enabled' } });
    expect(login).toContain('Log in to RentCheck.');
    expect(login).toContain('Email me a log-in link');
    // Google's branding guidelines allow only Sign in / Sign up / Continue with Google, with its own logo.
    expect(login).toMatch(/<img src="[^"]*google-g[^"]*" alt="" width="20" height="20"\/>Sign in with Google<\/button>/);
    expect(login).toContain('New to RentCheck? ');
    expect(login).toContain('>Create an account</button>');
    expect(login).not.toContain('type="password"'); // passwordless, like existing accounts
    const signup = dialog({ mode: 'signup', initial: { google: 'enabled' } });
    expect(signup).toContain('Create your RentCheck account.');
    expect(signup).toContain('>Create account');
    expect(signup).toMatch(/<img src="[^"]*google-g[^"]*" alt="" width="20" height="20"\/>Sign up with Google<\/button>/);
    expect(signup).toContain('Already have an account? ');
  });

  it('offers to create an account when log-in finds none', () => {
    const html = dialog({ initial: { email: 'new@example.edu', noAccount: 'new@example.edu' } });
    expect(html).toContain('There’s no RentCheck account for new@example.edu.');
    expect(html).toContain('Create an account with this email');
  });

  it('says where the link went, and that a waiting alert comes back', () => {
    const html = dialog({ mode: 'signup', alertWaiting: true, initial: { sent: 'new@example.edu' } });
    expect(html).toContain('Confirm your email.');
    expect(html).toContain('<strong>new@example.edu</strong>');
    expect(html).toContain('If you already have an account, the link logs you in.');
    expect(html).toContain('Your price-drop alert will be waiting when you’re back. Nothing is saved until you confirm it.');
    expect(dialog({ initial: { sent: 'jo@example.edu' } })).toContain('Check your inbox.');
  });

  it('turns Google off with a reason when the project hasn’t enabled it', () => {
    const html = dialog({ initial: { google: 'disabled' } });
    expect(html).toMatch(/<button type="button" class="button secondary wide google-button" disabled=""><img [^>]*\/>Sign in with Google<\/button>/);
    expect(html).toContain(GOOGLE_UNAVAILABLE);
  });

  it('explains an expired link or cancelled Google sign-in', () => {
    expect(dialog({ problem: 'That sign-in link has expired or was already used. Enter your email to get a new one.' }))
      .toContain('role="alert">That sign-in link has expired or was already used.');
  });

  it('keeps the demo account in demo mode, with no email sent', () => {
    const html = dialog({ demo: true, services: null });
    expect(html).toContain('Continue with demo account');
    expect(html).toContain('No email is sent.');
    expect(html).not.toContain('Google');
  });
});
