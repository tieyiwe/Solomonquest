// Lists every Express route of the API (file:METHOD path) into routes.txt (used by the GET/tenant sweeps).
//   node gen-routes.mjs [repo]   (default: this checkout)
import fs from "node:fs"; import path from "node:path";
import { REPO } from "./config.mjs";
const dir = path.join(process.argv[2] || REPO, "artifacts/api-server/src/routes");
const out = [];
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".ts")).sort()) {
  const s = fs.readFileSync(path.join(dir, f), "utf8");
  for (const m of s.matchAll(/router\.(get|post|patch|put|delete)\(\s*["'`]([^"'`]+)/g)) out.push(`${f.slice(0, -3)}:${m[1].toUpperCase()} ${m[2]}`);
  // bulk-actions.ts registers its POST routes through bulkRoute("/bulk/...", spec)
  for (const m of s.matchAll(/bulkRoute\(\s*["'`]([^"'`]+)/g)) out.push(`${f.slice(0, -3)}:POST ${m[1]}`);
}
fs.writeFileSync(new URL("./routes.txt", import.meta.url), out.join("\n"));
console.log(out.length, "routes");
