import { ListingRail } from "@/components/listing-rail";
import { ListingsBrowser } from "@/components/listings-browser";
import { ShaderBackground } from "@/components/shader-background";
import { getListings } from "@/lib/data";
import { money } from "@/lib/utils";

export const revalidate = 3600;

export default async function Home() {
  const { listings, source } = await getListings();
  const perBed = listings.filter(l => !l.income_restricted && l.price_per_bed).map(l => l.price_per_bed!).sort((a, b) => a - b);
  const median = perBed.length ? perBed[Math.floor(perBed.length / 2)] : null;

  return (
    <div className="space-y-8">
      <section className="relative isolate -mx-4 overflow-hidden px-6 py-14 sm:mx-0 sm:rounded-xl sm:px-10 sm:py-20">
        <ShaderBackground className="-z-20" />
        {/* scrim so text stays readable over the brightest parts of the plasma */}
        <div aria-hidden className="absolute inset-0 -z-10 bg-gradient-to-r from-[#160B0B]/80 via-[#160B0B]/45 to-transparent" />
        <div className="max-w-2xl space-y-4 text-[#FFE8C2]">
          <h1 className="font-display text-4xl font-semibold tracking-tight text-white sm:text-5xl">
            What should a room near Rutgers actually cost?
          </h1>
          <p className="text-[#FFE8C2]/90">
            Browse leases, sublets and rooms around New Brunswick, and check whether a price is fair before you sign.
            Median right now: <strong className="text-white tabular-nums">{money(median)}</strong> per bed across{" "}
            {perBed.length} listings.
          </p>
          <a href="/check" className="inline-flex h-10 items-center rounded-md bg-[#FFE8C2] px-4 text-sm font-medium text-[#160B0B] transition-colors hover:bg-white">
            Check a price
          </a>
        </div>
      </section>
      {source === "snapshot" && (
        <p className="-mt-4 text-xs text-muted-foreground">Showing the bundled snapshot. Connect Supabase in .env.local for live data.</p>
      )}
      <ListingRail listings={listings} />
      <ListingsBrowser listings={listings} />
    </div>
  );
}
