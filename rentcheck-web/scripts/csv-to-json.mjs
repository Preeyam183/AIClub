// Turns the pipeline's curated_listings.csv into data/listings.json (offline fallback for the UI).
import { readFileSync, writeFileSync } from "node:fs";

function parseCSV(text) {
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const NUM = ["price_monthly", "price_max", "price_per_bed", "bedrooms", "bathrooms", "square_feet"];
const BOOL = ["furnished", "utilities_included", "parking", "in_unit_laundry", "income_restricted"];
const [header, ...body] = parseCSV(readFileSync(process.argv[2], "utf8"));
const out = body.filter(r => r.length > 1).map(r => {
  const o = Object.fromEntries(header.map((h, i) => [h, r[i] === "" ? null : r[i]]));
  NUM.forEach(k => { o[k] = o[k] == null ? null : Number(o[k]); });
  BOOL.forEach(k => { o[k] = o[k] == null ? null : o[k] === "True" || o[k] === "true"; });
  return o;
});
writeFileSync("data/listings.json", JSON.stringify(out, null, 1));
console.log(`wrote ${out.length} listings to data/listings.json`);
