# RentCheck NB: data pipeline

Collects New Brunswick / Rutgers housing data, cleans it into structured columns, and stores it in Supabase.

```
collect                          clean                          store (Supabase)
-------                          -----                          ----------------
Reddit (official API)      ─┐                                   raw_posts     original text, PII removed
FB posts shared w/ consent  ├─>  strip PII -> parse fields  ─>  listings      one column per field
Survey answers             ─┘    (regex, Claude if needed)      market_stats  RentCast ZIP benchmarks
RentCast API               ──────────────────────────────────>
```

## Setup
```
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env        # fill in keys
```
Apply the canonical [RentCheck migrations](../supabase/migrations) in filename order to the target project. The imported-catalog migration creates or upgrades the pipeline tables. Keep `SUPABASE_SERVICE_KEY` in this server-side environment.

## Run
```
python build_more_listings.py         # generate the supplemental curated listings
python run_pipeline.py --csv-only --sources curated
python run_pipeline.py --sources curated  # import curated rows and source tiers into Supabase
python run_pipeline.py                # load into Supabase
python run_pipeline.py --llm          # let Claude read posts regex can't
python run_pipeline.py --sources rentcast
python -m pytest -q                   # parser tests
```
Curated import uses `data/curated_listings.csv` when supplied and the original bundled snapshot otherwise. The generator supplies `data/more_listings.csv`; its tier definitions are tracked in `data/source_tiers.csv`. Rows upsert on `(source, source_id)`, and RentCast responses are cached.

Refresh the Vite demo catalog after generating the supplemental CSV:

```sh
python run_pipeline.py --csv-only --sources curated --snapshot ../src/data/imported-listings.json
```

## Sources and rules
| Source | How | Notes |
|---|---|---|
| Reddit (r/rutgers, r/NewBrunswickNJ) | Official API | Needs an approved Reddit app. Usernames never stored. |
| Facebook groups | Posters share their post via our form (consent = yes) | No scraping: there's no API for group posts, and Meta's terms ban it. |
| Survey | Same CSV format | Past rents = training data. |
| Zillow-type listings | RentCast API | Zillow's terms ban scraping; RentCast covers the same listings. |

The text collectors remove emails, phone numbers, and handles. The public app reads the projected `rentcheck_imported_catalog` view. Raw posts, notes, and the base listings table are restricted to backend access.

## `listings` columns
listing_kind (sublet / lease_takeover / room_for_rent / unit_for_rent / seeking), price_monthly, price_basis (per_room / per_unit), price_per_bed, bedrooms, bathrooms, rooms_available, square_feet, furnished, utilities_included, parking, in_unit_laundry, start_date, end_date, lease_months, complex_name, area, zip_code, latitude, longitude, nearest_campus, mi_to_nearest_campus, property_type, status, posted_at, parse_method, parse_confidence.

Use the `listings_for_model` view for training (sane prices, no "seeking" posts).
