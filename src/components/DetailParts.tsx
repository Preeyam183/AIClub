import { ArrowUpRight, Footprints, MapPin, ShieldCheck, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import { CAMPUSES, commuteLabel, walkMinutes } from '../lib/geo';
import { catalogId, importedTitle, sourceLink } from '../lib/catalog';
import { money } from '../lib/listings';
import { TIERS } from '../lib/sources';
import { shortDate, VERDICTS } from '../lib/market';
import type { Row } from '../lib/market';
import { ShaderCanvas } from './ShaderCanvas';
import { LazyMap } from './LazyMap';
import { PriceBar, Rent, TierBadge } from './ui';


export function VerdictPanel({ row, checkHref }: { row: Row; checkHref: string }) {
  const check = row.check;
  return <section className={`verdict-card ${check?.verdict ?? 'none'}`} aria-label="Is the price fair?">
    <p className="verdict-kicker">Market check</p>
    <div className="verdict-rent"><Rent row={row} size="lg" />{row.perBed != null && <span>{money(row.perBed)} per bed</span>}</div>
    {check ? <>
      <h2 className={`verdict-title ${check.verdict}`}>{VERDICTS[check.verdict].label}{check.verdict !== 'fair' && <small>{Math.abs(Math.round((check.ratio - 1) * 100))}% {check.ratio < 1 ? 'below' : 'above'} typical</small>}</h2>
      <p className="verdict-note">{check.verdict === 'too_low' && <TriangleAlert size={15} />}{VERDICTS[check.verdict].note}</p>
      <PriceBar check={check} />
      <div className="verdict-scale"><span>{money(check.estimate.low)}</span><span>typical {money(check.estimate.median)}</span><span>{money(check.estimate.high)}</span></div>
      <p className="verdict-basis">{check.estimate.matchedOn} · {check.estimate.count} comparable listings from Tier 1–3 sources</p>
    </> : <p className="verdict-note">Not enough comparable listings to rate this price yet{row.beds == null ? ' (the bedroom count isn’t listed)' : ''}.</p>}
    <Link className="button outline small" to={checkHref}>Check this price <ArrowUpRight size={14} /></Link>
  </section>;
}

/** Hero for listings without photos: an animated contour shader with the address over it. */
export function ShaderCover({ row }: { row: Row }) {
  const match = row.address.match(/^(\d+[A-Za-z-]*)\s+(.+)$/);
  return <div className="shader-cover">
    <ShaderCanvas base="#ebe6dc" mid="#dde3e8" glow="#8fa3cf" seed={row.key.length % 7} />
    <div className="shader-cover-text"><span className="data-cover-num">{match ? match[1] : ''}</span><span className="data-cover-street">{match ? match[2] : row.address}</span><span className="data-cover-meta">{row.area}{row.campus ? ` · ${row.campus.minutes} min to ${row.campus.short}` : ''}</span></div>
  </div>;
}

export function TrustSection({ row }: { row: Row }) {
  const info = TIERS[row.tier] ?? TIERS[4];
  return <section className="panel trust-panel">
    <header><h2><ShieldCheck size={18} /> Where this listing comes from</h2><TierBadge tier={row.tier} long /></header>
    <div className="trust-ladder" aria-hidden="true">{[1, 2, 3, 4].map(level => <span key={level} className={`step t${level}${level === row.tier ? ' here' : ''}`}><b>T{level}</b>{TIERS[level].short}</span>)}</div>
    <p><strong>{row.sourceName}.</strong> {info.blurb}</p>
    <p className="muted-small">{row.kind === 'imported' ? `Price last checked ${shortDate(row.checked)}.` : 'Posted directly by a student or owner.'} Never send a deposit by Zelle, wire or gift card before you’ve seen a place in person. <Link to="/sources">How tiers work</Link></p>
  </section>;
}

export function LocationSection({ row }: { row: Row }) {
  if (!row.at) return null;
  const campuses = CAMPUSES.map(campus => ({ ...campus, minutes: walkMinutes(row.at!, campus.at) })).sort((a, b) => a.minutes - b.minutes);
  return <section className="panel location-panel">
    <header><h2><MapPin size={18} /> Location</h2><span className="muted-small">{row.at.precision === 'exact' ? 'Geocoded' : 'Approximate, street level'}</span></header>
    <LazyMap rows={[row]} single className="detail-map" />
    <ul className="campus-times">{campuses.map(campus => <li key={campus.name}><Footprints size={14} /><span>{campus.name}</span><strong>{commuteLabel(campus.minutes)}</strong></li>)}</ul>
  </section>;
}

export function ComparablesSection({ row }: { row: Row }) {
  const comps = row.check?.estimate.comparables ?? [];
  if (!comps.length) return null;
  return <section className="panel comps-panel">
    <header><h2>What similar places ask</h2><span className="muted-small">Rent per bed</span></header>
    <ul className="comp-list">{comps.slice(0, 6).map(comp => {
      const href = sourceLink(comp.source_url);
      return <li key={catalogId(comp)}>
        <span><strong>{importedTitle(comp)}</strong><small>T{comp.source_tier} · {comp.source_name}</small></span>
        <b className="mono">{money(comp.price_per_bed!)}</b>
        {href ? <a href={href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${importedTitle(comp)} (new tab)`}><ArrowUpRight size={15} /></a> : <span />}
      </li>;
    })}</ul>
  </section>;
}
