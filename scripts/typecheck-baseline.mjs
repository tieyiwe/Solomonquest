#!/usr/bin/env node
// Typecheck both artifacts and fail only when the number of errors RISES
// above the known baseline (the code base carries a few old ones; new code
// must not add any). Run after `npx tsc -b lib/api-client-react lib/api-zod`.
//
//   node scripts/typecheck-baseline.mjs
//
// When a count drops, lower its baseline here in the same change.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = { "api-server": 11, solomonquest: 25 };

let failed = false;
for (const [pkg, allowed] of Object.entries(BASELINE)) {
  const dir = join(root, "artifacts", pkg);
  const r = spawnSync("npx", ["tsc", "-p", "tsconfig.json", "--noEmit"], { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const errors = `${r.stdout}\n${r.stderr}`.split("\n").filter((l) => /error TS\d+/.test(l));
  const n = errors.length;
  if (n > allowed) {
    failed = true;
    console.log(`${pkg}: ${n} type errors (baseline ${allowed}) — new errors:`);
    for (const e of errors) console.log("  " + e);
  } else {
    console.log(`${pkg}: ${n} type errors (baseline ${allowed})${n < allowed ? " — lower the baseline in scripts/typecheck-baseline.mjs" : ""}`);
  }
}
process.exit(failed ? 1 : 0);
