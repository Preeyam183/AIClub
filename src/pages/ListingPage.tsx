import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, Navigate, useLocation, useOutletContext, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Bath, BedDouble, CalendarDays, Check, ChevronLeft, ChevronRight, Heart, Home, Mail, MapPin, Scan, Send } from 'lucide-react';
import { useApp, errorText } from '../context/AppContext';
import { bedroomLabel, dateLabel, money } from '../lib/listings';
import { isDemo } from '../lib/supabase';
import { ImportedListingPage } from './ImportedListingPage';
import { EmptyState } from '../components/Layout';
import { Modal } from '../components/Modal';
import { ListingTour } from '../components/TourPanel';
import { sampleListingIds, scanDemos } from '../data/demo';
import { connectedTours, tourEnabled } from '../lib/tours';
import type { useCatalog } from '../lib/useCatalog';
import { comparisonDate, toRow } from '../lib/market';
import { ComparablesSection, LocationSection, TrustSection, VerdictPanel } from '../components/DetailParts';
import { TierBadge, VerdictChip } from '../components/ui';
import { PanoSection } from '../components/PanoSection';
import { readMeta } from '../lib/listingMeta';

export function ListingPage() {
  const { id } = useParams();
  if (scanDemos.some(scan => scan.id === id)) return <Navigate to={`/sample-tour?scan=${id}`} replace />;
  if (id?.startsWith('nb-')) return <ImportedListingPage legacySourceId={id.slice(3)} />;
  return <LandlordListingPage key={id} id={id} />;
}

function LandlordListingPage({ id }: { id: string | undefined }) {
  const previous = useLocation().state?.returnTo;
  const returnTo = typeof previous === 'string' && previous.startsWith('/?') ? previous : '/';
  const { listings, loading, loadError, refresh, saved, toggleSaved, user, setAuthOpen, inquiries, sendInquiry } = useApp();
  const listing = listings.find(item => item.id === id);
  const catalog = useOutletContext<ReturnType<typeof useCatalog> | undefined>();
  const pool = catalog?.rows ?? [];
  const [photoIndex, setPhotoIndex] = useState(0);
  const [contactOpen, setContactOpen] = useState(false);
  const [message, setMessage] = useState('Hi! I’m interested in your place. Is it still available? I’d love to learn more and arrange a viewing.');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  if (loading) return <div className="page-width interior-page loading-text">Opening the door…</div>;
  if (loadError) return <div className="page-width interior-page"><EmptyState title="We couldn’t load this place." description={loadError} action="Try again" onClick={() => void refresh()} /></div>;
  if (!listing) return <div className="page-width interior-page"><EmptyState title="This door has closed." description="This listing may have been removed. There are more places to discover." action="Explore places" /></div>;
  const priceCheck = new URLSearchParams({ price: String(listing.price), basis: 'per_unit', beds: String(listing.beds), area: listing.neighborhood });
  const photos = listing.images.length ? listing.images : ['/images/apartment-1.jpg'];
  const isOwner = user?.id === listing.owner_id;
  const existingInquiry = inquiries.find(item => item.listing_id === listing.id && item.sender_id === user?.id);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!listing || busy) return;
    setBusy(true); setError('');
    try { await sendInquiry(listing.id, message); setSent(true); }
    catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }
  const meta = readMeta(listing);
  const row = toRow({ kind: 'landlord', listing }, pool, comparisonDate(pool, isDemo));
  return <div className="page detail-page">
    <div className="detail-topline"><Link className="back-link" to={returnTo}><ArrowLeft size={16} />Back to places</Link><button className="button outline" onClick={() => void toggleSaved(listing.id)} aria-pressed={saved.includes(listing.id)}><Heart size={16} fill={saved.includes(listing.id) ? 'currentColor' : 'none'} />{saved.includes(listing.id) ? 'Saved' : 'Save place'}</button></div>
    <header className="details-lead"><p className="eyebrow">{listing.listing_type} · {listing.neighborhood || listing.city}</p><h1>{listing.address}</h1><p className="detail-address"><MapPin size={15} />{listing.address}, {listing.city}, {listing.state} · {listing.title}</p><div className="lead-chips"><TierBadge tier={row.tier} long /><VerdictChip check={row.check} /></div></header>
    <div className="detail-hero">
      <div className="detail-photo"><img src={photos[photoIndex] || photos[0]} alt={listing.images.length ? `${listing.title}, photo ${photoIndex + 1}` : 'Apartment interior placeholder; the owner has not added photos'} />{photos.length > 1 && <><button aria-label="Previous photo" className="photo-arrow prev" onClick={() => setPhotoIndex((photoIndex - 1 + photos.length) % photos.length)}><ChevronLeft /></button><button aria-label="Next photo" className="photo-arrow next" onClick={() => setPhotoIndex((photoIndex + 1) % photos.length)}><ChevronRight /></button><span className="photo-count">{photoIndex + 1} / {photos.length}</span></>}{!listing.images.length && <span className="photo-count">Example image · photos coming soon</span>}</div>
      <VerdictPanel row={row} checkHref={`/check?${priceCheck}`} />
    </div>
    <PanoSection key={`pano-${listing.id}`} tourId={listing.id} editable={isOwner || isDemo} />
    <ListingTour key={listing.id} listing={listing} demo={isDemo}
      tours={tourEnabled && listing.status === 'published' && (isDemo ? sampleListingIds.has(listing.id) : connectedTours)} />
    <div className="detail-columns"><div className="detail-main">
      <div className="fact-strip">{meta.unitType && <span><Home />{meta.unitType}</span>}<span><BedDouble />{bedroomLabel(listing.beds)}</span><span><Bath />{listing.baths} bath{listing.baths > 1 ? 's' : ''}</span><span><Scan />{listing.sqft.toLocaleString()} sqft</span><span><CalendarDays />From {dateLabel(listing.available_from)}</span></div>
      <section className="panel"><h2>About this listing</h2><p className="description-text">{listing.description}</p></section>
      <section className="panel"><h2>Amenities</h2>{meta.amenities.length ? <div className="amenities-grid">{meta.amenities.map(amenity => <span key={amenity}><Check size={16} />{amenity}</span>)}</div> : <p className="muted">Ask the owner about amenities.</p>}</section>
      <section className="panel"><h2>Utilities</h2>{meta.utilities.length ? <><p className="muted utility-lead">Included in the rent:</p><div className="amenities-grid">{meta.utilities.map(item => <span key={item}><Check size={16} />{item}</span>)}</div></> : <p className="muted">The owner hasn’t listed any utilities as included, so budget for them or ask.</p>}{meta.utilityCost ? <p className="utility-cost-note">Other utilities run about <strong>{money(meta.utilityCost)}/month</strong>, so expect around <strong>{money(listing.price + meta.utilityCost)}/month</strong> all in.</p> : null}</section>
      <section className="panel"><h2>Availability</h2><p className="availability"><CalendarDays size={18} />Available {dateLabel(listing.available_from)}{listing.available_to && ` through ${dateLabel(listing.available_to)}`}</p></section>
      <LocationSection row={row} />
      <TrustSection row={row} />
      <ComparablesSection row={row} />
    </div><aside className="contact-card"><p className="contact-price">{money(listing.price)}<span> / month</span></p><p className="muted">{listing.listing_type === 'Sublease' ? 'Sublease from the current tenant.' : 'Lease directly with the host.'}</p><div className="contact-host"><span className="avatar">{listing.host_name.slice(0, 1).toUpperCase()}</span><div>Listed by <strong>{listing.host_name}</strong><small>{listing.listing_type === 'Sublease' ? 'Current tenant' : 'Listing host'}</small></div></div>{listing.status === 'rented' ? <p className="status-note">This place is no longer available.</p> : isOwner ? <Link className="button primary wide" to={`/listings/${listing.id}/edit`}>Edit your listing<ArrowRight size={16} /></Link> : <button className="button primary wide" onClick={() => { if (!user) setAuthOpen(true); else { setContactOpen(true); setSent(Boolean(existingInquiry)); } }}><Mail size={17} />{existingInquiry ? 'View your inquiry' : 'Contact the owner'}</button>}<Link className="text-link" to={`/check?${priceCheck}`}>Check this price <ArrowRight size={14} /></Link><p className="fine-print">Arrange a viewing and discuss lease details directly with the owner.</p>{isDemo && <p className="demo-note">Sample listing · Demo inquiries stay in this browser.</p>}</aside></div>
    {contactOpen && <Modal title="Contact the owner" onClose={() => setContactOpen(false)}><span className="modal-symbol">{sent ? <Check /> : <Send />}</span><h2>{sent ? isDemo ? 'Your demo inquiry is saved.' : 'Your inquiry is on its way.' : `Hello, ${listing.host_name.split(' ')[0]}.`}</h2>{sent ? <><p className="muted">{isDemo ? 'This is a sample listing, so no real owner has been contacted.' : 'The owner can see your message in My listings and reply to your account email.'}</p><blockquote className="inquiry-preview">{existingInquiry?.message || message}</blockquote><button className="button primary wide" onClick={() => setContactOpen(false)}>Back to the place<ArrowRight size={16} /></button></> : <form onSubmit={submit}><p className="muted">Ask a question or introduce yourself. Your account email will be shared with the owner so they can reply.</p><label className="field">Your message<textarea required minLength={10} maxLength={2000} rows={5} value={message} onChange={event => setMessage(event.target.value)} /></label><p className="fine-print">Reply to: {user?.email}</p>{error && <p className="form-error" role="alert">{error}</p>}<button className="button primary wide" disabled={busy}>{busy ? 'Sending…' : isDemo ? 'Save demo inquiry' : 'Send inquiry'}<Send size={16} /></button></form>}</Modal>}
  </div>;
}
