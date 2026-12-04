import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowUpRight, Calculator } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { catalogId, importedTitle, sourceLink } from '../lib/catalog';
import { money } from '../lib/listings';
import { checkPrice, eligibleComparables } from '../lib/priceCheck';
import type { PriceBasis, PriceEstimate } from '../lib/priceCheck';
import { isDemo } from '../lib/supabase';
import { useCatalog } from '../lib/useCatalog';

export function PriceCheckPage() {
  const [params] = useSearchParams();
  return <PriceCheckForm key={params.toString()} params={params} />;
}

function PriceCheckForm({ params }: { params: URLSearchParams }) {
  const { rows, loading, error, retry } = useCatalog();
  const [price, setPrice] = useState(params.get('price') || '');
  const [basis, setBasis] = useState(params.get('basis') || '');
  const [beds, setBeds] = useState(params.get('beds') || '');
  const [area, setArea] = useState(params.get('area') || '');
  const [estimate, setEstimate] = useState<PriceEstimate | null | undefined>();
  const today = useMemo(() => {
    if (!isDemo) return new Date();
    const latest = rows.reduce((date, row) => row.checked_on && row.checked_on > date ? row.checked_on : date, '');
    return latest ? new Date(latest + 'T00:00:00Z') : new Date();
  }, [rows]);
  const options = useMemo(() => Array.from(new Set([
    ...(area ? [area] : []),
    ...eligibleComparables(rows, today).flatMap(row => [row.area, row.nearest_campus])
      .filter((value): value is string => Boolean(value)),
  ])).sort(), [area, rows, today]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (basis !== 'per_room' && basis !== 'per_unit') return;
    setEstimate(checkPrice(rows, { price: Number(price), basis: basis as PriceBasis, bedrooms: beds === '' ? null : Number(beds), area }, today));
  }

  return <div className="price-page page-width">
    <header className="price-heading">
      <p className="campus-label"><Calculator size={17} /> Rent comparison</p>
      <h1>Check a price.</h1>
      <p>Compare an asking rent with similar listings near Rutgers–New Brunswick.</p>
    </header>
    <div className="price-layout">
      <form className="price-form" onSubmit={submit} onChange={() => setEstimate(undefined)}>
        <label className="field">Monthly rent ($)<input type="number" required min="1" max="100000" step="0.01" value={price} placeholder="1,200" onChange={event => setPrice(event.target.value)} /></label>
        <label className="field">Price is for<select aria-label="Price is for" required value={basis} onChange={event => setBasis(event.target.value)}><option value="">Choose one</option><option value="per_room">One room or bed</option><option value="per_unit">The whole unit</option></select></label>
        <label className="field">Bedrooms<select aria-label="Bedrooms" required={basis === 'per_unit'} value={beds} onChange={event => setBeds(event.target.value)}><option value="">{basis === 'per_unit' ? 'Choose bedroom count' : 'Any'}</option><option value="0">Studio</option>{Array.from({ length: 20 }, (_, index) => index + 1).map(count => <option key={count} value={count}>{count}</option>)}</select></label>
        <label className="field">Area<select aria-label="Area" value={area} onChange={event => setArea(event.target.value)}><option value="">All nearby areas</option>{options.map(option => <option key={option}>{option}</option>)}</select></label>
        <button className="button primary" disabled={loading || error}><Calculator size={17} /> Check price</button>
        {isDemo && <p className="field-note">Using the bundled listing snapshot.</p>}
        {loading && <p role="status">Loading comparables…</p>}
        {error && <p role="alert">Comparables are unavailable. <button className="text-button" type="button" onClick={retry}>Try again</button></p>}
      </form>
      <div className="price-results" aria-live="polite">
        {estimate ? <PriceResults estimate={estimate} />
          : estimate === null ? <div className="price-result-card"><h2>Too few comparable listings</h2><p>The estimate needs at least four eligible listings. Check again when more listings are available.</p></div>
          : <div className="price-result-card price-awaiting"><h2>Your comparison</h2><p>Enter the asking rent to see the typical price per bed and the listings behind it.</p></div>}
      </div>
    </div>
  </div>;
}

function PriceResults({ estimate }: { estimate: PriceEstimate }) {
  const { pricePerBed, low, median, high, count, matchedOn, comparables } = estimate;
  const headline = pricePerBed < low ? 'Below the typical range'
    : pricePerBed > high ? 'Above the typical range' : 'Within the typical range';
  return <>
    <section className="price-result-card">
      <h2>{headline}</h2>
      <p>{matchedOn} · {count} comparable listings</p>
      <dl className="price-stats">
        <div><dt>Asking rent per bed</dt><dd>{money(pricePerBed)}</dd></div>
        <div><dt>Median per bed</dt><dd>{money(median)}</dd></div>
        <div><dt>Middle half per bed</dt><dd>{money(low)}–{money(high)}</dd></div>
      </dl>
    </section>
    <section className="price-result-card">
      <h2>Closest listings by price</h2>
      <ul className="comparable-list">{comparables.map(row => {
        const href = sourceLink(row.source_url);
        return <li key={catalogId(row)}>
          <div><strong>{importedTitle(row)}</strong><small>{row.source_name}</small></div>
          <strong>{money(row.price_per_bed!)}/bed</strong>
          {href && <a className="text-link" href={href} target="_blank" rel="noopener noreferrer" aria-label={`View source for ${importedTitle(row)} (opens in a new tab)`}><ArrowUpRight size={17} /></a>}
        </li>;
      })}</ul>
    </section>
  </>;
}
