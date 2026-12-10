import { describe, expect, it, vi } from 'vitest';
import { authErrorText, authProblemText, authRedirectUrl, findEmail, GOOGLE_UNAVAILABLE, googleStatus, INVALID_EMAIL, readAuthRedirect, readEmail, sendEmailLink, startGoogleSignIn } from './auth';
import type { AuthClient } from './auth';

const REDIRECT = 'https://rentcheck.example/';
/** A stand-in for supabase.auth that records what it was asked. */
function fakeAuth({ otpError = null as unknown, oauth = { data: { url: 'https://project.supabase.co/auth/v1/authorize?provider=google' }, error: null as unknown } } = {}) {
  const signInWithOtp = vi.fn(async () => ({ data: {}, error: otpError }));
  const signInWithOAuth = vi.fn(async () => oauth);
  return { auth: { signInWithOtp, signInWithOAuth } as unknown as AuthClient, signInWithOtp, signInWithOAuth };
}
const apiError = (code: string, message: string, status = 400) => Object.assign(new Error(message), { code, status, name: 'AuthApiError' });

describe('separate log-in and sign-up by email link', () => {
  it('logs in without ever creating an account', async () => {
    const { auth, signInWithOtp } = fakeAuth();
    expect(await sendEmailLink(auth, ' Renter.One@Example.edu ', 'login', REDIRECT)).toEqual({ status: 'sent', email: 'renter.one@example.edu' });
    expect(signInWithOtp).toHaveBeenCalledWith({ email: 'renter.one@example.edu', options: { emailRedirectTo: REDIRECT, shouldCreateUser: false } });
  });

  it('signs up by creating the account (an existing account just gets a log-in link)', async () => {
    const { auth, signInWithOtp } = fakeAuth();
    expect(await sendEmailLink(auth, 'new.renter@example.edu', 'signup', REDIRECT)).toEqual({ status: 'sent', email: 'new.renter@example.edu' });
    expect(signInWithOtp).toHaveBeenCalledWith({ email: 'new.renter@example.edu', options: { emailRedirectTo: REDIRECT, shouldCreateUser: true } });
  });

  it('says when log-in finds no account, so the renter can sign up instead', async () => {
    const { auth } = fakeAuth({ otpError: apiError('otp_disabled', 'Signups not allowed for otp', 422) });
    expect(await sendEmailLink(auth, 'nobody@example.edu', 'login', REDIRECT)).toEqual({ status: 'no-account', email: 'nobody@example.edu' });
  });

  it('checks the address before asking Supabase', async () => {
    const { auth, signInWithOtp } = fakeAuth();
    for (const bad of ['', 'renter', 'renter@', 'renter@example', 'two words@example.edu', `${'a'.repeat(250)}@example.edu`]) {
      expect(await sendEmailLink(auth, bad, 'signup', REDIRECT)).toEqual({ status: 'error', message: INVALID_EMAIL });
    }
    expect(signInWithOtp).not.toHaveBeenCalled();
  });

  it('explains failures in plain words and never shows the server’s message', async () => {
    const cases: [unknown, RegExp][] = [
      [apiError('over_email_send_rate_limit', 'email rate limit exceeded', 429), /Too many sign-in emails/],
      [apiError('email_address_not_authorized', 'Email address not authorized'), /can’t send sign-in emails to that address/],
      [apiError('signup_disabled', 'Signups not allowed for this instance'), /can’t be created right now/],
      [apiError('email_address_invalid', 'Email address is invalid'), /like you@example.com/],
      [new TypeError('Failed to fetch'), /Couldn’t reach RentCheck/],
      [apiError('unexpected_failure', 'internal: db host 10.0.0.3 refused', 500), /^Couldn’t send the email/],
    ];
    for (const [error, text] of cases) {
      const { auth } = fakeAuth({ otpError: error });
      const result = await sendEmailLink(auth, 'renter@example.edu', 'signup', REDIRECT);
      expect(result).toEqual({ status: 'error', message: expect.stringMatching(text) });
      expect(JSON.stringify(result)).not.toMatch(/10\.0\.0\.3|rate limit exceeded|not authorized/);
    }
    // A thrown error is handled the same way.
    const throwing = { signInWithOtp: async () => { throw new TypeError('NetworkError'); } } as unknown as AuthClient;
    expect(await sendEmailLink(throwing, 'renter@example.edu', 'login', REDIRECT)).toEqual({ status: 'error', message: authErrorText(new TypeError('x')) });
  });

  it('comes back to the same page, without its query or hash', () => {
    expect(authRedirectUrl({ origin: 'https://rentcheck.example', pathname: '/listings/abc' })).toBe('https://rentcheck.example/listings/abc');
  });
});

describe('reading an email typed in the chat', () => {
  it('finds one address in a sentence', () => {
    expect(findEmail('sure, it’s Renter.One@Example.edu.')).toBe('renter.one@example.edu');
    expect(findEmail('renter+alerts@mail.example.co.uk')).toBe('renter+alerts@mail.example.co.uk');
    expect(readEmail('mailto:renter@example.edu')).toBe('renter@example.edu');
  });
  it('ignores messages with no address, a broken one, or several', () => {
    for (const message of ['yes please', 'renter@', '@example.edu', 'a@example.edu or b@example.edu', 'below $1,900']) expect(findEmail(message)).toBeNull();
  });
});

describe('Google sign-in', () => {
  const settings = (body: unknown, ok = true) => vi.fn(async () => new Response(JSON.stringify(body), { status: ok ? 200 : 500 })) as unknown as typeof fetch;

  it('asks Supabase’s public auth settings whether Google is on', async () => {
    const enabled = settings({ external: { email: true, google: true } });
    expect(await googleStatus(enabled, 'https://project.supabase.co/', 'publishable-key')).toBe('enabled');
    expect(enabled).toHaveBeenCalledWith('https://project.supabase.co/auth/v1/settings', { headers: { apikey: 'publishable-key' }, cache: 'no-store' });
    expect(await googleStatus(settings({ external: { email: true, google: false } }), 'https://project.supabase.co', 'key')).toBe('disabled');
  });

  it('is unknown when the settings can’t be read', async () => {
    expect(await googleStatus(settings({}, false), 'https://project.supabase.co', 'key')).toBe('unknown');
    expect(await googleStatus(settings({ nothing: true }), 'https://project.supabase.co', 'key')).toBe('unknown');
    expect(await googleStatus((async () => { throw new TypeError('offline'); }) as unknown as typeof fetch, 'https://project.supabase.co', 'key')).toBe('unknown');
    expect(await googleStatus(settings({ external: { google: true } }), '', 'key')).toBe('unknown');
  });

  it('starts Supabase’s Google redirect back to this page and lets the renter pick an account', async () => {
    const { auth, signInWithOAuth } = fakeAuth();
    const navigate = vi.fn();
    expect(await startGoogleSignIn(auth, REDIRECT, navigate)).toEqual({ status: 'redirecting' });
    expect(signInWithOAuth).toHaveBeenCalledWith({ provider: 'google', options: { redirectTo: REDIRECT, skipBrowserRedirect: true, queryParams: { prompt: 'select_account' } } });
    expect(navigate).toHaveBeenCalledWith('https://project.supabase.co/auth/v1/authorize?provider=google');
  });

  it('stays on the page with a message when it can’t start', async () => {
    const navigate = vi.fn();
    const disabled = fakeAuth({ oauth: { data: { url: '' }, error: apiError('provider_disabled', 'Unsupported provider: provider is not enabled') } });
    expect(await startGoogleSignIn(disabled.auth, REDIRECT, navigate)).toEqual({ status: 'error', message: GOOGLE_UNAVAILABLE });
    const broken = fakeAuth({ oauth: { data: { url: '' }, error: null } });
    expect(await startGoogleSignIn(broken.auth, REDIRECT, navigate)).toEqual({ status: 'error', message: 'Couldn’t start Google sign-in. Please try again.' });
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('coming back from a sign-in that didn’t work', () => {
  it('recognises an expired or used email link', () => {
    expect(readAuthRedirect('https://rentcheck.example/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired'))
      .toEqual({ problem: 'expired', cleanUrl: 'https://rentcheck.example/' });
  });
  it('recognises Google sign-in cancelled on Google’s page', () => {
    expect(readAuthRedirect('https://rentcheck.example/?error=access_denied&error_description=The+user+denied+the+request'))
      .toEqual({ problem: 'cancelled', cleanUrl: 'https://rentcheck.example/' });
  });
  it('treats anything else as a failure, keeping unrelated parts of the address', () => {
    expect(readAuthRedirect('https://rentcheck.example/saved?tab=alerts&error=server_error&error_code=unexpected_failure#price-alerts'))
      .toEqual({ problem: 'failed', cleanUrl: 'https://rentcheck.example/saved?tab=alerts#price-alerts' });
  });
  it('leaves successful sign-ins and ordinary pages alone', () => {
    expect(readAuthRedirect('https://rentcheck.example/#access_token=abc&refresh_token=def&type=magiclink')).toBeNull();
    expect(readAuthRedirect('https://rentcheck.example/?code=123')).toBeNull();
    expect(readAuthRedirect('not a url')).toBeNull();
  });
  it('explains each one', () => {
    expect(authProblemText('expired')).toMatch(/expired or was already used/);
    expect(authProblemText('cancelled')).toMatch(/cancelled/);
    expect(authProblemText('failed')).toMatch(/didn’t work/);
  });
});
