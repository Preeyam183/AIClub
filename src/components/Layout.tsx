import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ArrowUpRight, Bell, Box, Calculator, Check, ChevronDown, Heart, House, LayoutDashboard, LayoutList, LogOut, Map as MapIcon, Menu, Plus, Search, ShieldCheck, Store, Video, X } from 'lucide-react';
import { useApp, useAuthOpen } from '../context/AppContext';
import { isDemo, supabase } from '../lib/supabase';
import { authRedirectUrl, sendEmailLink } from '../lib/auth';
import { importedSearchListings } from '../lib/catalog';
import { useCatalog } from '../lib/useCatalog';
import { AuthModal } from './AuthModal';
import { AskRentCheck } from './AskRentCheck';
import { useIsAdmin } from '../lib/adminStore';
import { ALERT_EMAILS_ENABLED, alertAccount, alertThreshold, bindAlertDraft, bindAlertDraftForGoogle, browserSessionStorage, browserStorage, hasWaitingAlertDraft } from '../lib/priceAlerts';
import { dateLabel, money } from '../lib/listings';

function Brand() {
  return <Link className="brand" to="/" aria-label="RentCheck home">
    <span className="brand-mark" aria-hidden="true"><House size={17} strokeWidth={2} /><Check size={9} className="brand-check" strokeWidth={3.5} /></span>
    <span className="brand-word">rentcheck<span className="brand-dot">.</span></span>
  </Link>;
}

export function Layout() {
  const authOpen = useAuthOpen();
  const { user, saved, signOut, setAuthOpen, authProblem, notice, listings, loading, loadError, saveAlert } = useApp();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const onBrowse = pathname === '/';
  // Ask RentCheck is on every renter and lister page except the admin portal and the listing forms.
  const chatVisible = pathname !== '/admin' && pathname !== '/listings/new' && !/^\/listings\/[^/]+\/edit$/.test(pathname);
  const [chatOpened, setChatOpened] = useState(false);
  const catalog = useCatalog(onBrowse || pathname.startsWith('/listings/') || pathname === '/admin' || (chatOpened && chatVisible));
  const searchable = useMemo(() => [...listings, ...importedSearchListings(catalog.rows)], [listings, catalog.rows]);
  const [authForAlert, setAuthForAlert] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [query, setQuery] = useState(() => new URLSearchParams(search).get('query') ?? '');
  const searchBox = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!authOpen) setAuthForAlert(false); }, [authOpen]);
  useEffect(() => { setDrawer(false); }, [pathname]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); searchBox.current?.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const view = new URLSearchParams(search).get('view');

  function submit(event: FormEvent) {
    event.preventDefault();
    const params = new URLSearchParams(onBrowse ? search : '');
    if (query.trim()) params.set('query', query.trim()); else params.delete('query');
    navigate(`/?${params}`);
  }

  const canAdmin = useIsAdmin(user?.id, isDemo);
  // Back from an alert's sign-in that didn't work (Google cancelled, link expired): the page reloaded,
  // but the alert is still waiting in this browser, so retrying from this dialog finishes it.
  const signInForAlert = authForAlert || (Boolean(authProblem) && hasWaitingAlertDraft(browserStorage()));
  const nav = [
    { to: '/', label: 'Map search', icon: MapIcon, end: true, active: onBrowse && view !== 'list' && view !== 'grid' },
    { to: '/?view=list', label: 'Properties', icon: LayoutList, active: onBrowse && (view === 'list' || view === 'grid') },
    { to: '/check', label: 'Check a price', icon: Calculator },
    { to: '/saved', label: 'Saved', icon: Heart, count: user && saved.length ? saved.length : 0 },
    { to: '/my-listings', label: 'My listings', icon: Store },
    { to: '/sample-tour', label: '3D tour', icon: Box },
    { to: '/tour-studio', label: 'Tour studio', icon: Video },
    { to: '/sources', label: 'Trust tiers', icon: ShieldCheck },
    ...(canAdmin ? [{ to: '/admin', label: 'Admin', icon: LayoutDashboard }] : []),
  ];

  return <div className={`app-shell${drawer ? ' drawer-open' : ''}${onBrowse ? ' is-browse' : ''}`}>
    <a className="skip-link" href="#main-content">Skip to content</a>
    <aside className="sidebar" aria-label="Sidebar">
      <div className="sidebar-top"><Brand /><button className="icon-button sidebar-close" aria-label="Close menu" onClick={() => setDrawer(false)}><X size={18} /></button></div>
      <nav className="side-nav" aria-label="Main navigation">
        {nav.slice(0, 3).map(item => <NavLink key={item.label} to={item.to} end={item.end} className={() => item.active ?? pathname === item.to ? 'active' : ''}><item.icon size={17} strokeWidth={1.8} />{item.label}</NavLink>)}
        {nav.slice(3, 5).map(item => <NavLink key={item.label} to={item.to}><item.icon size={17} strokeWidth={1.8} />{item.label}{item.count ? <span className="nav-count">{item.count}</span> : null}</NavLink>)}
        <span className="side-rule" />
        {nav.slice(5).map(item => <NavLink key={item.label} to={item.to}><item.icon size={17} strokeWidth={1.8} />{item.label}</NavLink>)}
      </nav>
      <div className="sidebar-foot"><Link to="/sources"><ShieldCheck size={16} />How we rate sources</Link>{isDemo && <span className="demo-pill">Demo data</span>}</div>
    </aside>
    <div className="scrim" onClick={() => setDrawer(false)} aria-hidden="true" />

    <div className="app-main">
      <header className="topbar">
        <button className="icon-button menu-button" aria-label="Open menu" onClick={() => setDrawer(true)}><Menu size={20} /></button>
        <form className="command" role="search" onSubmit={submit}>
          <Search size={16} aria-hidden="true" />
          <input ref={searchBox} aria-label="Search listings" placeholder="Search streets, areas, campuses or sources" value={query} onChange={event => setQuery(event.target.value)} />
          <kbd aria-hidden="true">⌘K</kbd>
        </form>
        <div className="topbar-actions">
          <Link className="fab" to="/listings/new" aria-label="List a place" title="List a place"><Plus size={18} strokeWidth={2.4} /></Link>
          <span className="topbar-rule" aria-hidden="true" />
          <Notifications />
          {user ? <AccountMenu email={user.email ?? 'Signed in'} onSignOut={() => void signOut()} />
            : <><button className="button ghost sign-in" onClick={() => setAuthOpen('login')}>Log in</button><button className="button primary sign-up" onClick={() => setAuthOpen('signup')}>Sign up</button></>}
        </div>
      </header>
      <main id="main-content" tabIndex={-1}><Suspense fallback={<div className="page-loading" aria-busy="true"><span /><span /><span /></div>}><Outlet context={catalog} /></Suspense></main>
      {!onBrowse && <footer className="site-footer"><span>© {new Date().getFullYear()} RentCheck · Housing near Rutgers–New Brunswick</span><span><Link to="/sources">Listing sources</Link>{isDemo && <span className="demo-pill">Demo</span>}</span></footer>}
    </div>
    {notice && <div className={`toast ${notice.error ? 'error' : ''}`} role={notice.error ? 'alert' : 'status'}>{notice.error ? <X size={18} /> : <Check size={18} />}{notice.text}</div>}
    <AskRentCheck listings={searchable} accountId={user?.id ?? null} listingsStatus={loading || catalog.loading ? 'loading' : loadError || catalog.error ? 'error' : 'ready'} visible={chatVisible} pageListingId={pageListingId(pathname)} onOpen={() => setChatOpened(true)}
      account={alertAccount(user)} onSignIn={() => { setAuthForAlert(true); setAuthOpen('signup'); }} onLogIn={() => setAuthOpen('login')}
      requestEmailLink={supabase ? email => sendEmailLink(supabase!.auth, email, 'signup', authRedirectUrl()) : undefined}
      onSaveAlert={isDemo ? undefined : preview => saveAlert({ listingId: preview.listing.id, basis: preview.basis, threshold: alertThreshold(preview) })} />
    {/* Only a sign-in started from an alert's Sign in button is tied to that alert's waiting draft. */}
    {authOpen && <AuthModal alertWaiting={signInForAlert && hasWaitingAlertDraft(browserStorage())}
      onLinkSent={signInForAlert ? email => bindAlertDraft(browserStorage(), email) : undefined}
      onBeforeGoogle={signInForAlert ? () => bindAlertDraftForGoogle(browserStorage(), browserSessionStorage()) : undefined} />}
  </div>;
}

function AccountMenu({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  return <div className="popover-wrap">
    <button className="account-button" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="account-avatar" aria-hidden="true">{email.slice(0, 1).toUpperCase()}</span><span className="account-email">{email}</span><ChevronDown size={15} />
    </button>
    {open && <div className="popover account-popover" role="menu">
      <Link role="menuitem" to="/my-listings" onClick={() => setOpen(false)}><Store size={15} />My listings</Link>
      <Link role="menuitem" to="/saved" onClick={() => setOpen(false)}><Heart size={15} />Saved and alerts</Link>
      <button role="menuitem" onClick={() => { setOpen(false); onSignOut(); }}><LogOut size={15} />Sign out</button>
    </div>}
  </div>;
}

type Note = { id: string; when: string; title: string; body: string; to: string; kind: 'inquiry' | 'alert' | 'system' };
const SEEN_KEY = 'rentcheck-notes-seen-v1';

/** Renters see their price-drop alerts; owners see new inquiries on their listings. */
function Notifications() {
  const { user, listings, inquiries, alerts } = useApp();
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState<string>(() => { try { return localStorage.getItem(SEEN_KEY) ?? ''; } catch { return ''; } });
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const notes = useMemo<Note[]>(() => {
    if (!user) return [];
    const own = new Map(listings.filter(item => item.owner_id === user.id).map(item => [item.id, item]));
    const received = inquiries.filter(item => own.has(item.listing_id)).map(item => ({
      id: `inquiry:${item.id}`, when: item.created_at, kind: 'inquiry' as const, to: '/my-listings',
      title: `New inquiry · ${own.get(item.listing_id)!.address || own.get(item.listing_id)!.title}`,
      body: `${item.sender_email}: “${item.message.slice(0, 90)}${item.message.length > 90 ? '…' : ''}”`,
    }));
    const watching = alerts.map(alert => {
      const listing = listings.find(item => item.id === alert.listing_id);
      return { id: `alert:${alert.id}`, when: alert.created_at, kind: 'alert' as const, to: '/saved#price-alerts',
        title: `Watching ${listing?.address || listing?.title || 'a listing'}`,
        body: ALERT_EMAILS_ENABLED
          ? `We’ll email you if it drops below ${money(alert.threshold)}${alert.basis === 'per_bed' ? ' per bed' : ''}.`
          : `Watching for a drop below ${money(alert.threshold)}${alert.basis === 'per_bed' ? ' per bed' : ''}. Email delivery isn’t enabled yet, so you won’t be emailed.` };
    });
    return [...received, ...watching].sort((a, b) => b.when.localeCompare(a.when));
  }, [user, listings, inquiries, alerts]);
  const unread = notes.filter(note => note.when > seen).length;
  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && notes[0]) { setSeen(notes[0].when); try { localStorage.setItem(SEEN_KEY, notes[0].when); } catch { /* ignore */ } }
  }
  return <div className="popover-wrap" ref={wrap}>
    <button className="icon-button bell" aria-label={`Notifications${unread ? `, ${unread} new` : ''}`} aria-expanded={open} onClick={toggle}>
      <Bell size={19} strokeWidth={1.8} />{unread > 0 && <span className="bell-count">{unread > 9 ? '9+' : unread}</span>}
    </button>
    {open && <div className="popover notes-popover" role="dialog" aria-label="Notifications">
      <div className="notes-head"><strong>Notifications</strong><span>{user ? `${notes.length} total` : 'Sign in to get alerts'}</span></div>
      {notes.length ? <ul className="notes-list">{notes.slice(0, 8).map(note => <li key={note.id}>
        <Link to={note.to} onClick={() => setOpen(false)} className={`note ${note.kind}`}>
          <span className="note-icon" aria-hidden="true">{note.kind === 'inquiry' ? <Store size={14} /> : <Bell size={14} />}</span>
          <span><strong>{note.title}</strong><small>{note.body}</small><time>{dateLabel(note.when)}</time></span>
        </Link></li>)}</ul>
        : <div className="notes-empty"><Bell size={22} strokeWidth={1.4} /><p>{user ? 'Nothing new yet.' : 'Log in to see inquiries on your listings and price-drop alerts.'}</p><small>Save an alert from Ask RentCheck or a listing. Owners hear about new inquiries here.</small></div>}
    </div>}
  </div>;
}

/** The listing a detail page shows, as the chat's listings name it (imported ones are "source:id"). */
export function pageListingId(pathname: string): string | null {
  const imported = pathname.match(/^\/listings\/imported\/([^/]+)\/([^/]+)$/);
  if (imported) return `${decodeURIComponent(imported[1])}:${decodeURIComponent(imported[2])}`;
  const posted = pathname.match(/^\/listings\/([^/]+)$/);
  return posted && posted[1] !== 'new' ? decodeURIComponent(posted[1]) : null;
}

export function EmptyState({ title, description, action, to = '/', onClick }: { title: string; description: string; action: string; to?: string; onClick?: () => void }) {
  return <div className="empty-state"><span className="empty-icon"><House size={26} strokeWidth={1.5} /></span><h2>{title}</h2><p>{description}</p>{onClick ? <button className="button primary" onClick={onClick}>{action}<ArrowUpRight size={16} /></button> : <Link className="button primary" to={to}>{action}<ArrowUpRight size={16} /></Link>}</div>;
}
