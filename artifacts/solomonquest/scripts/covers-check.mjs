// The cover library: every cover in lib/coverLibrary.ts has its picture and its
// small version in public/covers, light enough, and no file is left over.
//   node scripts/covers-check.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = fs.readFileSync(path.join(root, "src/lib/coverLibrary.ts"), "utf8");
const ids = [...src.slice(src.indexOf("COVER_IDS = ["), src.indexOf("] as const")).matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
const dir = path.join(root, "public/covers");
const files = new Set(fs.readdirSync(dir));
const bad = ids.length ? [] : ["no covers found in src/lib/coverLibrary.ts"];
for (const [name, max] of ids.flatMap((id) => [[`${id}.webp`, 120], [`${id}-s.webp`, 25]])) {
  if (!files.delete(name)) { bad.push(`missing ${name}`); continue; }
  const b = fs.readFileSync(path.join(dir, name));
  if (b.toString("latin1", 8, 12) !== "WEBP") bad.push(`${name} isn't a WebP picture`);
  if (b.length > max * 1024) bad.push(`${name} is ${Math.round(b.length / 1024)} KB (at most ${max})`);
}
for (const f of files) bad.push(`${f} isn't in the library`);
console.log(bad.length ? bad.join("\n") : `covers-check: ok (${ids.length} covers)`);
process.exit(bad.length ? 1 : 0);
