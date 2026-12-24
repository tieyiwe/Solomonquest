#!/usr/bin/env node
// Typecheck both artifacts and fail when there is an error that is not in the
// known baseline, counted per file and error code, so fixing one old error never
// makes room for a new one. Also fails when the compiler itself did not run. Run after `npx tsc -b lib/api-client-react lib/api-zod`.
//
//   node scripts/typecheck-baseline.mjs
//
// When a count drops, lower its baseline here in the same change
// (node scripts/typecheck-baseline.mjs --print shows the current one).
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = {
  "api-server": {
    "src/routes/chat.ts TS2345": 2,
    "src/routes/course-resources.ts TS2345": 3,
    "src/routes/grading.ts TS7030": 2,
    "src/routes/super-admin.ts TS2322": 3,
    "src/routes/super-admin.ts TS2345": 1,
  },
  solomonquest: {
    "src/components/layout/AdminLayout.tsx TS2741": 1,
    "src/components/layout/StudentLayout.tsx TS2741": 1,
    "src/components/layout/TeacherLayout.tsx TS2741": 1,
    "src/contexts/AuthContext.tsx TS2307": 1,
    "src/contexts/AuthContext.tsx TS2741": 1,
    "src/pages/admin/AdminUsers.tsx TS2741": 5,
    "src/pages/school/SchoolApply.tsx TS2741": 1,
    "src/pages/student/StudentAssignments.tsx TS2741": 1,
    "src/pages/student/StudentCourseDetail.tsx TS2741": 2,
    "src/pages/student/StudentTranscript.tsx TS2741": 1,
    "src/pages/teacher/TeacherAssignments.tsx TS2741": 2,
    "src/pages/teacher/TeacherCourseDetail.tsx TS2741": 4,
    "src/pages/teacher/TeacherGradebook.tsx TS2741": 3,
    "src/pages/teacher/TeacherReminders.tsx TS7030": 1,
  },
};

/** "src/a.ts TS2345" for a line of the compiler's output. */
const keyOf = (l) => { const m = l.match(/^(.+?)\(\d+,\d+\): error (TS\d+)/); return m ? `${m[1]} ${m[2]}` : l.trim(); };

let failed = false;
for (const [pkg, allowed] of Object.entries(BASELINE)) {
  const dir = join(root, "artifacts", pkg);
  const r = spawnSync("npx", ["tsc", "-p", "tsconfig.json", "--noEmit"], { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const errors = `${r.stdout}\n${r.stderr}`.split("\n").filter((l) => /error TS\d+/.test(l));
  const found = {};
  for (const e of errors) (found[keyOf(e)] ??= []).push(e);
  if (process.argv.includes("--print")) {
    console.log(pkg, JSON.stringify(Object.fromEntries(Object.entries(found).map(([k, l]) => [k, l.length])), null, 2));
    continue;
  }
  const n = errors.length, old = Object.values(allowed).reduce((a, b) => a + b, 0);
  // tsc ends with 0 (clean) or 1/2 (errors it printed); anything else is a compiler that never checked.
  if (r.error || r.signal || ![0, 1, 2].includes(r.status) || (r.status !== 0 && n === 0)) {
    failed = true;
    console.log(`${pkg}: the type check did not run (exit ${r.status ?? r.signal ?? r.error?.message}):\n${`${r.stdout}\n${r.stderr}`.slice(-2000)}`);
    continue;
  }
  const fresh = Object.entries(found).filter(([k, l]) => l.length > (allowed[k] ?? 0));
  if (fresh.length) {
    failed = true;
    console.log(`${pkg}: ${n} type errors (baseline ${old}) — new errors in:`);
    for (const [, l] of fresh) for (const e of l) console.log("  " + e);
  } else {
    console.log(`${pkg}: ${n} type errors (baseline ${old})${n < old ? " — lower the baseline in scripts/typecheck-baseline.mjs" : ""}`);
  }
}
process.exit(failed ? 1 : 0);
