export { checkPrice, eligibleComparables } from '../../supabase/functions/_shared/price.ts';
export type { PriceBasis, PriceEstimate } from '../../supabase/functions/_shared/price.ts';

import { postEdge } from './edge';
import type { PriceBasis, PriceEstimate } from '../../supabase/functions/_shared/price.ts';

export async function fetchPriceEstimate(input: { price: number; basis: PriceBasis; bedrooms: number | null; area: string }, signal?: AbortSignal) {
  return (await postEdge<{ estimate: PriceEstimate | null }>('price-check', input, { signal })).estimate;
}
