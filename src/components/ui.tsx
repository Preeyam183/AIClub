import { useState } from 'react';
import { TIERS } from '../lib/sources';
import { VERDICTS } from '../lib/market';
import type { Check, Row } from '../lib/market';
import { money } from '../lib/listings';

export function TierBadge({ tier, long = false }: { tier: number; long?: boolean }) {
  const info = TIERS[tier] ?? TIERS[4];
  return <span className={`tier-chip t${tier}`} title={info.blurb}>
    <span className="tier-bars" aria-hidden="true">{[1, 2, 3, 4].map(level => <i key={level} className={level <= 5 - tier ? 'on' : ''} />)}</span>
    <span>T{tier}{long ? ` · ${info.name}` : ` · ${info.short}`}</span>
  </span>;
}

export function VerdictChip({ check }: { check: Check | null }) {
  if (!check) return <span className="verdict-chip none">Not enough data</span>;
  const pct = Math.round((check.ratio - 1) * 100);
  return <span className={`verdict-chip ${check.verdict}`}>{VERDICTS[check.verdict].short}{check.verdict !== 'fair' && <b>{pct > 0 ? '+' : ''}{pct}%</b>}</span>;
}

/** Where this rent per bed sits against the market: the middle-half band, the median tick and this listing's dot. */
export function PriceBar({ check, compact = false }: { check: Check | null; compact?: boolean }) {
  if (!check) return <div className={`price-bar empty${compact ? ' compact' : ''}`} aria-hidden="true"><span className="track" /></div>;
  const { low, high, median, pricePerBed } = check.estimate;
  const min = Math.min(low * 0.6, pricePerBed * 0.95), max = Math.max(high * 1.4, pricePerBed * 1.05);
  const pos = (value: number) => `${Math.max(0, Math.min(100, (value - min) / (max - min) * 100))}%`;
  return <div className={`price-bar ${check.verdict}${compact ? ' compact' : ''}`} role="img"
    aria-label={`${money(pricePerBed)} per bed against a typical ${money(median)} (middle half ${money(low)} to ${money(high)})`}>
    <span className="track" />
    <span className="band" style={{ left: pos(low), width: `calc(${pos(high)} - ${pos(low)})` }} />
    <span className="median" style={{ left: pos(median) }} />
    <span className="dot" style={{ left: pos(pricePerBed) }} />
  </div>;
}

export function Rent({ row, size = 'md' }: { row: Row; size?: 'md' | 'lg' }) {
  if (row.price == null) return <span className="rent muted-rent">On source site</span>;
  return <span className={`rent rent-${size}`}>{row.priceMax ? <small>from </small> : null}{money(row.price)}<small>/{row.basisLabel === 'room' ? 'room' : 'mo'}</small></span>;
}

/** A typographic cover for listings without photos: house number, street and area over a soft mesh. */
export function DataCover({ row, large = false }: { row: Row; large?: boolean }) {
  const match = row.address.match(/^(\d+[A-Za-z-]*)\s+(.+)$/);
  let hash = 0;
  for (const char of row.key) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  const hue = [208, 168, 26, 352, 228][Math.abs(hash) % 5];
  return <div className={`data-cover${large ? ' large' : ''}`} style={{ ['--h' as string]: hue, ['--x' as string]: `${20 + Math.abs(hash % 60)}%` }} aria-hidden="true">
    <span className="data-cover-num">{match ? match[1] : row.area.slice(0, 2)}</span>
    <span className="data-cover-street">{match ? match[2] : row.address}</span>
    <span className="data-cover-meta">{row.area}{row.campus ? ` · ${row.campus.minutes} min to ${row.campus.short}` : ''}</span>
  </div>;
}

/** The listing photo; Street View for imported listings when a Maps key is set; a designed cover otherwise. */
export function Photo({ row, className = '', large = false }: { row: Row; className?: string; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (row.image && !failed) return <img className={`photo ${className}`} src={row.image} alt="" loading="lazy" onError={() => setFailed(true)} />;
  return <span className={`photo ${className}`}><DataCover row={row} large={large} /></span>;
}

export function Thumb({ row }: { row: Row }) {
  const [failed, setFailed] = useState(false);
  if (row.image && !failed) return <img className="thumb" src={row.image} alt="" loading="lazy" onError={() => setFailed(true)} />;
  const match = row.address.match(/^(\d+)/);
  return <span className={`thumb thumb-data t${row.tier}`} aria-hidden="true">{match ? match[1] : row.area.slice(0, 2).toUpperCase()}</span>;
}
