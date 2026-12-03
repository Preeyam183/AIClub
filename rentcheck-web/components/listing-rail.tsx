"use client";

import * as React from "react";
import SkateDeckRail from "@/components/ui/skate-deck-rail";
import { buildRailItems } from "@/lib/rail";
import type { Listing } from "@/lib/types";

const LABELS = { graphic: "Front", grip: "Details", close: "Close", open: "Open" };

export function ListingRail({ listings, checkHref = "/check" }: { listings: Listing[]; checkHref?: string }) {
  const items = React.useMemo(() => buildRailItems(listings), [listings]);
  if (!items.length) return null;
  return (
    <SkateDeckRail
      items={items}
      labels={LABELS}
      eyebrow="This week around campus"
      heading="Flip through places before you scroll the list."
      caption="Pick a door hanger to face it, then open it to see the details on the back."
      autoplay
      interval={3200}
      className="rounded-xl border bg-card"
      detailAction={(deck) => {
        const l = items.find(i => i.id === deck.id)?.listing;
        return (
          <div className="flex flex-wrap gap-2">
            <a href={checkHref} className="inline-flex h-9 items-center rounded-full bg-foreground px-4 text-sm font-medium text-background hover:opacity-90">
              Check a price like this
            </a>
            {l?.source_url && (
              <a href={l.source_url} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center rounded-full border px-4 text-sm font-medium hover:bg-accent">
                View listing source
              </a>
            )}
          </div>
        );
      }}
    />
  );
}
