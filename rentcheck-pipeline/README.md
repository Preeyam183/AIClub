# RentCheck listing data

The existing AIClub Supabase project is the catalog’s source of truth. The two tracked curated CSVs contain 131 rental offers. Source reliability and attribution are in **data/source_tiers.csv**.

## Validate or import

    python3 run_pipeline.py --csv-only --sources curated
    python3 run_pipeline.py --csv-only --sources curated --snapshot ../src/data/imported-listings.json
    python3 run_pipeline.py --sources curated

Run these commands from this directory. The hosted import needs the project’s HTTPS SUPABASE_URL and the same RENTCHECK_IMPORT_TOKEN stored in the project’s Edge Function secrets. Set the token when enabling scheduled or command-line imports. It is independent of the frontend key. The importer sends batches, reports inserts, updates, unchanged rows, and rejected batches, and upserts on source and external ID. A rejected batch is rolled back. Re-running the import safely resumes the remaining work.

The tracked CSVs are the original curated data. The build_more_listings.py script generates supplemental listings. Other collection paths can use a licensed RentCast feed, approved Reddit API access, or consented direct submissions. Install requirements.txt for those collectors or the Python tests.

## Storage

Offers reference normalized property locations and their original source records. Unknown values and independent prices per room or unit are preserved. The frontend reads the rentcheck_imported_catalog view, which exposes catalog fields from property sites and licensed feeds. Private source records and notes stay accessible through authorized backend operations. Price checks use recent, unrestricted offers from tiers 1–3.
