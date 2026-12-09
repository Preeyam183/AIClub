import { describe, expect, it, vi } from 'vitest';
import { demoListings } from '../data/demo';
import { marketFixtures } from './rentalSearchFixtures';
import { listingName, searchListings } from './rentalSearch';
import { createRemoteInterpreter, RENTAL_SEARCH_TIMEOUT_MS, sanitizeParsedSearch } from './rentalSearchApi';
import { BEDS_COUNT_QUESTION, NO_MATCH_FOLLOW_UP, replyToRenter } from './searchChat';
import type { ChatReply, ChatState } from './searchChat';
import type { SearchInterpreter } from './searchInterpreter';
import type { Listing } from '../types';

const listings: Listing[] = [...demoListings, ...marketFixtures];
const ORIGIN = 'http://assistant.test';
type Sent = { url: string; body: { message: string; context: Record<string, unknown> } };

/** A fake assistant service: each call returns the next scripted Gemini interpretation (or Response). */
function mockService(...answers: (object | Response | Error)[]) {
  const sent: Sent[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    const answer = answers[sent.length - 1];
    if (answer instanceof Error) throw answer;
    if (answer instanceof Response) return answer;
    return new Response(JSON.stringify({ search: answer }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof globalThis.fetch;
  return { sent, interpret: createRemoteInterpreter({ origin: ORIGIN, fetch }) };
}

async function converse(interpret: SearchInterpreter, ...messages: string[]) {
  let state: ChatState = {};
  const replies: ChatReply[] = [];
  for (const message of messages) {
    const turn = await replyToRenter(state, message, { listings, interpret });
    state = turn.state;
    replies.push(turn.reply);
  }
  return { state, replies };
}
const ids = (reply: ChatReply) => reply.kind === 'results' ? reply.matches.map(match => match.listing.id).sort() : [];

describe('Ask RentCheck with Gemini (mocked)', () => {
  it('“lowest price” after a one-bedroom search shows the cheapest match from that search', async () => {
    const { sent, interpret } = mockService(
      { area: 'College Ave', beds: { min: 1, max: 1 }, maxRent: 2000 },
      { show: 'cheapest', refine: true },
    );
    const { replies } = await converse(interpret, 'One bedroom near College Ave under $2,000', 'lowest price');
    const [search, cheapest] = replies;
    if (search.kind !== 'results' || cheapest.kind !== 'results') throw new Error('expected results');
    expect(search.criteria).toEqual({ area: 'College Ave', beds: { min: 1, max: 1 }, budget: { max: 2000, basis: 'total' } });
    expect(search.total).toBeGreaterThan(1);

    const all = searchListings(listings, search.criteria).matches;
    const lowest = Math.min(...all.map(match => match.price.monthly!));
    expect(cheapest.criteria).toEqual(search.criteria);
    expect(cheapest.matches).toHaveLength(1);
    expect(cheapest.matches[0].listing.beds).toBe(1);
    expect(cheapest.matches[0].price.monthly).toBe(lowest);
    expect(cheapest.total).toBe(search.total);
    expect(cheapest.text).toBe(`The lowest price among the ${search.total} listings matching 1 bedroom near College Ave, up to $2,000 total rent is ${listingName(cheapest.matches[0].listing)}.`);

    // Gemini gets only the latest message and the minimal context.
    expect(sent[0].url).toBe(`${ORIGIN}/api/v1/rental-search`);
    expect(sent[0].body).toEqual({ message: 'One bedroom near College Ave under $2,000', context: {} });
    expect(sent[1].body).toEqual({ message: 'lowest price', context: { filters: search.criteria, lastSearchHadMatches: true } });
  });

  it('“Actually, make it three bedrooms” changes the bedrooms and keeps the location and budget', async () => {
    const { sent, interpret } = mockService(
      { area: 'College Ave', beds: { min: 2, max: 2 }, maxRent: 1200, rentBasis: 'per_bed' },
      { beds: { min: 3, max: 3 }, refine: true },
    );
    const { replies } = await converse(interpret, 'Two bedrooms near College Ave up to $1,200 per bed', 'Actually, make it three bedrooms');
    expect(ids(replies[0])).toEqual(['nb-acom-10-landing-2br', 'nb-och-130-easton-2br', 'nb-och-205-easton', 'nb-och-66-sicard']);
    expect(replies[1]).toMatchObject({ kind: 'results', criteria: { area: 'College Ave', beds: { min: 3, max: 3 }, budget: { max: 1200, basis: 'per_bed' } } });
    expect(ids(replies[1])).toEqual(['nb-och-130-easton-3br']);
    expect(sent[1].body.context.filters).toEqual({ area: 'College Ave', beds: { min: 2, max: 2 }, budget: { max: 1200, basis: 'per_bed' } });
  });

  it('“No” after zero matches gets a short clarification and keeps the search', async () => {
    const { sent, interpret } = mockService(
      { area: 'Seattle', beds: { min: 0, max: 0 }, maxRent: 900 },
      { answer: 'no' },
    );
    const { replies, state } = await converse(interpret, 'Studio in Seattle under $900', 'No');
    expect(replies[0]).toMatchObject({ kind: 'results', total: 0 });
    expect(replies[1]).toEqual({ kind: 'question', text: NO_MATCH_FOLLOW_UP, options: [] });
    expect(NO_MATCH_FOLLOW_UP.length).toBeLessThan(80);
    expect(sent[1].body.context.lastSearchHadMatches).toBe(false);
    expect(state.last).toMatchObject({ area: 'Seattle', beds: { min: 0, max: 0 } });
  });

  it('asks Gemini with the pending budget question and keeps filters when it answers', async () => {
    const { sent, interpret } = mockService(
      { area: 'College Ave', beds: { min: 2, max: 2 }, maxRent: 1200 },
      { rentBasis: 'per_bed' },
    );
    const { replies } = await converse(interpret, 'Two bedrooms near College Ave up to $1,200', 'per bed please');
    expect(replies[0].text).toBe('Total rent or rent per bed?');
    expect(sent[1].body.context).toEqual({
      filters: { area: 'College Ave', beds: { min: 2, max: 2 } },
      pendingQuestion: { kind: 'basis', text: 'Total rent or rent per bed?', maxRent: 1200 },
    });
    expect(ids(replies[1])).toEqual(['nb-acom-10-landing-2br', 'nb-och-130-easton-2br', 'nb-och-205-easton', 'nb-och-66-sicard']);
  });

  it('maps Gemini’s place names onto the listing data and drops “near Rutgers”', async () => {
    const { interpret } = mockService({ area: 'College Avenue campus', roomsOnly: true, maxRent: 900, rentBasis: 'per_bed' }, { area: 'Rutgers', beds: { min: 0, max: 0 } });
    const { replies } = await converse(interpret, 'a room by college avenue campus, 900', 'studio near rutgers');
    expect(replies[0]).toMatchObject({ criteria: { area: 'College Ave', roomsOnly: true } });
    expect(replies[1].kind === 'results' && replies[1].criteria.area).toBeUndefined();
  });
});

describe('falling back to local search', () => {
  const LOCAL_EXAMPLE = 'Two bedrooms near College Ave up to $1,200 per bed';
  const LOCAL_IDS = ['nb-acom-10-landing-2br', 'nb-och-130-easton-2br', 'nb-och-205-easton', 'nb-och-66-sicard'];

  it.each([
    ['the service is offline', new TypeError('Failed to fetch')],
    ['Gemini is unavailable (502)', new Response('{"detail":"unavailable"}', { status: 502 })],
    ['the reply is not JSON', new Response('<html>oops</html>', { status: 200 })],
    ['bedrooms are out of range', { beds: { min: -2 } }],
    ['the budget is not a number', { maxRent: '1200' }],
    ['an unknown field is present', { area: 'College Ave', listings: ['made up'] }],
    ['an enum value is invalid', { rentBasis: 'weekly' }],
    ['the search is missing', new Response('{}', { status: 200 })],
  ])('still finds listings when %s', async (_case, answer) => {
    const { sent, interpret } = mockService(answer);
    const { replies } = await converse(interpret, LOCAL_EXAMPLE);
    expect(sent).toHaveLength(1);
    expect(ids(replies[0])).toEqual(LOCAL_IDS);
  });

  it('falls back when the service is too slow', async () => {
    const fetch = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    })) as typeof globalThis.fetch;
    const interpret = createRemoteInterpreter({ origin: ORIGIN, fetch, timeoutMs: 20 });
    const { replies } = await converse(interpret, LOCAL_EXAMPLE);
    expect(ids(replies[0])).toEqual(LOCAL_IDS);
  });

  it('falls back when the answer starts but its body stalls, and aborts the request', async () => {
    let aborted = false;
    const fetch = ((_url: string, init: RequestInit) => Promise.resolve({
      ok: true, status: 200,
      json: () => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => {
        aborted = true;
        reject(new DOMException('Aborted', 'AbortError'));
      })),
    })) as unknown as typeof globalThis.fetch;
    const interpret = createRemoteInterpreter({ origin: ORIGIN, fetch, timeoutMs: 20 });
    const { replies } = await converse(interpret, LOCAL_EXAMPLE);
    expect(aborted).toBe(true);
    expect(ids(replies[0])).toEqual(LOCAL_IDS);
  });

  it('falls back on the service’s own timeout (504) and asks it again next time', async () => {
    const tooLong = new Response('{"detail":"Rental search AI took too long."}', { status: 504 });
    const { sent, interpret } = mockService(tooLong, { beds: { min: 3, max: 3 }, refine: true });
    const { replies } = await converse(interpret, LOCAL_EXAMPLE, 'Actually, make it three bedrooms');
    expect(sent).toHaveLength(2);
    expect(ids(replies[0])).toEqual(LOCAL_IDS);
    expect(replies[1]).toMatchObject({ kind: 'results', criteria: { beds: { min: 3, max: 3 } } });
  });

  it('waits 8 seconds by default, longer than the service’s 6-second deadline', async () => {
    expect(RENTAL_SEARCH_TIMEOUT_MS).toBe(8000);
    vi.useFakeTimers();
    try {
      let aborted = false;
      const fetch = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => { aborted = true; reject(new DOMException('Aborted', 'AbortError')); });
      })) as typeof globalThis.fetch;
      const local = { beds: { min: 1, max: 1 } };
      const pending = createRemoteInterpreter({ origin: ORIGIN, fetch, fallback: async () => local })(LOCAL_EXAMPLE, {} as never);
      await vi.advanceTimersByTimeAsync(7999);
      expect(aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(aborted).toBe(true);
      expect(await pending).toBe(local);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses local search while rate limited (429), then asks the service again on the next message', async () => {
    const limited = new Response('{"detail":"Too many rental-search requests. Try again shortly."}', { status: 429, headers: { 'Retry-After': '30' } });
    const { sent, interpret } = mockService(limited, { beds: { min: 3, max: 3 }, refine: true });
    const { replies } = await converse(interpret, LOCAL_EXAMPLE, 'Actually, make it three bedrooms');
    expect(sent).toHaveLength(2);
    expect(ids(replies[0])).toEqual(LOCAL_IDS);
    expect(replies[1]).toMatchObject({ kind: 'results', criteria: { area: 'College Ave', beds: { min: 3, max: 3 } } });
  });

  it('stops calling a service that has no Gemini key (503) and keeps the room-only search working', async () => {
    const { sent, interpret } = mockService(new Response('{"detail":"Rental search AI isn’t configured."}', { status: 503 }));
    const { replies } = await converse(interpret, 'A room near College Ave up to $1,200', 'Two bedrooms up to $1,200');
    expect(sent).toHaveLength(1);
    expect(replies[0]).toMatchObject({ kind: 'results', total: 9, criteria: { roomsOnly: true } });
    expect(replies[1].text).toBe('Total rent or rent per bed?');
  });
});

describe('sanitizeParsedSearch', () => {
  it('keeps valid fields and drops false flags', () => {
    expect(sanitizeParsedSearch({ beds: { min: 3 }, maxRent: 1199.6, furnished: false, pets: true, show: 'cheapest' }))
      .toEqual({ beds: { min: 3 }, maxRent: 1200, pets: true, show: 'cheapest' });
  });
  it('rejects anything malformed', () => {
    for (const bad of [null, [], 'text', { beds: { min: 3, max: 2 } }, { area: '' }, { area: 'x'.repeat(81) }, { answer: 'maybe' }, { refine: 'yes' }, { beds: { min: 1, extra: 1 } }]) {
      expect(sanitizeParsedSearch(bad)).toBeNull();
    }
  });
});

describe('Ask RentCheck with Gemini (mocked): a misspelled bedroom count', () => {
  const FIVE = { beds: { min: 5, max: 5 } };
  const texts = (replies: ChatReply[]) => replies.map(reply => reply.kind === 'question' ? [reply.text, reply.options] : reply.text);

  it('asks “Did you mean five bedrooms?” before showing listings, and a yes runs the search without asking Gemini again', async () => {
    const { sent, interpret } = mockService(FIVE);
    const { replies, state } = await converse(interpret, 'i am looking fro a 5 befroom', 'Yes');
    expect(texts(replies)).toEqual([
      ['Did you mean five bedrooms?', ['Yes', 'No']],
      '2 listings match 5 bedrooms.',
    ]);
    expect(replies[1].kind === 'results' && replies[1].criteria).toEqual(FIVE);
    expect(ids(replies[1])).toEqual(['nb-forrent-53-carman-5br', 'nb-rc-15-hale']);
    expect(sent).toHaveLength(1);
    expect(state.bedsCheck).toBeUndefined();
  });

  it('a yes keeps the other filters from the same message', async () => {
    const { sent, interpret } = mockService({ ...FIVE, maxRent: 820, rentBasis: 'per_bed' });
    const { replies } = await converse(interpret, 'i am looking fro a 5 befroom under $820 per bed', 'yes');
    expect(texts(replies)).toEqual([
      ['Did you mean five bedrooms?', ['Yes', 'No']],
      '1 listing matches 5 bedrooms, up to $820 per bed.',
    ]);
    expect(ids(replies[1])).toEqual(['nb-forrent-53-carman-5br']);
    expect(sent).toHaveLength(1);
  });

  it('a no asks how many bedrooms, and the count runs the search with the other filters, without asking Gemini again', async () => {
    const { sent, interpret } = mockService({ ...FIVE, maxRent: 820, rentBasis: 'per_bed' });
    const { replies } = await converse(interpret, 'i am looking fro a 5 befroom under $820 per bed', 'No', '4');
    expect(texts(replies).slice(0, 2)).toEqual([
      ['Did you mean five bedrooms?', ['Yes', 'No']],
      [BEDS_COUNT_QUESTION, []],
    ]);
    const results = replies[2];
    if (results.kind !== 'results') throw new Error('expected results');
    expect(results.criteria).toEqual({ beds: { min: 4, max: 4 }, budget: { max: 820, basis: 'per_bed' } });
    expect(results.text).toMatch(/^\d+ listings? match(?:es)? 4 bedrooms, up to \$820 per bed\./);
    expect(results.matches.every(match => match.listing.beds === 4)).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it('goes straight to results for “5 bedrooms” and “5BR”', async () => {
    for (const message of ['5 bedrooms', '5BR']) {
      const { sent, interpret } = mockService(FIVE);
      const { replies } = await converse(interpret, message);
      expect(texts(replies)).toEqual(['2 listings match 5 bedrooms.']);
      expect(sent).toHaveLength(1);
    }
  });

  it('doesn’t re-ask when the count only carries over from the active search', async () => {
    const { interpret } = mockService(FIVE, { ...FIVE, maxRent: 820, rentBasis: 'per_bed', refine: true });
    const { replies } = await converse(interpret, '5 bedrooms', 'and under $820 per bed');
    expect(texts(replies)).toEqual(['2 listings match 5 bedrooms.', '1 listing matches 5 bedrooms, up to $820 per bed.']);
  });

  it('reads anything other than an answer as a new message', async () => {
    const { sent, interpret } = mockService(FIVE, { area: 'College Ave' });
    const { replies, state } = await converse(interpret, 'i am looking fro a 5 befroom', 'something near College Ave');
    expect(replies[1].kind).toBe('results');
    expect(sent).toHaveLength(2);
    expect(state.bedsCheck).toBeUndefined();
  });
});
