import { Component, lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Box } from 'lucide-react';
import { connectedTours, demoTour, getPublicTour } from '../lib/tours';
import type { TourAsset } from '../lib/tours';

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

export function TourPreview({ asset, onReady }: { asset: TourAsset; onReady?: (id: string) => void }) {
  return <TourErrorBoundary key={asset.revisionId}>
    <Suspense fallback={<p className="tour-feedback" role="status">Opening 3D viewer…</p>}>
      <TourViewer asset={asset} onReady={onReady} />
    </Suspense>
  </TourErrorBoundary>;
}

export function ListingTour({ listingId, demo }: { listingId: string; demo: boolean }) {
  const [available, setAvailable] = useState(demo);
  const [opened, setOpened] = useState(false);
  const [asset, setAsset] = useState<TourAsset | null>(null);
  const [error, setError] = useState('');
  const headingId = useId();
  const panelId = useId();
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    const discovery = new AbortController();
    if (!demo && connectedTours) {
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
  }, [demo, listingId]);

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
      setAsset(demoTour);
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

  if (!available) return null;
  return <section className="listing-tour" aria-labelledby={headingId}>
    <div className="listing-tour-heading">
      <div>
        <h2 id={headingId}>{demo ? 'Sample 3D tour' : '3D tour'}</h2>
        {demo && <p className="tour-help">Explore an illustrative room in the RentCheck demo.</p>}
      </div>
      <button className="button secondary" type="button" aria-expanded={opened} aria-controls={panelId} onClick={toggle}>
        <Box size={16} aria-hidden="true" />{opened ? 'Close 3D tour' : 'View 3D tour'}
      </button>
    </div>
    <div id={panelId} hidden={!opened}>
      {opened && (asset ? <TourPreview asset={asset} /> : error
        ? <p className="tour-feedback" role="alert">{error}</p>
        : <p className="tour-feedback" role="status">Getting the 3D tour…</p>)}
    </div>
  </section>;
}
