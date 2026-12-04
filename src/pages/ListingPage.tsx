import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Bath, BedDouble, CalendarDays, Check, ChevronLeft, ChevronRight, ExternalLink, Heart, Mail, MapPin, Scan, Send, ShieldCheck } from 'lucide-react';
import { useApp, errorText } from '../context/AppContext';
import { bedroomLabel, dateLabel, money } from '../lib/listings';
import { isDemo } from '../lib/supabase';
import { EmptyState } from '../components/Layout';
import { Modal } from '../components/Modal';
import { ListingTour } from '../components/TourPanel';
import { connectedTours, tourEnabled } from '../lib/tours';
import { fairPrice, marketListings, TIERS, tierOf } from '../lib/sources';
import { SourceCover, TierBadge } from '../components/ListingCard';

const VERDICT: Record<string, string> = {
  way_under: 'Far below similar places. Could be a find, or a scam. View it in person before paying anything.',
  good_deal: 'Below what similar places charge.',
  fair: 'In line with similar places.',
  above: 'Above similar places. Ask what’s included, or negotiate.',
  overpriced: 'Well above similar places unless a lot is included.',
};
const VERDICT_LABEL: Record<string, string> = { way_under: 'Way under market', good_deal: 'Good deal', fair: 'Fair price', above: 'A bit high', overpriced: 'Overpriced' };

export function ListingPage() {
  const { id } = useParams();
  const { listings, loading, loadError, refresh, saved, toggleSaved, user, setAuthOpen, inquiries, sendInquiry } = useApp();
  const listing = listings.find(item => item.id === id) ?? marketListings.find(item => item.id === id);
  const [photoIndex, setPhotoIndex] = useState(0);
  const [contactOpen, setContactOpen] = useState(false);
  const [message, setMessage] = useState('Hi! I’m interested in your place. Is it still available? I’d love to learn more and arrange a viewing.');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  if (loading) return <div className="page-width interior-page loading-text">Opening the door…</div>;
  if (loadError) return <div className="page-width interior-page"><EmptyState title="We couldn’t load this place." description={loadError} action="Try again" onClick={() => void refresh()} /></div>;
  if (!listing) return <div className="page-width interior-page"><EmptyState title="This door has closed." description="This listing may have been removed. There are more places to discover." action="Explore places" /></div>;
  const photos = listing.images.length ? listing.images : ['/images/apartment-1.jpg'];
  const isOwner = user?.id === listing.owner_id;
  const market = listing.source;
  const tier = tierOf(listing);
  const check = fairPrice(listing);
  const unit = market?.priceBasis === 'per_room' ? 'bed' : 'month';
  const existingInquiry = inquiries.find(item => item.listing_id === listing.id && item.sender_id === user?.id);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!listing || busy) return;
    setBusy(true); setError('');
    try { await sendInquiry(listing.id, message); setSent(true); }
    catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }
  return <div className="page-width interior-page detail-page"><div className="detail-topline"><Link className="back-link" to="/"><ArrowLeft size={16} />Back to places</Link><button className="button secondary" onClick={() => void toggleSaved(listing.id)} aria-pressed={saved.includes(listing.id)}><Heart size={16} fill={saved.includes(listing.id) ? 'currentColor' : 'none'} />{saved.includes(listing.id) ? 'Saved' : 'Save place'}</button></div>
    {market && !listing.images.length ? <div className="detail-photo"><SourceCover listing={listing} large /><span className={`type-badge ${listing.listing_type.toLowerCase()}`}>{listing.listing_type}</span></div> : <div className="detail-photo"><img src={photos[photoIndex] || photos[0]} alt={listing.images.length ? `${listing.title}, photo ${photoIndex + 1}` : 'Apartment interior placeholder; the owner has not added photos'} /><span className={`type-badge ${listing.listing_type.toLowerCase()}`}>{listing.listing_type}</span>{photos.length > 1 && <><button aria-label="Previous photo" className="photo-arrow prev" onClick={() => setPhotoIndex((photoIndex - 1 + photos.length) % photos.length)}><ChevronLeft /></button><button aria-label="Next photo" className="photo-arrow next" onClick={() => setPhotoIndex((photoIndex + 1) % photos.length)}><ChevronRight /></button><span className="photo-count">{photoIndex + 1} / {photos.length}</span></>}{!listing.images.length && <span className="photo-count">Example image · photos coming soon</span>}</div>}
    <ListingTour key={listing.id} listing={listing} demo={isDemo}
      tours={!market && tourEnabled && listing.status === 'published' && (isDemo || connectedTours)} />
    <div className="detail-columns"><div><p className="eyebrow">{listing.neighborhood || listing.city} · {listing.state}</p><h1>{listing.title}</h1><p className="detail-address"><MapPin size={16} />{listing.address}, {listing.city}, {listing.state}</p><div className="detail-facts"><span><BedDouble />{bedroomLabel(listing.beds)}</span>{listing.baths > 0 && <span><Bath />{listing.baths} bath{listing.baths > 1 ? 's' : ''}</span>}{listing.sqft > 0 && <span><Scan />{listing.sqft.toLocaleString()} sqft</span>}</div>
      {check && <section className="detail-section price-check"><h2>Is the price fair?</h2>
        <p className={`verdict verdict-${check.verdict}`}><strong>{VERDICT_LABEL[check.verdict]}</strong> {VERDICT[check.verdict]}</p>
        <div className="price-check-stats"><span><small>This place, per bed</small>{money(check.perBed)}</span><span><small>Typical per bed</small>{money(check.median)}</span><span><small>Middle half of market</small>{money(check.low)}–{money(check.high)}</span></div>
        <p className="fine-print left">Compared with {check.count} {check.matchedOn} from Tier 1–3 sources. An estimate, not advice.</p>
      </section>}
      <section className="detail-section source-section"><h2>Where this listing comes from.</h2>
        <div className="source-panel"><TierBadge listing={listing} /><div><strong>{market ? market.name : 'Posted on RentCheck'}</strong><p>{TIERS[tier].blurb}</p>
          {market && <p className="muted">Price checked {dateLabel(market.collectedOn)}{market.priceMax ? `; listed range ${money(listing.price)}–${money(market.priceMax)}` : ''}.{market.incomeRestricted ? ' Income-restricted: you must qualify to rent it.' : ''}</p>}
          <Link to="/sources" className="text-link"><ShieldCheck size={14} />How we rate sources</Link></div></div>
      </section>
      <section className="detail-section"><h2>A little about this place.</h2><p className="description-text">{listing.description}</p></section><section className="detail-section"><h2>The little things that make a home.</h2>{listing.amenities.length ? <div className="amenities-grid">{listing.amenities.map(amenity => <span key={amenity}><Check size={17} />{amenity}</span>)}</div> : <p className="muted">Ask the owner about amenities.</p>}</section><section className="detail-section"><h2>Make your move.</h2><p className="availability"><CalendarDays size={19} />Available {dateLabel(listing.available_from)}{listing.available_to && ` through ${dateLabel(listing.available_to)}`}</p></section>
    </div><aside className="contact-card"><p className="contact-price">{market?.priceMax ? <span className="price-from">from </span> : null}{money(listing.price)}<span> / {unit}</span></p><p className="muted">{listing.listing_type === 'Sublease' ? 'A place for your in-between.' : 'A place for your next chapter.'}</p><div className="contact-host"><span className="avatar">{listing.host_name.slice(0, 1).toUpperCase()}</span><div>Listed by <strong>{listing.host_name}</strong><small>{market ? `Tier ${tier} · ${TIERS[tier].name}` : listing.listing_type === 'Sublease' ? 'Current tenant' : 'Listing host'}</small></div></div>{listing.status === 'rented' ? <p className="status-note">This place has found its next chapter. It’s no longer available.</p> : market ? (market.url ? <a className="button primary wide" href={market.url} target="_blank" rel="noreferrer">View the original listing<ExternalLink size={16} /></a> : <p className="status-note">Contact {market.name} for availability.</p>) : isOwner ? <Link className="button primary wide" to={`/listings/${listing.id}/edit`}>Edit your listing<ArrowRight size={16} /></Link> : <button className="button primary wide" onClick={() => { if (!user) setAuthOpen(true); else { setContactOpen(true); setSent(Boolean(existingInquiry)); } }}><Mail size={17} />{existingInquiry ? 'View your inquiry' : 'Contact the owner'}</button>}<p className="fine-print">{market ? `Collected from ${market.name}. Apply and arrange viewings through them.` : 'Arrange a viewing and discuss lease details directly with the owner.'}</p>{isDemo && !market && <p className="demo-note">Sample listing · Demo inquiries stay in this browser.</p>}</aside></div>
    {contactOpen && <Modal title="Contact the owner" onClose={() => setContactOpen(false)}><span className="modal-symbol">{sent ? <Check /> : <Send />}</span><p className="eyebrow">SAY HELLO TO YOUR NEXT PLACE</p><h2>{sent ? isDemo ? 'Your demo inquiry is saved.' : 'Your inquiry is on its way.' : `Hello, ${listing.host_name.split(' ')[0]}.`}</h2>{sent ? <><p className="muted">{isDemo ? 'This is a sample listing, so no real owner has been contacted.' : 'The owner can see your message in My listings and reply to your account email.'}</p><blockquote className="inquiry-preview">{existingInquiry?.message || message}</blockquote><button className="button primary wide" onClick={() => setContactOpen(false)}>Back to the place<ArrowRight size={16} /></button></> : <form onSubmit={submit}><p className="muted">Ask a question or introduce yourself. Your account email will be shared with the owner so they can reply.</p><label className="field">Your message<textarea required minLength={10} maxLength={2000} rows={5} value={message} onChange={event => setMessage(event.target.value)} /></label><p className="fine-print">Reply to: {user?.email}</p>{error && <p className="form-error" role="alert">{error}</p>}<button className="button primary wide" disabled={busy}>{busy ? 'Sending…' : isDemo ? 'Save demo inquiry' : 'Send inquiry'}<Send size={16} /></button></form>}</Modal>}
  </div>;
}
