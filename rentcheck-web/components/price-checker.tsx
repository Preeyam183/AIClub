"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, TrendingDown, TrendingUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { ListingCard } from "@/components/listing-card";
import { checkFairPrice, type FairPriceResult, type Verdict } from "@/lib/fairPrice";
import { cn, money } from "@/lib/utils";
import type { Listing } from "@/lib/types";

const VERDICT: Record<Verdict, { label: string; note: string; tone: string; Icon: typeof CheckCircle2 }> = {
  too_low: { label: "Way under market", note: "Much cheaper than similar places. Could be a real find, but check for scam signs: no viewing, deposit by Zelle or gift card, pressure to decide fast.", tone: "text-warn", Icon: AlertTriangle },
  good_deal: { label: "Good deal", note: "Below what similar places charge.", tone: "text-good", Icon: TrendingDown },
  fair: { label: "Fair price", note: "Right in line with similar places.", tone: "text-good", Icon: CheckCircle2 },
  above_market: { label: "A bit high", note: "Above similar places. Worth negotiating, or ask what's included.", tone: "text-warn", Icon: TrendingUp },
  overpriced: { label: "Overpriced", note: "Well above similar places unless it includes a lot (furnished, utilities, parking).", tone: "text-destructive", Icon: TrendingUp },
};

export function PriceChecker({ listings, areas }: { listings: Listing[]; areas: string[] }) {
  const [price, setPrice] = useState("");
  const [basis, setBasis] = useState<"per_room" | "per_unit">("per_room");
  const [beds, setBeds] = useState("");
  const [area, setArea] = useState("");
  const [result, setResult] = useState<FairPriceResult | null | undefined>(undefined);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const p = Number(price);
    if (!p) return;
    setResult(checkFairPrice(listings, { price: p, basis, bedrooms: beds === "" ? null : Number(beds), area: area || null }));
  };

  const v = result ? VERDICT[result.verdict] : null;
  // where the asking price sits on a low..high bar (clamped)
  const pos = result ? Math.min(100, Math.max(0, ((result.pricePerBed - result.low * 0.6) / (result.high * 1.4 - result.low * 0.6)) * 100)) : 0;

  return (
    <div className="space-y-6">
      <Card className="p-5">
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1.5 text-sm font-medium">
            Monthly rent
            <Input type="number" inputMode="numeric" required placeholder="1150" value={price} onChange={e => setPrice(e.target.value)} />
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            That price is for
            <Select value={basis} onChange={e => setBasis(e.target.value as "per_room" | "per_unit")}>
              <option value="per_room">One room / bed</option>
              <option value="per_unit">The whole apartment</option>
            </Select>
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            Bedrooms in the unit
            <Select value={beds} onChange={e => setBeds(e.target.value)}>
              <option value="">Not sure</option><option value="0">Studio</option><option value="1">1</option>
              <option value="2">2</option><option value="3">3</option><option value="4">4</option><option value="5">5+</option>
            </Select>
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            Area
            <Select value={area} onChange={e => setArea(e.target.value)}>
              <option value="">Anywhere in New Brunswick</option>
              {areas.map(a => <option key={a}>{a}</option>)}
            </Select>
          </label>
          <Button type="submit" className="sm:col-span-2">Check price</Button>
        </form>
      </Card>

      {result === null && (
        <Card className="p-5 text-sm text-muted-foreground">Not enough similar listings yet to judge this one. Try "Not sure" for bedrooms or a wider area.</Card>
      )}

      {result && v && (
        <Card className="space-y-5 p-5" aria-live="polite">
          <div className="flex items-start gap-3">
            <v.Icon className={cn("mt-1 size-6 shrink-0", v.tone)} aria-hidden />
            <div>
              <p className={cn("font-display text-2xl font-semibold", v.tone)}>{v.label}</p>
              <p className="text-sm text-muted-foreground">{v.note}</p>
            </div>
          </div>

          <div className="grid gap-3 text-sm sm:grid-cols-3">
            <Stat label="You'd pay per bed" value={money(result.pricePerBed)} />
            <Stat label="Typical per bed" value={money(result.median)} />
            <Stat label="Middle half of market" value={`${money(result.low)} – ${money(result.high)}`} />
          </div>

          <div>
            <div className="relative h-2 rounded-full bg-muted">
              <div className="absolute inset-y-0 rounded-full bg-good/30" style={{ left: "30%", right: "30%" }} />
              <div className="absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-primary shadow" style={{ left: `${pos}%` }} />
            </div>
            <div className="mt-1.5 flex justify-between text-xs text-muted-foreground"><span>Cheaper</span><span>Typical</span><span>Pricier</span></div>
          </div>

          <p className="text-xs text-muted-foreground">
            Compared against {result.comparables.length > 0 ? "" : "no "}{result.matchedOn}. Estimate from public listings, not advice.
          </p>
        </Card>
      )}

      {result && result.comparables.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-semibold">Closest comparable listings</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            {result.comparables.map(l => <ListingCard key={l.source_id} l={l} />)}
          </div>
        </section>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-muted/60 p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-0.5 font-semibold tabular-nums">{value}</p>
    </div>
  );
}
