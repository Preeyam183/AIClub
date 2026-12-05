import { HttpError, json, publicClient, readObject, serve } from '../_shared/http.ts';
import { checkPrice } from '../_shared/price.ts';
import type { ImportedListing } from '../_shared/price.ts';

serve(async req => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const { price, basis, bedrooms, area } = await readObject(req);
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0 || price > 100000
    || (basis !== 'per_room' && basis !== 'per_unit') || (basis === 'per_unit' && bedrooms === null)
    || (bedrooms !== null && (typeof bedrooms !== 'number' || !Number.isInteger(bedrooms) || bedrooms < 0 || bedrooms > 20))
    || typeof area !== 'string' || area.length > 150) throw new HttpError(400, 'invalid_price_check');
  const rows: ImportedListing[] = [];
  const size = 500;
  const client = publicClient();
  for (let offset = 0; ; offset += size) {
    const { data, error } = await client.from('rentcheck_imported_catalog').select('*')
      .gte('source_tier', 1).lte('source_tier', 3).eq('income_restricted', false)
      .eq('eligibility_restricted', false).gt('price_per_bed', 0)
      .order('source').order('source_id').range(offset, offset + size - 1);
    if (error) throw new HttpError(503, 'catalog_unavailable');
    rows.push(...data as ImportedListing[]);
    if (data.length < size) break;
  }
  return json({ estimate: checkPrice(rows, { price, basis, bedrooms, area }) });
});
