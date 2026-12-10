import { HttpError, json, publicClient, readObject, serve } from '../_shared/http.ts';
import { checkPrice } from '../_shared/price.ts';
import { readPriceComparables } from '../_shared/priceCatalog.ts';

serve(async req => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const { price, basis, bedrooms, area } = await readObject(req);
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0 || price > 100000
    || (basis !== 'per_room' && basis !== 'per_unit') || (basis === 'per_unit' && bedrooms === null)
    || (bedrooms !== null && (typeof bedrooms !== 'number' || !Number.isInteger(bedrooms) || bedrooms < 0 || bedrooms > 20))
    || typeof area !== 'string' || area.length > 150) throw new HttpError(400, 'invalid_price_check');
  const rows = await readPriceComparables(publicClient());
  return json({ estimate: checkPrice(rows, { price, basis, bedrooms, area }) });
});
