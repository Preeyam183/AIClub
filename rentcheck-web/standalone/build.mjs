// node standalone/build.mjs -> standalone/rentcheck-nb.html (one self-contained file)
import { build } from "esbuild";
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const js = await build({
  entryPoints: ["standalone/main.tsx"], bundle: true, minify: true, write: false, format: "iife",
  jsx: "automatic", target: "es2020", define: { "process.env.NODE_ENV": '"production"' },
  tsconfig: "tsconfig.json", logLevel: "error",
});
execSync("npx @tailwindcss/cli -i app/globals.css -o standalone/.out.css --minify", { stdio: "ignore" });
const css = readFileSync("standalone/.out.css", "utf8");
const code = js.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>RentCheck NB</title><meta name="description" content="Fair rent and sublet prices around Rutgers-New Brunswick">
<style>${css}</style></head>
<body class="min-h-dvh antialiased" style="--font-body:'Inter','SF Pro Text',system-ui,sans-serif;--font-display-face:'Iowan Old Style','Palatino Linotype',Palatino,Georgia,serif">
<div id="root"></div><script>${code}</script></body></html>`;
writeFileSync("standalone/rentcheck-nb.html", html);
console.log(`standalone/rentcheck-nb.html ${(html.length / 1024).toFixed(0)} KB`);
