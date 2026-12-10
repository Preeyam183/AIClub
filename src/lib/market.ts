import { catalogId, importedListingPath, importedRent, importedTitle, sourceLink } from './catalog';
import { readMeta } from './listingMeta';
import type { CatalogEntry, ImportedListing } from './catalog';
import { checkPrice } from './priceCheck';
import type { PriceEstimate } from './priceCheck';
import { locate, nearestCampus } from './geo';
import type { Placed } from './geo';
import { tierOf } from './sources';
import type { ListingType } from '../types';

const MAPS_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;
/** A real street photo of the building from Google Street View, when a Maps key is configured. */
export function streetPhoto(address: string | null, area: string) {
  if (!MAPS_KEY || !address || !/^\d/.test(address)) return null;
  const place = /new brunswick|highland park|piscataway|, nj/i.test(address) ? address : `${address}, ${area.includes('Park') ? 'Highland Park' : 'New Brunswick'}, NJ`;
  return `https://maps.googleapis.com/maps/api/streetview?size=640x400&fov=80&source=outdoor&return_error_code=true&location=${encodeURIComponent(place)}&key=${MAPS_KEY}`;
}

export type Verdict = 'too_low' | 'good_deal' | 'fair' | 'above' | 'overpriced';
export const VERDICTS: Record<Verdict, { label: string; short: string; note: string }> = {
  too_low: { label: 'Suspiciously low', short: 'Too low', note: 'Far below similar places. Common in scams: see it in person before paying anything.' },
  good_deal: { label: 'Good deal', short: 'Good deal', note: 'Below what similar places ask.' },
  fair: { label: 'Fair price', short: 'Fair', note: 'In line with similar places.' },
  above: { label: 'Above market', short: 'High', note: 'Above similar places. Ask what’s included, or negotiate.' },
  overpriced: { label: 'Overpriced', short: 'Overpriced', note: 'Well above similar places.' },
};

export type Check = { estimate: PriceEstimate; verdict: Verdict; ratio: number };

export type Row = {
  key: string;
  kind: 'landlord' | 'imported';
  id: string;
  href: string;
  title: string;
  address: string;
  area: string;
  type: ListingType;
  price: number | null;
  priceMax: number | null;
  basisLabel: string;
  perBed: number | null;
  beds: number | null;
  baths: number | null;
  sqft: number | null;
  tier: number;
  sourceName: string;
  sourceUrl: string | null;
  checked: string | null;
  image: string | null;
  furnished: boolean;
  restricted: boolean;
  at: Placed | null;
  campus: { short: string; minutes: number } | null;
  check: Check | null;
  entry: CatalogEntry;
};

const KINDS: Record<string, ListingType> = { lease_takeover: 'Lease', sublet: 'Sublease', room_for_rent: 'Rental', unit_for_rent: 'Rental' };

export function verdictFor(ratio: number): Verdict {
  return ratio < 0.6 ? 'too_low' : ratio < 0.9 ? 'good_deal' : ratio <= 1.1 ? 'fair' : ratio <= 1.3 ? 'above' : 'overpriced';
}

/** The comparison date: in demo mode, the newest snapshot date so the bundled data never goes stale. */
export function comparisonDate(rows: ImportedListing[], demo: boolean) {
  if (!demo) return new Date();
  const latest = rows.reduce((date, row) => row.checked_on && row.checked_on > date ? row.checked_on : date, '');
  return latest ? new Date(`${latest}T00:00:00Z`) : new Date();
}

function check(pool: ImportedListing[], selfKey: string | null, input: Parameters<typeof checkPrice>[1], now: Date): Check | null {
  const others = selfKey ? pool.filter(row => catalogId(row) !== selfKey) : pool;
  const estimate = checkPrice(others, input, now);
  if (!estimate) return null;
  const ratio = estimate.pricePerBed / estimate.median;
  return { estimate, ratio, verdict: verdictFor(ratio) };
}

export function toRow(entry: CatalogEntry, pool: ImportedListing[], now: Date): Row {
  if (entry.kind === 'landlord') {
    const listing = entry.listing;
    const at = locate({ id: listing.id, address: listing.address, area: listing.neighborhood || listing.city });
    const campus = at ? nearestCampus(at) : null;
    const beds = listing.beds >= 0 ? listing.beds : null;
    // A single/double/triple room is priced per person, so compare it to per-room rents, not whole units.
    // \b so "2-bedroom apartment" ("bedroom" contains "room") isn't mistaken for a room.
    const room = /\broom\b/i.test(readMeta(listing).unitType);
    return {
      key: `landlord:${listing.id}`, kind: 'landlord', id: listing.id, href: `/listings/${listing.id}`,
      title: listing.title, address: listing.address || listing.title, area: listing.neighborhood || listing.city,
      type: listing.listing_type, price: listing.price, priceMax: null, basisLabel: room ? 'room' : 'month',
      perBed: room ? listing.price : beds == null ? null : Math.round(listing.price / Math.max(beds, 1)), beds, baths: listing.baths || null,
      sqft: listing.sqft || null, tier: tierOf(listing), sourceName: 'Posted on RentCheck', sourceUrl: null,
      checked: listing.created_at?.slice(0, 10) || null, image: listing.images[0] ?? null,
      furnished: listing.amenities.includes('Furnished'), restricted: false, at,
      campus: campus && { short: campus.short, minutes: campus.minutes },
      check: room ? check(pool, null, { price: listing.price, basis: 'per_room', bedrooms: null, area: listing.neighborhood }, now)
        : beds == null ? null : check(pool, null, { price: listing.price, basis: 'per_unit', bedrooms: beds, area: listing.neighborhood }, now),
      entry,
    };
  }
  const row = entry.listing;
  const key = catalogId(row);
  const at = locate({ id: key, address: row.address, area: row.area, zip: row.zip_code, campus: row.nearest_campus });
  const campus = at ? nearestCampus(at) : null;
  const { basis } = importedRent(row);
  const priceable = row.price_monthly != null && (row.price_basis === 'per_room' || row.price_basis === 'per_unit')
    && (row.price_basis === 'per_room' || row.bedrooms != null);
  return {
    key, kind: 'imported', id: key, href: importedListingPath(row), title: importedTitle(row),
    address: row.address?.replace(/, New Brunswick, NJ.*$|, NJ \d{5}$/, '') || importedTitle(row),
    area: row.area || row.nearest_campus || 'Greater New Brunswick', type: KINDS[row.listing_kind] ?? 'Rental',
    price: row.price_monthly, priceMax: row.price_max != null && row.price_monthly != null && row.price_max > row.price_monthly ? row.price_max : null,
    basisLabel: basis.includes('room') ? 'room' : 'month', perBed: row.price_per_bed, beds: row.bedrooms, baths: row.bathrooms ?? null,
    sqft: row.square_feet ?? null, tier: row.source_tier ?? 4, sourceName: row.source_name, sourceUrl: sourceLink(row.source_url),
    checked: row.checked_on, image: streetPhoto(row.address, row.area || ''), furnished: row.furnished === true,
    restricted: row.income_restricted === true || row.eligibility_restricted === true, at,
    campus: campus && { short: campus.short, minutes: campus.minutes },
    check: priceable ? check(pool, key, { price: row.price_monthly!, basis: row.price_basis as 'per_room' | 'per_unit', bedrooms: row.bedrooms, area: row.area || '' }, now) : null,
    entry,
  };
}

export type Pulse = { median: number | null; low: number | null; high: number | null; live: number; trusted: number; sources: number; cheapest: Row | null };

export function pulse(rows: Row[]): Pulse {
  const perBed = rows.filter(row => row.tier <= 3 && !row.restricted && row.perBed).map(row => row.perBed!).sort((a, b) => a - b);
  const at = (fraction: number) => perBed.length ? perBed[Math.floor((perBed.length - 1) * fraction)] : null;
  const fair = rows.filter(row => row.check && row.check.verdict !== 'too_low' && row.perBed)
    .sort((a, b) => a.perBed! - b.perBed!);
  return {
    median: at(0.5), low: at(0.25), high: at(0.75), live: rows.length,
    trusted: rows.filter(row => row.tier <= 2).length,
    sources: new Set(rows.map(row => row.sourceName)).size,
    cheapest: fair[0] ?? null,
  };
}

export const shortDate = (value: string | null) => value
  ? new Date(`${value.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—';

/** Apply admin decisions: hidden listings drop out (unless keepHidden), photos and tier overrides apply. */
export function applyAdmin(rows: Row[], admin: Record<string, { status?: string; photo?: string; tier?: number }>, keepHidden = false): Row[] {
  return rows.flatMap(row => {
    const entry = admin[row.key];
    if (!entry) return [row];
    if (entry.status === 'hidden' && !keepHidden) return [];
    return [{ ...row, image: entry.photo ?? row.image, tier: entry.tier ?? row.tier }];
  });
}
