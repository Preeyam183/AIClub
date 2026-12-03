"""RentCheck NB data pipeline: collect -> clean -> store.

    python run_pipeline.py --csv-only                  # collect + clean, write data/*.csv, no Supabase
    python run_pipeline.py                             # also upsert into Supabase
    python run_pipeline.py --sources reddit,rentcast   # pick sources
    python run_pipeline.py --llm                       # use Claude for posts regex can't read well
"""
import argparse

from pipeline import clean, collect_reddit, collect_rentcast, collect_submissions, load_supabase


def build_listing(raw, use_llm):
    text = "\n".join(filter(None, [raw.get("title"), raw.get("body")]))
    row = clean.parse_post(text, use_llm=use_llm)
    row.update({"source": raw["source"], "source_id": raw["source_id"], "posted_at": raw.get("posted_at")})
    return row


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sources", default="reddit,submissions,rentcast")
    ap.add_argument("--submissions-csv", default="data/submissions.csv")
    ap.add_argument("--llm", action="store_true")
    ap.add_argument("--refresh", action="store_true", help="re-pull RentCast instead of using cache")
    ap.add_argument("--csv-only", action="store_true")
    args = ap.parse_args()
    sources = {s.strip() for s in args.sources.split(",")}

    raw, listings, market = [], [], []

    text_raw = []
    if "reddit" in sources:
        text_raw += collect_reddit.collect()
    if "submissions" in sources:
        text_raw += collect_submissions.collect(args.submissions_csv)
    for r in text_raw:
        listing = build_listing(r, args.llm)
        if listing["listing_kind"] == "unknown" and listing["price_monthly"] is None:
            continue  # not actually a listing
        raw.append(r)
        listings.append(listing)

    if "rentcast" in sources:
        rc_raw, rc_listings, market = collect_rentcast.collect(refresh=args.refresh)
        raw += rc_raw
        listings += rc_listings

    print(f"\nTotal: {len(raw)} raw, {len(listings)} listings, {len(market)} market rows")
    load_supabase.save_csv(raw, listings, market)
    if not args.csv_only:
        load_supabase.load(raw, listings, market)


if __name__ == "__main__":
    main()
