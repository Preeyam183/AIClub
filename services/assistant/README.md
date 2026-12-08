# RentCheck assistant service (optional)

Two independent endpoints. Each needs its own server-side key, and the service starts with either one.

| Endpoint | Used by | Key |
|---|---|---|
| `POST /api/v1/rental-search` | Ask RentCheck bubble on the Browse page | `GEMINI_API_KEY` |
| `POST /api/v1/assistant` | "Ask about this place" on listing pages | `ANTHROPIC_API_KEY` |

An endpoint without its key answers `503`, and the website falls back to its built-in answers.

## Rental search (Gemini)

The website already understands common searches locally (`src/lib/searchInterpreter.ts`). When this service is configured, the Ask RentCheck bubble sends each message here first. Gemini (`gemini-3.5-flash-lite`) only turns the message into search fields; the website still matches listings, checks prices and builds the listing links.

- **What is sent to Gemini:** the latest message plus the active search filters, the budget question RentCheck is waiting on (if any), and whether the last search had matches. No listings, earlier messages or account details. The request schema rejects any other fields, and the server replaces email addresses with `[email removed]` before calling Gemini.
- **What comes back:** structured JSON (`responseJsonSchema`), validated with Pydantic, then again in the browser. Invalid output, Gemini errors, truncation, blocked prompts and timeouts all return `502`, and the website uses its local rules instead.
- Message text is never logged. Nothing is stored; the conversation lives only in the open browser tab.

`{message, context: {filters?, pendingQuestion?, lastSearchHadMatches?}}` returns `{search}`, where `search` has the website's `ParsedSearch` shape (`area`, `beds`, `maxRent`, `rentBasis`, `roomsOnly`, `refine`, `answer`, `show`, ...).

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
