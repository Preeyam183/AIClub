import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { ArrowUpRight, Check, EyeOff, ImagePlus, Inbox, ListChecks, LayoutDashboard, RotateCcw, Search, ShieldAlert, ShieldCheck, Table2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { filterCatalog } from '../lib/catalog';
import { dateLabel, defaultFilters, money } from '../lib/listings';
import { isDemo } from '../lib/supabase';
import type { useCatalog } from '../lib/useCatalog';
import { applyAdmin, comparisonDate, shortDate, toRow, VERDICTS } from '../lib/market';
import type { Row, Verdict } from '../lib/market';
import { adminUpdate, useAdmin, useIsAdmin } from '../lib/adminStore';
import { TIERS } from '../lib/sources';
import { EmptyState } from '../components/Layout';
import { Thumb, TierBadge } from '../components/ui';

type Tab = 'overview' | 'review' | 'catalog' | 'activity' | 'sources';
const STALE_DAYS = 30;

function reasons(row: Row, now: Date, approved: boolean) {
  const list: { label: string; tone: 'red' | 'amber' | 'grey' }[] = [];
  if (row.check?.verdict === 'too_low') list.push({ label: 'Price far below market', tone: 'red' });
  if (row.tier >= 4 && !approved) list.push({ label: 'Unverified poster', tone: 'amber' });
  if (!row.image) list.push({ label: 'No photo', tone: 'grey' });
  if (row.checked && (now.getTime() - new Date(`${row.checked}T12:00:00`).getTime()) / 86400000 > STALE_DAYS) list.push({ label: `Not checked in ${STALE_DAYS}+ days`, tone: 'amber' });
  if (row.check?.verdict === 'overpriced') list.push({ label: 'Overpriced', tone: 'amber' });
  return list;
}

export function AdminPage() {
  const { user, listings, inquiries, alerts, setAuthOpen, notify } = useApp();
  const canAdmin = useIsAdmin(user?.id, isDemo);
  const catalog = useOutletContext<ReturnType<typeof useCatalog>>();
  const admin = useAdmin();
  const [tab, setTab] = useState<Tab>('overview');
  const [query, setQuery] = useState('');
  const now = useMemo(() => comparisonDate(catalog.rows, isDemo), [catalog.rows]);
  const base = useMemo(() => filterCatalog(listings, catalog.rows, { ...defaultFilters, campus: '', source: 'all' })
    .map(entry => toRow(entry, catalog.rows, now)), [listings, catalog.rows, now]);
  const rows = useMemo(() => applyAdmin(base, admin, true), [base, admin]);

  if (!canAdmin) return <div className="page"><EmptyState title="Admins only" description={user ? 'Your account isn’t an admin. Ask the project owner to add you.' : 'Sign in with an admin account to review listings.'} action={user ? 'Back to listings' : 'Sign in'} onClick={user ? undefined : () => setAuthOpen(true)} /></div>;
  const save = (key: string, change: Parameters<typeof adminUpdate>[1]) => adminUpdate(key, change).catch((error: Error) => notify(error.message, true));

  const hidden = rows.filter(row => admin[row.key]?.status === 'hidden');
  const live = rows.filter(row => admin[row.key]?.status !== 'hidden');
  const queue = live.map(row => ({ row, why: reasons(row, now, admin[row.key]?.status === 'approved') }))
    .filter(item => item.why.some(reason => reason.tone !== 'grey') && admin[item.row.key]?.status !== 'approved')
    .sort((a, b) => (b.why[0]?.tone === 'red' ? 1 : 0) - (a.why[0]?.tone === 'red' ? 1 : 0));
  const verdictCounts = (Object.keys(VERDICTS) as Verdict[]).map(verdict => ({ verdict, count: live.filter(row => row.check?.verdict === verdict).length }));
  const tierCounts = [1, 2, 3, 4].map(tier => ({ tier, count: live.filter(row => row.tier === tier).length }));
  const maxVerdict = Math.max(1, ...verdictCounts.map(item => item.count));
  const maxTier = Math.max(1, ...tierCounts.map(item => item.count));
  const sources = Array.from(live.reduce((map, row) => map.set(row.sourceName, [...(map.get(row.sourceName) ?? []), row]), new Map<string, Row[]>()))
    .map(([name, items]) => ({ name, items, tier: items[0].tier, flagged: items.filter(row => row.check?.verdict === 'too_low').length }))
    .sort((a, b) => a.tier - b.tier || b.items.length - a.items.length);
  const filtered = query ? rows.filter(row => [row.address, row.title, row.sourceName, row.area].some(value => value.toLowerCase().includes(query.toLowerCase()))) : rows;
  const tabs: { id: Tab; label: string; icon: typeof LayoutDashboard; count?: number }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'review', label: 'Review queue', icon: ListChecks, count: queue.length },
    { id: 'catalog', label: 'All listings', icon: Table2, count: rows.length },
    { id: 'activity', label: 'Inquiries & alerts', icon: Inbox, count: inquiries.length + alerts.length },
    { id: 'sources', label: 'Sources', icon: ShieldCheck },
  ];

  return <div className="page admin-page">
    <div className="properties-head">
      <div><p className="eyebrow">Admin</p><h1>Moderation & data</h1><p>Review flagged listings, attach photos, adjust source tiers and watch activity.{isDemo ? ' Demo mode: decisions are saved in this browser.' : ' Decisions are shared with every visitor.'}</p></div>
      <div className="properties-actions"><Link className="button outline" to="/sources">Tier rules <ArrowUpRight size={15} /></Link></div>
    </div>
    <div className="admin-tabs" role="tablist">{tabs.map(item => <button key={item.id} role="tab" aria-selected={tab === item.id} onClick={() => setTab(item.id)}><item.icon size={16} />{item.label}{item.count != null && <span>{item.count}</span>}</button>)}</div>

    {tab === 'overview' && <>
      <div className="kpis">
        <Kpi label="Live listings" value={live.length} note={`${hidden.length} hidden by admins`} />
        <Kpi label="Needs review" value={queue.length} note="Flagged by price, trust or age" tone={queue.length ? 'amber' : undefined} onClick={() => setTab('review')} />
        <Kpi label="Possible scams" value={live.filter(row => row.check?.verdict === 'too_low').length} note="40%+ below similar places" tone="red" />
        <Kpi label="Missing photos" value={live.filter(row => !row.image).length} note="Attach one from the review queue" />
        <Kpi label="Inquiries" value={inquiries.length} note={`${alerts.length} price alerts saved`} />
      </div>
      <div className="admin-grid">
        <section className="panel"><header><h2>Market check results</h2><span className="muted-small">Live listings</span></header>
          <ul className="bars">{verdictCounts.map(item => <li key={item.verdict}><span>{VERDICTS[item.verdict].label}</span><i className={item.verdict} style={{ width: `${item.count / maxVerdict * 100}%` }} /><b>{item.count}</b></li>)}</ul></section>
        <section className="panel"><header><h2>Listings by source tier</h2><span className="muted-small">Higher tier = more trusted</span></header>
          <ul className="bars">{tierCounts.map(item => <li key={item.tier}><span>Tier {item.tier} · {TIERS[item.tier].short}</span><i className={`t${item.tier}`} style={{ width: `${item.count / maxTier * 100}%` }} /><b>{item.count}</b></li>)}</ul></section>
      </div>
      <section className="panel"><header><h2>Top of the review queue</h2><button className="text-button" onClick={() => setTab('review')}>See all</button></header>
        <ReviewList items={queue.slice(0, 4)} admin={admin} /></section>
    </>}

    {tab === 'review' && (queue.length ? <ReviewList items={queue} admin={admin} /> : <EmptyState title="Nothing to review" description="Every live listing has been approved or looks normal." action="Back to listings" />)}

    {tab === 'catalog' && <>
      <div className="toolbar"><label className="toolbar-search"><Search size={15} /><input aria-label="Search listings" placeholder="Search address, source or area" value={query} onChange={event => setQuery(event.target.value)} /></label></div>
      <div className="table-wrap"><table className="data-table">
        <thead><tr><th>Photo</th><th>Listing</th><th>Status</th><th>Market check</th><th>Rent</th><th>Tier</th><th>Checked</th><th>Actions</th></tr></thead>
        <tbody>{filtered.slice(0, 200).map(row => <tr key={row.key} className={admin[row.key]?.status === 'hidden' ? 'is-hidden' : ''}>
          <td><Thumb row={row} /></td>
          <td className="loc-cell"><Link to={row.href}>{row.address}</Link><small>{row.sourceName}</small></td>
          <td><span className={`status-pill ${admin[row.key]?.status === 'hidden' ? 'overpriced' : admin[row.key]?.status === 'approved' ? 'good_deal' : 'none'}`}>{admin[row.key]?.status === 'hidden' ? 'Hidden' : admin[row.key]?.status === 'approved' ? 'Approved' : 'Live'}</span></td>
          <td>{row.check ? <span className={`status-pill ${row.check.verdict}`}>{VERDICTS[row.check.verdict].short}</span> : <span className="status-pill none">No data</span>}</td>
          <td className="mono">{row.price ? money(row.price) : '—'}</td>
          <td><select className="tier-select" aria-label={`Source tier for ${row.address}`} value={admin[row.key]?.tier ?? row.tier} onChange={event => void save(row.key, { tier: Number(event.target.value) })}>{[1, 2, 3, 4].map(tier => <option key={tier} value={tier}>T{tier} · {TIERS[tier].short}</option>)}</select></td>
          <td className="muted-cell">{shortDate(row.checked)}</td>
          <td className="row-actions"><RowActions row={row} status={admin[row.key]?.status} /></td>
        </tr>)}</tbody>
      </table></div>
    </>}

    {tab === 'activity' && <div className="admin-grid">
      <section className="panel"><header><h2>Inquiries</h2><span className="muted-small">{inquiries.length} total</span></header>
        {inquiries.length ? <ul className="activity">{inquiries.map(item => <li key={item.id}><strong>{item.sender_email}</strong><span>about {listings.find(listing => listing.id === item.listing_id)?.address ?? 'a listing'}</span><p>{item.message}</p><time>{dateLabel(item.created_at)}</time></li>)}</ul>
          : <p className="muted">No inquiries yet. In demo mode, send one from any sample listing’s “Contact the owner”.</p>}</section>
      <section className="panel"><header><h2>Price-drop alerts</h2><span className="muted-small">{alerts.length} saved</span></header>
        {alerts.length ? <ul className="activity">{alerts.map(alert => <li key={alert.id}><strong>{listings.find(listing => listing.id === alert.listing_id)?.address ?? alert.listing_id}</strong><span>below {money(alert.threshold)}{alert.basis === 'per_bed' ? ' per bed' : ''}</span><time>{dateLabel(alert.created_at)}</time></li>)}</ul>
          : <p className="muted">Alerts appear once renters sign in and save them from Ask RentCheck. Email delivery is off until the Resend sender is verified.</p>}</section>
    </div>}

    {tab === 'sources' && <div className="table-wrap"><table className="data-table">
      <thead><tr><th>Source</th><th>Tier</th><th>Live listings</th><th>Flagged too low</th><th>Median rent per bed</th></tr></thead>
      <tbody>{sources.map(source => {
        const perBed = source.items.map(row => row.perBed).filter((value): value is number => value != null).sort((a, b) => a - b);
        return <tr key={source.name}><td className="loc-cell"><strong>{source.name}</strong></td><td><TierBadge tier={source.tier} /></td><td>{source.items.length}</td><td>{source.flagged ? <span className="status-pill too_low">{source.flagged}</span> : '0'}</td><td className="mono">{perBed.length ? money(perBed[Math.floor(perBed.length / 2)]) : '—'}</td></tr>;
      })}</tbody>
    </table></div>}
  </div>;
}

function Kpi({ label, value, note, tone, onClick }: { label: string; value: number; note: string; tone?: 'red' | 'amber'; onClick?: () => void }) {
  return <button type="button" className={`kpi${tone ? ` ${tone}` : ''}`} onClick={onClick} disabled={!onClick}><span>{label}</span><strong>{value}</strong><small>{note}</small></button>;
}

function ReviewList({ items, admin }: { items: { row: Row; why: ReturnType<typeof reasons> }[]; admin: ReturnType<typeof useAdmin> }) {
  return <ul className="review-list">{items.map(({ row, why }) => <li key={row.key} className="review-item">
    <Thumb row={row} />
    <div className="review-main">
      <Link to={row.href} className="review-title">{row.address}</Link>
      <span className="review-meta">{row.sourceName} · {row.price ? money(row.price) : '—'}{row.perBed ? ` · ${money(row.perBed)}/bed` : ''}{row.check ? ` · typical ${money(row.check.estimate.median)}/bed` : ''}</span>
      <span className="review-reasons">{why.map(reason => <span key={reason.label} className={`reason ${reason.tone}`}>{reason.tone === 'red' && <ShieldAlert size={12} />}{reason.label}</span>)}</span>
      {admin[row.key]?.note && <span className="review-note">Note: {admin[row.key]!.note}</span>}
    </div>
    <RowActions row={row} status={admin[row.key]?.status} />
  </li>)}</ul>;
}

function RowActions({ row, status }: { row: Row; status?: 'approved' | 'hidden' }) {
  const { notify } = useApp();
  const update = (change: Parameters<typeof adminUpdate>[1]) => adminUpdate(row.key, change).catch((error: Error) => notify(error.message, true));
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState('');
  function save(event: FormEvent) {
    event.preventDefault();
    if (/^https:\/\//.test(url.trim())) { void update({ photo: url.trim() }); setAdding(false); setUrl(''); }
  }
  if (adding) return <form className="photo-form" onSubmit={save}><input autoFocus type="url" required placeholder="https://… photo you have rights to use" value={url} onChange={event => setUrl(event.target.value)} /><button className="button blue small">Save</button><button type="button" className="button outline small" onClick={() => setAdding(false)}>Cancel</button></form>;
  return <span className="admin-actions">
    {status !== 'approved' && <button className="button outline small" onClick={() => void update({ status: 'approved' })}><Check size={14} />Approve</button>}
    {status !== 'hidden' ? <button className="button outline small danger-outline" onClick={() => void update({ status: 'hidden' })}><EyeOff size={14} />Hide</button>
      : <button className="button outline small" onClick={() => void update({ status: undefined })}><RotateCcw size={14} />Restore</button>}
    <button className="button outline small" onClick={() => setAdding(true)} title="Attach a photo"><ImagePlus size={14} />Photo</button>
  </span>;
}
