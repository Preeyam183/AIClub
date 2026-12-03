export type ListingKind = "sublet" | "lease_takeover" | "room_for_rent" | "unit_for_rent" | "seeking" | "unknown";

// Mirrors the `listings` table in Supabase (see rentcheck-pipeline/supabase/migrations)
export interface Listing {
  source_id: string;
  community: string | null;
  source_url: string | null;
  address: string | null;
  listing_kind: ListingKind;
  price_monthly: number | null;
  price_max: number | null;
  price_basis: "per_room" | "per_unit" | "unknown";
  price_per_bed: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  square_feet: number | null;
  furnished: boolean | null;
  utilities_included: boolean | null;
  parking: boolean | null;
  in_unit_laundry: boolean | null;
  start_date: string | null;
  complex_name: string | null;
  area: string | null;
  zip_code: string | null;
  nearest_campus: string | null;
  property_type: string | null;
  income_restricted: boolean | null;
  notes: string | null;
}
