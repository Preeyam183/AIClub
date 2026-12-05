"""Builds data/more_listings.csv (listings collected Dec 3, 2026) in the same columns as
curated_listings.csv, plus source_tier and status."""
import csv, re

TODAY = "2026-12-03"
TIER_OF = {}  # community -> tier, filled from source_tiers.csv
for r in csv.DictReader(open("data/source_tiers.csv")):
    TIER_OF[r["source"]] = int(r["tier"])

rows = []
def add(sid, community, url, address, beds, price, *, pmax=None, basis="per_unit", baths=None, sqft=None,
        start=None, furnished=None, utils=None, parking=None, laundry=None, area=None, complex_name=None,
        kind="unit_for_rent", income=False, restricted=False, ptype=None, status="active", notes=""):
    rows.append(dict(source_id=sid, community=community, source_url=url, address=address, listing_kind=kind,
        price_monthly=price, price_max=pmax, price_basis=basis, bedrooms=beds, bathrooms=baths, square_feet=sqft,
        furnished=furnished, utilities_included=utils, parking=parking, in_unit_laundry=laundry, start_date=start,
        complex_name=complex_name, area=area, income_restricted=income, property_type=ptype, notes=notes,
        status=status, eligibility_restricted=restricted, source_tier=TIER_OF[community]))

# ---- Tier 1: landlord's own site --------------------------------------------------------
P = "Premier Properties of New Brunswick (own site)"
PU = "https://www.premierpropertiesofnewbrunswick.com/pricing-list"
premier = [  # address, area, unit, beds, price, occupancy, available
 ("191 Hamilton St", "Hamilton St", "Studio", 0, 1900, 2, "2027-06-01"),
 ("191 Hamilton St", "Hamilton St", "One-Bedroom", 1, 2475, 2, "2027-06-01"),
 ("191 Hamilton St", "Hamilton St", "One-Bedroom Duplex", 1, 2475, 2, "2027-06-01"),
 ("191 Hamilton St", "Hamilton St", "Two Bedroom", 2, 2885, 3, "2027-06-01"),
 ("191 Hamilton St", "Hamilton St", "Two Bedroom Premium & Duplex", 2, 3600, 4, "2027-01-04"),
 ("191 Hamilton St", "Hamilton St", "Three Bedroom", 3, 4200, 4, "2027-06-01"),
 ("17 Mine St", "Mine St", "Premium Spacious Studio", 0, 1900, 2, "2027-06-01"),
 ("17 Mine St", "Mine St", "One Bedroom", 1, 2475, 2, "2027-06-01"),
 ("17 Mine St", "Mine St", "Two Bedroom", 2, 3600, 4, "2027-06-01"),
 ("15 Union St", "Union St", "Premium Studio", 0, 1650, 2, "2027-06-01"),
 ("15 Union St", "Union St", "One Bedroom", 1, 1725, 1, "2027-06-01"),
 ("15 Union St", "Union St", "Two Bedroom", 2, 2600, 2, "2027-06-01"),
 ("32 Union St", "Union St", "Standard Studio", 0, 1650, 2, "2027-01-04"),
 ("32 Union St", "Union St", "Premium Studio", 0, 1800, 2, None),
 ("40 Union St", "Union St", "Studio", 0, 1495, 2, "2027-01-04"),
 ("50 Union St", "Union St", "Standard Studio", 0, 1275, 1, "2027-06-01"),
 ("50 Union St", "Union St", "One Bedroom", 1, 1700, 2, "2027-06-01"),
 ("6 Sicard St", "College Ave", "Standard Studio", 0, 1695, 2, "2027-06-01"),
 ("6 Sicard St", "College Ave", "Premium Studio", 0, 1800, 2, "2027-06-01"),
 ("6 Sicard St", "College Ave", "Premium One Bedroom", 1, 1875, 2, "2027-06-01"),
 ("205 Easton Ave", "Easton Ave", "Penthouse Studio", 0, 2200, 2, "2027-06-01"),
 ("205 Easton Ave", "Easton Ave", "Premium One Bedroom with bonus den", 1, 2550, 2, "2027-01-04"),
 ("205 Easton Ave", "Easton Ave", "Two Bedroom", 2, 3600, 4, "2027-06-01"),
 ("276 Hamilton St", "Hamilton St", "Jr. Studio", 0, 1210, 1, "2027-06-01"),
 ("276 Hamilton St", "Hamilton St", "Studio", 0, 1385, 2, "2027-06-01"),
 ("276 Hamilton St", "Hamilton St", "Premium New Construction Studio", 0, 1575, 2, "2027-06-01"),
 ("276 Hamilton St", "Hamilton St", "One Bedroom", 1, 1650, 2, "2027-06-01"),
 ("276 Hamilton St", "Hamilton St", "Premium One Bedroom", 1, 1850, 2, "2027-06-01"),
 ("15 Maple St", None, "One Bedroom", 1, 1975, None, "2027-06-01"),
 ("15 Maple St", None, "Two Bedroom", 2, 2650, None, "2027-06-01"),
 ("15 Maple St", None, "Three Bedroom", 3, 3300, None, "2027-06-01"),
 ("76 Louis St", None, "Studio", 0, 1475, None, None),
 ("76 Louis St", None, "One Bedroom", 1, 1750, None, None),
 ("76 Louis St", None, "Two Bedroom", 2, 2200, None, None),
]
for addr, area, unit, beds, price, occ, avail in premier:
    sid = "premier-" + re.sub(r"[^a-z0-9]+", "-", f"{addr} {unit}".lower()).strip("-")
    occ_note = f"up to {occ} {'person' if occ == 1 else 'people'}" if occ else "occupancy not stated"
    add(sid, P, PU, f"{addr}, New Brunswick, NJ 08901", beds, price, start=avail, utils=False, area=area,
        status="active" if avail or "Louis" not in addr else "inactive",
        notes=f"{unit}; {occ_note}; utilities not included" + ("; marked Not Available" if "Louis" in addr else ""))

J = "Rutgers IPO - Faculty & Staff Housing"
for kind, price in [("Standard", 2370), ("Updated", 2480)]:
    add(f"rutgers-johnson-{kind.lower()}", J, "https://ipo.rutgers.edu/fssth/johnson-apartments",
        "Johnson Apartments, Busch Campus, Piscataway, NJ 08854", 2, price, baths=1, furnished=True, utils=True,
        area="Busch", complex_name="Johnson Apartments", restricted=True, start="2027-01-01",
        notes=f"{kind} 2BR/1BA; fully furnished, all utilities + internet + TV included; Rutgers-run housing for faculty, staff and grad students")

# ---- Tier 2: school-partnered / manager-posted directories ------------------------------
C = "Rutgers Off-Campus Housing (CollegePads)"
for name, beds, price, sqft, avail in [("Loft Studio Flat", 0, 1600, 425, "2026-06-01"), ("1 Bedroom", 1, 1700, 500, "2026-06-01"),
                                      ("2 Bedroom", 2, 2000, 650, "2026-06-01"), ("3 Bedroom", 3, 3200, 850, "2026-06-01")]:
    add(f"och-130-easton-{beds}br", C, "https://www.rentcollegepads.com/city/new-brunswick-nj/listings/130-easton-60760",
        "130 Easton Ave, New Brunswick, NJ 08901", beds, price, baths=1, sqft=sqft, start=avail, area="Easton Ave",
        complex_name="130 Easton", notes=f"{name}; new construction between Prosper and Mine St")
for name, beds, price, avail in [("One Bedroom", 1, 2500, "2026-08-01"), ("Two Bedroom", 2, 3500, "2027-06-01"), ("Three Bedroom", 3, 4300, "2027-06-01")]:
    add(f"och-50-easton-{beds}br", C, "https://www.rentcollegepads.com/city/new-brunswick-nj/listings/the-residence-at-50-easton-234778",
        "50 Easton Ave, New Brunswick, NJ 08901", beds, price, baths=2, start=avail, area="Easton Ave",
        complex_name="The Residence at 50 Easton", notes=f"{name}; Reward Realty Group, 18-unit building")
add("p4s-93-easton", "Places4Students (Rutgers)", "https://www.places4students.com/schools/1196/listings/properties/131483",
    "93 Easton Ave, New Brunswick, NJ 08901", 4, 650, pmax=885, basis="per_room", area="Easton Ave",
    notes="Per person; two 4-bedroom apartments of mostly doubles (8 and 7 people); central AC")

# ---- Tier 3: large listing marketplaces (linked, not scraped) ----------------------------
A = "Apartments.com"
for name, beds, sqft, price in [("Birch", 1, 840, 1795), ("Aspen", 1, 640, 2035), ("Cedar", 2, 1025, 2195)]:
    add(f"acom-princeton-gardens-{name.lower()}", A, "https://www.apartments.com/princeton-gardens-piscataway-nj/fvleytr/",
        "7 Princeton Rd, Piscataway, NJ 08854", beds, price, baths=1, sqft=sqft, area="Piscataway",
        complex_name="Princeton Gardens", notes=f"{name} plan, starting price; near Livingston")
for beds, price in [(1, 2710), (2, 3860)]:
    add(f"acom-renaissance-plaza-{beds}br", A, "https://www.apartments.com/downtown-new-brunswick-new-brunswick-nj/luxury/",
        "1 Richmond St, New Brunswick, NJ 08901", beds, price, laundry=True, area="Downtown",
        complex_name="Renaissance Plaza Square", notes="Starting price; pool, gym, in-unit W/D")
for beds, price in [(0, 2398), (1, 2793), (2, 3641)]:
    add(f"acom-quincy-{beds}br", A, "https://www.apartments.com/downtown-new-brunswick-new-brunswick-nj/luxury/",
        "120 Neilson St, New Brunswick, NJ 08901", beds, price, area="Downtown", complex_name="The Quincy",
        notes="Total monthly price incl. required fees; studio row inferred from listing layout, verify")
add("acom-aspire", A, "https://www.apartments.com/the-aspire-new-brunswick-nj/r29zjj3/", "135 Somerset St, New Brunswick, NJ 08901",
    None, 2200, sqft=600, area="Somerset St", complex_name="The Aspire", notes="Starting price, 600-1200 sq ft units; next to the train station")
for beds, price in [(1, 1680), (2, 2270)]:
    add(f"acom-10-landing-{beds}br", A, "https://www.apartments.com/easton-avenue-park-new-brunswick-nj/student-housing/",
        "10 Landing Ln, New Brunswick, NJ 08901", beds, price, area="Easton Ave", complex_name="10 Landing Lane", notes="Starting price")
add("acom-869-gates", A, "https://www.apartments.com/off-campus-housing/nj/piscataway/rutgers-university-livingston-campus/houses/",
    "869 Gates Ave, Piscataway, NJ 08854", 4, 3800, baths=2, sqft=1440, area="Piscataway", ptype="House",
    notes="Total monthly price incl. required fees")
add("acom-8-charlton", A, "https://www.apartments.com/off-campus-housing/nj/piscataway/rutgers-university-livingston-campus/houses/",
    "8 Charlton Ave, Piscataway, NJ 08854", 4, 3000, baths=2, sqft=2000, area="Piscataway", ptype="House",
    notes="For rent by owner")
F = "ForRent.com"
FU = "https://www.forrent.com/find/nj/piscataway/college-rutgers-university-livingston-campus/apartment"
for beds, price in [(0, 805), (1, 863), (2, 1611)]:
    add(f"forrent-sterling-village-{beds}br", F, FU, "1 Sterling Dr, Piscataway, NJ 08854", beds, price, area="Piscataway",
        complex_name="Sterling Village", notes="Starting price; far below area rents, likely age- or income-restricted, verify before using", status="unverified")
add("forrent-park-ridge-manor-1br", F, FU, "304 S 2nd Ave, Highland Park, NJ 08904", 1, 1895, area="Highland Park",
    complex_name="Park Ridge Manor", notes="1 month free advertised")
add("forrent-410-randolphville-studio", F, FU, "410 S Randolphville Rd, Piscataway, NJ 08854", 0, 1919, baths=1, area="Piscataway")
add("forrent-70-international-3br", F, FU, "70 International Ave Unit B, Piscataway, NJ 08854", 3, 2500, baths=1, area="Piscataway")
add("forrent-53-carman-5br", F, FU, "53 Carman St, New Brunswick, NJ 08901", 5, 4000, baths=2, notes="Floor 2 unit")
add("redfin-parktowne-11-raritan", "Redfin", "https://www.redfin.com/NJ/Highland-Park/Parktowne-Apartments/apartment/177405729",
    "11 Raritan Ave, Highland Park, NJ 08904", 1, 2189, baths=1, sqft=785, area="Highland Park", complex_name="Parktowne Apartments")
add("trulia-parktowne-1119-raritan", "Trulia", "https://www.trulia.com/building/parktowne-apartments-1119-raritan-ave-highland-park-nj-08904-2008524490",
    "1119 Raritan Ave, Highland Park, NJ 08904", 1, 2290, baths=1, sqft=800, area="Highland Park", complex_name="Parktowne Apartments")
add("trulia-raritan-landing", "Trulia", "https://www.trulia.com/building/raritan-landing-apartments-481-s-2nd-ave-highland-park-nj-08904-2750824374",
    "481 S 2nd Ave, Highland Park, NJ 08904", None, 1795, utils=True, area="Highland Park", complex_name="Raritan Landing",
    notes="Rent includes garbage, gas, heat, water; 0 units open at time of collection", status="inactive")

# ---- derived columns -------------------------------------------------------------------
CA = {"College Ave", "Easton Ave", "Hamilton St", "Mine St", "Union St", "George St", "New St", "Somerset St", "Downtown"}
for r in rows:
    m = re.search(r"\b(08\d{3})\b", r["address"]); r["zip_code"] = m.group(1) if m else None
    r["nearest_campus"] = "College Ave" if r["area"] in CA else ("Livingston" if r["area"] == "Piscataway" else
                          "Busch" if r["area"] == "Busch" else "Cook/Douglass" if r["area"] == "Highland Park" else None)
    p, b = r["price_monthly"], r["bedrooms"]
    r["price_per_bed"] = p if r["price_basis"] == "per_room" else (round(p / max(b, 1), 2) if b is not None else None)
    r["collected_on"] = TODAY

cols = ["source_id", "community", "source_tier", "source_url", "address", "listing_kind", "price_monthly", "price_max",
        "price_basis", "bedrooms", "bathrooms", "square_feet", "furnished", "utilities_included", "parking", "in_unit_laundry",
        "start_date", "complex_name", "area", "income_restricted", "property_type", "notes", "nearest_campus", "zip_code",
        "price_per_bed", "status", "collected_on", "eligibility_restricted"]
assert len({r["source_id"] for r in rows}) == len(rows), "duplicate ids"
with open("data/more_listings.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=cols); w.writeheader(); w.writerows(rows)
from collections import Counter
print(len(rows), "listings;", dict(sorted(Counter(r["source_tier"] for r in rows).items())))
