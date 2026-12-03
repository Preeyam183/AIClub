import { ExternalLink, MapPin } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { money } from "@/lib/utils";
import type { Listing } from "@/lib/types";

const KIND: Record<string, string> = {
  sublet: "Sublet", lease_takeover: "Lease takeover", room_for_rent: "Room", unit_for_rent: "For rent",
  seeking: "Looking for", unknown: "Listing",
};

const bedsLabel = (b: number | null) => (b == null ? null : b === 0 ? "Studio" : `${b} bed`);

export function ListingCard({ l }: { l: Listing }) {
  const title = l.complex_name ?? l.address?.split(",")[0] ?? "Listing";
  const perRoom = l.price_basis === "per_room";
  const features = [
    l.furnished && "Furnished",
    l.utilities_included && "Utilities incl.",
    l.in_unit_laundry && "In-unit laundry",
    l.parking && "Parking",
  ].filter(Boolean) as string[];

  return (
    <Card className="flex flex-col gap-3 p-4 transition-shadow hover:shadow-md">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate font-semibold">{title}</h3>
          <p className="mt-0.5 flex items-center gap-1 text-sm text-muted-foreground">
            <MapPin className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{l.area ?? l.address?.split(",")[0] ?? "New Brunswick"}</span>
          </p>
        </div>
        <Badge className="shrink-0">{KIND[l.listing_kind] ?? "Listing"}</Badge>
      </div>

      <div>
        <p className="font-display text-2xl font-semibold tabular-nums">
          {money(l.price_monthly)}
          {l.price_max && l.price_max !== l.price_monthly && (
            <span className="text-base font-normal text-muted-foreground"> – {money(l.price_max)}</span>
          )}
          <span className="text-sm font-normal text-muted-foreground"> /mo{perRoom ? " per bed" : ""}</span>
        </p>
        {!perRoom && l.price_per_bed && (
          <p className="text-sm text-muted-foreground tabular-nums">≈ {money(l.price_per_bed)} per bed</p>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {bedsLabel(l.bedrooms) && <Badge>{bedsLabel(l.bedrooms)}</Badge>}
        {l.bathrooms && <Badge>{l.bathrooms} bath</Badge>}
        {l.square_feet && <Badge>{l.square_feet} sq ft</Badge>}
        {features.map(f => <Badge key={f}>{f}</Badge>)}
        {l.income_restricted && <Badge className="border-warn text-warn">Income-restricted</Badge>}
      </div>

      <div className="mt-auto flex items-center justify-between border-t pt-3 text-xs text-muted-foreground">
        <span>{l.community}</span>
        {l.source_url && (
          <a href={l.source_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-foreground">
            Source <ExternalLink className="size-3" aria-hidden />
          </a>
        )}
      </div>
    </Card>
  );
}
