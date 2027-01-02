#!/usr/bin/env node
// Translation checks. Run from artifacts/solomonquest:
//   node scripts/i18n-check.mjs            # all checks, all languages marked ready
//   node scripts/i18n-check.mjs pt fr      # check these languages
//   node scripts/i18n-check.mjs --ns=student,parent pt
//
// Fails (exit 1) when:
//  - code calls t("x.y") with a literal key that English doesn't have
//  - a checked language is missing a key English has, or has extra keys
//  - {{placeholders}} differ between English and a translation
//  - a translation is identical to English for a long-ish sentence (likely untranslated),
//    unless the key is listed in locales/<lang>/_same.json (e.g. brand names)
//  - a namespace file isn't valid JSON or isn't an object, or has a key twice
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const LOC = path.join(root, "src/i18n/locales");
const SRC = path.join(root, "src");

const args = process.argv.slice(2);
const nsArg = args.find((a) => a.startsWith("--ns="));
const onlyNs = nsArg ? new Set(nsArg.slice(5).split(",")) : null;
let langs = args.filter((a) => !a.startsWith("--"));
if (!langs.length) {
  const idx = fs.readFileSync(path.join(root, "src/i18n/index.ts"), "utf8");
  langs = [...idx.matchAll(/code: "(\w+)"[^}]*ready: true/g)].map((m) => m[1]).filter((c) => c !== "en");
}

let failures = 0;
const fail = (msg) => { failures++; console.log("FAIL " + msg); };

function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

/** Keys written twice in one object (two people's changes merged): JSON.parse drops the first without a word. */
function twice(text) {
  const out = [];
  const open = [];
  for (const [token, , colon] of text.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[{}[\]]/g)) {
    if (token === "{" || token === "[") open.push(new Set());
    else if (token === "}" || token === "]") open.pop();
    else if (colon) {
      const key = JSON.parse(token.slice(0, token.lastIndexOf('"') + 1));
      if (open.at(-1).has(key)) out.push(key);
      open.at(-1).add(key);
    }
  }
  return out;
}

function loadLang(lang) {
  const dir = path.join(LOC, lang);
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("_"))) {
    const ns = f.replace(/\.json$/, "");
    if (onlyNs && !onlyNs.has(ns)) continue;
    let json;
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    try { json = JSON.parse(text); }
    catch (e) { fail(`${lang}/${f}: invalid JSON (${e.message})`); continue; }
    for (const k of twice(text)) fail(`${lang}/${f}: "${k}" is there twice, only the last one is shown`);
    if (!json || typeof json !== "object" || Array.isArray(json)) { fail(`${lang}/${f}: must be an object`); continue; }
    Object.assign(out, flatten(json, ns));
  }
  return out;
}

const en = loadLang("en");
const baseKeys = (k) => k.replace(/_(zero|one|two|few|many|other)$/, "");
const enBase = new Set(Object.keys(en).map(baseKeys));

// 1. literal t("...") keys used in code exist in English
function walk(dir, files = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "locales") walk(p, files); }
    else if (/\.(tsx?|jsx?)$/.test(e.name) && p !== path.join(SRC, "i18n", "index.ts")) files.push(p);
  }
  return files;
}
let used = 0;
for (const file of walk(SRC)) {
  const text = fs.readFileSync(file, "utf8");
  for (const m of text.matchAll(/\bt\(\s*["'`]([a-zA-Z0-9_.-]+)["'`]/g)) {
    const key = m[1];
    if (key.includes("${")) continue;
    const ns = key.split(".")[0];
    if (onlyNs && !onlyNs.has(ns)) continue;
    used++;
    if (!(key in en) && !enBase.has(key)) fail(`missing English key "${key}" used in ${path.relative(root, file)}`);
  }
}

// 1b. English typed straight into a page is English for everyone, and no key check sees it.
const require = createRequire(import.meta.url);
const ts = require("typescript");
const NAMES = /^(SolomonQuest|HSMM|Zelle|Sol|CSV|URL|Enter|Ctrl|Shift\+Enter|solomonquest\.com\S*|https?:\S*|&\w+;[\s\S]*)$/; // names, keys on the keyboard, file kinds
let typed = 0;
for (const file of walk(SRC).filter((f) => f.endsWith(".tsx"))) {
  const src = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const see = (n) => {
    const words = ts.isJsxText(n) ? n.text
      : ts.isJsxAttribute(n) && /^(aria-label|title|alt)$/.test(n.name.getText(src)) && n.initializer && ts.isStringLiteral(n.initializer) ? n.initializer.text : null;
    if (words) {
      const w = words.replace(/\s+/g, " ").trim();
      if (/[A-Za-z]{3,}/.test(w) && !NAMES.test(w)) fail(`English typed into ${path.relative(root, file)}:${src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1}: "${w.slice(0, 60)}" (use t())`);
      typed++;
    }
    ts.forEachChild(n, see);
  };
  see(src);
}

// 2. every checked language matches English
const ph = (s) => [...String(s).matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort().join(",");
for (const lang of langs) {
  const tr = loadLang(lang);
  let same = new Set();
  const samePath = path.join(LOC, lang, "_same.json");
  if (fs.existsSync(samePath)) same = new Set(JSON.parse(fs.readFileSync(samePath, "utf8")));
  let missing = 0;
  for (const [k, v] of Object.entries(en)) {
    // A language may use different plural categories than English (e.g. _many in pt/fr/es).
    const isPlural = /_(zero|one|two|few|many|other)$/.test(k);
    if (!(k in tr)) {
      if (isPlural && Object.keys(tr).some((t) => baseKeys(t) === baseKeys(k))) continue;
      missing++;
      if (missing <= 40) fail(`${lang}: missing "${k}"`);
      continue;
    }
    if (typeof tr[k] !== "string" || !tr[k].trim()) fail(`${lang}: empty "${k}"`);
    if (ph(v) !== ph(tr[k])) fail(`${lang}: placeholders differ for "${k}": en {${ph(v)}} vs {${ph(tr[k])}}`);
    if (tr[k] === v && /[a-z]{3,}\s+[a-z]{3,}\s+[a-z]{3,}/i.test(v) && !same.has(k)) fail(`${lang}: looks untranslated "${k}": ${v}`);
  }
  if (missing > 40) fail(`${lang}: …and ${missing - 40} more missing keys`);
  for (const k of Object.keys(tr)) {
    if (!(k in en) && !enBase.has(baseKeys(k))) fail(`${lang}: extra key not in English "${k}"`);
  }
  console.log(`${lang}: ${Object.keys(tr).length} strings checked against ${Object.keys(en).length} English`);
}

console.log(`${used} t() calls and ${typed} words on pages checked; ${failures ? failures + " problem(s)" : "all good"}`);
process.exit(failures ? 1 : 0);
