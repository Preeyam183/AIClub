# 3D tour + "Ask about this place"

Listing pages show the assistant beside an available 3D tour. Ask "Is the living room bigger than the bedroom, and by how much?" and it answers with measured numbers, lights the two rooms up in the tour, and pans the camera to them.

## How it fits together

```
GLB tour ──► TourViewer ──► extractSceneFacts()  ──► rooms + furniture with sizes (metres)
                 ▲                                         │
                 │ highlight ids                           ▼
                 └──────────── ListingAssistant ◄── answerQuestion()  (in the browser, exact maths)
                                      │
                                      └─ optional fallback for signed-in users when enabled
                                         ──► Supabase Edge Function ──► Gemini (public listing facts)
```

- `src/lib/sceneFacts.ts` reads labelled rooms and objects out of a loaded tour. Room size = its floor's footprint. Furniture size = its bounding box in its own frame, so a rotated couch still reports length × depth.
- `src/lib/assistant.ts` handles comparisons (room vs room, object vs object, object vs room), "will a queen bed fit", biggest/smallest room, total area, what's in a room, and listing facts (rent, pets, laundry, parking, dates). It answers in metres with feet and inches. It never gives metres for a tour whose scale isn't verified.
- `src/components/TourViewer.tsx` shows room name labels, and highlights and pans to whatever the answer is about (rooms in green, furniture in orange).
- `src/components/ListingAssistant.tsx` is the chat. A size question asked before the tour has loaded opens the tour, waits for the measurements, then answers.

The optional Edge Function requires VITE_ASSISTANT_ENABLED=true in the frontend and GEMINI_API_KEY and optional RENTCHECK_GEMINI_MODEL in Supabase. It reads published listing facts from Postgres. The built-in assistant handles supported tour measurements and local demo answers. In the connected app, price estimates come from the hosted price-check function.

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
