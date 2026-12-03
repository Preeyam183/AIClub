import { createClient } from "@supabase/supabase-js";
import bundled from "@/data/listings.json";
import type { Listing } from "./types";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

/** Supabase when configured, otherwise the bundled snapshot from the pipeline. */
export async function getListings(): Promise<{ listings: Listing[]; source: "supabase" | "snapshot" }> {
  if (url && key) {
    const sb = createClient(url, key);
    const { data, error } = await sb.from("listings").select("*").order("posted_at", { ascending: false }).limit(1000);
    if (!error && data) return { listings: data as Listing[], source: "supabase" };
    console.error("Supabase read failed, using snapshot:", error?.message);
  }
  return { listings: bundled as Listing[], source: "snapshot" };
}
