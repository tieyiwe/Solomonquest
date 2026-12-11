#!/usr/bin/env node
// Server translation checks (emails + in-app notifications). Run from
// artifacts/api-server:  node scripts/i18n-check.mjs
//
// Fails (exit 1) when:
//  - a catalog isn't valid JSON / isn't an object of strings
//  - a language is missing a key English has, or has keys English doesn't
//    (plural forms key_one/key_other/... count as one key; every language
//    needs key_other)
//  - {{placeholders}} (and the admission defaults' {single} placeholders)
//    differ from English (compared across all plural forms of a key)
//  - a catalog string contains HTML tags or a raw "&" (catalog text goes into
//    emails unescaped; only the &mdash; entity is allowed)
//  - code uses a literal key (email.*, tuition.*, ...) that English lacks
//  - a longer sentence is identical to English (probably untranslated),
//    unless listed in SAME below
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const LOC = path.join(root, "src/i18n/locales");
const SRC = path.join(root, "src");
const LANGS = ["pt", "fr", "es", "sw"];
const PLURAL = /_(zero|one|two|few|many|other)$/;
// Identical to English on purpose (brand names, formats, loanwords).
const SAME = new Set(["tuition.line.item", "email.resource.type.pdf", "email.resource.type.video", "email.resource.type.audio", "email.resource.type.image", "email.resource.type.document", "email.label.type", "common.role.parent", "email.resource.type.link", "notifications.forum.new_comment", "email.welcome.feature.notifications.title"]);

let failures = 0;
const fail = (msg) => {
  failures++;
  console.log("FAIL " + msg);
};

function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out);
    else if (typeof v !== "string") fail(`${key}: value must be a string`);
    else out[key] = v;
  }
  return out;
}

function load(lang) {
  const file = path.join(LOC, `${lang}.json`);
  try {
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error("not an object");
    return flatten(json);
  } catch (e) {
    fail(`${lang}.json: ${e.message}`);
    return {};
  }
}

/** base key -> { forms: Set, placeholders: Set } */
function group(cat) {
  const out = new Map();
  for (const [k, v] of Object.entries(cat)) {
    const base = k.replace(PLURAL, "");
    const g = out.get(base) ?? { forms: new Set(), placeholders: new Set(), text: [] };
    g.forms.add(k === base ? "" : k.slice(base.length + 1));
    for (const m of v.matchAll(/\{\{\s*(\w+)\s*\}\}/g)) g.placeholders.add(m[1]);
    for (const m of v.matchAll(/(?<!\{)\{(\w+)\}(?!\})/g)) g.placeholders.add(`{${m[1]}}`);
    g.text.push(v);
    out.set(base, g);
  }
  return out;
}

const en = load("en");
const enG = group(en);

function checkStrings(lang, cat) {
  for (const [k, v] of Object.entries(cat)) {
    if (/<[a-zA-Z/!]/.test(v) || />/.test(v.replace(/->/g, ""))) fail(`${lang}: ${k} contains HTML markup`);
    if (/&(?!mdash;)/.test(v)) fail(`${lang}: ${k} contains a raw "&" (only &mdash; is allowed)`);
  }
}
checkStrings("en", en);

for (const lang of LANGS) {
  const cat = load(lang);
  checkStrings(lang, cat);
  const g = group(cat);
  for (const [base, e] of enG) {
    const t = g.get(base);
    if (!t) {
      fail(`${lang}: missing ${base}`);
      continue;
    }
    const plural = e.forms.has("other");
    if (plural && !t.forms.has("other")) fail(`${lang}: ${base} needs a _other form`);
    if (!plural && !t.forms.has("")) fail(`${lang}: ${base} should not be pluralised`);
    const a = [...e.placeholders].sort().join(",");
    const b = [...t.placeholders].sort().join(",");
    if (a !== b) fail(`${lang}: ${base} placeholders differ (en: ${a || "none"}; ${lang}: ${b || "none"})`);
    if (!SAME.has(base) && e.text.join() === t.text.join() && e.text.join().replace(/\{\{\w+\}\}/g, "").replace(/[^A-Za-z]/g, "").length > 12) {
      fail(`${lang}: ${base} is identical to English (untranslated?)`);
    }
  }
  for (const base of g.keys()) if (!enG.has(base)) fail(`${lang}: extra key ${base} (not in English)`);
}

// Literal keys used in code must exist in English.
function walk(dir, files = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, files);
    else if (/\.ts$/.test(e.name)) files.push(p);
  }
  return files;
}
let used = 0;
for (const file of walk(SRC)) {
  const text = fs.readFileSync(file, "utf8");
  for (const m of text.matchAll(/["'`]((?:common|email|tuition|admission|digest|notifications)\.[a-z0-9_.]+)["'`]/g)) {
    used++;
    const key = m[1];
    if (!enG.has(key)) fail(`missing English key "${key}" used in ${path.relative(root, file)}`);
  }
}

console.log(`${Object.keys(en).length} English strings, ${LANGS.length} languages checked, ${used} key uses in code`);
if (failures) {
  console.log(`${failures} problem(s)`);
  process.exit(1);
}
console.log("i18n check passed");
