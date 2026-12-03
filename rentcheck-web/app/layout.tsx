import type { Metadata } from "next";
import { SiteHeader } from "@/components/site-header";
import "./globals.css";

export const metadata: Metadata = {
  title: "RentCheck NB",
  description: "Fair rent and sublet prices around Rutgers–New Brunswick",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body
        style={{
          ["--font-body" as string]: '"Inter", "SF Pro Text", system-ui, sans-serif',
          ["--font-display-face" as string]: '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif',
        }}
        className="min-h-dvh antialiased"
      >
        <SiteHeader />
        <main className="mx-auto max-w-6xl px-4 py-8">{children}</main>
        <footer className="mx-auto max-w-6xl px-4 pb-10 text-xs text-muted-foreground">
          Prices are estimates from public listings, not advice. Student project, Rutgers AI Club.
        </footer>
      </body>
    </html>
  );
}
