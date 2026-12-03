// Single-file demo build: same components as the Next app, bundled into one HTML page.
import * as React from "react";
import { createRoot } from "react-dom/client";
import data from "@/data/listings.json";
import { ShaderBackground } from "@/components/shader-background";
import { ListingRail } from "@/components/listing-rail";
import { PriceChecker } from "@/components/price-checker";
import { ListingsBrowser } from "@/components/listings-browser";
import { money } from "@/lib/utils";
import type { Listing } from "@/lib/types";

const listings = data as Listing[];
const perBed = listings.filter(l => !l.income_restricted && l.price_per_bed).map(l => l.price_per_bed!).sort((a, b) => a - b);
const median = perBed[Math.floor(perBed.length / 2)];
const areas = [...new Set(listings.map(l => l.area).filter(Boolean) as string[])].sort();

function Page() {
  return (
    <>
      <header className="border-b bg-card/70 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
          <a href="#top" className="font-display text-lg font-semibold">RentCheck NB</a>
          <nav className="flex gap-1 text-sm">
            <a href="#places" className="rounded-md px-3 py-1.5 hover:bg-accent">Places</a>
            <a href="#check" className="rounded-md px-3 py-1.5 hover:bg-accent">Check a price</a>
            <a href="#browse" className="rounded-md px-3 py-1.5 hover:bg-accent">Browse</a>
          </nav>
        </div>
      </header>
      <main id="top" className="mx-auto max-w-6xl space-y-12 px-4 py-8">
        <section className="relative isolate -mx-4 overflow-hidden px-6 py-14 sm:mx-0 sm:rounded-xl sm:px-10 sm:py-20">
          <ShaderBackground className="-z-20" />
          <div aria-hidden className="absolute inset-0 -z-10 bg-gradient-to-r from-[#160B0B]/80 via-[#160B0B]/45 to-transparent" />
          <div className="max-w-2xl space-y-4 text-[#FFE8C2]">
            <h1 className="font-display text-4xl font-semibold tracking-tight text-white sm:text-5xl">What should a room near Rutgers actually cost?</h1>
            <p className="text-[#FFE8C2]/90">
              Browse leases, sublets and rooms around New Brunswick, and check whether a price is fair before you sign.
              Median right now: <strong className="text-white tabular-nums">{money(median)}</strong> per bed across {perBed.length} listings.
            </p>
            <a href="#check" className="inline-flex h-10 items-center rounded-md bg-[#FFE8C2] px-4 text-sm font-medium text-[#160B0B] hover:bg-white">Check a price</a>
          </div>
        </section>
        <section id="places"><ListingRail listings={listings} checkHref="#check" /></section>
        <section id="check" className="mx-auto max-w-3xl scroll-mt-6 space-y-6">
          <div className="space-y-2">
            <h2 className="font-display text-3xl font-semibold tracking-tight">Is this price fair?</h2>
            <p className="text-muted-foreground">Enter what you&apos;re being asked to pay. We compare it per bed against similar places around campus.</p>
          </div>
          <PriceChecker listings={listings} areas={areas} />
        </section>
        <section id="browse" className="scroll-mt-6 space-y-4">
          <h2 className="font-display text-3xl font-semibold tracking-tight">All listings</h2>
          <ListingsBrowser listings={listings} />
        </section>
      </main>
      <footer className="mx-auto max-w-6xl px-4 pb-10 text-xs text-muted-foreground">
        Prices are estimates from public listings, not advice. Student project, Rutgers AI Club. Snapshot of {listings.length} listings collected Nov 2026.
      </footer>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Page />);
