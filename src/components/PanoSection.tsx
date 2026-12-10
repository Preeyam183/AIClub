import { lazy, Suspense, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Orbit, Video } from 'lucide-react';
import { loadPanoTour } from '../lib/panoData';
import { loadStudioTour } from '../lib/panoStore';
import type { PanoTourData } from '../lib/panoData';

const PanoTour = lazy(() => import('./PanoTour').then(module => ({ default: module.PanoTour })));

/** Shows the listing's 360° photo tour when public/tours/360/<id>/tour.json exists. */
export function PanoSection({ tourId, heading = '360° tour', editable = false }: { tourId: string; heading?: string; editable?: boolean }) {
  const [tour, setTour] = useState<PanoTourData | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setTour(null);
    void (editable ? loadStudioTour(tourId) : Promise.resolve(null)).then(local => local ?? loadPanoTour(tourId, controller.signal)).then(data => { if (!controller.signal.aborted) setTour(data); });
    return () => controller.abort();
  }, [tourId, editable]);
  if (!tour) return editable ? <div className="pano-cta"><Video size={16} /> No 360° tour yet. <Link to={`/tour-studio?listing=${encodeURIComponent(tourId)}`}>Make one from phone videos</Link></div> : null;
  return <section className="panel pano-section" aria-label={heading}>
    <header><h2><Orbit size={18} /> {heading}</h2><span className="muted-small">{tour.rooms.length} rooms{editable && <> · <Link to={`/tour-studio?listing=${encodeURIComponent(tourId)}`}>Edit in Tour studio</Link></>}</span></header>
    <Suspense fallback={<div className="pano pano-wait" aria-hidden="true" />}><PanoTour tour={tour} /></Suspense>
  </section>;
}
