import { describe, expect, it } from 'vitest';
import type { Listing } from '../types';
import { statedOccupants } from './assistant';
import type { HelpContext } from './chatKnowledge';
import { replyToRenter } from './searchChat';

/**
 * "How much would each person pay if two of us shared this?" on a listing page. The split uses the
 * people the renter names, not the bedroom count, and a studio is never called a one-bedroom.
 */

function place(id: string, price: number, beds: number, source: Partial<NonNullable<Listing['source']>> = {}): Listing {
  return {
    id, title: id, address: `${id}, New Brunswick, NJ 08901`, price, beds, neighborhood: 'Downtown', owner_id: 'market', city: 'New Brunswick', state: 'NJ',
    description: '', baths: 1, sqft: 0, listing_type: 'Rental', available_from: '2026-12-01', available_to: null, amenities: [], images: [],
    host_name: 'Example catalog', status: 'published', created_at: '2026-12-01',
    source: { name: 'Example catalog', tier: 2, url: 'https://example.test', collectedOn: '2026-12-01', priceBasis: 'per_unit',
      priceMax: null, pricePerBed: null, incomeRestricted: false, nearestCampus: null, ...source },
  };
}
const STUDIO = place('130-easton', 1600, 0);
const TWO_BED = place('two-bed', 2400, 2);
const THREE_BED = place('three-bed', 3100, 3);
const ONE_BED = place('one-bed', 1500, 1);
const RANGE = place('range-studio', 1600, 0, { priceMax: 1900 });
const ROOM = place('room', 900, 3, { priceBasis: 'per_room' });
const UNKNOWN = place('unknown', 1800, -1);
const listings = [STUDIO, TWO_BED, THREE_BED, ONE_BED, RANGE, ROOM, UNKNOWN];
const HELP: HelpContext = { signedIn: false, email: null, demo: false, alertEmails: false, aiSearch: false };

async function ask(listing: Listing, question: string) {
  const turn = await replyToRenter({}, question, { listings, help: HELP, pageListingId: listing.id });
  // Answers about the page's listing start with its name ("130 Easton: ").
  return turn.reply.text.replace(`${listing.id}: `, '');
}

describe('splitting the rent by the people the renter names', () => {
  it('splits a studio between two people, and never calls it a one-bedroom', async () => {
    const text = await ask(STUDIO, 'How much would each person pay if two of us shared this apartment?');
    expect(text).toBe('$1,600 split equally between two people is $800 per person per month, assuming the landlord permits two occupants.');
    expect(text).not.toMatch(/bedroom/i);
  });

  it('uses the stated people rather than the bedrooms in a multi-bedroom apartment', async () => {
    expect(await ask(TWO_BED, 'How much would each person pay if three of us shared this?'))
      .toBe('$2,400 split equally between three people is $800 per person per month, assuming the landlord permits three occupants.');
    expect(await ask(THREE_BED, 'what would the rent be per person if 2 of us took this'))
      .toBe('$3,100 split equally between two people is $1,550 per person per month, assuming the landlord permits two occupants.');
    expect(await ask(ONE_BED, 'how much per person if it is split between 2 people?')).toContain('$750 per person per month');
  });

  it('says "about" when the split isn’t exact', async () => {
    expect(await ask(THREE_BED, 'how much each if 3 of us share this')).toContain('is about $1,033 per person per month');
  });

  it('reads written and numeric counts', async () => {
    for (const phrase of ['two of us', '2 of us', 'split it 2 ways', 'me and my roommate', 'me and one friend', 'split between two people', 'for 2 people']) {
      expect(await ask(STUDIO, `How much per person if it’s ${phrase}?`)).toContain('$800 per person per month');
    }
    expect(await ask(STUDIO, 'how much each if me and two friends split it')).toContain('about $533 per person per month');
  });

  it('keeps the price-range disclaimer', async () => {
    const text = await ask(RANGE, 'How much would each person pay if two of us shared this apartment?');
    expect(text).toContain('$1,600 split equally between two people is $800 per person per month');
    expect(text).toContain('That uses the starting price; the listing goes up to $1,900 a month depending on the unit, which would be $950 per person.');
  });

  it('answers for one person, and for a stated count even when the bedrooms are unknown', async () => {
    expect(await ask(STUDIO, 'what would one person pay per person if just 1 of us took this')).toBe('For one person it’s the full $1,600 a month.');
    expect(await ask(UNKNOWN, 'how much each if two of us share this')).toContain('$900 per person per month');
  });

  it('leaves a per-bed listing as it was', async () => {
    expect(await ask(ROOM, 'how much per person if two of us share this')).toBe('This is already priced per bed: $900 a month each.');
  });

  it('keeps the listing in context for the next question', async () => {
    const first = await replyToRenter({}, 'How much would each person pay if two of us shared this apartment?', { listings, help: HELP, pageListingId: STUDIO.id });
    const next = await replyToRenter(first.state, 'is it furnished?', { listings, help: HELP, pageListingId: STUDIO.id });
    expect(next.reply.text).toMatch(/furnished/i);
  });
});

describe('when the number of people isn’t clear', () => {
  it('asks how many instead of assuming the bedrooms, for a studio', async () => {
    const text = await ask(STUDIO, 'How much per person if we split this?');
    expect(text).toBe('This is a studio at $1,600 a month. Tell me how many people would share it and I’ll split the rent.');
    expect(text).not.toMatch(/one-bedroom|1 bedroom/i);
  });

  it('describes bedroom pricing as per bedroom, not per person, and asks', async () => {
    expect(await ask(TWO_BED, 'How much per person if we split this?'))
      .toBe('$2,400 across 2 bedrooms is about $1,200 per bedroom, which is per person if each of you takes one. Tell me how many people would share it and I’ll split the rent.');
    expect(await ask(ONE_BED, 'what is the rent per person for this?')).toBe('This one-bedroom is $1,500 a month. Tell me how many people would share it and I’ll split the rent.');
  });

  it('does not count "two roommates" as a total, since it could mean two or three people', async () => {
    expect(statedOccupants('how much if i live with two roommates')).toBeUndefined();
    expect(await ask(STUDIO, 'how much each if I live with two roommates in this?')).toContain('Tell me how many people would share it');
  });

  it('asks when the counts disagree or are vague', async () => {
    for (const question of ['how much each if two of us or three of us share this', 'how much per person if a few of us share this', 'how much each if 2 of us split this 3 ways']) {
      const text = await ask(STUDIO, question);
      expect(text).toContain('more than one number of people');
      expect(text).not.toContain('per person per month');
    }
  });

  it('asks again for a count that can’t be right', async () => {
    expect(await ask(STUDIO, 'how much each if 0 of us share this')).toContain('or one I can’t use');
    expect(await ask(STUDIO, 'how much each if 40 of us share this')).toContain('or one I can’t use');
  });

  it('ignores bedroom and bathroom counts', () => {
    expect(statedOccupants('what is the rent per person for a 2 bedroom between 2 and 3 bedrooms')).toBeUndefined();
    expect(statedOccupants('per person for 2 bedrooms')).toBeUndefined();
  });
});
