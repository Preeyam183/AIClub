"""Upsert rows into Supabase. Re-running is safe: rows are keyed on (source, source_id)."""
import csv
from collections import defaultdict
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


def _upsert(client, table, rows, conflict_columns):
    # PostgREST bulk inserts expect the same keys in each row. Payloads from
    # curated, parsed, and RentCast sources populate different columns.
    groups = defaultdict(list)
    for row in rows:
        groups[tuple(sorted(row))].append(row)
    for group in groups.values():
        for chunk in _chunks(group):
            client.table(table).upsert(chunk, on_conflict=conflict_columns).execute()


def load(raw_posts, listings, market_stats, source_tiers=()):
    sb = _client()
    raw_posts = _dedupe(raw_posts, ["source", "source_id"])
    listings = _dedupe(listings, ["source", "source_id"])
    market_stats = [m for m in _dedupe(market_stats, ["zip_code", "bedrooms", "rentcast_updated_at"])
                    if m.get("rentcast_updated_at")]
    _upsert(sb, "raw_posts", raw_posts, "source,source_id")
    _upsert(sb, "listings", listings, "source,source_id")
    _upsert(sb, "market_stats", market_stats, "zip_code,bedrooms,rentcast_updated_at")
    _upsert(sb, "source_tiers", source_tiers, "source")
    print(f"Supabase: upserted {len(raw_posts)} raw posts, {len(listings)} listings, {len(market_stats)} market rows")


def save_csv(raw_posts, listings, market_stats):
    """Local copy for checking results before (or instead of) loading."""
    config.DATA_DIR.mkdir(exist_ok=True)
    written = []
    for name, rows in (("raw_posts", raw_posts), ("listings", listings), ("market_stats", market_stats)):
        if not rows:
            continue
        cols = sorted({k for r in rows for k in r})
        written.append(f"{name}.csv")
        with (config.DATA_DIR / f"{name}.csv").open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=cols)
            w.writeheader()
            for r in rows:
                w.writerow({k: json.dumps(v) if isinstance(v, (dict, list)) else v for k, v in r.items()})
    print(f"CSV: wrote {', '.join(written)} to {config.DATA_DIR}" if written else "CSV: no rows to write")
