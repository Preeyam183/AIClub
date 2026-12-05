"""Upsert rows into Supabase. Re-running is safe: rows are keyed on (source, source_id)."""
import csv
import json
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from . import config


def _dedupe(rows, keys):
    seen = {}
    for row in rows:
        seen[tuple(row.get(key) for key in keys)] = row
    return list(seen.values())


def _upload(payload):
    url = config.SUPABASE_URL.rstrip("/") + "/functions/v1/catalog-import"
    request = Request(url, method="POST", data=json.dumps(payload, allow_nan=False).encode(), headers={
        "Content-Type": "application/json",
        "x-rentcheck-import-token": config.RENTCHECK_IMPORT_TOKEN,
    })
    try:
        with urlopen(request, timeout=40) as response:
            return json.load(response)
    except HTTPError as error:
        raise RuntimeError(f"Catalog import rejected (HTTP {error.code}): {error.read(4096).decode(errors='replace')}") from error


def load(raw_posts, listings, market_stats, source_tiers=()):
    if not (config.SUPABASE_URL.startswith("https://") and config.RENTCHECK_IMPORT_TOKEN):
        raise SystemExit("Set SUPABASE_URL and RENTCHECK_IMPORT_TOKEN for the existing AIClub project")
    identity = ("source", "source_id")
    def record_key(row):
        return tuple(row[key] for key in identity)
    raw = {record_key(row): row for row in raw_posts}
    offers = _dedupe(listings, identity)
    if any(record_key(row) not in raw for row in offers):
        raise ValueError("Every listing needs its source record")
    unmatched = [raw[key] for key in raw.keys() - {record_key(row) for row in offers}]
    market = _dedupe([row for row in market_stats if row.get("rentcast_updated_at")],
                     ("zip_code", "bedrooms", "rentcast_updated_at"))
    groups = [("offers", offers), ("raw", unmatched), ("market", market),
              ("tiers", _dedupe(source_tiers, ("source",)))]
    totals = {"inserted": 0, "updated": 0, "unchanged": 0, "rejected": 0}
    for group, rows in groups:
        for start in range(0, len(rows), 50):
            batch = rows[start:start + 50]
            payload = {name: [] for name, _ in groups}
            payload[group] = batch
            if group == "offers":
                payload["raw"] = [raw[record_key(row)] for row in batch]
            try:
                report = _upload(payload)
            except RuntimeError:
                totals["rejected"] += len(batch)
                print(f"Committed so far: {totals}. Rejected {group} records {start + 1}–{start + len(batch)}.")
                raise
            for name in ("inserted", "updated", "unchanged"):
                totals[name] += report[name]
    print(f"Supabase import: {totals}")
    return totals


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
