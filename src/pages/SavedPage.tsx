import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Bell, Heart } from 'lucide-react';
import { errorText, useApp } from '../context/AppContext';
import type { AlertsStatus } from '../context/AppContext';
import type { SavedAlert } from '../lib/alertStore';
import { ALERT_EMAILS_ENABLED, amountLabel } from '../lib/priceAlerts';
import { dateLabel } from '../lib/listings';
import { isDemo } from '../lib/supabase';
import type { Listing } from '../types';
import { ListingCard } from '../components/ListingCard';
import { EmptyState } from '../components/Layout';

/** The renter's saved price-drop alerts, each with a way to turn it off. */
export function SavedAlertsList({ alerts, status, listings, onRetry, onTurnOff }: {
  alerts: SavedAlert[]; status: AlertsStatus; listings: Listing[]; onRetry: () => void; onTurnOff: (id: string) => Promise<void>;
}) {
  const [turningOff, setTurningOff] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);
  const { hash } = useLocation();
  useEffect(() => { if (hash === '#price-alerts' && status === 'ready') section.current?.scrollIntoView({ block: 'start' }); }, [hash, status]);

  async function turnOff(id: string) {
    setTurningOff(id);
    try { await onTurnOff(id); } finally { setTurningOff(null); }
  }
  return <section ref={section} id="price-alerts" className="saved-alerts" aria-labelledby="price-alerts-heading">
    <h2 id="price-alerts-heading"><Bell size={18} aria-hidden="true" />Price-drop alerts</h2>
    {!ALERT_EMAILS_ENABLED && <p className="saved-alerts-note">Email delivery isn’t enabled yet, so saved alerts don’t send anything for now.</p>}
    {status === 'error' ? <div className="error-panel" role="alert"><p>We couldn’t load your alerts.</p><button className="button secondary" onClick={onRetry}>Try again</button></div>
      : status === 'loading' ? <p className="loading-text">Loading your alerts…</p>
      : !alerts.length ? <p className="saved-alerts-empty">No price-drop alerts yet. Ask RentCheck on the Browse page to watch a place’s rent.</p>
      : <ul className="saved-alert-list">{alerts.map(alert => {
        const listing = listings.find(item => item.id === alert.listing_id);
        return <li key={alert.id}>
          <div>
            {listing ? <Link to={`/listings/${listing.id}`}>{listing.title}</Link> : <strong>A place that’s no longer available</strong>}
            <span>{`${ALERT_EMAILS_ENABLED ? 'Email' : 'Alert'} when the listed rent drops below ${amountLabel(alert.threshold, alert.basis)}`}</span>
            <span className="saved-alert-date">{`Saved ${dateLabel(alert.created_at)}`}</span>
          </div>
          <button type="button" className="button secondary" disabled={turningOff === alert.id} onClick={() => void turnOff(alert.id)}
            aria-label={`Turn off the alert for ${listing?.title ?? 'this place'}`}>{turningOff === alert.id ? 'Turning off…' : 'Turn off'}</button>
        </li>;
      })}</ul>}
  </section>;
}

export function SavedPage() {
  const { user, saved, listings, setAuthOpen, loading, loadError, refresh, alerts, alertsStatus, loadAlerts, turnOffAlert, notify } = useApp();
  async function turnOff(id: string) {
    try { await turnOffAlert(id); notify('Alert turned off.'); } catch (error) { notify(errorText(error), true); }
  }
  const places = listings.filter(item => saved.includes(item.id) && item.status === 'published');
  return <div className="page-width interior-page"><p className="eyebrow"><Heart size={14} /> YOUR SHORTLIST</p><h1>Saved listings</h1><p className="page-description">A few favorites for your next chapter.</p>
    {!user ? <EmptyState title="Make room for your favorites." description="Sign in to save the places you love and come back to them later." action="Sign in" onClick={() => setAuthOpen(true)} /> : loadError ? <EmptyState title="We couldn’t load your saved places." description={loadError} action="Try again" onClick={() => void refresh()} /> : loading ? <p className="loading-text">Loading saved places…</p> : places.length ? <><p className="results-count">{places.length} saved {places.length === 1 ? 'place' : 'places'}</p><div className="listing-grid">{places.map(listing => <ListingCard key={listing.id} listing={listing} />)}</div></> : <EmptyState title="Your next home could be a heart away." description="Tap the heart on a listing to keep it here. Only available places appear in your shortlist." action="Explore places" />}
    {user && !isDemo && <SavedAlertsList alerts={alerts} status={alertsStatus} listings={listings} onRetry={() => void loadAlerts()} onTurnOff={turnOff} />}
  </div>;
}
