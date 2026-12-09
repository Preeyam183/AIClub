/**
 * Email providers for the price-drop alert worker: the Resend adapter and an in-memory fake. Server-side
 * only; no error or log includes message content or the API key.
 */
export interface OutgoingEmail { from: string; to: string; subject: string; text: string }
export interface EmailProvider {
  /** The configured sender; emails are prepared with it. */
  readonly from: string;
  /** Resolves with the provider's message ID once it has accepted the email. */
  send(email: OutgoingEmail, idempotencyKey: string): Promise<{ id: string }>;
}

/**
 * retry: try the same email again later. reject: don't retry this email. config: our settings are
 * wrong; stop and keep emails pending. `maybeAccepted` is false only when the answer itself says this
 * request was refused.
 */
export type ProviderErrorKind = 'retry' | 'reject' | 'config';
export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly code: string;
  readonly maybeAccepted: boolean;
  constructor(kind: ProviderErrorKind, code: string, maybeAccepted = false) {
    super(`Email provider: ${code}`);
    this.name = 'ProviderError';
    this.kind = kind;
    this.code = code.slice(0, 100);
    this.maybeAccepted = maybeAccepted;
  }
}

export interface ResendSettings {
  apiKey: string;
  /** A sender on a domain verified in Resend, e.g. "RentCheck <alerts@mail.example.com>". */
  from: string;
  fetch?: typeof fetch;
  baseUrl?: string;
  /** Resend rejects requests without a User-Agent (403). */
  userAgent?: string;
  timeoutMs?: number;
}

/**
 * Resend's POST /emails, with the idempotency key in the Idempotency-Key header (kept 24 hours).
 * Answers, per Resend's error reference (resend.com/docs/api-reference/errors); its docs don't say that a
 * 5xx means nothing was sent, nor whether a refused request stores its key, so both are read cautiously:
 * - 2xx with an email ID: accepted. 2xx without one: unknown outcome, retry with the same key.
 * - No answer (offline, timeout, connection lost): unknown outcome, retry.
 * - 5xx (application_error, service_unavailable, dns_lookup_failed, ...): unknown outcome, retry.
 * - 409 concurrent_idempotent_requests / resource_locked: another request with this key may still
 *   succeed; unknown outcome, retry. 409 invalid_idempotent_request: this key was already used within
 *   24 hours with a different body, so an earlier email may have gone out; unknown outcome, don't retry.
 * - 429 (rate or quota limits): refused, retry later.
 * - 401, 403, 404, 405, and 400 about the API key: our settings are wrong; refused, stop.
 * - Other 4xx (400 validation, 422 invalid parameters): refused, don't retry this email.
 */
export function createResendProvider({ apiKey, from, fetch: fetchImpl = globalThis.fetch, baseUrl = 'https://api.resend.com', userAgent = 'rentcheck-alerts/1.0', timeoutMs = 10_000 }: ResendSettings): EmailProvider {
  if (!apiKey || !from) throw new ProviderError('config', 'missing_provider_settings');
  return {
    from,
    async send(email, idempotencyKey) {
      if (idempotencyKey.length < 1 || idempotencyKey.length > 256) throw new ProviderError('reject', 'invalid_idempotency_key');
      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/emails`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
            'User-Agent': userAgent,
          },
          body: JSON.stringify({ from: email.from, to: [email.to], subject: email.subject, text: email.text }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new ProviderError('retry', 'network_error', true);
      }
      let body: { id?: unknown; name?: unknown; message?: unknown } = {};
      try { body = await response.json(); } catch { /* not JSON, or cut off */ }
      const { status } = response;
      if (response.ok) {
        if (typeof body.id === 'string' && body.id) return { id: body.id };
        throw new ProviderError('retry', 'invalid_response', true);
      }
      const name = typeof body.name === 'string' ? body.name : `http_${status}`;
      if (status >= 500 || status < 400) throw new ProviderError('retry', name, true);
      if (status === 409) {
        if (name === 'invalid_idempotent_request') throw new ProviderError('reject', name, true);
        if (name === 'concurrent_idempotent_requests' || name === 'resource_locked') throw new ProviderError('retry', name, true);
        throw new ProviderError('reject', name);
      }
      if (status === 429) throw new ProviderError('retry', name);
      const aboutKey = typeof body.message === 'string' && /api key/i.test(body.message);
      if (status === 401 || status === 403 || status === 404 || status === 405 || (status === 400 && aboutKey)) throw new ProviderError('config', name);
      throw new ProviderError('reject', name);
    },
  };
}

/** Keeps accepted emails in memory instead of sending them, deduplicating by idempotency key. */
export function createFakeProvider(from = 'RentCheck alerts <alerts@example.test>'): EmailProvider & { outbox: (OutgoingEmail & { idempotencyKey: string })[] } {
  const outbox: (OutgoingEmail & { idempotencyKey: string })[] = [];
  return {
    from,
    outbox,
    async send(email, idempotencyKey) {
      if (!outbox.some(item => item.idempotencyKey === idempotencyKey)) outbox.push({ ...email, idempotencyKey });
      return { id: `fake-${idempotencyKey}` };
    },
  };
}
