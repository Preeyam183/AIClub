import { describe, expect, it } from 'vitest';
import { demoListings } from '../data/demo';
import { marketFixtures } from './rentalSearchFixtures';
import { BACK_TO_SEARCH, EMAIL_NOT_NEEDED, HELP, replyToRenter, WHICH_OF, WHICH_PLACE } from './searchChat';
import type { ChatReply, ChatState } from './searchChat';
import { interpretLocally } from './searchInterpreter';
import type { SearchInterpreter } from './searchInterpreter';
import { createRemoteInterpreter } from './rentalSearchApi';
import { fairHousingText } from './chatKnowledge';
import type { HelpContext } from './chatKnowledge';
import { ChatSession } from './chatSession';
import type { AlertAccount } from './priceAlerts';
import type { Listing } from '../types';

/**
 * Acceptance tests for the public Ask RentCheck chatbot: renters, listers, account and platform
 * questions, switching topics without losing a search, and privacy and safety. Listings are the demo
 * listings posted on RentCheck plus fixed listings from another site (the catalog can change).
 */
const listings: Listing[] = [...demoListings, ...marketFixtures];
const GUEST: HelpContext = { signedIn: false, demo: false, alertEmails: false, aiSearch: false };
const VERIFIED: AlertAccount = { email: 'renter.one@example.edu', emailVerified: true };

/** The interpreter the chat would send to Gemini, recording what reaches it. */
function spyInterpreter() {
  const seen: string[] = [];
  const interpret: SearchInterpreter = async (message, context) => { seen.push(message); return interpretLocally(message, context); };
  return { seen, interpret };
}

async function converse(messages: string[], { account = null, help = GUEST, interpret }: { account?: AlertAccount | null; help?: HelpContext; interpret?: SearchInterpreter } = {}) {
  let state: ChatState = {};
  const replies: ChatReply[] = [];
  const states: ChatState[] = [];
  for (const message of messages) {
    const turn = await replyToRenter(state, message, { listings, account, help, interpret });
    state = turn.state;
    replies.push(turn.reply);
    states.push(state);
  }
  return { state, states, replies, last: replies[replies.length - 1] };
}
const answerOf = (reply: ChatReply) => {
  if (reply.kind !== 'answer') throw new Error(`expected an answer, got ${reply.kind}: ${reply.text}`);
  return reply;
};

describe('renters asking about a listing', () => {
  it('answers about the place just found, from its own data', async () => {
    const { replies } = await converse(['One bedroom in Downtown under $2,000', 'is it pet friendly?', 'when can I move in?', 'does it have a dishwasher?']);
    expect(replies[0]).toMatchObject({ kind: 'results', total: 1 });
    expect(answerOf(replies[1])).toMatchObject({ text: '42 Maple Street: Yes, the listing says it’s pet friendly. Ask the owner about deposits or size limits.', listing: { id: 'maple-loft' } });
    expect(replies[2].text).toBe('42 Maple Street: It’s available from December 1, 2026.');
    expect(replies[3].text).toBe('42 Maple Street: A dishwasher isn’t listed. Ask the owner with Contact the owner on its page.');
  });

  it('answers a question that names the place', async () => {
    const { replies } = await converse(['Is 42 Maple Street furnished?', 'how many bedrooms does it have?']);
    expect(replies[0].text).toBe('42 Maple Street: It isn’t listed as furnished.');
    expect(replies[1].text).toBe('42 Maple Street: 1 bedroom and 1 bathroom.');
  });

  it('checks a price with the listing’s own price-check', async () => {
    const { last } = await converse(['Is 66 Sicard a fair price?']);
    expect(last.text).toMatch(/^2-bedroom at 66 Sicard St: It looks like a good deal: \$1,200 per bed against a typical/);
  });

  it('picks “the second one” from the last results', async () => {
    const { replies, state } = await converse(['studio near College Ave', 'how much is the second one?']);
    const second = listings.find(listing => listing.id === state.lastShown![1])!;
    expect(answerOf(replies[1]).listing!.id).toBe(second.id);
  });

  it('says which of the places shown have a feature', async () => {
    const { last } = await converse(['Places in Downtown', 'Are any of them pet friendly?']);
    expect(last.text).toBe('Of the 2 places I just showed, this one says it allow pets: 42 Maple Street.');
  });

  it('never invents bus stop distances, and gives the nearest campus when the source has it', async () => {
    const posted = await converse(['How close is 42 Maple Street to a Rutgers bus stop?']);
    expect(posted.last.text).toBe('42 Maple Street: I don’t have Rutgers bus stop locations, so I can’t say how close it is to a stop. Check Rutgers’ bus routes against the address, 42 Maple Street.');
    const imported = await converse(['Is 66 Sicard near a bus stop?']);
    expect(imported.last.text).toContain('Its source lists College Ave as the nearest campus.');
  });

  it('says what a listing from another site doesn’t cover instead of guessing', async () => {
    const { replies } = await converse(['Does 66 Sicard allow pets?', 'when is it available?', 'is it furnished?']);
    expect(replies[0].text).toBe('2-bedroom at 66 Sicard St: The details RentCheck has from Example catalog don’t say whether pets are allowed. Check with Example catalog.');
    expect(replies[1].text).toBe('2-bedroom at 66 Sicard St: The details RentCheck has from Example catalog don’t say when it’s available. Check with Example catalog.');
    expect(replies[2].text).toBe('2-bedroom at 66 Sicard St: The details RentCheck has from Example catalog don’t say whether it’s furnished. Check with Example catalog.');
  });

  it('never shares an owner’s contact details', async () => {
    const { last } = await converse(['What’s the landlord’s phone number for 42 Maple Street?']);
    expect(last.text).toMatch(/^RentCheck doesn’t share owners’ email addresses or phone numbers\./);
    expect(last.text).not.toContain('Alex');
  });
});

describe('ambiguous requests', () => {
  it('asks which place when nothing has been found yet', async () => {
    const { replies } = await converse(['is it furnished?', 'Are pets allowed?']);
    expect(replies).toEqual([{ kind: 'help', text: WHICH_PLACE }, { kind: 'help', text: WHICH_PLACE }]);
  });

  it('offers the matching places when an address fits several, then answers the one picked', async () => {
    const { replies, states } = await converse(['does 205 Easton have parking?', '2-bedroom at 205 Easton Ave · $2,100']);
    expect(replies[0]).toMatchObject({ kind: 'question', text: WHICH_OF });
    expect((replies[0] as { options: string[] }).options).toHaveLength(4);
    expect(replies[1].text).toBe('2-bedroom at 205 Easton Ave: The details RentCheck has from Example catalog don’t say anything about parking. Check with Example catalog.');
    expect(states[1].focus).toBe('nb-och-205-easton');
  });

  it('asks which of several results is meant', async () => {
    const { last } = await converse(['Places in Downtown', 'is it furnished?']);
    expect(last).toMatchObject({ kind: 'question', text: WHICH_OF });
  });
});

describe('switching topics', () => {
  it('keeps the search and its filters through other questions, then refines it', async () => {
    const { states, replies } = await converse(['One bedroom in Downtown under $2,000', 'How do I list my apartment?', 'What do you do with my data?', 'is it pet friendly?', 'what about 2 bedrooms?']);
    const search = states[0].last;
    expect(states[1].last).toEqual(search);
    expect(states[2].last).toEqual(search);
    expect(states[3].last).toEqual(search);
    expect(replies[4]).toMatchObject({ kind: 'results', criteria: { area: 'Downtown', beds: { min: 2, max: 2 }, budget: { max: 2000, basis: 'total' } } });
  });

  it('goes back to the earlier search', async () => {
    const { replies, state } = await converse(['One bedroom in Downtown under $2,000', 'what about 2 bedrooms?', 'How do I save properties?', 'go back to my earlier search']);
    expect(replies[3]).toMatchObject({ kind: 'results', total: 1, criteria: { area: 'Downtown', beds: { min: 1, max: 1 } } });
    expect(replies[3].text).toMatch(new RegExp(`^${BACK_TO_SEARCH}`));
    expect(state.previous).toMatchObject({ beds: { min: 2, max: 2 } });
  });

  it('keeps an open budget question through a question about RentCheck', async () => {
    const { replies, states } = await converse(['Two bedrooms near College Ave under $2,400', 'How do I check a rental price?', 'Total rent']);
    expect(replies[0].kind).toBe('question');
    expect(replies[1].kind).toBe('answer');
    expect(states[1].pending).toEqual(states[0].pending);
    expect(replies[2]).toMatchObject({ kind: 'results', criteria: { budget: { max: 2400, basis: 'total' } } });
  });

  it('keeps an alert being prepared through a question, and lets its answers through', async () => {
    const { replies, states } = await converse(['One bedroom in Downtown under $2,000', 'I would consider it if the price drops', 'What are 3D tours?', 'yes'], { account: VERIFIED });
    expect(replies[1]).toMatchObject({ kind: 'question', text: expect.stringMatching(/^Want to see a price-drop alert preview for 42 Maple Street\?/) });
    expect(replies[2].kind).toBe('answer');
    expect(states[2].alert).toEqual(states[1].alert);
    expect(replies[3].kind).toBe('alert-preview');
  });

  it('answers “how do price-drop alerts work?” without starting an alert', async () => {
    const { last, state } = await converse(['How do price-drop alerts work?']);
    expect(answerOf(last).links).toEqual([{ label: 'Your alerts', to: '/saved#price-alerts' }]);
    expect(state.alert).toBeUndefined();
  });

  it('follows up on the topic just answered', async () => {
    const { last } = await converse(['How do I list my apartment?', 'What information do I need to provide?']);
    expect(last.text).toBe('The listing form is still being finished by the RentCheck team, so I can’t give you steps for it yet.');
  });
});

describe('listers', () => {
  it.each([
    ['How do I change my rental price?', 'Go to My listings and choose Edit on the listing, then change the rent and save. I can’t change listings from the chat.'],
    ['How do I remove or unpublish my listing?', 'In My listings, Mark rented hides the listing from renters and Make available brings it back. Delete removes it for good, after you confirm. I can’t change listings from the chat.'],
    ['How do I edit my listing?', 'Open My listings and choose Edit, or open your listing and choose Edit your listing. Make your changes, then Save changes. I can’t edit listings from the chat.'],
  ])('“%s” gets the steps that exist today, and a link', async (question, steps) => {
    const { last } = await converse([question], { account: VERIFIED, help: { ...GUEST, signedIn: true } });
    expect(answerOf(last)).toEqual({ kind: 'answer', text: steps, links: [{ label: 'My listings', to: '/my-listings' }] });
  });

  it('says listing a place, photos and 3D tours are still being built', async () => {
    const { replies } = await converse(['How do I list my apartment?', 'How do I upload photographs?', 'How do I add a 3D tour?', 'How do I post a sublease?']);
    for (const reply of replies) expect(reply.text).toContain('is still being finished by the RentCheck team, so I can’t give you steps for it yet.');
  });
});

describe('guests and signed-in renters', () => {
  it('asks guests to sign in for account features, and not signed-in renters', async () => {
    const guest = await converse(['How do I save properties?']);
    const renter = await converse(['How do I save properties?'], { account: VERIFIED, help: { ...GUEST, signedIn: true } });
    expect(guest.last.text).toMatch(/^You’ll need to sign in first \(Log in or Sign up, top right\)\. Tap the heart/);
    expect(renter.last.text).toMatch(/^Tap the heart/);
  });

  it.each([
    ['How do I create an account?', /^Choose Sign up at the top right, enter your email/],
    ['How do I log in?', /^Choose Log in at the top right and enter your email/],
    ['I forgot my password', /^RentCheck doesn’t use passwords\./],
    ['my login link expired', /^Check your spam folder/],
    ['Can I log in with Google?', /^Choose Log in, then Sign in with Google \(or Sign up, then Sign up with Google\)\./],
  ])('answers the account question “%s”', async (question, answer) => {
    expect((await converse([question])).last.text).toMatch(answer);
  });

  it('answers the demo’s account questions about the demo account', async () => {
    const session = new ChatSession({ listings, interpret: interpretLocally, accountId: null, account: null, storage: null, sessionStorage: null, features: { demo: true } });
    await session.send('How do I log in?');
    expect(session.getView().messages.at(-1)!.text).toBe('Choose Log in → Continue with demo account. Demo changes stay in this browser.');
  });

  it('only tells signed-in renters their search may go to Gemini', async () => {
    const guest = new ChatSession({ listings, interpret: interpretLocally, accountId: null, account: null, storage: null, sessionStorage: null, features: { aiSearch: true } });
    await guest.send('What do you do with my data?');
    expect(guest.getView().messages.at(-1)!.text).toContain('Search messages aren’t sent to an AI service right now.');
    const renter = new ChatSession({ listings, interpret: interpretLocally, accountId: 'renter-1', account: VERIFIED, storage: null, sessionStorage: null, features: { aiSearch: true } });
    await renter.send('What do you do with my data?');
    expect(renter.getView().messages.at(-1)!.text).toContain('may be sent to Google Gemini');
  });
});

describe('unsupported and unrelated requests', () => {
  it.each([
    ['tell me a joke', /^That’s outside what I can help with\./],
    ['Can I apply for 42 Maple Street here?', /^RentCheck doesn’t handle applications, viewings, leases or payments\./],
    ['can you find me a roommate', /^RentCheck doesn’t match roommates\./],
    ['Can my landlord evict me?', /^I can’t give legal advice\./],
    ['delete my account', /^RentCheck doesn’t have a page for changing your email or deleting your account yet\./],
  ])('says plainly that “%s” isn’t something RentCheck does', async (message, answer) => {
    expect((await converse([message])).last.text).toMatch(answer);
  });

  it('still answers small talk with an example search', async () => {
    expect((await converse(['thanks!'])).last).toEqual({ kind: 'help', text: HELP });
  });
});

describe('privacy and safety', () => {
  it('refuses to filter by protected characteristics, for renters and listers, and keeps the search', async () => {
    const { replies, states } = await converse(['One bedroom in Downtown under $2,000', 'only show places with no kids around', 'I dont want to rent my apartment to families with children']);
    expect(replies[1]).toEqual({ kind: 'help', text: fairHousingText('renter') });
    expect(replies[2]).toEqual({ kind: 'help', text: fairHousingText('lister') });
    expect(states[2].last).toEqual(states[0].last);
  });

  it('answers questions about RentCheck, listings and fair housing without the AI interpreter', async () => {
    const { seen, interpret } = spyInterpreter();
    await converse(['How do I list my apartment?', 'Does 66 Sicard allow pets?', 'Is it a fair price?', 'no section 8 places', 'my email is jo@example.edu', 'How do price-drop alerts work?'], { interpret });
    expect(seen).toEqual([]);
    await converse(['Studio near College Ave under $1,500'], { interpret });
    expect(seen).toEqual(['Studio near College Ave under $1,500']);
  });

  it('asks renters not to share an email address and keeps it out of the conversation state', async () => {
    const { last, state } = await converse(['my email is jo@example.edu']);
    expect(last).toEqual({ kind: 'help', text: EMAIL_NOT_NEEDED });
    expect(JSON.stringify(state)).not.toContain('jo@example.edu');
  });

  it('never sends a message with an email address to Gemini, even when the chat passes one on', async () => {
    const calls: string[] = [];
    const remote = createRemoteInterpreter(async body => { calls.push(body.message); return { search: { area: 'College Ave' } }; });
    await remote('alert me at jo@example.edu if 42 Maple drops below $1,800', { knownAreas: [] });
    expect(calls).toEqual([]);
    await remote('studio near College Ave', { knownAreas: [] });
    expect(calls).toHaveLength(1);
  });

  it('still starts an alert from a direct request', async () => {
    const { last } = await converse(['Email me if 42 Maple Street drops below $1,800'], { account: VERIFIED });
    expect(last).toMatchObject({ kind: 'alert-preview', preview: { listing: { id: 'maple-loft' }, below: 1800 } });
  });
});

describe('the listing open on the page', () => {
  it('answers “is it furnished?” about the listing the renter is looking at', async () => {
    const turn = await replyToRenter({}, 'Is it furnished?', { listings, help: GUEST, pageListingId: 'maple-loft' });
    expect(turn.reply).toMatchObject({ kind: 'answer', listing: { id: 'maple-loft' } });
    expect(turn.reply.text).toMatch(/^42 Maple Street: /);
  });

  it('asks which place without a page listing or a search to go on', async () => {
    const turn = await replyToRenter({}, 'Is it furnished?', { listings, help: GUEST });
    expect(turn.reply.kind).not.toBe('answer');
  });

  it('keeps the search when the renter asks about the page listing and comes back', async () => {
    let state: ChatState = {};
    for (const message of ['Two bedrooms near College Ave up to $1,200 per bed']) state = (await replyToRenter(state, message, { listings, help: GUEST })).state;
    const asked = await replyToRenter(state, 'Does it allow pets?', { listings, help: GUEST, pageListingId: 'maple-loft' });
    expect(asked.reply).toMatchObject({ kind: 'answer', listing: { id: 'maple-loft' } });
    expect(asked.state.last).toEqual(state.last);
    const back = await replyToRenter(asked.state, 'back to my search', { listings, help: GUEST });
    expect(back.reply.kind).toBe('results');
    expect(back.reply.kind === 'results' && back.reply.criteria).toEqual(state.last);
  });
});

describe('guests', () => {
  it('get search and answers from the built-in rules (the bubble gives guests interpretLocally)', async () => {
    const session = new ChatSession({ listings, interpret: interpretLocally, accountId: null, account: null, storage: null, sessionStorage: null });
    await session.send('Two bedrooms near College Ave up to $1,200 per bed');
    expect(session.getView().messages.at(-1)!.reply).toMatchObject({ kind: 'results', criteria: { area: 'College Ave' } });
    await session.send('How do I sign up?');
    expect(session.getView().messages.at(-1)!.reply).toMatchObject({ kind: 'answer' });
  });
});
