import { describe, expect, it } from 'vitest';
import { demoListings } from '../data/demo';
import { marketFixtures } from './rentalSearchFixtures';
import { searchListings } from './rentalSearch';
import { createRemoteInterpreter, sanitizeParsedSearch } from './rentalSearchApi';
import { replyToRenter } from './searchChat';
import type { ChatReply, ChatState } from './searchChat';
import { interpretLocally } from './searchInterpreter';
import type { SearchInterpreter } from './searchInterpreter';
import type { Listing } from '../types';

/**
 * Dropping a requirement mid-conversation. Live Gemini answered "Pets are not a requirement anymore."
 * with { pets: false, refine: true }. The response was recorded as RECORDED below; before the fix the
 * sanitiser discarded `false` as if the field were omitted, so the pet-friendly filter stayed.
 */
const listings: Listing[] = [...demoListings, ...marketFixtures];
const RECORDED = { pets: false, refine: true };

const remote = (...answers: object[]): SearchInterpreter => {
  let call = 0;
  return createRemoteInterpreter(async () => ({ search: answers[call++] }));
};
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
const criteriaOf = (reply: ChatReply) => { if (reply.kind !== 'results') throw new Error(`expected results, got ${reply.kind}: ${reply.text}`); return reply.criteria; };
const idsOf = (reply: ChatReply) => (reply.kind === 'results' ? reply.matches.map(match => match.listing.id) : []);
/** The ids a search would show: the results list is capped, so compare the shown prefix and the total. */
const expectedFor = (criteria: Parameters<typeof searchListings>[1]) => searchListings(listings, criteria).matches.map(match => match.listing.id);

describe('the recorded Gemini response', () => {
  it('keeps the explicit pets:false instead of treating it as omitted', () => {
    expect(sanitizeParsedSearch(RECORDED)).toEqual({ pets: false, refine: true });
    expect(sanitizeParsedSearch({ refine: true })).toEqual({ refine: true });
  });

  it('clears the pet-friendly filter and searches everything else that was asked for', async () => {
    const area = 'College Ave';
    const withPets = searchListings(listings, { area, pets: true }).matches.length;
    const withoutPets = searchListings(listings, { area }).matches.length;
    expect(withoutPets).toBeGreaterThan(withPets);   // otherwise this test could not tell the difference

    const { replies } = await converse(remote({ area, pets: true }, RECORDED), 'Pet friendly places near College Ave', 'Pets are not a requirement anymore.');
    expect(criteriaOf(replies[0])).toMatchObject({ area, pets: true });
    expect(criteriaOf(replies[1])).toEqual({ area });
    expect(criteriaOf(replies[1])).not.toHaveProperty('pets');
    expect(idsOf(replies[1])).toEqual(expectedFor({ area }).slice(0, idsOf(replies[1]).length));
    expect(replies[1].kind === 'results' && replies[1].total).toBe(withoutPets);
    expect(replies[1].text).not.toMatch(/pet friendly/);
    expect(replies[1].text).toMatch(/College Ave/);
  });

  it('keeps the budget and bedrooms while clearing pets', async () => {
    const { replies } = await converse(remote({ beds: { min: 2, max: 2 }, maxRent: 1500, rentBasis: 'per_bed', pets: true }, RECORDED), '2 bedrooms up to $1,500 per bed, pet friendly', 'Pets are not a requirement anymore.');
    expect(criteriaOf(replies[1])).toEqual({ beds: { min: 2, max: 2 }, budget: { max: 1500, basis: 'per_bed' } });
  });
});

describe('omitted is not the same as cleared', () => {
  it('keeps pets when a refinement says nothing about them', async () => {
    const { replies } = await converse(remote({ area: 'College Ave', pets: true }, { refine: true, maxRent: 2500, rentBasis: 'total' }), 'Pet friendly near College Ave', 'and under $2,500 total');
    expect(criteriaOf(replies[1])).toMatchObject({ area: 'College Ave', pets: true, budget: { max: 2500, basis: 'total' } });
  });

  it('keeps pets when a refinement says pets:true again, and when a new search never mentions them', async () => {
    const again = await converse(remote({ area: 'College Ave', pets: true }, { refine: true, pets: true }), 'Pet friendly near College Ave', 'yes pets please');
    expect(criteriaOf(again.replies[1])).toMatchObject({ pets: true });
    const fresh = await converse(remote({ area: 'College Ave', pets: true }, { area: 'Downtown' }), 'Pet friendly near College Ave', 'places in Downtown');
    expect(criteriaOf(fresh.replies[1])).toEqual({ area: 'Downtown' });
  });

  it('only clears the preference that was dropped', async () => {
    const { replies } = await converse(remote({ area: 'College Ave', pets: true, furnished: true }, RECORDED), 'Furnished, pet friendly near College Ave', 'Pets are not a requirement anymore.');
    expect(criteriaOf(replies[1])).toEqual({ area: 'College Ave', furnished: true });
  });
});

describe('furnished works the same way', () => {
  it('clears furnished when Gemini answers furnished:false', async () => {
    expect(sanitizeParsedSearch({ furnished: false, refine: true })).toEqual({ furnished: false, refine: true });
    const { replies } = await converse(remote({ area: 'College Ave', furnished: true }, { furnished: false, refine: true }), 'Furnished near College Ave', 'It doesn’t need to be furnished anymore');
    expect(criteriaOf(replies[0])).toMatchObject({ furnished: true });
    expect(criteriaOf(replies[1])).toEqual({ area: 'College Ave' });
    expect(idsOf(replies[1])).toEqual(expectedFor({ area: 'College Ave' }).slice(0, idsOf(replies[1]).length));
    expect(replies[1].kind === 'results' && replies[1].total).toBe(expectedFor({ area: 'College Ave' }).length);
  });

  it('can be asked for again after it was dropped', async () => {
    const { replies } = await converse(remote({ area: 'College Ave', furnished: true }, { furnished: false, refine: true }, { furnished: true, refine: true }), 'Furnished near College Ave', 'furnished isn’t needed', 'actually furnished please');
    expect(criteriaOf(replies[2])).toMatchObject({ area: 'College Ave', furnished: true });
  });
});

describe('basic search (the built-in rules) reads a dropped preference the same way', () => {
  it.each([
    ['Pets are not a requirement anymore.', { pets: false }],
    ['I don’t need pets anymore', { pets: false }],
    ['pets don’t matter', { pets: false }],
    ['ignore the pet filter', { pets: false }],
    ['It doesn’t need to be furnished anymore', { furnished: false }],
    ['furnished isn’t required', { furnished: false }],
    ['Pet friendly near College Ave', { pets: true }],
    ['furnished studio', { furnished: true }],
  ])('“%s”', async (message, expected) => {
    expect(await interpretLocally(message, { knownAreas: ['College Ave'] })).toMatchObject(expected);
  });

  it('still treats “no pets” and “unfurnished” as no preference', async () => {
    const noPets = await interpretLocally('studio near College Ave, no pets', { knownAreas: ['College Ave'] });
    const unfurnished = await interpretLocally('unfurnished studio near College Ave', { knownAreas: ['College Ave'] });
    expect(noPets.pets).toBeUndefined();
    expect(unfurnished.furnished).toBeUndefined();
  });

  it('clears the earlier filter in a conversation', async () => {
    const { replies } = await converse(interpretLocally, 'Pet friendly near College Ave', 'Pets are not a requirement anymore.');
    expect(criteriaOf(replies[0])).toMatchObject({ pets: true });
    expect(criteriaOf(replies[1])).not.toHaveProperty('pets');
    expect(replies[1].text).not.toMatch(/pet friendly/);
  });
});
