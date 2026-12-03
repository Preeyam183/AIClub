import Link from "next/link";
import { Home } from "lucide-react";

export function SiteHeader() {
  return (
    <header className="border-b bg-card/70 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
        <Link href="/" className="flex items-center gap-2 font-display text-lg font-semibold">
          <Home className="size-5 text-primary" aria-hidden /> RentCheck NB
        </Link>
        <nav className="flex gap-1 text-sm">
          <Link href="/" className="rounded-md px-3 py-1.5 hover:bg-accent">Browse</Link>
          <Link href="/check" className="rounded-md px-3 py-1.5 hover:bg-accent">Check a price</Link>
        </nav>
      </div>
    </header>
  );
}
