import type { SupabaseClient } from '@supabase/supabase-js';
import type { Listing } from '../types';
import type { RentBasis } from './rentalSearch';

/**
 * Saved price-drop alerts (table rentcheck_price_alerts). Only places posted directly on RentCheck
 * can be saved; bundled market listings stay previews until their prices refresh from the source.
 * Row-level security limits every read, save and delete to the signed-in renter's own alerts.
 * Nothing here sends email.
 */
export const ALERTS_TABLE = 'rentcheck_price_alerts';
const COLUMNS = 'id,listing_id,basis,threshold,created_at';

export interface SavedAlert { id: string; listing_id: string; basis: RentBasis; threshold: number; created_at: string }
/** What a save writes: the renter's account ID, the listing ID, the price basis and the threshold. */
export interface AlertInput { userId: string; listingId: string; basis: RentBasis; threshold: number }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A published place posted on RentCheck itself (bundled market listings have a `source` and text IDs). */
export const isPostedListing = (listing: Listing) => !listing.source && UUID.test(listing.id) && listing.status === 'published';

/**
 * Saves or replaces the renter's alert for a listing. The table allows one alert per renter and
 * listing, and this is an upsert on that pair, so retrying after a failure (even one where the first
 * request actually reached the database) never creates a second alert.
 */
export async function saveAlert(client: SupabaseClient, input: AlertInput): Promise<SavedAlert> {
  if (!Number.isInteger(input.threshold) || input.threshold < 1 || input.threshold > 100000) throw new Error('That alert price isn’t valid.');
  const row = { user_id: input.userId, listing_id: input.listingId, basis: input.basis, threshold: input.threshold };
  const { data, error } = await client.from(ALERTS_TABLE).upsert(row, { onConflict: 'user_id,listing_id' }).select(COLUMNS).single();
  if (error) throw error;
  return data as SavedAlert;
}

export async function listAlerts(client: SupabaseClient): Promise<SavedAlert[]> {
  const { data, error } = await client.from(ALERTS_TABLE).select(COLUMNS).order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []) as SavedAlert[];
}

/** Turns an alert off by deleting it. Turning off one that's already gone counts as done. */
export async function turnOffAlert(client: SupabaseClient, id: string): Promise<void> {
  const { error } = await client.from(ALERTS_TABLE).delete().eq('id', id).select('id');
  if (error) throw error;
}

/** A renter-facing reason a save failed. Database details stay out of the message. */
export function alertSaveErrorText(error: unknown): string {
  const code = typeof error === 'object' && error && 'code' in error ? String((error as { code: unknown }).code) : '';
  const message = error instanceof Error ? error.message : typeof error === 'object' && error && 'message' in error ? String((error as { message: unknown }).message) : '';
  if (code === '42501' || /row-level security|permission denied/i.test(message)) {
    return 'RentCheck couldn’t save this alert. The place may have been taken down or its price may have changed. Refresh the page and try again.';
  }
  if (error instanceof TypeError || /fetch|network|timeout/i.test(message)) return 'Couldn’t reach RentCheck. Check your connection and try again.';
  return 'Couldn’t save the alert. Please try again.';
}
