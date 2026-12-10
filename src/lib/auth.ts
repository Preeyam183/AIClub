import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Sign-up and log-in on Supabase Auth, without React, so any frontend can use it.
 *
 * Both journeys are passwordless, like existing RentCheck accounts: an emailed link (Supabase's magic
 * link) or Google. They differ in one thing: logging in never creates an account
 * (`shouldCreateUser: false`), while signing up does, and a sign-up link for an address that already
 * has an account just signs that account in. Google uses Supabase's OAuth redirect.
 */
export type AuthMode = 'login' | 'signup';
export type AuthClient = Pick<SupabaseClient['auth'], 'signInWithOtp' | 'signInWithOAuth'>;

export type EmailLinkResult =
  | { status: 'sent'; email: string }
  /** Log in only: no account uses this address. */
  | { status: 'no-account'; email: string }
  | { status: 'error'; message: string };

export const INVALID_EMAIL = 'Enter an email address like you@example.com.';
const EMAIL_FAILED = 'Couldn’t send the email. Please try again.';
export const GOOGLE_UNAVAILABLE = 'Google sign-in isn’t available yet. Use your email instead.';

const EMAIL = /^[^\s@<>()[\]\\,;:"']+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/i;
const EMAILS = /[^\s@<>()[\]\\,;:"']+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;

/** A single, well-formed email address, trimmed and lower-cased; otherwise null. */
export function readEmail(text: string): string | null {
  const value = text.trim().replace(/^mailto:/i, '');
  return value.length <= 254 && EMAIL.test(value) ? value.toLowerCase() : null;
}

/** The one email address in a chat message ("it's jo@example.com"), or null when there's none or several. */
export function findEmail(message: string): string | null {
  const found = message.match(EMAILS) ?? [];
  return found.length === 1 ? readEmail(found[0].replace(/[.]+$/, '')) : null;
}

const codeOf = (error: unknown) => typeof error === 'object' && error && 'code' in error ? String((error as { code: unknown }).code ?? '') : '';
const statusOf = (error: unknown) => typeof error === 'object' && error && 'status' in error ? Number((error as { status: unknown }).status) : 0;
const messageOf = (error: unknown) => error instanceof Error ? error.message : typeof error === 'object' && error && 'message' in error ? String((error as { message: unknown }).message) : '';

/** Logging in with an address that has no account ("Signups not allowed for otp"). */
function isNoAccount(error: unknown) {
  return ['otp_disabled', 'user_not_found'].includes(codeOf(error)) || /signups? not allowed for otp/i.test(messageOf(error));
}

/** A renter-facing reason an auth request failed. Server messages and codes stay out of it. */
export function authErrorText(error: unknown): string {
  const code = codeOf(error);
  if (code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit' || statusOf(error) === 429) {
    return 'Too many sign-in emails were requested. Wait a few minutes, then try again.';
  }
  if (code === 'email_address_invalid' || (code === 'validation_failed' && /email/i.test(messageOf(error)))) return INVALID_EMAIL;
  if (code === 'email_address_not_authorized') return 'RentCheck can’t send sign-in emails to that address yet. Try Google, or try again later.';
  if (code === 'signup_disabled') return 'New RentCheck accounts can’t be created right now.';
  if (code === 'email_provider_disabled') return 'Email sign-in isn’t available right now.';
  if (code === 'provider_disabled') return GOOGLE_UNAVAILABLE;
  if (error instanceof TypeError || /fetch|network|timeout/i.test(messageOf(error)) || (error as { name?: string } | null)?.name === 'AuthRetryableFetchError') {
    return 'Couldn’t reach RentCheck. Check your connection and try again.';
  }
  return EMAIL_FAILED;
}

/** Where auth links and Google send the browser back to: this page, without any query or hash. */
export function authRedirectUrl(location: Pick<Location, 'origin' | 'pathname'> = window.location): string {
  return `${location.origin}${location.pathname}`;
}

/** Emails a sign-in link: `login` only for existing accounts, `signup` creating one when needed. */
export async function sendEmailLink(auth: AuthClient, email: string, mode: AuthMode, redirectTo: string): Promise<EmailLinkResult> {
  const address = readEmail(email);
  if (!address) return { status: 'error', message: INVALID_EMAIL };
  try {
    const { error } = await auth.signInWithOtp({ email: address, options: { emailRedirectTo: redirectTo, shouldCreateUser: mode === 'signup' } });
    if (!error) return { status: 'sent', email: address };
    if (mode === 'login' && isNoAccount(error)) return { status: 'no-account', email: address };
    return { status: 'error', message: authErrorText(error) };
  } catch (error) {
    return { status: 'error', message: authErrorText(error) };
  }
}

export type ProviderStatus = 'enabled' | 'disabled' | 'unknown';

/**
 * Whether Google is turned on for the project, from Supabase Auth's public settings. Starting Google
 * sign-in while it's off would leave the renter on a raw error page, so the button checks first.
 */
export async function googleStatus(fetchImpl: typeof fetch, supabaseUrl: string, apiKey: string | undefined): Promise<ProviderStatus> {
  if (!supabaseUrl || !apiKey) return 'unknown';
  try {
    const response = await fetchImpl(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1/settings`, { headers: { apikey: apiKey }, cache: 'no-store' });
    if (!response.ok) return 'unknown';
    const settings = await response.json() as { external?: Record<string, unknown> } | null;
    if (!settings?.external || typeof settings.external !== 'object') return 'unknown';
    return settings.external.google === true ? 'enabled' : 'disabled';
  } catch {
    return 'unknown';
  }
}

/**
 * Sends the browser to Google through Supabase. `select_account` lets someone with several Google
 * accounts (or on a shared computer) pick which one, instead of silently reusing the last.
 */
export async function startGoogleSignIn(auth: AuthClient, redirectTo: string, navigate: (url: string) => void): Promise<{ status: 'redirecting' } | { status: 'error'; message: string }> {
  const failed = (error: unknown) => {
    const text = authErrorText(error);
    return { status: 'error' as const, message: text === EMAIL_FAILED ? 'Couldn’t start Google sign-in. Please try again.' : text };
  };
  try {
    const { data, error } = await auth.signInWithOAuth({ provider: 'google', options: { redirectTo, skipBrowserRedirect: true, queryParams: { prompt: 'select_account' } } });
    if (error || !data?.url) return failed(error);
    navigate(data.url);
    return { status: 'redirecting' };
  } catch (error) {
    return failed(error);
  }
}

export type AuthProblem = 'expired' | 'cancelled' | 'failed';
const ERROR_KEYS = ['error', 'error_code', 'error_description'];

/**
 * A failed sign-in coming back to RentCheck: an expired or already-used email link, Google sign-in
 * cancelled on Google's page, or another failure. Supabase puts the error in the query or the hash.
 * Returns the problem and the same address without the error fields, or null when there's none.
 */
export function readAuthRedirect(href: string): { problem: AuthProblem; cleanUrl: string } | null {
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  const read = (key: string) => url.searchParams.get(key) ?? hash.get(key);
  const error = read('error');
  const code = read('error_code');
  if (!error && !code) return null;
  const problem: AuthProblem = code === 'otp_expired' ? 'expired'
    : error === 'access_denied' && (!code || code === 'access_denied') ? 'cancelled' : 'failed';
  for (const key of ERROR_KEYS) url.searchParams.delete(key);
  // Only rewrite the hash when the error was in it, so an ordinary anchor (#price-alerts) is kept as is.
  if (ERROR_KEYS.some(key => hash.has(key))) {
    for (const key of ERROR_KEYS) hash.delete(key);
    const rest = hash.toString();
    url.hash = rest ? `#${rest}` : '';
  }
  return { problem, cleanUrl: url.toString() };
}

export function authProblemText(problem: AuthProblem): string {
  return {
    expired: 'That sign-in link has expired or was already used. Enter your email to get a new one.',
    cancelled: 'Sign-in was cancelled. You can try again whenever you’re ready.',
    failed: 'Sign-in didn’t work. Please try again.',
  }[problem];
}
