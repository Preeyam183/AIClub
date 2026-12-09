export interface ImportedListing {
  source: string;
  source_id: string;
  source_name: string;
  source_url: string | null;
  address: string | null;
  complex_name: string | null;
  area: string | null;
  zip_code: string | null;
  nearest_campus: string | null;
  listing_kind: string;
  price_max?: number | null;
  bathrooms?: number | null;
  square_feet?: number | null;
  price_monthly: number | null;
  price_basis: string | null;
  price_per_bed: number | null;
  bedrooms: number | null;
  start_date: string | null;
  furnished: boolean | null;
  income_restricted: boolean | null;
  eligibility_restricted: boolean | null;
  source_tier: number | null;
  status: string;
  checked_on: string | null;
}

export type PriceBasis = 'per_room' | 'per_unit';
export type PriceEstimate = {
  pricePerBed: number;
  median: number;
  low: number;
  high: number;
  count: number;
  matchedOn: string;
  comparables: ImportedListing[];
};

const minimumComparables = 4;

function sixMonthsBefore(date: Date) {
  const cutoff = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 6, 1));
  const monthEnd = new Date(Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0)).getUTCDate();
  cutoff.setUTCDate(Math.min(date.getUTCDate(), monthEnd));
  return cutoff.toISOString().slice(0, 10);
}

export function eligibleComparables(rows: ImportedListing[], now = new Date()) {
  const cutoff = sixMonthsBefore(now);
  const today = now.toISOString().slice(0, 10);
  return rows.filter(row =>
    row.status === 'active' && row.income_restricted === false && row.eligibility_restricted === false &&
    row.source_tier != null && row.source_tier >= 1 && row.source_tier <= 3 &&
    row.listing_kind !== 'seeking' && row.listing_kind !== 'unknown' &&
    row.price_per_bed != null && Number.isFinite(row.price_per_bed) && row.price_per_bed > 0 &&
    row.checked_on != null && row.checked_on >= cutoff && row.checked_on <= today,
  );
}

function quantile(sorted: number[], fraction: number) {
  const index = (sorted.length - 1) * fraction;
  const lower = Math.floor(index);
  return sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower);
}

export function checkPrice(
  rows: ImportedListing[],
  { price, basis, bedrooms, area }: { price: number; basis: PriceBasis; bedrooms: number | null; area: string },
  now = new Date(),
): PriceEstimate | null {
  if (!Number.isFinite(price) || price <= 0 || (basis === 'per_unit' && bedrooms == null)) return null;
  if (bedrooms != null && (!Number.isInteger(bedrooms) || bedrooms < 0)) return null;
  const eligible = eligibleComparables(rows, now);
  const sameBeds = eligible.filter(row => bedrooms != null && row.bedrooms === bedrooms);
  const sameArea = (row: ImportedListing) => Boolean(area && (row.area === area || row.nearest_campus === area));
  const bedroomLabel = bedrooms === 0 ? 'Studios' : `${bedrooms}-bedroom listings`;
  const groups = [
    { rows: sameBeds.filter(sameArea), label: `${bedroomLabel} in ${area}` },
    { rows: sameBeds, label: bedroomLabel },
    { rows: eligible.filter(sameArea), label: `Listings in ${area}` },
    { rows: eligible, label: 'Listings near Rutgers–New Brunswick' },
  ];
  const match = groups.find(group => group.rows.length >= minimumComparables);
  if (!match) return null;
  const pricePerBed = basis === 'per_room' ? price : price / Math.max(bedrooms ?? 1, 1);
  const prices = match.rows.map(row => row.price_per_bed!).sort((a, b) => a - b);
  return {
    pricePerBed, median: quantile(prices, 0.5), low: quantile(prices, 0.25), high: quantile(prices, 0.75),
    count: prices.length, matchedOn: match.label,
    comparables: [...match.rows].sort((a, b) =>
      Math.abs(a.price_per_bed! - pricePerBed) - Math.abs(b.price_per_bed! - pricePerBed),
    ).slice(0, 6),
  };
}
