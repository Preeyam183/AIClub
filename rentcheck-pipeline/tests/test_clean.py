from datetime import date

from pipeline.clean import is_housing_post, parse_regex, strip_pii

TODAY = date(2026, 11, 12)


def test_sublet_standard():
    r = parse_regex("Subletting my room at The Standard for spring semester! $1,150/month, "
                    "4br 4ba, furnished, utilities included. DM me or text 732-555-0199", TODAY)
    assert r["listing_kind"] == "sublet"
    assert r["price_monthly"] == 1150
    assert r["bedrooms"] == 4 and r["bathrooms"] == 4
    assert r["furnished"] is True and r["utilities_included"] is True
    assert r["complex_name"] == "The Standard" and r["zip_code"] == "08901"
    assert r["start_date"] == "2027-01-01" and r["end_date"] == "2027-05-31"
    assert r["price_basis"] == "per_room" and r["price_per_bed"] == 1150


def test_date_range_and_per_room():
    r = parse_regex("Room available on Hamilton St, $850 per room + utilities, Jan 5 - May 20. 3 bed 1 bath house", TODAY)
    assert r["listing_kind"] == "room_for_rent"
    assert r["price_monthly"] == 850 and r["price_basis"] == "per_room"
    assert r["utilities_included"] is False
    assert r["start_date"] == "2027-01-05" and r["end_date"] == "2027-05-20"
    assert r["area"] == "Hamilton St" and r["nearest_campus"] == "College Ave"


def test_seeking_post():
    r = parse_regex("LF a sublet near Busch for summer, budget around $900", TODAY)
    assert r["listing_kind"] == "seeking"
    assert r["nearest_campus"] == "Busch"


def test_ignores_deposit():
    r = parse_regex("Lease takeover 2br apt in Highland Park. Security deposit $500. Rent is $1,900/mo", TODAY)
    assert r["listing_kind"] == "lease_takeover"
    assert r["price_monthly"] == 1900
    assert r["zip_code"] == "08904"


def test_studio_and_sqft():
    r = parse_regex("Studio for rent near College Ave, 450 sq ft, $1,300/month, unfurnished", TODAY)
    assert r["bedrooms"] == 0 and r["square_feet"] == 450 and r["furnished"] is False


def test_past_semester_survey():
    r = parse_regex("Paid $1,050/mo for my room at Verve last spring, 4br 4ba, furnished", TODAY)
    assert r["start_date"] == "2026-01-01" and r["end_date"] == "2026-05-31"
    assert r["price_basis"] == "per_room" and r["price_per_bed"] == 1050


def test_pii_stripped():
    t = strip_pii("email me at jdoe23@scarletmail.rutgers.edu or (732) 555-0199, ig @jdoe, u/jdoe")
    assert "jdoe" not in t and "555" not in t


def test_relevance():
    assert is_housing_post("Anyone subletting for spring?")
    assert not is_housing_post("Best dining hall on Busch?")
