import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { MessageCircle, Send, Sparkles } from 'lucide-react';
import type { Listing } from '../types';
import { askAiAssistant } from '../lib/assistantApi';
import type { ChatTurn } from '../lib/assistantApi';
import { useApp } from '../context/AppContext';
import { EdgeRequestError } from '../lib/edge';
import { isDemo } from '../lib/supabase';
import type { SceneFacts } from '../lib/sceneFacts';

type Message = ChatTurn & { id: number; source?: 'ai' };

const SUGGESTED_QUESTIONS = [
  'How much bigger is the living room than the bedroom?',
  'How long is the couch?',
  'Will a queen bed fit in the bedroom?',
  'Which room is the biggest?',
];

function suggestionsFor(listing: Listing, facts: SceneFacts | null, tourAvailable: boolean, sampleTour: boolean) {
  if (!tourAvailable) return ['Is this a fair price?', 'Is this listing legit?', 'How much is it per person?', 'When can I move in?'];
  const rooms = facts?.rooms ?? [];
  const has = (pattern: RegExp) => rooms.length === 0 || rooms.some(r => pattern.test(r.label));
  const list = SUGGESTED_QUESTIONS.filter(q => !/bedroom/.test(q) || (listing.beds > 0 && has(/bedroom/i)));
  if (listing.beds === 0) list.unshift('How big is the main room?');
  if (rooms.some(r => /balcony/i.test(r.label))) list.push('Is the balcony big enough for a table?');
  if (!sampleTour) list.push('Is this a fair price?');
  return list.slice(0, 5);
}

export function ListingAssistant({
  listing, facts, tourAvailable, sampleTour, onHighlight,
}: {
  listing: Listing;
  facts: SceneFacts | null;
  tourAvailable: boolean;
  sampleTour: boolean;
  onHighlight: (ids: string[]) => void;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const { user, setAuthOpen } = useApp();
  const publishedListing = listing.status === 'published' && /^[a-f0-9-]{36}$/i.test(listing.id);
  const chatAvailable = !isDemo && (sampleTour ? tourAvailable : publishedListing);
  const waitingForTour = sampleTour && facts?.scale !== 'metric';
  const canChat = chatAvailable && Boolean(user) && !waitingForTour;
  const nextId = useRef(1);
  const log = useRef<HTMLOListElement>(null);
  const request = useRef<AbortController | null>(null);
  const inputId = useId();
  const headingId = useId();

  useEffect(() => () => request.current?.abort(), []);
  // Keep the latest question at the top of the log so its answer reads right below it.
  useEffect(() => {
    const list = log.current;
    const questions = list?.querySelectorAll<HTMLElement>('.from-user');
    const latest = questions?.[questions.length - 1];
    if (list && latest) list.scrollTop = latest.offsetTop - 4;
  }, [messages, busy]);

  const add = (message: Omit<Message, 'id'>) => setMessages(list => [...list, { ...message, id: nextId.current++ }]);

  async function ask(question: string) {
    const text = question.trim();
    if (!text || busy || !canChat) return;
    add({ role: 'user', text });
    setDraft('');
    setBusy(true);
    onHighlight([]);
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const target = sampleTour ? { sampleTour: true } as const : { listingId: listing.id };
      const ai = await askAiAssistant(text, target, facts, controller.signal);
      if (controller.signal.aborted) return;
      add({ role: 'assistant', text: ai.text, source: 'ai' });
      onHighlight(ai.highlight);
    } catch (error) {
      if (!controller.signal.aborted) add({ role: 'assistant', text: error instanceof EdgeRequestError
        ? error.message : 'Gemini is unavailable right now. Try again in a moment.' });
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    ask(draft);
  }

  const suggestions = suggestionsFor(listing, facts, tourAvailable, sampleTour);
  return <section className="assistant" aria-labelledby={headingId}>
    <div className="assistant-heading">
      <span className="assistant-icon" aria-hidden="true"><Sparkles size={16} /></span>
      <div>
        <h3 id={headingId}>Ask about this place</h3>
        <p>{sampleTour ? 'Ask about the sample rooms and furniture. Answers can highlight parts of the model.' : tourAvailable ? 'Room sizes, furniture, what fits, fair price and the listing details. Answers light up in the 3D tour.' : 'Fair price, how reliable the source is, rent per person and other listing details.'}</p>
      </div>
    </div>

    <ol className="assistant-log" ref={log} aria-live="polite" aria-label="Conversation">
      {canChat && messages.length === 0 && <li className="assistant-empty">
        <MessageCircle size={18} aria-hidden="true" />
        <span>Try a question below, or type your own.</span>
      </li>}
      {messages.map(message => <li key={message.id} className={`assistant-message from-${message.role}`}>
        <span className="sr-only">{message.role === 'user' ? 'You:' : 'Assistant:'}</span>
        <p>{message.text}</p>
        {message.source === 'ai' && <small>{sampleTour ? 'AI answer · illustrative model' : 'AI answer · check details with the owner'}</small>}
      </li>)}
      {busy && <li className="assistant-message from-assistant pending" role="status">
        <p>Thinking…</p>
      </li>}
    </ol>

    {chatAvailable && !user && <button type="button" className="button secondary" onClick={() => setAuthOpen(true)}>Sign in to chat with Gemini</button>}
    {!chatAvailable && <p className="assistant-note">{sampleTour
      ? tourAvailable ? 'Gemini chat is available in the connected RentCheck app.' : 'The sample tour is currently unavailable.'
      : 'Gemini chat is available on published RentCheck listings in the connected app.'}</p>}
    {chatAvailable && user && waitingForTour && <p className="assistant-note">Open the sample tour and wait for it to load before asking a question.</p>}
    {canChat && <>
      <div className="assistant-suggestions" role="group" aria-label="Suggested questions">
        {suggestions.map(question => <button key={question} type="button" disabled={busy} onClick={() => ask(question)}>{question}</button>)}
      </div>

      <form className="assistant-form" onSubmit={submit}>
        <label className="sr-only" htmlFor={inputId}>Your question</label>
        <input id={inputId} value={draft} maxLength={300} autoComplete="off"
          placeholder={!tourAvailable ? 'Is this a fair price?' : listing.beds === 0 ? 'How big is the main room?' : 'Is the living room bigger than the bedroom?'} onChange={event => setDraft(event.target.value)} />
        <button className="button primary" disabled={busy || !draft.trim()} aria-label="Ask"><Send size={16} /></button>
      </form>
    </>}
    <p className="assistant-note">{sampleTour ? 'These measurements describe the sample model.' : tourAvailable ? 'Sizes come from the tour model, so treat them as estimates and measure before you buy furniture.' : 'Price checks compare against Tier 1–3 listings we’ve collected. They’re estimates, not advice.'}</p>
  </section>;
}
