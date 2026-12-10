import { describe, expect, it } from 'vitest';
import { demoListings } from '../data/demo';
import { marketFixtures } from './rentalSearchFixtures';
import { demoCatalog, importedSearchListings } from './catalog';
import { knownAreas, listingPrice, matchesArea, priceLabel, searchListings } from './rentalSearch';
import { BUDGET_QUESTION, CHANGE_OR_SKIP_QUESTION, HELP, NEW_BUDGET_QUESTION, replyToRenter } from './searchChat';
import type { ChatReply, ChatState } from './searchChat';
import { interpretLocally } from './searchInterpreter';
import type { Listing } from '../types';
import { EXAMPLES } from '../components/RentalSearchChat';

// Fixed offers keep the conversation assertions independent of catalog refreshes.
const listings: Listing[] = [...demoListings, ...marketFixtures];
const byId = (id: string) => listings.find(listing => listing.id === id)!;
const ids = (reply: ChatReply) => reply.kind === 'results' ? reply.matches.map(match => match.listing.id).sort() : [];

async function converse(...messages: string[]) {
  let state: ChatState = {};
  const replies: ChatReply[] = [];
  for (const message of messages) {
    const turn = await replyToRenter(state, message, { listings, interpret: interpretLocally });
    state = turn.state;
    replies.push(turn.reply);
  }
  return { state, replies };
}

const COLLEGE_AVE_TWO_BEDS_UNDER_1200_PER_BED = ['nb-acom-10-landing-2br', 'nb-och-130-easton-2br', 'nb-och-205-easton', 'nb-och-66-sicard'];

describe('rental search chat', () => {
  it('returns listings that meet the area, bedroom and per-bed budget criteria', async () => {
    const { replies: [reply] } = await converse('Two bedrooms near College Ave up to $1,200 per bed');
    expect(reply.kind).toBe('results');
    if (reply.kind !== 'results') return;
    expect(reply.criteria).toEqual({ area: 'College Ave', beds: { min: 2, max: 2 }, budget: { max: 1200, basis: 'per_bed' } });
    expect(ids(reply)).toEqual(COLLEGE_AVE_TWO_BEDS_UNDER_1200_PER_BED);
    for (const { listing, price } of reply.matches) {
      expect(listing.beds).toBe(2);
      expect(matchesArea(listing, 'College Ave')).toBe(true);
      expect(price.perBed).toBeLessThanOrEqual(1200);
    }
    // $1,300 per bed is over budget.
    expect(listingPrice(byId('nb-premier-15-union-st-two-bedroom')).perBed).toBe(1300);
    expect(reply.text).toMatch(/^4 listings match 2 bedrooms near College Ave, up to \$1,200 per bed\./);
  });

  it('labels starting prices and plain prices from the existing price fields', async () => {
    const { replies: [reply] } = await converse('Two bedrooms near College Ave up to $1,200 per bed');
    if (reply.kind !== 'results') throw new Error('expected results');
    const label = (id: string) => priceLabel(reply.matches.find(match => match.listing.id === id)!.price);
    expect(label('nb-och-205-easton')).toBe('Starting at $2,100/month · $1,050 per bed');
    expect(label('nb-och-130-easton-2br')).toBe('$2,000/month · $1,000 per bed');
    expect(reply.text).toContain('“Starting at” prices are the low end of a range');
  });

  it('says no listings match when nothing does', async () => {
    const { replies: [reply] } = await converse('Studio near College Ave under $100');
    expect(reply).toMatchObject({ kind: 'results', total: 0, matches: [] });
    expect(reply.text).toMatch(/^No listings match studios near College Ave, under \$100 total rent\./);
  });

  it('says what RentCheck covers when the place has no listings at all, instead of suggesting a nearby area', async () => {
    const { replies: [reply] } = await converse('Studio in Seattle under $900');
    expect(reply).toMatchObject({ kind: 'results', total: 0, matches: [] });
    expect(reply.text).toBe('I don’t have any listings in Seattle. RentCheck covers New Brunswick and the area around the Rutgers–New Brunswick campuses (College Ave, Busch, Livingston and Cook/Douglass).');
  });

  it('asks whether a budget is total rent or per bed when it matters', async () => {
    const { state, replies: [reply] } = await converse('Two bedrooms up to $1,200');
    expect(reply).toEqual({ kind: 'question', text: BUDGET_QUESTION, options: ['Total rent', 'Rent per bed'] });
    expect(BUDGET_QUESTION).toBe('Total rent or rent per bed?');
    expect(state.pending).toEqual({ criteria: { beds: { min: 2, max: 2 } }, maxRent: 1200, asked: 'basis' });
  });

  it('keeps the other filters when the renter answers per bed', async () => {
    const { replies } = await converse('Two bedrooms near College Ave up to $1,200', 'Rent per bed');
    expect(replies[0].text).toBe(BUDGET_QUESTION);
    expect(replies[1]).toMatchObject({ kind: 'results', criteria: { area: 'College Ave', beds: { min: 2, max: 2 }, budget: { max: 1200, basis: 'per_bed' } } });
    expect(ids(replies[1])).toEqual(COLLEGE_AVE_TWO_BEDS_UNDER_1200_PER_BED);
  });

  it('keeps the other filters when the renter answers total rent', async () => {
    const { replies } = await converse('Two bedrooms up to $1,200', 'total');
    expect(replies[1]).toMatchObject({ kind: 'results', criteria: { beds: { min: 2, max: 2 }, budget: { max: 1200, basis: 'total' } } });
    // No two-bedroom unit in the fixture rents for $1,200 or less in total.
    expect(replies[1].text).toMatch(/^No listings match 2 bedrooms, up to \$1,200 total rent\./);
  });

  it('repeats the question if the answer doesn’t say, and accepts a new amount without losing filters', async () => {
    const { replies } = await converse('Two bedrooms near College Ave up to $1,200', 'hmm not sure', '$1,100', 'per bed');
    expect(replies.slice(0, 3).map(reply => reply.text)).toEqual([BUDGET_QUESTION, BUDGET_QUESTION, BUDGET_QUESTION]);
    expect(replies[3]).toMatchObject({ kind: 'results', criteria: { area: 'College Ave', beds: { min: 2, max: 2 }, budget: { max: 1100, basis: 'per_bed' } } });
    // 10 Landing Ln is $1,135 per bed, over the new $1,100 budget.
    expect(ids(replies[3])).toEqual(['nb-och-130-easton-2br', 'nb-och-205-easton']);
  });

  it('does not ask for studios or one-bedrooms, where total and per-bed rent are the same', async () => {
    const { replies: [reply] } = await converse('Studio near College Ave under $1,500');
    expect(reply).toMatchObject({ kind: 'results', criteria: { budget: { max: 1500, basis: 'total' } } });
    expect(reply.kind === 'results' && reply.matches.every(match => match.listing.beds === 0 && match.price.monthly! <= 1500)).toBe(true);
  });

  it('builds on the previous search for follow-ups and starts over on request', async () => {
    const { replies, state } = await converse('Two bedrooms near College Ave up to $1,200 per bed', 'what about 3 bedrooms', 'start over');
    expect(replies[1]).toMatchObject({ criteria: { area: 'College Ave', beds: { min: 3, max: 3 }, budget: { max: 1200, basis: 'per_bed' } } });
    expect(replies[2].kind).toBe('help');
    expect(state).toEqual({});
  });

  it('asks for details instead of listing everything when a message has no criteria', async () => {
    const { replies: [reply] } = await converse('something nice');
    expect(reply.kind).toBe('help');
  });

  it('finds listings for every example search the chat offers', async () => {
    const demoSearchListings = [...demoListings, ...importedSearchListings(demoCatalog)];
    for (const example of EXAMPLES) {
      const { reply } = await replyToRenter({}, example, { listings: demoSearchListings, interpret: interpretLocally });
      expect(reply.kind, example).toBe('results');
      expect(reply.kind === 'results' && reply.total, example).toBeGreaterThan(0);
    }
  });

  it('treats “near Rutgers” as the whole search area, since every listing is near Rutgers', async () => {
    const { replies: [reply] } = await converse('2 bedrooms near Rutgers up to $1,200 per bed');
    expect(reply).toMatchObject({ kind: 'results', criteria: { beds: { min: 2, max: 2 }, budget: { max: 1200, basis: 'per_bed' } } });
    expect(reply.kind === 'results' && reply.criteria.area).toBeUndefined();
    expect(reply.kind === 'results' && reply.total).toBeGreaterThan(0);
    const { replies: [campus] } = await converse('studio near Rutgers campus under $1,600');
    expect(campus.kind === 'results' && campus.total).toBeGreaterThan(0);
  });

  it('uses whatever interpreter it is given, so a model-backed one can replace the local rules', async () => {
    const turn = await replyToRenter({}, 'two bedrooms somewhere quiet, my dog comes too', { listings, interpret: async () => ({ area: 'Highland Park', beds: { min: 2, max: 2 }, pets: true }) });
    expect(ids(turn.reply)).toEqual(['river-house']);
  });
});

describe('room searches', () => {
  it('returns only rooms rented individually, not whole apartments', async () => {
    const { replies: [reply] } = await converse('A room near College Ave up to $1,200');
    expect(reply).toMatchObject({ kind: 'results', criteria: { area: 'College Ave', roomsOnly: true, budget: { max: 1200, basis: 'per_bed' } } });
    if (reply.kind !== 'results') return;
    expect(reply.text).toMatch(/^9 listings match rooms near College Ave, up to \$1,200 per bed\./);
    // Check every match, not just the ones shown in the chat.
    const all = searchListings(listings, reply.criteria).matches;
    expect(all).toHaveLength(9);
    for (const { listing, price } of all) {
      expect(listing.source?.priceBasis).toBe('per_room');
      expect(price.perBed).toBeLessThanOrEqual(1200);
    }
    // 130 Easton is a whole two-bedroom at $1,000 per bed: under budget, but not a room.
    expect(all.map(match => match.listing.id)).not.toContain('nb-och-130-easton-2br');
  });

  it('still returns the four whole two-bedrooms for the per-bed search', async () => {
    const { replies: [reply] } = await converse('Two bedrooms near College Ave up to $1,200 per bed');
    expect(ids(reply)).toEqual(COLLEGE_AVE_TWO_BEDS_UNDER_1200_PER_BED);
    expect(ids(reply)).toContain('nb-och-130-easton-2br');
  });
});

describe('unclear messages', () => {
  it('asks to change or skip the budget when the renter says no, keeping their filters', async () => {
    const { state, replies } = await converse('Two bedrooms near College Ave up to $1,200', 'no');
    expect(replies[1]).toEqual({ kind: 'question', text: CHANGE_OR_SKIP_QUESTION, options: ['Change budget', 'Skip budget'] });
    expect(CHANGE_OR_SKIP_QUESTION).toBe('Do you want to change the budget or skip it?');
    expect(state.pending).toMatchObject({ criteria: { area: 'College Ave', beds: { min: 2, max: 2 } }, maxRent: 1200 });
  });

  it('skipping the budget searches with the other filters', async () => {
    const { replies } = await converse('Two bedrooms near College Ave up to $1,200', 'no', 'Skip budget');
    expect(replies[2]).toMatchObject({ kind: 'results', criteria: { area: 'College Ave', beds: { min: 2, max: 2 } } });
    expect(replies[2].kind === 'results' && replies[2].criteria.budget).toBeUndefined();
    expect(replies[2].kind === 'results' && replies[2].total).toBeGreaterThan(4);
  });

  it('changing the budget asks for a new one and keeps the other filters', async () => {
    const { replies } = await converse('Two bedrooms near College Ave up to $1,200', 'no', 'Change budget', '$1,000 per bed');
    expect(replies[2]).toMatchObject({ kind: 'question', text: NEW_BUDGET_QUESTION });
    expect(replies[3]).toMatchObject({ kind: 'results', criteria: { area: 'College Ave', beds: { min: 2, max: 2 }, budget: { max: 1000, basis: 'per_bed' } } });
    expect(ids(replies[3])).toEqual(['nb-och-130-easton-2br']);
  });

  it('repeats the change-or-skip question if the answer is still unclear', async () => {
    const { replies } = await converse('Two bedrooms up to $1,200', 'no', 'hmm');
    expect(replies[2].text).toBe(CHANGE_OR_SKIP_QUESTION);
  });

  // Changed for the public chatbot: “tell me a joke” is now recognised as off-topic and says so (see chatAssistant.test.ts).
  it.each(['is it safe at night?', 'what is going on in the world', 'thanks!', 'no'])('answers unrelated input “%s” with an example', async message => {
    const { replies: [reply] } = await converse(message);
    expect(reply).toEqual({ kind: 'help', text: HELP });
    expect(HELP).toMatch(/Try “.+”/);
  });
});

describe('room prices against a whole-unit budget', () => {
  const roomSource = marketFixtures.find(listing => listing.source?.priceBasis === 'per_room')!;
  const room: Listing = { ...roomSource, id: 'test-room', price: 900, beds: 4, status: 'published', source: { ...roomSource.source!, priceMax: null, pricePerBed: 900 } };
  const unit: Listing = { ...demoListings[2], id: 'test-unit', price: 3600, beds: 4 };

  it('never lets a room-only price satisfy a total-rent budget', () => {
    const total = searchListings([room, unit], { budget: { max: 1000, basis: 'total' } });
    expect(total.matches).toEqual([]);
    expect(total.roomOnlyExcluded).toBe(1);
    expect(searchListings([room, unit], { budget: { max: 1000, basis: 'per_bed' } }).matches.map(match => match.listing.id)).toEqual(['test-room', 'test-unit']);
    expect(priceLabel(listingPrice(room))).toBe('$900 per bed (room price)');
  });

  it('explains the exclusion in the chat using room listings', async () => {
    const { replies: [total] } = await converse('4 bedrooms near College Ave up to $1,000 total');
    expect(total).toMatchObject({ kind: 'results', total: 0 });
    expect(total.text).toMatch(/^No listings match 4 bedrooms near College Ave, up to \$1,000 total rent\. \d+ room-only prices were left out/);
    const { replies: [perBed] } = await converse('4 bedrooms near College Ave up to $1,000 per bed');
    expect(ids(perBed)).toContain('nb-och-73-huntington');
    expect(byId('nb-och-73-huntington').source?.priceBasis).toBe('per_room');
  });
});

describe('local message interpreter', () => {
  const areas = knownAreas(listings);
  it.each([
    ['Two bedrooms near College Ave up to $1,200 per bed', { area: 'College Ave', beds: { min: 2, max: 2 }, maxRent: 1200, rentBasis: 'per_bed' }],
    ['2br on Easton under 2k total', { area: 'Easton', beds: { min: 2, max: 2 }, maxRent: 2000, rentBasis: 'total' }],
    ['3+ bedrooms in Piscataway max $3,000 for the whole apartment', { area: 'Piscataway', beds: { min: 3 }, maxRent: 3000, rentBasis: 'total' }],
    ['at least 2 beds near college avenue, $1.1k/person', { area: 'College Ave', beds: { min: 2 }, maxRent: 1100, rentBasis: 'per_bed' }],
    ['a room near Busch campus for $850', { area: 'Busch', maxRent: 850, rentBasis: 'per_bed', roomsOnly: true }],
    ['furnished sublet downtown, pets ok', { area: 'Downtown', listingType: 'Sublease', furnished: true, pets: true }],
    ['studio on Hamilton Street 1500 or less', { area: 'Hamilton St', beds: { min: 0, max: 0 }, maxRent: 1500 }],
    ['one bedroom near Cook campus, budget is 1800', { area: 'Cook/Douglass', beds: { min: 1, max: 1 }, maxRent: 1800 }],
    ['unfurnished 2 bed, no pets', { beds: { min: 2, max: 2 } }],
  ])('reads “%s”', (message, expected) => {
    expect(interpretLocally(message, { knownAreas: areas })).toEqual(expected);
  });
});
