# RentCheck NB: web app

Next.js 15 + Tailwind 4 + shadcn-style components, so 21st.dev components drop straight in.

## Run it
```
npm install
npm run dev            # http://localhost:3000
```
It works right away using `data/listings.json` (the 64 listings from the pipeline).

## Pages
- `/` browse listings, filter by price per bed, bedrooms, type; sort; hides income-restricted units by default
- `/check` fair price checker: compares an asking price per bed against similar listings (same bedrooms, then same area)

## Listing rail (door hangers)
`components/ui/skate-deck-rail.tsx` is the 21st.dev deck rail, unchanged. `lib/rail.ts` turns listings into door hangers:
the front shows price per bed + fair-price verdict, the back shows the details. It picks up to 8 listings from different areas.
Used on the homepage via `components/listing-rail.tsx`.

## Single-file HTML
`node standalone/build.mjs` builds `standalone/rentcheck-nb.html`: hero, rail, price checker and listings in one file, no server needed.

## Adding 21st.dev components
1. Open a component on 21st.dev and copy its install command (it looks like `npx shadcn@latest add "https://21st.dev/r/..."`).
2. Run it in this folder. `components.json` is already set up, so it lands in `components/ui/` and picks up the theme colors in `app/globals.css`.
3. Import it where you need it, e.g. swap the header in `components/site-header.tsx` or the cards in `components/listing-card.tsx`.

Theme colors live in `app/globals.css` (`--primary`, `--good`, `--warn`, etc.), light and dark.

## Live data from Supabase
Copy `.env.example` to `.env.local` and fill in the project URL and **anon** key (never the service key). `lib/data.ts` then reads the `listings` table instead of the snapshot.
To refresh the snapshot instead: `npm run data` (reads `../rentcheck-pipeline/data/curated_listings.csv`).

## Where things go next
- `lib/fairPrice.ts` is a simple median comparison. When the ML model is ready, replace `checkFairPrice` with a call to its API; the page doesn't need to change.
- The agent chatbot, lease check and scam check can be new routes under `app/` (e.g. `app/lease/page.tsx`).
