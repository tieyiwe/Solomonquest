// Tenant suite: the shared tenant check (artifacts/api-server/src/lib/tenant.ts)
// tried by the "awkward accounts" every route must survive (CLAUDE.md rule 2):
//
//   mm    a person with several roles across two schools: teacher at Beta
//         (active there), student at Alpha (enrolled in Biology)
//   pX    a parent of a child in another school: parent at Beta, linked to s1
//         who studies at Alpha only
//   sup   a platform supervisor with only the default permission
//   orph  an account with a role (teacher) but no school
//
// plus s1 / tA made members of both schools where a check needs it.
//   node suites/tenant/run.mjs [filter]
import fs from "node:fs";
import path from "node:path";
import { makeCtx } from "../../realctx.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const HERE = path.dirname(new URL(import.meta.url).pathname);

function seedObject() {
  const S = coreSeed();
  S.profiles.push(
    { id: "mm", role: "teacher", school_id: "sB", first_name: "Max", last_name: "Multi", email: "mm@x.test" },
    { id: "pX", role: "parent", school_id: "sB", first_name: "Paz", last_name: "Elsewhere", email: "px@x.test" },
    { id: "pB2", role: "parent", school_id: "sB", first_name: "Bel", last_name: "BetaParent", email: "pb2@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "orph", role: "teacher", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
  );
  S.course_enrollments.push({ course_id: "cA", student_id: "mm", status: "active" });
  S.parent_student_links.push({ id: "lX", parent_id: "pX", student_id: "s1" });
  return S;
}

const ctx = await makeCtx({
  name: "tenant",
  seedObject,
  afterSeed: () => {
    // mm is also a student at Alpha; the supervisor has the default permission only.
    ctx.sql(`insert into school_memberships (user_id, school_id, role) values ('${ctx.A.toU.get("mm")}', '${ctx.A.toU.get("sA")}', 'student') on conflict (user_id, school_id) do update set role = excluded.role;
             insert into platform_supervisor_permissions (user_id, permissions) values ('${ctx.A.toU.get("sup")}', array['schools.toggle_active']) on conflict (user_id) do update set permissions = excluded.permissions;`);
  },
});
const { call, check, expect, ok, show, sql, A } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const member = (user, school, role) => sql(`insert into school_memberships (user_id, school_id, role) values ('${u(user)}', '${u(school)}', '${role}') on conflict (user_id, school_id) do update set role = excluded.role`);
const activate = (user, school, role) => sql(`update profiles set school_id = '${u(school)}', role = '${role}' where id = '${u(user)}'`);
const today = new Date().toISOString().slice(0, 10);
const AWKWARD = ["mm", "pX", "sup", "orph"];

// ── reads of a person ────────────────────────────────────────────────────────
await check("student card: a school sees only its own courses and attendance of a student of two schools; a member working elsewhere is still its student", async () => {
  member("s1", "sB", "student");
  sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cB")}', '${u("s1")}', 'active');
       insert into attendance (course_id, student_id, session_date, status) values ('${u("cB")}', '${u("s1")}', '${today}', 'absent'), ('${u("cA")}', '${u("s1")}', '${today}', 'present')`);
  const a = ok(await call("GET", "/users/s1/detail", "adminA"), "Alpha's card");
  expect(!/Beta Course/.test(JSON.stringify(a)), "Alpha's card shows Beta's course: " + JSON.stringify(a).slice(0, 300));
  expect(a.attendance && a.attendance.absent === 0 && a.attendance.present === 1, "Alpha's card counts Beta's attendance: " + JSON.stringify(a.attendance));
  const b = ok(await call("GET", "/users/s1/detail", "adminB"), "Beta's card (s1 is active in Alpha)");
  expect(/Beta Course/.test(JSON.stringify(b)) && !/Biology|History/.test(JSON.stringify(b)), "Beta's card: " + JSON.stringify(b).slice(0, 300));
  const m = ok(await call("GET", "/users/mm/detail", "adminA"), "mm (Alpha student, active at Beta)");
  expect(/Biology/.test(JSON.stringify(m)), "mm's Alpha card " + JSON.stringify(m).slice(0, 200));
  expect((await call("GET", "/users/s2/detail", "adminB")).status === 403, "Beta reads an Alpha-only student");
  // tB teaches s1 at Beta now: Beta's courses only.
  const tb = ok(await call("GET", "/users/s1/detail", "tB"), "Beta's teacher");
  expect(!/Biology|History/.test(JSON.stringify(tb)), "Beta's teacher sees Alpha's courses: " + JSON.stringify(tb).slice(0, 300));
  for (const who of [...AWKWARD, "sB1"]) {
    const r = await call("GET", "/users/s1/detail", who);
    expect(r.status === 403 || r.status === 404, `${who} reads s1's card: ${show(r)}`);
  }
});

await check("teacher card: a teacher of two schools shows each school only its own courses", async () => {
  member("tA", "sB", "teacher");
  sql(`insert into courses (school_id, teacher_id, title, is_published) values ('${u("sB")}', '${u("tA")}', 'SECRETB Chemistry', true)`);
  const a = ok(await call("GET", "/users/tA/teacher-detail", "adminA"), "Alpha's teacher card");
  expect(!/SECRETB/.test(JSON.stringify(a)) && /Biology/.test(JSON.stringify(a)), "Alpha sees Beta's course: " + JSON.stringify(a).slice(0, 300));
  const b = ok(await call("GET", "/users/tA/teacher-detail", "adminB"), "Beta's teacher card (tA active at Alpha)");
  expect(/SECRETB/.test(JSON.stringify(b)) && !/Biology/.test(JSON.stringify(b)), "Beta's card: " + JSON.stringify(b).slice(0, 300));
  expect((await call("GET", "/users/tA2/teacher-detail", "adminB")).status === 403, "Beta reads an Alpha-only teacher");
  for (const who of AWKWARD) expect((await call("GET", "/users/tA/teacher-detail", who)).status === 403, `${who} reads tA's card`);
});

await check("attendance view (admin, parent): only the caller's school's records of a student of two schools; the student sees each school's there", async () => {
  member("s1", "sB", "student");
  sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cB")}', '${u("s1")}', 'active');
       insert into attendance (course_id, student_id, session_date, status) values ('${u("cB")}', '${u("s1")}', '${today}', 'absent'), ('${u("cA")}', '${u("s1")}', '${today}', 'present')`);
  for (const who of ["adminA", "p1"]) {
    const r = ok(await call("GET", "/students/s1/attendance", who), who);
    const t = JSON.stringify(r);
    expect(!/Beta Course/.test(t) && r.overall.absent === 0 && r.overall.present === 1, `${who} sees Beta's attendance: ` + t.slice(0, 300));
  }
  // The student sees the school they are working in (the header names it),
  // and the other school's once they switch there.
  const own = ok(await call("GET", "/students/me/attendance", "s1"), "own");
  expect(!/Beta Course/.test(JSON.stringify(own)) && own.overall.absent === 0 && own.overall.present === 1, "the student in Alpha sees Alpha's " + JSON.stringify(own.overall));
  ok(await call("POST", "/me/active-school", "s1", { schoolId: "sB" }), "s1 switches to Beta");
  const ownB = ok(await call("GET", "/students/me/attendance", "s1"), "own in Beta");
  expect(/Beta Course/.test(JSON.stringify(ownB)) && ownB.overall.absent === 1 && ownB.overall.present === 0, "the student in Beta sees Beta's " + JSON.stringify(ownB.overall));
  // pX is s1's parent and works at Beta (where s1 now studies too): Beta's records only.
  const px = await call("GET", "/students/s1/attendance", "pX");
  expect(px.status === 403 || (px.status === 200 && !/Biology|History/.test(px.text) && px.json.overall.present === 0), "pX: " + show(px));
  const rep = await call("GET", "/students/s1/progress-report", "pX");
  expect(rep.status === 403 || (rep.status === 200 && !/Biology|History/.test(rep.text)), "pX progress report: " + show(rep));
  const ov = await call("GET", "/parents/children/s1/overview", "pX");
  expect(ov.status === 403 || (ov.status === 200 && !/Biology|History/.test(ov.text)), "pX overview: " + show(ov));
});

// The admin parent-link routes were removed (never called by the web app;
// parents are linked by parent invitations). They used to list another
// school's parents (names, emails) and unlink them.
await check("parent links: the removed admin link routes answer 404 for everyone and change nothing", async () => {
  member("s1", "sB", "student");
  sql(`insert into parent_student_links (parent_id, student_id) values ('${u("pB2")}', '${u("s1")}')`);
  const before = one(`select string_agg(parent_id::text || student_id::text, ',' order by parent_id, student_id) from parent_student_links`);
  for (const who of ["adminA", "adminB", "super", ...AWKWARD]) {
    expect((await call("GET", "/admin/parent-links?studentId=s1", who)).status === 404, `${who} lists`);
    expect((await call("POST", "/admin/parent-links", who, { parentId: "p2", studentId: "s2" })).status === 404, `${who} links`);
    expect((await call("DELETE", "/admin/parent-links", who, { parentId: "pB2", studentId: "s1" })).status === 404, `${who} unlinks`);
  }
  expect(one(`select string_agg(parent_id::text || student_id::text, ',' order by parent_id, student_id) from parent_student_links`) === before, "links unchanged");
});

await check("tuition statement: an admin or a parent reads the caller's school's books only; the student their active school's", async () => {
  member("s1", "sB", "student");
  sql(`insert into tuition_ledger_entries (school_id, student_id, amount_cents, currency, kind, method, note) values
         ('${u("sB")}', '${u("s1")}', 424242, 'usd', 'payment', 'cash', 'SECRETB payment'),
         ('${u("sA")}', '${u("s1")}', 1111, 'usd', 'payment', 'cash', 'Alpha payment')`);
  activate("s1", "sB", "student");
  const p = ok(await call("GET", "/tuition/students/s1/statement", "p1"), "Alpha's parent");
  expect(!/424242|SECRETB/.test(JSON.stringify(p)), "Alpha's parent reads Beta's books: " + JSON.stringify(p).slice(0, 300));
  const a = ok(await call("GET", "/accounting/students/s1/statement", "adminA"), "Alpha's admin (s1 active at Beta)");
  expect(!/424242|SECRETB/.test(JSON.stringify(a)) && /1111/.test(JSON.stringify(a)), "Alpha's admin statement: " + JSON.stringify(a).slice(0, 300));
  const own = ok(await call("GET", "/tuition/students/s1/statement", "s1"), "own (active at Beta)");
  expect(/424242/.test(JSON.stringify(own)), "own statement is the active school's");
  // pX: s1's parent at Beta, where s1 studies too: Beta's books, never Alpha's.
  for (const who of AWKWARD) {
    const r = await call("GET", "/tuition/students/s1/statement", who);
    expect(r.status >= 400 || (!/1111|Alpha payment/.test(r.text) && (who === "pX" || !/424242/.test(r.text))), `${who}: ${show(r)}`);
  }
});

await check("zelle pay-info / reports: a parent pays toward the caller's school's books only (the statement's school), never another school's", async () => {
  // A charge at Alpha for s1, Zelle on at Alpha and at Beta.
  sql(`with p as (insert into tuition_payments (school_id, student_id, amount_cents, currency, payment_method, installment_count, status) values ('${u("sA")}', '${u("s1")}', 50000, 'usd', 'full', 1, 'pending') returning id)
         insert into tuition_installments (payment_id, installment_number, amount_cents, due_date) select id, 1, 50000, current_date from p;
       insert into school_payment_methods (school_id, zelle_enabled, zelle_recipient_name, zelle_handle, zelle_handle_type) values
         ('${u("sA")}', true, 'Alpha School', 'pay@alpha.test', 'email'), ('${u("sB")}', true, 'Beta School', 'pay@beta.test', 'email')`);
  // pX: a Beta parent linked to s1, who studies at Alpha only.
  const px = await call("GET", "/zelle/pay-info?studentId=s1", "pX");
  expect((px.status === 404 || px.status === 403) && !/50000|Alpha/.test(px.text), "pX reads Alpha's balance: " + show(px));
  const rp = await call("POST", "/zelle/reports", "pX", { purpose: "tuition", studentId: "s1", memoCode: "SQ-23456", memoToken: "x".repeat(32), option: "full" });
  expect(rp.status >= 400 && one(`select count(*) from manual_payment_reports`) === "0", "pX reports to Alpha: " + show(rp));
  // p1 (Alpha) for s1, also while s1 works at Beta: Alpha's books, as on the statement page.
  ok(await call("GET", "/zelle/pay-info?studentId=s1", "p1"), "p1");
  member("s1", "sB", "student");
  activate("s1", "sB", "student");
  const p1 = ok(await call("GET", "/zelle/pay-info?studentId=s1", "p1"), "p1, s1 active at Beta");
  expect(p1.schoolName === "Alpha" && p1.amounts.outstandingCents === 50000, "p1 follows its own school: " + JSON.stringify(p1).slice(0, 200));
  const pxb = await call("GET", "/zelle/pay-info?studentId=s1", "pX");
  expect(pxb.status === 200 && pxb.json.schoolName === "Beta" && !/50000/.test(pxb.text), "pX now sees Beta's (empty) books: " + show(pxb));
  for (const who of ["mm", "sup", "orph", "adminB", "tA"]) {
    const r = await call("GET", "/zelle/pay-info?studentId=s1", who);
    expect(r.status >= 400 && !/50000/.test(r.text), `${who}: ${show(r)}`);
  }
});

await check("transcript shares: an admin's share is tied to its school; it lists and revokes only its own shares", async () => {
  member("s1", "sB", "student");
  const sh = ok(await call("POST", "/transcripts/shares", "adminA", { studentId: "mm", expiresInDays: 7 }), "share for mm (Alpha student, active at Beta)", 201);
  expect(one(`select school_id from transcript_shares where id = '${u(sh.share.id)}'`) === u("sA"), "tied to Alpha");
  const v = ok(await call("POST", "/transcripts/verify", null, { code: sh.code }), "verify");
  expect(/Alpha/.test(JSON.stringify(v)) && !/Beta/.test(JSON.stringify(v)), "verify shows Alpha only " + JSON.stringify(v).slice(0, 200));
  const bShare = one(`insert into transcript_shares (student_id, school_id, code_hash, expires_at, created_by) values ('${u("s1")}', '${u("sB")}', 'hash-beta-share', now() + interval '7 days', '${u("adminB")}') returning id`).split("\n")[0];
  const list = ok(await call("GET", "/transcripts/shares?studentId=s1", "adminA"), "Alpha's list");
  expect(!JSON.stringify(list).includes(bShare), "Alpha lists Beta's share: " + JSON.stringify(list));
  expect((await call("DELETE", `/transcripts/shares/${bShare}`, "adminA")).status === 404, "Alpha revokes Beta's share");
  expect(one(`select revoked_at is null from transcript_shares where id = '${bShare}'`) === "t", "Beta's share live");
  for (const who of AWKWARD) {
    const r = await call("POST", "/transcripts/shares", who, { studentId: "s1", expiresInDays: 7 });
    expect(r.status >= 400, `${who} shares s1's transcript: ${show(r)}`);
  }
});

// ── writes to a person ───────────────────────────────────────────────────────
await check("profile edits: one school's admin can't rewrite someone who also belongs to another school; members and self still can", async () => {
  member("s1", "sB", "admin");
  const r = await call("PATCH", "/users/s1", "adminA", { firstName: "Pwned" });
  expect(r.status === 403 && r.json?.code === "other_school_member", "Alpha renames Beta's admin: " + show(r));
  expect(one(`select first_name from profiles where id = '${u("s1")}'`) === "Sam", "name unchanged");
  ok(await call("PATCH", "/users/s2", "adminA", { bio: "Alpha only" }), "control: a one-school student");
  ok(await call("PATCH", "/users/s1", "s1", { bio: "mine" }), "control: self");
  expect((await call("PATCH", "/users/s2", "adminB", { bio: "x" })).status === 403, "Beta edits an Alpha-only student");
});

await check("password reset email: an admin sends it to a member working at another school right now; never to a non-member", async () => {
  // mm: Alpha student, active at Beta (teacher). The email goes to the person, who sets the password.
  ctx.emails.length = 0;
  ok(await call("POST", "/users/mm/reset-password", "adminA", {}), "Alpha emails its student active at Beta");
  await ctx.settle(300);
  expect(ctx.emails.some((e) => /mm@x\.test/.test(String(e.to))), "email sent to mm: " + ctx.emails.map((e) => e.to).join());
  ok(await call("POST", "/users/mm/reset-password", "adminB", {}), "Beta emails its teacher too");
  ctx.emails.length = 0;
  for (const [who, target] of [["adminA", "sB1"], ["adminB", "s2"], ["adminA", "sup"], ["adminA", "orph"], ["adminA", "pX"], ["tA", "s2"], ["pX", "s1"], ["sup", "s1"], ["orph", "s1"]]) {
    const r = await call("POST", `/users/${target}/reset-password`, who, {});
    expect(r.status === 403 || r.status === 404, `${who} -> ${target}: ${show(r)}`);
  }
  await ctx.settle(300);
  expect(ctx.emails.length === 0, "no email for refused requests: " + ctx.emails.map((e) => e.to).join());
  // The admin set-password route is gone.
  const gone = await call("POST", "/users/admin/reset-password", "adminA", { user_id: "s2", new_password: "pwned-123456" });
  expect(gone.status === 404, "removed route answers 404: " + show(gone));
});

await check("revocation: a teacher removed from a school, or made a student there, loses its courses while working at another school", async () => {
  member("tA", "sB", "teacher");
  ok(await call("GET", "/courses/cA/students", "tA"), "control: tA teaches Biology");
  const del = ok(await call("DELETE", "/users/tA", "adminA"), "Alpha removes tA");
  expect(del.removedFromSchoolOnly === true, "membership only " + JSON.stringify(del));
  expect(one(`select coalesce(teacher_id::text, '-') from courses where id = '${u("cA")}'`) === "-", "Biology has no teacher of record");
  for (const p of ["/courses/cA/students", "/courses/cA", "/courses/cA/assignments"]) {
    const r = await call("GET", p, "tA");
    expect(r.status === 403 || r.status === 404 || (r.status === 200 && !/Sam|s1@x/.test(r.text) && !Array.isArray(r.json?.students)), `removed tA reads ${p}: ${show(r)}`);
  }
  expect((await call("GET", "/courses/cA/students", "tA")).status >= 400, "roster closed");
  // Demoted while working elsewhere: tA2 teaches History, is also a teacher at Beta and active there.
  member("tA2", "sB", "teacher");
  activate("tA2", "sB", "teacher");
  ok(await call("PATCH", "/users/tA2/role", "adminA", { role: "student" }), "Alpha makes tA2 a student");
  expect(one(`select coalesce(teacher_id::text, '-') from courses where id = '${u("cA2")}'`) === "-", "History has no teacher of record");
  expect((await call("GET", "/courses/cA2/students", "tA2")).status >= 400, "demoted tA2 still reads History's roster");
});

await check("write sweep: the awkward accounts and Beta's staff can't act on Alpha's people", async () => {
  ok(await call("POST", "/programs", "adminA", { name: "Alpha Program", code: "AP", startDate: "2026-09-01", endDate: "2027-06-30" }), "program", 201);
  const prog = one(`select id from programs where school_id = '${u("sA")}' limit 1`);
  const soon = new Date(Date.now() + 2 * 86400000).toISOString();
  const snapshot = () => sql(`select string_agg(x, '|' order by x) from (
      select 'p:' || id || role || coalesce(school_id::text, '') || coalesce(first_name, '') || coalesce(bio, '') || coalesce(test_mode_enabled::text, '') x from profiles
      union all select 'm:' || user_id || school_id || role from school_memberships
      union all select 'l:' || parent_id || student_id from parent_student_links
      union all select 'e:' || course_id || student_id || status from course_enrollments
      union all select 's:' || id from transcript_shares
      union all select 'r:' || id from reminders where target_user_id is not null) q`);
  const before = snapshot();
  const attempts = [
    ["PATCH", "/users/s1", { firstName: "X" }], ["PATCH", "/users/s1/role", { role: "teacher" }], ["PATCH", "/users/s1/test-mode", { enabled: true, adminAccess: true }],
    ["POST", "/users/s1/reset-password", {}], ["DELETE", "/users/s1", undefined], ["POST", "/admin/impersonate/s1", {}],
    ["POST", "/admin/parent-links", { parentId: "p2", studentId: "s1" }], ["DELETE", "/admin/parent-links", { parentId: "p1", studentId: "s1" }],
    ["POST", "/transcripts/shares", { studentId: "s1", expiresInDays: 7 }], ["POST", "/accounting/students/s1/remind", {}],
    ["POST", `/programs/${prog}/enroll-student`, { studentId: "s3" }], ["POST", "/courses/cA/enroll", { studentId: "s3" }],
    ["POST", "/reminders", { message: "x", send_at: soon, target_user_id: "s1" }], ["POST", "/bulk/users/role", { ids: ["s1", "s2"], role: "staff" }],
    ["POST", "/bulk/users/delete", { ids: ["s3"], confirmCount: 1 }], ["POST", "/bulk/users/course", { ids: ["s3"], courseId: "cA" }],
    ["POST", "/users/admin/reset-password", { user_id: "s1", new_password: "pwned-123456" }],
  ];
  const hits = [];
  for (const who of [...AWKWARD, "adminB", "tB", "sB1", "p1", "s2"]) {
    for (const [m, p, b] of attempts) {
      const r = await call(m, p, who, b);
      // bulk routes answer 200 with every item refused: count what they did
      const did = r.status < 300 && (r.json?.succeeded ?? r.json?.results?.filter?.((x) => x.status === "ok" || x.ok)?.length ?? 1);
      if (did) hits.push(`${who} ${m} ${p} -> ${r.status} ${r.text.slice(0, 120)}`);
    }
  }
  expect(!hits.length, "reached:\n   " + hits.join("\n   "));
  expect(snapshot() === before, "something changed");
});

await check("write sweep 2: programs (edit, delete, restore), a forum topic in Alpha's course, Zelle confirm and undo, the scheduled-jobs door", async () => {
  ok(await call("POST", "/programs", "adminA", { name: "Alpha Program", code: "AP", startDate: "2026-09-01", endDate: "2027-06-30" }), "program", 201);
  const prog = one(`select id from programs where school_id = '${u("sA")}' limit 1`);
  sql(`insert into manual_payment_reports (school_id, payer_id, student_id, purpose, amount_cents, memo_code, status) values ('${u("sA")}', '${u("s1")}', '${u("s1")}', 'tuition', 5000, 'SWEEP2', 'pending')`);
  const rep = one(`select id from manual_payment_reports where memo_code = 'SWEEP2'`);
  // A payment typed into Alpha's books: nobody outside may void it.
  sql(`insert into tuition_ledger_entries (school_id, student_id, kind, amount_cents, method, paid_on) values ('${u("sA")}', '${u("s1")}', 'payment', 4000, 'cash', current_date)`);
  const entry = one(`select id from tuition_ledger_entries where school_id = '${u("sA")}' and amount_cents = 4000`);
  const snapshot = () => sql(`select string_agg(x, '|' order by x) from (
      select 'g:' || id || name || is_active || coalesce(deleted_at::text, '') || coalesce(end_date::text, '') x from programs
      union all select 'f:' || id from forum_topics
      union all select 'z:' || id || status from manual_payment_reports
      union all select 't:' || id || coalesce(voided_at::text, '') from tuition_ledger_entries) q`);
  const before = snapshot();
  const attempts = [
    ["PATCH", `/programs/${prog}`, { name: "Taken", isActive: false, endDate: "2026-10-01" }], ["DELETE", `/programs/${prog}`, { password: "x", confirmName: "Alpha Program" }],
    ["POST", `/programs/${prog}/restore`, {}], ["POST", "/forum/topics", { title: "Hi", content: "x", courseId: "cA" }], ["POST", "/forum/topics", { title: "Hi", content: "x", programId: prog }],
    ["POST", `/accounting/zelle/reports/${rep}/confirm`, {}], ["POST", `/accounting/zelle/reports/${rep}/reopen`, { reason: "by mistake" }], ["POST", `/accounting/zelle/reports/${rep}/reject`, { reason: "not received" }],
    ["POST", "/internal/run-scheduled", {}],
    ["POST", `/accounting/ledger/${entry}/void`, { reason: "not ours" }],
  ];
  const hits = [];
  for (const who of [...AWKWARD, "adminB", "tB", "sB1", "p1", "s2", null]) {
    for (const [m, p, b] of attempts) {
      const r = await call(m, p, who, b);
      if (r.status < 300) hits.push(`${who} ${m} ${p} -> ${r.status} ${r.text.slice(0, 120)}`);
    }
  }
  expect(!hits.length, "reached:\n   " + hits.join("\n   "));
  expect(snapshot() === before, "something changed");
  // And Alpha's own admin still can.
  ok(await call("PATCH", `/programs/${prog}`, "adminA", { name: "Alpha Program 2" }), "Alpha's admin");
});

// ── GET sweep: no Alpha data for anyone outside Alpha ────────────────────────
await check("tenant sweep: Beta's people and the awkward accounts see no Alpha data on any GET route", async () => {
  const a = ok(await call("POST", "/courses/cA/assignments", "tA", { title: "SECRETA assignment", points: 10, isPublished: true }), "assignment", 201);
  const sub = ok(await call("POST", `/assignments/${a.id}/submissions`, "s1", { content: "SECRETA essay" }), "submit", 201);
  const t = ok(await call("POST", "/forum/topics", "tA", { title: "SECRETA topic", content: "c" }), "topic", 201);
  const ch = ok(await call("POST", "/chat/channels", "tA", { name: "SECRETA chan", type: "private", memberIds: ["s1", "s2"] }), "chan", 201);
  const msg = ok(await call("POST", `/chat/channels/${ch.id}/messages`, "s1", { content: "SECRETA msg" }), "msg", 201);
  const n = ok(await call("POST", "/notes", "s1", { title: "SECRETA note", content: "c" }), "note", 201);
  const prog = ok(await call("POST", "/programs", "adminA", { name: "SECRETA prog", code: "SA", startDate: "2026-09-01", endDate: "2027-06-30" }), "program", 201);
  const ann = ok(await call("POST", "/announcements", "adminA", { title: "SECRETA news", content: "x" }), "announcement", 201);
  const le = ok(await call("POST", "/accounting/students/s1/ledger", "adminA", { kind: "payment", amountCents: 100, method: "cash", note: "SECRETA", allowCredit: true }), "ledger", 201);
  sql(`insert into attendance (course_id, student_id, session_date, status) values ('${u("cA")}', '${u("s1")}', '${today}', 'absent')`);
  const ids = { courses: "cA", assignments: a.id, submissions: sub.id, "forum/topics": t.id, "chat/channels": ch.id, "chat/messages": msg.id, notes: n.id, programs: prog.id,
    announcements: ann.id, users: "s1", students: "s1", receipts: le.entry.id, schools: "sA" };
  const routes = fs.readFileSync(path.join(HERE, "../../routes.txt"), "utf8").trim().split("\n")
    .map((l) => l.split(":").slice(1).join(":")).filter((l) => l.startsWith("GET ") && l.trim() !== "GET /schools" && !/super-admin|\/public|verify|by-domain|slug|admissions\/public|application-form|standalone-courses|accept\//.test(l));
  // Alpha content. Names/ids are left out for pX: s1 IS their child (their own link lists the child's name).
  const content = /SECRETA|Biology|History|adminA@x|tA@x\.test|tA2@x\.test/;
  const people = /"Ada"|"Tom"|"Tia"|s2@x\.test|s3@x\.test|"cA"|"adminA"|"tA"|"s2"/;
  const leaks = [];
  for (const line of routes) {
    const p = line.slice(4).replace(/\/([a-z-]+(?:\/[a-z-]+)?)\/:(\w+)/g, (full, seg, param) => {
      if (/student_?[iI]d|userId/.test(param)) return `/${seg}/s1`;
      if (/schoolId/.test(param)) return `/${seg}/sA`;
      if (/courseId/.test(param)) return `/${seg}/cA`;
      if (/entryId/.test(param)) return `/${seg}/${le.entry.id}`;
      const key = Object.keys(ids).find((k) => seg.endsWith(k));
      return `/${seg}/${(key && ids[key]) || "00000000-0000-4000-8000-000000000777"}`;
    }).replace(/:(\w+)/g, "00000000-0000-4000-8000-000000000778");
    for (const who of ["adminB", "tB", "sB1", ...AWKWARD]) {
      const r = await call("GET", p + (p.includes("?") ? "&" : "?") + "courseId=cA&course_id=cA&studentId=s1&student_id=s1&schoolId=sA", who);
      if (r.status >= 300) continue;
      // Their own records, reviewed: mm is an Alpha student (their own Biology work, pending
      // assignments, notifications); pX is s1's parent (Alpha's announcements to s1's parents,
      // and a receipt Alpha may email to them).
      const mine = who === "mm" ? /^\/(courses\/my|courses$|calendar|notifications|transcript|users\/me|me\/|student\/|students\/me|dashboard\/student|assignments\/pending)/.test(p)
        : who === "pX" ? /^\/(notifications|tuition\/receipts\/)/.test(p) : false;
      const hit = (r.text.match(content) || (who !== "pX" && who !== "mm" ? r.text.match(people) : null));
      if (hit && !mine) leaks.push(`${p} as ${who}: ${hit[0]} in ${r.text.slice(0, 160)}`);
    }
  }
  console.log(`tenant sweep: ${routes.length} routes x ${3 + AWKWARD.length} accounts`);
  expect(!leaks.length, "LEAKS:\n   " + leaks.join("\n   "));
});

process.exit(ctx.finish() ? 1 : 0);
