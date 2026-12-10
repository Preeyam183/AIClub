import { useEffect, useRef, useState } from 'react';
import { BackSide, LinearFilter, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, SphereGeometry, SRGBColorSpace, TextureLoader, Vector3, WebGLRenderer } from 'three';
import type { Texture } from 'three';
import { ArrowUp, Expand, Pause, Play, Shrink } from 'lucide-react';

/**
 * 360° photo tour, like Street View: stand in a room, drag to look around, click an arrow to walk into
 * the next room. A tour is a folder in public/tours/360/<id>/ with equirectangular images (2:1) and a
 * tour.json (see scripts/make-360-tour.mjs). `u` is a horizontal position in the image from 0 to 1.
 */
export type PanoLink = { to: string; u: number; v?: number };
export type PanoRoom = { id: string; label: string; image: string; width?: number; length?: number; startU?: number; vfov?: number; links: PanoLink[] };
export type PanoTourData = { id: string; title: string; source?: string; rooms: PanoRoom[] };

const base = (id: string) => `${import.meta.env.BASE_URL}tours/360/${encodeURIComponent(id)}/`;
/** Room images can be files in the tour folder or full URLs (data:, blob:, https:) for tours made in the studio. */
export const imageUrl = (tourId: string, image: string) => /^(data:|blob:|https?:)/.test(image) ? image : `${base(tourId)}${image}`;

export async function loadPanoTour(id: string, signal?: AbortSignal): Promise<PanoTourData | null> {
  try {
    const response = await fetch(`${base(id)}tour.json`, { signal });
    if (!response.ok || !(response.headers.get('content-type') ?? '').includes('json')) return null;
    const data = await response.json() as PanoTourData;
    return Array.isArray(data.rooms) && data.rooms.length ? data : null;
  } catch { return null; }
}

/** Point on the inside of the sphere for image position (u, v), matching three's sphere UVs flipped inside out. */
function pointFor(u: number, v: number, radius = 1) {
  const phi = u * Math.PI * 2, theta = v * Math.PI;
  return new Vector3(Math.cos(phi) * Math.sin(theta), Math.cos(theta), Math.sin(phi) * Math.sin(theta)).multiplyScalar(radius);
}

export function PanoTour({ tour, onRoom }: { tour: PanoTourData; onRoom?: (room: PanoRoom) => void }) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const api = useRef<{ show: (room: PanoRoom) => void; render: () => void; setAuto: (on: boolean) => void } | null>(null);
  const [room, setRoom] = useState(tour.rooms[0]);
  const [loading, setLoading] = useState(true);
  const [full, setFull] = useState(false);
  const [auto, setAuto] = useState(true);
  const [failed, setFailed] = useState(false);
  const [hotspots, setHotspots] = useState<{ link: PanoLink; x: number; y: number; visible: boolean }[]>([]);
  const debug = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('pano-debug');
  const [pointerU, setPointerU] = useState<number | null>(null);

  useEffect(() => {
    const element = canvas.current, host = frame.current;
    if (!element || !host) return;
    let renderer: WebGLRenderer;
    try { renderer = new WebGLRenderer({ canvas: element, antialias: true }); } catch { setFailed(true); return; }
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const scene = new Scene();
    const camera = new PerspectiveCamera(75, 1, 0.1, 100);
    const geometry = new SphereGeometry(10, 64, 40);
    const material = new MeshBasicMaterial({ side: BackSide });
    scene.add(new Mesh(geometry, material));
    // BackSide shows the inside; flip U so images read the right way round.
    geometry.scale(-1, 1, 1);
    material.side = 0;
    const loader = new TextureLoader();
    const cache = new Map<string, Texture>();
    let lon = 0, lat = 0, fov = 75, limit = 1.35, current: PanoRoom | null = null, autoOn = true, frameId = 0, idleSince = performance.now();
    const look = new Vector3();
    const project = new Vector3();

    const render = () => {
      const phi = lon, theta = Math.PI / 2 - lat;
      look.set(Math.cos(phi) * Math.sin(theta), Math.cos(theta), Math.sin(phi) * Math.sin(theta));
      camera.fov = fov; camera.updateProjectionMatrix();
      camera.lookAt(look);
      renderer.render(scene, camera);
      if (!current) return;
      const width = host.clientWidth, height = host.clientHeight;
      setHotspots(current.links.map(link => {
        project.copy(pointFor(link.u, link.v ?? 0.6, 5)).project(camera);
        const visible = project.z < 1 && Math.abs(project.x) < 1.1 && Math.abs(project.y) < 1.1;
        return { link, visible, x: (project.x + 1) / 2 * width, y: (1 - project.y) / 2 * height };
      }));
    };
    const resize = () => {
      const width = Math.max(host.clientWidth, 1), height = Math.max(host.clientHeight, 1);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      render();
    };
    const tick = () => {
      if (autoOn && performance.now() - idleSince > 2500) { lon += 0.0009; render(); }
      frameId = requestAnimationFrame(tick);
    };
    const show = (next: PanoRoom) => {
      setLoading(true);
      const apply = (texture: Texture) => {
        material.map = texture; material.needsUpdate = true;
        current = next;
        limit = next.vfov ? Math.max(0, (next.vfov / 2 - 20) * Math.PI / 180) : 1.35;
        lon = Math.PI * 2 * (next.startU ?? 0.5); lat = 0; fov = next.vfov ? Math.min(75, Math.max(45, next.vfov + 8)) : 75;
        setLoading(false); render();
      };
      const cached = cache.get(next.image);
      if (cached) { apply(cached); return; }
      loader.load(imageUrl(tour.id, next.image), texture => {
        texture.colorSpace = SRGBColorSpace; texture.minFilter = LinearFilter; texture.generateMipmaps = false;
        cache.set(next.image, texture); apply(texture);
      }, undefined, () => setFailed(true));
    };

    let dragging = false, startX = 0, startY = 0, startLon = 0, startLat = 0;
    const down = (event: PointerEvent) => { dragging = true; startX = event.clientX; startY = event.clientY; startLon = lon; startLat = lat; element.setPointerCapture(event.pointerId); idleSince = performance.now(); };
    const move = (event: PointerEvent) => {
      if (debug) {
        const rect = element.getBoundingClientRect();
        const ndc = new Vector3((event.clientX - rect.left) / rect.width * 2 - 1, -((event.clientY - rect.top) / rect.height * 2 - 1), 0.5).unproject(camera).normalize();
        const u = ((Math.atan2(ndc.z, ndc.x) / (Math.PI * 2)) + 1) % 1;
        setPointerU(Math.round(u * 1000) / 1000);
      }
      if (!dragging) return;
      const speed = fov / element.clientHeight * Math.PI / 180;
      lon = startLon - (event.clientX - startX) * speed;
      lat = Math.max(-limit, Math.min(limit, startLat + (event.clientY - startY) * speed));
      idleSince = performance.now();
      render();
    };
    const up = () => { dragging = false; idleSince = performance.now(); };
    const wheel = (event: WheelEvent) => { event.preventDefault(); fov = Math.max(35, Math.min(95, fov + event.deltaY * 0.04)); idleSince = performance.now(); render(); };
    const key = (event: KeyboardEvent) => {
      const step = 0.12;
      if (event.key === 'ArrowLeft') lon -= step; else if (event.key === 'ArrowRight') lon += step;
      else if (event.key === 'ArrowUp') lat = Math.min(limit, lat + step); else if (event.key === 'ArrowDown') lat = Math.max(-limit, lat - step);
      else if (event.key === '+' || event.key === '=') fov = Math.max(35, fov - 5); else if (event.key === '-') fov = Math.min(95, fov + 5);
      else return;
      event.preventDefault(); idleSince = performance.now(); render();
    };
    element.addEventListener('pointerdown', down);
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerup', up);
    element.addEventListener('pointercancel', up);
    element.addEventListener('wheel', wheel, { passive: false });
    element.addEventListener('keydown', key);
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    autoOn = !reduced;
    api.current = { show, render, setAuto: on => { autoOn = on; idleSince = 0; } };
    resize();
    show(tour.rooms[0]);
    frameId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frameId); observer.disconnect();
      element.removeEventListener('pointerdown', down); element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerup', up); element.removeEventListener('pointercancel', up);
      element.removeEventListener('wheel', wheel); element.removeEventListener('keydown', key);
      cache.forEach(texture => texture.dispose()); geometry.dispose(); material.dispose(); renderer.dispose();
      api.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tour]);

  function go(id: string) {
    const next = tour.rooms.find(item => item.id === id);
    if (!next) return;
    setRoom(next); onRoom?.(next); api.current?.show(next);
  }

  const area = room.width && room.length ? room.width * room.length : null;
  return <div ref={frame} className={`pano${full ? ' is-full' : ''}`}>
    <canvas ref={canvas} className="pano-canvas" tabIndex={0} aria-label={`360° view of the ${room.label.toLowerCase()}. Drag or use the arrow keys to look around.`} />
    {failed && <div className="pano-message">This 360° tour couldn’t load.</div>}
    {loading && !failed && <div className="pano-loading" aria-hidden="true" />}
    {hotspots.map(({ link, x, y, visible }) => {
      const target = tour.rooms.find(item => item.id === link.to);
      return target && <button key={link.to} type="button" className="pano-hotspot" style={{ left: x, top: y, opacity: visible ? 1 : 0, pointerEvents: visible ? 'auto' : 'none' }} onClick={() => go(link.to)} aria-label={`Go to the ${target.label.toLowerCase()}`}>
        <span className="pano-arrow"><ArrowUp size={18} strokeWidth={2.5} /></span><span className="pano-hotspot-label">{target.label}</span>
      </button>;
    })}
    <div className="pano-top">
      <span className="pano-room"><strong>{room.label}</strong>{area && <small>{room.width} × {room.length} m · {area.toFixed(1)} m² · {Math.round(area * 10.764)} ft²</small>}</span>
      <span className="pano-tools">
        <button type="button" onClick={() => { const next = !auto; setAuto(next); api.current?.setAuto(next); }} aria-label={auto ? 'Stop turning' : 'Turn slowly'}>{auto ? <Pause size={15} /> : <Play size={15} />}</button>
        <button type="button" onClick={() => { setFull(!full); setTimeout(() => api.current?.render(), 50); }} aria-label={full ? 'Exit full screen' : 'Full screen'}>{full ? <Shrink size={15} /> : <Expand size={15} />}</button>
      </span>
    </div>
    <div className="pano-rooms" role="tablist" aria-label="Rooms">
      {tour.rooms.map(item => <button key={item.id} role="tab" aria-selected={item.id === room.id} onClick={() => go(item.id)} style={{ backgroundImage: `url(${imageUrl(tour.id, item.image)})` }}><span>{item.label}</span></button>)}
    </div>
    <p className="pano-hint">Drag to look around · click an arrow to walk into the next room{tour.source ? ` · ${tour.source}` : ''}{debug && pointerU != null ? ` · u = ${pointerU}` : ''}</p>
  </div>;
}
