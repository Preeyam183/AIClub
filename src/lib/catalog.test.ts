import { describe, expect, it } from 'vitest';
import { demoListings } from '../data/demo';
import { demoCatalog, filterCatalog, importedSearchListings, sourceLink } from './catalog';
import type { BrowseFilters, ImportedListing } from './catalog';
import { defaultFilters } from './listings';
import { checkPrice, eligibleComparables } from './priceCheck';

const filters: BrowseFilters = { ...defaultFilters, source: 'all', campus: '' };
const row: ImportedListing = {
  ...demoCatalog[0], source_id: 'fixture', price_monthly: 2000, price_per_bed: 1000,
  price_basis: 'per_unit', bedrooms: 2, checked_on: '2026-11-18', source_tier: 2,
  status: 'active', area: 'College Ave', nearest_campus: 'College Ave',
  income_restricted: false, eligibility_restricted: false,
};
const now = new Date('2026-12-03T12:00:00Z');

describe('unified catalog', () => {
  it('preserves both listing variants and applies shared search, budget and source filters', () => {
    expect(filterCatalog(demoListings, [row], filters).map(entry => entry.kind)).toContain('landlord');
    expect(filterCatalog(demoListings, [row], { ...filters, source: 'imported', campus: 'College Ave', beds: '2' }))
      .toEqual([{ kind: 'imported', listing: row }]);
    expect(filterCatalog([], [row], { ...filters, maxPrice: '1999' })).toEqual([]);
    expect(filterCatalog([], [row], { ...filters, pets: true })).toEqual([]);
  });

  it('keeps imported comparables without source links out of browse and sorts unknown prices last', () => {
    const missing = { ...row, source_id: 'missing', source_url: null };
    const unknownPrice = { ...row, source_id: 'unknown-price', price_monthly: null };
    expect(filterCatalog([], [missing, unknownPrice, row], { ...filters, sort: 'price-desc' }))
      .toEqual([{ kind: 'imported', listing: row }, { kind: 'imported', listing: unknownPrice }]);
    expect(sourceLink('javascript:void(0)')).toBeNull();
    expect(sourceLink('https://someone@example.test/')).toBeNull();
  });

  it('gives chat active, priced catalog offers and keeps their source links and rent basis', () => {
    const room = { ...row, source: 'other', price_basis: 'per_room', price_monthly: 850 };
    expect(importedSearchListings([
      row, room, { ...row, status: 'inactive' }, { ...row, price_monthly: null },
      { ...row, source_url: 'javascript:void(0)' },
    ])).toMatchObject([
      { id: `${row.source}:${row.source_id}`, price: 2000, source: { priceBasis: 'per_unit', url: row.source_url } },
      { id: 'other:fixture', price: 850, source: { priceBasis: 'per_room', url: row.source_url } },
    ]);
  });
});

describe('price comparisons', () => {
  it('excludes stale, inactive, restricted, low-trust and unusable data', () => {
    expect(eligibleComparables([
      row, { ...row, status: 'inactive' }, { ...row, checked_on: '2026-06-02' },
      { ...row, source_tier: 4 }, { ...row, income_restricted: true },
      { ...row, eligibility_restricted: true }, { ...row, price_per_bed: null },
      { ...row, checked_on: null }, { ...row, checked_on: '2026-12-04' },
    ], now)).toEqual([row]);
  });

  it('uses four matching comparables and widens the match when needed', () => {
    const comparableRows = [800, 1000, 1100, 1300].map((price, index) => ({
      ...row, source_id: String(index), price_per_bed: price,
    }));
    const input = { price: 2000, bedrooms: 2, area: 'College Ave', basis: 'per_unit' as const };
    expect(checkPrice(comparableRows, input, now)).toMatchObject({
      pricePerBed: 1000, count: 4, median: 1050, low: 950, high: 1150, matchedOn: '2-bedroom listings in College Ave',
    });
    expect(checkPrice(comparableRows, { ...input, area: 'Busch' }, now)?.matchedOn).toBe('2-bedroom listings');
    expect(checkPrice(comparableRows, { ...input, bedrooms: null }, now)).toBeNull();
    expect(checkPrice(comparableRows.slice(0, 3), input, now)).toBeNull();
  });
});
