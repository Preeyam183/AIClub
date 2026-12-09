import { useEffect, useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { ArrowUpRight, Check, Heart, House, LogOut, Plus, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { isDemo } from '../lib/supabase';
import { importedSearchListings } from '../lib/catalog';
import { useCatalog } from '../lib/useCatalog';
import { AuthModal } from './AuthModal';
import { AskRentCheck } from './AskRentCheck';
import { alertAccount, alertThreshold, bindAlertDraft, browserStorage } from '../lib/priceAlerts';

export function Layout() {
  const { user, saved, signOut, authOpen, setAuthOpen, notice, listings, loading, loadError, saveAlert } = useApp();
  const { pathname } = useLocation();
  const onBrowse = pathname === '/';
  const catalog = useCatalog(onBrowse || pathname.startsWith('/listings/imported/') || pathname.startsWith('/listings/nb-'));
  const searchable = useMemo(() => [...listings, ...importedSearchListings(catalog.rows)], [listings, catalog.rows]);
  // Whether the open sign-in dialog came from an alert's Sign in button. Only then is the waiting alert
  // draft tied to the email the link goes to; any other sign-in can't pick the draft up.
  const [authForAlert, setAuthForAlert] = useState(false);
  useEffect(() => { if (!authOpen) setAuthForAlert(false); }, [authOpen]);
  return <>
    <a className="skip-link" href="#main-content">Skip to content</a>
    <header className="site-header"><div className="header-inner">
      <Link className="brand" to="/" aria-label="RentCheck home"><span className="brand-icon"><House size={21} strokeWidth={1.8} /><Check size={11} className="brand-check" strokeWidth={3} /></span>rentcheck<span className="brand-dot">.</span></Link>
      <nav className="main-nav" aria-label="Main navigation"><NavLink to="/" end>Browse</NavLink><NavLink to="/check">Check a price</NavLink><NavLink to="/saved"><Heart size={15} />Saved{user && saved.length > 0 && <span className="nav-count">{saved.length}</span>}</NavLink><NavLink to="/my-listings">My listings</NavLink></nav>
      <div className="header-actions">{user ? <button className="sign-in" onClick={() => void signOut()} title={`Sign out ${user.email}`}><LogOut size={16} /><span>Sign out</span></button> : <button className="sign-in" onClick={() => setAuthOpen(true)}>Log in</button>}<Link className="button primary header-post" to="/listings/new"><Plus size={16} /><span>List a place</span></Link></div>
    </div></header>
    <main id="main-content" tabIndex={-1}><Outlet context={catalog} /></main>
    <footer className="site-footer"><div><Link className="footer-brand" to="/">rentcheck.</Link><p>Housing near Rutgers–New Brunswick</p></div><div className="footer-right"><Link to="/sources">Listing sources</Link><span>© {new Date().getFullYear()} RentCheck{isDemo && <span className="demo-pill">Demo</span>}</span></div></footer>
    {notice && <div className={`toast ${notice.error ? 'error' : ''}`} role={notice.error ? 'alert' : 'status'}>{notice.error ? <X size={18} /> : <Check size={18} />}{notice.text}</div>}
    <AskRentCheck listings={searchable} accountId={user?.id ?? null} listingsStatus={loading || catalog.loading ? 'loading' : loadError || catalog.error ? 'error' : 'ready'} visible={onBrowse} account={alertAccount(user)} onSignIn={() => { setAuthForAlert(true); setAuthOpen(true); }}
      onSaveAlert={isDemo ? undefined : preview => saveAlert({ listingId: preview.listing.id, basis: preview.basis, threshold: alertThreshold(preview) })} />
    {authOpen && <AuthModal onLinkSent={authForAlert ? email => bindAlertDraft(browserStorage(), email) : undefined} />}
  </>;
}

export function EmptyState({ title, description, action, to = '/', onClick }: { title: string; description: string; action: string; to?: string; onClick?: () => void }) {
  return <div className="empty-state"><span className="empty-icon"><House size={28} strokeWidth={1.5} /></span><h2>{title}</h2><p>{description}</p>{onClick ? <button className="button primary" onClick={onClick}>{action}<ArrowUpRight size={16} /></button> : <Link className="button primary" to={to}>{action}<ArrowUpRight size={16} /></Link>}</div>;
}
