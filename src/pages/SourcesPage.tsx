import { Link } from 'react-router-dom';
import { ExternalLink, ShieldCheck } from 'lucide-react';
import { marketListings, sourceTiers, TIERS } from '../lib/sources';

const ALIASES: Record<string, string> = { 'Rutgers Off-Campus Housing': 'Rutgers Off-Campus Housing (CollegePads)' };

/** The source tier list: how reliable each place we collect listings from is, and why. */
export function SourcesPage() {
  const counts = new Map<string, number>();
  for (const listing of marketListings) {
    if (listing.status !== 'published' || !listing.source) continue;
    const name = ALIASES[listing.source.name] ?? listing.source.name;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const available = marketListings.filter(item => item.status === 'published').length;
  const latest = marketListings.reduce((max, item) => item.source && item.source.collectedOn > max ? item.source.collectedOn : max, '');

  return <div className="page-width interior-page sources-page">
    <p className="eyebrow"><ShieldCheck size={14} /> SOURCE TIERS</p>
    <h1>Where every listing comes from.</h1>
    <p className="page-description">
      Every place on RentCheck carries a tier from 1 (most reliable) to 5 (don’t trust). Right now there are {available} available
      listings collected from {counts.size} sources, last checked {latest ? new Date(`${latest}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : 'recently'}.
      Our fair-price checks only learn from Tiers 1–3.
    </p>

    <ol className="tier-list">
      {[1, 2, 3, 4, 5].map(tier => {
        const rows = sourceTiers.filter(source => source.tier === tier);
        const listed = rows.reduce((sum, source) => sum + (counts.get(source.source) ?? 0), 0);
        return <li key={tier} className={`tier-row tier-${tier}`}>
          <div className="tier-head">
            <span className={`tier-number tier-${tier}`} aria-hidden="true">{tier}</span>
            <div>
              <h2>Tier {tier}: {TIERS[tier].name}</h2>
              <p>{TIERS[tier].blurb}</p>
            </div>
            {tier <= 3 && <span className="tier-count">{listed} listing{listed === 1 ? '' : 's'}</span>}
          </div>
          {rows.length > 0 && <table className="tier-table">
            <thead><tr><th scope="col">Source</th><th scope="col">Why this tier</th><th scope="col">How we use it</th><th scope="col" className="num">Listings</th></tr></thead>
            <tbody>{rows.map(source => <tr key={source.source}>
              <td><strong>{source.source}</strong><small>{source.domain}</small></td>
              <td>{source.why_this_tier}</td>
              <td>{source.how_we_use_it}</td>
              <td className="num">{counts.get(source.source) ?? '—'}</td>
            </tr>)}</tbody>
          </table>}
        </li>;
      })}
    </ol>

    <section className="tier-rules">
      <h2>Rules of thumb before you pay anything</h2>
      <ul>
        <li>A sublease that matches nearby Tier 1–2 prices is probably fine. One far below them gets a warning.</li>
        <li>If a place appears on two sources, trust the higher tier’s price.</li>
        <li>Prices marked “from” are starting prices. Ask what the unit you’d actually get costs.</li>
        <li>Never send a deposit by Zelle, wire or gift card before you’ve seen the place in person.</li>
      </ul>
      <p className="muted">Listings come from public pages, recorded by hand or through licensed APIs. We never scrape sites whose terms forbid it. <Link className="text-link" to="/">Browse places <ExternalLink size={13} /></Link></p>
    </section>
  </div>;
}
