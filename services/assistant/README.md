# RentCheck assistant service (optional)

The listing page answers room/furniture size questions and listing questions **in the browser**, with exact numbers measured from the 3D tour (`src/lib/assistant.ts`). This small service only handles the questions the browser can't, such as "is this good for working from home?", by asking Claude.

Claude gets the public listing fields and the tour's measured rooms and furniture. It must do arithmetic through a `calculate` tool and reply through an `answer` tool, so the site receives plain text plus the room/object ids to light up in the 3D view. Ids it makes up are dropped.

## Run

```sh
cd services/assistant
cp .env.example .env            # add ANTHROPIC_API_KEY (server-side only)
uv run --env-file .env rentcheck-assistant     # http://localhost:8090
```

Then start the website with `VITE_ASSISTANT_API_ORIGIN=http://localhost:8090 npm run dev`.

`POST /api/v1/assistant` with `{question, history, listing, facts}` returns `{text, highlight}`.

## Test

```sh
uv run pytest
```
Tests use a mocked Claude API, so no key or network is needed.
