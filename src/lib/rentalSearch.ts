import type { Listing, ListingType } from '../types';
import { bedroomLabel, money } from './listings';
import { pricePerBed } from './sources';

/**
 * Listing matching for a renter's search, independent of any UI. Criteria are plain JSON, so a
 * search can be saved (for example as an email alert) and re-run later against new listings.
 */
export type RentBasis = 'total' | 'per_bed';

export interface SearchCriteria {
  /** A place name: neighborhood, street, city or nearest campus, e.g. "College Ave". */
  area?: string;
  /** Bedroom range; studio = { min: 0, max: 0 }, "3+" = { min: 3 }. */
  beds?: { min: number; max?: number };
  /** The most the renter will pay each month, either for the whole unit or per bed. */
  budget?: { max: number; basis: RentBasis };
  listingType?: ListingType;
  furnished?: boolean;
  pets?: boolean;
  /** Only rooms rented individually (listings priced per room), not whole apartments. */
  roomsOnly?: boolean;
}

export interface ListingPrice {
  /** Rent for the whole unit, or null when only a room (per-bed) price is listed. */
  monthly: number | null;
  /** Rent per bed, or null when the bedroom count isn't known. */
  perBed: number | null;
  /** The listed price is the low end of a range ("starting at"). */
  starting: boolean;
}

export interface ListingMatch { listing: Listing; price: ListingPrice }
export interface SearchResult {
  matches: ListingMatch[];
  /** Listings that met every other criterion but list only a room price against a total-rent budget. */
  roomOnlyExcluded: number;
}

export function listingPrice(listing: Listing): ListingPrice {
  const roomOnly = listing.source?.priceBasis === 'per_room';
  return { monthly: roomOnly ? null : listing.price, perBed: pricePerBed(listing), starting: Boolean(listing.source?.priceMax) };
}

const ABBREVIATIONS: Record<string, string> = { avenue: 'ave', av: 'ave', street: 'st', road: 'rd', lane: 'ln', place: 'pl', drive: 'dr', boulevard: 'blvd', square: 'sq', court: 'ct' };
/** Lowercase, strip punctuation and shorten street words so "College Avenue" and "college ave." compare equal. */
export function normalizePlace(text: string): string {
  return text.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').map(word => ABBREVIATIONS[word] ?? word).join(' ');
}

export function matchesArea(listing: Listing, area: string): boolean {
  const keys = area.split('/').map(normalizePlace).filter(Boolean);
  const fields = [listing.title, listing.address, listing.neighborhood, listing.city, listing.source?.nearestCampus ?? ''].map(value => ` ${normalizePlace(value)} `);
  return keys.some(key => fields.some(field => field.includes(` ${key} `)));
}

const streetOf = (address: string) => address.replace(/\s+(?:unit|apt|suite|#).*$/i, '').replace(/^\s*[\d-]+[a-z]?\s+/i, '').trim();

/** Place names found in the listings, most specific first (neighborhoods, campuses and streets before cities). */
export function knownAreas(listings: Listing[]): string[] {
  // Count each spelling so the label is the one most listings use ("College Ave" over "College Avenue").
  const spellings = new Map<string, Map<string, number>>();
  const count = (name: string) => {
    const key = normalizePlace(name);
    if (key.length < 3) return;
    const names = spellings.get(key) ?? new Map<string, number>();
    names.set(name, (names.get(name) ?? 0) + 1);
    spellings.set(key, names);
  };
  const cityKeys = new Set(listings.map(listing => normalizePlace(listing.city)));
  for (const listing of listings) [listing.city, listing.neighborhood, listing.source?.nearestCampus ?? '', streetOf(listing.address)].forEach(count);
  const label = (key: string) => [...spellings.get(key)!].sort((a, b) => b[1] - a[1])[0][0];
  const keys = [...spellings.keys()].sort((a, b) => b.length - a.length);
  return [...keys.filter(key => !cityKeys.has(key)), ...keys.filter(key => cityKeys.has(key))].map(label);
}

function fitsBudget(price: ListingPrice, budget: NonNullable<SearchCriteria['budget']>) {
  const amount = budget.basis === 'total' ? price.monthly : price.perBed;
  return amount != null && amount <= budget.max;
}

function sortValue(price: ListingPrice, basis?: RentBasis) {
  const value = basis === 'total' ? price.monthly : basis === 'per_bed' ? price.perBed : price.perBed ?? price.monthly;
  return value ?? Infinity;
}

/** Published listings that meet every criterion, cheapest first by the budget's basis. */
export function searchListings(listings: Listing[], criteria: SearchCriteria): SearchResult {
  const { area, beds, budget, listingType, furnished, pets, roomsOnly } = criteria;
  const candidates = listings.filter(listing => listing.status === 'published')
    .filter(listing => !area || matchesArea(listing, area))
    .filter(listing => !beds || (listing.beds >= 0 && listing.beds >= beds.min && (beds.max === undefined || listing.beds <= beds.max)))
    .filter(listing => !listingType || listing.listing_type === listingType)
    .filter(listing => !furnished || listing.amenities.includes('Furnished'))
    .filter(listing => !pets || listing.amenities.includes('Pet friendly'))
    .filter(listing => !roomsOnly || listing.source?.priceBasis === 'per_room')
    .map(listing => ({ listing, price: listingPrice(listing) }));
  const matches = candidates.filter(match => !budget || fitsBudget(match.price, budget))
    .sort((a, b) => sortValue(a.price, budget?.basis) - sortValue(b.price, budget?.basis));
  const roomOnlyExcluded = budget?.basis === 'total'
    ? candidates.filter(({ price }) => price.monthly == null && price.perBed != null && price.perBed <= budget.max).length
    : 0;
  return { matches, roomOnlyExcluded };
}

export function hasCriteria(criteria: SearchCriteria) {
  return Object.values(criteria).some(value => value !== undefined && value !== false);
}

function bedsLabel(beds: NonNullable<SearchCriteria['beds']>) {
  if (beds.max === 0) return 'studios';
  if (beds.max === undefined) return `${beds.min}+ bedrooms`;
  if (beds.min === beds.max) return `${beds.min} bedroom${beds.min === 1 ? '' : 's'}`;
  return `${beds.min}–${beds.max} bedrooms`;
}

/** "2 bedrooms near College Ave, up to $1,200 per bed" */
export function describeCriteria(criteria: SearchCriteria): string {
  const head = [criteria.beds ? bedsLabel(criteria.beds) : criteria.roomsOnly ? 'rooms' : 'places', criteria.area && `near ${criteria.area}`].filter(Boolean).join(' ');
  const tail = [
    criteria.budget && `up to ${money(criteria.budget.max)} ${criteria.budget.basis === 'total' ? 'total rent' : 'per bed'}`,
    criteria.furnished && 'furnished',
    criteria.pets && 'pet friendly',
    criteria.listingType && `${criteria.listingType.toLowerCase()}s only`,
    criteria.roomsOnly && criteria.beds && 'rooms only',
  ].filter(Boolean);
  return [head, ...tail].join(', ');
}

/** "Starting at $2,100/month · $1,050 per bed" */
export function priceLabel(price: ListingPrice): string {
  const parts = [
    price.monthly != null && `${money(price.monthly)}/month`,
    price.perBed != null && price.perBed !== price.monthly && `${money(price.perBed)} per bed${price.monthly == null ? ' (room price)' : ''}`,
  ].filter(Boolean);
  return `${price.starting ? 'Starting at ' : ''}${parts.join(' · ')}`;
}

/** How the chat names a listing in a sentence: collected listings' titles include the address; posted ones are headlines. */
export const listingName = (listing: Listing) => listing.source ? listing.title : listing.address;

export const matchSummary = (listing: Listing) => `${bedroomLabel(listing.beds)} · ${listing.address}, ${listing.city}`;
