#!/usr/bin/env node
// SOP hub content checks. Run from artifacts/api-server:  node scripts/sop-check.mjs
//
// Fails (exit 1) when:
//  - a content file isn't valid JSON or has the wrong shape
//  - an English SOP has a duplicate or malformed id, an unknown audience or
//    category, a non-positive minutes value, a bad date, no steps, an empty
//    text field, a link that isn't an in-app path, or a related id that
//    doesn't exist (or points at itself)
//  - a language is missing a SOP, has an SOP English doesn't, or doesn't
//    match English's structure: same number of prerequisites, steps, "done"
//    checks and problems, and per step the same where/tip/warning fields
//  - a translation repeats English word for word in a longer sentence
//    (probably untranslated)
//  - a related SOP is visible to fewer roles than the SOP linking to it
//    (warning only: the API drops related SOPs the reader can't see)
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DIR = path.join(root, "src/sops/content");
const LANGS = ["pt", "fr", "es", "sw"];
const AUDIENCES = new Set(["admin", "teacher", "staff", "all_staff", "owner", "super_admin"]);
const CATEGORIES = new Set(["setup", "people", "admissions", "finance", "academics", "teaching", "grading", "communication", "insights", "account", "security", "platform"]);
const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// Who can read each audience (admins read every school SOP; "owner" SOPs are
// the school owner's and super admins' only; an owner reads everything an admin does).
const READERS = { admin: ["admin", "owner"], teacher: ["admin", "owner", "teacher"], staff: ["admin", "owner", "staff"], all_staff: ["admin", "owner", "teacher", "staff"], owner: ["owner"], super_admin: [] };

let failures = 0;
let warnings = 0;
const fail = (msg) => { failures++; console.log("FAIL " + msg); };
const warn = (msg) => { warnings++; console.log("warn " + msg); };

function load(lang) {
  const file = path.join(DIR, `${lang}.json`);
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    fail(`${lang}.json: ${e.message}`);
    return null;
  }
}
const isText = (v) => typeof v === "string" && v.trim().length > 0;
const textList = (where, v) => {
  if (!Array.isArray(v)) return fail(`${where}: must be a list`);
  v.forEach((x, i) => { if (!isText(x)) fail(`${where}[${i}]: empty or not text`); });
};

// ── English: the structure ──────────────────────────────────────────────────
const en = load("en");
if (!en || !Array.isArray(en.sops)) {
  fail("en.json: needs a \"sops\" list");
  process.exit(1);
}
const ids = new Set();
for (const s of en.sops) {
  const at = `en ${s.id ?? "(no id)"}`;
  if (!isText(s.id) || !ID.test(s.id)) fail(`${at}: id must be lowercase words joined by hyphens`);
  if (ids.has(s.id)) fail(`${at}: duplicate id`);
  ids.add(s.id);
  if (!AUDIENCES.has(s.audience)) fail(`${at}: unknown audience "${s.audience}"`);
  if (!CATEGORIES.has(s.category)) fail(`${at}: unknown category "${s.category}"`);
  if (!Number.isInteger(s.minutes) || s.minutes <= 0) fail(`${at}: minutes must be a whole number above 0`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.updated ?? "") || Number.isNaN(Date.parse(s.updated))) fail(`${at}: updated must be a YYYY-MM-DD date`);
  if (!isText(s.title)) fail(`${at}: title is empty`);
  if (!isText(s.summary)) fail(`${at}: summary is empty`);
  textList(`${at} before`, s.before);
  textList(`${at} done`, s.done);
  if (Array.isArray(s.done) && s.done.length === 0) fail(`${at}: needs at least one "done" check`);
  if (!Array.isArray(s.steps) || s.steps.length === 0) fail(`${at}: needs steps`);
  (s.steps ?? []).forEach((st, i) => {
    const w = `${at} step ${i + 1}`;
    if (!isText(st.action)) fail(`${w}: action is empty`);
    for (const k of ["where", "tip", "warning"]) if (k in st && !isText(st[k])) fail(`${w}: ${k} is empty`);
    if ("link" in st && !(typeof st.link === "string" && st.link.startsWith("/") && !st.link.startsWith("//"))) fail(`${w}: link must be an in-app path like /dashboard/admin`);
    const extra = Object.keys(st).filter((k) => !["action", "where", "link", "tip", "warning"].includes(k));
    if (extra.length) fail(`${w}: unknown fields ${extra.join(", ")}`);
  });
  if (!Array.isArray(s.problems)) fail(`${at}: problems must be a list`);
  (s.problems ?? []).forEach((p, i) => { if (!isText(p?.q) || !isText(p?.a)) fail(`${at} problem ${i + 1}: needs q and a`); });
  if (!Array.isArray(s.related)) fail(`${at}: related must be a list`);
}
const byId = new Map(en.sops.map((s) => [s.id, s]));
for (const s of en.sops) {
  for (const r of s.related ?? []) {
    if (r === s.id) fail(`en ${s.id}: related to itself`);
    else if (!byId.has(r)) fail(`en ${s.id}: related id "${r}" doesn't exist`);
    else {
      const hidden = READERS[s.audience]?.filter((role) => !READERS[byId.get(r).audience]?.includes(role)) ?? [];
      if (hidden.length) warn(`en ${s.id}: related "${r}" is hidden from ${hidden.join(", ")} (left out for them)`);
    }
  }
}

// ── Other languages: same SOPs, same shape ──────────────────────────────────
const sameAsEnglish = (a, b) => typeof a === "string" && a === b && a.split(/\s+/).length >= 5;
for (const lang of LANGS) {
  const doc = load(lang);
  if (!doc) continue;
  const t = doc.sops;
  if (!t || typeof t !== "object" || Array.isArray(t)) { fail(`${lang}.json: "sops" must be an object keyed by SOP id`); continue; }
  for (const id of Object.keys(t)) if (!byId.has(id)) fail(`${lang} ${id}: not an English SOP`);
  for (const s of en.sops) {
    const x = t[s.id];
    const at = `${lang} ${s.id}`;
    if (!x) { fail(`${at}: missing`); continue; }
    for (const k of ["title", "summary"]) {
      if (!isText(x[k])) fail(`${at}: ${k} is empty`);
      else if (sameAsEnglish(x[k], s[k])) fail(`${at}: ${k} is identical to English`);
    }
    for (const k of ["before", "done"]) {
      textList(`${at} ${k}`, x[k]);
      if (Array.isArray(x[k]) && x[k].length !== s[k].length) fail(`${at}: ${k} has ${x[k].length} items, English has ${s[k].length}`);
      (x[k] ?? []).forEach((v, i) => { if (sameAsEnglish(v, s[k][i])) fail(`${at} ${k}[${i}]: identical to English`); });
    }
    if (!Array.isArray(x.steps) || x.steps.length !== s.steps.length) {
      fail(`${at}: ${Array.isArray(x.steps) ? x.steps.length : "no"} steps, English has ${s.steps.length}`);
    } else {
      s.steps.forEach((st, i) => {
        const xs = x.steps[i] ?? {};
        const w = `${at} step ${i + 1}`;
        if (!isText(xs.action)) fail(`${w}: action is empty`);
        else if (sameAsEnglish(xs.action, st.action)) fail(`${w}: action is identical to English`);
        for (const k of ["where", "tip", "warning"]) {
          if (!!st[k] !== !!xs[k]) fail(`${w}: ${k} ${st[k] ? "missing" : "not in English"}`);
          else if (xs[k] && !isText(xs[k])) fail(`${w}: ${k} is empty`);
          else if (k !== "where" && sameAsEnglish(xs[k], st[k])) fail(`${w}: ${k} is identical to English`);
        }
        if ("link" in xs) fail(`${w}: links belong in en.json only`);
      });
    }
    if (!Array.isArray(x.problems) || x.problems.length !== s.problems.length) {
      fail(`${at}: problems has ${Array.isArray(x.problems) ? x.problems.length : "no"} items, English has ${s.problems.length}`);
    } else {
      x.problems.forEach((p, i) => {
        if (!isText(p?.q) || !isText(p?.a)) fail(`${at} problem ${i + 1}: needs q and a`);
        else if (sameAsEnglish(p.a, s.problems[i].a)) fail(`${at} problem ${i + 1}: identical to English`);
      });
    }
    for (const k of ["related", "audience", "category", "minutes", "id"]) if (k in x) fail(`${at}: ${k} belongs in en.json only`);
  }
}

const counts = {};
for (const s of en.sops) counts[s.audience] = (counts[s.audience] ?? 0) + 1;
console.log(`${en.sops.length} SOPs (${Object.entries(counts).map(([a, n]) => `${a} ${n}`).join(", ")}), languages: en ${LANGS.join(" ")}`);
if (failures) {
  console.log(`\n${failures} problem(s)${warnings ? `, ${warnings} warning(s)` : ""}.`);
  process.exit(1);
}
console.log(`SOP content OK${warnings ? ` (${warnings} warning(s))` : ""}.`);
