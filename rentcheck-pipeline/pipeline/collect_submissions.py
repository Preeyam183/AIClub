"""Load posts people shared with us on purpose: Facebook group posts forwarded by the poster,
and survey answers. Facebook has no API for group posts and its terms ban scraping, so this
is the consent-based route.

Expected CSV columns (export from the Google Form / survey):
    submission_id, source, group_name, post_text, posted_date, consent
    source  = facebook_submitted | survey
    consent = yes  (rows without it are skipped)
"""
import csv
import hashlib
from pathlib import Path

from .clean import strip_pii

VALID = {"facebook_submitted", "survey"}


def collect(csv_path):
    path = Path(csv_path)
    if not path.exists():
        print(f"Submissions: skipped ({path} not found)")
        return []
    rows, skipped = [], 0
    with path.open(newline="", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            text = (r.get("post_text") or "").strip()
            source = (r.get("source") or "facebook_submitted").strip()
            if not text or source not in VALID or (r.get("consent") or "").strip().lower() not in ("yes", "y", "true"):
                skipped += 1
                continue
            sid = (r.get("submission_id") or "").strip() or hashlib.sha1(text.encode()).hexdigest()[:16]
            rows.append({
                "source": source,
                "source_id": sid,
                "community": (r.get("group_name") or "").strip() or None,
                "title": None,
                "body": strip_pii(text),
                "consent": True,
                "posted_at": (r.get("posted_date") or "").strip() or None,
            })
    print(f"Submissions: {len(rows)} loaded, {skipped} skipped (no consent / empty / bad source)")
    return rows
