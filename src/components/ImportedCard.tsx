import { ArrowUpRight, Bath, BedDouble, Footprints, Scan } from 'lucide-react';
import { Link } from 'react-router-dom';
import { importedListingPath, importedPriceCheckPath, importedRent, importedTitle, sourceLink } from '../lib/catalog';
import type { ImportedListing } from '../lib/catalog';
import { bedroomLabel, dateLabel } from '../lib/listings';
import { toRow } from '../lib/market';
import type { Row } from '../lib/market';
import { commuteLabel } from '../lib/geo';
import { DataCover, PriceBar, TierBadge, VerdictChip } from './ui';

export function ImportedCard({ listing, returnTo, row: given }: { listing: ImportedListing; returnTo: string; row?: Row }) {
  const row = given ?? toRow({ kind: 'imported', listing }, [], new Date());
  const url = sourceLink(listing.source_url);
  const title = importedTitle(listing);
  const { amount, basis } = importedRent(listing);
  const hasMeasurements = listing.bedrooms != null || listing.bathrooms != null || listing.square_feet != null;
  return <article className="listing-card imported-card">
    <Link className="card-media" to={importedListingPath(listing)} state={{ returnTo }} tabIndex={-1} aria-hidden="true"><DataCover row={row} /><span className={`type-tag on-media ${row.type.toLowerCase()}`}>{row.type}</span></Link>
    <div className="card-body">
      <div className="card-row"><p className="card-rent">{amount}{basis && <small>{basis.replace(' per month', '/mo').replace('per room', '/room').replace('per unit', '')}</small>}</p>{given && <VerdictChip check={row.check} />}</div>
      <h3><Link className="imported-details-link" to={importedListingPath(listing)} state={{ returnTo }}>{title}</Link></h3>
      <p className="card-sub source-note">{listing.source_name}{listing.checked_on && <> · Checked {dateLabel(listing.checked_on)}</>}</p>
      {given && <PriceBar check={row.check} compact />}
      <div className="card-facts">
        {listing.bedrooms != null && <span><BedDouble size={14} aria-hidden="true" />{bedroomLabel(listing.bedrooms)}</span>}
        {listing.bathrooms != null && <span><Bath size={14} aria-hidden="true" />{listing.bathrooms} {listing.bathrooms === 1 ? 'bath' : 'baths'}</span>}
        {listing.square_feet != null && <span><Scan size={13} aria-hidden="true" />{listing.square_feet.toLocaleString('en-US')} sqft</span>}
        {!hasMeasurements && <span>Beds, baths, and size not listed</span>}
        {listing.income_restricted && <span>Income restricted</span>}
        {listing.eligibility_restricted && <span>Eligibility restrictions</span>}
      </div>
      <div className="card-foot"><TierBadge tier={row.tier} />{row.campus && <span className="commute-inline"><Footprints size={13} />{commuteLabel(row.campus.minutes)}</span>}</div>
      <div className="imported-actions">
        {url && <a className="button outline small" href={url} target="_blank" rel="noopener noreferrer" aria-label={`View source for ${title} (opens in a new tab)`}>View source <ArrowUpRight size={14} /></a>}
        <Link className="text-link" to={importedPriceCheckPath(listing)}>Check price</Link>
      </div>
    </div>
  </article>;
}
