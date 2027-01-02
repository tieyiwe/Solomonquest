#!/usr/bin/env node
// Links in emails and the pages Stripe returns to all use lib/appUrl.ts.
// Senders used to have their own fallback: most named an address that isn't
// live, some had none at all.
//   node scripts/app-url-check.mjs          (run from artifacts/api-server)
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const bad = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!/\.ts$/.test(e.name) || p.endsWith("lib/appUrl.ts")) continue;
    fs.readFileSync(p, "utf8").split("\n").forEach((l, i) => {
      if (/process\.env\.(APP_URL|FRONTEND_URL)|\/\/(app|www)\.solomonquest\.com|tilogics/i.test(l)) bad.push(`${path.relative(ROOT, p)}:${i + 1}: ${l.trim().slice(0, 140)}`);
    });
  }
})(path.join(ROOT, "src"));
if (bad.length) { console.error("Use appUrl() from lib/appUrl.ts:\n  " + bad.join("\n  ")); process.exit(1); }

const { transformSync } = createRequire(path.join(ROOT, "package.json"))("esbuild");
const code = transformSync(fs.readFileSync(path.join(ROOT, "src/lib/appUrl.ts"), "utf8"), { loader: "ts", format: "esm" }).code;
const { appUrl } = await import("data:text/javascript," + encodeURIComponent(code));
for (const [app, front, want] of [
  [undefined, undefined, "https://solomonquest.com"], ["", "", "https://solomonquest.com"], ["solomonquest.com", undefined, "https://solomonquest.com"],
  ["https://solomonquest.com/ ", undefined, "https://solomonquest.com"], [undefined, "https://x.test//", "https://x.test"], ["https://a.test", "https://b.test", "https://a.test"],
]) {
  for (const [k, v] of [["APP_URL", app], ["FRONTEND_URL", front]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  if (appUrl() !== want) { console.error(`APP_URL=${app} FRONTEND_URL=${front}: ${appUrl()}, want ${want}`); process.exit(1); }
}
console.log("app-url-check: ok");
