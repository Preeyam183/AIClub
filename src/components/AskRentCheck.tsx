import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent } from 'react';
import { MessageCircle, X } from 'lucide-react';
import type { Listing } from '../types';
import { RentalSearchChat } from './RentalSearchChat';
import { ChatSession } from '../lib/chatSession';
import { isDemo } from '../lib/supabase';
import { rentalSearchInterpreter } from '../lib/rentalSearchApi';
import { alertDraftReady, browserStorage } from '../lib/priceAlerts';
import type { AlertAccount, AlertPreview, ListingsStatus } from '../lib/priceAlerts';

/**
 * Bottom-right "Ask RentCheck" bubble. It starts closed and renders no chat until first opened;
 * after that the chat stays mounted (hidden while closed) so the conversation is kept.
 * `visible` hides the bubble on pages other than Browse without losing the conversation.
 */
export function AskRentCheck({ listings, listingsStatus = 'ready', visible = true, accountId = null, account = null, onSignIn, onSaveAlert }: {
  listings: Listing[]; listingsStatus?: ListingsStatus; visible?: boolean; accountId?: string | null; account?: AlertAccount | null; onSignIn?: () => void;
  onSaveAlert?: (preview: AlertPreview) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [started, setStarted] = useState(false);
  const launcher = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const panelId = useId();
  // The conversation outlives the panel and page changes; it ends when the renter signs out or
  // another account signs in (see ChatSession.update).
  const context = { listings, listingsStatus, accountId, account, interpret: rentalSearchInterpreter, onSaveAlert };
  const [session] = useState(() => new ChatSession(context));
  useLayoutEffect(() => {
    if (session.update(context) === 'reset') setOpen(false);
  });
  // Changes when the session has checked whose the waiting alert draft is.
  const claimVersion = useSyncExternalStore(session.subscribe, session.getClaimVersion, session.getClaimVersion);
  const headingId = useId();

  useEffect(() => {
    if (open) {
      // Typing is the main action, but on touch screens an instant keyboard would hide the examples.
      const typing = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: fine)').matches;
      const input = panel.current?.querySelector<HTMLInputElement>('input');
      (typing && input ? input : panel.current)?.focus();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      launcher.current?.focus();
    }
    // Only react to opening and closing, not to coming back to the Browse page with the chat open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function show() { setStarted(true); setOpen(true); }

  // Back from an email sign-in link with an alert draft waiting: once its listing has loaded (or a
  // successful load shows it's gone), open the chat so it can show the preview or explain.
  useEffect(() => {
    if (visible && !started && alertDraftReady(browserStorage(), { listings, account }, listingsStatus, accountId)) show();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, accountId, account?.emailVerified, listings, listingsStatus, claimVersion]);
  function close() { restoreFocus.current = true; setOpen(false); }
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape' && open) { event.stopPropagation(); close(); }
  }

  // One element tree whether or not it's visible, so hiding it never remounts the chat.
  return <div className={`ask-rentcheck${open ? ' is-open' : ''}`} onKeyDown={onKeyDown} hidden={!visible}>
    {started && <div ref={panel} id={panelId} className="ask-rentcheck-panel" role="dialog" aria-modal="false" aria-labelledby={headingId} tabIndex={-1} hidden={!open}>
      <RentalSearchChat session={session} listings={listings} listingsStatus={listingsStatus} headingId={headingId} onClose={close} access={isDemo ? 'demo' : accountId ? 'ready' : 'sign-in'} accountId={accountId} account={account} onSignIn={onSignIn} onAlertRestored={() => setOpen(true)} />
    </div>}
    <button ref={launcher} type="button" className="ask-rentcheck-launcher" aria-expanded={open} aria-controls={started ? panelId : undefined} onClick={() => open ? close() : show()}>
      {open ? <X size={20} aria-hidden="true" /> : <MessageCircle size={20} aria-hidden="true" />}
      <span>{open ? 'Close' : 'Ask RentCheck'}</span>
    </button>
  </div>;
}
