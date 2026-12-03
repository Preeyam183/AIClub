# Add-on: more listings + source tiers (Dec 3, 2026)

Copy these into `rentcheck-pipeline/` (same folder layout):

| File | What it is |
|---|---|
| `data/more_listings.csv` | 67 new listings (Tier 1: 36, Tier 2: 8, Tier 3: 23) across New Brunswick, Piscataway and Highland Park |
| `data/source_tiers.csv` | Every source we use, its tier, and why |
| `SOURCE_TIERS.md` | The tier system explained for the team |
| `supabase/migrations/002_source_tiers.sql` | Adds `source_tier` to `listings`, a `source_tiers` table, and limits the model view to Tiers 1–3 |
| `pipeline/collect_curated.py` | **Replaces** the old one: loads both CSVs and fills in tiers for the Nov 12 rows |
| `build_more_listings.py` | Script that regenerates `more_listings.csv` (edit it to add rows) |

Then run `python run_pipeline.py --csv-only --sources curated` and check `data/listings.csv`.
