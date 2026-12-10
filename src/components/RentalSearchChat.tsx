import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Bell, Search, Send, X } from 'lucide-react';
import type { Listing } from '../types';
import { sourceLink } from '../lib/catalog';
import { listingName, matchSummary, priceLabel } from '../lib/rentalSearch';
import { ALERT_NO_EMAIL, alertCondition, alertSavedText } from '../lib/priceAlerts';
import type { AlertAccount, AlertPreview, ListingsStatus } from '../lib/priceAlerts';
import type { AlertSaveState, ChatSession } from '../lib/chatSession';

export const GREETING = 'Hi! What kind of place are you looking for?';
// Each of these returns listings from the bundled data (checked in rentalSearch.test.ts).
export const EXAMPLES = ['Two bedrooms near College Ave up to $1,200 per bed', 'Studio near College Ave under $1,500', 'A room near College Ave under $900'];

/** `byAddress`: name a place posted on RentCheck by its street address, not a generic title like "2 bedroom apartment". */
function SearchListingLink({ listing, byAddress = false }: { listing: Listing; byAddress?: boolean }) {
  const name = byAddress ? listingName(listing) || listing.title : listing.title;
  if (!listing.source) return <Link to={`/listings/${listing.id}`}>{name}</Link>;
  const href = sourceLink(listing.source.url);
  return href ? <a href={href} target="_blank" rel="noopener noreferrer">{name}</a> : <span>{name}</span>;
}

function previewStatusLine(preview: AlertPreview, save: AlertSaveState) {
  if (save.status === 'saved') return alertSavedText(preview.emails);
  if (preview.saving === 'off') return 'Not set: saving alerts isn’t connected yet.';
  if (preview.saving === 'market') return 'Not set: alerts for listings from other sites stay in preview until their prices refresh from the source.';
  if (!preview.email) return 'Not saved yet. Confirm your email to save it.';
  if (save.status === 'error') return save.error ?? 'Couldn’t save the alert. Please try again.';
  if (save.status === 'saving') return 'Saving…';
  return preview.emails ? 'Not saved yet.' : `Not saved yet. ${ALERT_NO_EMAIL}`;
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
    <SearchListingLink listing={preview.listing} byAddress />
    <dl>
      <div><dt>Listed now</dt><dd>{priceLabel(preview.price)}</dd></div>
      <div><dt>{preview.emails ? 'Email when' : 'Alert when'}</dt><dd>{alertCondition(preview)}</dd></div>
      {preview.emails
        ? <div><dt>Send to</dt><dd>{preview.email ?? 'Your verified email, after you sign in'}</dd></div>
        : <div><dt>Email</dt><dd>{`Not sent: email delivery isn’t switched on yet${preview.email ? ` (your verified address: ${preview.email})` : ''}`}</dd></div>}
    </dl>
    <p className={`alert-preview-status${save.status === 'error' ? ' is-error' : ''}`} role={save.status === 'error' ? 'alert' : 'status'}>{previewStatusLine(preview, save)}</p>
    {canSave && <button type="button" className="button primary alert-preview-save" disabled={save.status === 'saving'} onClick={onSave}>
      {save.status === 'saving' ? 'Saving…' : save.status === 'error' ? 'Try again' : 'Save alert'}
    </button>}
    {saved && <Link className="alert-preview-manage" to="/saved#price-alerts">See or turn off your alerts</Link>}
    {!preview.email && preview.saving !== 'market' && onSignIn && <button type="button" className="button secondary alert-preview-sign-in" onClick={onSignIn}>Sign in or sign up</button>}
  </section>;
}

/**
 * Chat that turns a renter's description into links to matching listings. The conversation lives in
 * `session`, which the caller keeps up to date with the account and listings.
 */
export function RentalSearchChat({ session: chat, listings, listingsStatus = 'ready', headingId, onClose, accountId = null, account = null, onSignIn, onAlertRestored, access = 'ready', onLogIn }: {
  session: ChatSession; listings: Listing[]; listingsStatus?: ListingsStatus; headingId: string; onClose?: () => void;
  accountId?: string | null; account?: AlertAccount | null; onSignIn?: () => void;
  /** Called when a signed-in renter's alert preview is brought back, so the bubble can open to show it. */
  onAlertRestored?: () => void;
  /** 'ready': Gemini reads searches. 'sign-in' (guests) and 'demo': the built-in rules do. */
  access?: 'ready' | 'demo' | 'sign-in';
  onLogIn?: () => void;
}) {
  const { messages, busy, saves, generation } = useSyncExternalStore(chat.subscribe, chat.getView, chat.getView);
  const claimVersion = useSyncExternalStore(chat.subscribe, chat.getClaimVersion, chat.getClaimVersion);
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

  // An alert waiting for the renter's email is finished once they sign in with a verified one and the
  // draft is shown to be theirs: from this conversation, or from the short-lived draft kept while they
  // followed an email link. Signing in reloads the listings, so this runs again when they arrive.
  useEffect(() => {
    if (chat.recover()) onAlertRestored?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat, accountId, account?.email, account?.emailVerified, listings, listingsStatus, claimVersion]);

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
        <p>Search by area, bedrooms and budget, or ask about a listing, posting a place or your account.</p>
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
            <SearchListingLink listing={listing} />
            <span>{matchSummary(listing)}</span>
            <strong className={price.starting ? 'is-starting' : undefined}>{priceLabel(price)}</strong>
          </li>)}
        </ul>}
        {message.reply?.kind === 'answer' && (message.reply.listing || message.reply.links.length > 0) && <ul className="search-chat-links">
          {message.reply.listing && <li><SearchListingLink listing={message.reply.listing} /></li>}
          {message.reply.links.map(link => <li key={link.to}><Link to={link.to}>{link.label}</Link></li>)}
        </ul>}
        {message.reply?.kind === 'alert-preview' && <AlertPreviewCard preview={message.reply.preview} onSignIn={onSignIn} save={saves[message.id]} onSave={() => void chat.save(message.id)} />}
      </li>)}
      {busy && <li className="assistant-message from-assistant pending" role="status"><p>Searching…</p></li>}
    </ol>

    {access === 'sign-in' && <p className="assistant-note search-chat-access">Searching with built-in rules. <button type="button" className="text-button" onClick={onLogIn ?? onSignIn}>Log in</button> to search with Gemini.</p>}
    {access === 'demo' && <p className="assistant-note search-chat-access">Demo: searches use built-in rules.</p>}
    {quickReplies.length > 0 && <div className="assistant-suggestions" role="group" aria-label={latest?.reply?.kind === 'question' ? 'Answers' : 'Example searches'}>
      {quickReplies.map(option => <button key={option} type="button" disabled={busy} onClick={() => quickReply(option)}>{option}</button>)}
    </div>}

    {<form className="assistant-form" onSubmit={submit}>
      <label className="sr-only" htmlFor={inputId}>Describe your search</label>
      <input ref={input} id={inputId} value={draft} maxLength={300} autoComplete="off" placeholder="Search or ask a question…" onChange={event => setDraft(event.target.value)} />
      <button className="button primary" disabled={busy || !draft.trim()} aria-label="Search"><Send size={16} /></button>
    </form>}
    <p className="assistant-note">Searches the listings on RentCheck. Confirm prices with the landlord before applying.</p>
  </div>;
}
