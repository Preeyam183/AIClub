import type { Listing } from "./types";

export type Verdict = "too_low" | "good_deal" | "fair" | "above_market" | "overpriced";

export interface FairPriceResult {
  verdict: Verdict;
  pricePerBed: number;
  median: number;
  low: number;   // 25th percentile
  high: number;  // 75th percentile
  ratio: number;
  comparables: Listing[];
  matchedOn: string;
}

const quantile = (sorted: number[], q: number) => {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};

/**
 * Simple baseline until the ML model is ready: compare the asking price per bed
 * against similar listings (same bedroom count, then same area if enough).
 */
export function checkFairPrice(
  all: Listing[],
  input: { price: number; basis: "per_room" | "per_unit"; bedrooms: number | null; area: string | null },
): FairPriceResult | null {
  const pool = all.filter(l => !l.income_restricted && l.price_per_bed && l.listing_kind !== "seeking");
  const pricePerBed = input.basis === "per_room" ? input.price : input.price / Math.max(input.bedrooms ?? 1, 1);

  let comps = pool, matchedOn = "all New Brunswick listings";
  if (input.bedrooms != null) {
    const sameBeds = pool.filter(l => l.bedrooms === input.bedrooms);
    if (sameBeds.length >= 4) { comps = sameBeds; matchedOn = `${input.bedrooms === 0 ? "studios" : `${input.bedrooms}-bedroom units`}`; }
  }
  if (input.area) {
    const sameArea = comps.filter(l => l.area === input.area);
    if (sameArea.length >= 4) { comps = sameArea; matchedOn += ` in ${input.area}`; }
  }
  if (comps.length < 3) return null;

  const prices = comps.map(l => l.price_per_bed!).sort((a, b) => a - b);
  const median = quantile(prices, 0.5);
  const ratio = pricePerBed / median;
  const verdict: Verdict =
    ratio < 0.6 ? "too_low" : ratio < 0.9 ? "good_deal" : ratio <= 1.1 ? "fair" : ratio <= 1.3 ? "above_market" : "overpriced";

  return {
    verdict, pricePerBed, median, ratio, matchedOn,
    low: quantile(prices, 0.25), high: quantile(prices, 0.75),
    comparables: [...comps].sort((a, b) => Math.abs(a.price_per_bed! - pricePerBed) - Math.abs(b.price_per_bed! - pricePerBed)).slice(0, 6),
  };
}
