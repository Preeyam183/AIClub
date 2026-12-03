"""Turn messy housing posts into structured rows.

Two parsers:
  parse_regex(text)  - free, fast, handles the common phrasings
  parse_llm(text)    - optional, uses Claude for posts regex can't read well

Also strips personal info (emails, phone numbers, @handles) before anything is stored.
"""
import json
import math
import re
from datetime import date

from . import config

# ---------------------------------------------------------------- privacy
EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
PHONE_RE = re.compile(r"(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}")
HANDLE_RE = re.compile(r"(?<!\w)@\w{2,}|\bu/\w+")


def strip_pii(text):
    if not text:
        return text
    text = EMAIL_RE.sub("[email removed]", text)
    text = PHONE_RE.sub("[phone removed]", text)
    return HANDLE_RE.sub("[user removed]", text)


# ---------------------------------------------------------------- places
# keyword -> (area, zip, nearest campus). Extend as the team finds more.
PLACES = {
    "the standard": ("The Standard", "08901", "College Ave"),
    "the yard": ("The Yard", "08901", "College Ave"),
    "verve": ("Verve", "08901", "College Ave"),
    "the vue": ("The Vue", "08901", "College Ave"),
    "aspire": ("Aspire", "08901", "College Ave"),
    "easton ave": ("Easton Ave", "08901", "College Ave"),
    "hamilton st": ("Hamilton St", "08901", "College Ave"),
    "college ave": ("College Ave", "08901", "College Ave"),
    "union st": ("Union St", "08901", "College Ave"),
    "mine st": ("Mine St", "08901", "College Ave"),
    "somerset st": ("Somerset St", "08901", "College Ave"),
    "george st": ("George St", "08901", "College Ave"),
    "highland park": ("Highland Park", "08904", "Cook/Douglass"),
    "cook": ("Cook/Douglass", "08901", "Cook/Douglass"),
    "douglass": ("Cook/Douglass", "08901", "Cook/Douglass"),
    "livingston": ("Livingston", "08854", "Livingston"),
    "busch": ("Busch", "08854", "Busch"),
    "piscataway": ("Piscataway", "08854", "Busch"),
}
COMPLEXES = {"The Standard", "The Yard", "Verve", "The Vue", "Aspire"}
ZIP_RE = re.compile(r"\b(0890[1-6]|08854)\b")

# ---------------------------------------------------------------- fields
MONEY = r"\$\s?(\d{1,2},?\d{3}|\d{3,4})(?:\.\d{2})?"
PRICE_RE = re.compile(
    MONEY + r"\s*(?:/|per|a|each)?\s*(month|mo|mth|room|person|bed|br)?", re.I)
PRICE_NO_DOLLAR_RE = re.compile(r"\b(\d{3,4})\s*(?:/|per)\s*(month|mo|room|person)\b", re.I)
BEDS_RE = re.compile(r"\b(\d)\s*(?:br|bd|bed(?:room)?s?|b(?=\s*/?\s*\d\s*ba))\b", re.I)
BATHS_RE = re.compile(r"\b(\d(?:\.5)?)\s*(?:ba|bath(?:room)?s?)\b", re.I)
SQFT_RE = re.compile(r"\b(\d{3,4})\s*(?:sq\.?\s?ft|sqft|square feet)\b", re.I)
ROOMS_AVAIL_RE = re.compile(r"\b(\d|one|two|three)\s+(?:rooms?|spots?|beds?)\s+(?:available|open|left)", re.I)
WORDNUM = {"one": 1, "two": 2, "three": 3}

MONTHS = {m: i for i, m in enumerate(
    ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}
MONTH_PAT = r"(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?"
RANGE_RE = re.compile(
    MONTH_PAT + r"\s*(\d{1,2})?(?:st|nd|rd|th)?,?\s*(\d{4})?\s*(?:-|–|to|through|thru|until|till)\s*"
    + MONTH_PAT + r"\s*(\d{1,2})?(?:st|nd|rd|th)?,?\s*(\d{4})?", re.I)
SEMESTERS = {"spring": (1, 5), "summer": (6, 8), "fall": (9, 12)}


def _has(text, *words):
    return any(re.search(r"\b" + w + r"\b", text, re.I) for w in words)


def _flag(text, yes, no):
    """True if a 'yes' phrase appears, False if a 'no' phrase appears, else None."""
    if any(re.search(p, text, re.I) for p in no):
        return False
    if any(re.search(p, text, re.I) for p in yes):
        return True
    return None


def classify_kind(text):
    t = text.lower()
    if _has(t, "looking for", "lf", "iso", "in search of", "need a (?:room|place|sublet)", "seeking"):
        return "seeking"
    if _has(t, "lease takeover", "take over (?:my|the|a) lease", "lease transfer", "leasing my spot"):
        return "lease_takeover"
    if _has(t, "sublet", "sublease", "subletting", "subleasing", "sub-let", "sub-lease"):
        return "sublet"
    if _has(t, "room for rent", "room available", "rooms available", "spot available", "roommate wanted"):
        return "room_for_rent"
    if _has(t, "apartment for rent", "for rent", "unit available", "house for rent"):
        return "unit_for_rent"
    return "unknown"


def _month_num(s):
    return MONTHS.get(s.lower()[:3])


def parse_dates(text, today=None):
    today = today or date.today()
    m = RANGE_RE.search(text)
    if m:
        m1, d1, y1, m2, d2, y2 = m.groups()
        mo1, mo2 = _month_num(m1), _month_num(m2)
        yr1 = int(y1) if y1 else (today.year if mo1 >= today.month - 1 else today.year + 1)
        yr2 = int(y2) if y2 else (yr1 if mo2 >= mo1 else yr1 + 1)
        start = date(yr1, mo1, int(d1) if d1 else 1)
        if d2:
            end = date(yr2, mo2, int(d2))
        else:  # end of that month
            nxt = date(yr2 + (mo2 == 12), mo2 % 12 + 1, 1)
            end = date.fromordinal(nxt.toordinal() - 1)
        return start, end
    for name, (a, b) in SEMESTERS.items():
        sm = re.search(name + r"\s*(?:semester|term|'?\s*(\d{2,4}))?", text, re.I)
        if sm and _has(text, name):
            yr = sm.group(1)
            if yr:
                yr = int(yr) + (2000 if len(yr) == 2 else 0)
            elif re.search(r"\b(last|past|previous)\s+" + name, text, re.I):
                yr = today.year if b < today.month else today.year - 1
            else:
                yr = today.year if a >= today.month else today.year + 1
            end_month = date(yr + (b == 12), b % 12 + 1, 1)
            return date(yr, a, 1), date.fromordinal(end_month.toordinal() - 1)
    return None, None


def parse_price(text):
    """Returns (price, basis). Picks the first monthly-looking amount."""
    for m in PRICE_RE.finditer(text):
        amount = float(m.group(1).replace(",", ""))
        unit = (m.group(2) or "").lower()
        window = text[max(0, m.start() - 25): m.end() + 25].lower()
        if any(w in window for w in ("deposit", "security", "fee", "utilities are", "electric")) and not unit:
            continue
        if not 200 <= amount <= 15000:
            continue
        if unit in ("room", "person", "bed") or re.search(r"per (room|person|bed)|each|/room|(my|a|the|1) room", window):
            return amount, "per_room"
        return amount, "unknown"
    m = PRICE_NO_DOLLAR_RE.search(text)
    if m:
        basis = "per_room" if m.group(2).lower() in ("room", "person") else "unknown"
        return float(m.group(1)), basis
    return None, None


def find_place(text):
    t = text.lower()
    for key, (area, zip_code, campus) in PLACES.items():
        if re.search(r"\b" + re.escape(key) + r"\b", t):
            return area, zip_code, campus
    z = ZIP_RE.search(text)
    return (None, z.group(1) if z else None, None)


KEY_FIELDS = ["price_monthly", "bedrooms", "start_date", "area", "listing_kind"]


def parse_regex(text, today=None):
    text = text or ""
    kind = classify_kind(text)
    price, basis = parse_price(text)
    beds = BEDS_RE.search(text)
    beds = float(beds.group(1)) if beds else (0.0 if _has(text, "studio") else None)
    baths = BATHS_RE.search(text)
    sqft = SQFT_RE.search(text)
    rooms = ROOMS_AVAIL_RE.search(text)
    rooms = rooms.group(1).lower() if rooms else None
    rooms = WORDNUM.get(rooms, int(rooms) if rooms and rooms.isdigit() else None)
    if rooms is None and kind in ("sublet", "room_for_rent") and _has(text, "room", "my spot", "1 spot"):
        rooms = 1
    start, end = parse_dates(text, today)
    area, zip_code, campus = find_place(text)

    if basis == "unknown" and kind in ("sublet", "room_for_rent", "lease_takeover") and (rooms == 1):
        basis = "per_room"

    row = {
        "listing_kind": kind,
        "price_monthly": price,
        "price_basis": basis or "unknown",
        "bedrooms": beds,
        "bathrooms": float(baths.group(1)) if baths else None,
        "rooms_available": rooms,
        "square_feet": int(sqft.group(1)) if sqft else None,
        "furnished": _flag(text, [r"\bfurnished\b", r"comes with (?:a )?(?:bed|desk|furniture)"],
                           [r"\bunfurnished\b", r"not furnished"]),
        "utilities_included": _flag(text, [r"utilities (?:are )?included", r"incl(?:udes|uding)? utilities", r"all.inclusive"],
                                    [r"utilities (?:not included|extra|separate)", r"\+ ?utilities", r"plus utilities"]),
        "parking": _flag(text, [r"parking (?:included|available|spot)", r"free parking", r"\bparking\b"],
                         [r"no parking", r"parking not"]),
        "in_unit_laundry": _flag(text, [r"in.unit (?:laundry|washer)", r"washer.{0,10}dryer in (?:the )?unit", r"w/d in unit"],
                                 [r"no (?:in.unit )?laundry", r"laundromat"]),
        "start_date": start.isoformat() if start else None,
        "end_date": end.isoformat() if end else None,
        "lease_months": round((end - start).days / 30.4) if start and end else None,
        "complex_name": area if area in COMPLEXES else None,
        "area": area,
        "zip_code": zip_code,
        "nearest_campus": campus,
    }
    row["price_per_bed"] = _per_bed(row)
    found = sum(row[k] not in (None, "unknown") for k in KEY_FIELDS)
    row["parse_confidence"] = round(found / len(KEY_FIELDS), 2)
    row["parse_method"] = "regex"
    return row


def _per_bed(row):
    p = row.get("price_monthly")
    if p is None:
        return None
    if row.get("price_basis") == "per_room":
        return p
    beds = row.get("bedrooms")
    if row.get("price_basis") == "per_unit" and beds:
        return round(p / max(beds, 1), 2)
    return None


# ---------------------------------------------------------------- LLM fallback
LLM_FIELDS = {
    "listing_kind": {"type": "string", "enum": ["sublet", "lease_takeover", "room_for_rent", "unit_for_rent", "seeking", "unknown"]},
    "price_monthly": {"type": ["number", "null"], "description": "monthly rent in USD"},
    "price_basis": {"type": "string", "enum": ["per_room", "per_unit", "unknown"]},
    "bedrooms": {"type": ["number", "null"], "description": "total bedrooms in the unit, 0 for studio"},
    "bathrooms": {"type": ["number", "null"]},
    "rooms_available": {"type": ["integer", "null"]},
    "square_feet": {"type": ["integer", "null"]},
    "furnished": {"type": ["boolean", "null"]},
    "utilities_included": {"type": ["boolean", "null"]},
    "parking": {"type": ["boolean", "null"]},
    "in_unit_laundry": {"type": ["boolean", "null"]},
    "start_date": {"type": ["string", "null"], "description": "YYYY-MM-DD"},
    "end_date": {"type": ["string", "null"], "description": "YYYY-MM-DD"},
    "area": {"type": ["string", "null"], "description": "street, neighborhood or complex name"},
}


def parse_llm(text, today=None):
    """Structured extraction with Claude. Only call when regex confidence is low."""
    import anthropic
    today = today or date.today()
    client = anthropic.Anthropic(api_key=config.ANTHROPIC_API_KEY)
    msg = client.messages.create(
        model=config.LLM_MODEL,
        max_tokens=600,
        tools=[{"name": "save_listing", "description": "Save the structured listing.",
                "input_schema": {"type": "object", "properties": LLM_FIELDS, "required": list(LLM_FIELDS)}}],
        tool_choice={"type": "tool", "name": "save_listing"},
        messages=[{"role": "user", "content":
                   f"Today is {today.isoformat()}. Extract the housing details from this New Brunswick / Rutgers post. "
                   f"Use null when the post doesn't say. Don't guess prices.\n\n<post>\n{text[:4000]}\n</post>"}],
    )
    row = next(b.input for b in msg.content if b.type == "tool_use")
    area, zip_code, campus = find_place(row.get("area") or text)
    row.update({"area": area or row.get("area"), "zip_code": zip_code, "nearest_campus": campus,
                "complex_name": area if area in COMPLEXES else None, "parse_method": "llm"})
    try:
        s, e = date.fromisoformat(row["start_date"]), date.fromisoformat(row["end_date"])
        row["lease_months"] = round((e - s).days / 30.4)
    except (TypeError, ValueError):
        row["lease_months"] = None
    row["price_per_bed"] = _per_bed(row)
    found = sum(row.get(k) not in (None, "unknown") for k in KEY_FIELDS)
    row["parse_confidence"] = round(found / len(KEY_FIELDS), 2)
    return row


def parse_post(text, use_llm=False, min_confidence=0.6, today=None):
    row = parse_regex(text, today)
    if use_llm and config.ANTHROPIC_API_KEY and row["parse_confidence"] < min_confidence:
        try:
            return parse_llm(text, today)
        except Exception as e:  # keep the regex result if the API call fails
            print(f"  LLM parse failed, keeping regex result: {e}")
    return row


def is_housing_post(text):
    """Cheap relevance filter so we don't store random r/rutgers posts."""
    return bool(re.search(
        r"sublet|sublease|lease|rent|room|apartment|\bapt\b|housing|roommate|bedroom|\bbr\b|studio", text or "", re.I))


# ---------------------------------------------------------------- geo
def haversine_miles(a, b):
    lat1, lon1, lat2, lon2 = map(math.radians, (*a, *b))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 3958.8 * 2 * math.asin(math.sqrt(h))


def nearest_campus(lat, lng):
    if lat is None or lng is None:
        return None, None
    name, dist = min(((n, haversine_miles((lat, lng), p)) for n, p in config.CAMPUSES.items()), key=lambda x: x[1])
    return name, round(dist, 2)
