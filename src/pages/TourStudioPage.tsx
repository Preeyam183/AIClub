import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, Download, Film, Loader2, Plus, Save, Trash2, Video } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { isDemo } from '../lib/supabase';
import type { Listing } from '../types';
import { videoToPanorama } from '../lib/videoPano';
import { loadStudioTour, saveStudioTour } from '../lib/panoStore';
import { PanoTour } from '../components/PanoTour';
import type { PanoRoom, PanoTourData } from '../components/PanoTour';

type Draft = { key: string; label: string; file?: File; status: 'empty' | 'working' | 'ready' | 'error'; progress: number; step: string; image?: string; vfov?: number; note?: string; width?: string; length?: string; arrowU: number };
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'room';
const fresh = (label: string): Draft => ({ key: crypto.randomUUID(), label, status: 'empty', progress: 0, step: '', arrowU: 0.5 });

export function TourStudioPage() {
  const { listings, user } = useApp();
  const [params, setParams] = useSearchParams();
  const choices = isDemo ? listings : listings.filter(listing => listing.owner_id === user?.id);
  const requestedId = params.get('listing');
  const listing = requestedId === null ? choices[0] : choices.find(item => item.id === requestedId);
  return <TourStudioDraft key={listing?.id ?? 'standalone'} listing={listing} choices={choices}
    onListingChange={id => setParams({ listing: id })} />;
}

function TourStudioDraft({ listing, choices, onListingChange }: {
  listing?: Listing;
  choices: Listing[];
  onListingChange: (id: string) => void;
}) {
  const { notify } = useApp();
  const listingId = listing?.id ?? '';
  const [rooms, setRooms] = useState<Draft[]>(() => [fresh('Living room'), fresh('Bedroom')]);
  const [loading, setLoading] = useState(Boolean(listingId));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!listingId) return;
    let active = true;
    void loadStudioTour(listingId).then(tour => {
      if (!active) return;
      if (tour) setRooms(tour.rooms.map(room => ({
        ...fresh(room.label), status: 'ready', progress: 1, image: room.image, vfov: room.vfov,
        width: room.width ? String(room.width) : '', length: room.length ? String(room.length) : '',
        arrowU: room.links[0]?.u ?? 0.5,
      })));
      setLoading(false);
    });
    return () => { active = false; };
  }, [listingId]);

  const update = (key: string, change: Partial<Draft>) => setRooms(list => list.map(room => room.key === key ? { ...room, ...change } : room));

  async function process(draft: Draft, file: File) {
    update(draft.key, { file, status: 'working', progress: 0, step: 'Opening the video', note: undefined });
    try {
      const result = await videoToPanorama(file, (progress, step) => update(draft.key, { progress, step }));
      update(draft.key, { status: 'ready', image: result.dataUrl, vfov: result.vfov, progress: 1, step: 'Done',
        note: result.closed ? `Full 360° · ${result.frames} frames` : `About ${result.degrees}° covered. Turn a full circle for a seamless view.` });
    } catch (error) {
      update(draft.key, { status: 'error', step: '', note: error instanceof Error ? error.message : 'That video couldn’t be processed.' });
    }
  }

  const tour = useMemo<PanoTourData | null>(() => {
    const ready = rooms.filter(room => room.status === 'ready' && room.image);
    if (!ready.length) return null;
    const ids = ready.map((room, index) => `${slug(room.label)}-${index + 1}`);
    return {
      id: listingId || 'studio', title: listing?.address ?? 'My tour', source: 'Made from phone videos',
      rooms: ready.map((room, index): PanoRoom => ({
        id: ids[index], label: room.label || `Room ${index + 1}`, image: room.image!, vfov: room.vfov, startU: 0.5,
        width: Number(room.width) || undefined, length: Number(room.length) || undefined,
        links: [
          ...(index < ready.length - 1 ? [{ to: ids[index + 1], u: room.arrowU, v: 0.58 }] : []),
          ...(index > 0 ? [{ to: ids[index - 1], u: (room.arrowU + 0.5) % 1, v: 0.58 }] : []),
        ],
      })),
    };
  }, [rooms, listingId, listing?.address]);

  async function save() {
    if (!tour || !listingId) return;
    setSaving(true);
    try { await saveStudioTour(tour, listingId); notify('Tour saved in this browser.'); }
    catch { notify('This browser couldn’t save the tour. Try downloading it instead.', true); }
    finally { setSaving(false); }
  }

  function download() {
    if (!tour) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(tour)], { type: 'application/json' }));
    link.download = 'tour.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  }

  return <div className="page studio-page">
    <div className="properties-head">
      <div><p className="eyebrow">Tour studio</p><h1>Make a 360° tour from phone videos</h1><p>One short video per room. Everything is processed in your browser; nothing is uploaded.</p></div>
      <div className="properties-actions">
        <label className="select-pill"><span className="sr-only">Listing</span><select aria-label="Listing" value={listingId} onChange={event => onListingChange(event.target.value)}><option value="">Standalone tour</option>{choices.map(item => <option key={item.id} value={item.id}>{item.address || item.title}</option>)}</select></label>
      </div>
    </div>

    {loading ? <p role="status">Loading this listing’s tour…</p> : <div className="studio-grid">
      <div className="studio-left">
        <section className="panel studio-tips"><h2><Video size={18} /> How to film each room</h2>
          <ol><li>Stand in the middle of the room, phone at chest height, lights on.</li><li>Start recording and turn slowly in one full circle, about 20–30 seconds. Turn your body, not just the phone.</li><li>Keep the phone level and go a little past where you started, so the circle closes. Landscape or portrait both work.</li></ol></section>

        {rooms.map((room, index) => <section key={room.key} className={`panel studio-room ${room.status}`}>
          <div className="studio-room-head">
            <span className="studio-index">{index + 1}</span>
            <input className="studio-name" aria-label={`Room ${index + 1} name`} value={room.label} onChange={event => update(room.key, { label: event.target.value })} />
            <button className="icon-button" aria-label={`Remove ${room.label}`} onClick={() => setRooms(list => list.filter(item => item.key !== room.key))}><Trash2 size={16} /></button>
          </div>
          {room.image && <div className="studio-thumb" style={{ backgroundImage: `url(${room.image})` }} />}
          <label className={`studio-drop${room.status === 'working' ? ' busy' : ''}`}>
            <input type="file" accept="video/*" disabled={room.status === 'working'} onChange={event => { const file = event.target.files?.[0]; if (file) void process(room, file); event.target.value = ''; }} />
            {room.status === 'working' ? <><Loader2 size={18} className="spin" />{room.step} · {Math.round(room.progress * 100)}%</>
              : <><Film size={18} />{room.image ? 'Replace video' : 'Choose a video of this room'}</>}
          </label>
          {room.status === 'working' && <div className="studio-bar"><i style={{ width: `${room.progress * 100}%` }} /></div>}
          {room.note && <p className={room.status === 'error' ? 'form-error' : 'muted-small'}>{room.note}</p>}
          <div className="studio-fields">
            <label className="field">Width (m)<input inputMode="decimal" placeholder="4.2" value={room.width ?? ''} onChange={event => update(room.key, { width: event.target.value })} /></label>
            <label className="field">Length (m)<input inputMode="decimal" placeholder="3.8" value={room.length ?? ''} onChange={event => update(room.key, { length: event.target.value })} /></label>
            {index < rooms.length - 1 && <label className="field studio-arrow">Arrow to next room<input type="range" min="0" max="1" step="0.01" value={room.arrowU} onChange={event => update(room.key, { arrowU: Number(event.target.value) })} /></label>}
          </div>
        </section>)}
        <button className="button outline" onClick={() => setRooms(list => [...list, fresh(`Room ${list.length + 1}`)])}><Plus size={16} />Add a room</button>
      </div>

      <div className="studio-right">
        <section className="panel">
          <header><h2>Preview</h2><span className="muted-small">{tour ? `${tour.rooms.length} room${tour.rooms.length > 1 ? 's' : ''}` : 'Add a video to see it here'}</span></header>
          {tour ? <PanoTour key={tour.rooms.map(room => room.id + room.image.length + room.links.map(link => link.u).join()).join()} tour={tour} />
            : <div className="studio-empty"><Video size={28} strokeWidth={1.4} /><p>Your rooms appear here as you add videos. Drag to look around, and use the arrow slider to put each arrow on the doorway.</p></div>}
          <div className="studio-actions">
            <button className="button blue" disabled={!tour || saving || !listingId} onClick={() => void save()}><Save size={16} />{saving ? 'Saving…' : 'Save in this browser'}</button>
            <button className="button outline" disabled={!tour} onClick={download}><Download size={16} />Download tour file</button>
            {listingId && <Link className="text-link" to={`/listings/${listingId}`}>Open the listing <ArrowUpRight size={14} /></Link>}
          </div>
          <p className="muted-small">Saved tours stay in this browser. Download a tour file to keep a copy.</p>
        </section>
      </div>
    </div>}
  </div>;
}
