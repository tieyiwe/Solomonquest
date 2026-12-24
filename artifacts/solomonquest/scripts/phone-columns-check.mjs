#!/usr/bin/env node
// Three or more columns on a phone. A grid written `grid-cols-3` without a
// `sm:` in front keeps its three columns on a 320px screen, where amounts and
// names no longer fit. The places below were there when this check was added
// (short numbers, tabs, days, emoji). A new one fails here: write
// `sm:grid-cols-3`, or check it at 320px with large text and add it.
//   node scripts/phone-columns-check.mjs          (run from artifacts/solomonquest)
import fs from "node:fs";
import path from "node:path";

const SRC = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../src");
const KNOWN = {
  "components/accounting/BulkRemindDialog.tsx": 1,
  "components/bulk/BulkRunDialog.tsx": 1,
  "components/chat/EmojiPicker.tsx": 1,
  "pages/admin/AdminActivity.tsx": 1,
  "pages/admin/AdminAdmissions.tsx": 1,
  "pages/admin/AdminBulkImport.tsx": 1,
  "pages/admin/AdminResources.tsx": 1,
  "pages/reports/AtRiskStudents.tsx": 1,
  "pages/student/StudentAssignments.tsx": 1,
  "pages/student/StudentCourseDetail.tsx": 1,
  "pages/student/StudentQuizTake.tsx": 2,
  "pages/teacher/TeacherAnalytics.tsx": 1,
  "pages/teacher/TeacherAttendance.tsx": 3,
};
const FIXED = /(?:^|[\s"'`])grid-cols-(?:[3-9]|1\d)(?![\w-])/g;
const found = {};
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (p !== path.join(SRC, "help") && e.name !== "ui") walk(p); continue; }
    if (!e.name.endsWith(".tsx")) continue;
    const n = (fs.readFileSync(p, "utf8").match(FIXED) ?? []).length;
    if (n) found[path.relative(SRC, p).split(path.sep).join("/")] = n;
  }
})(SRC);
const bad = Object.entries(found).filter(([f, n]) => n > (KNOWN[f] ?? 0));
for (const [f, n] of bad) console.error(`${f}: ${n} grid(s) with 3 or more columns on a phone (${KNOWN[f] ?? 0} known). Use sm:grid-cols-…, or check it at 320px and add it to this script.`);
for (const [f, n] of Object.entries(KNOWN)) if ((found[f] ?? 0) < n) console.log(`note: ${f} now has ${found[f] ?? 0}; lower its number here`);
if (bad.length) process.exit(1);
console.log(`phone-columns-check: ok (${Object.keys(found).length} known files)`);
