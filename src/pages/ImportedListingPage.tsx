import { ArrowLeft, ArrowUpRight, Bath, BedDouble, CalendarDays, MapPin, Scan } from 'lucide-react';
import { Link, useLocation, useOutletContext, useParams } from 'react-router-dom';
import { EmptyState } from '../components/Layout';
import { importedPriceCheckPath, importedRent, importedTitle, isBrowsableImport, sourceLink } from '../lib/catalog';
import type { ImportedListing } from '../lib/catalog';
import { bedroomLabel, dateLabel } from '../lib/listings';
import type { useCatalog } from '../lib/useCatalog';

export function ImportedListingPage({ legacySourceId }: { legacySourceId?: string }) {
  const params = useParams();
  const source = legacySourceId === undefined ? params.source : 'property_site';
  const sourceId = legacySourceId === undefined ? params.sourceId
    : legacySourceId.startsWith('site-') ? legacySourceId : `site-${legacySourceId}`;
  const previous = useLocation().state?.returnTo;
  const returnTo = typeof previous === 'string' && previous.startsWith('/?') ? previous : '/';
  const { rows, loading, error, retry } = useOutletContext<ReturnType<typeof useCatalog>>();
  const listing = rows.find(row => row.source === source && row.source_id === sourceId && isBrowsableImport(row));

  return <div className="page-width interior-page detail-page">
    <div className="detail-topline"><Link className="back-link" to={returnTo}><ArrowLeft size={16} />Back to places</Link></div>
    {loading ? <p role="status">Loading listing…</p>
      : error ? <EmptyState title="The catalog is unavailable" description="Try loading the listing again." action="Try again" onClick={retry} />
      : listing ? <ImportedListingDetails listing={listing} />
      : <EmptyState title="This listing is unavailable" description="Browse current places from RentCheck and other sources." action="Browse listings" to={returnTo} />}
  </div>;
}

function ImportedListingDetails({ listing }: { listing: ImportedListing }) {
  const area = listing.area || listing.nearest_campus || 'Greater New Brunswick';
  const location = [listing.address || area, listing.zip_code].filter(Boolean).join(' · ');
  const { amount, basis } = importedRent(listing);
  const url = sourceLink(listing.source_url);
  const hasFacts = listing.bedrooms != null || listing.bathrooms != null || listing.square_feet != null;

  return <>
    <header className="details-lead">
      <p className="eyebrow">Imported listing</p>
      <h1>{importedTitle(listing)}</h1>
      <p className="detail-address"><MapPin size={16} aria-hidden="true" />{location}</p>
    </header>
    <div className="detail-columns imported-detail-columns">
      <div>
        <section className="detail-section">
          <h2>Listing details</h2>
          {hasFacts && <div className="detail-facts">
            {listing.bedrooms != null && <span><BedDouble aria-hidden="true" />{bedroomLabel(listing.bedrooms)}</span>}
            {listing.bathrooms != null && <span><Bath aria-hidden="true" />{listing.bathrooms} {listing.bathrooms === 1 ? 'bath' : 'baths'}</span>}
            {listing.square_feet != null && <span><Scan aria-hidden="true" />{listing.square_feet.toLocaleString()} sqft</span>}
          </div>}
          {listing.start_date && <p className="availability"><CalendarDays size={19} aria-hidden="true" />Available {dateLabel(listing.start_date)}</p>}
          {listing.furnished != null && <p className="muted">{listing.furnished ? 'Furnished' : 'Unfurnished'}</p>}
          {listing.income_restricted && <p className="muted">Income restricted</p>}
          {listing.eligibility_restricted && <p className="muted">Eligibility restrictions apply</p>}
          <p className="muted">Check the original listing for current availability, photos, and application details.</p>
        </section>
      </div>
      <aside className="contact-card" aria-label="Rent and listing source">
        <p className={basis ? 'contact-price' : 'muted'}>{amount}{basis && <span>{basis}</span>}</p>
        <div className="contact-host">
          <div>
            <strong>{listing.source_name}</strong>
            {listing.source_tier != null && <small>Tier {listing.source_tier} source</small>}
            {listing.checked_on && <small>Checked {dateLabel(listing.checked_on)}</small>}
          </div>
        </div>
        {url && <a className="button primary wide" href={url} target="_blank" rel="noopener noreferrer" aria-label="View original listing (opens in a new tab)">View original listing <ArrowUpRight size={16} /></a>}
        <Link className="text-link" to={importedPriceCheckPath(listing)}>Check this price <ArrowUpRight size={14} /></Link>
      </aside>
    </div>
  </>;
}
