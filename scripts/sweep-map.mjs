#!/usr/bin/env node
// The deepsweep's memory: what has been swept, when and how, which ways of
// looking have been tried, and which lessons exist. Stored in
// docs/sweeps/ledger.json; used by .claude/skills/deepsweep/SKILL.md.
//
//   node scripts/sweep-map.mjs              what was never swept, what changed since, angles never tried
//   node scripts/sweep-map.mjs --all        the same, with every file listed
//   node scripts/sweep-map.mjs mark <read|tested|attacked> "<evidence>" <path or folder/>...
//   node scripts/sweep-map.mjs angle <id> "<result>"            an angle was used
//   node scripts/sweep-map.mjs angle-new <id> "<what it is>"    a new way of looking
//   node scripts/sweep-map.mjs run '<json>'                     the scores of a sweep ("kind": "focused" or "full")
//   node scripts/sweep-map.mjs next                             which kind is due: a focused round or a full sweep
//   node scripts/sweep-map.mjs sync                             record new lessons from SKILL.md
//   node scripts/sweep-map.mjs automate "<lesson>" <check file>   the lesson is enforced by a check
//   node scripts/sweep-map.mjs --check      CI: the ledger is sound and no lesson was lost
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.env.SWEEP_ROOT ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LEDGER = path.join(ROOT, "docs/sweeps/ledger.json");
const SKILL = path.join(ROOT, ".claude/skills/deepsweep/SKILL.md");
const DEPTHS = ["read", "tested", "attacked"];
const KINDS = ["focused", "full"];
const MIN_FOCUSED = 3, MAX_FOCUSED = 5;
// A full sweep is also due once this many changes to the app, or days, have passed since the last one.
const MAX_CHANGES = 10, MAX_DAYS = 3;
// The owner's limit on usage: one full sweep a day, unless the owner asks for another.
const HOURS_BETWEEN_FULL = 24;
const RUN_FIELDS = ["kind", "date", "report", "findings", "newKinds", "outsideChecklist", "escaped", "planted", "plantedCaught"];
const SKIP = new Set(["node_modules", "dist", ".git", ".claude", "out", "logs"]);
const CODE = /\.(tsx?|mjs|cjs|js|sh|sql|ya?ml|css|html)$/;
const FOLDERS = ["artifacts", "lib", "scripts", "tests", ".github"];

const die = (m) => { console.error(`sweep-map: ${m}`); process.exit(1); };
const today = () => new Date().toISOString().slice(0, 10);
const hash = (f) => createHash("sha1").update(readFileSync(path.join(ROOT, f))).digest("hex").slice(0, 12);

function inventory() {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const p = path.posix.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(p); }
      else if (e.isFile() && CODE.test(e.name)) out.push(p);
    }
  };
  for (const f of FOLDERS) if (existsSync(path.join(ROOT, f))) walk(f);
  for (const e of readdirSync(ROOT, { withFileTypes: true })) if (e.isFile() && CODE.test(e.name)) out.push(e.name);
  return out.sort();
}
/** Where a file belongs in the summary. */
function groupOf(f) {
  if (!f.includes("/")) return f.endsWith(".sql") ? "SQL files" : "root files";
  const p = f.split("/");
  if (p[0] !== "artifacts") return p.slice(0, Math.min(2, p.length - 1)).join("/");
  return p.slice(0, Math.min(p.length - 1, p[2] === "src" ? 5 : 3)).join("/");
}
function lessonsInSkill() {
  const s = readFileSync(SKILL, "utf8");
  const i = s.search(/^## Lessons learned/m);
  if (i < 0) die("SKILL.md has no \"Lessons learned\" section");
  return [...s.slice(i).matchAll(/^- \*\*(.+?)\*\*/gm)].map((m) => m[1].replace(/:$/, "").trim());
}

/** Focused rounds since the last full sweep decide what comes next (SKILL.md, rule 5). */
function due() {
  const what = dueByCount();
  const at = Date.parse(ledger.lastFull?.at ?? "");
  const hours = (Date.now() - at) / 3_600_000;
  if (!what.startsWith("full") || !(hours < HOURS_BETWEEN_FULL)) return what;
  const from = new Date(at + HOURS_BETWEEN_FULL * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
  return `focused round: a ${what} is due, but the last one ended ${Math.max(0, Math.floor(hours))} hour(s) ago. The next may start from ${from} UTC, or now if the owner says so`;
}
function dueByCount() {
  const last = ledger.lastFull;
  if (last) {
    const days = Math.floor((Date.parse(today()) - Date.parse(last.date)) / 86_400_000);
    if (days >= MAX_DAYS) return `full sweep (${days} days since the last one, ${last.date}; ${MAX_DAYS} is the most)`;
    let changes = null;
    try { changes = execFileSync("git", ["log", "--no-merges", "--format=%h", `${last.commit}..HEAD`, "--", "artifacts/*/src/*", "*.sql"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean).length; } catch { /* history not here: say so below */ }
    if (changes === null) return `full sweep, unless you can tell that fewer than ${MAX_CHANGES} changes were made since ${last.commit} (its history isn't in this checkout)`;
    if (changes >= MAX_CHANGES) return `full sweep (${changes} changes to the app since the last one, ${last.date}; ${MAX_CHANGES} is the most)`;
  }
  const rounds = ledger.runs.slice(ledger.runs.findLastIndex((r) => r.kind === "full") + 1);
  const n = rounds.length, fresh = n ? rounds[n - 1].newKinds : 0;
  if (n >= MAX_FOCUSED) return `full sweep (${n} focused rounds done, ${MAX_FOCUSED} is the most)`;
  if (n >= MIN_FOCUSED && !fresh) return `full sweep (${n} focused rounds done, the latest found no new kind of bug)`;
  return `focused round ${n + 1} (${n} done since the last full sweep; a full sweep follows after ${MIN_FOCUSED} to ${MAX_FOCUSED})`;
}

let ledger;
try { ledger = JSON.parse(readFileSync(LEDGER, "utf8")); } catch (e) { die(`can't read docs/sweeps/ledger.json: ${e.message}`); }
for (const k of ["areas", "angles", "lessons"]) if (!ledger[k] || typeof ledger[k] !== "object" || Array.isArray(ledger[k])) die(`ledger.json: "${k}" must be an object`);
if (!Array.isArray(ledger.runs)) die('ledger.json: "runs" must be a list');
const save = () => {
  const sort = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(LEDGER, JSON.stringify({ ...ledger, areas: sort(ledger.areas), angles: sort(ledger.angles) }, null, 1) + "\n");
};

const [cmd = "", ...args] = process.argv.slice(2);

if (cmd === "mark") {
  const [how, evidence, ...paths] = args;
  if (!DEPTHS.includes(how)) die(`mark: how it was swept must be one of ${DEPTHS.join(", ")}`);
  if (!evidence || evidence.trim().length < 10) die("mark: say what was done (a test file, a report section)");
  if (!paths.length) die("mark: name at least one file or folder/");
  const inv = inventory();
  const hit = new Set();
  for (const p of paths) {
    const m = inv.filter((f) => f === p || (p.endsWith("/") && f.startsWith(p)));
    if (!m.length) die(`mark: nothing matches ${p} (a folder ends with /)`);
    m.forEach((f) => hit.add(f));
  }
  for (const f of hit) ledger.areas[f] = { date: today(), how, hash: hash(f), evidence: evidence.trim() };
  save();
  console.log(`marked ${hit.size} file(s) as ${how}`);
} else if (cmd === "angle" || cmd === "angle-new") {
  const [id, text] = args;
  if (!id || !text) die(`${cmd}: needs an id and a text`);
  if (cmd === "angle-new") {
    if (ledger.angles[id]) die(`angle "${id}" exists already`);
    ledger.angles[id] = { what: text, last: null, result: null };
  } else {
    if (!ledger.angles[id]) die(`no angle "${id}": add it with angle-new`);
    Object.assign(ledger.angles[id], { last: today(), result: text });
  }
  save();
  console.log(`angle ${id}: saved`);
} else if (cmd === "run") {
  let r;
  try { r = JSON.parse(args[0]); } catch { die("run: needs JSON"); }
  const missing = RUN_FIELDS.filter((k) => r?.[k] === undefined);
  if (missing.length) die(`run: missing ${missing.join(", ")}`);
  if (!KINDS.includes(r.kind)) die('run: "kind" must be focused or full');
  if (!/^\d{4}-\d\d-\d\d$/.test(r.date)) die("run: date must be YYYY-MM-DD");
  if (r.plantedCaught > r.planted) die("run: more planted bugs caught than planted");
  ledger.runs.push(r);
  if (r.kind === "full") ledger.lastFull = { date: r.date, at: new Date().toISOString(), commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim() };
  save();
  console.log("run saved");
} else if (cmd === "next") {
  console.log(`Next: ${due()}`);
} else if (cmd === "sync") {
  let n = 0;
  for (const l of lessonsInSkill()) if (!(l in ledger.lessons)) { ledger.lessons[l] = null; n++; }
  save();
  console.log(`${n} new lesson(s) recorded, ${Object.keys(ledger.lessons).length} in all`);
} else if (cmd === "automate") {
  const [l, file] = args;
  if (!(l in ledger.lessons)) die(`no lesson "${l}"`);
  if (!file || !existsSync(path.join(ROOT, file))) die(`no such check: ${file}`);
  ledger.lessons[l] = file;
  save();
  console.log("saved");
} else if (cmd === "--check") {
  const bad = [];
  const known = lessonsInSkill();
  for (const l of known) if (!(l in ledger.lessons)) bad.push(`lesson not recorded: "${l}" (run: node scripts/sweep-map.mjs sync)`);
  for (const [l, by] of Object.entries(ledger.lessons)) {
    if (by && !existsSync(path.join(ROOT, by))) bad.push(`lesson "${l}" is said to be enforced by ${by}, which doesn't exist`);
    if (!known.includes(l) && !by) bad.push(`lesson lost from SKILL.md: "${l}" (only a lesson enforced by an automatic check may leave)`);
  }
  for (const [f, a] of Object.entries(ledger.areas)) if (!DEPTHS.includes(a.how) || !a.hash || !/^\d{4}-\d\d-\d\d$/.test(a.date ?? "") || !a.evidence) bad.push(`area ${f}: needs date, how, hash and evidence`);
  for (const [id, a] of Object.entries(ledger.angles)) if (!a.what) bad.push(`angle ${id}: says nothing`);
  for (const r of ledger.runs) for (const k of RUN_FIELDS) if (r[k] === undefined) bad.push(`run ${r.date}: missing ${k}`);
  for (const r of ledger.runs) if (!KINDS.includes(r.kind)) bad.push(`run ${r.date}: kind must be focused or full`);
  if (bad.length) { bad.forEach((b) => console.error(`  ${b}`)); die(`${bad.length} problem(s)`); }
  console.log(`sweep-map: ok (${known.length} lessons, ${Object.values(ledger.lessons).filter(Boolean).length} enforced by a check)`);
} else if (cmd === "" || cmd === "--all") {
  const groups = new Map();
  const inv = inventory();
  let never = 0, changed = 0, shallow = 0;
  for (const f of inv) {
    const g = groupOf(f), a = ledger.areas[f];
    const e = groups.get(g) ?? groups.set(g, { total: 0, never: [], changed: [], shallow: [], oldest: "" }).get(g);
    e.total++;
    if (!a) { e.never.push(f); never++; continue; }
    if (a.hash !== hash(f)) { e.changed.push(f); changed++; }
    else if (a.how === "read") { e.shallow.push(f); shallow++; }
    if (!e.oldest || a.date < e.oldest) e.oldest = a.date;
  }
  console.log(`${inv.length} files: ${never} with no sweep on record, ${changed} changed since their last sweep, ${shallow} only read, never tested\n`);
  const rows = [...groups].filter(([, e]) => e.never.length + e.changed.length + e.shallow.length).sort((a, b) => b[1].never.length + b[1].changed.length - a[1].never.length - a[1].changed.length);
  if (rows.length) console.log("never  changed  only read  of   oldest      where");
  for (const [g, e] of rows) {
    console.log(`${String(e.never.length).padStart(5)}  ${String(e.changed.length).padStart(7)}  ${String(e.shallow.length).padStart(9)}  ${String(e.total).padEnd(4)} ${(e.oldest || "-").padEnd(11)} ${g}`);
    if (cmd === "--all") for (const [k, l] of [["never", e.never], ["changed", e.changed], ["only read", e.shallow]]) l.forEach((f) => console.log(`         ${k}: ${f}`));
  }
  const angles = Object.entries(ledger.angles).sort((a, b) => (a[1].last ?? "") < (b[1].last ?? "") ? -1 : 1);
  console.log("\nWays of looking, longest unused first:");
  for (const [id, a] of angles) console.log(`  ${(a.last ?? "never").padEnd(11)} ${id}: ${a.what}`);
  const manual = Object.values(ledger.lessons).filter((x) => !x).length;
  console.log(`\nLessons: ${Object.keys(ledger.lessons).length}, of which ${manual} rely on someone remembering (no automatic check).`);
  console.log(`\nNext: ${due()}`);
  if (ledger.runs.length) {
    console.log("\nSweeps so far: kind, date, findings, new kinds, found outside the checklist, escaped since the sweep before, planted bugs caught");
    for (const r of ledger.runs) console.log(`  ${r.kind.padEnd(7)}  ${r.date}  ${r.findings}  ${r.newKinds}  ${r.outsideChecklist}  ${r.escaped}  ${r.plantedCaught}/${r.planted}`);
  }
} else die(`unknown command ${cmd}`);
