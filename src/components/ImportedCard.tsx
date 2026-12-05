import { ArrowUpRight, BedDouble, Building2, MapPin } from 'lucide-react';
import { Link, createSearchParams } from 'react-router-dom';
import { importedTitle, sourceLink } from '../lib/catalog';
import type { ImportedListing } from '../lib/catalog';
import { bedroomLabel, dateLabel, money } from '../lib/listings';

export function ImportedCard({ listing }: { listing: ImportedListing }) {
  const url = sourceLink(listing.source_url);
  const title = importedTitle(listing);
  const area = listing.area || listing.nearest_campus || 'Greater New Brunswick';
  const price = listing.price_monthly;
  const basis = listing.price_basis === 'per_room' ? ' / room per month' : listing.price_basis === 'per_unit' ? ' / unit per month' : ' / month';
  const query = createSearchParams({
    ...(price != null ? { price: String(price) } : {}),
    ...(listing.price_basis === 'per_room' || listing.price_basis === 'per_unit' ? { basis: listing.price_basis } : {}),
    ...(listing.bedrooms != null ? { beds: String(listing.bedrooms) } : {}),
    ...(listing.area ? { area: listing.area } : {}),
  });
  return <article className="listing-card imported-card">
    <div className="card-image-wrap imported-visual" aria-hidden="true"><Building2 size={40} strokeWidth={1.15} /></div>
    <div className="card-content">
      <p className="source-note">{listing.source_tier && `Tier ${listing.source_tier} · `}{listing.source_name}{listing.checked_on && <> · Checked {dateLabel(listing.checked_on)}</>}</p>
      <div className="card-price"><p>{price != null ? <>{money(price)}{listing.price_max && listing.price_max > price ? '–' + money(listing.price_max) : ''}<span>{basis}</span></> : 'Price on source site'}</p></div>
      <h3>{title}</h3>
      <p className="card-address"><MapPin size={15} />{area}</p>
      <div className="card-facts">
        {listing.bedrooms != null && <span><BedDouble size={15} />{bedroomLabel(listing.bedrooms)}</span>}
        {listing.income_restricted && <span>Income restricted</span>}
        {listing.eligibility_restricted && <span>Eligibility restrictions</span>}
      </div>
      <div className="imported-actions">
        {url && <a className="button secondary" href={url} target="_blank" rel="noopener noreferrer" aria-label={`View source for ${title} (opens in a new tab)`}>View source <ArrowUpRight size={15} /></a>}
        <Link className="text-link" to={`/check?${query}`}>Check price</Link>
      </div>
    </div>
  </article>;
}
