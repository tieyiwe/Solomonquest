#!/usr/bin/env node
// Every suite that `pnpm test:security` runs must also run on GitHub, where
// the list is written again in parts (checks.yml), and be described in
// tests/README.md. A suite missing from a list would silently never run.
//   node scripts/ci-suites-check.mjs
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(path.join(root, f), "utf8");
const run = read("tests/realstack/run.sh");
const all = run.match(/^ALL="([^"]+)"/m)?.[1].split(/\s+/) ?? [];
const ci = [...read(".github/workflows/checks.yml").matchAll(/^\s+suites: (.+)$/gm)].flatMap((m) => m[1].trim().split(/\s+/));
const readme = read("tests/README.md");
const bad = [];
if (!all.length || !ci.length) bad.push("could not read the lists: this check needs updating");
for (const s of all) {
  if (!ci.includes(s)) bad.push(`${s}: not in checks.yml, so GitHub never runs it`);
  if (!new RegExp("^\\| .*`" + s + "`", "m").test(readme)) bad.push(`${s}: not described in tests/README.md`);
}
for (const s of ci) if (!all.includes(s)) bad.push(`${s}: in checks.yml but not in run.sh's ALL`);
for (const s of new Set(ci.filter((x, i) => ci.indexOf(x) !== i))) bad.push(`${s}: twice in checks.yml`);
// The browser suite runs in parts: together they must be all of it.
const uiParts = JSON.parse(read(".github/workflows/checks.yml").match(/^\s+ui-part: (\[.+\])$/m)?.[1] ?? "[]");
if (!uiParts.length || uiParts.some((p, i) => p !== `${i + 1}/${uiParts.length}`)) bad.push(`checks.yml: the browser suite's parts (${uiParts.join(", ")}) aren't all of it`);
for (const d of readdirSync(path.join(root, "tests/realstack/suites"), { withFileTypes: true })) {
  if (!d.isDirectory()) continue;
  for (const f of readdirSync(path.join(root, "tests/realstack/suites", d.name))) {
    const src = f.endsWith(".mjs") ? read(`tests/realstack/suites/${d.name}/${f}`) : "";
    if (/\bfinish\(\)|process\.exit/.test(src) && !run.includes(`suites/${d.name}/${f}`)) bad.push(`tests/realstack/suites/${d.name}/${f}: run.sh never starts it`);
  }
}
if (bad.length) { bad.forEach((b) => console.error("  " + b)); console.error(`ci-suites-check: ${bad.length} problem(s)`); process.exit(1); }
console.log(`ci-suites-check: ok (${all.length} suites, all of them on GitHub)`);
