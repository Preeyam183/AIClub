import { Link } from 'react-router-dom';
import { Bath, BedDouble, Heart, MapPin, MoveUpRight, Scan } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { bedroomLabel, money } from '../lib/listings';
import { isDemo } from '../lib/supabase';
import { TIERS, tierOf } from '../lib/sources';
import type { Listing } from '../types';

/** A market listing has no photos, so show where it's from instead of a stock image. */
export function SourceCover({ listing, large = false }: { listing: Listing; large?: boolean }) {
  const tier = tierOf(listing);
  return <div className={`source-cover tier-${tier}${large ? ' large' : ''}`}>
    <span className="source-cover-place">{listing.title.replace(/^.* at /, '')}</span>
    <span className="source-cover-from">Listed on {listing.source?.name}</span>
  </div>;
}

export function TierBadge({ listing }: { listing: Listing }) {
  const tier = tierOf(listing);
  return <span className={`tier-badge tier-${tier}`} title={TIERS[tier].blurb}>Tier {tier} · {TIERS[tier].short}</span>;
}

export function ListingCard({ listing }: { listing: Listing }) {
  const { saved, toggleSaved } = useApp();
  const isSaved = saved.includes(listing.id);
  const market = Boolean(listing.source);
  const perBed = listing.source?.priceBasis === 'per_room';
  // Favorites are stored against posted listings in Supabase, so market listings are saveable in the demo only.
  const canSave = !market || isDemo;
  return <article className="listing-card">
    <div className="card-image-wrap"><Link to={`/listings/${listing.id}`} className="card-image-link" tabIndex={-1} aria-hidden="true">{market && !listing.images.length
      ? <SourceCover listing={listing} />
      : <img src={listing.images[0] || '/images/apartment-1.jpg'} alt={listing.images.length ? listing.title : 'Apartment interior placeholder; no listing photo provided'} loading="lazy" />}</Link>
      <span className={`type-badge ${listing.listing_type.toLowerCase()}`}>{listing.listing_type}</span>
      {canSave && <button className={`save-button ${isSaved ? 'is-saved' : ''}`} onClick={() => void toggleSaved(listing.id)} aria-label={`${isSaved ? 'Unsave' : 'Save'} ${listing.title}`} aria-pressed={isSaved}><Heart size={18} fill={isSaved ? 'currentColor' : 'none'} /></button>}
      {listing.amenities.includes('Furnished') && <span className="image-caption">Move-in ready</span>}
    </div>
    <div className="card-content"><div className="card-price"><p>{market && listing.source?.priceMax ? <span className="price-from">from </span> : null}{money(listing.price)}<span> / {perBed ? 'bed' : 'month'}</span></p><MoveUpRight size={18} aria-hidden="true" /></div>
      <h3><Link to={`/listings/${listing.id}`}>{listing.title}</Link></h3>
      <p className="card-address"><MapPin size={13} />{listing.neighborhood} · {listing.city}, {listing.state}</p>
      <div className="card-facts"><span><BedDouble size={15} />{bedroomLabel(listing.beds)}</span>{listing.baths > 0 && <span><Bath size={15} />{listing.baths} bath{listing.baths > 1 ? 's' : ''}</span>}{listing.sqft > 0 && <span><Scan size={14} />{listing.sqft.toLocaleString()} sqft</span>}</div>
      <div className="card-source"><TierBadge listing={listing} /><span>{market ? `Checked ${new Date(`${listing.source!.collectedOn}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : 'Posted here'}</span></div>
    </div>
  </article>;
}
