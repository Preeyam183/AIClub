import { describe, expect, it } from 'vitest';
import { fairPrice, marketListings, sourceTiers, tierOf } from './sources';
import { defaultFilters, filterListings } from './listings';
import { pricePerBed } from './sources';
import { answerQuestion } from './assistant';

describe('market listings', () => {
  it('imports real listings with a tier 1–4 source and no tier 5', () => {
    expect(marketListings.length).toBeGreaterThan(100);
    for (const l of marketListings) {
      expect(l.source?.url).toMatch(/^https?:\/\//);
      expect(tierOf(l)).toBeGreaterThanOrEqual(1);
      expect(tierOf(l)).toBeLessThanOrEqual(4);
    }
    expect(sourceTiers.some(s => s.tier === 5)).toBe(true);
  });

  it('filters by reliability and origin, and sorts per bed', () => {
    const tier1 = filterListings(marketListings, { ...defaultFilters, maxTier: '1' });
    expect(tier1.length).toBeGreaterThan(0);
    expect(tier1.every(l => tierOf(l) === 1)).toBe(true);
    const sorted = filterListings(marketListings.filter(l => l.beds > 0), { ...defaultFilters, sort: 'per-bed' });
    const perBed = sorted.map(l => pricePerBed(l)!);
    expect(perBed).toEqual([...perBed].sort((a, b) => a - b));
  });

  it('price-checks a listing against the market', () => {
    const listing = marketListings.find(l => l.beds > 0 && fairPrice(l))!;
    const check = fairPrice(listing)!;
    expect(check.count).toBeGreaterThan(3);
    expect(check.low).toBeLessThanOrEqual(check.median);
    expect(['way_under', 'good_deal', 'fair', 'above', 'overpriced']).toContain(check.verdict);
  });

  it('assistant answers fair-price and legit questions without a tour', () => {
    const listing = marketListings.find(l => l.beds > 0 && fairPrice(l))!;
    expect(answerQuestion('is this a fair price?', { listing, facts: null, tourAvailable: false }).text).toMatch(/per bed/);
    expect(answerQuestion('is this listing legit?', { listing, facts: null, tourAvailable: false }).text).toMatch(/Tier \d/);
    expect(answerQuestion('how big is the bedroom?', { listing, facts: null, tourAvailable: false }).text).toMatch(/doesn’t have a 3D tour/);
  });
});
