# 3D tour + "Ask about this place"

Signed-in renters can ask about any published RentCheck listing. The `assistant` Edge Function reads its public facts from Postgres, computes the market comparison with the same calculator as the price-check page, and sends this context to Gemini. The function returns Gemini’s answer and, when applicable, room or furniture IDs for the viewer to highlight.

The viewer extracts room floor footprints and furniture bounding boxes from labelled tours. Only measurements from tours marked as metric are included with the question. Load the tour before asking about a room. Measurements are estimates, and furniture fit still depends on clearance, doorways, and the usable space.

**Ask RentCheck** is on every renter and lister page except the admin portal and the listing forms. Questions about RentCheck, accounts, listing, safety and a particular listing are answered by built-in rules and never sent to Gemini, and neither is any message containing an email address. For signed-in renters, search turns and quick replies go to the `rental-search` Edge Function, and Gemini interprets the request; guests and the demo use the built-in rules for search. RentCheck applies the filters to the catalog and computes the match count, prices, and links. Price alerts still require the renter to review and save the alert.

Both functions require `GEMINI_API_KEY` on the hosted Supabase project and enforce the shared request quota before calling Gemini. `RENTCHECK_GEMINI_MODEL` overrides the default. The frontend uses the project's public Supabase configuration. Signed-in renters can also ask Gemini about the sample tour. Its answers use the illustrative model measurements. The sample tour can still be explored in demo mode.

## Demo apartments

`node scripts/create-demo-tour.mjs` builds a labelled sample apartment for each of the six demo listings (`public/tours/<listing-id>.glb`) matching its bedrooms and bathrooms. They are illustrative layouts, not the real units.

## What real tours need for the assistant to measure them

The reconstruction pipeline currently outputs an unlabelled mesh with **unverified scale** (see `3D_TOUR_ARCHITECTURE.md`). On those tours the assistant still answers listing questions and says it can't measure. To make real tours measurable, the CV pipeline should write these glTF extras (node `userData` in three.js) into `tour.glb`:

| Node | extras |
|---|---|
| scene | `{"rentcheck": {"schemaVersion": 2, "scale": "metric", "units": "m"}}`, only once scale is verified (e.g. from a known door width or the phone's AR depth) |
| each room | `{"kind": "room", "id": "bedroom", "label": "Bedroom"}`, with a child mesh named `floor` covering the room's floor |
| each furniture item | `{"kind": "object", "id": "bedroom-bed", "label": "Queen bed", "category": "bed"}` |

`services/ai/spatial/rooms.py` already labels video frames by room type with CLIP. The missing steps are: map those labels onto regions of the reconstructed floor, detect furniture (open-vocabulary detection on keyframes, lifted into 3D), and recover metric scale.
