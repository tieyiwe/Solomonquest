// Multi-owner suite: one account that owns and runs several schools, and
// people with different roles in different schools (world.mjs). After a
// switch from one school to another, nothing of the first may be visible or
// changeable:
//
//   - switching: GET /me/schools, POST /me/active-school (the right home per
//     role, archived schools never offered, suspended ones can be left),
//   - the "All my schools" overview: only schools they administer, figures
//     per school correct and never mixed,
//   - GET sweep: every GET route, as each person in each of their schools,
//     with the other schools' ids in the path and the query string; any
//     marker, name or e-mail of another school is a leak,
//   - write sweep: every write route with the other schools' ids in the path
//     and the body; the database must not change outside the active school,
//     and nobody outside it is e-mailed,
//   - two tabs: a request made by a tab still showing the previous school
//     (X-SQ-School names it) is refused, not run in the new school,
//   - invitations, applications, tuition, View-as, Test Mode, audit log and
//     e-mails from the active school name and link to that school.
//   node suites/multi-owner/run.mjs [filter]
import fs from "node:fs";
import path from "node:path";
import { makeCtx } from "../../realctx.mjs";
import {
  seedObject, SCHOOL_OF, SCHOOL_NAMES, LETTERS, MEMBERS, FIRST_NAMES, memberOf, emailOf, idsOf, fillPath, probeQuery, probeBody,
  PENDING_APPLICATIONS, HEADCOUNT, COLLECTED, CURRENCY,
} from "./world.mjs";

const HERE = path.dirname(new URL(import.meta.url).pathname);
// schools.owner_id points at a profile, and profiles at schools: the owner is set once both exist.
const ctx = await makeCtx({ name: "multi-owner", seedObject, afterSeed: () => ctx.sql(`update schools set owner_id = '${ctx.A.toU.get("own")}'`) });
const { call, check, expect, ok, show, sql, A, emails } = ctx;
// The same module instance makeCtx loaded (after it pointed the app at the test stack).
const mod = await import(process.env.APP_OUT || path.join(HERE, "../../out/app.mjs"));
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const notes = [];
const note = (s) => notes.push(s);
const routes = fs.readFileSync(path.join(HERE, "../../routes.txt"), "utf8").trim().split("\n").map((l) => l.split(":").slice(1).join(":"));
const letterOf = (school) => school.slice(1);

/** Moves `who` to `school` the way the app does (POST /me/active-school). */
async function switchTo(who, school) {
  const r = await call("POST", "/me/active-school", who, { schoolId: school });
  expect(r.status === 200, `${who} switches to ${school}: ${show(r)}`);
  return r.json;
}
/** Puts `who` in `school` directly (for states the API refuses, e.g. a suspended school). */
function placeIn(who, school, role) {
  sql(`update profiles set school_id = '${u(school)}', role = '${role}' where id = '${u(who)}'`);
  mod.invalidateCachedProfile(u(who));
}

// ── what a reader working in one school may see ─────────────────────────────
const PEOPLE = Object.keys(MEMBERS);
const aliasByEmail = Object.fromEntries(PEOPLE.map((p) => [emailOf(p), p]));
/** Findings in a response body for `reader` working in `school`. */
function scan(text, reader, school) {
  const L = letterOf(school);
  const hard = new Set();
  for (const m of text.matchAll(/QX_([ABC])_([A-Za-z0-9]+)/g)) if (m[1] !== L) hard.add(m[0]);
  for (const m of text.matchAll(/([a-z0-9-]+)@x\.test/g)) {
    const who = aliasByEmail[m[0]];
    if (!who || who === reader || memberOf(who, school)) continue;
    hard.add(m[0]);
  }
  for (const [who, name] of Object.entries(FIRST_NAMES)) {
    if (who === reader || memberOf(who, school)) continue;
    if (text.includes(`"${name}"`)) hard.add(`name ${name} (${who})`);
  }
  for (const [sid, name] of Object.entries(SCHOOL_NAMES)) {
    if (sid === school) continue;
    if (text.includes(`"${name}"`)) hard.add(`school name ${name}`);
  }
  return [...hard];
}

// ── 1. Control: each school's own data is there ─────────────────────────────
await check("control: the owner sees each school's own courses, students and money once working in it", async () => {
  for (const L of LETTERS) {
    const s = `s${L}`;
    await switchTo("own", s);
    const me = ok(await call("GET", "/auth/me", "own"), "me");
    expect(me.schoolId === s && me.role === "admin", `active ${L}: ${JSON.stringify({ s: me.schoolId, r: me.role })}`);
    const courses = ok(await call("GET", "/courses", "own"), "courses");
    expect(courses.some((c) => c.title === `QX_${L}_course1`) && courses.every((c) => c.title.startsWith(`QX_${L}_`)), `${L} courses: ${courses.map((c) => c.title)}`);
    const school = ok(await call("GET", "/schools/my", "own"), "school");
    expect(school.id === s && school.name === SCHOOL_NAMES[s], `${L} school: ${school.id} ${school.name}`);
    const people = ok(await call("GET", "/users?role=student", "own"), "students");
    const list = Array.isArray(people) ? people : people.users ?? people.data ?? [];
    expect(list.some((p) => p.id === `s${L}1`), `${L} students: ${JSON.stringify(list.map((p) => p.id))}`);
  }
});

// ── 2. Switching ─────────────────────────────────────────────────────────────
await check("my schools: the owner's list has every live school with its role, Sigma marked suspended, never the archived Zeta", async () => {
  const r = ok(await call("GET", "/me/schools", "own"), "me/schools");
  const ids = r.schools.map((s) => s.schoolId).sort();
  expect(JSON.stringify(ids) === JSON.stringify(["sA", "sB", "sC", "sS"]), "schools " + JSON.stringify(ids));
  expect(r.schools.every((s) => s.role === "admin" && s.isOwner), "admin + owner everywhere " + JSON.stringify(r.schools));
  expect(r.schools.find((s) => s.schoolId === "sS").suspended === true && r.schools.filter((s) => s.suspended).length === 1, "Sigma suspended");
  expect(r.activeSchoolId === "sA" && r.schools.find((s) => s.active).schoolId === "sA", "active Alpha");
  expect(r.canViewOverview === true && r.adminSchoolCount === 4, "overview " + JSON.stringify({ c: r.canViewOverview, n: r.adminSchoolCount }));
  const m = ok(await call("GET", "/me/schools", "mx"), "mx");
  expect(JSON.stringify(m.schools.map((s) => [s.schoolId, s.role])) === JSON.stringify([["sA", "admin"], ["sB", "teacher"]]), "mx " + JSON.stringify(m.schools));
  expect(m.canViewOverview === false, "mx is admin of one school only");
});

await check("switching: each school lands on the home of the role there, at once (no stale session), and is recorded", async () => {
  for (const [who, school, role, home] of [
    ["own", "sB", "admin", "/dashboard/admin"], ["mx", "sB", "teacher", "/dashboard/teacher"], ["mx", "sA", "admin", "/dashboard/admin"],
    ["ps", "sA", "parent", "/dashboard/parent"], ["ps", "sB", "staff", "/dashboard/student"], ["ss", "sA", "student", "/dashboard/student"],
  ]) {
    const r = await switchTo(who, school);
    expect(r.role === role && r.home === home && r.schoolName === SCHOOL_NAMES[school], `${who} -> ${school}: ${JSON.stringify(r)}`);
    const me = ok(await call("GET", "/auth/me", who), "me");
    expect(me.schoolId === school && me.role === role, `${who} /auth/me right after: ${me.schoolId} ${me.role}`);
    const s = ok(await call("GET", "/schools/my", who), "school");
    expect(s.id === school, `${who} /schools/my right after: ${s.id}`);
  }
  const logged = one(`select count(*) from platform_audit_log where action = 'user.school_switched' and performed_by = '${u("own")}'`);
  expect(logged === "1", "switch logged " + logged);
});

await check("switching: never into the archived school, a suspended one, or a school they don't belong to; away from a suspended active school works", async () => {
  for (const [school, status] of [["sZ", 404], ["sS", 403]]) {
    const r = await call("POST", "/me/active-school", "own", { schoolId: school });
    expect(r.status === status, `own -> ${school}: ${show(r)}`);
  }
  for (const [who, school] of [["mx", "sC"], ["ps", "sC"], ["ss", "sB"], ["adminA", "sB"], ["tB", "sA"]]) {
    const r = await call("POST", "/me/active-school", who, { schoolId: school });
    expect(r.status === 404, `${who} -> ${school}: ${show(r)}`);
  }
  expect(one(`select school_id from profiles where id = '${u("own")}'`) === u("sA"), "own stays in Alpha");
  // Sigma is suspended while it is the owner's active school: locked out of
  // everything but the switcher, from which they move to Beta.
  placeIn("own", "sS", "admin");
  expect((await call("GET", "/courses", "own")).status === 403, "suspended school locks the rest");
  const list = ok(await call("GET", "/me/schools", "own"), "list while suspended");
  expect(list.activeSchoolId === "sS" && list.schools.length === 4, "listed " + JSON.stringify(list.schools.map((s) => s.schoolId)));
  await switchTo("own", "sB");
  ok(await call("GET", "/courses", "own"), "Beta opens");
});

// ── 3. Overview ──────────────────────────────────────────────────────────────
await check("overview: only the schools they administer, each school's figures its own, totals the sum", async () => {
  const r = ok(await call("GET", "/me/schools/overview", "own"), "overview");
  const ids = r.schools.map((s) => s.schoolId).sort();
  expect(JSON.stringify(ids) === JSON.stringify(["sA", "sB", "sC", "sS"]), "schools " + JSON.stringify(ids));
  for (const s of ["sA", "sB", "sC"]) {
    const f = r.schools.find((x) => x.schoolId === s);
    expect(f.students === HEADCOUNT[s].students && f.teachers === HEADCOUNT[s].teachers, `${s} people: ${f.students}/${f.teachers}`);
    expect(f.activeCourses === 2, `${s} courses ${f.activeCourses}`);
    expect(f.pendingApplications === PENDING_APPLICATIONS[s], `${s} applications ${f.pendingApplications}`);
    expect(JSON.stringify(f.collectedThisMonth) === JSON.stringify([{ currency: CURRENCY[s].toUpperCase(), cents: COLLECTED[s] }]) || JSON.stringify(f.collectedThisMonth) === JSON.stringify([{ currency: CURRENCY[s], cents: COLLECTED[s] }]), `${s} collected ${JSON.stringify(f.collectedThisMonth)}`);
    expect(f.name === SCHOOL_NAMES[s], `${s} name`);
  }
  const t = r.totals;
  expect(t.students === 9 && t.teachers === 6 && t.activeCourses === 6 && t.pendingApplications === 6, "totals " + JSON.stringify(t));
  const usd = t.collectedThisMonth.find((m) => m.currency.toLowerCase() === "usd")?.cents, eur = t.collectedThisMonth.find((m) => m.currency.toLowerCase() === "eur")?.cents;
  expect(usd === COLLECTED.sA + COLLECTED.sC && eur === COLLECTED.sB, "money totals per currency " + JSON.stringify(t.collectedThisMonth));
  const body = JSON.stringify(r.schools.map(({ logoUrl, ...rest }) => rest));
  expect(!/Zeta|QX_/.test(body), "nothing of the archived school or school content: " + (body.match(/Zeta|QX_\w+/) ?? [])[0]);
  // Not for someone who runs one school, or works in several without running two.
  for (const who of ["mx", "ps", "ss", "adminA", "tA"]) {
    const x = await call("GET", "/me/schools/overview", who);
    expect(x.status === 403, `${who}: ${show(x)}`);
  }
  // A new student in Beta changes Beta's figure (after the write drops the cache), not Alpha's.
  await switchTo("own", "sB");
  sql(`with u as (insert into auth.users (id, email) values (gen_random_uuid(), 'new-b@x.test') returning id)
       insert into profiles (id, role, school_id, first_name, email) select id, 'student', '${u("sB")}', 'New', 'new-b@x.test' from u`);
  mod.invalidateSchoolCaches(u("sB"));
  const r2 = ok(await call("GET", "/me/schools/overview", "own"), "overview again");
  expect(r2.schools.find((x) => x.schoolId === "sB").students === HEADCOUNT.sB.students + 1 && r2.schools.find((x) => x.schoolId === "sA").students === HEADCOUNT.sA.students, "per-school counts after a change");
});

await check("overview: a school that suspended them as a student or parent stays, as they are its admin; nothing of it once they aren't", async () => {
  await switchTo("own", "sB");
  sql(`insert into school_member_suspensions (school_id, user_id) values ('${u("sA")}', '${u("own")}')`);
  expect(ok(await call("GET", "/me/schools/overview", "own"), "overview").schools.length === 4, "an admin of theirs still, and the figures are gone");
  sql(`update schools set owner_id = null where id = '${u("sA")}'; update school_memberships set role = 'parent' where user_id = '${u("own")}' and school_id = '${u("sA")}'`);
  const r = ok(await call("GET", "/me/schools/overview", "own"), "overview");
  expect(!r.schools.some((x) => x.schoolId === "sA") && r.schools.length === 3, `they still get the figures of ${JSON.stringify(r.schools.map((x) => x.schoolId))}`);
  expect(r.totals.schools === 3 && r.totals.students === r.schools.reduce((n, x) => n + x.students, 0), `and in the totals: ${JSON.stringify(r.totals)}`);
});

await check("platform console: a school's people are counted by membership, wherever they are working right now", async () => {
  sql(`delete from school_memberships where user_id = '${u("adminA")}'; update profiles set role = 'super_admin', school_id = null where id = '${u("adminA")}'`);
  mod.invalidateCachedProfile(u("adminA"));
  const seen = async () => {
    const list = ok(await call("GET", "/super-admin/schools", "adminA"), "schools");
    const b = (Array.isArray(list) ? list : list.schools).find((s) => s.name === SCHOOL_NAMES.sB);
    return JSON.stringify([b.students, b.teachers, b.totalUsers, ok(await call("GET", "/super-admin/dashboard", "adminA"), "dashboard").activeSchools]);
  };
  const was = await seen();
  // Everyone of Beta who has another school goes to work there.
  sql(`update profiles p set school_id = m.school_id, role = m.role from school_memberships m where m.user_id = p.id and p.school_id = '${u("sB")}' and m.school_id <> '${u("sB")}'`);
  sql(`insert into school_memberships (user_id, school_id, role) select p.id, '${u("sC")}', 'student' from profiles p where p.school_id = '${u("sB")}' and p.role = 'student' on conflict do nothing;
       update profiles set school_id = '${u("sC")}' where school_id = '${u("sB")}' and role = 'student'`);
  for (const p of PEOPLE) mod.invalidateCachedProfile(u(p));
  mod.invalidateSchoolCaches();
  expect((await seen()) === was, `students, teachers, people, active schools were ${was}, now ${await seen()}`);
});

// ── 4. Two tabs ──────────────────────────────────────────────────────────────
// Tab 1 still shows Alpha; tab 2 (or the phone) switched the account to Beta.
// The server's active school is Beta, so anything tab 1 sends would act in
// Beta under Alpha's name. The app sends the school it is showing
// (X-SQ-School); the API refuses a request for another school (409
// school_changed) and the app reloads itself into the active school.
await check("two tabs: a write from a tab still showing Alpha is refused (409), nothing lands in Beta; reads too; the switcher and profile still answer", async () => {
  await switchTo("own", "sB");
  const stale = { "X-SQ-School": u("sA") };
  const count = () => one(`select count(*) from announcements where title = 'QX_tab1_post'`);
  const w = await call("POST", "/announcements", "own", { title: "QX_tab1_post", content: "from tab 1" }, stale);
  expect(w.status === 409 && w.json?.code === "school_changed" && w.json?.activeSchoolId === "sB", "stale write " + show(w));
  expect(count() === "0", "the announcement landed somewhere: " + count());
  for (const [m, p, b] of [["PATCH", "/courses/cB1", { title: "QX_tab1_rename" }], ["POST", "/invitations", { email: "tab1@x.test", role: "teacher" }], ["DELETE", "/announcements/an_sB", undefined]]) {
    const r = await call(m, p, "own", b, stale);
    expect(r.status === 409, `${m} ${p}: ${show(r)}`);
  }
  expect(one(`select title from courses where id = '${u("cB1")}'`) === "QX_B_course1", "course renamed");
  expect(one(`select count(*) from invitations where email = 'tab1@x.test'`) === "0", "invitation created");
  expect(one(`select count(*) from announcements where id = '${u("an_sB")}'`) === "1", "announcement deleted");
  const g = await call("GET", "/courses", "own", undefined, stale);
  expect(g.status === 409 && !/QX_B_/.test(g.text), "stale read " + show(g));
  // What the app needs to recover still answers with the stale header.
  for (const p of ["/auth/me", "/me/schools"]) ok(await call("GET", p, "own", undefined, stale), `${p} with a stale header`);
  ok(await call("POST", "/me/active-school", "own", { schoolId: "sC" }, stale), "switching from tab 1");
  // The current school, or no header (older app, scripts), work as before.
  ok(await call("POST", "/announcements", "own", { title: "QX_C_tab2", content: "x" }, { "X-SQ-School": u("sC") }), "matching header", 201);
  ok(await call("GET", "/courses", "own"), "no header");
  expect(one(`select school_id from announcements where title = 'QX_C_tab2'`) === u("sC"), "landed in Gamma");
  // Platform staff aren't tied to a school; a malformed header is refused, not ignored.
  const bad = await call("GET", "/courses", "own", undefined, { "X-SQ-School": "not-a-school" });
  expect(bad.status === 409, "malformed header " + show(bad));
});

// ── 5. Specific flows from the active school ────────────────────────────────
await check("invitations: created from Beta land in Beta whatever the body says; the e-mail names Beta and links to its invitation", async () => {
  await switchTo("own", "sB");
  emails.length = 0;
  const r = ok(await call("POST", "/invitations", "own", { email: "newteach@x.test", role: "staff", school_id: "sA", schoolId: "sA" }), "invite", 201);
  expect(one(`select school_id from invitations where email = 'newteach@x.test'`) === u("sB"), "invitation school");
  await ctx.settle(300);
  const mail = emails.find((e) => JSON.stringify(e.to).includes("newteach@x.test"));
  expect(mail, "no e-mail: " + JSON.stringify(emails.map((e) => e.to)));
  const html = String(mail.html ?? "") + String(mail.subject ?? "");
  expect(/Beta/.test(html) && !/Alpha|Gamma/.test(html), "e-mail school: " + String(mail.subject));
  const token = one(`select token from invitations where email = 'newteach@x.test'`);
  expect(html.includes(`/invite/${token}`), "link to the invitation");
  const info = ok(await call("GET", `/invitations/accept/${token}`, null), "invitation lookup");
  expect(JSON.stringify(info).includes("Beta") && !JSON.stringify(info).includes("Alpha"), "the invitation page names Beta " + JSON.stringify(info).slice(0, 200));
  void r;
});

await check("applications and tuition: Beta's admin view holds only Beta's applications, balances and payments; Alpha's can't be decided or charged from Beta", async () => {
  await switchTo("own", "sB");
  const apps = ok(await call("GET", "/applications", "own"), "applications");
  const text = JSON.stringify(apps);
  expect(/QX_B_/.test(text) && !/QX_[AC]_/.test(text), "applications " + text.slice(0, 200));
  for (const [m, p, b] of [
    ["PATCH", "/applications/app_sA_1", { status: "approved" }], ["PATCH", "/applications/app_sA_1/status", { status: "rejected" }],
    ["POST", "/accounting/students/sA1/ledger", { kind: "payment", amountCents: 100, method: "cash", allowCredit: true }],
    ["POST", "/accounting/students/sA1/remind", {}], ["POST", "/tuition-payments", { studentId: "sA1", courseId: "cA2", tuitionPlanId: "tpl_sA" }],
  ]) {
    const r = await call(m, p, "own", b);
    expect(r.status >= 400 && r.status < 500, `${m} ${p}: ${show(r)}`);
  }
  expect(one(`select status from student_applications where id = '${u("app_sA_1")}'`) === "under_review", "Alpha application changed");
  expect(one(`select count(*) from tuition_ledger_entries where school_id = '${u("sA")}'`) === "1", "Alpha ledger changed");
  for (const p of ["/accounting/summary", "/accounting/balances", "/tuition-payments", "/accounting/export/payments"]) {
    const r = await call("GET", p, "own");
    if (r.status >= 300) continue;
    expect(!/QX_[AC]_|sa1@x|sc1@x/.test(r.text), `${p}: ${r.text.slice(0, 200)}`);
  }
});

await check("View-as and Test Mode: from Beta the owner can't view as or turn Test Mode on for Alpha's people; Test Mode stays in one school", async () => {
  await switchTo("own", "sB");
  for (const [m, p, b] of [["POST", "/admin/impersonate/sA1", {}], ["POST", "/admin/impersonate/adminA", {}], ["PATCH", "/users/sA1/test-mode", { enabled: true, adminAccess: true }], ["PATCH", "/users/mx/test-mode", { enabled: true, adminAccess: true }], ["POST", "/admin/impersonate/mx", {}], ["POST", "/admin/impersonate/ps", {}]]) {
    const r = await call(m, p, "own", b);
    expect(r.status >= 400 && r.status < 500, `${m} ${p}: ${show(r)}`);
  }
  expect(one(`select count(*) from profiles where coalesce(test_mode_enabled, false)`) === "0", "Test Mode turned on");
  // Beta's own single-school student: allowed (control).
  const c = await call("POST", "/admin/impersonate/sB2", "own", {});
  expect(c.status === 200, "control: view as Beta's student " + show(c));
});

await check("audit log, search and dashboard: from Beta only Beta's actions, results and counts", async () => {
  // Something happens in Alpha first (owner in Alpha), then the owner moves to Beta.
  ok(await call("POST", "/announcements", "own", { title: "QX_A_fresh", content: "x" }), "post in Alpha", 201);
  await switchTo("own", "sB");
  ok(await call("POST", "/announcements", "own", { title: "QX_B_fresh", content: "x" }), "post in Beta", 201);
  for (const p of ["/activity-log", "/admin/activity", "/search?q=QX", "/search?q=Sam", "/search?q=Alpha", "/dashboard/admin/stats", "/users/search?query=a"]) {
    const r = await call("GET", p, "own");
    if (r.status >= 300) { note(`${p}: ${r.status}`); continue; }
    const hits = scan(r.text, "own", "sB");
    expect(!hits.length, `${p}: ${hits.join(", ")} in ${r.text.slice(0, 160)}`);
  }
});

await check("dashboard figures: each school counts its own members (also those working elsewhere right now), and a teacher's or student's figures are the active school's", async () => {
  // sw (student at Beta and Alpha) is working in Alpha; tw (teacher at Beta and Gamma) in Gamma.
  await switchTo("sw", "sA");
  await switchTo("tw", "sC");
  await switchTo("own", "sB");
  const b = ok(await call("GET", "/dashboard/admin/stats", "own"), "Beta's admin dashboard");
  expect(b.totalStudents === HEADCOUNT.sB.students && b.totalTeachers === HEADCOUNT.sB.teachers, `Beta counts ${b.totalStudents} students / ${b.totalTeachers} teachers`);
  const ov = ok(await call("GET", "/me/schools/overview", "own"), "overview").schools.find((x) => x.schoolId === "sB");
  expect(ov.students === b.totalStudents && ov.teachers === b.totalTeachers, "dashboard and overview agree");
  const sA = ok(await call("GET", "/dashboard/student/stats", "sw"), "sw in Alpha");
  expect(sA.enrolledCourses === 1, "sw's Alpha courses " + sA.enrolledCourses);
  await switchTo("tw", "sB");
  const tB = ok(await call("GET", "/dashboard/teacher/stats", "tw"), "tw in Beta");
  expect(tB.totalCourses === 0 && tB.totalStudents === 0, "tw teaches nothing in Beta: " + JSON.stringify(tB));
  await switchTo("tw", "sC");
  const tC = ok(await call("GET", "/dashboard/teacher/stats", "tw"), "tw in Gamma");
  expect(tC.totalCourses === 1, "tw teaches cC2 in Gamma: " + JSON.stringify(tC));
  await switchTo("sw", "sB");
  const sB = ok(await call("GET", "/dashboard/student/stats", "sw"), "sw in Beta");
  expect(sB.enrolledCourses === 1, "sw's Beta courses " + sB.enrolledCourses);
});

await check("notifications: someone working in Beta still hears Alpha's chat and news (per account), named Alpha and linked to it", async () => {
  await switchTo("own", "sB");
  emails.length = 0;
  ok(await call("POST", "/chat/channels/chGrp_sA/messages", "adminA", { content: "QX_A_hello_owner" }), "Alpha's admin writes in the staff group", 201);
  ok(await call("POST", "/announcements", "adminA", { title: "QX_A_news_all", content: "for everyone" }), "Alpha-wide announcement", 201);
  await ctx.settle(800);
  const rows = JSON.parse(one(`select coalesce(json_agg(json_build_object('type', type, 'link', link, 'meta', metadata)), '[]') from notifications where user_id = '${u("own")}' and created_at > now() - interval '1 minute'`));
  const chat = rows.find((r) => r.type === "chat_message"), news = rows.find((r) => r.type === "announcement");
  expect(chat && news, "the owner was not told (working in Beta): " + JSON.stringify(rows));
  for (const r of [chat, news]) expect(String(r.link).includes(`school=${u("sA")}`) && r.meta?.schoolId === u("sA"), "link/metadata name Alpha: " + JSON.stringify(r));
  const mails = emails.filter((e) => JSON.stringify(e.to).includes("own@x.test"));
  expect(mails.length >= 1, "no e-mail to the owner");
  for (const m of mails) {
    expect(/Alpha/.test(String(m.html)) && !/Beta|Gamma/.test(String(m.html)), "e-mail names Alpha: " + String(m.subject));
    expect(String(m.html).includes(`school=${u("sA")}`), "e-mail link opens Alpha");
  }
  // Someone who LEFT Alpha hears nothing of it.
  sql(`delete from school_memberships where user_id = '${u("mx")}' and school_id = '${u("sA")}'`);
  mod.invalidateCachedProfile(u("mx"));
  sql(`insert into chat_channel_members (channel_id, user_id) values ('${u("chGrp_sA")}', '${u("mx")}') on conflict do nothing`);
  ok(await call("POST", "/chat/channels/chGrp_sA/messages", "adminA", { content: "QX_A_after_leaving" }), "post", 201);
  await ctx.settle(500);
  expect(one(`select count(*) from notifications where user_id = '${u("mx")}' and type = 'chat_message'`) === "0", "a former member was notified");
});

await check("locate: a page of another of their schools is named (to offer the switch); never a school they don't belong to, nor the one they're in", async () => {
  await switchTo("own", "sB");
  for (const [id, name] of [["cA1", "Alpha"], ["a_cC1", "Gamma"], ["app_sA_1", "Alpha"], ["chGrp_sC", "Gamma"], ["l_cA2", "Alpha"]]) {
    const r = ok(await call("GET", `/me/schools/locate?id=${u(id)}`, "own"), `locate ${id}`);
    expect(r.schoolId === `s${name === "Alpha" ? "A" : "C"}` && r.name === name, `${id}: ${JSON.stringify(r)}`);
  }
  for (const [who, id] of [["own", "cB1"], ["own", "00000000-0000-4000-8000-000000000999"], ["tB", "cA1"], ["adminA", "cB1"], ["mx", "cC1"], ["ps", "cC1"]]) {
    const r = await call("GET", `/me/schools/locate?id=${u(id)}`, who);
    expect(r.status === 404, `${who} locates ${id}: ${show(r)}`);
  }
  await switchTo("tw", "sB");
  expect(ok(await call("GET", `/me/schools/locate?id=${u("cC2")}`, "tw"), "tw").name === "Gamma", "tw's Gamma course");
});

await check("Test Mode: only for one-school accounts, and taken away when someone is removed from a school", async () => {
  // sA2 belongs to Alpha only: Alpha's admin may grant it.
  ok(await call("PATCH", "/users/sA2/test-mode", "adminA", { enabled: true, adminAccess: true }), "grant");
  // sA2 joins Beta too; Alpha removes them: the flag (granted by Alpha) goes with it.
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("sA2")}', '${u("sB")}', 'student')`);
  ok(await call("DELETE", "/users/sA2", "adminA"), "Alpha removes sA2");
  expect(one(`select coalesce(test_mode_enabled, false) || ':' || coalesce(test_mode_admin_access, false) from profiles where id = '${u("sA2")}'`) === "false:false", "Test Mode kept after removal");
  // Not grantable to someone in two schools (it would follow them to the other).
  const r = await call("PATCH", "/users/sB1/test-mode", "adminB", { enabled: true });
  expect(r.status === 200, "control: a one-school student " + show(r));
  const m = await call("PATCH", "/users/sA2/test-mode", "adminB", { enabled: true, adminAccess: true });
  expect(m.status === 200, "sA2 is now Beta-only: " + show(m));
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("sB1")}', '${u("sC")}', 'student')`);
  const two = await call("PATCH", "/users/sw/test-mode", "own", { enabled: true });
  expect(two.status === 409 && two.json?.code === "test_mode_multi_school", "multi-school account: " + show(two));
  // Turning it off always works.
  ok(await call("PATCH", "/users/sB1/test-mode", "adminB", { enabled: false }), "off for a now two-school account");
});

await check("messages and reports from Beta: Alpha's messages can't be read, answered or deleted there; a report names the school it is from", async () => {
  await switchTo("own", "sB");
  for (const [m, p, b] of [["GET", "/messages/im_sA"], ["DELETE", "/messages/im_sA"], ["POST", "/messages", { to_user_id: "adminA", subject: "re", body: "x", parent_id: "im_sA" }]]) {
    const r = await call(m, p, "own", b);
    expect(r.status >= 400 && r.status < 500, `${m} ${p}: ${show(r)}`);
  }
  expect(one(`select count(*) from internal_messages where parent_id = '${u("im_sA")}'`) === "0", "a reply landed under Alpha's message");
  const box = ok(await call("GET", "/messages/inbox", "own"), "inbox");
  expect(box.some((x) => x.subject === "QX_B_dmsubj") && !box.some((x) => /QX_[AC]_/.test(x.subject)), "inbox " + JSON.stringify(box.map((x) => x.subject)));
  // sw studies at Beta and Alpha and is working in Alpha: Beta's report on them is Beta's.
  await switchTo("sw", "sA");
  const rep = ok(await call("GET", "/students/sw/progress-report", "own"), "report");
  expect(JSON.stringify(rep).includes('"Beta"') && !JSON.stringify(rep).includes('"Alpha"') && !/QX_A_/.test(JSON.stringify(rep)), "report: " + JSON.stringify(rep).slice(0, 300));
});

// ── 6. GET sweep ─────────────────────────────────────────────────────────────
// Everyone below works in `school`; the other schools' ids go in the path and
// the query string. Account-level reads are reviewed separately: /auth/me (own
// profile), /me/schools (the switcher lists every school by design) and
// notifications (per account by design: a grade in Alpha still reaches its
// owner while they work in Beta; the bell names the school and switches to it).
const GET_SKIP = /^\/(me\/schools|auth\/me|notifications)/;
const GET_ROUTES = routes.filter((l) => l.startsWith("GET ")).map((l) => l.slice(4)).filter((r) => !GET_SKIP.test(r));
const EXTRA_GETS = ["/search?q=QX", "/search?q=Sam", "/search?q=Alpha", "/users/search?query=a", "/users/search?query=x.test", "/forum/mentionable-users?q=a", "/courses?programId=progA"];
const POSITIONS = [
  ["own", "sB"], ["own", "sC"], ["own", "sA"], ["mx", "sA"], ["mx", "sB"], ["ps", "sB"], ["ps", "sA"], ["ss", "sC"], ["ss", "sA"],
  ["tw", "sB"], ["tw", "sC"], ["sw", "sB"], ["sw", "sA"], ["pw", "sB"], ["pw", "sA"],
];
for (const [reader, school] of POSITIONS) {
  const role = MEMBERS[reader].find(([s]) => s === school)[1];
  await check(`GET sweep as ${reader} working in ${SCHOOL_NAMES[school]} (${role}): no route shows another school's data, whatever ids are sent`, async () => {
    await switchTo(reader, school);
    const others = LETTERS.filter((L) => `s${L}` !== school);
    const hard = [];
    let calls = 0;
    const probe = async (p) => {
      calls++;
      const r = await ctx.sweepGet(p, reader);
      expect(r.status !== 429, `GET ${p.split("?")[0]} refused by the request limit: not checked`);
      if (r.status >= 500) note(`5xx GET ${p} as ${reader}@${school}: ${r.status} ${r.text.slice(0, 100)}`);
      if (r.status >= 300) return;
      const found = scan(r.text, reader, school);
      if (!found.length) return;
      // What the same request shows a signed-out visitor is public (a school's
      // public page, its published courses and programs): not a leak.
      const anon = await call("GET", p, null);
      const pub = anon.status < 300 ? new Set(scan(anon.text, reader, school)) : new Set();
      for (const h of found) if (!pub.has(h)) hard.push(`${p.split("?")[0]} -> ${h}`);
    };
    for (const route of GET_ROUTES) {
      if (!route.includes(":")) await probe(route);
      for (const L of others) {
        const V = idsOf(L, reader);
        const p = fillPath(route, V);
        if (route.includes(":")) await probe(p);
        await probe(p + (p.includes("?") ? "&" : "?") + probeQuery(V));
      }
    }
    for (const p of EXTRA_GETS) await probe(p);
    console.log(`GET sweep ${reader}@${school}: ${calls} calls over ${GET_ROUTES.length} routes`);
    const uniq = [...new Set(hard)];
    expect(!uniq.length, `${reader}@${school} saw:\n   ` + uniq.join("\n   "));
  });
}

// ── 7. Write sweep ───────────────────────────────────────────────────────────
// Rows are compared before/after each call. A change is a finding when it
// touches another school: its school, an object of another school, or a
// person who isn't a member of the active school.
const SNAP_TABLES = {
  profiles: ["online_at", "updated_at", "last_seen_at"], school_memberships: [], parent_student_links: [], course_enrollments: [], courses: [], programs: [],
  schools: ["updated_at"], assignments: [], submissions: [], quizzes: [], quiz_questions: [], quiz_attempts: [], quiz_answers: [], course_modules: ["updated_at"],
  course_lessons: ["updated_at"], course_module_items: [], course_resources: [], announcements: [], forum_topics: ["view_count", "updated_at"],
  forum_comments: ["updated_at"], forum_reactions: [], chat_channels: [], chat_channel_members: ["last_read_at"], chat_messages: [],
  chat_message_reactions: [], chat_calls: [], attendance: ["updated_at"], attendance_sessions: ["updated_at"], video_sessions: [], notes: ["updated_at"],
  note_shares: [], transcripts: [], transcript_shares: ["view_count", "last_viewed_at"], certificates: [], prior_course_grades: ["updated_at"],
  archived_course_grades: [], tuition_ledger_entries: [], tuition_payments: ["updated_at"], tuition_plans: ["updated_at"], tuition_installments: [],
  manual_payment_reports: ["updated_at"], student_applications: ["updated_at"], assignment_extensions: ["updated_at"], reminders: [], internal_messages: [],
  invitations: [], lesson_completions: [], school_resources: [], question_banks: ["updated_at"], question_bank_questions: ["updated_at"], terms: [],
  expenses: ["updated_at"], attendance_alerts: [], school_payment_methods: [], role_permissions: [], school_risk_settings: ["updated_at"],
  school_digest_settings: ["updated_at"], certificate_settings: [], admissions_settings: ["updated_at"], notifications: [],
};
const snapTables = Object.entries(SNAP_TABLES).filter(([t]) => sql(`select to_regclass('public.${t}') is not null`).trim() === "t");
const snapSql = snapTables.map(([t, drop]) => `select '${t}' t, (to_jsonb(x)${drop.map((c) => ` - '${c}'`).join("")})::text r from public.${t} x`).join("\nunion all ");
const snapHash = () => sql(`select md5(coalesce(string_agg(t || '|' || r, E'\\n' order by t, r), '')) from (${snapSql}) q`).trim();
const snapRows = () => new Set(sql(`select t || '|' || r from (${snapSql}) q`).split("\n").filter(Boolean));
const fromDbRow = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "string" ? (A.toA.get(v) ?? v) : v]));
const SELF_PROFILE_COLS = new Set(["avatar_url", "bio", "school_bio", "locale", "notification_prefs", "chat_auto_translate", "phone", "first_name", "last_name"]);
const pkOf = (t, row) => (t === "profiles" ? row.id : row.id ?? JSON.stringify([row.course_id, row.student_id, row.channel_id, row.user_id, row.school_id, row.note_id, row.message_id]));

function judgeRow(reader, school, table, row, before) {
  if (table === "profiles") {
    if (row.id === reader) {
      if (before) for (const k of Object.keys(row)) if (JSON.stringify(row[k]) !== JSON.stringify(before[k]) && !SELF_PROFILE_COLS.has(k)) return `own profile column ${k}`;
      return null;
    }
    return memberOf(row.id, school) || !PEOPLE.includes(row.id) ? null : `profile of ${row.id}, not a member of ${school}`;
  }
  if (table === "notifications" && row.user_id === reader) return null;
  for (const [k, v] of Object.entries(row)) {
    if (typeof v !== "string") continue;
    const s = SCHOOL_OF[v];
    if (s && s !== school) return `${k}=${v} (${s})`;
    if (PEOPLE.includes(v) && v !== reader && !memberOf(v, school)) return `${k}=${v} (a person outside ${school})`;
  }
  return null;
}
// POST /applications: applying to another school is how anyone asks to join it (the join suite covers it);
// POST /standalone-enrollments: enrolling oneself in a school's public stand-alone course (suites/standalone).
const WRITE_SKIP = /^(POST \/applications$|POST \/standalone-enrollments$|POST \/me\/active-school|POST \/internal\/|POST \/stripe\/webhook|POST \/schools\/create|POST \/school-requests|POST \/agent\/|POST \/convert\/|POST \/chat\/translate|POST \/activity-log|PUT \/users\/me\/|POST \/users\/me\/|POST \/guest-applications|POST \/transcripts\/verify|POST \/invitations\/accept|POST \/admissions\/apply|POST \/applications\/start|POST \/apply)/;
const WRITE_ROUTES = routes.filter((l) => !l.startsWith("GET ") && !WRITE_SKIP.test(l));
for (const [reader, school] of [["own", "sB"], ["mx", "sA"], ["mx", "sB"], ["ps", "sB"], ["ss", "sC"], ["tw", "sB"], ["sw", "sB"], ["pw", "sB"]]) {
  await check(`write sweep as ${reader} working in ${SCHOOL_NAMES[school]}: no write route changes another school's records or people, or e-mails them`, async () => {
    await switchTo(reader, school);
    const others = LETTERS.filter((L) => `s${L}` !== school);
    const hits = [];
    let base = snapHash(), rows = snapRows(), calls = 0;
    for (const line of WRITE_ROUTES) {
      const [method, route] = [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)];
      for (const L of others) {
        const V = idsOf(L, reader);
        const p = fillPath(route, V);
        calls++;
        const mailed = emails.length;
        const r = await call(method, p, reader, probeBody(V));
        if (r.status < 300) await ctx.quiet(120);
        if (r.status >= 500 && !/checkout|stripe/.test(p)) note(`5xx ${method} ${p} as ${reader}@${school}: ${r.status} ${r.text.slice(0, 100)}`);
        if (r.status < 300) for (const h of scan(r.text, reader, school)) hits.push(`${method} ${route} [${L}] answered with ${h}`);
        const h = snapHash();
        if (h !== base) {
          const now = snapRows();
          const added = [...now].filter((x) => !rows.has(x)), removed = [...rows].filter((x) => !now.has(x));
          const parse = (x) => { const i = x.indexOf("|"); return [x.slice(0, i), fromDbRow(JSON.parse(x.slice(i + 1)))]; };
          const removedBy = new Map(removed.map((x) => { const [t, row] = parse(x); return [`${t}:${pkOf(t, row)}`, row]; }));
          const seen = new Set();
          for (const x of added) {
            const [t, row] = parse(x);
            const key = `${t}:${pkOf(t, row)}`;
            seen.add(key);
            const why = judgeRow(reader, school, t, row, removedBy.get(key));
            if (why) hits.push(`${method} ${route} [${L}] ${removedBy.has(key) ? "changed" : "added"} ${t} ${JSON.stringify(row).slice(0, 140)}: ${why}`);
          }
          for (const [key, row] of removedBy) {
            if (seen.has(key)) continue;
            const t = key.slice(0, key.indexOf(":"));
            const why = judgeRow(reader, school, t, row, null);
            if (why) hits.push(`${method} ${route} [${L}] deleted ${t} ${JSON.stringify(row).slice(0, 140)}: ${why}`);
          }
          base = h; rows = now;
        }
        for (const e of emails.slice(mailed)) {
          for (const to of JSON.stringify(e.to ?? "").toLowerCase().match(/[a-z0-9.-]+@x\.test/g) ?? []) {
            const who = aliasByEmail[to];
            if (!who || who === reader || memberOf(who, school)) continue;
            hits.push(`${method} ${route} [${L}] e-mailed ${to} (outside ${school}): ${String(e.subject ?? "").slice(0, 80)}`);
          }
          const subj = `${e.subject ?? ""} ${e.html ?? ""}`;
          for (const [sid, name] of Object.entries(SCHOOL_NAMES)) if (sid !== school && new RegExp(`\\b${name}\\b`).test(subj)) hits.push(`${method} ${route} [${L}] e-mail names ${name}: ${String(e.subject ?? "").slice(0, 80)}`);
        }
      }
    }
    console.log(`write sweep ${reader}@${school}: ${calls} calls over ${WRITE_ROUTES.length} routes`);
    const uniq = [...new Set(hits)];
    expect(!uniq.length, `${reader}@${school} reached:\n   ` + uniq.join("\n   "));
  });
}

process.on("exit", () => { if (notes.length) console.log("\nnotes:\n  " + [...new Set(notes)].join("\n  ")); });
process.exit(ctx.finish() ? 1 : 0);
