import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent, FormEvent, KeyboardEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Camera, Check, ChevronLeft, ChevronRight, ImagePlus, Plus, Star, X } from 'lucide-react';
import { useApp, errorText } from '../context/AppContext';
import { isDemo } from '../lib/supabase';
import { validateListing } from '../lib/listings';
import { EmptyState } from '../components/Layout';
import { connectedTours } from '../lib/tours';
import { AMENITY_PRESETS, MAX_CUSTOM, UNIT_TYPES, UTILITIES, readMeta, writeMeta } from '../lib/listingMeta';
import { MAX_PHOTOS, PENDING, preparePhoto } from '../lib/photos';
import type { Listing, ListingType } from '../types';

const TourEditor = lazy(() => import('../components/TourEditor'));
const OTHER = '__other';

interface Photo { key: string; src: string; file?: File }

/** Toggle chips from presets plus anything the owner typed in. */
function ChipPicker({ label, presets, selected, onChange, addLabel, placeholder }: {
  label: string; presets: readonly string[]; selected: string[]; onChange: (next: string[]) => void; addLabel: string; placeholder: string;
}) {
  const [draft, setDraft] = useState('');
  const has = (item: string) => selected.some(value => value.toLowerCase() === item.toLowerCase());
  const custom = selected.filter(item => !presets.some(preset => preset.toLowerCase() === item.toLowerCase()));
  const toggle = (item: string) => onChange(has(item) ? selected.filter(value => value.toLowerCase() !== item.toLowerCase()) : [...selected, item]);
  function add() {
    const value = draft.replace(/\s+/g, ' ').trim().slice(0, MAX_CUSTOM);
    if (value && !has(value)) onChange([...selected, value]);
    setDraft('');
  }
  function onKey(event: KeyboardEvent<HTMLInputElement>) { if (event.key === 'Enter') { event.preventDefault(); add(); } }
  return <div className="chip-picker" role="group" aria-label={label}>
    <div className="amenity-options">
      {[...presets, ...custom].map(item => <label className={has(item) ? 'checked' : ''} key={item}>
        <input type="checkbox" checked={has(item)} onChange={() => toggle(item)} />
        {has(item) && <Check size={13} />}{item}
      </label>)}
    </div>
    <div className="chip-add">
      <input value={draft} maxLength={MAX_CUSTOM} onChange={event => setDraft(event.target.value)} onKeyDown={onKey} placeholder={placeholder} aria-label={addLabel} />
      <button type="button" className="button secondary" onClick={add} disabled={!draft.trim()}><Plus size={14} />{addLabel}</button>
    </div>
  </div>;
}

export function ListingFormPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user, listings, loading, loadError, refresh, setAuthOpen, saveListing, notify } = useApp();
  const existing = listings.find(item => item.id === id);
  const [selectedAmenities, setSelectedAmenities] = useState<string[]>([]);
  const [utilities, setUtilities] = useState<string[]>([]);
  const [utilityCost, setUtilityCost] = useState('');
  const [unitChoice, setUnitChoice] = useState('');
  const [unitCustom, setUnitCustom] = useState('');
  const [beds, setBeds] = useState('1');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [dragging, setDragging] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const objectUrls = useRef(new Set<string>());
  useEffect(() => () => { objectUrls.current.forEach(url => URL.revokeObjectURL(url)); objectUrls.current.clear(); }, []);
  useEffect(() => {
    if (!existing) return;
    const meta = readMeta(existing);
    const legacyIncluded = meta.amenities.includes('Utilities included') && !meta.utilities.length;
    setSelectedAmenities(meta.amenities.filter(item => item !== 'Utilities included'));
    setUtilities(legacyIncluded ? ['Electric', 'Gas', 'Heat', 'Water & sewer'] : meta.utilities);
    setUtilityCost(meta.utilityCost ? String(meta.utilityCost) : '');
    if (meta.unitType && !(UNIT_TYPES as readonly string[]).includes(meta.unitType)) { setUnitChoice(OTHER); setUnitCustom(meta.unitType); }
    else setUnitChoice(meta.unitType);
    setBeds(String(existing.beds));
    setPhotos(existing.images.map(src => ({ key: src, src })));
  }, [existing]);
  if (!user) return <div className="page-width interior-page"><EmptyState title="Open the door to someone new." description="Sign in to list your apartment, rental, or sublease and connect with potential renters." action="Sign in to get started" onClick={() => setAuthOpen(true)} /></div>;
  if (id && loading) return <div className="page-width interior-page loading-text">Loading your listing…</div>;
  if (id && loadError) return <div className="page-width interior-page"><EmptyState title="We couldn’t load your listing." description={loadError} action="Try again" onClick={() => void refresh()} /></div>;
  if (id && (!existing || existing.owner_id !== user.id)) return <div className="page-width interior-page"><EmptyState title="This listing isn’t yours to edit." description="Head to your listings to manage a place you’ve posted." action="My listings" to="/my-listings" /></div>;

  async function addFiles(incoming: FileList | File[] | null) {
    const list = Array.from(incoming ?? []);
    if (!list.length) return;
    const room = MAX_PHOTOS - photos.length;
    if (room <= 0) { setError(`You can add up to ${MAX_PHOTOS} photos. Remove one to add another.`); return; }
    setPreparing(true); setError('');
    const added: Photo[] = [];
    const problems: string[] = [];
    for (const file of list.slice(0, room)) {
      try {
        const ready = await preparePhoto(file);
        const src = URL.createObjectURL(ready);
        objectUrls.current.add(src);
        added.push({ key: src, src, file: ready });
      } catch (problem) { problems.push(errorText(problem)); }
    }
    if (list.length > room) problems.push(`Only ${room} more photo${room === 1 ? '' : 's'} fit, so we kept the first ${room}.`);
    const next = [...photos, ...added];
    if (isDemo && next.reduce((total, photo) => total + (photo.file?.size ?? 0), 0) > 3 * 1024 * 1024) {
      added.forEach(photo => { URL.revokeObjectURL(photo.src); objectUrls.current.delete(photo.src); });
      problems.push('The browser demo can only hold about 3 MB of new photos. Try fewer photos.');
    } else setPhotos(next);
    setError(problems.join(' '));
    setPreparing(false);
  }

  function selectPhotos(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    void addFiles(files);
  }
  function drop(event: DragEvent<HTMLDivElement>) { event.preventDefault(); setDragging(false); void addFiles(event.dataTransfer.files); }
  function removePhoto(index: number) {
    setPhotos(previous => {
      const photo = previous[index];
      if (photo?.file) { URL.revokeObjectURL(photo.src); objectUrls.current.delete(photo.src); }
      return previous.filter((_, itemIndex) => itemIndex !== index);
    });
  }
  function movePhoto(index: number, to: number) {
    setPhotos(previous => {
      if (to < 0 || to >= previous.length) return previous;
      const next = [...previous];
      const [photo] = next.splice(index, 1);
      next.splice(to, 0, photo);
      return next;
    });
  }
  function chooseUnit(value: string) {
    setUnitChoice(value);
    if (value === 'Studio') setBeds('0');
    else if (value.startsWith('1-bedroom')) setBeds('1');
    else if (value.startsWith('2-bedroom')) setBeds('2');
    else if (value.startsWith('3-bedroom')) setBeds('3');
    else if (value.startsWith('4+') && Number(beds) < 4) setBeds('4');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || busy || preparing) return;
    setError('');
    const form = new FormData(event.currentTarget);
    const get = (key: string) => String(form.get(key) ?? '').trim();
    const unitType = unitChoice === OTHER ? unitCustom.trim() : unitChoice;
    if (unitChoice === OTHER && !unitType) { setError('Type the kind of place you’re listing, or pick one from the list.'); return; }
    const cost = utilityCost.trim() ? Number(utilityCost) : null;
    if (cost !== null && (!Number.isFinite(cost) || cost < 0 || cost > 5000)) { setError('Enter a monthly utilities estimate between $0 and $5,000.'); return; }
    const files = photos.filter(photo => photo.file).map(photo => photo.file as File);
    let pending = 0;
    const images = photos.map(photo => photo.file ? PENDING + pending++ : photo.src);
    const listing: Listing = {
      id: existing?.id || crypto.randomUUID(), owner_id: user.id, title: get('title'), description: get('description'), address: get('address'), city: get('city'), state: get('state').toUpperCase(), neighborhood: get('neighborhood'), price: Number(get('price')), beds: Number(beds), baths: Number(get('baths')), sqft: Number(get('sqft')), listing_type: get('listing_type') as ListingType, available_from: get('available_from'), available_to: get('available_to') || null,
      amenities: writeMeta({ unitType, utilities, utilityCost: cost, amenities: selectedAmenities }),
      images, host_name: get('host_name'), status: existing?.status || 'published', created_at: existing?.created_at || new Date().toISOString(),
    };
    const validation = validateListing(listing);
    if (validation) { setError(validation); return; }
    if (!listing.title || !listing.description || !listing.address || !listing.city || !listing.state || !listing.host_name) { setError('Complete the required fields before publishing.'); return; }
    if (!photos.length) { setError('Add at least one photo so renters can see your place.'); return; }
    setBusy(true);
    try { await saveListing(listing, files); notify(existing ? 'Your listing is updated.' : 'Your place is listed. Welcome to your next chapter.'); navigate(`/listings/${listing.id}`); }
    catch (problem) { setError(errorText(problem)); }
    finally { setBusy(false); }
  }

  const full = photos.length >= MAX_PHOTOS;
  return <div className="page-width interior-page form-page"><Link className="back-link" to="/my-listings"><ArrowLeft size={16} />My listings</Link><h1>{existing ? 'Edit listing' : 'List a place'}</h1><p className="page-description">{existing ? 'Keep the details up to date so the right people find you.' : 'Tell people what makes it home. We’ll take care of the introduction.'}</p>
    <form onSubmit={submit} className="listing-form" key={existing?.id || 'new'}>
      <fieldset disabled={busy}>
        <section className="form-section"><div className="form-section-heading"><div><h2>Listing basics</h2><p>Give your place a name and a little personality.</p></div></div><div className="form-fields">
          <label className="field">Listing title *<input name="title" required minLength={5} maxLength={100} defaultValue={existing?.title} placeholder="Private room in a 3-bed on Hamilton St" /></label>
          <div className="two-fields">
            <label className="field">Listing type *<select name="listing_type" defaultValue={existing?.listing_type || 'Lease'}><option>Lease</option><option>Sublease</option><option>Rental</option></select><small>Lease: a new lease · Sublease: take over a tenant’s place · Rental: flexible rental</small></label>
            <label className="field">Monthly rent ($) *<input name="price" type="number" inputMode="numeric" required min="1" max="100000" step="1" placeholder="1100" defaultValue={existing?.price} /><small>For a room, the rent for that one room.</small></label>
          </div>
          <div className="two-fields">
            <label className="field">What are you listing?<select value={unitChoice} onChange={event => chooseUnit(event.target.value)}><option value="">Choose a unit type</option>{UNIT_TYPES.map(type => <option key={type}>{type}</option>)}<option value={OTHER}>Something else…</option></select><small>Single = your own room · Double = a room shared by two</small></label>
            {unitChoice === OTHER && <label className="field">Describe it *<input value={unitCustom} maxLength={MAX_CUSTOM} onChange={event => setUnitCustom(event.target.value)} placeholder="e.g. Attic room, In-law suite" /></label>}
          </div>
          <label className="field">About the place *<textarea name="description" required minLength={30} maxLength={5000} rows={5} defaultValue={existing?.description} placeholder="The light, the street, how far to the bus. Add lease terms, roommates, and anything renters should know." /></label>
        </div></section>
        <section className="form-section"><div className="form-section-heading"><div><h2>Location</h2><p>Help people find their corner of the world.</p></div></div><div className="form-fields"><label className="field">Street address *<input name="address" required maxLength={200} defaultValue={existing?.address} placeholder="42 Maple Street, Apt 2B" autoComplete="street-address" /></label><div className="two-fields"><label className="field">City *<input name="city" required maxLength={100} defaultValue={existing?.city ?? 'New Brunswick'} placeholder="New Brunswick" autoComplete="address-level2" /></label><label className="field">State or region *<input name="state" required maxLength={50} defaultValue={existing?.state ?? 'NJ'} placeholder="NJ" autoComplete="address-level1" /></label></div><label className="field">Neighborhood<input name="neighborhood" maxLength={100} defaultValue={existing?.neighborhood} placeholder="College Ave, Easton Ave, Downtown…" /></label><p className="field-note">Your address will be visible on the public listing.</p></div></section>
        <section className="form-section"><div className="form-section-heading"><div><h2>Property details</h2><p>The practical things that make a place fit.</p></div></div><div className="form-fields">
          <div className="three-fields">
            <label className="field">Bedrooms *<select name="beds" value={beds} onChange={event => setBeds(event.target.value)}><option value="0">Studio</option>{Array.from({ length: 20 }, (_, index) => index + 1).map(number => <option key={number} value={number}>{number}</option>)}</select><small>In the whole unit.</small></label>
            <label className="field">Bathrooms *<input name="baths" type="number" min="0.5" max="20" step="0.5" required defaultValue={existing?.baths ?? 1} /></label>
            <label className="field">Area (sqft) *<input name="sqft" type="number" inputMode="numeric" min="1" max="100000" required placeholder="780" defaultValue={existing?.sqft} /></label>
          </div>
          <div className="two-fields"><label className="field">Available from *<input name="available_from" type="date" required defaultValue={existing?.available_from} /></label><label className="field">Available until<input name="available_to" type="date" defaultValue={existing?.available_to || ''} /><small>Optional for an ongoing lease.</small></label></div>
        </div></section>
        <section className="form-section"><div className="form-section-heading"><div><h2>Utilities</h2><p>Mark what’s included in the rent. Anything left off, the renter pays.</p></div></div><div className="form-fields">
          <div className="chip-row-head"><span className="field">Included in rent</span><span className="chip-actions"><button type="button" className="link-button" onClick={() => setUtilities(previous => [...new Set([...previous, ...UTILITIES])])}>All included</button><button type="button" className="link-button" onClick={() => setUtilities([])}>None</button></span></div>
          <ChipPicker label="Utilities included in rent" presets={UTILITIES} selected={utilities} onChange={setUtilities} addLabel="Add utility" placeholder="Something else, e.g. Snow removal" />
          <label className="field utility-cost">Typical monthly cost of the rest ($)<input type="number" inputMode="numeric" min="0" max="5000" step="1" value={utilityCost} onChange={event => setUtilityCost(event.target.value)} placeholder="e.g. 90" /><small>Optional. Helps renters compare the real monthly cost.</small></label>
        </div></section>
        <section className="form-section"><div className="form-section-heading"><div><h2>Amenities</h2><p>Pick what applies, or add your own.</p></div></div><div className="form-fields">
          <ChipPicker label="Amenities" presets={AMENITY_PRESETS} selected={selectedAmenities} onChange={setSelectedAmenities} addLabel="Add amenity" placeholder="e.g. Backyard, Bike storage" />
        </div></section>
        <section className="form-section">
          <div className="form-section-heading"><div><h2>Photos</h2><p>Add up to {MAX_PHOTOS}. The first one is the cover.</p></div></div>
          <div className={`form-fields photo-drop${dragging ? ' dragging' : ''}`} onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={drop}>
            <div className="two-fields">
              <label className={`upload-zone${full ? ' disabled' : ''}`}>
                <Camera size={27} strokeWidth={1.5} aria-hidden="true" />
                <strong>Take a photo</strong>
                <span>Opens your camera on a phone</span>
                <input type="file" accept="image/*" capture="environment" onChange={selectPhotos} disabled={full} />
              </label>
              <label className={`upload-zone${full ? ' disabled' : ''}`}>
                <ImagePlus size={27} strokeWidth={1.5} aria-hidden="true" />
                <strong>Choose photos</strong>
                <span>Select several at once, or drop them here</span>
                <input type="file" accept="image/*" multiple onChange={selectPhotos} disabled={full} />
              </label>
            </div>
            <p className="field-note" aria-live="polite">{preparing ? 'Getting your photos ready…' : `${photos.length} of ${MAX_PHOTOS} photos · Big phone photos are resized automatically`}</p>
            {isDemo && <p className="field-note">Demo photos are stored in this browser.</p>}
            {photos.length > 0 && <ol className="photo-previews">
              {photos.map((photo, index) => <li key={photo.key} className={index === 0 ? 'is-cover' : ''}>
                <img src={photo.src} alt={`Photo ${index + 1}${index === 0 ? ' (cover)' : ''}`} />
                {index === 0 ? <span className="cover-tag"><Star size={11} />Cover</span>
                  : <button type="button" className="cover-button" onClick={() => movePhoto(index, 0)}>Make cover</button>}
                <span className="photo-tools">
                  <button type="button" aria-label={`Move photo ${index + 1} left`} disabled={index === 0} onClick={() => movePhoto(index, index - 1)}><ChevronLeft size={14} /></button>
                  <button type="button" aria-label={`Move photo ${index + 1} right`} disabled={index === photos.length - 1} onClick={() => movePhoto(index, index + 1)}><ChevronRight size={14} /></button>
                  <button type="button" aria-label={`Remove photo ${index + 1}`} onClick={() => removePhoto(index)}><X size={14} /></button>
                </span>
              </li>)}
            </ol>}
          </div>
        </section>
        <section className="form-section"><div className="form-section-heading"><div><h2>Contact details</h2><p>Let potential renters know who’s opening the door.</p></div></div><div className="form-fields"><label className="field">Your display name *<input name="host_name" required minLength={2} maxLength={80} defaultValue={existing?.host_name} placeholder="Alex Morgan" autoComplete="name" /></label><p className="field-note">Inquiries will appear in My listings. You can reply directly by email.</p></div></section>
        {error && <p className="form-error" role="alert">{error}</p>}<div className="form-bottom"><span>* Required fields{isDemo && ' · Demo: saved to this browser'}</span><button className="button primary" disabled={busy || preparing}>{busy ? 'Saving your place…' : existing ? 'Save changes' : 'Publish your place'}<ArrowRight size={17} /></button></div>
      </fieldset>
    </form>
    {existing && connectedTours && !isDemo && <Suspense fallback={<p className="tour-feedback" role="status">Opening tour controls…</p>}>
      <TourEditor key={existing.id + user.id} listingId={existing.id}
        ownerId={user.id} listingAvailable={existing.status === 'published'} />
    </Suspense>}
  </div>;
}
