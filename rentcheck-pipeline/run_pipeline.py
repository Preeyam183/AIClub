"""RentCheck NB data pipeline: collect -> clean -> store.

    python run_pipeline.py --csv-only                  # collect + clean, write data/*.csv, no Supabase
    python run_pipeline.py                             # also upsert into Supabase
    python run_pipeline.py --sources reddit,rentcast   # pick sources
    python run_pipeline.py --llm                       # use Claude for posts regex can't read well
"""
import argparse

from pipeline import collect_curated, load_supabase


def build_listing(raw, use_llm):
    from pipeline import clean

    text = "\n".join(filter(None, [raw.get("title"), raw.get("body")]))
    row = clean.parse_post(text, use_llm=use_llm)
    row.update({"source": raw["source"], "source_id": raw["source_id"], "posted_at": raw.get("posted_at")})
    return row


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sources", default="curated,reddit,submissions,rentcast")
    ap.add_argument("--submissions-csv", default="data/submissions.csv")
    ap.add_argument("--llm", action="store_true")
    ap.add_argument("--refresh", action="store_true", help="re-pull RentCast instead of using cache")
    ap.add_argument("--csv-only", action="store_true")
    ap.add_argument("--snapshot", help="write a public curated JSON snapshot to this path")
    args = ap.parse_args()
    sources = {s.strip() for s in args.sources.split(",")}

    unknown = sources - {"curated", "reddit", "submissions", "rentcast"}
    if unknown:
        ap.error(f"Unknown sources: {', '.join(sorted(unknown))}")
    if args.snapshot and (sources != {"curated"} or not args.csv_only):
        ap.error("--snapshot requires --csv-only --sources curated")

    raw, listings, market = [], [], []
    if "curated" in sources:
        raw, listings = collect_curated.collect()

    text_raw = []
    if "reddit" in sources:
        from pipeline import collect_reddit
        text_raw += collect_reddit.collect()
    if "submissions" in sources:
        from pipeline import collect_submissions
        text_raw += collect_submissions.collect(args.submissions_csv)
    for r in text_raw:
        listing = build_listing(r, args.llm)
        if listing["listing_kind"] == "unknown" and listing["price_monthly"] is None:
            continue  # not actually a listing
        raw.append(r)
        listings.append(listing)

    if "rentcast" in sources:
        from pipeline import collect_rentcast
        rc_raw, rc_listings, market = collect_rentcast.collect(refresh=args.refresh)
        raw += rc_raw
        listings += rc_listings

    print(f"\nTotal: {len(raw)} raw, {len(listings)} listings, {len(market)} market rows")
    load_supabase.save_csv(raw, listings, market)
    if args.snapshot:
        if not listings:
            ap.error("No curated listings available to build the snapshot")
        collect_curated.save_snapshot(args.snapshot, raw, listings)
    if not args.csv_only:
        tiers = collect_curated.load_tier_table() if "curated" in sources else []
        load_supabase.load(raw, listings, market, tiers)


if __name__ == "__main__":
    main()
