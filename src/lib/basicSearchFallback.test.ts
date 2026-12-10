import { afterEach, describe, expect, it, vi } from 'vitest';
import { demoListings } from '../data/demo';
import { EdgeRequestError } from './edge';
import { BASIC_SEARCH_COOLDOWN_MS, BASIC_SEARCH_NOTE, isProviderUnavailable, withBasicSearchFallback } from './rentalSearchApi';
import { marketFixtures } from './rentalSearchFixtures';
import { replyToRenter } from './searchChat';
import type { ChatReply, ChatState } from './searchChat';
import { ChatSession } from './chatSession';
import type { AlertAccount } from './priceAlerts';
import { impliesSeveralPeople } from './searchInterpreter';
import type { ParsedSearch, SearchInterpreter } from './searchInterpreter';
import { interpretLocally } from './searchInterpreter';

/**
 * Basic search: when Gemini itself doesn't answer, the same message is read by the built-in rules. These
 * tests use stub interpreters only; nothing here calls Gemini, Supabase or the network.
 */

const listings = [...demoListings, ...marketFixtures];
const VERIFIED: AlertAccount = { email: 'renter@example.edu', emailVerified: true };

const error = (status: number, code: string) => new EdgeRequestError(status, code);
const abort = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

/** A Gemini stand-in: each call returns the next answer, or throws it if it is an Error. */
function gemini(...answers: Array<ParsedSearch | Error>) {
  const calls: string[] = [];
  const interpret: SearchInterpreter = async message => {
    calls.push(message);
    const next = answers.shift();
    if (!next) throw new Error('unexpected call');
    if (next instanceof Error) throw next;
    return next;
  };
  return { interpret, calls };
}

describe('which failures count as Gemini being unavailable', () => {
  it.each([
    ['the provider errored or returned nothing usable', error(502, 'assistant_unavailable')],
    ['the provider rate-limited the function (429 with assistant_unavailable)', error(429, 'assistant_unavailable')],
    ['the provider took too long (server deadline)', error(504, 'assistant_timeout')],
    ['this client stopped waiting', abort()],
  ])('falls back when %s', (_name, failure) => {
    expect(isProviderUnavailable(failure)).toBe(true);
  });

  it.each([
    ['the session is not signed in', error(401, 'authentication_required')],
    ['the per-user chat limit was reached', error(429, 'assistant_limit')],
    ['the server’s key, model or quota check failed (503 is ambiguous, so it fails closed)', error(503, 'assistant_unavailable')],
    ['the request was refused as invalid', error(400, 'invalid_request')],
    ['the request was too large', error(413, 'request_too_large')],
    ['an error with no code (a gateway or crash)', error(502, undefined as unknown as string)],
    ['an error from the server with a different code at 502', error(502, 'service_error')],
    ['the network failed before reaching the server', new TypeError('Failed to fetch')],
    ['something unexpected', new Error('boom')],
  ])('does not fall back when %s', (_name, failure) => {
    expect(isProviderUnavailable(failure)).toBe(false);
  });
});

/** The chat flow with the fallback in front of a Gemini stand-in, as ChatSession wires it. */
async function converse(messages: string[], remote: SearchInterpreter, state = { until: 0, used: false }, now = () => 0) {
  const interpret = withBasicSearchFallback(remote, state, { now });
  let chat: ChatState = {};
  const replies: ChatReply[] = [];
  for (const message of messages) {
    const turn = await replyToRenter(chat, message, { listings, interpret });
    chat = turn.state;
    replies.push(turn.reply);
  }
  return { chat, replies, last: replies[replies.length - 1], state };
}

describe('basic search after a Gemini availability error', () => {
  it('reads the same message with the rules, against the real listings', async () => {
    const { interpret, calls } = gemini(error(502, 'assistant_unavailable'));
    const { last, state } = await converse(['Two bedrooms near College Ave up to $1,200 per bed'], interpret);
    expect(calls).toHaveLength(1);
    expect(state.used).toBe(true);
    expect(last).toMatchObject({ kind: 'results', criteria: { area: 'College Ave', beds: { min: 2, max: 2 }, budget: { max: 1200, basis: 'per_bed' } } });
    const rules = await replyToRenter({}, 'Two bedrooms near College Ave up to $1,200 per bed', { listings, interpret: interpretLocally });
    expect(last.kind === 'results' && last.matches.map(match => match.listing.id)).toEqual(rules.reply.kind === 'results' ? rules.reply.matches.map(match => match.listing.id) : null);
    if (last.kind === 'results') expect(last.matches.every(match => listings.some(item => item.id === match.listing.id))).toBe(true);
  });

  it('keeps the location, budget and bedroom filters across a failure partway through', async () => {
    const { interpret } = gemini({ area: 'College Ave', maxRent: 1200, rentBasis: 'per_bed' }, error(429, 'assistant_unavailable'));
    const { replies, state } = await converse(['Near College Ave up to $1,200 per bed', 'what about 2 bedrooms?'], interpret);
    expect(replies[0]).toMatchObject({ kind: 'results', criteria: { area: 'College Ave' } });
    expect(replies[1]).toMatchObject({ kind: 'results', criteria: { area: 'College Ave', beds: { min: 2, max: 2 }, budget: { max: 1200, basis: 'per_bed' } } });
    expect(state.used).toBe(true);
  });

  it('keeps a pending budget question and its answer', async () => {
    const { interpret } = gemini({ area: 'College Ave', maxRent: 1200 }, error(502, 'assistant_unavailable'));
    const { replies, chat } = await converse(['College Ave up to $1,200', 'Rent per bed'], interpret);
    expect(replies[0]).toMatchObject({ kind: 'question' });
    expect(replies[1]).toMatchObject({ kind: 'results', criteria: { area: 'College Ave', budget: { max: 1200, basis: 'per_bed' } } });
    expect(chat.pending).toBeUndefined();
  });

  it('asks how many bedrooms when the message only says several people are renting', async () => {
    const { interpret } = gemini(error(502, 'assistant_unavailable'));
    const { replies, chat } = await converse(['My friend and I want a place near College Ave, each around $1,200'], interpret);
    expect(replies[0]).toMatchObject({ kind: 'question', text: 'How many bedrooms do you want?' });
    expect(chat.bedsCheck?.asked).toBe('count');
  });

  it('keeps the area and budget when the bedroom question is answered, in basic mode and after Gemini returns', async () => {
    const message = 'My friend and I want a place near College Ave, each around $1,200';
    // Still in the cooldown: the rules read the answer.
    const basic = await converse([message, 'Yes, two bedrooms.'], gemini(error(502, 'assistant_unavailable')).interpret);
    expect(basic.replies[1]).toMatchObject({ kind: 'results', criteria: { area: 'College Ave', beds: { min: 2, max: 2 } } });
    // Gemini back after the cooldown: it reads the answer, the filters still hold.
    let clock = 0;
    const back = gemini(error(502, 'assistant_unavailable'), { beds: { min: 2, max: 2 }, answer: 'yes' });
    const later = await converse([message], back.interpret, { until: 0, used: false }, () => clock);
    clock = BASIC_SEARCH_COOLDOWN_MS + 1;
    const answered = await replyToRenter(later.chat, 'Yes, two bedrooms.', { listings, interpret: withBasicSearchFallback(back.interpret, later.state, { now: () => clock }) });
    expect(answered.reply).toMatchObject({ kind: 'results', criteria: { area: 'College Ave', beds: { min: 2, max: 2 } } });
  });

  it('does not ask when the bedroom count is stated, or when one person is searching', async () => {
    for (const message of ['Two bedrooms near College Ave, my friend and I, up to $1,200 per bed', 'Near College Ave up to $1,200 per bed', 'a studio near Busch for me and my cat']) {
      const { replies } = await converse([message], gemini(error(502, 'assistant_unavailable')).interpret);
      expect(replies[0].kind).not.toBe('question');
    }
  });

  it('detects several people without a bedroom count', () => {
    expect(impliesSeveralPeople('my friend and I need a place')).toBe(true);
    expect(impliesSeveralPeople('we want to live near Busch')).toBe(true);
    expect(impliesSeveralPeople('$1,200 each')).toBe(true);
    expect(impliesSeveralPeople('2 bedrooms near College Ave')).toBe(false);
  });
});

describe('the cooldown', () => {
  it('skips Gemini for a minute, then tries it again', async () => {
    let clock = 1000;
    const { interpret, calls } = gemini(error(502, 'assistant_unavailable'), { area: 'Busch' });
    const state = { until: 0, used: false };
    const wrapped = withBasicSearchFallback(interpret, state, { now: () => clock });
    const context = { knownAreas: ['Busch', 'College Ave'] };
    expect(await wrapped('near College Ave', context)).toMatchObject({ area: 'College Ave', basic: true });
    clock += BASIC_SEARCH_COOLDOWN_MS - 1;
    expect(await wrapped('near Busch', context)).toMatchObject({ area: 'Busch', basic: true });
    expect(calls).toHaveLength(1);
    clock += 2;
    expect(await wrapped('near Busch', context)).toEqual({ area: 'Busch' });
    expect(calls).toHaveLength(2);
  });

  it('does not start for an error that isn’t Gemini’s', async () => {
    const { interpret, calls } = gemini(error(503, 'assistant_unavailable'), { area: 'Busch' });
    const state = { until: 0, used: false };
    const wrapped = withBasicSearchFallback(interpret, state, { now: () => 0 });
    await expect(wrapped('near Busch', { knownAreas: [] })).rejects.toMatchObject({ status: 503 });
    expect(state).toEqual({ until: 0, used: false });
    expect(await wrapped('near Busch', { knownAreas: [] })).toEqual({ area: 'Busch' });
    expect(calls).toHaveLength(2);
  });
});

describe('in the chat', () => {
  afterEach(() => vi.useRealTimers());
  const session = (interpret: SearchInterpreter, accountId: string | null = 'renter-1') =>
    new ChatSession({ listings, interpret, accountId, account: accountId ? VERIFIED : null, storage: null, sessionStorage: null, features: { aiSearch: true } });
  const texts = (chat: ChatSession) => chat.getView().messages.filter(message => message.role === 'assistant').map(message => message.text);

  it('says basic search was used, then answers with real results', async () => {
    const chat = session(gemini(error(502, 'assistant_unavailable')).interpret);
    await chat.send('Two bedrooms near College Ave up to $1,200 per bed');
    const messages = chat.getView().messages;
    expect(messages.at(-2)).toMatchObject({ role: 'assistant', text: BASIC_SEARCH_NOTE });
    expect(messages.at(-1)!.reply).toMatchObject({ kind: 'results', criteria: { area: 'College Ave' } });
    expect(chat.getView().busy).toBe(false);
  });

  it('adds no note when Gemini answers', async () => {
    const chat = session(gemini({ area: 'College Ave', beds: { min: 2, max: 2 }, maxRent: 1200, rentBasis: 'per_bed' }).interpret);
    await chat.send('Two bedrooms near College Ave up to $1,200 per bed');
    expect(texts(chat)).not.toContain(BASIC_SEARCH_NOTE);
  });

  it('shows the note on every basic message during the cooldown, then returns to Gemini', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
    const stub = gemini(error(502, 'assistant_unavailable'), { area: 'Busch' });
    const chat = session(stub.interpret);
    await chat.send('near College Ave');
    await chat.send('near Busch');
    expect(texts(chat).filter(text => text === BASIC_SEARCH_NOTE)).toHaveLength(2);
    expect(stub.calls).toHaveLength(1);
    vi.setSystemTime(new Date(Date.now() + BASIC_SEARCH_COOLDOWN_MS + 1));
    await chat.send('near Busch');
    expect(stub.calls).toHaveLength(2);
    expect(texts(chat).filter(text => text === BASIC_SEARCH_NOTE)).toHaveLength(2);
  });

  it('forgets the cooldown when the conversation is wiped by signing out', async () => {
    const stub = gemini(error(502, 'assistant_unavailable'), { area: 'Busch' });
    const context = { listings, interpret: stub.interpret, account: VERIFIED, storage: null, sessionStorage: null };
    const chat = new ChatSession({ ...context, accountId: 'renter-1' });
    await chat.send('near College Ave');
    expect(chat.update({ ...context, accountId: null, account: null })).toBe('reset');
    expect(chat.update({ ...context, accountId: 'renter-2' })).toBe('kept');
    await chat.send('near Busch');
    expect(stub.calls).toHaveLength(2);
    expect(texts(chat)).not.toContain(BASIC_SEARCH_NOTE);
  });

  it.each([
    ['an expired or missing sign-in', error(401, 'authentication_required'), 'Sign in again and try once more.'],
    ['the per-user chat limit', error(429, 'assistant_limit'), 'You’ve reached the chat limit. Try again later.'],
    ['a failed server-side key or quota check', error(503, 'assistant_unavailable'), 'Gemini is unavailable right now. Try again in a moment.'],
  ])('shows %s as an error and runs no search', async (_name, failure, text) => {
    const chat = session(gemini(failure).interpret);
    await chat.send('Two bedrooms near College Ave');
    expect(chat.getView().messages.at(-1)).toMatchObject({ role: 'assistant', text });
    expect(chat.getView().messages.at(-1)!.reply).toBeUndefined();
    expect(texts(chat)).not.toContain(BASIC_SEARCH_NOTE);
    // And no cooldown: the next message goes to Gemini again.
    const again = gemini({ area: 'Busch' });
    const next = session(again.interpret);
    await next.send('near Busch');
    expect(again.calls).toHaveLength(1);
  });

  it('never sends an email address to Gemini, as before', async () => {
    const stub = gemini();
    const chat = session(stub.interpret);
    await chat.send('my email is renter@example.edu');
    expect(stub.calls).toEqual([]);
  });
});
