import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { CAMPUSES, cachedPrecise, storePrecise } from '../lib/geo';
import type { LatLng } from '../lib/geo';
import type { Row } from '../lib/market';
import { VERDICTS } from '../lib/market';

const GOOGLE_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;
const CENTER: LatLng = { lat: 40.5045, lng: -74.4500 };

export type MapProps = { rows: Row[]; selected?: string | null; onSelect?: (key: string) => void; zoom?: number; single?: boolean; className?: string };

const pillText = (row: Row) => row.price == null ? '—' : row.price >= 10000 ? `$${Math.round(row.price / 1000)}k` : `$${(row.price / 1000).toFixed(row.price % 1000 ? 1 : 0)}k`;
const pillHtml = (row: Row, active: boolean) =>
  `<button type="button" class="map-pill ${row.check?.verdict ?? 'none'}${active ? ' active' : ''}" aria-label="${row.address}, ${pillText(row)}">${pillText(row)}</button>`;
const campusHtml = (name: string) => `<span class="map-campus"><i></i>${name}</span>`;
const popupHtml = (row: Row) => `<a class="map-popup" href="${row.href}"><strong>${row.address}</strong><span>${row.area} · T${row.tier} · ${row.sourceName}</span>${row.check ? `<em class="${row.check.verdict}">${VERDICTS[row.check.verdict].label}</em>` : ''}${row.at?.precision !== 'exact' ? '<small>Approximate location</small>' : ''}</a>`;

/** Google Maps when VITE_GOOGLE_MAPS_API_KEY is set, OpenStreetMap (CARTO tiles via Leaflet) otherwise. */
export default function MapView(props: MapProps) {
  return GOOGLE_KEY ? <GoogleMap {...props} /> : <LeafletMap {...props} />;
}

function LeafletMap({ rows, selected, onSelect, zoom = 14, single = false, className = '' }: MapProps) {
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const markers = useRef(new Map<string, L.Marker>());

  useEffect(() => {
    if (!host.current) return;
    const instance = L.map(host.current, { zoomControl: false, attributionControl: true, scrollWheelZoom: !single }).setView([CENTER.lat, CENTER.lng], zoom);
    L.control.zoom({ position: 'bottomright' }).addTo(instance);
    L.tileLayer('https://{s}.basemap.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
      maxZoom: 19, subdomains: 'abcd',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
    }).addTo(instance);
    for (const campus of CAMPUSES) {
      L.marker([campus.at.lat, campus.at.lng], { icon: L.divIcon({ className: 'map-campus-icon', html: campusHtml(campus.short), iconSize: [0, 0] }), keyboard: false, interactive: false }).addTo(instance);
    }
    layer.current = L.layerGroup().addTo(instance);
    map.current = instance;
    return () => { instance.remove(); map.current = null; };
  }, [single, zoom]);

  useEffect(() => {
    const instance = map.current, group = layer.current;
    if (!instance || !group) return;
    group.clearLayers();
    markers.current.clear();
    const placed = rows.filter(row => row.at);
    for (const row of placed) {
      const marker = L.marker([row.at!.lat, row.at!.lng], { icon: L.divIcon({ className: 'map-pill-icon', html: pillHtml(row, row.key === selected), iconSize: [0, 0] }), riseOnHover: true })
        .bindPopup(popupHtml(row), { closeButton: false, offset: [0, -14] })
        .on('click', () => onSelect?.(row.key))
        .addTo(group);
      markers.current.set(row.key, marker);
    }
    if (single && placed[0]) instance.setView([placed[0].at!.lat, placed[0].at!.lng], 15);
    else if (placed.length > 1) instance.fitBounds(L.latLngBounds(placed.map(row => [row.at!.lat, row.at!.lng] as [number, number])), { padding: [40, 40], maxZoom: 15 });
    // Only refit when the set of listings changes, not when the selection does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, single]);

  useEffect(() => {
    for (const [key, marker] of markers.current) {
      const row = rows.find(item => item.key === key);
      if (row) marker.setIcon(L.divIcon({ className: 'map-pill-icon', html: pillHtml(row, key === selected), iconSize: [0, 0] }));
      if (key === selected) { marker.setZIndexOffset(1000); if (!single) map.current?.panTo(marker.getLatLng(), { animate: true }); }
      else marker.setZIndexOffset(0);
    }
  }, [selected, rows, single]);

  return <div className={`map-view ${className}`}><div ref={host} className="map-canvas" /><MapLegend precise={false} /></div>;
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
  { elementType: 'geometry', stylers: [{ color: '#f3f4f2' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#5f7088' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#fbfcfc' }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.school', stylers: [{ visibility: 'on' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#ffffff' }] },
  { featureType: 'road.arterial', elementType: 'geometry', stylers: [{ color: '#e9ecee' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#cfdde6' }] },
  { featureType: 'transit', stylers: [{ visibility: 'simplified' }] },
];

function GoogleMap({ rows, selected, onSelect, zoom = 14, single = false, className = '' }: MapProps) {
  const host = useRef<HTMLDivElement>(null);
  const state = useRef<{ map: any; overlays: Map<string, any>; info: any; Pill: any } | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [precise, setPrecise] = useState<Record<string, LatLng>>({});

  useEffect(() => {
    let cancelled = false;
    loadGoogle().then(google => {
      if (cancelled || !host.current) return;
      const map = new google.maps.Map(host.current, {
        center: CENTER, zoom, styles: GOOGLE_STYLE, disableDefaultUI: true, zoomControl: true,
        gestureHandling: single ? 'cooperative' : 'greedy', clickableIcons: false,
      });
      class Pill extends google.maps.OverlayView {
        element: HTMLDivElement; position: any;
        constructor(position: any, html: string, onClick?: () => void) {
          super(); this.position = position;
          this.element = document.createElement('div');
          this.element.className = 'gmap-overlay';
          this.element.innerHTML = html;
          if (onClick) this.element.addEventListener('click', onClick);
        }
        onAdd() { this.getPanes().overlayMouseTarget.appendChild(this.element); }
        draw() {
          const point = this.getProjection().fromLatLngToDivPixel(this.position);
          if (point) { this.element.style.left = `${point.x}px`; this.element.style.top = `${point.y}px`; }
        }
        onRemove() { this.element.remove(); }
      }
      for (const campus of CAMPUSES) new Pill(new google.maps.LatLng(campus.at.lat, campus.at.lng), campusHtml(campus.short)).setMap(map);
      state.current = { map, overlays: new Map(), info: new google.maps.InfoWindow({ disableAutoPan: false }), Pill };
      setReady(true);
    }).catch(() => setFailed(true));
    return () => { cancelled = true; };
  }, [single, zoom]);

  // Geocode addresses precisely (cached in the browser), a few at a time.
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    const google = window.google;
    const geocoder = new google.maps.Geocoder();
    const todo = rows.filter(row => row.address && /^\d/.test(row.address)).slice(0, 120);
    const found: Record<string, LatLng> = {};
    for (const row of todo) { const hit = cachedPrecise(row.address); if (hit) found[row.key] = hit; }
    setPrecise(found);
    (async () => {
      for (const row of todo) {
        if (cancelled) return;
        if (found[row.key]) continue;
        try {
          const { results } = await geocoder.geocode({ address: `${row.address}, ${row.area.includes('Park') ? 'Highland Park' : 'New Brunswick'}, NJ`, bounds: { north: 40.56, south: 40.46, east: -74.40, west: -74.50 } });
          const location = results?.[0]?.geometry?.location;
          if (location) {
            const at = { lat: location.lat(), lng: location.lng() };
            storePrecise(row.address, at);
            found[row.key] = at;
            if (!cancelled) setPrecise({ ...found });
          }
        } catch { /* quota or no match: keep the approximate pin */ }
        await new Promise(resolve => setTimeout(resolve, 120));
      }
    })();
    return () => { cancelled = true; };
  }, [ready, rows]);

  useEffect(() => {
    const current = state.current;
    if (!ready || !current) return;
    const google = window.google;
    for (const overlay of current.overlays.values()) overlay.setMap(null);
    current.overlays.clear();
    const bounds = new google.maps.LatLngBounds();
    for (const row of rows) {
      const at = precise[row.key] ?? row.at;
      if (!at) continue;
      const position = new google.maps.LatLng(at.lat, at.lng);
      const shown = { ...row, at: { ...at, precision: precise[row.key] ? 'exact' as const : row.at!.precision } };
      const overlay = new current.Pill(position, pillHtml(row, row.key === selected), () => {
        onSelect?.(row.key);
        current.info.setContent(popupHtml(shown));
        current.info.setPosition(position);
        current.info.open({ map: current.map });
      });
      overlay.setMap(current.map);
      current.overlays.set(row.key, overlay);
      bounds.extend(position);
    }
    if (single && !bounds.isEmpty()) { current.map.setCenter(bounds.getCenter()); current.map.setZoom(16); }
    else if (!bounds.isEmpty()) current.map.fitBounds(bounds, 48);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, rows, precise, single]);

  useEffect(() => {
    const current = state.current;
    if (!current) return;
    for (const [key, overlay] of current.overlays) {
      const pill = overlay.element.firstElementChild as HTMLElement | null;
      pill?.classList.toggle('active', key === selected);
      overlay.element.style.zIndex = key === selected ? '10' : '';
      if (key === selected && !single) current.map.panTo(overlay.position);
    }
  }, [selected, single]);

  if (failed) return <LeafletMap rows={rows} selected={selected} onSelect={onSelect} zoom={zoom} single={single} className={className} />;
  return <div className={`map-view ${className}`}><div ref={host} className="map-canvas" /><MapLegend precise /></div>;
}

function MapLegend({ precise }: { precise: boolean }) {
  return <div className="map-legend" aria-hidden="true">
    <span><i className="good_deal" />Good deal</span><span><i className="fair" />Fair</span><span><i className="above" />High</span><span><i className="too_low" />Too low</span>
    <small>{precise ? 'Pins geocoded with Google Maps' : 'Pins are approximate (street level)'}</small>
  </div>;
}
