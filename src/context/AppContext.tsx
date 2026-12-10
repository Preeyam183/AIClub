import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fillPending } from '../lib/photos';
import type { ReactNode } from 'react';
import type { User } from '@supabase/supabase-js';
import { demoListings, DEMO_USER_ID } from '../data/demo';
import { EdgeRequestError, postEdge } from '../lib/edge';
import { authRedirectProblem, isDemo, supabase } from '../lib/supabase';
import { authProblemText } from '../lib/auth';
import type { AuthMode } from '../lib/auth';
import type { Inquiry, Listing } from '../types';
import { listAlerts, saveAlert as storeAlert, turnOffAlert as removeAlert } from '../lib/alertStore';
import type { AlertInput, SavedAlert } from '../lib/alertStore';

// email_confirmed_at is set by Supabase once the address is verified (email-link sign-in verifies it).
type AppUser = Pick<User, 'id' | 'email' | 'email_confirmed_at'>;
type Notice = { text: string; error: boolean } | null;
export type AlertsStatus = 'off' | 'loading' | 'ready' | 'error';
interface AppState {
  user: AppUser | null;
  listings: Listing[];
  saved: string[];
  inquiries: Inquiry[];
  loading: boolean;
  loadError: string;
  /** `true` opens the log-in journey; pass 'signup' for creating an account. */
  setAuthOpen: (open: boolean | AuthMode) => void;
  /** Why the last sign-in didn't work (expired link, cancelled Google), shown in the sign-in dialog. */
  authProblem: string;
  notice: Notice;
  notify: (text: string, error?: boolean) => void;
  refresh: () => Promise<void>;
  toggleSaved: (id: string) => Promise<void>;
  saveListing: (listing: Listing, files: File[]) => Promise<void>;
  setStatus: (listing: Listing, status: Listing['status']) => Promise<void>;
  deleteListing: (id: string) => Promise<void>;
  sendInquiry: (listingId: string, message: string) => Promise<void>;
  demoSignIn: () => void;
  signOut: () => Promise<void>;
  /** The signed-in renter's saved price-drop alerts ('off' when signed out or in demo mode). */
  alerts: SavedAlert[];
  alertsStatus: AlertsStatus;
  loadAlerts: () => Promise<void>;
  saveAlert: (input: Omit<AlertInput, 'userId'>) => Promise<SavedAlert>;
  turnOffAlert: (id: string) => Promise<void>;
}
const AppContext = createContext<AppState | null>(null);

function stored<T>(key: string, fallback: T): T {
  try { const value = localStorage.getItem(key); return value ? JSON.parse(value) as T : fallback; } catch { return fallback; }
}
function persist(key: string, value: unknown) { localStorage.setItem(key, JSON.stringify(value)); }
export function errorText(error: unknown) { return error instanceof Error ? error.message : typeof error === 'object' && error && 'message' in error ? String(error.message) : 'Something went wrong. Please try again.'; }

/** Which sign-in journey is open, if any. Its own context so opening the dialog doesn't re-render the app. */
const AuthOpenContext = createContext<AuthMode | false>(false);
export function useAuthOpen() { return useContext(AuthOpenContext); }

/**
 * Opening the sign-in dialog used to change the app-wide context, which re-rendered every page and every
 * listing card before the dialog could paint. The open state now lives out here: `AppState` below is
 * memoised and only gets the (stable) setter, so opening or closing the dialog leaves it alone.
 */
export function AppProvider({ children }: { children: ReactNode }) {
  const [authOpen, setAuthMode] = useState<AuthMode | false>(false);
  return <AuthOpenContext.Provider value={authOpen}><AppState setAuthMode={setAuthMode}>{children}</AppState></AuthOpenContext.Provider>;
}

const AppState = memo(function AppState({ children, setAuthMode }: { children: ReactNode; setAuthMode: (open: AuthMode | false) => void }) {
  const [user, setUser] = useState<AppUser | null>(() => isDemo ? stored<AppUser | null>('rentcheck-user-v1', null) : null);
  const [listings, setListings] = useState<Listing[]>(() => isDemo ? stored('rentcheck-listings-v1', demoListings) : []);
  const [saved, setSaved] = useState<string[]>(() => isDemo ? stored('rentcheck-saved-v1', []) : []);
  const [inquiries, setInquiries] = useState<Inquiry[]>(() => isDemo ? stored('rentcheck-inquiries-v1', []) : []);
  const [loading, setLoading] = useState(!isDemo);
  const [loadError, setLoadError] = useState('');
  const [authProblem, setAuthProblem] = useState('');
  const setAuthOpen = useCallback((open: boolean | AuthMode) => {
    setAuthMode(open === true ? 'login' : open);
    if (!open) setAuthProblem('');
  }, [setAuthMode]);
  const [notice, setNotice] = useState<Notice>(null);
  const [alerts, setAlerts] = useState<SavedAlert[]>([]);
  const [alertsStatus, setAlertsStatus] = useState<AlertsStatus>('off');
  const alertsVersion = useRef(0);
  // Whose alerts the list holds. A save or turn-off that finishes after a sign-out or account switch
  // must not change the next account's list.
  const alertsOwner = useRef<string | null>(null);
  useLayoutEffect(() => { alertsOwner.current = user?.id ?? null; }, [user]);
  const saving = useRef(new Set<string>());
  const refreshVersion = useRef(0);
  const notify = useCallback((text: string, error = false) => setNotice({ text, error }), []);

  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timeout);
  }, [notice]);

  // Back from a sign-in that didn't work: explain it in the sign-in dialog, and take the error out of the
  // address so reloading doesn't show it again.
  useEffect(() => {
    if (!supabase || !authRedirectProblem) return;
    try { window.history.replaceState(window.history.state, '', authRedirectProblem.cleanUrl); } catch { /* keep the address */ }
    setAuthProblem(authProblemText(authRedirectProblem.problem));
    setAuthMode('login');
  }, []);

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      setUser(session?.user ?? null);
      // Signed in here or in another tab (an email link opened in a new tab): the dialog is done.
      if (event === 'SIGNED_IN' && session) { setAuthMode(false); setAuthProblem(''); }
    });
    supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      // A failed sign-in redirect is explained in the sign-in dialog instead of with the server's message.
      if (error && !authRedirectProblem) notify(error.message, true);
      setUser(data.session?.user ?? null);
    });
    return () => { active = false; subscription.unsubscribe(); };
  }, [notify]);

  const refresh = useCallback(async () => {
    if (!supabase) return;
    const version = ++refreshVersion.current;
    setLoading(true);
    setLoadError('');
    try {
      const [listingResult, savedResult, inquiryResult] = await Promise.all([
        supabase.from('rentcheck_listings').select('*').order('created_at', { ascending: false }),
        user ? supabase.from('rentcheck_favorites').select('listing_id').eq('user_id', user.id) : Promise.resolve({ data: [], error: null }),
        user ? supabase.from('rentcheck_inquiries').select('*').order('created_at', { ascending: false }) : Promise.resolve({ data: [], error: null }),
      ]);
      if (listingResult.error) throw listingResult.error;
      if (savedResult.error) throw savedResult.error;
      if (inquiryResult.error) throw inquiryResult.error;
      if (version !== refreshVersion.current) return;
      setListings((listingResult.data ?? []) as Listing[]);
      setSaved((savedResult.data ?? []).map(item => item.listing_id));
      setInquiries((inquiryResult.data ?? []) as Inquiry[]);
    } catch (error) { if (version === refreshVersion.current) setLoadError(errorText(error)); }
    finally { if (version === refreshVersion.current) setLoading(false); }
  }, [user]);
  useEffect(() => {
    if (!isDemo) { setSaved([]); setInquiries([]); setListings([]); }
    void refresh();
    return () => { refreshVersion.current += 1; };
  }, [refresh]);

  // Alerts load on their own, so a project without the alerts table still shows listings.
  const loadAlerts = useCallback(async () => {
    const version = ++alertsVersion.current;
    if (!supabase || !user) { setAlerts([]); setAlertsStatus('off'); return; }
    setAlertsStatus('loading');
    try {
      const next = await listAlerts(supabase);
      if (version === alertsVersion.current) { setAlerts(next); setAlertsStatus('ready'); }
    } catch { if (version === alertsVersion.current) setAlertsStatus('error'); }
  }, [user]);
  useEffect(() => {
    void loadAlerts();
    return () => { alertsVersion.current += 1; };
  }, [loadAlerts]);

  async function saveAlert(input: Omit<AlertInput, 'userId'>) {
    if (!supabase || !user) throw new Error('Sign in to save alerts.');
    if (!user.email || !user.email_confirmed_at) throw new Error('Alerts need a verified email address.');
    const owner = user.id;
    const alert = await storeAlert(supabase, { ...input, userId: owner });
    if (alertsOwner.current === owner) setAlerts(previous => [alert, ...previous.filter(item => item.id !== alert.id && item.listing_id !== alert.listing_id)]);
    return alert;
  }

  async function turnOffAlert(id: string) {
    if (!supabase || !user) throw new Error('Sign in to manage your alerts.');
    const owner = user.id;
    await removeAlert(supabase, id);
    if (alertsOwner.current === owner) setAlerts(previous => previous.filter(item => item.id !== id));
  }

  async function toggleSaved(id: string) {
    if (!user) { setAuthOpen(true); return; }
    if (saving.current.has(id)) return;
    saving.current.add(id);
    const exists = saved.includes(id);
    try {
      if (supabase) {
        await postEdge('marketplace', { action: 'save', id, saved: !exists }, { signedIn: true });
      }
      setSaved(previous => {
        const next = exists ? previous.filter(value => value !== id) : [...previous, id];
        if (isDemo) persist('rentcheck-saved-v1', next);
        return next;
      });
      notify(exists ? 'Removed from your saved places.' : 'Added to your saved places.');
    } catch (error) { notify(errorText(error), true); }
    finally { saving.current.delete(id); }
  }

  function updateDemoListings(next: Listing[]) {
    persist('rentcheck-listings-v1', next);
    setListings(next);
  }

  function uploadedPaths(images: string[], ownerId: string) {
    if (!supabase) return [];
    const bucketUrl = supabase.storage.from('rentcheck-photos').getPublicUrl('').data.publicUrl;
    return images.flatMap(url => {
      if (!url.startsWith(bucketUrl)) return [];
      try {
        const path = decodeURIComponent(url.slice(bucketUrl.length));
        return path.startsWith(`${ownerId}/`) ? [path] : [];
      } catch { return []; }
    });
  }

  async function removePhotos(paths: string[]) {
    if (!supabase || !paths.length) return;
    try {
      const { error } = await supabase.storage.from('rentcheck-photos').remove(paths);
      if (error) notify('Your listing was saved, but some unused photos could not be removed from storage.', true);
    } catch { notify('Your listing was saved, but some unused photos could not be removed from storage.', true); }
  }

  async function saveListing(listing: Listing, files: File[]) {
    if (!user || listing.owner_id !== user.id) throw new Error('Sign in to manage your own listing.');
    const uploaded: string[] = [];
    let sentListing = false;
    try {
      if (supabase) {
        const urls: string[] = [];
        for (const file of files) {
          const extension = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
          const path = `${user.id}/${listing.id}/${crypto.randomUUID()}.${extension}`;
          const { error } = await supabase.storage.from('rentcheck-photos').upload(path, file, { contentType: file.type });
          if (error) throw error;
          uploaded.push(path);
          urls.push(supabase.storage.from('rentcheck-photos').getPublicUrl(path).data.publicUrl);
        }
        const data = { ...listing, images: fillPending(listing.images, urls) };
        const existing = listings.some(item => item.id === listing.id);
        sentListing = true;
        const savedListing = await postEdge<Listing>('marketplace',
          { action: existing ? 'update' : 'create', id: listing.id, listing: data }, { signedIn: true });
        setListings(previous => existing
          ? previous.map(item => item.id === listing.id ? savedListing : item) : [savedListing, ...previous]);
        const removed = listings.find(item => item.id === listing.id)?.images.filter(image => !data.images.includes(image)) ?? [];
        await removePhotos(uploadedPaths(removed, user.id));
      } else {
        const urls = await Promise.all(files.map(file => new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error('Could not read the photo.'));
          reader.readAsDataURL(file);
        })));
        const data = { ...listing, images: fillPending(listing.images, urls) };
        updateDemoListings(listings.some(item => item.id === listing.id) ? listings.map(item => item.id === listing.id ? data : item) : [data, ...listings]);
      }
    } catch (error) {
      if (supabase && uploaded.length && (!sentListing || error instanceof EdgeRequestError && error.status < 500)) {
        await removePhotos(uploaded);
      }
      throw error;
    }
  }

  async function setStatus(listing: Listing, status: Listing['status']) {
    if (!user || listing.owner_id !== user.id) throw new Error('You can only update your own listings.');
    if (supabase) {
      await postEdge('marketplace', { action: 'status', id: listing.id, status }, { signedIn: true });
      setListings(previous => previous.map(item => item.id === listing.id ? { ...item, status } : item));
    } else updateDemoListings(listings.map(item => item.id === listing.id ? { ...item, status } : item));
    notify(status === 'rented' ? 'Listing marked as rented.' : 'Your listing is available again.');
  }

  async function deleteListing(id: string) {
    if (!user || !listings.some(item => item.id === id && item.owner_id === user.id)) throw new Error('You can only delete your own listings.');
    if (supabase) {
      await postEdge('marketplace', { action: 'delete', id }, { signedIn: true });
      await removePhotos(uploadedPaths(listings.find(item => item.id === id)?.images ?? [], user.id));
      setListings(previous => previous.filter(item => item.id !== id));
    } else updateDemoListings(listings.filter(item => item.id !== id));
    const nextSaved = saved.filter(value => value !== id);
    const nextInquiries = inquiries.filter(value => value.listing_id !== id);
    if (isDemo) { persist('rentcheck-saved-v1', nextSaved); persist('rentcheck-inquiries-v1', nextInquiries); }
    setSaved(nextSaved);
    setInquiries(nextInquiries);
    notify('Listing deleted.');
  }

  async function sendInquiry(listingId: string, message: string) {
    if (!user?.email) throw new Error('Sign in with an email address to contact the owner.');
    const listing = listings.find(item => item.id === listingId);
    if (!listing || listing.status !== 'published') throw new Error('This place is no longer available.');
    if (listing.owner_id === user.id) throw new Error('This is your own listing.');
    if (inquiries.some(item => item.listing_id === listingId && item.sender_id === user.id)) throw new Error('You’ve already contacted the owner about this place.');
    const data: Inquiry = { id: crypto.randomUUID(), listing_id: listingId, sender_id: user.id, sender_email: user.email, message: message.trim(), created_at: new Date().toISOString() };
    if (data.message.length < 10 || data.message.length > 2000) throw new Error('Write a message between 10 and 2,000 characters.');
    const sent = supabase
      ? await postEdge<Inquiry>('marketplace', { action: 'inquiry', id: listingId, message: data.message }, { signedIn: true })
      : data;
    if (isDemo) persist('rentcheck-inquiries-v1', [sent, ...inquiries]);
    setInquiries(previous => [sent, ...previous]);
  }

  function demoSignIn() {
    const demoUser = { id: DEMO_USER_ID, email: 'you@example.com' };
    persist('rentcheck-user-v1', demoUser);
    setUser(demoUser);
    setAuthOpen(false);
    notify('Demo account ready. Changes are saved in this browser.');
  }
  async function signOut() {
    if (supabase) {
      const { error } = await supabase.auth.signOut();
      if (error) { notify(error.message, true); return; }
    } else { localStorage.removeItem('rentcheck-user-v1'); }
    setUser(null);
    if (!isDemo) { setSaved([]); setInquiries([]); }
    notify('You’ve signed out.');
  }

  return <AppContext.Provider value={{ user, listings, saved, inquiries, loading, loadError, setAuthOpen, notice, notify, refresh, toggleSaved, saveListing, setStatus, deleteListing, sendInquiry, demoSignIn, signOut, authProblem, alerts, alertsStatus, loadAlerts, saveAlert, turnOffAlert }}>{children}</AppContext.Provider>;
});
export function useApp() {
  const context = useContext(AppContext);
  if (!context) throw new Error('AppProvider is missing.');
  return context;
}
