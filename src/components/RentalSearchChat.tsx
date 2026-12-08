import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Bell, Search, Send, X } from 'lucide-react';
import type { Listing } from '../types';
import { matchSummary, priceLabel } from '../lib/rentalSearch';
import { ALERT_SAVED, alertCondition } from '../lib/priceAlerts';
import type { AlertAccount, AlertPreview, ListingsStatus } from '../lib/priceAlerts';
import { ChatSession } from '../lib/chatSession';
import type { AlertSaveState } from '../lib/chatSession';
import type { SearchInterpreter } from '../lib/searchInterpreter';
import { rentalSearchInterpreter } from '../lib/rentalSearchApi';

export type { AlertSaveState };

export const GREETING = 'Hi! What kind of place are you looking for?';
// Each of these returns listings from the bundled data (checked in rentalSearch.test.ts).
export const EXAMPLES = ['Two bedrooms near College Ave up to $1,200 per bed', 'Studio near College Ave under $1,500', 'A room near College Ave under $900'];

function previewStatusLine(preview: AlertPreview, save: AlertSaveState) {
  if (save.status === 'saved') return ALERT_SAVED;
  if (preview.saving === 'off') return 'Not set: saving alerts isn’t connected yet.';
  if (preview.saving === 'market') return 'Not set: alerts for listings from other sites stay in preview until their prices refresh from the source.';
  if (!preview.email) return 'Not saved yet. Sign in with your verified email to save it.';
  if (save.status === 'error') return save.error ?? 'Couldn’t save the alert. Please try again.';
  return save.status === 'saving' ? 'Saving…' : 'Not saved yet.';
}

/**
 * A price-drop alert. It stays a preview until the renter saves it (places posted on RentCheck, with
 * a verified email) and says it's saved only after a successful save.
 */
export function AlertPreviewCard({ preview, onSignIn, save = { status: 'idle' }, onSave }: {
  preview: AlertPreview; onSignIn?: () => void; save?: AlertSaveState; onSave?: () => void;
}) {
  const saved = save.status === 'saved';
  const canSave = preview.saving === 'saveable' && Boolean(preview.email) && Boolean(onSave) && !saved;
  return <section className={`alert-preview${saved ? ' is-saved' : ''}`} aria-label={saved ? 'Saved price-drop alert' : 'Price-drop alert preview'}>
    <p className="alert-preview-label"><Bell size={13} aria-hidden="true" />{`Price-drop alert · ${saved ? 'Saved' : 'Preview'}`}</p>
    <Link to={`/listings/${preview.listing.id}`}>{preview.listing.title}</Link>
    <dl>
      <div><dt>Listed now</dt><dd>{priceLabel(preview.price)}</dd></div>
      <div><dt>Email when</dt><dd>{alertCondition(preview)}</dd></div>
      <div><dt>Send to</dt><dd>{preview.email ?? 'Your verified email, after you sign in'}</dd></div>
    </dl>
    <p className={`alert-preview-status${save.status === 'error' ? ' is-error' : ''}`} role={save.status === 'error' ? 'alert' : 'status'}>{previewStatusLine(preview, save)}</p>
    {canSave && <button type="button" className="button primary alert-preview-save" disabled={save.status === 'saving'} onClick={onSave}>
      {save.status === 'saving' ? 'Saving…' : save.status === 'error' ? 'Try again' : 'Save alert'}
    </button>}
    {saved && <Link className="alert-preview-manage" to="/saved#price-alerts">See or turn off your alerts</Link>}
    {!preview.email && preview.saving !== 'market' && onSignIn && <button type="button" className="button secondary alert-preview-sign-in" onClick={onSignIn}>Sign in</button>}
  </section>;
}

/**
 * Chat that turns a renter's description into links to matching listings. The conversation lives in
 * a ChatSession: pass one to keep it beyond this component (the Ask RentCheck bubble does), or let
 * the chat make its own.
 */
export function RentalSearchChat({ listings, listingsStatus = 'ready', interpret = rentalSearchInterpreter, headingId, onClose, accountId = null, account = null, onSignIn, onAlertRestored, onSaveAlert, session }: {
  listings: Listing[]; listingsStatus?: ListingsStatus; interpret?: SearchInterpreter; headingId: string; onClose?: () => void;
  accountId?: string | null; account?: AlertAccount | null; onSignIn?: () => void;
  /** Called when a signed-in renter's alert preview is brought back, so the bubble can open to show it. */
  onAlertRestored?: () => void;
  /** Saves an alert from a preview. Without it (demo mode), every alert stays a preview. */
  onSaveAlert?: (preview: AlertPreview) => Promise<unknown>;
  /** A conversation kept by the caller, which also keeps it up to date with the account. */
  session?: ChatSession;
}) {
  const [own] = useState(() => session ? null : new ChatSession({ listings, listingsStatus, accountId, account, interpret, onSaveAlert }));
  const chat = session ?? own!;
  // Before paint, so a different account never sees the last one's conversation, even for a frame.
  useLayoutEffect(() => { own?.update({ listings, listingsStatus, accountId, account, interpret, onSaveAlert }); });
  const { messages, busy, saves, generation } = useSyncExternalStore(chat.subscribe, chat.getView, chat.getView);
  const [draft, setDraft] = useState('');
  const log = useRef<HTMLOListElement>(null);
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);

  // A wiped conversation also drops anything typed but not sent.
  useEffect(() => { setDraft(''); }, [generation]);
  // Keep the latest message from the renter at the top of the log so the reply reads right below it.
  useEffect(() => {
    const list = log.current;
    const asked = list?.querySelectorAll<HTMLElement>('.from-user');
    const latest = asked?.[asked.length - 1];
    if (list && latest) list.scrollTop = latest.offsetTop - 4;
  }, [messages, busy]);

  // An alert waiting for the renter's email is finished as soon as they sign in with a verified one:
  // from this conversation, or from the short-lived draft kept while they followed an email link.
  // Signing in reloads the listings, so this runs again when they arrive.
  useEffect(() => {
    if (chat.recover()) onAlertRestored?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat, accountId, account?.email, account?.emailVerified, listings, listingsStatus]);

  const send = (text: string) => { void chat.send(text); setDraft(''); };

  // Quick-reply buttons disappear once used, so put focus back in the input instead of losing it.
  // On touch screens, leave it: focusing would pop up the keyboard over the answer.
  function quickReply(option: string) {
    send(option);
    if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: fine)').matches) input.current?.focus();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (draft.trim() && !busy) send(draft);
  }

  const latest = messages[messages.length - 1];
  const quickReplies = latest?.reply?.kind === 'question' ? latest.reply.options : messages.length === 0 ? EXAMPLES : [];
  return <div className="assistant search-chat">
    <div className="assistant-heading">
      <span className="assistant-icon" aria-hidden="true"><Search size={16} /></span>
      <div>
        <h2 id={headingId}>Ask RentCheck</h2>
        <p>Area, bedrooms and budget. You’ll get links to matching listings.</p>
      </div>
      {onClose && <button type="button" className="icon-button search-chat-close" aria-label="Close Ask RentCheck" onClick={onClose}><X size={18} /></button>}
    </div>

    <ol className="assistant-log" ref={log} aria-live="polite" aria-label="Rental search conversation">
      <li className="assistant-message from-assistant">
        <span className="sr-only">RentCheck:</span>
        <p>{GREETING}</p>
      </li>
      {messages.map(message => <li key={message.id} className={`assistant-message from-${message.role}`}>
        <span className="sr-only">{message.role === 'user' ? 'You:' : 'RentCheck:'}</span>
        <p>{message.text}</p>
        {message.reply?.kind === 'results' && message.reply.matches.length > 0 && <ul className="search-chat-results">
          {message.reply.matches.map(({ listing, price }) => <li key={listing.id}>
            <Link to={`/listings/${listing.id}`}>{listing.title}</Link>
            <span>{matchSummary(listing)}</span>
            <strong className={price.starting ? 'is-starting' : undefined}>{priceLabel(price)}</strong>
          </li>)}
        </ul>}
        {message.reply?.kind === 'alert-preview' && <AlertPreviewCard preview={message.reply.preview} onSignIn={onSignIn} save={saves[message.id]} onSave={() => void chat.save(message.id)} />}
      </li>)}
      {busy && <li className="assistant-message from-assistant pending" role="status"><p>Searching…</p></li>}
    </ol>

    {quickReplies.length > 0 && <div className="assistant-suggestions" role="group" aria-label={latest?.reply?.kind === 'question' ? 'Answers' : 'Example searches'}>
      {quickReplies.map(option => <button key={option} type="button" disabled={busy} onClick={() => quickReply(option)}>{option}</button>)}
    </div>}

    <form className="assistant-form" onSubmit={submit}>
      <label className="sr-only" htmlFor={inputId}>Describe your search</label>
      <input ref={input} id={inputId} value={draft} maxLength={300} autoComplete="off" placeholder="Area, bedrooms, budget…" onChange={event => setDraft(event.target.value)} />
      <button className="button primary" disabled={busy || !draft.trim()} aria-label="Search"><Send size={16} /></button>
    </form>
    <p className="assistant-note">Searches the listings on RentCheck. Confirm prices with the landlord before applying.</p>
  </div>;
}
