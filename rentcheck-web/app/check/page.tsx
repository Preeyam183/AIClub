import { PriceChecker } from "@/components/price-checker";
import { getListings } from "@/lib/data";

export default async function CheckPage() {
  const { listings } = await getListings();
  const areas = [...new Set(listings.map(l => l.area).filter(Boolean) as string[])].sort();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="space-y-2">
        <h1 className="font-display text-4xl font-semibold tracking-tight">Is this price fair?</h1>
        <p className="text-muted-foreground">
          Enter what you&apos;re being asked to pay. We compare it per bed against similar places around campus.
        </p>
      </div>
      <PriceChecker listings={listings} areas={areas} />
    </div>
  );
}
