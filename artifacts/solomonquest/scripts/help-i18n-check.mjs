#!/usr/bin/env node
// Help Center translation check. Run from artifacts/solomonquest:
//   node scripts/help-i18n-check.mjs              # every language with help translations
//   node scripts/help-i18n-check.mjs pt sw        # just these
//   node scripts/help-i18n-check.mjs pt --missing # also print each missing English string
//
// Help content is written in English in src/help/guides/*.ts and
// src/components/help/helpData.ts. Translations live in
// src/help/locales/<lang>/{guides,drawer}.json as { "English text": "translation" }
// (see src/help/i18n.ts). This script lists the English text the help screens
// show, then fails (exit 1) when a language is missing any of it, has stale
// entries for text that no longer exists, or has empty values.
// An entry equal to the English is fine (names, course codes, sample data).
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const SRC = path.join(root, "src");
const LOC = path.join(SRC, "help/locales");
const args = process.argv.slice(2);
const showMissing = args.includes("--missing");
let langs = args.filter((a) => !a.startsWith("--"));
if (!langs.length) langs = fs.readdirSync(LOC).filter((d) => fs.statSync(path.join(LOC, d)).isDirectory());

// Bundle the TypeScript content with the esbuild that Vite ships.
const req = createRequire(createRequire(path.join(root, "package.json")).resolve("vite"));
const { build } = req("esbuild");
const tmp = path.join(os.tmpdir(), `help-content-${process.pid}.mjs`);
await build({
  stdin: {
    contents: `export { GUIDES } from "./help/guides/index.ts";
export * as mock from "./help/mock.ts";
export * as drawer from "./components/help/helpData.ts";`,
    resolveDir: SRC,
    loader: "ts",
  },
  bundle: true, format: "esm", platform: "node", outfile: tmp, logLevel: "error",
  // the guide data only needs these for types; stub the app's i18n runtime
  plugins: [{
    name: "stub-i18n",
    setup(b) {
      b.onResolve({ filter: /^@\/i18n$|^\.\.\/i18n$/ }, (a) => ({ path: a.path, namespace: "stub" }));
      b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export const getLocale=()=>'en', t=(k)=>k, ht=(s)=>s;", loader: "js" }));
    },
  }],
});
const content = await import(tmp);
fs.rmSync(tmp, { force: true });

// Text drawn by MockScreen (keep in sync with the keys it passes through ht()).
const HUMAN = new Set(["label", "items", "value", "placeholder", "hint", "file", "cols", "rows", "title", "text", "badge", "meta", "from", "month", "labels", "name", "course", "school", "subtitle"]);
const isText = (s) => typeof s === "string" && /\p{L}{2}/u.test(s);
function walk(o, out) {
  if (Array.isArray(o)) { for (const x of o) walk(x, out); return; }
  if (!o || typeof o !== "object") return;
  for (const [k, v] of Object.entries(o)) { if (HUMAN.has(k)) collect(v, out); else if (typeof v === "object") walk(v, out); }
}
function collect(v, out) {
  if (typeof v === "string") { if (isText(v)) out.add(v); return; }
  if (Array.isArray(v)) { for (const x of v) collect(x, out); return; }
  if (v && typeof v === "object") walk(v, out);
}

const guides = new Set();
for (const file of ["help/components/MockScreen.tsx"]) {
  for (const m of fs.readFileSync(path.join(SRC, file), "utf8").matchAll(/\bht\("([^"]+)"\)/g)) guides.add(m[1]);
}
for (const s of [...Object.values(content.mock.CHROME_LABEL), ...Object.values(content.mock.NAV).flat(), ...content.mock.STAFF_EXTRA_NAV]) if (isText(s)) guides.add(s);
for (const g of content.GUIDES) {
  for (const s of [g.title, g.summary, g.where, ...(g.keywords ?? [])]) if (isText(s)) guides.add(s);
  for (const s of g.steps) for (const x of [s.title, s.text, s.tip]) if (isText(x)) guides.add(x);
  for (const t of g.troubleshoot ?? []) { guides.add(t.problem); guides.add(t.fix); }
  walk(g.screens ?? {}, guides);
  for (const s of g.steps) walk(s.set ?? {}, guides);
}
const drawer = new Set();
for (const list of Object.values(content.drawer)) {
  if (!Array.isArray(list)) continue;
  for (const c of list) {
    drawer.add(c.title);
    for (const a of c.articles) {
      for (const s of [a.title, a.summary, a.imageAlt]) if (isText(s)) drawer.add(s);
      for (const s of a.steps) for (const x of [s.text, s.detail]) if (isText(x)) drawer.add(x);
      for (const t of a.troubleshoot ?? []) { drawer.add(t.problem); drawer.add(t.solution); }
    }
  }
}

let failures = 0;
for (const lang of langs) {
  for (const [part, english] of [["guides", guides], ["drawer", drawer]]) {
    const file = path.join(LOC, lang, `${part}.json`);
    let dict = {};
    try { dict = JSON.parse(fs.readFileSync(file, "utf8")); }
    catch (e) { console.log(`FAIL ${lang}/${part}.json: ${e.code === "ENOENT" ? "missing" : e.message}`); failures++; continue; }
    const missing = [...english].filter((s) => !(s in dict));
    const stale = Object.keys(dict).filter((s) => !english.has(s));
    const empty = Object.entries(dict).filter(([, v]) => typeof v !== "string" || !v.trim());
    if (missing.length) { failures++; console.log(`FAIL ${lang}/${part}: ${missing.length} English string(s) not translated`); if (showMissing) missing.forEach((s) => console.log(`  - ${s}`)); }
    if (stale.length) { failures++; console.log(`FAIL ${lang}/${part}: ${stale.length} entr${stale.length === 1 ? "y" : "ies"} for text that no longer exists, e.g. "${stale[0].slice(0, 70)}"`); }
    if (empty.length) { failures++; console.log(`FAIL ${lang}/${part}: ${empty.length} empty value(s)`); }
    console.log(`${lang}/${part}: ${Object.keys(dict).length - stale.length}/${english.size} strings`);
  }
}
console.log(failures ? `${failures} problem(s)` : "all good");
process.exit(failures ? 1 : 0);
