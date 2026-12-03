"""Collect housing posts from Rutgers / New Brunswick subreddits via Reddit's official API.

Needs a Reddit app (script type) approved under Reddit's Responsible Builder Policy.
Usernames are never stored; emails/phones/handles are stripped from text.
"""
import time

import requests

from . import config
from .clean import is_housing_post, strip_pii

TOKEN_URL = "https://www.reddit.com/api/v1/access_token"
API = "https://oauth.reddit.com"


def _token():
    r = requests.post(TOKEN_URL, auth=(config.REDDIT_CLIENT_ID, config.REDDIT_CLIENT_SECRET),
                      data={"grant_type": "client_credentials"},
                      headers={"User-Agent": config.REDDIT_USER_AGENT}, timeout=30)
    r.raise_for_status()
    return r.json()["access_token"]


def collect(limit_per_query=100):
    if not (config.REDDIT_CLIENT_ID and config.REDDIT_CLIENT_SECRET):
        print("Reddit: skipped (set REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET)")
        return []
    headers = {"Authorization": f"bearer {_token()}", "User-Agent": config.REDDIT_USER_AGENT}
    seen, rows = set(), []
    for sub in config.SUBREDDITS:
        for q in config.REDDIT_QUERIES:
            r = requests.get(f"{API}/r/{sub}/search", headers=headers, timeout=30, params={
                "q": q, "restrict_sr": 1, "sort": "new", "t": config.REDDIT_LOOKBACK, "limit": limit_per_query})
            if r.status_code == 429:
                time.sleep(10)
                continue
            r.raise_for_status()
            for child in r.json()["data"]["children"]:
                p = child["data"]
                text = f"{p.get('title', '')}\n{p.get('selftext', '')}"
                if p["id"] in seen or p.get("removed_by_category") or not is_housing_post(text):
                    continue
                seen.add(p["id"])
                rows.append({
                    "source": "reddit",
                    "source_id": p["id"],
                    "community": f"r/{p['subreddit']}",
                    "url": "https://www.reddit.com" + p["permalink"],
                    "title": strip_pii(p.get("title")),
                    "body": strip_pii(p.get("selftext")),
                    "consent": True,  # public post collected through the official API
                    "posted_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(p["created_utc"])),
                })
            time.sleep(1)  # stay far under the rate limit
    print(f"Reddit: {len(rows)} housing posts from {', '.join(config.SUBREDDITS)}")
    return rows
