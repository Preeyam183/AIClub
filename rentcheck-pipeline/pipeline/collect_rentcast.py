"""RentCast listings + ZIP market stats (covers what Zillow would have given us, legally).
Responses are cached in .cache/ so re-runs cost 0 API requests unless refresh=True."""
import hashlib
import json
import sys
import time

import requests

from . import config
from .clean import nearest_campus

BASE = "https://api.rentcast.io/v1"
KEEP = ["formattedAddress", "zipCode", "latitude", "longitude", "propertyType", "bedrooms", "bathrooms",
        "squareFootage", "yearBuilt", "status", "price", "listedDate", "removedDate", "lastSeenDate", "daysOnMarket"]


class _Budget:
    used = 0


def _get(endpoint, params, refresh):
    config.CACHE_DIR.mkdir(exist_ok=True)
    path = config.CACHE_DIR / (hashlib.md5((endpoint + json.dumps(params, sort_keys=True)).encode()).hexdigest() + ".json")
    if path.exists() and not refresh:
        return json.loads(path.read_text())
    if _Budget.used >= config.RENTCAST_MAX_REQUESTS_PER_RUN:
        sys.exit("RentCast: hit the per-run request cap")
    _Budget.used += 1
    r = requests.get(BASE + endpoint, params=params, timeout=30,
                     headers={"X-Api-Key": config.RENTCAST_API_KEY, "Accept": "application/json"})
    if r.status_code == 401:
        sys.exit("RentCast 401: key invalid or plan not activated")
    r.raise_for_status()
    path.write_text(r.text)
    time.sleep(0.2)
    return r.json()


def collect(refresh=False, include_inactive=True):
    if not config.RENTCAST_API_KEY:
        print("RentCast: skipped (set RENTCAST_API_KEY)")
        return [], [], []
    raw, listings = [], []
    for status in ["Active"] + (["Inactive"] if include_inactive else []):
        offset = 0
        while True:
            page = _get("/listings/rental/long-term", {
                "latitude": config.SEARCH_CENTER[0], "longitude": config.SEARCH_CENTER[1],
                "radius": config.SEARCH_RADIUS_MILES, "status": status, "limit": 500, "offset": offset}, refresh)
            for item in page:
                rec = {k: item.get(k) for k in KEEP}  # agent/office contact info dropped
                raw.append({"source": "rentcast", "source_id": item["id"], "community": None, "url": None,
                            "title": rec["formattedAddress"], "body": None, "raw_json": rec,
                            "consent": True, "posted_at": item.get("listedDate")})
                campus, miles = nearest_campus(item.get("latitude"), item.get("longitude"))
                beds = item.get("bedrooms")
                price = item.get("price")
                listings.append({
                    "source": "rentcast", "source_id": item["id"], "listing_kind": "unit_for_rent",
                    "price_monthly": price, "price_basis": "per_unit",
                    "price_per_bed": round(price / max(beds or 1, 1), 2) if price else None,
                    "bedrooms": beds, "bathrooms": item.get("bathrooms"), "square_feet": item.get("squareFootage"),
                    "zip_code": item.get("zipCode"), "latitude": item.get("latitude"), "longitude": item.get("longitude"),
                    "nearest_campus": campus, "mi_to_nearest_campus": miles, "property_type": item.get("propertyType"),
                    "status": (item.get("status") or "").lower() or None, "posted_at": item.get("listedDate"),
                    "parse_method": "api", "parse_confidence": 1.0,
                })
            if len(page) < 500:
                break
            offset += 500

    market = []
    for z in config.MARKET_ZIPS:
        data = _get("/markets", {"zipCode": z, "dataType": "Rental", "historyRange": 12}, refresh)
        rental = data.get("rentalData") or {}
        for b in rental.get("dataByBedrooms", []):
            market.append({
                "zip_code": z, "bedrooms": b.get("bedrooms"), "median_rent": b.get("medianRent"),
                "average_rent": b.get("averageRent"), "min_rent": b.get("minRent"), "max_rent": b.get("maxRent"),
                "median_rent_per_sqft": b.get("medianRentPerSquareFoot"), "total_listings": b.get("totalListings"),
                "rentcast_updated_at": (rental.get("lastUpdatedDate") or "")[:10] or None,
            })
    print(f"RentCast: {len(listings)} listings, {len(market)} market rows, {_Budget.used} paid requests")
    return raw, listings, market
