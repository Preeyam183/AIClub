import type { SkateDeck } from "@/components/ui/skate-deck-rail";
import { checkFairPrice, type Verdict } from "./fairPrice";
import type { Listing } from "./types";

// Each listing is drawn as a door hanger on the same tall 238 x 1000 canvas the rail expects.
const W = 238, H = 1000;

const THEME: Record<Verdict, { bg: string; ink: string; band: string; label: string }> = {
  good_deal:    { bg: "#1F4D3A", ink: "#E9F5EC", band: "#7BC99A", label: "GOOD DEAL" },
  fair:         { bg: "#F4E6CF", ink: "#2A1A12", band: "#C2402A", label: "FAIR PRICE" },
  above_market: { bg: "#F49D37", ink: "#2A1408", band: "#2A1408", label: "A BIT HIGH" },
  overpriced:   { bg: "#8E2A1C", ink: "#FFE8C2", band: "#FFE8C2", label: "OVERPRICED" },
  too_low:      { bg: "#1D1B2E", ink: "#FFE8C2", band: "#F4C537", label: "WAY UNDER MARKET" },
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const FONT = `font-family="Inter, 'SF Pro Text', system-ui, sans-serif"`;
const SERIF = `font-family="'Iowan Old Style', Palatino, Georgia, serif"`;

function shape(fill: string) {
  return `<rect x="4" y="4" width="${W - 8}" height="${H - 8}" rx="30" fill="${fill}"/>`;
}

function front(l: Listing, v: Verdict, place: string) {
  const t = THEME[v];
  const area = (l.area ?? place).toUpperCase();
  const size = area.length > 13 ? 40 : area.length > 9 ? 50 : 60;
  const beds = l.bedrooms == null ? "" : l.bedrooms === 0 ? "STUDIO" : `${l.bedrooms} BED`;
  const baths = l.bathrooms ? ` · ${l.bathrooms} BA` : "";
  return svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  ${shape(t.bg)}
  <circle cx="119" cy="34" r="17" fill="none" stroke="${t.ink}" stroke-opacity="0.25" stroke-width="3"/>
  <text x="119" y="178" text-anchor="middle" ${SERIF} font-size="64" font-weight="700" fill="${t.ink}">${usd(l.price_per_bed!)}</text>
  <text x="119" y="210" text-anchor="middle" ${FONT} font-size="16" fill="${t.ink}" fill-opacity="0.75">per bed / month</text>
  <rect x="24" y="234" width="190" height="34" rx="17" fill="${t.band}"/>
  <text x="119" y="257" text-anchor="middle" ${FONT} font-size="${t.label.length > 12 ? 12 : 14}" font-weight="700" letter-spacing="${t.label.length > 12 ? 1 : 2}" fill="${t.bg}">${t.label}</text>
  <line x1="40" y1="296" x2="198" y2="296" stroke="${t.ink}" stroke-opacity="0.25" stroke-width="2"/>
  <text transform="translate(${119 + size * 0.35} 560) rotate(-90)" text-anchor="middle" ${SERIF} font-size="${size}" font-weight="700" letter-spacing="2" fill="${t.ink}">${esc(area)}</text>
  <line x1="40" y1="838" x2="198" y2="838" stroke="${t.ink}" stroke-opacity="0.25" stroke-width="2"/>
  <text x="119" y="884" text-anchor="middle" ${FONT} font-size="20" font-weight="700" letter-spacing="1.5" fill="${t.ink}">${esc(beds + baths)}</text>
  <text x="119" y="950" text-anchor="middle" ${FONT} font-size="12" font-weight="600" letter-spacing="3" fill="${t.ink}" fill-opacity="0.6">RENTCHECK NB</text>
</svg>`);
}

function back(l: Listing, v: Verdict, median: number) {
  const t = THEME[v];
  const lines: [string, string][] = [
    ["Asking", l.price_basis === "per_room" ? `${usd(l.price_monthly!)} / bed` : `${usd(l.price_monthly!)} / unit`],
    ["Per bed", usd(l.price_per_bed!)],
    ["Typical", usd(median)],
    ["Beds", l.bedrooms == null ? "—" : l.bedrooms === 0 ? "Studio" : String(l.bedrooms)],
    ["Baths", l.bathrooms ? String(l.bathrooms) : "—"],
    ["Size", l.square_feet ? `${l.square_feet} sq ft` : "—"],
    ["Furnished", l.furnished == null ? "—" : l.furnished ? "Yes" : "No"],
    ["Utilities", l.utilities_included == null ? "—" : l.utilities_included ? "Included" : "Extra"],
    ["Laundry", l.in_unit_laundry ? "In unit" : "—"],
    ["Campus", l.nearest_campus ?? "—"],
  ];
  const rows = lines.map(([k, val], i) => {
    const y = 170 + i * 62;
    return `<text x="28" y="${y}" ${FONT} font-size="13" font-weight="600" letter-spacing="1.5" fill="${t.ink}" fill-opacity="0.6">${esc(k.toUpperCase())}</text>
  <text x="28" y="${y + 26}" ${FONT} font-size="20" font-weight="700" fill="${t.ink}">${esc(val)}</text>`;
  }).join("\n  ");
  return svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  ${shape(t.bg)}
  <rect x="14" y="14" width="${W - 28}" height="${H - 28}" rx="22" fill="none" stroke="${t.ink}" stroke-opacity="0.2" stroke-width="2" stroke-dasharray="6 6"/>
  <text x="28" y="112" ${SERIF} font-size="26" font-weight="700" fill="${t.ink}">The details</text>
  ${rows}
  <text x="119" y="950" text-anchor="middle" ${FONT} font-size="11" font-weight="600" letter-spacing="1" fill="${t.ink}" fill-opacity="0.6">${esc((l.community ?? "").replace("Rutgers Off-Campus Housing", "Rutgers OCH").toUpperCase().slice(0, 24))}</text>
</svg>`);
}

const SENTENCE: Record<Verdict, (pct: number) => string> = {
  good_deal: p => `About ${p}% under what similar places charge per bed.`,
  fair: () => "Right in line with similar places around campus.",
  above_market: p => `About ${p}% above similar places. Worth asking what's included.`,
  overpriced: p => `About ${p}% above similar places unless it includes a lot.`,
  too_low: p => `About ${p}% under similar places. Could be a real find, or the comparison is thin. If it's a sublet, check for scam signs before paying anything.`,
};

/** Picks a varied set of listings (different areas) and turns each into a rail item. */
export function buildRailItems(all: Listing[], max = 8): (SkateDeck & { listing: Listing })[] {
  const pool = all.filter(l => !l.income_restricted && l.price_per_bed && l.price_monthly && l.bedrooms != null);
  const picked: Listing[] = [];
  const seen = new Set<string>();
  for (const l of pool) {
    const key = l.complex_name ?? l.area ?? l.address ?? l.source_id;
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(l);
    if (picked.length >= max) break;
  }
  return picked.map(l => {
    const others = all.filter(o => o.source_id !== l.source_id);
    const r = checkFairPrice(others, { price: l.price_per_bed!, basis: "per_room", bedrooms: l.bedrooms, area: l.area });
    const verdict: Verdict = r?.verdict ?? "fair";
    const median = r?.median ?? l.price_per_bed!;
    const pct = Math.round(Math.abs(1 - (r?.ratio ?? 1)) * 100);
    const place = l.complex_name ?? l.address?.split(",")[0] ?? "New Brunswick";
    return {
      id: l.source_id,
      name: place,
      series: l.area ?? l.nearest_campus ?? "New Brunswick",
      width: l.bedrooms === 0 ? "Studio" : `${l.bedrooms} bed`,
      tag: `${usd(l.price_per_bed!)}/bed`,
      description: `${THEME[verdict].label[0]}${THEME[verdict].label.slice(1).toLowerCase()}. ${SENTENCE[verdict](pct)}`,
      details: [
        l.price_basis === "per_room" ? `${usd(l.price_monthly!)} per bed` : `${usd(l.price_monthly!)} whole unit`,
        l.bathrooms ? `${l.bathrooms} bath` : null,
        l.square_feet ? `${l.square_feet} sq ft` : null,
        l.furnished ? "Furnished" : null,
        l.utilities_included ? "Utilities incl." : null,
        l.in_unit_laundry ? "In-unit laundry" : null,
        l.nearest_campus ? `Near ${l.nearest_campus}` : null,
      ].filter(Boolean) as string[],
      image: front(l, verdict, place),
      gripImage: back(l, verdict, median),
      listing: l,
    };
  });
}
