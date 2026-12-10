/**
 * Extra listing details (unit type, utilities) that ride inside the existing
 * `amenities` text[] column as prefixed entries, so no schema change or edge
 * function redeploy is needed. Everything that shows amenities should go
 * through `readMeta` so the prefixed entries never leak into the UI.
 */
import type { Listing } from '../types';

export const UNIT_TYPES = [
  'Studio',
  'Private room (single)',
  'Shared room (double)',
  'Shared room (triple)',
  '1-bedroom apartment',
  '2-bedroom apartment',
  '3-bedroom apartment',
  '4+ bedroom apartment',
  'House',
  'Townhouse',
  'Basement unit',
  'Loft',
] as const;

export const UTILITIES = ['Electric', 'Gas', 'Heat', 'Water & sewer', 'Trash', 'Internet / Wi-Fi', 'Cable TV'] as const;
/** If all of these are included, the listing also counts as "Utilities included" for filters and the assistant. */
const CORE_UTILITIES = ['Electric', 'Gas', 'Heat', 'Water & sewer'];

export const AMENITY_PRESETS = ['Furnished', 'Pet friendly', 'In-unit laundry', 'Laundry in building', 'Parking', 'Air conditioning', 'Dishwasher', 'Balcony', 'Gym', 'Elevator', 'Near bus stop', 'Study space'];

const UNIT = 'Unit type: ';
const UTIL = 'Utility included: ';
const COST = 'Utilities est. $';
export const MAX_CUSTOM = 40;

export interface ListingMeta {
  unitType: string;
  /** Utilities included in rent. */
  utilities: string[];
  /** Typical monthly cost of utilities the tenant pays, or null if not given. */
  utilityCost: number | null;
  /** Plain amenities, without the prefixed entries. */
  amenities: string[];
}

export function readMeta(listing: Pick<Listing, 'amenities'> | string[]): ListingMeta {
  const list = Array.isArray(listing) ? listing : listing.amenities;
  const meta: ListingMeta = { unitType: '', utilities: [], utilityCost: null, amenities: [] };
  for (const raw of list) {
    if (raw.startsWith(UNIT)) meta.unitType = raw.slice(UNIT.length);
    else if (raw.startsWith(UTIL)) meta.utilities.push(raw.slice(UTIL.length));
    else if (raw.startsWith(COST)) {
      const value = Number(raw.slice(COST.length).replace(/[^\d]/g, ''));
      meta.utilityCost = Number.isFinite(value) ? value : null;
    } else meta.amenities.push(raw);
  }
  return meta;
}

export function writeMeta(meta: ListingMeta): string[] {
  const clean = (value: string) => value.replace(/\s+/g, ' ').trim().slice(0, MAX_CUSTOM);
  const amenities = unique(meta.amenities.map(clean).filter(item => item && item !== 'Utilities included'));
  const utilities = unique(meta.utilities.map(clean).filter(Boolean));
  const out = [...amenities];
  if (CORE_UTILITIES.every(item => utilities.includes(item))) out.push('Utilities included');
  if (meta.unitType.trim()) out.push(UNIT + clean(meta.unitType));
  out.push(...utilities.map(item => UTIL + item));
  if (meta.utilityCost !== null && meta.utilityCost > 0) out.push(COST + Math.round(meta.utilityCost) + '/mo');
  return out;
}

const SHORT: Record<string, string> = {
  'Private room (single)': 'Single room', 'Shared room (double)': 'Double room', 'Shared room (triple)': 'Triple room',
  '1-bedroom apartment': '1 bed', '2-bedroom apartment': '2 beds', '3-bedroom apartment': '3 beds', '4+ bedroom apartment': '4+ beds',
};

/** Short label for cards: the unit type when given, else bedrooms. */
export function unitLabel(listing: Pick<Listing, 'amenities' | 'beds'>): string {
  const { unitType } = readMeta(listing);
  if (unitType) return SHORT[unitType] ?? unitType;
  return listing.beds === 0 ? 'Studio' : `${listing.beds} bed${listing.beds > 1 ? 's' : ''}`;
}

function unique(items: string[]) {
  const seen = new Set<string>();
  return items.filter(item => { const key = item.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; });
}
