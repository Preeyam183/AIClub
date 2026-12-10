# Basic search fallback (for Preeyam's review)

Signed-in search uses Gemini through the `rental-search` Edge Function. When Gemini itself doesn't
answer, the chat now reads that one message with the built-in rules instead of failing. This is
frontend-only: no change to `supabase/functions`, secrets, models or configuration.

## Behaviour

- Gemini is still tried first on every message.
- On a provider failure (below), the same message and the same context (filters, pending question,
  bedroom question) go to `interpretLocally`. Results come from `searchListings()` over the listings the
  app already loaded, as they do for guests and the demo. Nothing is invented.
- The chat adds "Gemini isn't available right now, so I used basic search for this message." before the
  answer, on every message answered this way.
- **Cooldown:** after a failure Gemini is skipped for 60 seconds in that conversation
  (`BASIC_SEARCH_COOLDOWN_MS`), so a struggling provider isn't hit on every message and a timeout isn't
  waited out each time. Then Gemini is tried again. The cooldown lives in the `ChatSession` and is wiped
  with the conversation (sign-out, account switch).
- **Bedroom count:** the rules don't infer bedrooms from "my friend and I". When a basic-mode message
  says several people are renting (`impliesSeveralPeople`) and gives no bedroom count, no earlier search
  has one and the message otherwise searches, the chat asks "How many bedrooms do you want?" and keeps
  the area and budget while it waits. The answer goes through the existing bedroom-question flow.
- The `basic` flag on `ParsedSearch` is set only by the fallback. It isn't in `sanitizeParsedSearch`'s
  allowed keys, so a model response can't set it.

## Which errors fall back (`isProviderUnavailable`, `src/lib/rentalSearchApi.ts`)

| Error as the browser sees it | Server cause | Falls back |
|---|---|---|
| 502 `assistant_unavailable` | Gemini returned an error (including its 503), no usable text, bad JSON or a field outside the schema (`gemini.ts`, `rental-search/index.ts`) | yes |
| 429 `assistant_unavailable` | Gemini rate-limited the function (`gemini.ts` maps provider 429 to this) | yes |
| 504 `assistant_timeout` | Gemini deadline exceeded | yes |
| Client abort (our 8 s wait) | no answer arrived | yes |
| 429 `assistant_limit` | per-user quota (`admitGeminiRequest`) | **no** |
| 401 `authentication_required` | `requireUser` | **no** |
| 503 `assistant_unavailable` | key/model missing in `geminiSettings`, or the quota RPC failed in `admitGeminiRequest` | **no** (fails closed) |
| 400 / 413 and anything else, or no error code | invalid or oversized request, gateway errors | **no** |
| Network failure before reaching the server | not established | **no** |

A refused request is shown as the existing error message, runs no search and starts no cooldown.

## The one ambiguity, and what it relies on

503 `assistant_unavailable` is used both for a missing key or model and for a failed quota check, so it
cannot be told apart from a provider outage and is not treated as one. In practice a provider 503 reaches
the browser as 502 (`gemini.ts` sends every non-429 provider error as 502), so this costs nothing.

The table relies on today's codes: only the provider path emits 429 with `assistant_unavailable` (our
quota emits `assistant_limit`), and no security or quota check runs after admission and emits 502.
**If either changes, update `isProviderUnavailable`.** A separate code for provider failures (say
`assistant_provider_unavailable`) would make this check exact; that is a backend change and isn't made
here.

## Not covered

- Basic mode reads what the rules read for guests; it won't catch phrasing Gemini would.
- A failure of the network before reaching the server isn't treated as Gemini being down.

## Tests

`src/lib/basicSearchFallback.test.ts` (stub interpreters only; no network or Gemini): classification of
every error above, filters kept across a mid-conversation failure, pending budget question, the
College Ave bedroom clarification, cooldown start/expiry/wipe, the note, and no fallback for 401,
`assistant_limit` and 503.
