#!/usr/bin/env node
// Writes artifacts/api-server/src/lib/sqlObjects.gen.ts: which tables, columns
// and functions each root SQL file adds, so the console's Health page can name
// the files that were never run in Supabase (routes/platform-health.ts).
// An object belongs to the first file (tests/realstack/order.txt) that makes
// it; one a later file drops is left out, and so are trigger functions, which
// Supabase's API doesn't list. verify-migrations.sql stays the full check.
//   node scripts/sql-objects.mjs           write the file
//   node scripts/sql-objects.mjs --check   fail when it is out of date (run by verify-coverage-check.mjs)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(root, "artifacts/api-server/src/lib/sqlObjects.gen.ts");
const NAME = '(?:public\\.)?"?([a-z_][a-z0-9_]*)"?';

export function sqlObjects() {
  const order = readFileSync(path.join(root, "tests/realstack/order.txt"), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  const owner = new Map(); // "t:table" / "c:table.column" / "f:function" -> file
  for (const file of order) {
    const sql = readFileSync(path.join(root, file), "utf8").replace(/--[^\n]*/g, "");
    const add = (k) => { if (!owner.has(k)) owner.set(k, file); };
    for (const m of sql.matchAll(new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?${NAME}\\s*\\(`, "gi"))) add(`t:${m[1].toLowerCase()}`);
    for (const m of sql.matchAll(new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+${NAME}\\s*\\([\\s\\S]*?\\breturns\\s+(\\w+)`, "gi"))) if (!/^(trigger|event_trigger)$/i.test(m[2])) add(`f:${m[1].toLowerCase()}`);
    for (const m of sql.matchAll(new RegExp(`alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?${NAME}\\s+(add\\s+column[^;]*);`, "gi")))
      for (const c of m[2].matchAll(/add\s+column\s+(?:if\s+not\s+exists\s+)?"?([a-z_][a-z0-9_]*)"?/gi)) add(`c:${m[1].toLowerCase()}.${c[1].toLowerCase()}`);
    // Not followed by a new "create" in the same file: really gone.
    for (const m of sql.matchAll(new RegExp(`drop\\s+(table|function)\\s+(?:if\\s+exists\\s+)?${NAME}`, "gi"))) {
      const k = `${m[1][0].toLowerCase()}:${m[2].toLowerCase()}`;
      const made = new RegExp(`create\\s+(?:or\\s+replace\\s+)?${m[1]}\\s+(?:if\\s+not\\s+exists\\s+)?(?:public\\.)?"?${m[2]}"?\\s*\\(`, "i");
      if (!made.test(sql.slice(m.index))) owner.delete(k);
    }
    for (const m of sql.matchAll(new RegExp(`alter\\s+table\\s+(?:if\\s+exists\\s+)?${NAME}\\s+drop\\s+column\\s+(?:if\\s+exists\\s+)?"?([a-z_][a-z0-9_]*)"?`, "gi"))) owner.delete(`c:${m[1].toLowerCase()}.${m[2].toLowerCase()}`);
  }
  const byFile = {};
  for (const file of order) {
    const mine = [...owner].filter(([, f]) => f === file).map(([k]) => k);
    if (mine.length) byFile[file] = mine;
  }
  return byFile;
}

export function rendered() {
  const lines = Object.entries(sqlObjects()).map(([f, o]) => `  ${JSON.stringify(f)}: ${JSON.stringify(o.join(" "))},`);
  return `// Made by scripts/sql-objects.mjs; don't edit. File -> what it adds: t:table, c:table.column, f:function.\nexport const SQL_OBJECTS: Record<string, string> = {\n${lines.join("\n")}\n};\n`;
}
export const upToDate = () => existsSync(OUT) && readFileSync(OUT, "utf8") === rendered();

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv.includes("--check")) { writeFileSync(OUT, rendered()); console.log("sqlObjects.gen.ts written"); }
  else if (!upToDate()) { console.error("sqlObjects.gen.ts is out of date: run node scripts/sql-objects.mjs"); process.exit(1); }
  else console.log("sqlObjects.gen.ts OK");
}
