# RentCheck assistant service (optional)

Two independent endpoints. Each needs its own server-side key, and the service starts with either one.

| Endpoint | Used by | Key |
|---|---|---|
| `POST /api/v1/rental-search` | Ask RentCheck bubble on the Browse page | `GEMINI_API_KEY` |
| `POST /api/v1/assistant` | "Ask about this place" on listing pages | `ANTHROPIC_API_KEY` |

An endpoint without its key answers `503`, and the website falls back to its built-in answers.

## Rental search (Gemini)

The website already understands common searches locally (`src/lib/searchInterpreter.ts`). When this service is configured, the Ask RentCheck bubble sends each message here first. Gemini (`gemini-3.5-flash-lite`) only turns the message into search fields; the website still matches listings, checks prices and builds the listing links.

- **What is sent to Gemini:** the latest message plus the active search filters, the question RentCheck is waiting on (if any), and whether the last search had matches. No listings, earlier messages or account details. The request schema rejects any other fields, and the server replaces email addresses with `[email removed]` before calling Gemini.
- **What comes back:** structured JSON (`responseJsonSchema`), validated with Pydantic, then again in the browser. Invalid output, Gemini errors, truncation and blocked prompts return `502`; running out of time returns `504` (see Timeouts). Either way the website uses its local rules instead.
- Message text is never logged. Nothing is stored; the conversation lives only in the open browser tab.

`{message, context: {filters?, pendingQuestion?, lastSearchHadMatches?}}` returns `{search}`, where `search` has the website's `ParsedSearch` shape (`area`, `beds`, `maxRent`, `rentBasis`, `roomsOnly`, `refine`, `answer`, `show`, ...).

### Abuse protection

Rental search stays open to guests, so `POST /api/v1/rental-search` is limited before the request body is even read. A refused request never reaches Gemini, and the website answers it with its local rules.
- **Rate limits:** `RENTAL_SEARCH_RATE_LIMIT` per client (default `30/60`: 30 requests per 60 seconds) and `RENTAL_SEARCH_GLOBAL_RATE_LIMIT` for all clients together (default `300/60`, which caps Gemini use). Either can be `off`. Over a limit, the service answers `429` with `Retry-After` in seconds. Refused requests don't count, so a renter who keeps typing isn't locked out longer.
- **Size:** the body must have a `Content-Length` of at most 8 KB (`411`/`413` otherwise), which still fits the largest valid request. Messages stay at 1–300 characters and can't be blank (`422`).
- **Who is a client:** the address of the connection itself; IPv6 addresses are grouped by /64. `X-Forwarded-For` is ignored unless the connection comes from an address in `RENTAL_SEARCH_TRUSTED_PROXIES` (comma-separated IPs or ranges, empty by default): then the nearest untrusted address in it, read from the right, is the client. Set it to your reverse proxy or load balancer's addresses only. `rentcheck-assistant` runs uvicorn with `proxy_headers=False` so uvicorn doesn't rewrite the address on its own.
- **One process only:** counts live in memory. With several processes or instances each keeps its own counts, so the effective limit multiplies, and a restart resets them. For that, use a shared store (such as Redis) or rate limiting at the gateway, CDN or load balancer instead.
- Many people on one network (campus Wi-Fi, a showcase room) share one public address and therefore one per-client limit. Raise `RENTAL_SEARCH_RATE_LIMIT` for such events; anyone over it still gets local search.

### Timeouts

The website waits at most **8 seconds** for an answer, response body included (`RENTAL_SEARCH_TIMEOUT_MS` in `src/lib/rentalSearchApi.ts`), then searches with its local rules. The service always finishes first:
- **Overall deadline:** the whole Gemini call, from connecting to reading the full answer, must finish within `RENTAL_SEARCH_DEADLINE_SECONDS` (default `6`; 1 to 7 seconds allowed, so it always ends before the website gives up). Past it, the Gemini request is cancelled and the service answers `504`. The 2-second gap leaves room for the network between the browser and the service.
- **Per-step timeouts:** httpx limits each step on its own: 2 s to connect and 5 s for each read, write or wait for a pooled connection. These catch a stalled connection, but don't bound the total (an answer arriving slowly in small pieces never trips a read timeout), which is why the deadline exists. Either kind of timeout answers `504`.
- **Abandoned requests:** when the browser gives up (or the page closes), it closes the connection, and the service cancels the Gemini call instead of waiting for an answer nobody will read.

The rate limits above apply first; a request that times out still counts toward them.

## Listing questions (Claude)

The listing page answers room/furniture size questions and listing questions **in the browser**, with exact numbers measured from the 3D tour (`src/lib/assistant.ts`). This endpoint only handles the questions the browser can't, such as "is this good for working from home?", by asking Claude.

Claude gets the public listing fields and the tour's measured rooms and furniture. It must do arithmetic through a `calculate` tool and reply through an `answer` tool, so the site receives plain text plus the room/object ids to light up in the 3D view. Ids it makes up are dropped.

`{question, history, listing, facts}` returns `{text, highlight}`.

## Run

```sh
cd services/assistant
cp .env.example .env            # add GEMINI_API_KEY and/or ANTHROPIC_API_KEY (server-side only)
uv run --env-file .env rentcheck-assistant     # http://localhost:8090
```

Then start the website with `VITE_ASSISTANT_API_ORIGIN=http://localhost:8090 npm run dev`.

## Test

```sh
uv run pytest
```
Tests use mocked Gemini and Claude APIs, so no key or network is needed.
