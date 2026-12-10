import { useEffect, useMemo, useState } from 'react';
import { ArrowDownUp, ArrowLeft, ArrowRight, ArrowUpRight, Copy, Heart, LayoutGrid, List, Map as MapIcon, Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { campusAreas, filterCatalog } from '../lib/catalog';
import type { BrowseFilters } from '../lib/catalog';
import { defaultFilters, money } from '../lib/listings';
import { isDemo } from '../lib/supabase';
import type { useCatalog } from '../lib/useCatalog';
import { applyAdmin, comparisonDate, pulse, shortDate, toRow, VERDICTS } from '../lib/market';
import { useAdmin } from '../lib/adminStore';
import type { Row } from '../lib/market';
import { ListingCard } from '../components/ListingCard';
import { ImportedCard } from '../components/ImportedCard';
import { EmptyState } from '../components/Layout';
import { LazyMap } from '../components/LazyMap';
import { Rent, Thumb, TierBadge } from '../components/ui';

type View = 'list' | 'grid' | 'map';
const PAGE = 12;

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
  if (view !== 'map') params.set('view', view);
  return params;
}

export function BrowsePage() {
  const { listings, loading, loadError, refresh, saved, toggleSaved, notify } = useApp();
  const imported = useOutletContext<ReturnType<typeof useCatalog>>();
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => fromSearch(params), [params]);
  const view: View = params.get('view') === 'list' ? 'list' : params.get('view') === 'grid' ? 'grid' : 'map';
  const [query, setQuery] = useState(filters.query);
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  const now = useMemo(() => comparisonDate(imported.rows, isDemo), [imported.rows]);
  const entries = useMemo(() => filterCatalog(listings, imported.rows, filters), [listings, imported.rows, filters]);
  const admin = useAdmin();
  const rows = useMemo(() => applyAdmin(entries.map(entry => toRow(entry, imported.rows, now)), admin), [entries, imported.rows, now, admin]);
  const stats = useMemo(() => pulse(rows), [rows]);
  const returnTo = params.size ? `/?${params}` : '/';
  const loadingResults = (filters.source !== 'imported' && loading) || (filters.source !== 'landlord' && imported.loading);
  const hasError = (filters.source !== 'imported' && Boolean(loadError)) || (filters.source !== 'landlord' && imported.error);
  const perPage = view === 'map' ? 1000 : PAGE;
  const pages = Math.max(1, Math.ceil(rows.length / perPage));
  const shown = rows.slice(page * perPage, page * perPage + perPage);
  useEffect(() => { setPage(0); }, [params]);
  useEffect(() => { setQuery(filters.query); }, [filters.query]);
  useEffect(() => {
    if (query.trim() === filters.query) return;
    const timer = setTimeout(() => update({ query: query.trim() }), 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  function update(values: Partial<BrowseFilters>, nextView: View = view) { setParams(toSearch({ ...filters, ...values }, nextView)); }
  const filterCount = [filters.campus, filters.maxTier, filters.moveIn, filters.furnished, filters.pets, filters.source !== 'all'].filter(Boolean).length;
  const errors = <>
    {loadError && filters.source !== 'imported' && <div className="catalog-error" role="alert">RentCheck listings are unavailable. <button className="text-button" onClick={() => void refresh()}>Try again</button></div>}
    {imported.error && filters.source !== 'landlord' && <div className="catalog-error" role="alert">Imported listings are unavailable. <button className="text-button" onClick={imported.retry}>Try again</button></div>}
  </>;
  const empty = loadingResults ? <div className="table-skeleton" aria-hidden="true">{[1, 2, 3, 4].map(n => <span key={n} />)}</div>
    : !hasError && <EmptyState title={params.size ? 'No listings match these filters' : 'No listings are available yet'} description={params.size ? 'Try a wider area or budget.' : 'Landlord listings and listings from other sites will appear here.'} action={params.size ? 'Clear filters' : 'List your place'} onClick={params.size ? () => setParams(view === 'map' ? {} : { view }) : undefined} to="/listings/new" />;

  const drawer = <div id="catalog-more-filters" className="filter-drawer" hidden={!expanded}>
    <label className="field">Campus<select aria-label="Campus area" value={filters.campus} onChange={event => update({ campus: event.target.value })}><option value="">Any campus</option>{campusAreas.map(area => <option key={area}>{area}</option>)}</select></label>
    <label className="field">Source trust<select value={filters.maxTier} onChange={event => update({ maxTier: event.target.value })}><option value="">All tiers</option><option value="1">Tier 1 only</option><option value="2">Tiers 1–2</option><option value="3">Tiers 1–3</option></select></label>
    <label className="field">Where it’s from<select aria-label="Source" value={filters.source} onChange={event => update({ source: event.target.value as BrowseFilters['source'] })}><option value="all">All sources</option><option value="landlord">Posted on RentCheck</option><option value="imported">Other listing sites</option></select></label>
    <label className="field">Move-in by<input type="date" value={filters.moveIn} onChange={event => update({ moveIn: event.target.value })} /></label>
    <label className="check"><input type="checkbox" checked={filters.furnished} onChange={event => update({ furnished: event.target.checked })} /> Furnished</label>
    <label className="check"><input type="checkbox" checked={filters.pets} onChange={event => update({ pets: event.target.checked })} /> Pet friendly</label>
    {params.size > 0 && <button className="text-button catalog-clear" onClick={() => setParams(view === 'map' ? {} : { view })}>Clear all</button>}
  </div>;

  const viewToggle = <div className="view-toggle" role="group" aria-label="View">
    <button aria-pressed={view === 'grid'} aria-label="Grid view" title="Grid" onClick={() => update({}, 'grid')}><LayoutGrid size={16} /></button>
    <button aria-pressed={view === 'list'} aria-label="List view" title="List" onClick={() => update({}, 'list')}><List size={16} /></button>
    <button aria-pressed={view === 'map'} aria-label="Map view" title="Map" onClick={() => update({}, 'map')}><MapIcon size={16} /></button>
  </div>;

  const cards = (items: Row[]) => items.map(row => row.entry.kind === 'landlord'
    ? <ListingCard key={row.key} listing={row.entry.listing} returnTo={returnTo} row={row} active={row.key === selected} onHover={() => setSelected(row.key)} />
    : <ImportedCard key={row.key} listing={row.entry.listing} returnTo={returnTo} row={row} active={row.key === selected} onHover={() => setSelected(row.key)} />);

  if (view === 'map') return <div className="map-page">
    <section className="map-results" aria-labelledby="browse-heading">
      <label className="map-search"><span className="sr-only">Search location</span><input aria-label="Search location" placeholder="Search location: street, area or campus" value={query} onChange={event => setQuery(event.target.value)} /><Search size={19} aria-hidden="true" /></label>
      <div className="map-results-head">
        <div><h1 id="browse-heading">{loadingResults && !rows.length ? 'Loading…' : `${rows.length} ${rows.length === 1 ? 'place' : 'places'} found`}</h1>
          <p aria-live="polite">{stats.median ? <>Typical rent {money(stats.median)}/bed · {stats.trusted} from Tier 1–2 sources</> : 'Search location'}{isDemo ? ' · Demo data' : ''}</p></div>
        <div className="map-results-actions">
          <button className="sort-button" onClick={() => update({ sort: filters.sort === 'price-asc' ? 'price-desc' : 'price-asc' })}>Sort by {filters.sort === 'per-bed' ? 'price per bed' : 'price'} <ArrowDownUp size={15} /></button>
          {viewToggle}
        </div>
      </div>
      {drawer}
      {errors}
      {rows.length ? <div className="place-grid">{cards(shown)}</div> : empty}
      <p className="table-note">Prices are checked against active Tier 1–3 listings. <Link to="/sources">How we rate sources</Link> · <Link to="/check">Check a price</Link></p>
    </section>
    <LazyMap rows={rows} selected={selected} onSelect={key => { setSelected(key); if (key) document.getElementById(`card-${key}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }} className="browse-map" returnTo={returnTo}>
      <label className="map-chip"><span className="sr-only">Max rent</span><select aria-label="Max rent" value={filters.maxPrice} onChange={event => update({ maxPrice: event.target.value })}><option value="">Any price</option>{[1000, 1500, 2000, 2500, 3000, 4000].map(value => <option key={value} value={value}>Under {money(value)}</option>)}</select></label>
      <label className="map-chip"><span className="sr-only">Listing type</span><select aria-label="Listing type" value={filters.type} onChange={event => update({ type: event.target.value })}><option value="All places">All types</option><option value="Lease">Leases</option><option value="Sublease">Sublets</option><option value="Rental">Rentals</option></select></label>
      <label className="map-chip"><span className="sr-only">Bedrooms</span><select aria-label="Bedrooms" value={filters.beds} onChange={event => update({ beds: event.target.value })}><option value="">Any beds</option><option value="0">Studio</option><option value="1">1 bed</option><option value="2">2 beds</option><option value="3">3+ beds</option></select></label>
      <label className="map-chip"><span className="sr-only">Sort by</span><select aria-label="Sort by" value={filters.sort} onChange={event => update({ sort: event.target.value })}><option value="recommended">Newest</option><option value="price-asc">Price ↑</option><option value="price-desc">Price ↓</option><option value="per-bed">Per bed</option><option value="reliable">Most trusted</option></select></label>
      <button className={`map-chip dark${expanded ? ' on' : ''}`} aria-expanded={expanded} aria-controls="catalog-more-filters" onClick={() => setExpanded(!expanded)}>All filters{filterCount ? ` · ${filterCount}` : ''} <SlidersHorizontal size={15} /></button>
    </LazyMap>
  </div>;

  return <div className="page properties-page">
    <div className="properties-head">
      <div><h1 id="browse-heading">Properties</h1><p aria-live="polite">{loadingResults && !rows.length ? 'Loading listings…' : `${rows.length} ${rows.length === 1 ? 'listing' : 'listings'}`}{stats.median ? ` · typical ${money(stats.median)}/bed` : ''}{isDemo ? ' · Demo data' : ''}</p></div>
      <div className="properties-actions"><Link className="button outline" to="/check">Check a price <ArrowUpRight size={15} /></Link><Link className="button blue" to="/listings/new"><Plus size={16} />List a place</Link></div>
    </div>
    <div className="toolbar">
      <label className="toolbar-search"><Search size={15} aria-hidden="true" /><span className="sr-only">Search location</span><input aria-label="Search location" placeholder="Search location" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <label className="select-pill"><span className="sr-only">Listing type</span><select aria-label="Listing type" value={filters.type} onChange={event => update({ type: event.target.value })}><option value="All places">All types</option><option value="Lease">Leases</option><option value="Sublease">Sublets</option><option value="Rental">Rentals</option></select></label>
      <span className="toolbar-gap" />
      {checked.length > 0 && <button className="button outline" onClick={() => { checked.filter(key => key.startsWith('landlord:')).forEach(key => void toggleSaved(key.slice(9))); notify(`Updated ${checked.length} saved ${checked.length === 1 ? 'place' : 'places'}`); setChecked([]); }}><Heart size={15} />Save selected ({checked.length})</button>}
      {viewToggle}
      <button className={`button outline${expanded ? ' on' : ''}`} aria-expanded={expanded} aria-controls="catalog-more-filters" onClick={() => setExpanded(!expanded)}><SlidersHorizontal size={15} /> Filter{filterCount ? <span className="count">{filterCount}</span> : null}</button>
      <label className="select-pill"><span className="sr-only">Sort by</span><select aria-label="Sort by" value={filters.sort} onChange={event => update({ sort: event.target.value })}><option value="recommended">Newest to oldest</option><option value="price-asc">Price: low to high</option><option value="price-desc">Price: high to low</option><option value="per-bed">Price per bed</option><option value="reliable">Most trusted first</option></select></label>
    </div>
    {drawer}
    {errors}
    {!rows.length ? empty : view === 'grid' ? <div className="place-grid wide">{cards(shown)}</div>
      : <div className="table-wrap"><table className="data-table">
        <thead><tr>
          <th scope="col" className="check-col"><input type="checkbox" aria-label="Select all on this page" checked={shown.every(row => checked.includes(row.key))} onChange={event => setChecked(event.target.checked ? shown.map(row => row.key) : [])} /></th>
          <th scope="col">Featured</th><th scope="col">Location</th><th scope="col">Type</th><th scope="col">Ref</th><th scope="col">Market check</th><th scope="col">Rent</th><th scope="col">Per bed</th><th scope="col">Source</th><th scope="col">Checked</th><th scope="col"><span className="sr-only">Actions</span></th>
        </tr></thead>
        <tbody>{shown.map(row => <tr key={row.key} className={checked.includes(row.key) ? 'is-checked' : ''}>
          <td className="check-col"><input type="checkbox" aria-label={`Select ${row.address}`} checked={checked.includes(row.key)} onChange={event => setChecked(event.target.checked ? [...checked, row.key] : checked.filter(key => key !== row.key))} /></td>
          <td><Thumb row={row} /></td>
          <td className="loc-cell"><Link to={row.href} state={{ returnTo }}>{row.address}</Link><small>{row.kind === 'landlord' ? row.title : row.area}</small></td>
          <td>{row.beds == null ? row.type : `${row.beds === 0 ? 'Studio' : `${row.beds} bd`} ${row.type.toLowerCase()}`}</td>
          <td className="ref-cell"><button className="ref" title="Copy reference" onClick={() => { void navigator.clipboard?.writeText(row.id); notify('Reference copied'); }}>#{refOf(row)}<Copy size={13} /></button></td>
          <td>{row.check ? <span className={`status-pill ${row.check.verdict}`}>{VERDICTS[row.check.verdict].short}</span> : <span className="status-pill none">No data</span>}</td>
          <td><Rent row={row} /></td>
          <td className="mono">{row.perBed ? `${money(row.perBed)}/bed` : '—'}</td>
          <td><TierBadge tier={row.tier} /></td>
          <td className="muted-cell">{shortDate(row.checked)}</td>
          <td className="row-actions">{row.kind === 'landlord'
            ? <button className={`icon-button save${saved.includes(row.id) ? ' on' : ''}`} onClick={() => void toggleSaved(row.id)} aria-pressed={saved.includes(row.id)} aria-label={`${saved.includes(row.id) ? 'Unsave' : 'Save'} ${row.title}`}><Heart size={16} fill={saved.includes(row.id) ? 'currentColor' : 'none'} /></button>
            : row.sourceUrl && <a className="source-link" href={row.sourceUrl} target="_blank" rel="noopener noreferrer" aria-label={`View source for ${row.title} (opens in a new tab)`}><span className="label">View source</span><ArrowUpRight size={14} /></a>}</td>
        </tr>)}</tbody>
      </table></div>}
    {rows.length > perPage && <nav className="pager" aria-label="Pages">
      <span>Showing {page * perPage + 1} - {Math.min(rows.length, (page + 1) * perPage)} of {rows.length} entries</span>
      <div><button aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}><ArrowLeft size={15} /></button>
        {pageList(page, pages).map((index, i) => index < 0 ? <span key={`gap${i}`} className="gap">…</span> : <button key={index} aria-current={index === page ? 'page' : undefined} onClick={() => setPage(index)}>{index + 1}</button>)}
        <button aria-label="Next page" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}><ArrowRight size={15} /></button></div>
    </nav>}
    {filters.query && <button className="chip clear-query" onClick={() => update({ query: '' })}>“{filters.query}” <X size={12} /></button>}
  </div>;
}

function pageList(page: number, pages: number) {
  if (pages <= 7) return Array.from({ length: pages }, (_, index) => index);
  const set = [0, 1, 2, page - 1, page, page + 1, pages - 1].filter(index => index >= 0 && index < pages);
  const unique = Array.from(new Set(set)).sort((a, b) => a - b);
  return unique.flatMap((index, i) => i && index - unique[i - 1] > 1 ? [-1, index] : [index]);
}

function refOf(row: Row) {
  let hash = 0;
  for (const char of row.id) hash = (hash * 33 + char.charCodeAt(0)) >>> 0;
  return 5000 + (hash % 4999);
}
