import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowRight, House, Mail, CheckCircle2 } from 'lucide-react';
import { useApp, useAuthOpen } from '../context/AppContext';
import { edgeKey } from '../lib/edge';
import { isDemo, supabase } from '../lib/supabase';
import { authRedirectUrl, GOOGLE_UNAVAILABLE, googleStatus, readEmail, INVALID_EMAIL, sendEmailLink, startGoogleSignIn } from '../lib/auth';
import type { AuthMode, EmailLinkResult, ProviderStatus } from '../lib/auth';
import { Modal } from './Modal';
// Google's own "G" from its sign-in branding assets (developers.google.com/identity/branding-guidelines). Don't recolour or redraw it.
import googleLogo from '../assets/google-g.png';

/** What the dialog needs from Supabase Auth; null in demo mode. Tests pass their own. */
export interface AuthServices {
  sendLink: (email: string, mode: AuthMode) => Promise<EmailLinkResult>;
  googleStatus: () => Promise<ProviderStatus>;
  startGoogle: () => Promise<{ status: 'redirecting' } | { status: 'error'; message: string }>;
}

function supabaseServices(): AuthServices | null {
  if (!supabase) return null;
  const auth = supabase.auth;
  return {
    sendLink: (email, mode) => sendEmailLink(auth, email, mode, authRedirectUrl()),
    googleStatus: () => googleStatus(fetch, String(import.meta.env.VITE_SUPABASE_URL ?? ''), edgeKey),
    startGoogle: () => startGoogleSignIn(auth, authRedirectUrl(), url => window.location.assign(url)),
  };
}

/**
 * The sign-in dialog: log in or create an account, by emailed link or Google. `onLinkSent` runs after a
 * link was sent, with its address; `onBeforeGoogle` runs just before leaving for Google. The alert flow
 * uses both to keep a waiting price-drop alert for whoever signs in.
 */
export function AuthModal({ onLinkSent, onBeforeGoogle, alertWaiting = false }: {
  onLinkSent?: (email: string) => Promise<unknown>; onBeforeGoogle?: () => Promise<unknown>; alertWaiting?: boolean;
} = {}) {
  const { setAuthOpen, demoSignIn, authProblem } = useApp();
  const authOpen = useAuthOpen();
  const [services] = useState(supabaseServices);
  return <AuthDialog mode={authOpen === 'signup' ? 'signup' : 'login'} demo={isDemo} services={services} problem={authProblem} alertWaiting={alertWaiting}
    onClose={() => setAuthOpen(false)} onDemo={demoSignIn} onLinkSent={onLinkSent} onBeforeGoogle={onBeforeGoogle} />;
}

export interface AuthDialogState {
  mode: AuthMode; email: string; busy: boolean; error: string;
  /** The address a link went to. */
  sent: string | null;
  /** Log in found no account for this address. */
  noAccount: string | null;
  google: ProviderStatus;
}

const COPY = {
  login: {
    title: 'Log in to RentCheck', eyebrow: 'WELCOME BACK', heading: 'Log in to RentCheck.',
    intro: 'We’ll email you a secure link to log in. No password needed.',
    submit: 'Email me a log-in link', busy: 'Sending link…', google: 'Sign in with Google',
    sentHeading: 'Check your inbox.', sent: 'We sent a log-in link to', sentNext: 'Open it in this browser to finish logging in.',
  },
  signup: {
    title: 'Create a RentCheck account', eyebrow: 'MAKE YOURSELF AT HOME', heading: 'Create your RentCheck account.',
    intro: 'Save favorites, set price-drop alerts, contact owners and list your place. We’ll email you a link to confirm your address.',
    submit: 'Create account', busy: 'Creating account…', google: 'Sign up with Google',
    sentHeading: 'Confirm your email.', sent: 'We sent a confirmation link to', sentNext: 'Open it in this browser to finish. If you already have an account, the link logs you in.',
  },
} as const;

export function AuthDialog({ mode: startMode, demo, services, problem = '', alertWaiting = false, onClose, onDemo, onLinkSent, onBeforeGoogle, initial }: {
  mode: AuthMode; demo: boolean; services: AuthServices | null; problem?: string; alertWaiting?: boolean;
  onClose: () => void; onDemo: () => void; onLinkSent?: (email: string) => Promise<unknown>; onBeforeGoogle?: () => Promise<unknown>;
  /** For tests: start in a given state. */
  initial?: Partial<AuthDialogState>;
}) {
  const [state, setState] = useState<AuthDialogState>({ mode: startMode, email: '', busy: false, error: '', sent: null, noAccount: null, google: 'unknown', ...initial });
  const update = (change: Partial<AuthDialogState>) => setState(previous => ({ ...previous, ...change }));
  const { mode, email, busy, error, sent, noAccount, google } = state;
  const copy = COPY[mode];

  // Only offer Google once Supabase says it's on; until then the button explains why it can't be used.
  useEffect(() => {
    let active = true;
    if (services && !initial?.google) void services.googleStatus().then(status => { if (active) update({ google: status }); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [services]);

  function switchTo(next: AuthMode, keepEmail = email) {
    update({ mode: next, email: keepEmail, error: '', sent: null, noAccount: null });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!services || busy) return;
    if (!readEmail(email)) { update({ error: INVALID_EMAIL }); return; }
    update({ busy: true, error: '', noAccount: null });
    const result = await services.sendLink(email, mode);
    if (result.status === 'sent') {
      // The link works either way; only a waiting alert's draft depends on this.
      try { await onLinkSent?.(result.email); } catch { /* the alert just won't come back */ }
      update({ busy: false, sent: result.email });
    } else if (result.status === 'no-account') {
      update({ busy: false, noAccount: result.email });
    } else {
      update({ busy: false, error: result.message });
    }
  }

  async function continueWithGoogle() {
    if (!services || busy) return;
    update({ busy: true, error: '' });
    const status = google === 'enabled' ? google : await services.googleStatus();
    if (status === 'disabled') { update({ busy: false, google: status, error: GOOGLE_UNAVAILABLE }); return; }
    try { await onBeforeGoogle?.(); } catch { /* sign-in still works; a waiting alert just won't come back */ }
    const result = await services.startGoogle();
    // On success the browser is leaving for Google.
    if (result.status === 'error') update({ busy: false, google: status, error: result.message });
  }

  const alertNote = alertWaiting ? <p className="fine-print">Your price-drop alert will be waiting when you’re back. Nothing is saved until you confirm it.</p> : null;

  if (demo || !services) {
    return <Modal title="Sign in to RentCheck" onClose={onClose} className="auth-modal">
      <span className="modal-symbol"><House /></span>
      <p className="eyebrow">MAKE YOURSELF AT HOME</p>
      <h2>Your next place starts here.</h2>
      <p className="muted">You’re exploring the demo. Use a local demo account to save places, post a listing, and try things out.</p>
      <button className="button primary wide" onClick={onDemo}>Continue with demo account <ArrowRight size={17} /></button>
      <p className="fine-print">Demo changes stay in this browser. No email is sent.</p>
    </Modal>;
  }

  if (sent) {
    return <Modal title={copy.title} onClose={onClose} className="auth-modal">
      <span className="modal-symbol"><CheckCircle2 /></span>
      <p className="eyebrow">{copy.eyebrow}</p>
      <h2>{copy.sentHeading}</h2>
      <p className="muted">{copy.sent} <strong>{sent}</strong>. {copy.sentNext} The link expires in an hour.</p>
      {alertNote}
      <button className="button secondary wide" onClick={() => update({ sent: null })}>Use a different email</button>
    </Modal>;
  }

  return <Modal title={copy.title} onClose={onClose} className="auth-modal">
    <span className="modal-symbol"><House /></span>
    <p className="eyebrow">{copy.eyebrow}</p>
    <h2>{copy.heading}</h2>
    {problem && <p className="form-error" role="alert">{problem}</p>}
    <p className="muted">{copy.intro}</p>
    {alertNote}
    <form onSubmit={submit} noValidate>
      <label className="field">Email address<div className="input-icon"><Mail size={18} /><input type="email" autoComplete="email" required maxLength={254} placeholder="you@example.com" value={email} onChange={event => update({ email: event.target.value, error: '', noAccount: null })} /></div></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      {noAccount && <div className="form-error" role="alert">
        <p>{`There’s no RentCheck account for ${noAccount}.`}</p>
        <button type="button" className="text-button" onClick={() => switchTo('signup', noAccount)}>Create an account with this email</button>
      </div>}
      <button className="button primary wide" disabled={busy}>{busy ? copy.busy : copy.submit}<ArrowRight size={17} /></button>
    </form>
    <p className="fine-print auth-divider">or</p>
    <button type="button" className="button secondary wide google-button" disabled={busy || google === 'disabled'} onClick={() => void continueWithGoogle()}><img src={googleLogo} alt="" width={20} height={20} />{copy.google}</button>
    {google === 'disabled' && !error && <p className="fine-print">{GOOGLE_UNAVAILABLE}</p>}
    <p className="fine-print">
      {mode === 'login' ? 'New to RentCheck? ' : 'Already have an account? '}
      <button type="button" className="text-button" onClick={() => switchTo(mode === 'login' ? 'signup' : 'login')}>{mode === 'login' ? 'Create an account' : 'Log in'}</button>
    </p>
  </Modal>;
}
