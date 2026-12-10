import { Link } from 'react-router-dom';
import { unitLabel } from '../lib/listingMeta';
import { Bath, BedDouble, Heart, MapPin, Scan } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { money } from '../lib/listings';
import type { Listing } from '../types';
import type { Row } from '../lib/market';
import { TierBadge, VerdictChip } from './ui';

export function ListingCard({ listing, returnTo, row, active, onHover }: { listing: Listing; returnTo?: string; row?: Row; active?: boolean; onHover?: () => void }) {
  const { saved, toggleSaved } = useApp();
  const isSaved = saved.includes(listing.id);
  const state = returnTo ? { returnTo } : undefined;
  return <article id={row ? `card-${row.key}` : undefined} className={`place-card${active ? ' active' : ''}`} onMouseEnter={onHover}>
    <Link className="place-media" to={`/listings/${listing.id}`} state={state} tabIndex={-1} aria-hidden="true">
      <img src={listing.images[0] || '/images/apartment-1.jpg'} alt={listing.images.length ? listing.title : 'Apartment interior placeholder; no listing photo provided'} loading="lazy" />
      <span className={`type-tag on-media ${listing.listing_type.toLowerCase()}`}>{listing.listing_type}</span>
    </Link>
    <div className="place-body">
      <div className="place-price"><p>{money(listing.price)}<small>/mo</small></p>
        <button className={`heart${isSaved ? ' on' : ''}`} onClick={() => void toggleSaved(listing.id)} aria-label={`${isSaved ? 'Unsave' : 'Save'} ${listing.title}`} aria-pressed={isSaved}><Heart size={19} fill={isSaved ? 'currentColor' : 'none'} /></button></div>
      <h3><MapPin size={15} aria-hidden="true" /><Link to={`/listings/${listing.id}`} state={state}>{listing.address}, {listing.neighborhood || listing.city}</Link></h3>
      <p className="place-title">{listing.title}</p>
      <div className="place-facts"><span title="Bedrooms"><BedDouble size={15} />{unitLabel(listing)}</span><span title="Bathrooms"><Bath size={15} />{listing.baths}</span><span title="Floor area"><Scan size={14} />{listing.sqft.toLocaleString()} ft²</span></div>
      {row && <div className="place-tags"><TierBadge tier={row.tier} /><VerdictChip check={row.check} /></div>}
    </div>
  </article>;
}
