import { describe, expect, it } from 'vitest';
import { demoListings } from '../data/demo';
import { toRow } from './market';
import { writeMeta } from './listingMeta';
import type { Listing } from '../types';

const row = (unitType: string, price: number, beds: number) => {
  const listing = { ...demoListings[0], price, beds, amenities: writeMeta({ unitType, utilities: [], utilityCost: null, amenities: [] }) } as Listing;
  return toRow({ kind: 'landlord', listing } as never, [], new Date('2026-12-10'));
};

describe('a posted listing is priced per room only when it is a room', () => {
  it.each(['1-bedroom apartment', '2-bedroom apartment', '3-bedroom apartment', '4+ bedroom apartment', 'Studio', 'House', 'Townhouse', 'Loft', 'Basement unit'])('%s is priced per month for the whole unit', unitType => {
    const result = row(unitType, 2000, 2);
    expect(result.basisLabel).toBe('month');
    expect(result.perBed).toBe(1000); // $2,000 across 2 bedrooms
  });
  it.each(['Private room (single)', 'Shared room (double)', 'Shared room (triple)'])('%s is priced per room', unitType => {
    const result = row(unitType, 900, 1);
    expect(result.basisLabel).toBe('room');
    expect(result.perBed).toBe(900);
  });
});
