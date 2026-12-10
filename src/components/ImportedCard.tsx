import { ArrowUpRight, Bath, BedDouble, MapPin, Scan } from 'lucide-react';
import { Link } from 'react-router-dom';
import { importedListingPath, importedRent, importedTitle, sourceLink } from '../lib/catalog';
import type { ImportedListing } from '../lib/catalog';
import { bedroomLabel, dateLabel } from '../lib/listings';
import { toRow } from '../lib/market';
import type { Row } from '../lib/market';
import { Photo, TierBadge, VerdictChip } from './ui';

export function ImportedCard({ listing, returnTo, row: given, active, onHover }: { listing: ImportedListing; returnTo: string; row?: Row; active?: boolean; onHover?: () => void }) {
  const row = given ?? toRow({ kind: 'imported', listing }, [], new Date());
  const url = sourceLink(listing.source_url);
  const title = importedTitle(listing);
  const { amount, basis } = importedRent(listing);
  const hasMeasurements = listing.bedrooms != null || listing.bathrooms != null || listing.square_feet != null;
  const unit = basis.includes('room') ? '/room' : basis ? '/mo' : '';
  return <article id={given ? `card-${row.key}` : undefined} className={`place-card imported-card${active ? ' active' : ''}`} onMouseEnter={onHover}>
    <Link className="place-media" to={importedListingPath(listing)} state={{ returnTo }} tabIndex={-1} aria-hidden="true"><Photo row={row} /><span className={`type-tag on-media ${row.type.toLowerCase()}`}>{row.type}</span></Link>
    <div className="place-body">
      <div className="place-price"><p>{amount}{unit && <small>{unit}</small>}</p>{url && <a className="source-link" href={url} target="_blank" rel="noopener noreferrer" aria-label={`View source for ${title} (opens in a new tab)`}>View source <ArrowUpRight size={13} /></a>}</div>
      <h3><MapPin size={15} aria-hidden="true" /><Link className="imported-details-link" to={importedListingPath(listing)} state={{ returnTo }}>{title}</Link></h3>
      <p className="place-title source-note">{listing.source_name}{listing.checked_on && <> · Checked {dateLabel(listing.checked_on)}</>}</p>
      <div className="place-facts">
        {listing.bedrooms != null && <span><BedDouble size={15} aria-hidden="true" />{bedroomLabel(listing.bedrooms)}</span>}
        {listing.bathrooms != null && <span><Bath size={15} aria-hidden="true" />{listing.bathrooms} {listing.bathrooms === 1 ? 'bath' : 'baths'}</span>}
        {listing.square_feet != null && <span><Scan size={14} aria-hidden="true" />{listing.square_feet.toLocaleString('en-US')} sqft</span>}
        {!hasMeasurements && <span>Beds, baths, and size not listed</span>}
        {listing.income_restricted && <span>Income restricted</span>}
        {listing.eligibility_restricted && <span>Eligibility restrictions</span>}
      </div>
      <div className="place-tags"><TierBadge tier={row.tier} />{given && <VerdictChip check={row.check} />}</div>
    </div>
  </article>;
}
