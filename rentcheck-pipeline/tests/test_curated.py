import json

from pipeline import collect_curated, load_supabase


def test_curated_fallback_and_public_snapshot(tmp_path, monkeypatch):
    missing = tmp_path / "curated_listings.csv"
    monkeypatch.setattr(collect_curated, "FILES", (missing,))
    raw, listings = collect_curated.collect([missing])
    assert len(raw) == len(listings) == 64
    assert len({row["source_id"] for row in listings}) == 64
    assert {1, 2, 3}.issubset({row["source_tier"] for row in listings})
    assert all(row["parse_method"] == "manual" for row in listings)
    path = tmp_path / "snapshot.json"
    collect_curated.save_snapshot(path, raw, listings)
    snapshot = json.loads(path.read_text())
    assert snapshot
    assert all("notes" not in row and "raw_json" not in row for row in snapshot)
    assert all(row["source_url"].startswith("https://") for row in snapshot)


def test_bulk_payload_groups_rows_with_the_same_keys():
    calls = []

    class Client:
        def table(self, name):
            self.name = name
            return self

        def upsert(self, rows, on_conflict):
            calls.append((self.name, rows, on_conflict))
            return self

        def execute(self):
            return None

    common = {"source": "survey", "source_id": "a"}
    with_address = {"source": "property_site", "source_id": "b", "address": "Sample"}
    load_supabase._upsert(Client(), "listings", [common, with_address], "source,source_id")
    assert calls == [
        ("listings", [common], "source,source_id"),
        ("listings", [with_address], "source,source_id"),
    ]
