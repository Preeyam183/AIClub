"""Shared settings. Secrets come from environment variables (see .env.example)."""
import os
from pathlib import Path

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
CACHE_DIR = ROOT / ".cache"

SUPABASE_URL = os.getenv("SUPABASE_URL", "")
RENTCHECK_IMPORT_TOKEN = os.getenv("RENTCHECK_IMPORT_TOKEN", "")
RENTCAST_API_KEY = os.getenv("RENTCAST_API_KEY", "")
REDDIT_CLIENT_ID = os.getenv("REDDIT_CLIENT_ID", "")
REDDIT_CLIENT_SECRET = os.getenv("REDDIT_CLIENT_SECRET", "")
REDDIT_USER_AGENT = os.getenv("REDDIT_USER_AGENT", "rentcheck-nb/0.1 (Rutgers AI Club student project)")
ANTHROPIC_API_KEY = os.getenv("ANTHROPIC_API_KEY", "")
LLM_MODEL = os.getenv("LLM_MODEL", "claude-haiku-5-5")

# Where to look on Reddit
SUBREDDITS = ["rutgers", "NewBrunswickNJ"]
REDDIT_QUERIES = ["sublet", "sublease", "lease takeover", "room for rent", "apartment", "roommate"]
REDDIT_LOOKBACK = "year"  # hour, day, week, month, year, all

# RentCast search area (downtown New Brunswick, ~3.5 mi covers all campuses)
SEARCH_CENTER = (40.4960, -74.4460)
SEARCH_RADIUS_MILES = 3.5
MARKET_ZIPS = ["08901", "08854", "08904"]
RENTCAST_MAX_REQUESTS_PER_RUN = 15

# Approximate campus anchor points (double-check on a map)
CAMPUSES = {
    "College Ave": (40.5030, -74.4518),
    "Cook/Douglass": (40.4800, -74.4370),
    "Busch": (40.5232, -74.4584),
    "Livingston": (40.5237, -74.4363),
}
