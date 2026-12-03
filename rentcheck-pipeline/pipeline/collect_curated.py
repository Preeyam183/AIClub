"""Load hand-collected listings from public sources:
    data/curated_listings.csv  (64 listings, Nov 12 2026)
    data/more_listings.csv     (67 listings, Dec 3 2026)
Columns already match the `listings` table. Each row gets a source_tier (1 = most reliable)
from data/source_tiers.csv when the CSV doesn't carry one."""
import csv
import json
from pathlib import Path

FILES = ["data/curated_listings.csv", "data/more_listings.csv"]
TIERS_CSV = "data/source_tiers.csv"

# Names used in the Nov 12 file -> names in source_tiers.csv
ALIASES = {
    "Rutgers Off-Campus Housing": "Rutgers Off-Campus Housing (CollegePads)",
    "The Standard (Landmark)": "The Standard (Landmark)",
    "RentCafe": "RentCafe",
    "University Living": "University Living",
}

NUM = {"price_monthly", "price_max", "price_per_bed", "bedrooms", "bathrooms"}
INT = {"square_feet", "source_tier"}
BOOL = {"furnished", "utilities_included", "parking", "in_unit_laundry", "income_restricted"}
LISTING_COLS = NUM | INT | BOOL | {"listing_kind", "price_basis", "start_date", "complex_name", "area", "address",
                                   "zip_code", "nearest_campus", "property_type", "source_url", "notes", "status"}


def _val(k, v):
    if v in ("", None):
        return False if k == "income_restricted" else None
    if k in NUM:
        return float(v)
    if k in INT:
        return int(float(v))
    if k in BOOL:
        return v.strip().lower() in ("true", "1", "yes")
    return v


def load_tiers(path=TIERS_CSV):
    p = Path(path)
    if not p.exists():
        return {}
    return {r["source"]: int(r["tier"]) for r in csv.DictReader(p.open(newline="", encoding="utf-8"))}


def collect(paths=FILES):
    tiers = load_tiers()
    raw, listings, seen = [], [], set()
    for csv_path in [paths] if isinstance(paths, str) else paths:
        path = Path(csv_path)
        if not path.exists():
            print(f"Curated: skipped ({path} not found)")
            continue
        n = 0
        with path.open(newline="", encoding="utf-8") as f:
            for r in csv.DictReader(f):
                sid = "site-" + r["source_id"]
                if sid in seen:
                    continue
                seen.add(sid)
                community = r.get("community") or ""
                if not r.get("source_tier"):
                    r["source_tier"] = str(tiers.get(ALIASES.get(community, community), 3))
                if not r.get("status"):
                    r["status"] = "active"
                raw.append({"source": "property_site", "source_id": sid, "community": community or None,
                            "url": r.get("source_url"), "title": r.get("address"), "body": r.get("notes") or None,
                            "raw_json": json.loads(json.dumps(r)), "consent": True,
                            "posted_at": r.get("collected_on") or None})
                row = {k: _val(k, r.get(k)) for k in LISTING_COLS}
                row.update({"source": "property_site", "source_id": sid, "parse_method": "manual",
                            "parse_confidence": 1.0, "posted_at": r.get("collected_on") or None})
                listings.append(row)
                n += 1
        print(f"Curated: {n} listings from {path}")
    return raw, listings


def load_tier_table():
    """Rows for the public.source_tiers table."""
    p = Path(TIERS_CSV)
    if not p.exists():
        return []
    return [{**r, "tier": int(r["tier"])} for r in csv.DictReader(p.open(newline="", encoding="utf-8"))]
