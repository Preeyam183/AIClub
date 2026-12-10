import { EdgeRequestError, postEdge } from './edge';
import type { SceneFacts } from './sceneFacts';

export type ChatTurn = { role: 'user' | 'assistant'; text: string };

type AssistantTarget = { listingId: string } | { sampleTour: true };

export async function askAiAssistant(question: string, target: AssistantTarget, facts: SceneFacts | null, signal: AbortSignal) {
  const tour = facts?.scale === 'metric' ? {
    rooms: facts.rooms.slice(0, 20).map(({ id, label, width, length, area }) => ({ id, label, width, length, area })),
    objects: facts.objects.slice(0, 30).map(({ id, label, roomId, width, depth, height }) => ({ id, label, roomId, width, depth, height })),
  } : undefined;
  const response = await postEdge<{ text?: unknown; highlight?: unknown }>(
    'assistant', { question, ...target, tour }, { signedIn: true, signal },
  );
  if (typeof response?.text !== 'string' || !response.text.trim() || response.text.length > 2000) {
    throw new EdgeRequestError(502, 'assistant_unavailable');
  }
  const ids = new Set([...tour?.rooms ?? [], ...tour?.objects ?? []].map(({ id }) => id));
  return {
    text: response.text.trim(),
    highlight: Array.isArray(response.highlight)
      ? response.highlight.filter((id): id is string => typeof id === 'string' && ids.has(id))
      : [],
  };
}
