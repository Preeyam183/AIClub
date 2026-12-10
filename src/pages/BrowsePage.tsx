import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Box, Heart, LayoutGrid, List, Map as MapIcon, MapPin, Search, SlidersHorizontal, X } from 'lucide-react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { campusAreas, filterCatalog } from '../lib/catalog';
import type { BrowseFilters } from '../lib/catalog';
import { defaultFilters, money } from '../lib/listings';
import { isDemo } from '../lib/supabase';
import type { useCatalog } from '../lib/useCatalog';
import { comparisonDate, pulse, shortDate, toRow, VERDICTS } from '../lib/market';
import type { Row } from '../lib/market';
import { commuteLabel } from '../lib/geo';
import { ListingCard } from '../components/ListingCard';
import { ImportedCard } from '../components/ImportedCard';
import { EmptyState } from '../components/Layout';
import { ShaderCanvas } from '../components/ShaderCanvas';
import { LazyMap } from '../components/LazyMap';
import { PriceBar, Rent, Thumb, TierBadge, VerdictChip } from '../components/ui';

type View = 'list' | 'grid' | 'map';
const PAGE = 20;

function fromSearch(params: URLSearchParams): BrowseFilters {
  const text = (key: string) => params.get(key) || '';
  const source = text('source');
  return {
    query: text('query'), maxPrice: text('maxPrice'), beds: text('beds'), moveIn: text('moveIn'),
    type: text('type') || defaultFilters.type, sort: text('sort') || defaultFilters.sort,
    furnished: params.has('furnished'), pets: params.has('pets'), campus: text('campus'),
    origin: 'all', maxTier: text('maxTier'),
    source: source === 'landlord' || source === 'imported' ? source : 'all',
  };
}

function toSearch(filters: BrowseFilters, view: View) {
  const params = new URLSearchParams();
  const defaults = { ...defaultFilters, campus: '', source: 'all' };
  for (const key of Object.keys(filters) as (keyof BrowseFilters)[]) {
    if (filters[key] !== defaults[key]) params.set(key, String(filters[key]));
  }
  if (view !== 'list') params.set('view', view);
  return params;
}

export function BrowsePage() {
  const { listings, loading, loadError, refresh, saved, toggleSaved } = useApp();
  const imported = useOutletContext<ReturnType<typeof useCatalog>>();
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => fromSearch(params), [params]);
  const view: View = params.get('view') === 'map' ? 'map' : params.get('view') === 'grid' ? 'grid' : 'list';
  const [query, setQuery] = useState(filters.query);
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const now = useMemo(() => comparisonDate(imported.rows, isDemo), [imported.rows]);
  const entries = useMemo(() => filterCatalog(listings, imported.rows, filters), [listings, imported.rows, filters]);
  const rows = useMemo(() => entries.map(entry => toRow(entry, imported.rows, now)), [entries, imported.rows, now]);
  const allRows = useMemo(() => filterCatalog(listings, imported.rows, { ...defaultFilters, campus: '', source: 'all' }).map(entry => toRow(entry, imported.rows, now)), [listings, imported.rows, now]);
  const stats = useMemo(() => pulse(allRows), [allRows]);
  const returnTo = params.size ? `/?${params}` : '/';
  const loadingResults = (filters.source !== 'imported' && loading) || (filters.source !== 'landlord' && imported.loading);
  const hasError = (filters.source !== 'imported' && Boolean(loadError)) || (filters.source !== 'landlord' && imported.error);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const shown = rows.slice(page * PAGE, page * PAGE + PAGE);
  useEffect(() => { setPage(0); }, [params]);
  useEffect(() => { setQuery(filters.query); }, [filters.query]);

  // Search applies as you type, after a short pause.
  useEffect(() => {
    if (query.trim() === filters.query) return;
    const timer = setTimeout(() => update({ query: query.trim() }), 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  function update(values: Partial<BrowseFilters>, nextView: View = view) { setParams(toSearch({ ...filters, ...values }, nextView)); }
  const chips: [string, Partial<BrowseFilters>][] = [];
  if (filters.campus) chips.push([`Near ${filters.campus}`, { campus: '' }]);
  if (filters.beds) chips.push([filters.beds === '0' ? 'Studio' : filters.beds === '3' ? '3+ beds' : `${filters.beds} bed`, { beds: '' }]);
  if (filters.maxPrice) chips.push([`Under ${money(Number(filters.maxPrice))}`, { maxPrice: '' }]);
  if (filters.maxTier) chips.push([`Tier 1${filters.maxTier !== '1' ? `–${filters.maxTier}` : ''} only`, { maxTier: '' }]);
  if (filters.moveIn) chips.push([`Move in ${filters.moveIn}`, { moveIn: '' }]);
  if (filters.furnished) chips.push(['Furnished', { furnished: false }]);
  if (filters.pets) chips.push(['Pets OK', { pets: false }]);
  if (filters.source !== 'all') chips.push([filters.source === 'landlord' ? 'Posted on RentCheck' : 'Other listing sites', { source: 'all' }]);

  return <div className="page browse-page">
    <section className="pulse" aria-label="New Brunswick rent right now">
      <ShaderCanvas className="pulse-shader" />
      <div className="pulse-copy">
        <p className="pulse-kicker"><MapPin size={14} /> Rutgers–New Brunswick · live market</p>
        <h1>Is the rent fair?<br /><span>Is the listing real?</span></h1>
        <p className="pulse-sub">Every listing is checked against {stats.sources} sources and rated for trust before you see it.</p>
        <div className="pulse-links"><Link className="button light" to="/check">Check a price <ArrowUpRight size={15} /></Link><Link className="button glass" to="/sample-tour"><Box size={15} /> Walk a 3D tour</Link></div>
      </div>
      <dl className="pulse-stats">
        <div><dt>Typical rent per bed</dt><dd>{stats.median ? money(stats.median) : '—'}</dd><small>middle half {stats.low ? `${money(stats.low)}–${money(stats.high!)}` : '—'}</small></div>
        <div><dt>Live listings</dt><dd>{stats.live}</dd><small>{stats.trusted} from Tier 1–2 sources</small></div>
        <div><dt>Best fair deal</dt><dd>{stats.cheapest ? money(stats.cheapest.perBed!) : '—'}</dd><small>{stats.cheapest ? `per bed · ${stats.cheapest.address}` : 'per bed'}</small></div>
      </dl>
    </section>

    <section className="workspace" id="browse-results" aria-labelledby="browse-heading">
      <div className="workspace-head">
        <div><h2 id="browse-heading">Places</h2><p aria-live="polite">{loadingResults && !rows.length ? 'Loading listings…' : `${rows.length} ${rows.length === 1 ? 'listing' : 'listings'}`}{isDemo ? ' · Demo data' : ''}</p></div>
        <div className="segmented" role="group" aria-label="Listing type">{['All places', 'Lease', 'Sublease', 'Rental'].map(type =>
          <button key={type} aria-pressed={filters.type === type} onClick={() => update({ type })}>{type === 'All places' ? 'All' : `${type}s`}</button>)}</div>
      </div>

      <div className="toolbar">
        <label className="toolbar-search"><Search size={15} aria-hidden="true" /><span className="sr-only">Search location</span><input aria-label="Search location" placeholder="Search location" value={query} onChange={event => setQuery(event.target.value)} /></label>
        <label className="select-pill"><span className="sr-only">Campus area</span><select aria-label="Campus area" value={filters.campus} onChange={event => update({ campus: event.target.value })}><option value="">Any campus</option>{campusAreas.map(area => <option key={area}>{area}</option>)}</select></label>
        <label className="select-pill"><span className="sr-only">Bedrooms</span><select aria-label="Bedrooms" value={filters.beds} onChange={event => update({ beds: event.target.value })}><option value="">Any beds</option><option value="0">Studio</option><option value="1">1 bed</option><option value="2">2 beds</option><option value="3">3+ beds</option></select></label>
        <button className={`button outline${expanded ? ' on' : ''}`} aria-expanded={expanded} aria-controls="catalog-more-filters" onClick={() => setExpanded(!expanded)}><SlidersHorizontal size={15} /> Filters{chips.length ? <span className="count">{chips.length}</span> : null}</button>
        <span className="toolbar-gap" />
        <label className="select-pill"><span className="sr-only">Sort by</span><select aria-label="Sort by" value={filters.sort} onChange={event => update({ sort: event.target.value })}><option value="recommended">Newest checked</option><option value="price-asc">Rent: low to high</option><option value="price-desc">Rent: high to low</option><option value="per-bed">Rent per bed</option><option value="reliable">Most trusted first</option></select></label>
        <div className="view-toggle" role="group" aria-label="View">
          <button aria-pressed={view === 'grid'} aria-label="Grid view" title="Grid" onClick={() => update({}, 'grid')}><LayoutGrid size={16} /></button>
          <button aria-pressed={view === 'list'} aria-label="List view" title="List" onClick={() => update({}, 'list')}><List size={16} /></button>
          <button aria-pressed={view === 'map'} aria-label="Map view" title="Map" onClick={() => update({}, 'map')}><MapIcon size={16} /></button>
        </div>
      </div>

      <div id="catalog-more-filters" className="filter-drawer" hidden={!expanded}>
        <label className="field">Max rent<input type="number" min="1" placeholder="Any" value={filters.maxPrice} onChange={event => update({ maxPrice: event.target.value })} /></label>
        <label className="field">Source trust<select value={filters.maxTier} onChange={event => update({ maxTier: event.target.value })}><option value="">All tiers</option><option value="1">Tier 1 only</option><option value="2">Tiers 1–2</option><option value="3">Tiers 1–3</option></select></label>
        <label className="field">Where it’s from<select aria-label="Source" value={filters.source} onChange={event => update({ source: event.target.value as BrowseFilters['source'] })}><option value="all">All sources</option><option value="landlord">Posted on RentCheck</option><option value="imported">Other listing sites</option></select></label>
        <label className="field">Move-in by<input type="date" value={filters.moveIn} onChange={event => update({ moveIn: event.target.value })} /></label>
        <label className="check"><input type="checkbox" checked={filters.furnished} onChange={event => update({ furnished: event.target.checked })} /> Furnished</label>
        <label className="check"><input type="checkbox" checked={filters.pets} onChange={event => update({ pets: event.target.checked })} /> Pet friendly</label>
      </div>
      {chips.length > 0 && <div className="chips">{chips.map(([label, reset]) => <button key={label} className="chip" onClick={() => update(reset)}>{label}<X size={12} /></button>)}<button className="text-button catalog-clear" onClick={() => setParams(view === 'list' ? {} : { view })}>Clear all</button></div>}

      {loadError && filters.source !== 'imported' && <div className="catalog-error" role="alert">RentCheck listings are unavailable. <button className="text-button" onClick={() => void refresh()}>Try again</button></div>}
      {imported.error && filters.source !== 'landlord' && <div className="catalog-error" role="alert">Imported listings are unavailable. <button className="text-button" onClick={imported.retry}>Try again</button></div>}

      {!rows.length ? loadingResults ? <div className="table-skeleton" aria-hidden="true">{[1, 2, 3, 4, 5].map(n => <span key={n} />)}</div>
        : !hasError && <EmptyState title={params.size ? 'No listings match these filters' : 'No listings are available yet'} description={params.size ? 'Try a wider area or budget.' : 'Landlord listings and listings from other sites will appear here.'} action={params.size ? 'Clear filters' : 'List your place'} onClick={params.size ? () => setParams({}) : undefined} to="/listings/new" />
        : view === 'map' ? <div className="map-split">
            <ol className="map-list">{rows.map(row => <li key={row.key}><MapListItem row={row} active={row.key === selected} onHover={() => setSelected(row.key)} returnTo={returnTo} /></li>)}</ol>
            <LazyMap rows={rows} selected={selected} onSelect={key => { setSelected(key); document.getElementById(`map-item-${key}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }} className="browse-map" />
          </div>
        : view === 'grid' ? <div className="listing-grid">{shown.map(row => row.entry.kind === 'landlord'
            ? <ListingCard key={row.key} listing={row.entry.listing} returnTo={returnTo} row={row} />
            : <ImportedCard key={row.key} listing={row.entry.listing} returnTo={returnTo} row={row} />)}</div>
        : <div className="table-wrap"><table className="data-table">
            <thead><tr><th scope="col">Place</th><th scope="col">Source trust</th><th scope="col" className="num">Rent</th><th scope="col" className="num">Per bed</th><th scope="col">Market check</th><th scope="col">Beds</th><th scope="col">Commute</th><th scope="col">Checked</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{shown.map(row => <tr key={row.key} className={row.check?.verdict === 'too_low' ? 'flagged' : ''}>
              <td className="place-cell"><Thumb row={row} /><div><Link to={row.href} state={{ returnTo }} className="row-link">{row.address}</Link><small><span className={`type-tag ${row.type.toLowerCase()}`}>{row.type}</span>{row.kind === 'landlord' ? row.title : row.title !== row.address ? row.title : row.area}</small></div></td>
              <td><TierBadge tier={row.tier} /><small className="cell-sub">{row.sourceName}</small></td>
              <td className="num"><Rent row={row} /></td>
              <td className="num mono">{row.perBed ? money(row.perBed) : '—'}</td>
              <td className="check-cell"><VerdictChip check={row.check} /><PriceBar check={row.check} compact /></td>
              <td className="mono">{row.beds == null ? '—' : row.beds === 0 ? 'St' : row.beds}</td>
              <td>{row.campus ? <span className="commute">{commuteLabel(row.campus.minutes)}<small>to {row.campus.short}</small></span> : '—'}</td>
              <td className="mono muted-cell">{shortDate(row.checked)}</td>
              <td className="row-actions">{row.kind === 'landlord'
                ? <button className={`icon-button save${saved.includes(row.id) ? ' on' : ''}`} onClick={() => void toggleSaved(row.id)} aria-pressed={saved.includes(row.id)} aria-label={`${saved.includes(row.id) ? 'Unsave' : 'Save'} ${row.title}`}><Heart size={16} fill={saved.includes(row.id) ? 'currentColor' : 'none'} /></button>
                : row.sourceUrl && <a className="source-link" href={row.sourceUrl} target="_blank" rel="noopener noreferrer" aria-label={`View source for ${row.title} (opens in a new tab)`}>View source <ArrowUpRight size={13} /></a>}</td>
            </tr>)}</tbody>
          </table></div>}

      {view !== 'map' && rows.length > PAGE && <nav className="pager" aria-label="Pages">
        <span>Showing {page * PAGE + 1}–{Math.min(rows.length, (page + 1) * PAGE)} of {rows.length}</span>
        <div><button aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}><ArrowLeft size={15} /></button>
          {Array.from({ length: pages }, (_, index) => <button key={index} aria-current={index === page ? 'page' : undefined} onClick={() => setPage(index)}>{index + 1}</button>)}
          <button aria-label="Next page" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}><ArrowRight size={15} /></button></div>
      </nav>}
      <p className="table-note">Market check compares rent per bed with active Tier 1–3 listings checked in the last six months. Commute times are estimates from approximate locations. <Link to="/sources">How we rate sources</Link></p>
    </section>
  </div>;
}

function MapListItem({ row, active, onHover, returnTo }: { row: Row; active: boolean; onHover: () => void; returnTo: string }) {
  return <Link id={`map-item-${row.key}`} to={row.href} state={{ returnTo }} className={`map-item${active ? ' active' : ''}`} onMouseEnter={onHover} onFocus={onHover}>
    <Thumb row={row} />
    <span className="map-item-body">
      <strong>{row.address}</strong>
      <span className="map-item-meta">{row.area}{row.beds != null ? ` · ${row.beds === 0 ? 'Studio' : `${row.beds} bd`}` : ''}{row.campus ? ` · ${row.campus.minutes} min to ${row.campus.short}` : ''}</span>
      <span className="map-item-foot"><Rent row={row} /><TierBadge tier={row.tier} />{row.check && <span className={`dot-label ${row.check.verdict}`}>{VERDICTS[row.check.verdict].short}</span>}</span>
    </span>
  </Link>;
}
