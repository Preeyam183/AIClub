import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowDown, ArrowUpRight, Box, MapPin, Search, SlidersHorizontal } from 'lucide-react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { campusAreas, catalogId, filterCatalog } from '../lib/catalog';
import type { BrowseFilters, CatalogEntry } from '../lib/catalog';
import { defaultFilters } from '../lib/listings';
import { isDemo } from '../lib/supabase';
import type { useCatalog } from '../lib/useCatalog';
import { ListingCard } from '../components/ListingCard';
import { ImportedCard } from '../components/ImportedCard';
import { EmptyState } from '../components/Layout';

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

function toSearch(filters: BrowseFilters) {
  const params = new URLSearchParams();
  const defaults = { ...defaultFilters, campus: '', source: 'all' };
  for (const key of Object.keys(filters) as (keyof BrowseFilters)[]) {
    if (filters[key] !== defaults[key]) params.set(key, String(filters[key]));
  }
  return params;
}

function ListingResults({ entries, returnTo }: { entries: CatalogEntry[]; returnTo: string }) {
  const [limit, setLimit] = useState(15);
  return <>
    <div className="listing-grid">
      {entries.slice(0, limit).map(entry => entry.kind === 'landlord'
        ? <ListingCard key={entry.listing.id} listing={entry.listing} returnTo={returnTo} />
        : <ImportedCard key={catalogId(entry.listing)} listing={entry.listing} returnTo={returnTo} />)}
    </div>
    {entries.length > limit && <div className="more-results">
      <button className="button secondary" onClick={() => setLimit(value => value + 15)}>Show more listings <ArrowDown size={16} /></button>
    </div>}
  </>;
}

export function BrowsePage() {
  const { listings, loading, loadError, refresh } = useApp();
  const imported = useOutletContext<ReturnType<typeof useCatalog>>();
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => fromSearch(params), [params]);
  const [draft, setDraft] = useState({ query: filters.query, maxPrice: filters.maxPrice, beds: filters.beds });
  const [expanded, setExpanded] = useState(false);
  const results = useMemo(() => filterCatalog(listings, imported.rows, filters), [listings, imported.rows, filters]);
  const returnTo = params.size ? `/?${params}` : '/';
  const loadingResults = (filters.source !== 'imported' && loading) || (filters.source !== 'landlord' && imported.loading);
  const hasError = (filters.source !== 'imported' && Boolean(loadError)) || (filters.source !== 'landlord' && imported.error);

  useEffect(() => {
    setDraft({ query: filters.query, maxPrice: filters.maxPrice, beds: filters.beds });
  }, [filters.query, filters.maxPrice, filters.beds]);

  function update(values: Partial<BrowseFilters>) {
    setParams(toSearch({ ...filters, ...values }));
  }

  function search(event: FormEvent) {
    event.preventDefault();
    update({ ...draft, query: draft.query.trim() });
    document.getElementById('browse-results')?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  }

  return <>
    <section className="campus-hero page-width">
      <div className="campus-hero-copy">
        <p className="campus-label"><MapPin size={16} aria-hidden="true" /> Rutgers–New Brunswick</p>
        <h1>Find your place <span>near Rutgers.</span></h1>
        <p>Browse apartments and sublets, compare rent, and explore select listings in 3D.</p>
        <div className="hero-links">
          <Link className="text-link" to="/check">Check a price <ArrowUpRight size={17} /></Link>
          <Link className="text-link" to="/sample-tour"><Box size={16} /> Sample 3D tour</Link>
        </div>
      </div>
      <img className="campus-hero-photo" src="/images/apartment-1.jpg" alt="Sunlit apartment living room" fetchPriority="high" />
    </section>

    <form className="catalog-search page-width" onSubmit={search} aria-label="Find listings">
      <label className="field">Search location<input placeholder="Campus, neighborhood, or address" value={draft.query} onChange={event => setDraft({ ...draft, query: event.target.value })} /></label>
      <label className="field">Max advertised rent<input type="number" min="1" placeholder="Any monthly rent" value={draft.maxPrice} onChange={event => setDraft({ ...draft, maxPrice: event.target.value })} /></label>
      <label className="field">Bedrooms<select aria-label="Bedrooms" value={draft.beds} onChange={event => setDraft({ ...draft, beds: event.target.value })}>
        <option value="">Any</option><option value="0">Studio</option><option value="1">1 bedroom</option><option value="2">2 bedrooms</option><option value="3">3+ bedrooms</option>
      </select></label>
      <button className="button primary"><Search size={18} /> Search</button>
    </form>

    <section className="page-width catalog-section" id="browse-results" aria-labelledby="browse-heading">
      <div className="catalog-title">
        <div><h2 id="browse-heading">Browse listings</h2><p aria-live="polite">{loadingResults && !results.length ? 'Loading listings…' : `${results.length} ${results.length === 1 ? 'listing' : 'listings'}`}{isDemo ? ' · Demo data' : ''}</p></div>
        <button className="button secondary" aria-expanded={expanded} aria-controls="catalog-more-filters" onClick={() => setExpanded(!expanded)}><SlidersHorizontal size={16} /> More filters</button>
      </div>
      <div className="catalog-filters">
        <label className="field">Campus area<select aria-label="Campus area" value={filters.campus} onChange={event => update({ campus: event.target.value })}><option value="">All areas</option>{campusAreas.map(area => <option key={area}>{area}</option>)}</select></label>
        <label className="field">Listing type<select aria-label="Listing type" value={filters.type} onChange={event => update({ type: event.target.value })}><option>All places</option><option>Lease</option><option>Sublease</option><option>Rental</option></select></label>
        <label className="field">Source<select aria-label="Source" value={filters.source} onChange={event => update({ source: event.target.value as BrowseFilters['source'] })}><option value="all">All sources</option><option value="landlord">Posted on RentCheck</option><option value="imported">Other listing sites</option></select></label>
        <label className="field">Sort by<select aria-label="Sort by" value={filters.sort} onChange={event => update({ sort: event.target.value })}><option value="recommended">Recommended</option><option value="price-asc">Price, low to high</option><option value="price-desc">Price, high to low</option><option value="per-bed">Price per bed</option><option value="reliable">Source reliability</option></select></label>
      </div>
      <div id="catalog-more-filters" className="catalog-filters extra-filters" hidden={!expanded}>
        <label className="field">Source reliability<select value={filters.maxTier} onChange={event => update({ maxTier: event.target.value })}><option value="">All tiers</option><option value="1">Tier 1</option><option value="2">Tiers 1–2</option><option value="3">Tiers 1–3</option></select></label>
        <label className="field">Move-in date<input type="date" value={filters.moveIn} onChange={event => update({ moveIn: event.target.value })} /></label>
        <label className="checkbox-label"><input type="checkbox" checked={filters.furnished} onChange={event => update({ furnished: event.target.checked })} /> Furnished</label>
        <label className="checkbox-label"><input type="checkbox" checked={filters.pets} onChange={event => update({ pets: event.target.checked })} /> Pet friendly</label>
      </div>
      {params.size > 0 && <button className="text-button catalog-clear" onClick={() => setParams({})}>Clear filters</button>}
      {loadError && filters.source !== 'imported' && <div className="catalog-error" role="alert">RentCheck listings are unavailable. <button className="text-button" onClick={() => void refresh()}>Try again</button></div>}
      {imported.error && filters.source !== 'landlord' && <div className="catalog-error" role="alert">Imported listings are unavailable. <button className="text-button" onClick={imported.retry}>Try again</button></div>}
      {results.length ? <ListingResults key={returnTo} entries={results} returnTo={returnTo} />
        : loadingResults ? <div className="listing-grid">{[1, 2, 3].map(number => <div aria-hidden="true" className="skeleton-card" key={number}><div /><span /><span /></div>)}</div>
        : !hasError && <EmptyState title={params.size ? 'No listings match these filters' : 'No listings are available yet'} description={params.size ? 'Try a wider area or budget.' : 'Landlord listings and listings from other sites will appear here.'} action={params.size ? 'Clear filters' : 'List your place'} onClick={params.size ? () => setParams({}) : undefined} to="/listings/new" />}
    </section>
  </>;
}
