import { adminClient, HttpError } from './http.ts';

export function geminiSettings() {
  const key = Deno.env.get('GEMINI_API_KEY')?.trim();
  const model = Deno.env.get('RENTCHECK_GEMINI_MODEL')?.trim() || 'gemini-3.1-flash-lite';
  if (!key || !/^gemini-[a-z0-9.-]+$/.test(model)) throw new HttpError(503, 'assistant_unavailable');
  return { key, model };
}

export async function admitGeminiRequest(userId: string) {
  const admission = await adminClient().rpc('rentcheck_allow_assistant_request', { p_user: userId });
  if (admission.error) throw new HttpError(503, 'assistant_unavailable');
  if (!admission.data) throw new HttpError(429, 'assistant_limit');
}

export function redactText(text: string) {
  return text.replace(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi, '[email removed]')
    .replace(/(?:\+1[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}\b/g, '[phone removed]');
}

export async function generateText(
  { key, model }: ReturnType<typeof geminiSettings>,
  system: string,
  input: object,
  signal: AbortSignal,
  responseJsonSchema?: object,
  timeoutMs = 6000,
) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const active = AbortSignal.any([signal, deadline]);
  let result;
  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      signal: active,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify(input) }] }],
        generationConfig: {
          maxOutputTokens: 512,
          ...(responseJsonSchema ? { responseMimeType: 'application/json', responseJsonSchema } : {}),
        },
      }),
    });
    if (!response.ok) {
      console.warn('Gemini provider returned HTTP', response.status);
      throw new HttpError(response.status === 429 ? 429 : 502, 'assistant_unavailable');
    }
    result = await response.json();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (deadline.aborted) {
      console.warn('Gemini provider deadline exceeded', timeoutMs);
      throw new HttpError(504, 'assistant_timeout');
    }
    throw new HttpError(502, 'assistant_unavailable');
  }
  const parts = result?.candidates?.[0]?.content?.parts;
  const text = Array.isArray(parts) ? parts.filter(part => !part.thought && typeof part.text === 'string')
    .map(part => part.text).join('').trim() : '';
  if (!text) throw new HttpError(502, 'assistant_unavailable');
  return text;
}
