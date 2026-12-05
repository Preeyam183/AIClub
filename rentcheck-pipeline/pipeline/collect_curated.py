"""Load hand-collected listings from public sources:
    data/curated_listings.csv  (64 listings, Nov 12 2026)
    data/more_listings.csv     (67 listings, Dec 3 2026)
Columns already match the `listings` table. Each row gets a source_tier (1 = most reliable)
from data/source_tiers.csv when the CSV doesn't carry one."""
import csv
import json
from pathlib import Path
from urllib.parse import urlsplit

from .config import DATA_DIR

FILES = (DATA_DIR / "curated_listings.csv", DATA_DIR / "more_listings.csv")
TIERS_CSV = DATA_DIR / "source_tiers.csv"

# Names used in the Nov 12 file -> names in source_tiers.csv
ALIASES = {
    "Rutgers Off-Campus Housing": "Rutgers Off-Campus Housing (CollegePads)",
    "The Standard (Landmark)": "The Standard (Landmark)",
    "RentCafe": "RentCafe",
    "University Living": "University Living",
}

NUM = {"price_monthly", "price_max", "price_per_bed", "bedrooms", "bathrooms"}
INT = {"square_feet", "source_tier"}
BOOL = {"furnished", "utilities_included", "parking", "in_unit_laundry", "income_restricted", "eligibility_restricted"}
LISTING_COLS = NUM | INT | BOOL | {"listing_kind", "price_basis", "start_date", "complex_name", "area", "address",
                                   "zip_code", "nearest_campus", "property_type", "source_url", "notes", "status"}


def _val(k, v):
    if v in ("", None):
        return False if k in ("income_restricted", "eligibility_restricted") else None
    if k in NUM:
        return float(v)
    if k in INT:
        return int(float(v))
    if k in BOOL:
        return str(v).strip().lower() in ("true", "1", "yes")
    return v


def load_tier_table(path=TIERS_CSV):
    with Path(path).open(newline="", encoding="utf-8-sig") as file:
        return [{**row, "tier": int(row["tier"])} for row in csv.DictReader(file)]


def source_rows(path):
    with path.open(newline="", encoding="utf-8-sig") as file:
        yield from csv.DictReader(file)


def collect(paths=FILES):
    tiers = {row["source"]: row["tier"] for row in load_tier_table()}
    raw, listings, seen = [], [], set()
    for csv_path in (paths,) if isinstance(paths, (str, Path)) else paths:
        for source in source_rows(Path(csv_path)):
            if not source.get("source_id"):
                raise ValueError(f"Missing source_id in {csv_path}")
            sid = "site-" + source["source_id"].removeprefix("site-")
            if sid in seen:
                raise ValueError(f"Duplicate source_id {sid} in {csv_path}")
            seen.add(sid)
            community = source.get("community") or None
            tier = tiers.get(ALIASES.get(community, community), 4)
            row = {key: _val(key, source.get(key)) for key in LISTING_COLS}
            row.update({
                "source": "property_site", "source_id": sid, "parse_method": "manual",
                "parse_confidence": 1.0, "posted_at": source.get("collected_on") or None,
                "status": row["status"] or "active", "source_tier": row["source_tier"] or tier,
            })
            if row["status"] not in {"active", "inactive", "rented", "expired"}:
                raise ValueError(f"Invalid status for {sid}: {row['status']}")
            if row["source_url"]:
                url = urlsplit(row["source_url"])
                if url.scheme != "https" or not url.hostname or url.username or url.password:
                    raise ValueError(f"Invalid source URL for {sid}")
            raw.append({
                "source": row["source"], "source_id": sid, "community": community,
                "url": row["source_url"], "title": row["address"], "body": row["notes"],
                "raw_json": source, "consent": True, "posted_at": row["posted_at"],
            })
            listings.append(row)
    print(f"Curated: {len(listings)} listings")
    return raw, listings


SNAPSHOT_COLUMNS = (
    "source", "source_id", "source_url", "address", "complex_name", "area", "zip_code",
    "nearest_campus", "listing_kind", "price_monthly", "price_max", "price_basis", "price_per_bed",
    "bedrooms", "bathrooms", "square_feet", "start_date", "furnished", "income_restricted", "eligibility_restricted", "source_tier", "status",
)


def save_snapshot(path, raw, listings):
    names = {row["source_id"]: row["community"] for row in raw}
    public_rows = [
        {**{key: row[key] for key in SNAPSHOT_COLUMNS},
         "source_name": names[row["source_id"]] or "Property website",
         "checked_on": row["posted_at"]}
        for row in listings
        if row["source"] == "property_site" and row["status"] == "active"
           and row["listing_kind"] in ("sublet", "lease_takeover", "room_for_rent", "unit_for_rent")
           and (row["source_url"] or "").startswith("https://")
    ]
    Path(path).write_text(json.dumps(public_rows, indent=2) + "\n")
