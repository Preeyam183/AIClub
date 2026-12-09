import { ArrowUpRight, Bath, BedDouble, Building2, MapPin, MoveUpRight, Scan } from 'lucide-react';
import { Link } from 'react-router-dom';
import { importedListingPath, importedPriceCheckPath, importedRent, importedTitle, sourceLink } from '../lib/catalog';
import type { ImportedListing } from '../lib/catalog';
import { bedroomLabel, dateLabel } from '../lib/listings';

export function ImportedCard({ listing, returnTo }: { listing: ImportedListing; returnTo: string }) {
  const url = sourceLink(listing.source_url);
  const title = importedTitle(listing);
  const area = listing.area || listing.nearest_campus || 'Greater New Brunswick';
  const { amount, basis } = importedRent(listing);
  const hasMeasurements = listing.bedrooms != null || listing.bathrooms != null || listing.square_feet != null;
  return <article className="listing-card imported-card">
    <div className="card-image-wrap imported-visual" aria-hidden="true"><Building2 size={40} strokeWidth={1.15} /></div>
    <div className="card-content">
      <p className="source-note">{listing.source_tier && `Tier ${listing.source_tier} · `}{listing.source_name}{listing.checked_on && <> · Checked {dateLabel(listing.checked_on)}</>}</p>
      <div className="card-price"><p>{amount}{basis && <span>{basis}</span>}</p><MoveUpRight size={18} aria-hidden="true" /></div>
      <h3><Link className="imported-details-link" to={importedListingPath(listing)} state={{ returnTo }}>{title}</Link></h3>
      <p className="card-address"><MapPin size={15} />{area}</p>
      <div className="card-facts">
        {listing.bedrooms != null && <span><BedDouble size={15} aria-hidden="true" />{bedroomLabel(listing.bedrooms)}</span>}
        {listing.bathrooms != null && <span><Bath size={15} aria-hidden="true" />{listing.bathrooms} {listing.bathrooms === 1 ? 'bath' : 'baths'}</span>}
        {listing.square_feet != null && <span><Scan size={14} aria-hidden="true" />{listing.square_feet.toLocaleString('en-US')} sqft</span>}
        {!hasMeasurements && <span>Beds, baths, and size not listed</span>}
        {listing.income_restricted && <span>Income restricted</span>}
        {listing.eligibility_restricted && <span>Eligibility restrictions</span>}
      </div>
      <div className="imported-actions">
        {url && <a className="button secondary" href={url} target="_blank" rel="noopener noreferrer" aria-label={`View source for ${title} (opens in a new tab)`}>View source <ArrowUpRight size={15} /></a>}
        <Link className="text-link" to={importedPriceCheckPath(listing)}>Check price</Link>
      </div>
    </div>
  </article>;
}
