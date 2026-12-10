import { describe, expect, it } from 'vitest';
import { demoListings } from '../data/demo';
import type { Listing } from '../types';
import { cantWatchText } from './priceAlerts';
import { matchesArea } from './rentalSearch';
import { createRemoteInterpreter } from './rentalSearchApi';
import { marketFixtures } from './rentalSearchFixtures';
import { replyToRenter } from './searchChat';
import type { ChatReply, ChatState } from './searchChat';
import { checkAmounts, interpretLocally, readBedsAnswer } from './searchInterpreter';
import type { ParsedSearch, SearchInterpreter } from './searchInterpreter';

/**
 * Regression tests for the defects found in pre-showcase acceptance testing (Dec 2026). Each block
 * names the defect; replies are checked through the same chat flow the UI uses.
 */

// Listings from other sites with the place names that exposed the location defects.
function imported(id: string, address: string, price: number, beds: number, neighborhood: string, nearestCampus: string | null): Listing {
  return {
    id, title: address.split(',')[0], address, price, beds, neighborhood, owner_id: 'market', city: 'New Brunswick', state: 'NJ',
    description: '', baths: 1, sqft: 0, listing_type: 'Rental', available_from: '', available_to: null, amenities: [], images: [],
    host_name: 'Example catalog', status: 'published', created_at: '2026-12-01',
    source: { name: 'Example catalog', tier: 2, url: `https://example.test/${id}`, collectedOn: '2026-12-01', priceBasis: 'per_unit',
      priceMax: null, pricePerBed: null, incomeRestricted: false, nearestCampus },
  };
}
const PRINCETON_GARDENS = imported('princeton-gardens', '7 Princeton Rd, Piscataway, NJ 08854', 2195, 2, 'Piscataway', 'Livingston');
const PREMIERE = imported('premiere-2br', '7 Livingston Ave, New Brunswick, NJ 08901', 4270, 2, '', null);
const BUSCH_PLACE = imported('busch-2br', '1 Bartholomew Rd, Piscataway, NJ 08854', 2000, 2, 'Busch', 'Busch');
const DOWNTOWN_IMPORT = imported('downtown-2br', '1 Spring St, New Brunswick, NJ 08901', 2398, 2, 'Downtown', 'College Ave');
const listings: Listing[] = [...demoListings, ...marketFixtures, PRINCETON_GARDENS, PREMIERE, BUSCH_PLACE, DOWNTOWN_IMPORT];

async function converse(messages: string[], options: { interpret?: SearchInterpreter; savingEnabled?: boolean } = {}) {
  let state: ChatState = {};
  const replies: ChatReply[] = [];
  for (const message of messages) {
    const turn = await replyToRenter(state, message, { listings, interpret: options.interpret, savingEnabled: options.savingEnabled });
    state = turn.state;
    replies.push(turn.reply);
  }
  return { state, replies, last: replies[replies.length - 1] };
}
const ids = (reply: ChatReply) => reply.kind === 'results' ? reply.matches.map(match => match.listing.id) : [];
const criteriaOf = (reply: ChatReply) => reply.kind === 'results' ? reply.criteria : undefined;

/** A model-backed interpreter that answers with these readings, in order, and counts its calls. */
function scripted(...answers: ParsedSearch[]) {
  const calls: string[] = [];
  const interpret: SearchInterpreter = async (message, context) => {
    calls.push(message);
    // Like the integration branch's interpreter: alert requests stay with the local rules.
    const local = await interpretLocally(message, context);
    if (local.alert) return local;
    return answers[calls.length - 1] ?? {};
  };
  return { calls, interpret };
}
/** The same, through the real client code that reads Gemini's answer (createRemoteInterpreter). */
function gemini(...answers: object[]) {
  let call = 0;
  return createRemoteInterpreter(async () => ({ search: answers[call++] }));
}

describe('defect 1: room-only and bedroom filters carried between searches', () => {
  it('drops “rooms only” when a follow-up asks for bedrooms (local rules)', async () => {
    const { last } = await converse(['A room near College Ave under $900', '2 bedrooms instead']);
    expect(criteriaOf(last)).toEqual({ area: 'College Ave', beds: { min: 2, max: 2 }, budget: { max: 900, basis: 'per_bed', under: true } });
    expect(last.text).not.toContain('rooms only');
  });

  it('drops “rooms only” when Gemini marks “2 bedrooms up to $1,200” as a refinement, and asks the basis again', async () => {
    const interpret = gemini({ area: 'College Ave', roomsOnly: true, maxRent: 900 }, { beds: { min: 2, max: 2 }, maxRent: 1200, refine: true });
    const { replies, state } = await converse(['A room near College Ave under $900', '2 bedrooms up to $1,200', 'Rent per bed'], { interpret });
    // The per-bed basis only came from the room search, so it isn't assumed for an apartment budget.
    expect(replies[1]).toMatchObject({ kind: 'question', text: 'Total rent or rent per bed?' });
    expect(criteriaOf(replies[2])).toEqual({ area: 'College Ave', beds: { min: 2, max: 2 }, budget: { max: 1200, basis: 'per_bed' } });
    expect(replies[2].text).not.toContain('rooms only');
    expect(state.last?.roomsOnly).toBeUndefined();
  });

  it('drops the bedroom count, and a whole-apartment total, when a follow-up asks for a room', async () => {
    const { last } = await converse(['2 bedrooms near College Ave under $2,400 total', 'actually a room instead']);
    expect(criteriaOf(last)).toEqual({ area: 'College Ave', roomsOnly: true });
  });

  it('drops “rooms only” for a studio follow-up', async () => {
    const { last } = await converse(['A room near College Ave under $900', 'what about a studio']);
    expect(criteriaOf(last)).toMatchObject({ area: 'College Ave', beds: { min: 0, max: 0 } });
    expect(criteriaOf(last)?.roomsOnly).toBeUndefined();
  });
});

describe('defect 2: unnecessary budget-basis question for room searches', () => {
  it('reads a room budget as per bed when Gemini leaves the basis out', async () => {
    const { last } = await converse(['A room near College Ave under $900'], { interpret: gemini({ area: 'College Ave', roomsOnly: true, maxRent: 900 }) });
    expect(last.kind).toBe('results');
    expect(criteriaOf(last)).toEqual({ area: 'College Ave', roomsOnly: true, budget: { max: 900, basis: 'per_bed', under: true } });
  });

  it('reads it as per bed even when Gemini calls it total: one room’s rent is its rent per bed', async () => {
    const { last } = await converse(['A room near College Ave under $900'], { interpret: gemini({ area: 'College Ave', roomsOnly: true, maxRent: 900, rentBasis: 'total' }) });
    expect(criteriaOf(last)?.budget).toEqual({ max: 900, basis: 'per_bed', under: true });
  });
});

describe('defect 3: campus and town names matched inside unrelated street names', () => {
  it('doesn’t read “Princeton” as Princeton Rd in Piscataway, and says what RentCheck covers', async () => {
    for (const interpret of [undefined, gemini({ area: 'Princeton' })]) {
      const { last } = await converse(['apartments in Princeton'], { interpret });
      expect(last).toMatchObject({ kind: 'results', total: 0 });
      expect(last.text).toBe('I don’t have any listings in Princeton. RentCheck covers New Brunswick and the area around the Rutgers–New Brunswick campuses (College Ave, Busch, Livingston and Cook/Douglass).');
    }
  });

  it('keeps Livingston campus apart from Livingston Ave downtown', async () => {
    for (const interpret of [undefined, gemini({ area: 'Livingston', beds: { min: 2, max: 2 } })]) {
      const { last } = await converse(['2 bedrooms near Livingston campus'], { interpret });
      expect(ids(last)).toContain(PRINCETON_GARDENS.id);
      expect(ids(last)).not.toContain(PREMIERE.id);
    }
  });

  it('still finds a street when the renter names it', async () => {
    expect(ids((await converse(['apartments on Princeton Rd'])).last)).toEqual([PRINCETON_GARDENS.id]);
    expect(ids((await converse(['places on Livingston Ave'])).last)).toEqual(expect.arrayContaining([PREMIERE.id, 'park-apartment']));
  });

  it('compares whole place names only', () => {
    expect(matchesArea(PREMIERE, 'Livingston')).toBe(false);
    expect(matchesArea(PREMIERE, 'Livingston Ave')).toBe(true);
    expect(matchesArea(PRINCETON_GARDENS, 'Princeton')).toBe(false);
    expect(matchesArea(PRINCETON_GARDENS, 'Livingston')).toBe(true);
    expect(matchesArea(PRINCETON_GARDENS, 'Piscataway')).toBe(true);
    expect(matchesArea(BUSCH_PLACE, 'Piscataway')).toBe(true); // the town comes from the address
    expect(matchesArea(BUSCH_PLACE, 'Busch')).toBe(true);
    // A New Brunswick street by its short name, which campus names never use.
    expect(matchesArea(marketFixtures.find(item => item.id === 'nb-och-205-easton')!, 'Easton')).toBe(true);
    expect(matchesArea(marketFixtures.find(item => item.id === 'nb-och-205-easton')!, 'Cook/Douglass')).toBe(false);
  });
});

describe('defect 4: answers to the budget question are read by rules before Gemini', () => {
  it('doesn’t ask Gemini what “Rent per bed” means', async () => {
    // Gemini once read a typed “Rent per bed” as an alert request (“Which listing should I watch?”).
    const { calls, interpret } = scripted({ area: 'College Ave', beds: { min: 2, max: 2 }, maxRent: 1200 }, { answer: 'yes' });
    const { replies } = await converse(['Two bedrooms near College Ave up to $1,200', 'Rent per bed'], { interpret });
    expect(calls).toEqual(['Two bedrooms near College Ave up to $1,200']);
    expect(criteriaOf(replies[1])).toEqual({ area: 'College Ave', beds: { min: 2, max: 2 }, budget: { max: 1200, basis: 'per_bed' } });
  });

  it('reads other budget answers by rules too', async () => {
    for (const [answer, budget] of [['Total rent', { max: 1200, basis: 'total' }], ['$1,000 per bed', { max: 1000, basis: 'per_bed' }], ['skip budget', undefined]] as const) {
      const { calls, interpret } = scripted({ area: 'College Ave', beds: { min: 2, max: 2 }, maxRent: 1200 });
      const { last } = await converse(['Two bedrooms near College Ave up to $1,200', answer], { interpret });
      expect(calls).toHaveLength(1);
      expect(criteriaOf(last)?.budget).toEqual(budget);
    }
  });
});

describe('defect 5: negative and impossible budgets', () => {
  it.each([
    ['2 bedrooms budget -1200 per bed', 'A budget can’t be negative (you wrote −$1,200).'],
    ['2 bedrooms under $-1200 per bed', 'A budget can’t be negative (you wrote −$1,200).'],
    ['2 bedrooms for $0 total', '$0 is less than any monthly rent listed on RentCheck.'],
    ['2 bedrooms under $50 per bed', '$50 is less than any monthly rent listed on RentCheck.'],
    ['2 bedrooms under $500,000 total', '$500,000 is more than any monthly rent listed on RentCheck.'],
  ])('rejects “%s” with a question instead of searching', async (message, reason) => {
    const { last } = await converse([message]);
    expect(last).toEqual({ kind: 'question', text: `${reason} What’s your monthly budget? For example, “$1,000 per bed” or “$2,000 total.”`, options: [] });
  });

  it('keeps the other filters, so a corrected budget completes the search', async () => {
    const { last } = await converse(['2 bedrooms near College Ave under $50 per bed', '$1,000 per bed']);
    expect(criteriaOf(last)).toEqual({ area: 'College Ave', beds: { min: 2, max: 2 }, budget: { max: 1000, basis: 'per_bed' } });
  });

  it('checks the amount before Gemini, which would read “-1200” as 1200', async () => {
    const { calls, interpret } = scripted({ beds: { min: 2, max: 2 }, maxRent: 1200, rentBasis: 'per_bed' });
    const { last } = await converse(['2 bedrooms budget -1200 per bed'], { interpret });
    expect(calls).toHaveLength(0);
    expect(last.kind).toBe('question');
  });

  it('doesn’t mistake bedroom counts, hyphens or “for 2” for amounts', () => {
    for (const message of ['3-bedroom under $3,000 total', 'looking for 2 bedrooms near College Ave', '2-3 bedrooms', 'studio 5 minutes from campus', 'call 732-555-1234', '1 bd on Easton Ave under 2k', 'studio under $1,500.50']) {
      expect(checkAmounts(message).invalid, message).toBeUndefined();
    }
  });
});

describe('defect 6: impossible alert thresholds', () => {
  it('asks for a price instead of watching “any drop” for “below $50”', async () => {
    const { last, state } = await converse(['email me if 42 Maple Street drops below $50']);
    expect(last).toEqual({ kind: 'question', options: [], text: '$50 is less than any monthly rent listed on RentCheck. What price should I watch for? 42 Maple Street is listed at $1,850/month now.' });
    expect(state.alert).toMatchObject({ asked: 'threshold', draft: { listingId: 'maple-loft' } });
    expect(state.alert?.draft.below).toBeUndefined();
  });

  it('doesn’t read “below -900” as $900', async () => {
    const { last } = await converse(['email me if 42 Maple Street drops below -900']);
    expect(last.kind).toBe('question');
    expect(last.text).toContain('A price to watch for can’t be negative (you wrote −$900).');
  });

  it('rejects an impossible answer to the threshold question, then accepts a real one', async () => {
    const { replies } = await converse(['email me if 42 Maple Street drops below $50', '$40', '$1,700']);
    expect(replies[1]).toMatchObject({ kind: 'question', text: expect.stringContaining('$40 is less than any monthly rent') });
    expect(replies[2]).toMatchObject({ kind: 'alert-preview', preview: { below: 1700, basis: 'total' } });
  });
});

describe('defect 7: email alerts offered for listings RentCheck can’t watch', () => {
  const sicard = marketFixtures.find(item => item.id === 'nb-och-66-sicard')!;

  it('explains instead of asking “Want me to email you…?” for a listing from another site', async () => {
    const { last, state } = await converse(['cheapest studio near College Ave', 'I would take it if the rent dropped']);
    expect(last.kind).toBe('help');
    expect(last.text).toMatch(/^I can’t watch the price of .+ It’s listed on another site/);
    expect(last.text).not.toMatch(/email you/);
    expect(state.alert).toBeUndefined();
  });

  it('declines a direct request too, whether or not saving is connected', async () => {
    for (const savingEnabled of [false, true]) {
      const { last } = await converse(['email me if 66 Sicard drops below $1,100 per bed'], { savingEnabled });
      expect(last).toEqual({ kind: 'help', text: cantWatchText([sicard]) });
    }
  });

  it('offers only watchable listings when several are on screen', async () => {
    const { last } = await converse(['places downtown', 'lmk when price goes below 1000']);
    expect(last).toMatchObject({ kind: 'question', text: 'Which listing should I watch?' });
    // 1 Spring St (downtown, from another site) is on screen too, but isn't offered.
    expect(last.kind === 'question' && last.options).toEqual(['77 George Street · $1,450', '42 Maple Street · $1,850']);
  });

  it('in demo mode, offers a preview rather than an email, and doesn’t ask for an address', async () => {
    const { replies } = await converse(['places downtown', 'I would rent it if the rent at 42 Maple Street dropped', 'Yes, show the preview']);
    expect(replies[1]).toEqual({ kind: 'question', text: 'Want to see a price-drop alert preview for 42 Maple Street? Saving alerts isn’t connected here, so nothing will be sent.', options: ['Yes, show the preview', 'No thanks'] });
    expect(replies[2]).toMatchObject({ kind: 'alert-preview', text: 'Here’s a preview of your price-drop alert. It isn’t set yet, because saving alerts isn’t connected.' });
  });
});

describe('defect 8: budget ranges', () => {
  it.each([
    ['2 bed between $1,000 and $1,500 per bed'],
    ['2 bed $1,200-$1,500 per bed'],
    ['2 bed $1,500 to $1,200 per bed'],
    ['2 bedrooms 1200-1500 per bed'],
  ])('“%s” searches up to $1,500 and says minimum rent isn’t filtered', async message => {
    const { last } = await converse([message]);
    expect(criteriaOf(last)?.budget).toEqual({ max: 1500, basis: 'per_bed' });
    expect(last.text).toMatch(/^RentCheck doesn’t filter by minimum rent, so I searched up to \$1,500\. /);
  });

  it('says so before the basis question when the range has no basis', async () => {
    const { last } = await converse(['2 bedrooms $1,200-$1,500']);
    expect(last).toEqual({ kind: 'question', text: 'RentCheck doesn’t filter by minimum rent, so I’ll search up to $1,500. Total rent or rent per bed?', options: ['Total rent', 'Rent per bed'] });
  });

  it('uses the upper limit even when Gemini reads the lower one', async () => {
    const { last } = await converse(['2 bed between $1,000 and $1,500 per bed'], { interpret: gemini({ beds: { min: 2, max: 2 }, maxRent: 1000, rentBasis: 'per_bed' }) });
    expect(criteriaOf(last)?.budget).toEqual({ max: 1500, basis: 'per_bed' });
  });

  it('doesn’t read a bedroom range as a budget', () => {
    expect(checkAmounts('2 to 3 bedrooms').range).toBeUndefined();
    expect(checkAmounts('between 2 and 3 bedrooms').range).toBeUndefined();
  });
});

describe('smaller confirmed issues', () => {
  it('reads “1200 each max” as $1,200 per bed', async () => {
    const { last } = await converse(['looking for 2 beds by college ave, 1200 each max']);
    expect(criteriaOf(last)).toEqual({ area: 'College Ave', beds: { min: 2, max: 2 }, budget: { max: 1200, basis: 'per_bed' } });
  });
});

describe('defect A: answering “Did you mean two bedrooms?” keeps the area and per-person budget', () => {
  const FRIENDS = 'My friend and I are looking for a place near College Ave. We can each afford around $1,200 a month.';
  const KEPT = { area: 'College Ave', beds: { min: 2, max: 2 }, budget: { max: 1200, basis: 'per_bed' } };

  it.each([
    ['yes and a count', { answer: 'yes', beds: { min: 2, max: 2 } }],
    ['only a count', { beds: { min: 2, max: 2 } }],
    ['only yes', { answer: 'yes' }],
    ['the whole search repeated back', { answer: 'yes', area: 'College Ave', beds: { min: 2, max: 2 }, maxRent: 1200, rentBasis: 'per_bed' }],
    ['a count marked as a refinement', { beds: { min: 2, max: 2 }, refine: true }],
  ])('when Gemini reads “Yes, two bedrooms.” as %s', async (_reading, second) => {
    const interpret = gemini({ area: 'College Ave', beds: { min: 2 }, maxRent: 1200, rentBasis: 'per_bed' }, second);
    const { replies, state } = await converse([FRIENDS, 'Yes, two bedrooms.'], { interpret });
    expect(replies[0]).toMatchObject({ kind: 'question', text: 'Did you mean two or more bedrooms?' });
    expect(criteriaOf(replies[1])).toEqual(KEPT);
    const results = replies[1];
    if (results.kind !== 'results') throw new Error('expected results');
    expect(results.text).toMatch(/^\d+ listings? match(?:es)? 2 bedrooms near College Ave, up to \$1,200 per bed\./);
    expect(results.matches.length).toBeGreaterThan(0);
    expect(results.matches.every(({ listing, price }) => listing.beds === 2 && price.perBed! <= 1200 && matchesArea(listing, 'College Ave'))).toBe(true);
    expect(state.bedsCheck).toBeUndefined();
  });

  it('keeps them when Gemini can’t read the answer at all', async () => {
    let call = 0;
    const interpret: SearchInterpreter = async () => {
      if (call++ === 0) return { area: 'College Ave', beds: { min: 2, max: 2 }, maxRent: 1200, rentBasis: 'per_bed' };
      throw new Error('assistant_unavailable');
    };
    const { replies } = await converse([FRIENDS, 'Yes, two bedrooms.'], { interpret });
    expect(replies[0]).toMatchObject({ kind: 'question', text: 'Did you mean two bedrooms?' });
    expect(criteriaOf(replies[1])).toEqual(KEPT);
  });

  it('“No, three” answers with the new count and keeps the rest', async () => {
    const interpret = gemini({ area: 'College Ave', beds: { min: 2, max: 2 }, maxRent: 1200, rentBasis: 'per_bed' }, { answer: 'no' });
    const { replies } = await converse([FRIENDS, 'No, three.'], { interpret });
    expect(criteriaOf(replies[1])).toEqual({ ...KEPT, beds: { min: 3, max: 3 } });
  });

  it('reads yes-and-count answers by rules', () => {
    expect(readBedsAnswer('Yes, two bedrooms.')).toEqual({ answer: 'yes', beds: { min: 2, max: 2 } });
    expect(readBedsAnswer('no, 3')).toEqual({ answer: 'no', beds: { min: 3, max: 3 } });
    expect(readBedsAnswer('yes')).toEqual({ answer: 'yes' });
    expect(readBedsAnswer('yes, show me Busch instead')).toEqual({});
  });
});

describe('defect B: “under $X” excludes $X; other budget wording includes it', () => {
  const SICARD = 'nb-och-66-sicard'; // 2 bedrooms near College Ave at exactly $1,200 per bed

  it('leaves out a listing at exactly $1,200 per bed for “under $1,200 per person” (local rules)', async () => {
    const { last } = await converse(['Two bedrooms near College Ave under $1,200 per person']);
    expect(criteriaOf(last)?.budget).toEqual({ max: 1200, basis: 'per_bed', under: true });
    expect(ids(last)).not.toContain(SICARD);
    expect(last.kind === 'results' && last.matches.every(({ price }) => price.perBed! < 1200)).toBe(true);
    expect(last.text).toContain('under $1,200 per bed');
  });

  it('does the same when Gemini reads the budget', async () => {
    const interpret = gemini({ area: 'College Ave', beds: { min: 2, max: 2 }, maxRent: 1200, rentBasis: 'per_bed' });
    const { last } = await converse(['two bedrooms near college ave, less than $1,200 each'], { interpret });
    expect(ids(last)).not.toContain(SICARD);
    expect(last.text).toContain('under $1,200 per bed');
  });

  it.each([
    'Two bedrooms near College Ave up to $1,200 per bed',
    'Two bedrooms near College Ave, $1,200 per bed max',
    'Two bedrooms near College Ave at most $1,200 per bed',
    'Two bedrooms near College Ave, $1,200 per bed or less',
  ])('includes a listing at exactly the amount for “%s”', async message => {
    const { last } = await converse([message]);
    expect(criteriaOf(last)?.budget).toEqual({ max: 1200, basis: 'per_bed' });
    expect(ids(last)).toContain(SICARD);
    expect(last.text).toContain('up to $1,200 per bed');
  });

  it('keeps “under” through the basis question, and drops it with a new amount', async () => {
    const { replies } = await converse(['Two bedrooms near College Ave under $1,200', 'Rent per bed', 'make it up to $1,300']);
    expect(replies[0]).toMatchObject({ kind: 'question', text: 'Total rent or rent per bed?' });
    expect(criteriaOf(replies[1])?.budget).toEqual({ max: 1200, basis: 'per_bed', under: true });
    expect(criteriaOf(replies[2])?.budget).toEqual({ max: 1300, basis: 'per_bed' });
  });
});
