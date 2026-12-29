#!/usr/bin/env node
// Prints the package.json slim-deploy.sh installs from: the API's runtime
// packages AND everything they bring, each at the exact version this
// checkout was locked to and tested with (pnpm-lock.yaml). Without the
// "overrides", npm would take whatever version of an indirect package was
// published last, minutes before the deploy: untested, and past the one-day
// waiting time pnpm-workspace.yaml sets against hijacked packages.
//
// Usage (repository root, after pnpm install): node scripts/runtime-deps.mjs <package>...
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

const found = new Map(); // name -> version
function walk(dir) {
  const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
  const seen = found.get(pkg.name);
  if (seen === pkg.version) return;
  // One name, two versions: an override can't say both. slim-deploy.sh then keeps the full install.
  if (seen) throw new Error(`${pkg.name} is needed in two versions (${seen}, ${pkg.version})`);
  found.set(pkg.name, pkg.version);
  const store = dir.slice(0, dir.lastIndexOf(`${path.sep}node_modules${path.sep}`) + "/node_modules".length);
  for (const d of new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {})])) {
    const at = path.join(store, d);
    if (existsSync(at)) walk(realpathSync(at));
    else if (!pkg.optionalDependencies?.[d]) throw new Error(`${pkg.name} needs ${d}, which isn't installed`);
  }
}
const direct = process.argv.slice(2);
for (const p of direct) walk(realpathSync(path.join("artifacts/api-server/node_modules", p)));
const all = Object.fromEntries([...found].sort());
console.log(JSON.stringify({
  name: "solomonquest-api-runtime",
  private: true,
  dependencies: Object.fromEntries(direct.map((p) => [p, all[p]])),
  overrides: Object.fromEntries(Object.entries(all).filter(([n]) => !direct.includes(n))),
}));
