import json

from pipeline import collect_curated, load_supabase


def test_tracked_curated_rows_and_public_snapshot(tmp_path):
    raw, listings = collect_curated.collect()
    assert len(raw) == len(listings) == 131
    assert len({row["source_id"] for row in listings}) == 131
    assert {1, 2, 3}.issubset({row["source_tier"] for row in listings})
    assert all(row["parse_method"] == "manual" for row in listings)
    path = tmp_path / "snapshot.json"
    collect_curated.save_snapshot(path, raw, listings)
    snapshot = json.loads(path.read_text())
    assert snapshot
    assert all("notes" not in row and "raw_json" not in row for row in snapshot)
    assert all(row["source_url"].startswith("https://") for row in snapshot)


def test_curated_load_sends_atomic_batches_and_reports_results(monkeypatch):
    calls = []
    monkeypatch.setattr(load_supabase.config, "SUPABASE_URL", "https://example.test")
    monkeypatch.setattr(load_supabase.config, "RENTCHECK_IMPORT_TOKEN", "test-token")

    def upload(batch):
        calls.append(batch)
        assert {row["source_id"] for row in batch["offers"]} == {row["source_id"] for row in batch["raw"]}
        return {"inserted": len(batch["offers"]), "updated": 0, "unchanged": 0}

    monkeypatch.setattr(load_supabase, "_upload", upload)
    raw, offers = collect_curated.collect()
    assert load_supabase.load(raw, offers, [])["inserted"] == 131
    assert [len(batch["offers"]) for batch in calls] == [50, 50, 31]
