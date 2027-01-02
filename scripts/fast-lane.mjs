#!/usr/bin/env node
/**
 * May this change take the fast lane (CLAUDE.md "Two lanes")?
 *
 *   node scripts/fast-lane.mjs [base]     base: origin/claude/repo-access-pl1lmg
 *
 * Yes only for a small change to what is shown: pages, wording, help, SOPs.
 * Everything that decides who may do what, moves money, deletes, or runs on the
 * server or in the database takes the full checks. It lists what it may let
 * through; whatever it doesn't know goes the long way.
 */
import { execFileSync } from "node:child_process";

const MAX_FILES = 40, MAX_LINES = 400;
const WEB = "artifacts/solomonquest/";
const SHOWN = [
  new RegExp(`^${WEB}src/(components|pages|help|i18n|hooks)/`),
  new RegExp(`^${WEB}src/index\\.css$`), new RegExp(`^${WEB}public/`),
  /^artifacts\/api-server\/src\/(sops\/content|i18n)\//,
  /^docs\//, /^tests\//, /^\.claude\/skills\/deepsweep\/SKILL\.md$/,
];
const TEXT = /(^docs\/|^tests\/|\.md$|\/i18n\/.*\.json$|\/help\/|\/sops\/content\/)/;
const SENSITIVE = /(account|acting|admission|apply|auth|bill|book|certificate|contexts|delet|donat|enroll|fee|giving|grade|impersonat|invite|lock|login|member|money|owner|password|pay|permission|price|privilege|receipt|refund|role|school-?switch|sponsor|stripe|super-?admin|transcript|tuition|users?\b|view-?as|view-?only|zelle)/i;

export function whyNot(files) {
  const no = [];
  let lines = 0;
  for (const { path, changed } of files) {
    if (!SHOWN.some((r) => r.test(path))) { no.push(`${path}: not a screen, a text or a test`); continue; }
    if (TEXT.test(path)) continue; // however long: five languages add up
    lines += changed;
    if (SENSITIVE.test(path.slice(path.indexOf("src/") + 4))) no.push(`${path}: about money, permissions, accounts or deletion`);
  }
  const code = files.filter((f) => !TEXT.test(f.path));
  if (code.length > MAX_FILES || lines > MAX_LINES) no.push(`${code.length} files, ${lines} lines of code: not small (${MAX_FILES} / ${MAX_LINES})`);
  return no;
}

if (process.argv[1]?.endsWith("fast-lane.mjs")) {
  const base = process.argv[2] ?? "origin/claude/repo-access-pl1lmg";
  const out = execFileSync("git", ["diff", "--numstat", "--no-renames", `${base}...HEAD`], { encoding: "utf8" });
  const files = out.split("\n").filter(Boolean).map((l) => { const [a, d, path] = l.split("\t"); return { path, changed: (Number(a) || 0) + (Number(d) || 0) }; });
  const no = whyNot(files);
  console.log(no.length ? `full checks:\n  ${no.join("\n  ")}` : `fast lane: ok (${files.length} files)`);
  process.exit(no.length ? 1 : 0);
}
