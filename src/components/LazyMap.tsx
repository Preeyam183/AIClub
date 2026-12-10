import { lazy, Suspense, useEffect, useState } from 'react';
import type { MapProps } from './MapView';

const MapView = lazy(() => import('./MapView'));

/** Loads the map code only in the browser, after first paint. */
export function LazyMap(props: MapProps) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const fallback = <div className={`map-view map-loading ${props.className ?? ''}`}><span>Loading map…</span></div>;
  return mounted ? <Suspense fallback={fallback}><MapView {...props} /></Suspense> : fallback;
}
