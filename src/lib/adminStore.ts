import { useEffect, useState, useSyncExternalStore } from 'react';
import { supabase } from './supabase';

/**
 * Admin decisions about listings: hide or approve, attach a photo, override a source tier, add a note.
 * With Supabase connected they live in rentcheck_admin_reviews (everyone reads, only admins write,
 * enforced by row-level security). In demo mode they are saved in this browser.
 */
export type AdminEntry = { status?: 'approved' | 'hidden'; photo?: string; tier?: number; note?: string; updated?: string };
export type AdminState = Record<string, AdminEntry>;

const KEY = 'rentcheck-admin-v1';
const listeners = new Set<() => void>();
let cache: AdminState | null = null;
let loaded = false;
const emit = () => listeners.forEach(listener => listener());

type ReviewRow = { listing_key: string; status: 'approved' | 'hidden' | null; photo_url: string | null; tier: number | null; note: string | null; updated_at: string };
const fromRow = (row: ReviewRow): AdminEntry => ({ status: row.status ?? undefined, photo: row.photo_url ?? undefined, tier: row.tier ?? undefined, note: row.note ?? undefined, updated: row.updated_at });

function read(): AdminState {
  if (cache) return cache;
  if (supabase) {
    cache = {};
    if (!loaded) {
      loaded = true;
      void supabase.from('rentcheck_admin_reviews').select('*').then(({ data }) => {
        if (!data) return;
        cache = Object.fromEntries((data as ReviewRow[]).map(row => [row.listing_key, fromRow(row)]));
        emit();
      });
    }
    return cache;
  }
  try { cache = JSON.parse(localStorage.getItem(KEY) || '{}') as AdminState; } catch { cache = {}; }
  return cache!;
}

/** Saves a decision. With Supabase this throws if the database refuses it (not an admin). */
export async function adminUpdate(key: string, change: Partial<AdminEntry> | null) {
  const previous = read();
  const next = { ...previous };
  if (change === null) delete next[key];
  else next[key] = { ...next[key], ...change, updated: new Date().toISOString() };
  cache = next;
  emit();
  if (supabase) {
    const entry = next[key];
    const result = change === null || (entry && !entry.status && !entry.photo && !entry.tier && !entry.note)
      ? await supabase.from('rentcheck_admin_reviews').delete().eq('listing_key', key)
      : await supabase.from('rentcheck_admin_reviews').upsert({ listing_key: key, status: entry.status ?? null, photo_url: entry.photo ?? null, tier: entry.tier ?? null, note: entry.note ?? null, updated_at: new Date().toISOString() });
    if (result.error) { cache = previous; emit(); throw new Error('Only admins can change listings. Ask the project owner to add your account.'); }
    return;
  }
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage blocked */ }
}

const EMPTY: AdminState = {};
export function useAdmin(): AdminState {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); },
    () => typeof localStorage === 'undefined' && !supabase ? EMPTY : read(), () => EMPTY);
}

/**
 * Whether the signed-in user is an admin. Demo mode: everyone (decisions stay in this browser).
 * Supabase: asks the database (rentcheck_is_admin), which is the same check its write rules use.
 */
export function useIsAdmin(userId: string | null | undefined, demo: boolean) {
  const [admin, setAdmin] = useState(demo);
  useEffect(() => {
    if (demo) { setAdmin(true); return; }
    if (!supabase || !userId) { setAdmin(false); return; }
    let active = true;
    void supabase.rpc('rentcheck_is_admin').then(({ data, error }) => { if (active) setAdmin(!error && data === true); });
    return () => { active = false; };
  }, [userId, demo]);
  return admin;
}
