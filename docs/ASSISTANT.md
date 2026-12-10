# 3D tour + "Ask about this place"

Signed-in renters can ask about any published RentCheck listing. The `assistant` Edge Function reads its public facts from Postgres, computes the market comparison with the same calculator as the price-check page, and sends this context to Gemini. The function returns Gemini’s answer and, when applicable, room or furniture IDs for the viewer to highlight.

The viewer extracts room floor footprints and furniture bounding boxes from labelled tours. Only measurements from tours marked as metric are included with the question. Load the tour before asking about a room. Measurements are estimates, and furniture fit still depends on clearance, doorways, and the usable space.

**Ask RentCheck** is on every renter and lister page except the admin portal and the listing forms. Questions about RentCheck, accounts, listing, safety and a particular listing are answered by built-in rules and never sent to Gemini, and neither is any message containing an email address. For signed-in renters, search turns and quick replies go to the `rental-search` Edge Function, and Gemini interprets the request; guests and the demo use the built-in rules for search. RentCheck applies the filters to the catalog and computes the match count, prices, and links. Price alerts still require the renter to review and save the alert.

Both functions require `GEMINI_API_KEY` on the hosted Supabase project and enforce the shared request quota before calling Gemini. `RENTCHECK_GEMINI_MODEL` overrides the default. The frontend uses the project's public Supabase configuration. Signed-in renters can also ask Gemini about the sample tour. Its answers use the illustrative model measurements. The sample tour can still be explored in demo mode.

## Demo apartments

`node scripts/create-demo-tour.mjs` builds a labelled sample apartment for each of the six demo listings (`public/tours/<listing-id>.glb`) matching its bedrooms and bathrooms. They are illustrative layouts, not the real units.

## What the chat can say about listing, photos and tours

These answers are rule-based entries in `src/lib/chatFeatures.ts`, so they work without Gemini and for guests. They were written from the implementation, and each claim below is checked by `src/lib/chatPlatformKnowledge.test.ts`.

| Topic | What the chat says | Source in the app |
| --- | --- | --- |
| Listing form | Required: title (5+ characters), listing type (Lease, Sublease or Rental), monthly rent ($1–$100,000), description (30+ characters), address, city, state, bedrooms, bathrooms, floor area, available-from date, display name, at least one photo. | `ListingFormPage.tsx`, `lib/listings.ts` |
| Photos | Up to 5; Take a photo (camera on phones), Choose photos, drag and drop; first photo is the cover (Make cover, arrows to reorder); big photos are resized; demo stores about 3 MB in the browser. | `lib/photos.ts` |
| Sublease | The same form with Listing type set to Sublease. | `ListingFormPage.tsx` |
| Tour studio (360°) | Makes panoramas from short phone videos in the browser, nothing uploaded. A saved tour lives in that browser's IndexedDB; for everyone to see it, the downloaded tour file must be added to `public/tours/360/<listing-id>/tour.json`. The chat does not claim it attaches to the listing for other people. | `TourStudioPage.tsx`, `panoStore.ts`, `PanoSection.tsx` |
| Measured 3D tour | One MP4/MOV (15–45 s, up to 40 MiB) uploaded from Edit listing, reconstructed by the hosted tour service, previewed and published by the owner. Only offered when `VITE_TOUR_UPLOADS_ENABLED` (or the legacy API origin) is set; otherwise the chat says processing is unavailable. Scale is unverified today, so measurement answers may be unavailable. | `TourEditor.tsx`, `lib/tours.ts`, `3D_TOUR_ARCHITECTURE.md` |
| Tours on property pages | RentCheck-posted listing pages show a 360° section (or a prompt to make one) and, where the tour service is connected, the 3D tour. Imported listings have no tours. | `ListingPage.tsx` |
| Landlord contact | Imported listings: a Contact the landlord panel with public business contact, visible after login (logged out it asks you to log in). RentCheck-posted: Contact the owner; the owner's own email and phone are not shown. | `ContactPanel.tsx`, `lib/contacts.ts` |

The chat never reads out a phone number or email, and messages containing an email address never reach Gemini. When a feature changes, edit its entry and run `npx vitest run src/lib/chatKnowledge.test.ts src/lib/chatPlatformKnowledge.test.ts`.

## What real tours need for the assistant to measure them

The reconstruction pipeline currently outputs an unlabelled mesh with **unverified scale** (see `3D_TOUR_ARCHITECTURE.md`). On those tours the assistant still answers listing questions and says it can't measure. To make real tours measurable, the CV pipeline should write these glTF extras (node `userData` in three.js) into `tour.glb`:

| Node | extras |
|---|---|
| scene | `{"rentcheck": {"schemaVersion": 2, "scale": "metric", "units": "m"}}`, only once scale is verified (e.g. from a known door width or the phone's AR depth) |
| each room | `{"kind": "room", "id": "bedroom", "label": "Bedroom"}`, with a child mesh named `floor` covering the room's floor |
| each furniture item | `{"kind": "object", "id": "bedroom-bed", "label": "Queen bed", "category": "bed"}` |

`services/ai/spatial/rooms.py` already labels video frames by room type with CLIP. The missing steps are: map those labels onto regions of the reconstructed floor, detect furniture (open-vocabulary detection on keyframes, lifted into 3D), and recover metric scale.

## How a message is routed

One chat serves renters and listers; there is no role to pick. Each message is read once by the built-in rules (`interpretLocally`), and that one reading is used by every rule-based step, in this order (`replyToRenter` in `src/lib/searchChat.ts`):

1. A reply to "Which place do you mean?".
2. Fair-housing refusals, then questions about a listing (`chatProperty.ts`), then questions about RentCheck itself (`chatFeatures.ts`). An explicit alert request skips these so a question can't swallow it.
3. Impossible amounts ("$50", "-900").
4. Price-drop alerts (`priceAlerts.ts`): an open alert question is answered, or a new alert request starts. This needs no Gemini, and it also ends a waiting search or bedroom question.
5. Only then Gemini (signed-in renters) or the built-in rules (guests, demo) read the message as a search.

"This property", "it", "here" and "the one I'm looking at" mean one listing, chosen once per turn: the page open now, else the place last discussed (`src/lib/chatContext.ts` holds the shared wording). A name or address in the message beats the open page. Opening a different page forgets the place discussed and any alert question waiting about another listing (`afterNavigation`). "My listing" means one posted from the signed-in account.

An alert's price is not a search budget. A posted listing's price is its total monthly rent, so a price with no stated basis is a total unless it also fits as a per-bed price, in which case the chat asks.

The chat never writes anything itself: saving an alert happens only when the renter chooses Save alert on a preview card, and the chat says "saved" only after that save succeeds. It can't turn alerts off, edit listings, or delete listings; it explains where to do those.
