import { edgeOrigin, postEdge } from './edge';

export const aiAssistantEnabled = Boolean(edgeOrigin) && import.meta.env.VITE_ASSISTANT_ENABLED === 'true';
export type ChatTurn = { role: 'user' | 'assistant'; text: string };

export async function askAiAssistant(question: string, listingId: string, signal: AbortSignal) {
  return postEdge<{ text: string; highlight: string[] }>('assistant', { question, listingId }, { signedIn: true, signal });
}
