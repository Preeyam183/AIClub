import { describe, expect, it } from 'vitest';
import { demoListings } from '../data/demo';
import { marketFixtures } from './rentalSearchFixtures';
import { replyToRenter } from './searchChat';
import type { ChatReply, ChatState } from './searchChat';
import { ALERT_NO_EMAIL, ALERT_NO_EMAIL_OPTIONS, ALERT_OPTIONS } from './priceAlerts';
import type { AlertAccount } from './priceAlerts';
import type { HelpContext } from './chatKnowledge';
import type { Listing } from '../types';
import { EdgeRequestError } from './edge';
import type { SearchInterpreter } from './searchInterpreter';

/**
 * Price-drop alerts started from a listing page: "this apartment" means the open listing, the
 * preview names it by address, and nothing promises an email while email delivery is off.
 */
const posted: Listing = { ...demoListings.find(item => item.id === 'college-avenue')!, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: '2 bedroom apartment', address: '77 Quillen Lane', price: 2000, beds: 1 };
const imported = marketFixtures.find(item => item.id === 'nb-och-66-sicard')!;
const listings = [posted, ...marketFixtures];
const VERIFIED: AlertAccount = { email: 'renter.one@example.edu', emailVerified: true };
const UNVERIFIED: AlertAccount = { email: null, emailVerified: false };
const helpFor = (signedIn: boolean, alertEmails = false): HelpContext => ({ signedIn, demo: false, alertEmails, aiSearch: false });
const ASK = 'Can you notify me if the rent for this apartment drops below $1,800?';

async function converse(messages: string[], { account = VERIFIED, pageListingId = posted.id as string | null, alertEmails = false, savingEnabled = true }: { account?: AlertAccount | null; pageListingId?: string | null; alertEmails?: boolean; savingEnabled?: boolean } = {}) {
  let state: ChatState = {};
  const replies: ChatReply[] = [];
  for (const message of messages) {
    const turn = await replyToRenter(state, message, { listings, account, savingEnabled, pageListingId: pageListingId ?? undefined, help: helpFor(Boolean(account), alertEmails) });
    state = turn.state;
    replies.push(turn.reply);
  }
  return { replies, last: replies[replies.length - 1], state };
}
const previewOf = (reply: ChatReply) => { if (reply.kind !== 'alert-preview') throw new Error(`expected a preview, got ${reply.kind}: ${reply.text}`); return reply.preview; };

describe('an alert asked for on a listing page', () => {
  it('uses the open listing instead of asking for its address', async () => {
    const { last } = await converse([ASK]);
    expect(last.text).not.toMatch(/which listing|address/i);
    expect(previewOf(last)).toMatchObject({ listing: { id: posted.id }, below: 1800, saving: 'saveable', email: VERIFIED.email });
  });

  it.each([
    'Notify me if this place drops below $1,800',
    'let me know if the price of this listing falls under $1,800',
    'Alert me when it goes below $1,800',
  ])('“%s”', async message => {
    const { last } = await converse([message]);
    expect(previewOf(last)).toMatchObject({ listing: { id: posted.id }, below: 1800 });
  });

  it('still asks which listing when no page is open and nothing was shown', async () => {
    const { last } = await converse([ASK], { pageListingId: null });
    expect(last).toMatchObject({ kind: 'question' });
    expect(last.text).toMatch(/Which listing should I watch\?/);
  });

  it('prefers an address the renter names over the open page', async () => {
    const { last } = await converse(['Notify me if 77 Quillen Lane drops below $1,800'], { pageListingId: imported.id });
    expect(previewOf(last).listing.id).toBe(posted.id);
  });

  it('remembers the listing just discussed when there is no open page', async () => {
    const { last } = await converse(['Is 77 Quillen Lane furnished?', ASK], { pageListingId: null });
    expect(previewOf(last).listing.id).toBe(posted.id);
  });
});

describe('safeguards stay in place', () => {
  it('only previews: nothing is saved by asking, and the card still needs the save button', async () => {
    const { last } = await converse([ASK]);
    expect(last.text).not.toMatch(/Alert saved/);
    expect(last.text).toMatch(/It isn’t saved yet/);
  });

  it('asks a signed-out renter to confirm their email first', async () => {
    const { last } = await converse([ASK], { account: null });
    expect(previewOf(last)).toMatchObject({ listing: { id: posted.id }, email: null });
    expect(last.text).toMatch(/type your email/);
  });

  it('asks an account without a verified email to sign in with one', async () => {
    const { last } = await converse([ASK], { account: UNVERIFIED });
    expect(previewOf(last).email).toBeNull();
    expect(last.text).toMatch(/verified email address/);
  });

  it('declines to watch an imported listing page', async () => {
    const { last } = await converse([ASK], { pageListingId: imported.id });
    expect(last.kind).toBe('help');
    expect(last.text).toMatch(/can’t watch/);
    expect(last.text).toMatch(/only track rent changes for places posted on RentCheck/);
  });

  it('rejects impossible thresholds on the open listing', async () => {
    const { last } = await converse(['Notify me if this apartment drops below $50']);
    expect(last.kind).toBe('question');
    expect(last.text).toMatch(/What price should I watch for\?/);
  });

  it('refuses a threshold already above today’s price without saving anything', async () => {
    const { last } = await converse(['Notify me if this apartment drops below $5,000']);
    expect(last.kind).toBe('question');
    expect(last.text).toMatch(/already listed at/);
  });
});

describe('email delivery disclosure', () => {
  it('says so in the preview, and never says “email me” or promises an email', async () => {
    const { last } = await converse([ASK]);
    expect(last.text).toContain(ALERT_NO_EMAIL);
    expect(previewOf(last).emails).toBe(false);
    expect(last.text).not.toMatch(/we’ll email you|email you if/i);
  });

  it('asks for consent without offering an email when delivery is off', async () => {
    const { last } = await converse(['I’d consider 77 Quillen Lane if the rent drops']);
    expect(last).toMatchObject({ kind: 'question', options: ALERT_NO_EMAIL_OPTIONS });
    expect(last.text).toMatch(/Email delivery isn’t switched on yet, so you won’t be emailed automatically/);
  });

  it('accepts the consent answer and then previews, still unsaved', async () => {
    const { last } = await converse(['I’d consider 77 Quillen Lane if the rent drops', 'Yes, set the alert']);
    expect(previewOf(last).listing.id).toBe(posted.id);
    expect(last.text).toContain(ALERT_NO_EMAIL);
  });

  it('keeps the original email wording only when emails are really sent', async () => {
    const asked = await converse(['I’d consider 77 Quillen Lane if the rent drops'], { alertEmails: true });
    expect(asked.last).toMatchObject({ kind: 'question', options: ALERT_OPTIONS });
    const preview = await converse([ASK], { alertEmails: true });
    expect(previewOf(preview.last).emails).toBe(true);
    expect(preview.last.text).not.toContain(ALERT_NO_EMAIL);
  });
});

/**
 * Live defect: on a property page, "Can you notify me if the rent for this apartment drops below $1,800?" answered
 * "Gemini is unavailable". Recognised alert requests and their confirmation steps are read by rules, so no Gemini
 * failure, of any kind, can interrupt them.
 */
describe('alerts do not depend on Gemini', () => {
  const failures: [string, () => Error][] = [
    ['502 assistant_unavailable (provider error)', () => new EdgeRequestError(502, 'assistant_unavailable')],
    ['503 assistant_unavailable (server key or quota)', () => new EdgeRequestError(503, 'assistant_unavailable')],
    ['429 assistant_limit', () => new EdgeRequestError(429, 'assistant_limit')],
    ['401 expired session', () => new EdgeRequestError(401, 'authentication_required')],
    ['network failure', () => new TypeError('Failed to fetch')],
  ];
  async function offline(error: Error, messages: string[], opts: { account?: AlertAccount | null; alertEmails?: boolean } = {}) {
    let calls = 0;
    const interpret: SearchInterpreter = async () => { calls++; throw error; };
    let state: ChatState = {};
    const replies: ChatReply[] = [];
    for (const message of messages) {
      const turn = await replyToRenter(state, message, { listings, account: opts.account === undefined ? VERIFIED : opts.account, savingEnabled: true, pageListingId: posted.id, help: helpFor(true, opts.alertEmails), interpret });
      state = turn.state;
      replies.push(turn.reply);
    }
    return { replies, calls };
  }

  it.each(failures)('the live request gets its preview when Gemini fails with %s', async (_name, error) => {
    const { replies, calls } = await offline(error(), [ASK]);
    expect(calls).toBe(0);
    expect(previewOf(replies[0])).toMatchObject({ listing: { id: posted.id }, below: 1800, saving: 'saveable' });
    expect(replies[0].text).toMatch(/isn’t saved yet/);
  });

  it.each(failures)('the confirmation step still works when Gemini fails with %s', async (_name, error) => {
    const { replies, calls } = await offline(error(), ['I’d consider this apartment if the rent drops', 'Yes, set the alert']);
    expect(replies[0]).toMatchObject({ kind: 'question', options: ALERT_NO_EMAIL_OPTIONS });
    expect(previewOf(replies[1]).listing.id).toBe(posted.id);
    expect(calls).toBe(0);
  });

  it('declining works without Gemini, and so do typed “yes” and the other option labels', async () => {
    const no = await offline(new EdgeRequestError(503, 'assistant_unavailable'), ['I’d consider this apartment if the rent drops', 'No thanks']);
    expect(no.replies[1].text).toMatch(/no alert/i);
    const yes = await offline(new EdgeRequestError(503, 'assistant_unavailable'), ['I’d consider this apartment if the rent drops', 'yes']);
    expect(previewOf(yes.replies[1]).listing.id).toBe(posted.id);
  });

  it('an alert answer the rules read, such as a price, finishes without Gemini', async () => {
    const { replies } = await offline(new EdgeRequestError(503, 'assistant_unavailable'), ['Notify me if this apartment drops below $5,000', '$1,700']);
    expect(replies[0].kind).toBe('question');
    expect(previewOf(replies[1])).toMatchObject({ below: 1700 });
  });

  it('keeps asking for sign-in before saving when Gemini is down', async () => {
    const { replies } = await offline(new EdgeRequestError(503, 'assistant_unavailable'), [ASK], { account: null });
    expect(previewOf(replies[0]).email).toBeNull();
    expect(replies[0].text).toMatch(/type your email/);
  });

  it('still reports a Gemini failure for ordinary searches, which do need it', async () => {
    const error = new EdgeRequestError(503, 'assistant_unavailable');
    await expect(offline(error, ['Two bedrooms near College Ave under $1,500'])).rejects.toBe(error);
  });
});
