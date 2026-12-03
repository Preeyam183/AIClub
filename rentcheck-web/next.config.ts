import type { NextConfig } from "next";

// STATIC_EXPORT=1 npm run build -> plain HTML in out/ (handy for quick previews)
const config: NextConfig = process.env.STATIC_EXPORT ? { output: "export", images: { unoptimized: true } } : {};
export default config;
