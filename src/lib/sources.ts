import marketData from '../data/imported-listings.json';
import tierData from '../data/source-tiers.json';
import type { Listing, ListingType } from '../types';
import type { ImportedListing } from '../../supabase/functions/_shared/price.ts';

export function marketOffer(row: ImportedListing, id: string, type: ListingType): Listing | null {
  if (row.price_monthly == null || row.price_monthly <= 0
    || (row.price_basis !== 'per_room' && row.price_basis !== 'per_unit')) return null;
  const date = row.checked_on ?? '';
  return {
    id, owner_id: 'market', title: row.complex_name || row.address || row.area || row.source_name,
    description: '', address: row.address || '', city: 'New Brunswick', state: 'NJ',
    neighborhood: row.area || '', price: row.price_monthly, beds: row.bedrooms ?? -1,
    baths: row.bathrooms ?? 0, sqft: row.square_feet ?? 0, listing_type: type,
    available_from: row.start_date || '', available_to: null, amenities: row.furnished ? ['Furnished'] : [],
    images: [], host_name: row.source_name, status: 'published', created_at: date,
    source: { name: row.source_name, tier: row.source_tier ?? 4, url: row.source_url, collectedOn: date,
      priceBasis: row.price_basis, priceMax: row.price_max ?? null, pricePerBed: row.price_per_bed,
      incomeRestricted: row.income_restricted === true, nearestCampus: row.nearest_campus },
  };
}

export const marketListings = marketData.flatMap(row => {
  if (row.source_tier == null || row.source_tier > 4) return [];
  return marketOffer(row, row.source_id, row.listing_kind === 'sublet' ? 'Sublease' : 'Lease') ?? [];
});
export type SourceTier = { tier: number; source: string; domain: string; kind: string; why_this_tier: string; how_we_use_it: string };
export const sourceTiers = tierData as SourceTier[];

export const TIERS: Record<number, { name: string; short: string; blurb: string }> = {
  1: { name: 'Official & landlord', short: 'Official', blurb: 'The price comes straight from whoever sets it: Rutgers, the landlord’s own site, or a licensed data provider.' },
  2: { name: 'School-partnered directory', short: 'Directory', blurb: 'Listing sites Rutgers points students to, or that pull from the manager’s own system. Landlords post themselves; units aren’t individually checked.' },
  3: { name: 'Listing site', short: 'Listing site', blurb: 'National marketplaces. Good coverage, but “starting at” prices and older listings are common.' },
  4: { name: 'Posted on RentCheck', short: 'Unverified', blurb: 'Posted by a student or owner here. Real prices, but nobody has verified them, so view in person before paying anything.' },
  5: { name: 'Don’t use', short: 'Avoid', blurb: 'Unverified copies or scam-shaped posts. Never shown as listings.' },
};

/** Posted listings carry no source and count as Tier 4. */
export const tierOf = (listing: Listing) => listing.source?.tier ?? 4;
export const isMarket = (listing: Listing) => Boolean(listing.source);

/** Monthly rent per bedroom (per bed for room-priced listings). Null when bedrooms aren't known. */
export function pricePerBed(listing: Listing): number | null {
  if (listing.source?.priceBasis === 'per_room') return listing.price;
  if (listing.source?.pricePerBed) return listing.source.pricePerBed;
  if (listing.beds < 0) return null;
  return Math.round(listing.price / Math.max(listing.beds, 1));
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

export type FairPrice = {
  perBed: number; median: number; low: number; high: number; ratio: number; count: number;
  matchedOn: string; verdict: 'way_under' | 'good_deal' | 'fair' | 'above' | 'overpriced';
};

/** Compare a listing's price per bed with reliable (Tier 1–3), available market listings. */
export function fairPrice(listing: Listing, pool: Listing[] = marketListings): FairPrice | null {
  const perBed = pricePerBed(listing);
  if (perBed == null) return null;
  const reliable = pool.filter(item => item.id !== listing.id && item.status === 'published' && tierOf(item) <= 3
    && !item.source?.incomeRestricted && pricePerBed(item) != null);
  let comps = reliable.filter(item => item.beds === listing.beds);
  let matchedOn = listing.beds === 0 ? 'studios' : `${listing.beds}-bedroom places`;
  if (comps.length < 4 || listing.source?.priceBasis === 'per_room') {
    comps = reliable;
    matchedOn = 'all reliable New Brunswick-area listings';
  }
  if (comps.length < 3) return null;
  const prices = comps.map(item => pricePerBed(item)!).sort((a, b) => a - b);
  const m = median(prices);
  const ratio = perBed / m;
  return {
    perBed, median: Math.round(m), ratio, count: comps.length, matchedOn,
    low: prices[Math.floor(prices.length * 0.25)], high: prices[Math.floor(prices.length * 0.75)],
    verdict: ratio < 0.6 ? 'way_under' : ratio < 0.9 ? 'good_deal' : ratio <= 1.1 ? 'fair' : ratio <= 1.3 ? 'above' : 'overpriced',
  };
}
