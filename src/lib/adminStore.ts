import { useSyncExternalStore } from 'react';

/**
 * Admin decisions about listings: hide or approve, attach a photo, override a source tier, add a note.
 * Stored in this browser for the demo. To share them across admins, move this into a Supabase table
 * that only admins can write (row-level security on an admin role).
 */
export type AdminEntry = { status?: 'approved' | 'hidden'; photo?: string; tier?: number; note?: string; updated?: string };
export type AdminState = Record<string, AdminEntry>;

const KEY = 'rentcheck-admin-v1';
const listeners = new Set<() => void>();
let cache: AdminState | null = null;

function read(): AdminState {
  if (cache) return cache;
  try { cache = JSON.parse(localStorage.getItem(KEY) || '{}') as AdminState; } catch { cache = {}; }
  return cache!;
}

export function adminUpdate(key: string, change: Partial<AdminEntry> | null) {
  const next = { ...read() };
  if (change === null) delete next[key];
  else next[key] = { ...next[key], ...change, updated: new Date().toISOString() };
  cache = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage blocked */ }
  listeners.forEach(listener => listener());
}

const EMPTY: AdminState = {};
export function useAdmin(): AdminState {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); },
    () => typeof localStorage === 'undefined' ? EMPTY : read(), () => EMPTY);
}

/** Admins are listed in VITE_ADMIN_EMAILS (comma separated). In demo mode everyone can open the portal. */
export function isAdmin(email: string | null | undefined, demo: boolean) {
  if (demo) return true;
  const list = String(import.meta.env.VITE_ADMIN_EMAILS ?? '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean);
  return Boolean(email && list.includes(email.toLowerCase()));
}
