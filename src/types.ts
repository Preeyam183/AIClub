export type ListingType = 'Lease' | 'Sublease' | 'Rental';

/** Where a market listing came from and how much to trust it (see /sources). */
export interface ListingSource {
  name: string;
  tier: number;
  url: string | null;
  collectedOn: string;
  priceBasis: 'per_room' | 'per_unit';
  priceMax: number | null;
  pricePerBed: number | null;
  incomeRestricted: boolean;
  nearestCampus: string | null;
}

export interface Listing {
  id: string;
  owner_id: string;
  title: string;
  description: string;
  address: string;
  city: string;
  state: string;
  neighborhood: string;
  price: number;
  beds: number;
  baths: number;
  sqft: number;
  listing_type: ListingType;
  available_from: string;
  available_to: string | null;
  amenities: string[];
  images: string[];
  host_name: string;
  status: 'published' | 'rented';
  created_at: string;
  /** Set on listings collected from the market (landlord sites, Rutgers directories, listing sites). */
  source?: ListingSource;
}

export interface Inquiry {
  id: string;
  listing_id: string;
  sender_id: string;
  sender_email: string;
  message: string;
  created_at: string;
}

export interface Filters {
  query: string;
  type: string;
  maxPrice: string;
  beds: string;
  moveIn: string;
  furnished: boolean;
  pets: boolean;
  sort: string;
  /** 'all' | 'market' (collected from landlords and listing sites) | 'posted' (posted on RentCheck) */
  origin: string;
  /** Only show sources at or above this reliability tier ('' = any). */
  maxTier: string;
}
