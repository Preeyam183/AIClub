import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { MessageCircle, Send, Sparkles } from 'lucide-react';
import type { Listing } from '../types';
import { answerQuestion, isPriceQuestion, isSpatialQuestion, SUGGESTED_QUESTIONS } from '../lib/assistant';
import { aiAssistantEnabled, askAiAssistant } from '../lib/assistantApi';
import type { ChatTurn } from '../lib/assistantApi';
import { fetchPriceEstimate } from '../lib/priceCheck';
import { isDemo } from '../lib/supabase';
import type { SceneFacts } from '../lib/sceneFacts';

type Message = ChatTurn & { id: number; source?: 'tour' | 'listing' | 'ai' };

function suggestionsFor(listing: Listing, facts: SceneFacts | null, tourAvailable: boolean) {
  if (!tourAvailable) return ['Is this a fair price?', 'Is this listing legit?', 'How much is it per person?', 'When can I move in?'];
  const rooms = facts?.rooms ?? [];
  const has = (pattern: RegExp) => rooms.length === 0 || rooms.some(r => pattern.test(r.label));
  const list = SUGGESTED_QUESTIONS.filter(q => !/bedroom/.test(q) || (listing.beds > 0 && has(/bedroom/i)));
  if (listing.beds === 0) list.unshift('How big is the main room?');
  if (rooms.some(r => /balcony/i.test(r.label))) list.push('Is the balcony big enough for a table?');
  list.push('Is this a fair price?');
  return list.slice(0, 5);
}

export function ListingAssistant({
  listing, facts, tourAvailable, tourOpen, onNeedTour, onHighlight,
}: {
  listing: Listing;
  facts: SceneFacts | null;
  tourAvailable: boolean;
  tourOpen: boolean;
  onNeedTour: () => void;
  onHighlight: (ids: string[]) => void;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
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

  async function respond(question: string, currentFacts: SceneFacts | null) {
    if (!isDemo && isPriceQuestion(question)) {
      setBusy(true);
      request.current?.abort();
      const active = new AbortController();
      request.current = active;
      try {
        const result = await fetchPriceEstimate({ price: listing.price, basis: 'per_unit',
          bedrooms: listing.beds, area: listing.neighborhood }, active.signal);
        if (!active.signal.aborted) add({ role: 'assistant', source: 'listing', text: result
          ? `This listing asks $${Math.round(result.pricePerBed).toLocaleString('en-US')} per bed. The median is $${Math.round(result.median).toLocaleString('en-US')} per bed across ${result.count} comparable listings.`
          : 'There are too few eligible comparable listings to check the price.' });
      } catch {
        if (!active.signal.aborted) add({ role: 'assistant', source: 'listing', text: 'The price check is unavailable right now.' });
      } finally {
        if (!active.signal.aborted) setBusy(false);
      }
      return;
    }
    const reply = answerQuestion(question, { listing, facts: currentFacts, tourAvailable, useSnapshot: isDemo });
    if (reply.kind === 'answer' || !aiAssistantEnabled) {
      add({ role: 'assistant', text: reply.text, source: reply.highlight.length ? 'tour' : 'listing' });
      onHighlight(reply.highlight);
      return;
    }
    setBusy(true);
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const ai = await askAiAssistant(question, listing.id, controller.signal);
      if (controller.signal.aborted) return;
      add({ role: 'assistant', text: ai.text || reply.text, source: 'ai' });
      onHighlight(ai.highlight);
    } catch {
      if (!controller.signal.aborted) add({ role: 'assistant', text: reply.text, source: 'listing' });
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  // A spatial question asked before the tour was open gets answered once its measurements arrive.
  useEffect(() => {
    if (pending && facts) {
      const question = pending;
      setPending(null);
      setBusy(false);
      void respond(question, facts);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facts, pending]);

  function ask(question: string) {
    const text = question.trim();
    if (!text || busy) return;
    add({ role: 'user', text });
    setDraft('');
    if (!facts && tourAvailable && isSpatialQuestion(text)) {
      setPending(text);
      setBusy(true);
      if (!tourOpen) onNeedTour();
      return;
    }
    void respond(text, facts);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    ask(draft);
  }

  const suggestions = suggestionsFor(listing, facts, tourAvailable);
  return <section className="assistant" aria-labelledby={headingId}>
    <div className="assistant-heading">
      <span className="assistant-icon" aria-hidden="true"><Sparkles size={16} /></span>
      <div>
        <h3 id={headingId}>Ask about this place</h3>
        <p>{tourAvailable ? 'Room sizes, furniture, what fits, fair price and the listing details. Answers light up in the 3D tour.' : 'Fair price, how reliable the source is, rent per person and other listing details.'}</p>
      </div>
    </div>

    <ol className="assistant-log" ref={log} aria-live="polite" aria-label="Conversation">
      {messages.length === 0 && <li className="assistant-empty">
        <MessageCircle size={18} aria-hidden="true" />
        <span>Try a question below, or type your own.</span>
      </li>}
      {messages.map(message => <li key={message.id} className={`assistant-message from-${message.role}`}>
        <span className="sr-only">{message.role === 'user' ? 'You:' : 'Assistant:'}</span>
        <p>{message.text}</p>
        {message.source === 'tour' && <small>Measured from the 3D tour</small>}
        {message.source === 'ai' && <small>AI answer · check details with the owner</small>}
      </li>)}
      {busy && <li className="assistant-message from-assistant pending" role="status">
        <p>{pending ? 'Opening the 3D tour to measure…' : 'Thinking…'}</p>
      </li>}
    </ol>

    <div className="assistant-suggestions" role="group" aria-label="Suggested questions">
      {suggestions.map(question => <button key={question} type="button" disabled={busy} onClick={() => ask(question)}>{question}</button>)}
    </div>

    <form className="assistant-form" onSubmit={submit}>
      <label className="sr-only" htmlFor={inputId}>Your question</label>
      <input id={inputId} value={draft} maxLength={300} autoComplete="off"
        placeholder={!tourAvailable ? 'Is this a fair price?' : listing.beds === 0 ? 'How big is the main room?' : 'Is the living room bigger than the bedroom?'} onChange={event => setDraft(event.target.value)} />
      <button className="button primary" disabled={busy || !draft.trim()} aria-label="Ask"><Send size={16} /></button>
    </form>
    <p className="assistant-note">{tourAvailable ? 'Sizes come from the tour model, so treat them as estimates and measure before you buy furniture.' : 'Price checks compare against Tier 1–3 listings we’ve collected. They’re estimates, not advice.'}</p>
  </section>;
}
