# Supplemental curated listings

Run `python build_more_listings.py` from this directory. It uses the tracked source-tier definitions and generates `data/more_listings.csv`. Then run the curated import or snapshot refresh in the [pipeline README](README.md). The shared [imported-catalog migration](../supabase/migrations/202612030001_rentcheck_imported_catalog.sql) installs the source tiers and the public catalog view.
