import { useState } from 'react';
import { ArrowLeft, ArrowUpRight, Bath, BedDouble, CalendarDays, MapPin, Scan } from 'lucide-react';
import { Link, useLocation, useOutletContext, useParams } from 'react-router-dom';
import { EmptyState } from '../components/Layout';
import { importedPriceCheckPath, importedRent, importedTitle, isBrowsableImport, sourceLink } from '../lib/catalog';
import type { ImportedListing } from '../lib/catalog';
import { bedroomLabel, dateLabel } from '../lib/listings';
import type { useCatalog } from '../lib/useCatalog';
import { applyAdmin, comparisonDate, toRow } from '../lib/market';
import { useAdmin } from '../lib/adminStore';
import { isDemo } from '../lib/supabase';
import { ComparablesSection, LocationSection, ShaderCover, TrustSection, VerdictPanel } from '../components/DetailParts';
import { TierBadge, VerdictChip } from '../components/ui';
import { ContactPanel } from '../components/ContactPanel';

export function ImportedListingPage({ legacySourceId }: { legacySourceId?: string }) {
  const params = useParams();
  const source = legacySourceId === undefined ? params.source : 'property_site';
  const sourceId = legacySourceId === undefined ? params.sourceId
    : legacySourceId.startsWith('site-') ? legacySourceId : `site-${legacySourceId}`;
  const previous = useLocation().state?.returnTo;
  const returnTo = typeof previous === 'string' && previous.startsWith('/?') ? previous : '/';
  const { rows, loading, error, retry } = useOutletContext<ReturnType<typeof useCatalog>>();
  const listing = rows.find(row => row.source === source && row.source_id === sourceId && isBrowsableImport(row));

  return <div className="page detail-page">
    <div className="detail-topline"><Link className="back-link" to={returnTo}><ArrowLeft size={16} />Back to places</Link></div>
    {loading ? <p role="status">Loading listing…</p>
      : error ? <EmptyState title="The catalog is unavailable" description="Try loading the listing again." action="Try again" onClick={retry} />
      : listing ? <ImportedListingDetails listing={listing} pool={rows} />
      : <EmptyState title="This listing is unavailable" description="Browse current places from RentCheck and other sources." action="Browse listings" to={returnTo} />}
  </div>;
}

function ImportedListingDetails({ listing, pool }: { listing: ImportedListing; pool: ImportedListing[] }) {
  const area = listing.area || listing.nearest_campus || 'Greater New Brunswick';
  const location = [listing.address || area, listing.zip_code].filter(Boolean).join(' · ');
  const { amount, basis } = importedRent(listing);
  const url = sourceLink(listing.source_url);
  const hasFacts = listing.bedrooms != null || listing.bathrooms != null || listing.square_feet != null;
  const admin = useAdmin();
  const row = applyAdmin([toRow({ kind: 'imported', listing }, pool, comparisonDate(pool, isDemo))], admin, true)[0];

  return <>
    <header className="details-lead">
      <p className="eyebrow">Imported listing · {row.type}</p>
      <h1>{importedTitle(listing)}</h1>
      <p className="detail-address"><MapPin size={15} aria-hidden="true" />{location}</p>
      <div className="lead-chips"><TierBadge tier={row.tier} long /><VerdictChip check={row.check} /></div>
    </header>
    <div className="detail-hero">
      <div className="detail-photo cover">{row.image ? <StreetPhoto row={row} /> : <ShaderCover row={row} />}</div>
      <VerdictPanel row={row} checkHref={importedPriceCheckPath(listing)} />
    </div>
    <div className="detail-columns imported-detail-columns">
      <div className="detail-main">
        <div className="fact-strip">
          {listing.bedrooms != null && <span><BedDouble aria-hidden="true" />{bedroomLabel(listing.bedrooms)}</span>}
          {listing.bathrooms != null && <span><Bath aria-hidden="true" />{listing.bathrooms} {listing.bathrooms === 1 ? 'bath' : 'baths'}</span>}
          {listing.square_feet != null && <span><Scan aria-hidden="true" />{listing.square_feet.toLocaleString()} sqft</span>}
          {listing.start_date && <span><CalendarDays aria-hidden="true" />From {dateLabel(listing.start_date)}</span>}
          {!hasFacts && !listing.start_date && <span>Beds, baths and size not listed</span>}
        </div>
        <section className="panel">
          <h2>Listing details</h2>
          {listing.furnished != null && <p className="muted">{listing.furnished ? 'Furnished' : 'Unfurnished'}</p>}
          {listing.income_restricted && <p className="muted">Income restricted</p>}
          {listing.eligibility_restricted && <p className="muted">Eligibility restrictions apply</p>}
          <p className="muted">Check the original listing for current availability, photos, and application details.</p>
        </section>
        <ContactPanel listing={listing} />
        <LocationSection row={row} />
        <TrustSection row={row} />
        <ComparablesSection row={row} />
      </div>
      <aside className="contact-card" aria-label="Rent and listing source">
        <p className={basis ? 'contact-price' : 'muted'}>{amount}{basis && <span>{basis}</span>}</p>
        <div className="contact-host">
          <span className="avatar">{listing.source_name.slice(0, 1)}</span>
          <div>
            <strong>{listing.source_name}</strong>
            {listing.source_tier != null && <small>Tier {listing.source_tier} source</small>}
            {listing.checked_on && <small>Checked {dateLabel(listing.checked_on)}</small>}
          </div>
        </div>
        {url && <a className="button primary wide" href={url} target="_blank" rel="noopener noreferrer" aria-label="View original listing (opens in a new tab)">View original listing <ArrowUpRight size={16} /></a>}
        <Link className="text-link" to={importedPriceCheckPath(listing)}>Check this price <ArrowUpRight size={14} /></Link>
        <p className="fine-print">Apply and arrange viewings through the original listing.</p>
      </aside>
    </div>
  </>;
}

function StreetPhoto({ row }: { row: ReturnType<typeof toRow> }) {
  const [failed, setFailed] = useState(false);
  return failed ? <ShaderCover row={row} /> : <img src={row.image!} alt={`Street view near ${row.address}`} onError={() => setFailed(true)} />;
}
