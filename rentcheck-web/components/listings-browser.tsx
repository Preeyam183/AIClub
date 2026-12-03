"use client";

import { useMemo, useState } from "react";
import { Search, SlidersHorizontal } from "lucide-react";
import { ListingCard } from "@/components/listing-card";
import { Input, Select } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import type { Listing } from "@/lib/types";

type Sort = "price_asc" | "price_desc" | "per_bed";

export function ListingsBrowser({ listings }: { listings: Listing[] }) {
  const [q, setQ] = useState("");
  const [maxPerBed, setMaxPerBed] = useState("");
  const [beds, setBeds] = useState("any");
  const [kind, setKind] = useState("any");
  const [sort, setSort] = useState<Sort>("per_bed");
  const [hideRestricted, setHideRestricted] = useState(true);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    const cap = Number(maxPerBed) || Infinity;
    const out = listings.filter(l =>
      (!term || [l.address, l.area, l.complex_name, l.notes].some(v => v?.toLowerCase().includes(term))) &&
      (l.price_per_bed ?? l.price_monthly ?? 0) <= cap &&
      (beds === "any" || (beds === "4" ? (l.bedrooms ?? -1) >= 4 : l.bedrooms === Number(beds))) &&
      (kind === "any" || l.listing_kind === kind) &&
      !(hideRestricted && l.income_restricted));
    const key = (l: Listing) =>
      sort === "per_bed" ? l.price_per_bed ?? Infinity : l.price_monthly ?? Infinity;
    return out.sort((a, b) => (sort === "price_desc" ? key(b) - key(a) : key(a) - key(b)));
  }, [listings, q, maxPerBed, beds, kind, sort, hideRestricted]);

  const reset = () => { setQ(""); setMaxPerBed(""); setBeds("any"); setKind("any"); setHideRestricted(true); };

  return (
    <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
      <Button variant="outline" className="lg:hidden" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(o => !o)}>
        <SlidersHorizontal className="size-4" aria-hidden /> {filtersOpen ? "Hide filters" : "Filters"}
      </Button>
      <aside className={`${filtersOpen ? "block" : "hidden"} space-y-4 lg:sticky lg:top-6 lg:block lg:self-start`}>
        <label className="block space-y-1.5 text-sm font-medium">
          Search
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input className="pl-9" placeholder="Street, building…" value={q} onChange={e => setQ(e.target.value)} />
          </div>
        </label>
        <label className="block space-y-1.5 text-sm font-medium">
          Max per bed / month
          <Input type="number" inputMode="numeric" placeholder="e.g. 1200" value={maxPerBed} onChange={e => setMaxPerBed(e.target.value)} />
        </label>
        <label className="block space-y-1.5 text-sm font-medium">
          Bedrooms
          <Select value={beds} onChange={e => setBeds(e.target.value)}>
            <option value="any">Any</option><option value="0">Studio</option><option value="1">1</option>
            <option value="2">2</option><option value="3">3</option><option value="4">4+</option>
          </Select>
        </label>
        <label className="block space-y-1.5 text-sm font-medium">
          Type
          <Select value={kind} onChange={e => setKind(e.target.value)}>
            <option value="any">Any</option><option value="sublet">Sublets</option>
            <option value="lease_takeover">Lease takeovers</option><option value="room_for_rent">Rooms</option>
            <option value="unit_for_rent">Whole units</option>
          </Select>
        </label>
        <label className="block space-y-1.5 text-sm font-medium">
          Sort by
          <Select value={sort} onChange={e => setSort(e.target.value as Sort)}>
            <option value="per_bed">Price per bed, low to high</option>
            <option value="price_asc">Total price, low to high</option>
            <option value="price_desc">Total price, high to low</option>
          </Select>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-[var(--color-primary)]" checked={hideRestricted} onChange={e => setHideRestricted(e.target.checked)} />
          Hide income-restricted
        </label>
        <Button variant="outline" className="w-full" onClick={reset}>Reset filters</Button>
      </aside>

      <section>
        <p className="mb-3 text-sm text-muted-foreground">{shown.length} of {listings.length} listings</p>
        {shown.length ? (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {shown.map(l => <ListingCard key={l.source_id} l={l} />)}
          </div>
        ) : (
          <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
            Nothing matches those filters. Try raising the max price.
          </div>
        )}
      </section>
    </div>
  );
}
