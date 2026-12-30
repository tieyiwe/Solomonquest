#!/usr/bin/env node
// Fails when a root migration (*.sql) creates a public function or table that
// verify-migrations.sql never mentions. Without this, a function added to an
// existing file later (purge_user in purge-tools.sql) showed "true" in verify
// on databases that had only run the older copy of the file.
//
// Usage: node scripts/verify-coverage-check.mjs   (from the repo root)
// Known gaps are listed in scripts/verify-coverage-allow.txt ("file.sql name"
// per line); keep that list short and shrink it.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { upToDate } from "./sql-objects.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const verify = readFileSync(join(root, "verify-migrations.sql"), "utf8").toLowerCase();
const allowPath = join(root, "scripts", "verify-coverage-allow.txt");
const allow = new Set(
  existsSync(allowPath)
    ? readFileSync(allowPath, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
    : [],
);
const SKIP = new Set(["verify-migrations.sql"]);
const rx = [
  /create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?"?([a-z_][a-z0-9_]*)"?\s*\(/gi,
  /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?([a-z_][a-z0-9_]*)"?\s*\(/gi,
];
const missing = [];
const used = new Set();
for (const file of readdirSync(root).filter((f) => f.endsWith(".sql") && !SKIP.has(f)).sort()) {
  // Strip comments so names in prose don't count.
  const sql = readFileSync(join(root, file), "utf8").replace(/--[^\n]*/g, "");
  const names = new Set();
  for (const r of rx) for (const m of sql.matchAll(r)) names.add(m[1].toLowerCase());
  for (const name of names) {
    const key = `${file} ${name}`;
    if (allow.has(key)) { used.add(key); continue; }
    if (!new RegExp(`\\b${name}\\b`).test(verify)) missing.push(key);
  }
}
const stale = [...allow].filter((k) => !used.has(k));
if (stale.length) console.log(`note: ${stale.length} allow-list entr${stale.length === 1 ? "y is" : "ies are"} no longer needed:\n  ${stale.join("\n  ")}`);
if (missing.length) {
  console.error(`verify-migrations.sql doesn't check ${missing.length} object(s) created by migrations:\n  ${missing.join("\n  ")}`);
  console.error("Add them to that file's row in verify-migrations.sql (to_regprocedure / to_regclass).");
  process.exit(1);
}
// Supabase's SQL editor looks for new tables with a plain text search, labels included, and adds
// "alter table <name> enable row level security" for each: "own switch into the school", after a
// select, became a table called "the" and the whole file failed (42P01). It skips function bodies
// ($$...$$) and comments. So outside those, no "select ... into <word>" and no "create table" in a text.
const trips = [];
for (const file of readdirSync(root).filter((f) => f.endsWith(".sql")).sort()) {
  const sql = readFileSync(join(root, file), "utf8")
    .replace(/(\$[a-zA-Z0-9_]*\$)[\s\S]*?\1/g, "$1$1").replace(/--.*?$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const statements = (sql.match(/'([^']|'')*'|"([^"]|"")*"|\$[a-zA-Z0-9_]*\$[\s\S]*?\$[a-zA-Z0-9_]*\$|;|[^'"$;]+/g) ?? [])
    .reduce((all, tok) => { if (tok === ";") all.push(""); else all[all.length - 1] += tok; return all; }, [""]);
  for (const st of statements) {
    const into = /select\s+.*?\s+into\s+((?:"[^"]+"|\w+)(?:\.(?:"[^"]+"|\w+))?)/is.exec(st);
    const quoted = (st.match(/'(?:[^']|'')*'/g) ?? []).find((q) => /create\s+(?:temp(?:orary)?\s+|unlogged\s+)?table\s+\w/i.test(q));
    if (into) trips.push(`${file}: "... into ${into[1]}"`);
    if (quoted) trips.push(`${file}: ${quoted.slice(0, 100)}`);
  }
}
if (trips.length) {
  console.error(`Supabase's SQL editor would take these for new tables, and fail:\n  ${trips.join("\n  ")}\nSay it in other words, or put it in a function body.`);
  process.exit(1);
}
if (!upToDate()) {
  console.error("artifacts/api-server/src/lib/sqlObjects.gen.ts is out of date (the Health page's list of SQL files): run node scripts/sql-objects.mjs");
  process.exit(1);
}
console.log("verify coverage OK");
