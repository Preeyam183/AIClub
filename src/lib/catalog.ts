import snapshot from '../data/imported-listings.json';
import type { Filters, Listing, ListingType } from '../types';
import { marketOffer, pricePerBed, tierOf } from './sources';
import { filterListings } from './listings';
import { supabase } from './supabase';

import type { ImportedListing } from '../../supabase/functions/_shared/price.ts';
export type { ImportedListing } from '../../supabase/functions/_shared/price.ts';

export type CatalogSource = 'all' | 'landlord' | 'imported';
export type BrowseFilters = Filters & { campus: string; source: CatalogSource };
export type CatalogEntry =
  | { kind: 'landlord'; listing: Listing }
  | { kind: 'imported'; listing: ImportedListing };

export const campusAreas = ['College Ave', 'Cook/Douglass', 'Busch', 'Livingston'];
export const demoCatalog: ImportedListing[] = snapshot;
export const catalogId = (row: ImportedListing) => `${row.source}:${row.source_id}`;
export const importedTitle = (row: ImportedListing) => row.complex_name || row.address || row.area || row.source_name;

const importedKinds: Record<string, ListingType> = {
  lease_takeover: 'Lease', sublet: 'Sublease', room_for_rent: 'Rental', unit_for_rent: 'Rental',
};

export function sourceLink(value: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

const isBrowsableOffer = (row: ImportedListing) =>
  row.status === 'active' && (row.source_tier ?? 4) <= 4 && Boolean(sourceLink(row.source_url));

/** Use the same active offers as Browse, with a known price and rent basis for comparison. */
export function importedSearchListings(rows: ImportedListing[]): Listing[] {
  return rows.flatMap(row => {
    const type = importedKinds[row.listing_kind];
    if (!type || !isBrowsableOffer(row)) return [];
    return marketOffer(row, catalogId(row), type) ?? [];
  });
}

export async function fetchImportedCatalog(signal: AbortSignal): Promise<ImportedListing[]> {
  if (!supabase) return demoCatalog;
  const rows: ImportedListing[] = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase.from('rentcheck_imported_catalog').select('*')
      .order('source').order('source_id').range(offset, offset + pageSize - 1).abortSignal(signal);
    if (error) throw new Error(error.message);
    rows.push(...(data as ImportedListing[]));
    if (data.length < pageSize) return rows;
  }
}

export function filterCatalog(listings: Listing[], imported: ImportedListing[], filters: BrowseFilters): CatalogEntry[] {
  const campus = filters.campus.toLowerCase();
  const query = filters.query.trim().toLowerCase();
  const entries: CatalogEntry[] = [];
  if (filters.source !== 'imported') {
    const campusListings = campus ? listings.filter(row => row.neighborhood.toLowerCase().includes(campus)) : listings;
    entries.push(...filterListings(campusListings, filters).map(listing => ({ kind: 'landlord' as const, listing })));
  }
  if (filters.source !== 'landlord') {
    const matches = imported.filter(row => {
      if (!isBrowsableOffer(row)) return false;
      if (filters.maxTier && (row.source_tier ?? 4) > Number(filters.maxTier)) return false;
      if (campus && ![row.nearest_campus, row.area].some(value => value?.toLowerCase().includes(campus))) return false;
      if (query && ![importedTitle(row), row.address, row.area, row.nearest_campus, row.zip_code,
        row.source_name].some(value => value?.toLowerCase().includes(query))) return false;
      if (filters.type !== 'All places' && importedKinds[row.listing_kind] !== filters.type) return false;
      if (filters.maxPrice && (row.price_monthly == null || row.price_monthly > Number(filters.maxPrice))) return false;
      if (filters.beds && (row.bedrooms == null || (filters.beds === '3'
        ? row.bedrooms < 3 : row.bedrooms !== Number(filters.beds)))) return false;
      if (filters.moveIn && (!row.start_date || row.start_date > filters.moveIn)) return false;
      if (filters.furnished && row.furnished !== true) return false;
      return !filters.pets;
    });
    matches.sort((a, b) => (b.checked_on || '').localeCompare(a.checked_on || ''));
    entries.push(...matches.map(listing => ({ kind: 'imported' as const, listing })));
  }
  if (filters.sort === 'reliable') {
    const tier = (entry: CatalogEntry) => entry.kind === 'landlord' ? tierOf(entry.listing) : entry.listing.source_tier ?? 4;
    entries.sort((a, b) => tier(a) - tier(b));
  }
  if (['price-asc', 'price-desc', 'per-bed'].includes(filters.sort)) {
    const price = (entry: CatalogEntry) => filters.sort === 'per-bed'
      ? entry.kind === 'landlord' ? pricePerBed(entry.listing) : entry.listing.price_per_bed
      : entry.kind === 'landlord' ? entry.listing.price : entry.listing.price_monthly;
    const direction = filters.sort === 'price-asc' ? 1 : -1;
    entries.sort((a, b) => {
      const left = price(a), right = price(b);
      if (left == null) return right == null ? 0 : 1;
      if (right == null) return -1;
      return (left - right) * direction;
    });
  }
  return entries;
}
