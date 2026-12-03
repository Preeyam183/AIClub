"""Upsert rows into Supabase. Re-running is safe: rows are keyed on (source, source_id)."""
import csv
import json

from . import config


def _client():
    from supabase import create_client
    if not (config.SUPABASE_URL and config.SUPABASE_SERVICE_KEY):
        raise SystemExit("Set SUPABASE_URL and SUPABASE_SERVICE_KEY (service role key, never commit it)")
    return create_client(config.SUPABASE_URL, config.SUPABASE_SERVICE_KEY)


def _chunks(rows, n=500):
    for i in range(0, len(rows), n):
        yield rows[i:i + n]


def _dedupe(rows, keys):
    seen = {}
    for r in rows:
        seen[tuple(r.get(k) for k in keys)] = r
    return list(seen.values())


def load(raw_posts, listings, market_stats):
    sb = _client()
    raw_posts = _dedupe(raw_posts, ["source", "source_id"])
    listings = _dedupe(listings, ["source", "source_id"])
    market_stats = [m for m in _dedupe(market_stats, ["zip_code", "bedrooms", "rentcast_updated_at"])
                    if m.get("rentcast_updated_at")]
    for chunk in _chunks(raw_posts):
        sb.table("raw_posts").upsert(chunk, on_conflict="source,source_id").execute()
    for chunk in _chunks(listings):  # raw rows must exist first (foreign key)
        sb.table("listings").upsert(chunk, on_conflict="source,source_id").execute()
    for chunk in _chunks(market_stats):
        sb.table("market_stats").upsert(chunk, on_conflict="zip_code,bedrooms,rentcast_updated_at").execute()
    print(f"Supabase: upserted {len(raw_posts)} raw posts, {len(listings)} listings, {len(market_stats)} market rows")


def save_csv(raw_posts, listings, market_stats):
    """Local copy for checking results before (or instead of) loading."""
    config.DATA_DIR.mkdir(exist_ok=True)
    for name, rows in (("raw_posts", raw_posts), ("listings", listings), ("market_stats", market_stats)):
        if not rows:
            continue
        cols = sorted({k for r in rows for k in r})
        with (config.DATA_DIR / f"{name}.csv").open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=cols)
            w.writeheader()
            for r in rows:
                w.writerow({k: json.dumps(v) if isinstance(v, (dict, list)) else v for k, v in r.items()})
    print(f"CSV: wrote {config.DATA_DIR}/raw_posts.csv, listings.csv, market_stats.csv")
