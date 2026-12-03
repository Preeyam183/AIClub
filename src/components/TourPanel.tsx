import { Component, lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Box } from 'lucide-react';
import { connectedTours, demoTourFor, getPublicTour } from '../lib/tours';
import type { TourAsset } from '../lib/tours';
import type { SceneFacts } from '../lib/sceneFacts';
import type { Listing } from '../types';
import { ListingAssistant } from './ListingAssistant';

const TourViewer = lazy(() => import('./TourViewer'));

class TourErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed
      ? <p className="tour-feedback" role="alert">The 3D tour couldn’t open. The listing photos are still available.</p>
      : this.props.children;
  }
}

export function TourPreview({ asset, onReady, onFacts, highlight }: {
  asset: TourAsset; onReady?: (id: string) => void; onFacts?: (facts: SceneFacts) => void; highlight?: string[];
}) {
  return <TourErrorBoundary key={asset.revisionId}>
    <Suspense fallback={<p className="tour-feedback" role="status">Opening 3D viewer…</p>}>
      <TourViewer asset={asset} onReady={onReady} onFacts={onFacts} highlight={highlight} />
    </Suspense>
  </TourErrorBoundary>;
}

/**
 * The listing's 3D tour plus "Ask about this place". When tours are off or the listing has
 * no published tour, only the assistant shows (it still answers listing questions).
 */
export function ListingTour({ listing, demo, tours }: { listing: Listing; demo: boolean; tours: boolean }) {
  const listingId = listing.id;
  const [available, setAvailable] = useState(tours && demo);
  const [opened, setOpened] = useState(false);
  const [asset, setAsset] = useState<TourAsset | null>(null);
  const [error, setError] = useState('');
  const [facts, setFacts] = useState<SceneFacts | null>(null);
  const [highlight, setHighlight] = useState<string[]>([]);
  const headingId = useId();
  const panelId = useId();
  const request = useRef<AbortController | null>(null);
  const autoOpened = useRef(false);

  // Open the tour as soon as we know there is one, so every listing link lands on it.
  useEffect(() => {
    if (available && !autoOpened.current) {
      autoOpened.current = true;
      if (!opened) toggle();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available]);

  useEffect(() => {
    const discovery = new AbortController();
    if (tours && !demo && connectedTours) {
      void getPublicTour(listingId, discovery.signal).then(published => {
        if (!discovery.signal.aborted) setAvailable(Boolean(published));
      }).catch(() => {
        // Listings can still be browsed while the tour service is unavailable.
      });
    }
    return () => {
      discovery.abort();
      request.current?.abort();
    };
  }, [demo, listingId, tours]);

  function toggle() {
    if (opened) {
      request.current?.abort();
      setOpened(false);
      setAsset(null);
      return;
    }
    setError('');
    setOpened(true);
    if (demo) {
      setAsset(demoTourFor(listingId));
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    void getPublicTour(listingId, controller.signal).then(published => {
      if (controller.signal.aborted) return;
      if (published) setAsset(published);
      else setError('The 3D tour is no longer available. You can still browse the listing photos.');
    }).catch(() => {
      if (!controller.signal.aborted) setError('The 3D tour couldn’t open. You can still browse the listing photos.');
    });
  }

  const assistant = <ListingAssistant listing={listing} facts={facts} tourAvailable={available} tourOpen={opened}
    onNeedTour={() => { if (!opened) toggle(); }} onHighlight={setHighlight} />;

  if (!available) return <section className="listing-tour listing-explorer assistant-only">{assistant}</section>;
  return <section className="listing-tour listing-explorer" aria-labelledby={headingId}>
    <div className="listing-tour-heading">
      <div>
        <h2 id={headingId}>{demo ? 'Sample 3D tour' : '3D tour'}</h2>
        <p className="tour-help">{demo
          ? 'Walk through an illustrative layout of this place, then ask about any room or piece of furniture.'
          : 'Walk through the place, then ask about any room or piece of furniture.'}</p>
      </div>
      <button className="button secondary" type="button" aria-expanded={opened} aria-controls={panelId} onClick={toggle}>
        <Box size={16} aria-hidden="true" />{opened ? 'Close 3D tour' : 'View 3D tour'}
      </button>
    </div>
    <div className={`explorer-grid${opened ? ' with-tour' : ''}`}>
      <div id={panelId} hidden={!opened} className="explorer-tour">
        {opened && (asset ? <TourPreview asset={asset} onFacts={setFacts} highlight={highlight} /> : error
          ? <p className="tour-feedback" role="alert">{error}</p>
          : <p className="tour-feedback" role="status">Getting the 3D tour…</p>)}
      </div>
      {assistant}
    </div>
  </section>;
}
