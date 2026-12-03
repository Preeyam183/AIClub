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
In Supabase: SQL Editor -> paste `supabase/migrations/001_rentcheck_schema.sql` -> Run.

## Run
```
python run_pipeline.py --csv-only     # check results in data/ first
python run_pipeline.py                # load into Supabase
python run_pipeline.py --llm          # let Claude read posts regex can't
python run_pipeline.py --sources rentcast
python -m pytest -q                   # parser tests
```
Re-running is safe: rows upsert on (source, source_id), and RentCast responses are cached.

## Sources and rules
| Source | How | Notes |
|---|---|---|
| Reddit (r/rutgers, r/NewBrunswickNJ) | Official API | Needs an approved Reddit app. Usernames never stored. |
| Facebook groups | Posters share their post via our form (consent = yes) | No scraping: there's no API for group posts, and Meta's terms ban it. |
| Survey | Same CSV format | Past rents = training data. |
| Zillow-type listings | RentCast API | Zillow's terms ban scraping; RentCast covers the same listings. |

Emails, phone numbers and @handles are removed before anything is saved. `raw_posts` is private (service key only); `listings` and `market_stats` are read-only for the app.

## `listings` columns
listing_kind (sublet / lease_takeover / room_for_rent / unit_for_rent / seeking), price_monthly, price_basis (per_room / per_unit), price_per_bed, bedrooms, bathrooms, rooms_available, square_feet, furnished, utilities_included, parking, in_unit_laundry, start_date, end_date, lease_months, complex_name, area, zip_code, latitude, longitude, nearest_campus, mi_to_nearest_campus, property_type, status, posted_at, parse_method, parse_confidence.

Use the `listings_for_model` view for training (sane prices, no "seeking" posts).
