# Source reliability tiers

Every listing carries a `source_tier` from 1 (most reliable) to 5 (don't trust). The price model only learns from Tiers 1–3 and active listings (`listings_for_model` view).

| Tier | What it is | Examples | Why we trust it this much |
|---|---|---|---|
| **1 · Official & first-party** | The price comes straight from whoever sets it, or a licensed provider | Rutgers housing rates and Rutgers-run apartments, the landlord's own website (Premier Properties, The Standard), RentCast API, HUD / Census | Nobody in between to get it wrong |
| **2 · School-partnered directories** | Listing sites Rutgers points students to, or that pull straight from the manager's system | Rutgers Off-Campus Housing (CollegePads), Places4Students, RentCafe | Landlords post themselves; Rutgers doesn't check every unit, and some go stale |
| **3 · Big marketplaces** | National listing sites | Apartments.com, ForRent, Redfin, Trulia, University Living | Good coverage, but lots of "starting at" teaser prices and old listings. We link and record by hand; we never scrape them |
| **4 · Peer posts** | Real people posting sublets | Reddit (official API), Facebook posts shared with us, team sheet, survey | Closest to what students really pay, but unverified; most scam attempts look like this |
| **5 · Don't use** | Unverified or scam-shaped | Craigslist, sites that mirror other people's listings, anyone asking for a deposit before a viewing | Only kept as labeled examples for the scam checker |

**Rules of thumb**
- A Tier 4 sublet that agrees with nearby Tier 1–2 prices is probably fine; one far below them gets the scam warning.
- If a listing appears in two places, keep the higher tier's price.
- A listing older than ~6 months or marked "starting at" should be treated one tier lower when you weigh it.
- Benchmarks (Rutgers on-campus rates, HUD) are Tier 1 but are not listings, so they don't go in the `listings` table.

Full list with domains: `data/source_tiers.csv`.
