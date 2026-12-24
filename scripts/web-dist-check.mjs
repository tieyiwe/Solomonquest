#!/usr/bin/env node
// What the static host serves (artifacts/solomonquest/dist/public, every file
// is public) must hold no source maps and no privileged key. Run after
// `pnpm run build` (CI does). Exit 1 on any finding.
//   - *.map files, or a sourceMappingURL comment pointing at one;
//   - a Supabase JWT whose role isn't "anon" (the service role bypasses RLS);
//   - Stripe secret / webhook keys, private key blocks, Anthropic keys.
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const dist = path.join(root, "artifacts/solomonquest/dist/public");
if (!fs.existsSync(path.join(dist, "index.html"))) {
  console.error("web-dist-check: no build at artifacts/solomonquest/dist/public (run pnpm run build)");
  process.exit(1);
}
const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else files.push(p);
  }
})(dist);

const problems = [];
const TEXT = /\.(js|mjs|css|html|json|txt|svg|webmanifest|xml)$/i;
const SECRET = [
  [/\bsk_(live|test)_[A-Za-z0-9]{10,}/, "Stripe secret key"],
  [/\brk_(live|test)_[A-Za-z0-9]{10,}/, "Stripe restricted key"],
  [/\bwhsec_[A-Za-z0-9]{10,}/, "Stripe webhook secret"],
  [/\bsk-ant-[A-Za-z0-9_-]{10,}/, "Anthropic API key"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
  [/\bsb_secret_[A-Za-z0-9_-]{10,}/, "Supabase secret key"],
];
for (const f of files) {
  const rel = path.relative(dist, f);
  if (/\.map$/i.test(f)) problems.push(`${rel}: source map served to everyone`);
  if (!TEXT.test(f)) continue;
  const text = fs.readFileSync(f, "utf8");
  // The address itself, right after the "=": code that only handles such
  // comments (a CSS parser in the live view of help sessions) names no map.
  if (/[#@]\s*sourceMappingURL=(?!data:)[^\s"'`()*,;<>]+\.map\b/.test(text)) problems.push(`${rel}: points at a source map`);
  for (const [re, what] of SECRET) if (re.test(text)) problems.push(`${rel}: contains a ${what}`);
  for (const m of text.matchAll(/eyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}/g)) {
    let role = null;
    try { role = JSON.parse(Buffer.from(m[1], "base64url").toString("utf8")).role ?? null; } catch { /* not a JWT */ }
    if (role && role !== "anon") problems.push(`${rel}: contains a JWT with role "${role}"`);
  }
}
if (problems.length) {
  console.error("web-dist-check: the web build would publish:\n  " + problems.join("\n  "));
  process.exit(1);
}
console.log(`web-dist-check: ok (${files.length} files, no source maps or privileged keys)`);
