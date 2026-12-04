// Turn the data pipeline's collected listings into the website's market listings.
//
//   node scripts/import-market-listings.mjs
//
// Reads  rentcheck-pipeline/data/{curated_listings,more_listings,source_tiers}.csv
// Writes src/data/market-listings.json and src/data/source-tiers.json
// Re-run after the pipeline collects new listings; the site picks them up on the next build.
import { readFile, writeFile } from 'node:fs/promises';

const DATA = new URL('../rentcheck-pipeline/data/', import.meta.url);
const OUT = new URL('../src/data/', import.meta.url);

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [header, ...body] = rows.filter(r => r.length > 1);
  return body.map(r => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}
const read = async name => parseCsv(await readFile(new URL(name, DATA), 'utf8'));

// Names used in the Nov 12 file -> names in source_tiers.csv
const ALIASES = { 'Rutgers Off-Campus Housing': 'Rutgers Off-Campus Housing (CollegePads)' };
const num = value => (value === '' || value == null ? null : Number(value));
const yes = value => /^(true|1|yes)$/i.test(String(value).trim());

const tiers = (await read('source_tiers.csv')).map(t => ({ ...t, tier: Number(t.tier) }));
const tierOf = name => tiers.find(t => t.source === (ALIASES[name] ?? name));

const rows = [...await read('curated_listings.csv'), ...await read('more_listings.csv')];
const seen = new Set();
const listings = [];
for (const r of rows) {
  const id = `nb-${r.source_id}`;
  if (seen.has(id)) continue;
  seen.add(id);
  const source = tierOf(r.community);
  const tier = num(r.source_tier) ?? source?.tier ?? 3;
  if (tier >= 5) continue; // never show "don't use" sources
  const [street, cityPart = 'New Brunswick'] = r.address.split(',').map(s => s.trim());
  const city = cityPart.replace(/\s+NJ.*$/, '') || 'New Brunswick';
  const beds = num(r.bedrooms);
  const bedLabel = beds == null ? 'Apartment' : beds === 0 ? 'Studio' : `${beds}-bedroom`;
  const perRoom = r.price_basis === 'per_room';
  const place = r.complex_name || street;
  const amenities = [
    yes(r.furnished) && 'Furnished',
    yes(r.utilities_included) && 'Utilities included',
    yes(r.parking) && 'Parking',
    yes(r.in_unit_laundry) && 'In-unit laundry',
  ].filter(Boolean);
  const collected = r.collected_on || '2026-11-12';
  const notes = r.notes ? r.notes.replace(/\s*;\s*/g, '. ').replace(/\.?$/, '.') : '';
  listings.push({
    id,
    owner_id: 'market',
    title: `${perRoom ? 'Room' : bedLabel} at ${place}`,
    description: [
      notes && notes.charAt(0).toUpperCase() + notes.slice(1),
      `Price as listed by ${r.community} on ${collected}${r.price_max ? `, ranging up to $${Number(r.price_max).toLocaleString('en-US')}` : ''}.`
        + ' Confirm the current price and availability with the landlord before applying.',
    ].filter(Boolean).join('\n\n'),
    address: street,
    city,
    state: 'NJ',
    neighborhood: r.area || r.nearest_campus || city,
    price: Math.round(num(r.price_monthly)),
    beds: beds ?? -1,
    baths: num(r.bathrooms) ?? 0,
    sqft: num(r.square_feet) ?? 0,
    listing_type: r.listing_kind === 'sublet' ? 'Sublease' : 'Lease',
    available_from: r.start_date || collected,
    available_to: null,
    amenities,
    images: [],
    host_name: r.community,
    status: (r.status || 'active') === 'inactive' ? 'rented' : 'published',
    created_at: `${collected}T12:00:00Z`,
    source: {
      name: r.community,
      tier,
      url: r.source_url || null,
      collectedOn: collected,
      priceBasis: perRoom ? 'per_room' : 'per_unit',
      priceMax: num(r.price_max),
      pricePerBed: num(r.price_per_bed),
      incomeRestricted: yes(r.income_restricted),
      nearestCampus: r.nearest_campus || null,
    },
  });
}

await writeFile(new URL('market-listings.json', OUT), JSON.stringify(listings, null, 1) + '\n');
await writeFile(new URL('source-tiers.json', OUT), JSON.stringify(tiers, null, 1) + '\n');
const byTier = listings.reduce((acc, l) => ({ ...acc, [l.source.tier]: (acc[l.source.tier] ?? 0) + 1 }), {});
console.log(`${listings.length} market listings (${listings.filter(l => l.status === 'published').length} available), by tier:`, byTier);
