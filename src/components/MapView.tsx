import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Bath, BedDouble, Expand, LocateFixed, Minus, Plus, Scan, Shrink } from 'lucide-react';
import { CAMPUSES, cachedPrecise, storePrecise } from '../lib/geo';
import type { LatLng } from '../lib/geo';
import type { Row } from '../lib/market';
import { VERDICTS } from '../lib/market';
import { Photo, Rent, TierBadge } from './ui';

const GOOGLE_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;
const CENTER: LatLng = { lat: 40.5045, lng: -74.4500 };

export type MapProps = {
  rows: Row[]; selected?: string | null; onSelect?: (key: string | null) => void;
  zoom?: number; single?: boolean; className?: string; children?: ReactNode; returnTo?: string;
};

/** What the base map (Google or Leaflet) gives the overlay: projection, zoom and a way to move. */
type Base = {
  project: (at: LatLng) => { x: number; y: number } | null;
  zoomBy: (delta: number) => void;
  fit: (points: LatLng[], maxZoom?: number) => void;
  zoomTo: (at: LatLng, zoom: number) => void;
  zoom: () => number;
};

const short = (price: number | null) => price == null ? '—' : price >= 10000 ? `$${Math.round(price / 1000)}k` : `$${(price / 1000).toFixed(price % 1000 ? 1 : 0)}k`;

export default function MapView(props: MapProps) {
  const [base, setBase] = useState<Base | null>(null);
  const [tick, setTick] = useState(0);
  const [precise, setPrecise] = useState<Record<string, LatLng>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const frame = useRef(0);
  const redraw = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => setTick(value => value + 1));
  }, []);
  const host = useRef<HTMLDivElement>(null);
  const useGoogle = Boolean(GOOGLE_KEY);
  const [googleFailed, setGoogleFailed] = useState(false);

  const located = useMemo(() => props.rows.map(row => ({ row, at: precise[row.key] ?? row.at })).filter((item): item is { row: Row; at: LatLng & { precision?: string } } => Boolean(item.at)), [props.rows, precise]);

  // Fit to the listings when they change.
  useEffect(() => {
    if (!base || !located.length) return;
    if (props.single) base.zoomTo(located[0].at, 16);
    else base.fit(located.map(item => item.at), 15);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, props.rows, props.single]);

  // Group pins that would overlap on screen into numbered clusters.
  const groups = useMemo(() => {
    if (!base) return [];
    const placed = located.map(item => ({ ...item, point: base.project(item.at) })).filter(item => item.point);
    const clusters: { x: number; y: number; members: typeof placed }[] = [];
    const radius = props.single ? 0 : 38;
    for (const item of placed) {
      const near = clusters.find(group => Math.hypot(group.x - item.point!.x, group.y - item.point!.y) < radius);
      if (near && base.zoom() < 17) { near.members.push(item); near.x = (near.x * (near.members.length - 1) + item.point!.x) / near.members.length; near.y = (near.y * (near.members.length - 1) + item.point!.y) / near.members.length; }
      else clusters.push({ x: item.point!.x, y: item.point!.y, members: [item] });
    }
    return clusters;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, located, tick, props.single]);

  const campusPoints = base ? CAMPUSES.map(campus => ({ campus, point: base.project(campus.at) })) : [];
  const opened = groups.flatMap(group => group.members).find(item => item.row.key === open);

  return <div className={`map-view ${props.className ?? ''}${full ? ' is-full' : ''}`}>
    {useGoogle && !googleFailed
      ? <GoogleBase host={host} onReady={setBase} onMove={redraw} onFail={() => setGoogleFailed(true)} single={props.single} rows={props.rows} onPrecise={setPrecise} />
      : <LeafletBase host={host} onReady={setBase} onMove={redraw} single={props.single} />}
    <div ref={host} className="map-canvas" />
    <div className="map-overlay" onClick={() => setOpen(null)}>
      {campusPoints.map(({ campus, point }) => point && <span key={campus.name} className="map-campus" style={{ left: point.x, top: point.y }}><i />{campus.short}</span>)}
      {groups.map(group => group.members.length > 1
        ? <button key={group.members[0].row.key} type="button" className="map-cluster" style={{ left: group.x, top: group.y }} aria-label={`${group.members.length} listings here, zoom in`}
            onClick={event => { event.stopPropagation(); base?.fit(group.members.map(item => item.at), 18); }}>{group.members.length}</button>
        : <button key={group.members[0].row.key} type="button"
            className={`map-pill ${group.members[0].row.check?.verdict ?? 'none'}${group.members[0].row.key === props.selected || group.members[0].row.key === open ? ' active' : ''}`}
            style={{ left: group.x, top: group.y }} aria-label={`${group.members[0].row.address}, ${short(group.members[0].row.price)}`}
            onMouseEnter={() => props.onSelect?.(group.members[0].row.key)}
            onClick={event => { event.stopPropagation(); setOpen(group.members[0].row.key); props.onSelect?.(group.members[0].row.key); }}>
            {group.members[0].row.check && group.members[0].row.check.verdict !== 'fair' && <i aria-hidden="true" />}{short(group.members[0].row.price)}
          </button>)}
      {opened && !props.single && <MapCard row={opened.row} x={groups.find(group => group.members.includes(opened))?.x ?? 0} y={groups.find(group => group.members.includes(opened))?.y ?? 0} returnTo={props.returnTo} approximate={!precise[opened.row.key]} />}
    </div>
    {props.children && <div className="map-chips">{props.children}</div>}
    <div className="map-controls">
      {!props.single && <button type="button" aria-label={full ? 'Exit full screen' : 'Full screen map'} onClick={() => { setFull(!full); setTimeout(redraw, 60); }}>{full ? <Shrink size={17} /> : <Expand size={17} />}</button>}
      <span className="map-zoom"><button type="button" aria-label="Zoom out" onClick={() => base?.zoomBy(-1)}><Minus size={17} /></button><button type="button" aria-label="Zoom in" onClick={() => base?.zoomBy(1)}><Plus size={17} /></button></span>
      <button type="button" className="map-locate" aria-label="Show all listings" onClick={() => located.length && base?.fit(located.map(item => item.at), props.single ? 16 : 15)}><LocateFixed size={17} /></button>
    </div>
    {!props.single && <p className="map-attrib-note">{useGoogle && !googleFailed ? 'Pins geocoded with Google Maps' : 'Pins are approximate (street level)'}</p>}
  </div>;
}

function MapCard({ row, x, y, returnTo, approximate }: { row: Row; x: number; y: number; returnTo?: string; approximate: boolean }) {
  return <Link to={row.href} state={returnTo ? { returnTo } : undefined} className="map-card" style={{ left: x, top: y }} onClick={event => event.stopPropagation()}>
    <Photo row={row} className="map-card-photo" />
    <span className="map-card-body">
      <span className="map-card-top"><Rent row={row} />{row.check && <span className={`dot-label ${row.check.verdict}`}>{VERDICTS[row.check.verdict].short}</span>}</span>
      <span className="map-card-addr">{row.address}</span>
      <span className="map-card-facts">{row.beds != null && <span><BedDouble size={13} />{row.beds === 0 ? 'Studio' : row.beds}</span>}{row.baths != null && <span><Bath size={13} />{row.baths}</span>}{row.sqft != null && <span><Scan size={12} />{row.sqft} ft²</span>}<TierBadge tier={row.tier} /></span>
      {approximate && <small>Approximate location</small>}
    </span>
  </Link>;
}

type BaseProps = { host: React.RefObject<HTMLDivElement | null>; onReady: (base: Base) => void; onMove: () => void; single?: boolean };

function LeafletBase({ host, onReady, onMove, single }: BaseProps) {
  useEffect(() => {
    if (!host.current) return;
    const map = L.map(host.current, { zoomControl: false, zoomAnimation: false, fadeAnimation: true, scrollWheelZoom: !single, attributionControl: true }).setView([CENTER.lat, CENTER.lng], 14);
    L.tileLayer('https://{s}.basemap.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
      maxZoom: 19, subdomains: 'abcd',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
    }).addTo(map);
    map.on('move zoom resize viewreset', onMove);
    const observer = new ResizeObserver(() => { map.invalidateSize(); onMove(); });
    observer.observe(host.current);
    onReady({
      project: at => { const point = map.latLngToContainerPoint([at.lat, at.lng]); return { x: point.x, y: point.y }; },
      zoomBy: delta => map.setZoom(map.getZoom() + delta),
      fit: (points, maxZoom = 15) => points.length === 1 ? map.setView([points[0].lat, points[0].lng], Math.min(maxZoom, 16)) : map.fitBounds(L.latLngBounds(points.map(p => [p.lat, p.lng] as [number, number])), { padding: [70, 70], maxZoom }),
      zoomTo: (at, zoom) => map.setView([at.lat, at.lng], zoom),
      zoom: () => map.getZoom(),
    });
    return () => { observer.disconnect(); map.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

declare global { interface Window { google?: any; __rentcheckMaps?: Promise<any> } }

function loadGoogle(): Promise<any> {
  if (window.google?.maps) return Promise.resolve(window.google);
  window.__rentcheckMaps ??= new Promise((resolve, reject) => {
    const callback = `rentcheckMapsReady${Date.now()}`;
    (window as any)[callback] = () => resolve(window.google);
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(GOOGLE_KEY!)}&v=weekly&loading=async&callback=${callback}`;
    script.async = true;
    script.onerror = () => reject(new Error('Google Maps failed to load'));
    document.head.appendChild(script);
  });
  return window.__rentcheckMaps;
}

const GOOGLE_STYLE = [
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.park', stylers: [{ visibility: 'on' }] },
  { featureType: 'poi.school', stylers: [{ visibility: 'on' }] },
  { featureType: 'transit', stylers: [{ visibility: 'simplified' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#5f6b7a' }] },
  { featureType: 'landscape', stylers: [{ color: '#f2efe9' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#ffffff' }] },
  { featureType: 'water', stylers: [{ color: '#bfdbe6' }] },
];

function GoogleBase({ host, onReady, onMove, single, rows, onPrecise, onFail }: BaseProps & { rows: Row[]; onPrecise: (value: Record<string, LatLng>) => void; onFail: () => void }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    loadGoogle().then(google => {
      if (cancelled || !host.current) return;
      const map = new google.maps.Map(host.current, { center: CENTER, zoom: 14, styles: GOOGLE_STYLE, disableDefaultUI: true, gestureHandling: single ? 'cooperative' : 'greedy', clickableIcons: false });
      const probe = new google.maps.OverlayView();
      probe.onAdd = () => undefined; probe.onRemove = () => undefined;
      probe.draw = () => onMove();
      probe.setMap(map);
      map.addListener('bounds_changed', onMove);
      google.maps.event.addListenerOnce(map, 'idle', () => {
        onReady({
          project: at => { const projection = probe.getProjection(); const point = projection?.fromLatLngToContainerPixel(new google.maps.LatLng(at.lat, at.lng)); return point ? { x: point.x, y: point.y } : null; },
          zoomBy: delta => map.setZoom(map.getZoom() + delta),
          fit: (points, maxZoom = 15) => {
            if (points.length === 1) { map.setCenter(points[0]); map.setZoom(Math.min(maxZoom, 16)); return; }
            const bounds = new google.maps.LatLngBounds();
            points.forEach(point => bounds.extend(point));
            map.fitBounds(bounds, 70);
            google.maps.event.addListenerOnce(map, 'idle', () => { if (map.getZoom() > maxZoom) map.setZoom(maxZoom); });
          },
          zoomTo: (at, zoom) => { map.setCenter(at); map.setZoom(zoom); },
          zoom: () => map.getZoom(),
        });
        setReady(true);
      });
    }).catch(onFail);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Geocode addresses precisely, cached in this browser.
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    const geocoder = new window.google.maps.Geocoder();
    const todo = rows.filter(row => /^\d/.test(row.address)).slice(0, 150);
    const found: Record<string, LatLng> = {};
    for (const row of todo) { const hit = cachedPrecise(row.address); if (hit) found[row.key] = hit; }
    onPrecise({ ...found });
    (async () => {
      for (const row of todo) {
        if (cancelled || found[row.key]) continue;
        try {
          const place = /new brunswick|highland park|piscataway/i.test(row.address) ? row.address : `${row.address}, ${row.area.includes('Park') ? 'Highland Park' : 'New Brunswick'}, NJ`;
          const { results } = await geocoder.geocode({ address: place, bounds: { north: 40.56, south: 40.46, east: -74.40, west: -74.50 } });
          const location = results?.[0]?.geometry?.location;
          if (location) { const at = { lat: location.lat(), lng: location.lng() }; storePrecise(row.address, at); found[row.key] = at; if (!cancelled) onPrecise({ ...found }); }
        } catch { /* keep the approximate pin */ }
        await new Promise(resolve => setTimeout(resolve, 110));
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, rows]);
  return null;
}
