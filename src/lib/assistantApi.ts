import type { Listing } from '../types';
import type { SceneFacts } from './sceneFacts';

/**
 * Optional AI fallback for "Ask about this place" (services/assistant).
 * Only questions the built-in answers can't handle are sent. The request carries the public
 * listing fields and the tour's measurements, never account details.
 */
const origin = String(import.meta.env.VITE_ASSISTANT_API_ORIGIN || '').replace(/\/+$/, '');
export const aiAssistantEnabled = Boolean(origin);

export type ChatTurn = { role: 'user' | 'assistant'; text: string };

export async function askAiAssistant(input: {
  question: string; listing: Listing; facts: SceneFacts | null; history: ChatTurn[]; signal?: AbortSignal;
}): Promise<{ text: string; highlight: string[] }> {
  const { listing } = input;
  const response = await fetch(`${origin}/api/v1/assistant`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: input.signal,
    body: JSON.stringify({
      question: input.question,
      history: input.history.slice(-6),
      facts: input.facts,
      listing: {
        id: listing.id, title: listing.title, description: listing.description, address: listing.address,
        city: listing.city, state: listing.state, neighborhood: listing.neighborhood, price: listing.price,
        beds: listing.beds, baths: listing.baths, sqft: listing.sqft, listing_type: listing.listing_type,
        available_from: listing.available_from, available_to: listing.available_to, amenities: listing.amenities,
      },
    }),
  });
  if (!response.ok) throw new Error('The assistant service is unavailable right now.');
  const data = await response.json();
  return { text: String(data.text || ''), highlight: Array.isArray(data.highlight) ? data.highlight.map(String) : [] };
}
