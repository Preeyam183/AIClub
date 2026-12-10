import { HttpError } from './http.ts';
import type { publicClient } from './http.ts';
import type { ImportedListing } from './price.ts';

export async function readPriceComparables(client: ReturnType<typeof publicClient>) {
  const rows: ImportedListing[] = [];
  const size = 500;
  for (let offset = 0; ; offset += size) {
    const { data, error } = await client.from('rentcheck_imported_catalog').select('*')
      .gte('source_tier', 1).lte('source_tier', 3).eq('income_restricted', false)
      .eq('eligibility_restricted', false).gt('price_per_bed', 0)
      .order('source').order('source_id').range(offset, offset + size - 1);
    if (error) throw new HttpError(503, 'catalog_unavailable');
    rows.push(...data as ImportedListing[]);
    if (data.length < size) break;
  }
  return rows;
}
