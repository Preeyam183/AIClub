import { Link } from 'react-router-dom';
import { Bath, BedDouble, Footprints, Heart, Scan } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { bedroomLabel, money } from '../lib/listings';
import type { Listing } from '../types';
import type { Row } from '../lib/market';
import { commuteLabel } from '../lib/geo';
import { PriceBar, TierBadge, VerdictChip } from './ui';

export function ListingCard({ listing, returnTo, row }: { listing: Listing; returnTo?: string; row?: Row }) {
  const { saved, toggleSaved } = useApp();
  const isSaved = saved.includes(listing.id);
  return <article className="listing-card">
    <div className="card-media"><Link to={`/listings/${listing.id}`} state={returnTo ? { returnTo } : undefined} tabIndex={-1} aria-hidden="true"><img src={listing.images[0] || '/images/apartment-1.jpg'} alt={listing.images.length ? listing.title : 'Apartment interior placeholder; no listing photo provided'} loading="lazy" /></Link>
      <span className={`type-tag on-media ${listing.listing_type.toLowerCase()}`}>{listing.listing_type}</span>
      <button className={`save-button ${isSaved ? 'is-saved' : ''}`} onClick={() => void toggleSaved(listing.id)} aria-label={`${isSaved ? 'Unsave' : 'Save'} ${listing.title}`} aria-pressed={isSaved}><Heart size={16} fill={isSaved ? 'currentColor' : 'none'} /></button>
    </div>
    <div className="card-body">
      <div className="card-row"><p className="card-rent">{money(listing.price)}<small>/mo</small></p>{row && <VerdictChip check={row.check} />}</div>
      <h3><Link to={`/listings/${listing.id}`} state={returnTo ? { returnTo } : undefined}>{listing.address || listing.title}</Link></h3>
      <p className="card-sub">{listing.title}</p>
      {row && <PriceBar check={row.check} compact />}
      <div className="card-facts"><span><BedDouble size={14} />{bedroomLabel(listing.beds)}</span><span><Bath size={14} />{listing.baths} bath{listing.baths > 1 ? 's' : ''}</span><span><Scan size={13} />{listing.sqft.toLocaleString()} sqft</span></div>
      <div className="card-foot"><TierBadge tier={row?.tier ?? 4} />{row?.campus && <span className="commute-inline"><Footprints size={13} />{commuteLabel(row.campus.minutes)} to {row.campus.short}</span>}</div>
    </div>
  </article>;
}
