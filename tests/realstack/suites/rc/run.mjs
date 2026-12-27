// Release-candidate security suite on the REAL stack: findings of the RC audit
// (each check failed before its fix), plus platform-supervisor and
// multi-school sweeps over every route.
//   node suites/rc/run.mjs [filter]
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { makeCtx } from "../../realctx.mjs";
import { seedObject } from "../seed-core.mjs";
import { tokenFor, SECRET } from "../../harness.mjs";
import { psqlArgs } from "../../config.mjs";

const ctx = await makeCtx({ name: "rc", seedObject, afterSeed: () => sqlRef.fn?.(`update auth.users set encrypted_password = encode(sha256('correct-pw'::bytea), 'hex')`) });
var sqlRef = { fn: null };
const { call, check, expect, ok, show, db, sql, A, emails, base, settle } = ctx;
sqlRef.fn = sql;
const u = (a) => A.toU.get(a) ?? a;
const HERE = path.dirname(new URL(import.meta.url).pathname);
const notes = [];
const note = (s) => notes.push(s);

const b64u = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
function forge(payload, secret = "not-the-secret-" + "x".repeat(40)) {
  const head = b64u({ alg: "HS256", typ: "JWT" });
  const body = b64u(payload);
  return `${head}.${body}.${crypto.createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url")}`;
}
async function raw(method, p, { token, body, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h["Content-Type"] = "application/json";
  const r = await fetch(base + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: r.status, text: await r.text() };
}
const member = (user, school, role) => sql(`insert into school_memberships (user_id, school_id, role) values ('${u(user)}', '${u(school)}', '${role}') on conflict (user_id, school_id) do update set role = excluded.role`);
const activate = (user, school, role) => sql(`update profiles set school_id = '${u(school)}', role = '${role}' where id = '${u(user)}'`);

const routes = fs.readFileSync(path.join(HERE, "../../routes.txt"), "utf8").trim().split("\n").map((l) => l.split(":").slice(1).join(":").trim());

// ── F1 ───────────────────────────────────────────────────────────────────────
await check("F1 view-as: a school admin can't view as someone who also belongs to another school (would be a real session there)", async () => {
  // s1: student in Alpha (active), admin of Beta.
  member("s1", "sB", "admin");
  const r = await call("POST", "/admin/impersonate/s1", "adminA", {});
  expect(r.status === 403, "adminA views as s1 (admin of Beta): " + show(r));
  // Test Mode: a student with test mode can't hop into s1 either.
  sql(`update profiles set test_mode_enabled = true where id = '${u("s2")}'`);
  const t = await call("POST", "/admin/impersonate/s1", "s2", {});
  expect(t.status === 403, "test-mode s2 views as s1: " + show(t));
  // Controls: a single-school student still works; a super admin still can.
  const c = await call("POST", "/admin/impersonate/s2", "adminA", {});
  expect(c.status === 200 && c.json?.session?.access_token, "control: view as s2 " + show(c));
  db.profiles.push({ id: "super", role: "super_admin", school_id: null, email: "super@x.test", first_name: "Sue", last_name: "Per" });
  const sa = await call("POST", "/admin/impersonate/s1", "super", {});
  expect(sa.status === 200, "super admin views as s1 " + show(sa));
});

// ── F2 ───────────────────────────────────────────────────────────────────────
// The admin set-password route (POST /users/admin/reset-password) was never
// called by the web app and was an account-takeover path; it was removed. A
// request to it now reaches /users/:id/reset-password with id "admin": 404.
await check("F2 admin set-password: the route is gone (404 for every target, nothing changed); reset emails still work for members only", async () => {
  db.profiles.push({ id: "ownerA", role: "admin", school_id: "sA", first_name: "Olive", last_name: "Owner", email: "ownerA@x.test" });
  sql(`update schools set owner_id = '${u("ownerA")}' where id = '${u("sA")}'`);
  db.profiles.push({ id: "adminA2", role: "admin", school_id: "sA", first_name: "Ann", last_name: "Two", email: "adminA2@x.test" });
  db.profiles.push({ id: "super", role: "super_admin", school_id: null, email: "super@x.test", first_name: "Sue", last_name: "Per" });
  member("s1", "sB", "admin");
  const before = sql(`select string_agg(coalesce(encrypted_password, '-'), ',' order by id) from auth.users`);
  for (const [who, target] of [["adminA", "s1"], ["adminA", "ownerA"], ["adminA", "adminA2"], ["adminA", "s2"], ["ownerA", "adminA2"], ["super", "s2"]]) {
    const r = await call("POST", "/users/admin/reset-password", who, { user_id: target, new_password: "pwned-123456" });
    expect(r.status === 404, `${who} -> ${target}: ${show(r)}`);
  }
  expect(sql(`select string_agg(coalesce(encrypted_password, '-'), ',' order by id) from auth.users`) === before, "no password changed");
  // The reset EMAIL (the person sets the password themselves): a member of the school, also one active elsewhere.
  ok(await call("POST", "/users/s2/reset-password", "adminA", {}), "reset email for a student");
  activate("s1", "sB", "admin");
  ok(await call("POST", "/users/s1/reset-password", "adminA", {}), "reset email for a member active in Beta");
  expect((await call("POST", "/users/sB1/reset-password", "adminA", {})).status === 403, "not for another school's student");
});

// ── F3 ───────────────────────────────────────────────────────────────────────
await check("F3 transcript share made by a school admin shows only that school's records (not the student's other school)", async () => {
  member("s1", "sB", "student");
  db.course_enrollments.push({ course_id: "cB", student_id: "s1", status: "active" });
  const aB = ok(await call("POST", "/courses/cB/assignments", "tB", { title: "Beta work", points: 10, isPublished: true }), "B assignment", 201);
  sql(`insert into transcripts (student_id, course_id, assignment_id, grade, school_id, graded_at) values ('${u("s1")}', '${u("cB")}', '${aB.id}', 9, '${u("sB")}', now())`);
  sql(`insert into prior_course_grades (school_id, student_id, student_key, course_title, course_key, term_name, term_key, final_percent, note)
       values ('${u("sB")}', '${u("s1")}', '${u("s1")}', 'PRIORB Chemistry', 'priorb chemistry', 'Fall', 'fall|', 77, 'PRIORB note')`);
  const aA = ok(await call("POST", "/courses/cA/assignments", "tA", { title: "Alpha work", points: 10, isPublished: true }), "A assignment", 201);
  sql(`insert into transcripts (student_id, course_id, assignment_id, grade, school_id, graded_at) values ('${u("s1")}', '${u("cA")}', '${aA.id}', 8, '${u("sA")}', now())`);
  const mine = await call("GET", "/transcript/s1", "adminA");
  expect(mine.status === 200 && !/Beta Course|PRIORB/.test(mine.text), "control: adminA's transcript view is scoped " + mine.text.slice(0, 200));
  const share = ok(await call("POST", "/transcripts/shares", "adminA", { studentId: "s1", expiresInDays: 7 }), "share", 201);
  const v = await call("POST", "/transcripts/verify", null, { code: share.code });
  expect(v.status === 200 && /Biology/.test(v.text), "verify works " + show(v));
  expect(!/Beta Course|PRIORB/.test(v.text), "admin-made share leaks the other school's records: " + v.text.slice(0, 400));
  // The student's own share is the school it was made in too: it goes out
  // under that school's name and holds what their transcript page shows
  // there. The other school's code is made after switching to it.
  const own = ok(await call("POST", "/transcripts/shares", "s1", { expiresInDays: 7 }), "own share", 201);
  const ov = await call("POST", "/transcripts/verify", null, { code: own.code });
  expect(ov.status === 200 && /Biology/.test(ov.text) && !/Beta Course|PRIORB/.test(ov.text), "student's own share made in Alpha shows Beta's records " + ov.text.slice(0, 300));
  ok(await call("POST", "/me/active-school", "s1", { schoolId: "sB" }), "s1 switches to Beta");
  const ownB = ok(await call("POST", "/transcripts/shares", "s1", { expiresInDays: 7 }), "own share in Beta", 201);
  const ovB = await call("POST", "/transcripts/verify", null, { code: ownB.code });
  expect(ovB.status === 200 && /Beta Course/.test(ovB.text) && /PRIORB/.test(ovB.text) && !/Biology/.test(ovB.text), "student's own share made in Beta " + ovB.text.slice(0, 300));
});

// ── F4 ───────────────────────────────────────────────────────────────────────
await check("F4 rate limits: a forged token naming someone's user id doesn't use up that person's request budget", async () => {
  db.profiles.push({ id: "victim", role: "admin", school_id: "sA", first_name: "Vic", last_name: "Tim", email: "victim@x.test" });
  await call("GET", "/auth/me", "victim"); // create the alias / auth user
  const fake = forge({ sub: u("victim"), role: "authenticated", aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600 });
  let first429 = -1;
  const batch = 40;
  for (let i = 0; i < 320 && first429 < 0; i += batch) {
    const rs = await Promise.all(Array.from({ length: batch }, () => raw("GET", "/auth/me", { token: fake, headers: { "X-Forwarded-For": "10.250.1.1" } })));
    const k = rs.findIndex((r) => r.status === 429);
    if (k >= 0) first429 = i + k;
  }
  note(`forged-sub flood: first 429 after ${first429 < 0 ? ">320" : first429} requests`);
  const real = await raw("GET", "/auth/me", { token: tokenFor("victim"), headers: { "X-Forwarded-For": "10.250.2.2" } });
  expect(real.status === 200, "the real user is locked out by someone else's forged tokens: " + real.status + " " + real.text.slice(0, 100));
  // Per-account limits still apply to the real account (accept-invitation budget is 30/15 min).
  let limited = false;
  for (let i = 0; i < 40 && !limited; i++) {
    const r = await raw("POST", `/invitations/accept/${crypto.randomBytes(8).toString("hex")}`, { token: tokenFor("victim"), body: {}, headers: { "X-Forwarded-For": `10.251.${i}.1` } });
    if (r.status === 429) limited = true;
  }
  expect(limited, "the real account is still rate limited across IPs");
});

// ── F5 ───────────────────────────────────────────────────────────────────────
await check("F5 password re-check: 20 wrong passwords sent at once get at most 5 real attempts", async () => {
  globalThis.__resetReauth?.();
  db.programs.push({ id: "pBF", school_id: "sA", name: "BF Program", is_active: true });
  sql(`update courses set program_id = '${u("pBF")}' where id = '${u("cA")}'`);
  const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => call("DELETE", "/programs/pBF", "adminA", { password: "wrong-" + i })));
  const codes = rs.map((r) => r.status);
  const tried = codes.filter((c) => c === 403).length;
  expect(codes.every((c) => c === 403 || c === 429), "statuses " + codes.join(","));
  expect(tried <= 5, `${tried} wrong passwords were checked (limit 5): ${codes.join(",")}`);
  const right = await call("DELETE", "/programs/pBF", "adminA", { password: "correct-pw" });
  expect(right.status === 429, "locked: even the right password waits " + show(right));
  expect(sql(`select deleted_at is null from programs where id = '${u("pBF")}'`).trim() === "t", "program not deleted");
});

// ── F6 ───────────────────────────────────────────────────────────────────────
await check("F6 search: a teacher of two schools, active in Beta, gets no Alpha submissions/assignments", async () => {
  member("tA", "sB", "teacher");
  const a = ok(await call("POST", "/courses/cA/assignments", "tA", { title: "SECRETWORK essay", points: 10, isPublished: true }), "assignment", 201);
  ok(await call("POST", `/assignments/${a.id}/submissions`, "s1", { content: "x" }), "submit", 201);
  const inA = ok(await call("GET", "/search?q=SECRETWORK", "tA"), "search in Alpha");
  expect(inA.submissions.length === 1 && inA.assignments.length === 1, "control: found while active in Alpha " + JSON.stringify(inA).slice(0, 200));
  activate("tA", "sB", "teacher");
  ctx.seed; // (cache) the switch below goes through the API's own path
  const sw = await call("POST", "/me/active-school", "tA", { schoolId: "sB" });
  expect(sw.status === 200, "switch " + show(sw));
  const inB = ok(await call("GET", "/search?q=SECRETWORK", "tA"), "search in Beta");
  expect(!inB.submissions.length && !inB.assignments.length && !inB.courses.length, "Alpha results while active in Beta: " + JSON.stringify(inB).slice(0, 300));
  // A student of two schools, active in Beta: their Alpha submission doesn't surface either.
  member("s1", "sB", "student");
  const s = await call("POST", "/me/active-school", "s1", { schoolId: "sB" });
  expect(s.status === 200, "student switch " + show(s));
  const sB = ok(await call("GET", "/search?q=SECRETWORK", "s1"), "student search in Beta");
  expect(!sB.submissions.length, "student sees Alpha submission while in Beta: " + JSON.stringify(sB.submissions));
});

// ── F7 ───────────────────────────────────────────────────────────────────────
// PUT /users/me/join-school was retired (apply-first-join.sql: schools admit
// by application). It answers 410 for everyone and changes nothing.
await check("F7 join a school: an archived or suspended school can't be joined (the route is retired: 410)", async () => {
  db.profiles.push({ id: "newbie", role: null, school_id: null, first_name: "New", last_name: "Bie", email: "newbie@x.test" });
  db.profiles.push({ id: "newbie2", role: null, school_id: null, first_name: "New", last_name: "Bie2", email: "newbie2@x.test" });
  sql(`update schools set is_active = false, deleted_at = now() where id = '${u("sB")}'`);
  const r = await call("PUT", "/users/me/join-school", "newbie", { schoolId: "sB" });
  expect(r.status === 410, "archived school joined: " + show(r));
  sql(`update schools set is_active = false, deleted_at = null where id = '${u("sB")}'`);
  const r2 = await call("PUT", "/users/me/join-school", "newbie2", { schoolId: "sB" });
  expect(r2.status === 410, "suspended school joined: " + show(r2));
  expect(sql(`select count(*) from profiles where id in ('${u("newbie")}', '${u("newbie2")}') and school_id is not null`).trim() === "0", "no profile moved");
  const ok1 = await call("PUT", "/users/me/join-school", "newbie", { schoolId: "sA" });
  expect(ok1.status === 410 && sql(`select count(*) from profiles where id = '${u("newbie")}' and school_id is not null`).trim() === "0", "an active school isn't joined this way either " + show(ok1));
});

// ── F9 ───────────────────────────────────────────────────────────────────────
await check("F9 role change: another admin can't demote the school owner", async () => {
  db.profiles.push({ id: "ownerA", role: "admin", school_id: "sA", first_name: "Olive", last_name: "Owner", email: "ownerA@x.test" });
  db.profiles.push({ id: "adminA2", role: "admin", school_id: "sA", first_name: "Ann", last_name: "Two", email: "adminA2@x.test" });
  sql(`update schools set owner_id = '${u("ownerA")}' where id = '${u("sA")}'`);
  const r = await call("PATCH", "/users/ownerA/role", "adminA", { role: "student" });
  expect(r.status === 403, "owner demoted by another admin: " + show(r));
  expect(sql(`select role from profiles where id = '${u("ownerA")}'`).trim() === "admin", "owner still admin");
  const peer = await call("PATCH", "/users/adminA2/role", "ownerA", { role: "teacher" });
  expect(peer.status === 200, "control: the owner can change another admin " + show(peer));
  db.profiles.push({ id: "super", role: "super_admin", school_id: null, email: "super@x.test", first_name: "Sue", last_name: "Per" });
  const sa = await call("PATCH", "/super-admin/users/ownerA/role", "super", { role: "teacher" });
  expect(sa.status === 409 && sa.json?.code === "owns_school", "a super admin demoted the owner: " + show(sa));
  // Once the school is someone else's, the same change goes through.
  sql(`update schools set owner_id = null where id = '${u("sA")}'`);
  expect((await call("PATCH", "/super-admin/users/ownerA/role", "super", { role: "teacher" })).status === 200, "control: not the owner any more");
});

// ── F10 ──────────────────────────────────────────────────────────────────────
await check("F10 test mode with admin test access can't view as the school owner (owner's real session)", async () => {
  db.profiles.push({ id: "ownerA", role: "admin", school_id: "sA", first_name: "Olive", last_name: "Owner", email: "ownerA@x.test" });
  sql(`update schools set owner_id = '${u("ownerA")}' where id = '${u("sA")}'`);
  // Any admin can give a student account Test Mode with admin access.
  ok(await call("PATCH", "/users/s2/test-mode", "adminA", { enabled: true, adminAccess: true }), "grant test mode");
  const r = await call("POST", "/admin/impersonate/ownerA", "s2", {});
  expect(r.status === 403, "tester views as the owner: " + show(r));
  const c = await call("POST", "/admin/impersonate/adminA", "s2", {});
  expect(c.status === 200, "control: admin test access still opens a (non-owner) admin " + show(c));
});

// ── F14 ──────────────────────────────────────────────────────────────────────
await check("F14 Test Mode granted by one school can't be used in another school the account also belongs to", async () => {
  // Alpha's admin gives Test Mode (with admin access) to s1, who is also a teacher at Beta.
  ok(await call("PATCH", "/users/s1/test-mode", "adminA", { enabled: true, adminAccess: true }), "grant in Alpha");
  member("s1", "sB", "teacher");
  const sw = await call("POST", "/me/active-school", "s1", { schoolId: "sB" });
  expect(sw.status === 200, "switch to Beta " + show(sw));
  const r1 = await call("POST", "/admin/impersonate/sB1", "s1", {});
  expect(r1.status === 403, "views as a Beta student with Alpha's Test Mode: " + show(r1));
  const r2 = await call("POST", "/admin/impersonate/adminB", "s1", {});
  expect(r2.status === 403, "views as Beta's admin with Alpha's Test Mode: " + show(r2));
  // Control: a one-school tester still works.
  ok(await call("PATCH", "/users/s2/test-mode", "adminA", { enabled: true }), "grant s2");
  const c = await call("POST", "/admin/impersonate/s3", "s2", {});
  expect(c.status === 200, "control: one-school tester " + show(c));
});

// ── F15 ──────────────────────────────────────────────────────────────────────
await check("F15 revocation: a school can see, demote and remove its member while that member is active in another school", async () => {
  // tA: teacher at Alpha (active) and ADMIN at Beta. Beta wants that access gone.
  member("tA", "sB", "admin");
  const list = ok(await call("GET", "/users", "adminB"), "Beta's user list");
  const row = (list ?? []).find((x) => x.id === "tA");
  expect(row && row.role === "admin", "Beta's list doesn't show its admin tA (active in Alpha): " + JSON.stringify(row ?? null));
  const demote = await call("PATCH", "/users/tA/role", "adminB", { role: "teacher" });
  expect(demote.status === 200, "Beta can't demote tA: " + show(demote));
  expect(sql(`select role from school_memberships where user_id = '${u("tA")}' and school_id = '${u("sB")}'`).trim() === "teacher", "Beta membership demoted");
  expect(sql(`select role || ':' || school_id from profiles where id = '${u("tA")}'`).trim() === `teacher:${u("sA")}`, "Alpha (active) untouched");
  const del = await call("DELETE", "/users/tA", "adminB");
  expect(del.status === 200 && del.json?.removedFromSchoolOnly === true, "Beta can't remove tA: " + show(del));
  expect(sql(`select count(*) from school_memberships where user_id = '${u("tA")}' and school_id = '${u("sB")}'`).trim() === "0", "Beta membership gone");
  expect(sql(`select count(*) from school_memberships where user_id = '${u("tA")}' and school_id = '${u("sA")}'`).trim() === "1", "Alpha membership kept");
  const back = await call("POST", "/me/active-school", "tA", { schoolId: "sB" });
  expect(back.status === 404, "removed member can still switch into Beta: " + show(back));
  // Still nobody else's: Beta's admin can't touch an Alpha-only user.
  expect((await call("PATCH", "/users/tA2/role", "adminB", { role: "student" })).status === 403, "Beta changes an Alpha-only user");
  expect((await call("DELETE", "/users/tA2", "adminB")).status === 404, "Beta deletes an Alpha-only user");
  expect(!JSON.stringify(list).includes('"tA2"'), "Beta's list shows an Alpha-only user");
});

// ── F16 ──────────────────────────────────────────────────────────────────────
await check("F16 progress report (admin, parent) and parent overview show only the caller's school, not the child's other school", async () => {
  member("s1", "sB", "student");
  db.course_enrollments.push({ course_id: "cB", student_id: "s1", status: "active" });
  const aB = ok(await call("POST", "/courses/cB/assignments", "tB", { title: "SECRETB work", points: 10, isPublished: true }), "B assignment", 201);
  // Work is handed in from inside its school: from Alpha the Beta assignment isn't there.
  expect((await call("POST", `/assignments/${aB.id}/submissions`, "s1", { content: "x" })).status === 404, "Beta work handed in from Alpha");
  ok(await call("POST", "/me/active-school", "s1", { schoolId: "sB" }), "s1 switches to Beta to hand in");
  const subB = ok(await call("POST", `/assignments/${aB.id}/submissions`, "s1", { content: "x" }), "B submit", 201);
  ok(await call("POST", "/me/active-school", "s1", { schoolId: "sA" }), "s1 back to Alpha");
  sql(`update submissions set grade = 3, status = 'graded', graded_at = now(), feedback = 'SECRETB feedback' where id = '${subB.id}'`);
  const day = new Date().toISOString().slice(0, 10);
  sql(`insert into attendance (course_id, student_id, session_date, status) values ('${u("cB")}', '${u("s1")}', '${day}', 'absent')`);
  sql(`insert into tuition_payments (school_id, student_id, amount_cents, currency, status, payment_method) values ('${u("sB")}', '${u("s1")}', 424242, 'usd', 'pending', 'full')`);
  const aA = ok(await call("POST", "/courses/cA/assignments", "tA", { title: "Alpha work", points: 10, isPublished: true }), "A assignment", 201);
  const subA = ok(await call("POST", `/assignments/${aA.id}/submissions`, "s1", { content: "y" }), "A submit", 201);
  sql(`update submissions set grade = 9, status = 'graded', graded_at = now() where id = '${subA.id}'`);
  const rep = ok(await call("GET", "/students/s1/progress-report", "adminA"), "admin report");
  expect(!/Beta Course|SECRETB/.test(rep ? JSON.stringify(rep) : ""), "admin's report shows the other school: " + JSON.stringify(rep).slice(0, 300));
  const prep = ok(await call("GET", "/students/s1/progress-report", "p1"), "parent report");
  expect(!/Beta Course|SECRETB/.test(JSON.stringify(prep)), "parent's report shows the other school");
  const ov = ok(await call("GET", "/parents/children/s1/overview", "p1"), "parent overview");
  const t = JSON.stringify(ov);
  expect(!/SECRETB|Beta Course|424242/.test(t) && ov.attendanceSummary.absent === 0, "parent overview shows the other school: " + t.slice(0, 300));
  expect(/Alpha work/.test(t), "control: Alpha grade still shown " + t.slice(0, 200));
  // The student's own report is the school they are working in (the header
  // names it), and the other school's once they switch there.
  const own = ok(await call("GET", "/students/me/progress-report", "s1"), "own report");
  expect(/Biology/.test(JSON.stringify(own)) && !/Beta Course|SECRETB/.test(JSON.stringify(own)), "student's own report in Alpha: " + JSON.stringify(own).slice(0, 300));
  ok(await call("POST", "/me/active-school", "s1", { schoolId: "sB" }), "s1 switches to Beta");
  const ownB = ok(await call("GET", "/students/me/progress-report", "s1"), "own report in Beta");
  expect(/Beta Course/.test(JSON.stringify(ownB)) && !/Biology/.test(JSON.stringify(ownB)), "student's own report in Beta: " + JSON.stringify(ownB).slice(0, 300));
});

// ── F11 ──────────────────────────────────────────────────────────────────────
await check("F11 held quiz scores: the student's course grade (transcript, dashboard, report, share) doesn't reveal them before release", async () => {
  const q = ok(await call("POST", "/quizzes", "tA", { course_id: "cA", title: "Held quiz", attempt_limit: 1, release_scores_immediately: false }), "quiz", 201);
  const mc = ok(await call("POST", `/quizzes/${q.id}/questions`, "tA", { type: "multiple_choice", question: "2+2?", options: [{ id: "o1", text: "3", is_correct: false }, { id: "o2", text: "4", is_correct: true }], correct_answer: "o2", points: 10, order_index: 0 }), "mc", 201);
  ok(await call("POST", `/quizzes/${q.id}/publish`, "tA"), "publish");
  const a = ok(await call("POST", `/quizzes/${q.id}/attempts`, "s1"), "start", 201);
  const sub = ok(await call("PUT", `/quizzes/${q.id}/attempts/${a.id}`, "s1", { answers: { [mc.id]: "o1" } }), "submit");
  expect(sub.score === null || sub.score === undefined, "attempt view hides the score " + JSON.stringify(sub).slice(0, 160));
  const bio = (t) => (t.courses ?? []).find((c) => c.title === "Biology");
  const tr = ok(await call("GET", "/transcript/s1", "s1"), "student transcript");
  expect((bio(tr)?.courseAverage ?? null) === null, "own transcript shows the held score: " + JSON.stringify(bio(tr)));
  const dash = ok(await call("GET", "/dashboard/student/stats", "s1"), "dashboard");
  expect(dash.averageGrade === null || dash.averageGrade === undefined, "dashboard average shows the held score: " + dash.averageGrade);
  const rep = ok(await call("GET", "/students/s1/progress-report", "s1"), "own report");
  expect(rep.summary.averageGrade === null || rep.summary.averageGrade === undefined, "own progress report shows it: " + rep.summary.averageGrade);
  const prep = ok(await call("GET", "/students/s1/progress-report", "p1"), "parent report");
  expect(prep.summary.averageGrade === null || prep.summary.averageGrade === undefined, "parent's report shows it: " + prep.summary.averageGrade);
  // Staff still see it.
  const ttr = ok(await call("GET", "/transcript/s1", "tA"), "teacher transcript");
  expect(bio(ttr)?.courseAverage === 0, "teacher sees the quiz in the grade: " + JSON.stringify(bio(ttr)));
  // Released -> it counts for the student too.
  ok(await call("PUT", `/quizzes/${q.id}`, "tA", { release_scores_immediately: true }), "release");
  const tr2 = ok(await call("GET", "/transcript/s1", "s1"), "after release");
  expect(bio(tr2)?.courseAverage === 0, "released score counts: " + JSON.stringify(bio(tr2)));
});

// ── F12 ──────────────────────────────────────────────────────────────────────
await check("F12 archived school: a restore that wins the race against the expiry purge keeps the school (and restore never 'succeeds' on a purged one)", async () => {
  const sid = u("sB");
  sql(`update schools set is_active = false, deleted_at = now() - interval '31 days' where id = '${sid}'`);
  sql(`insert into school_archive (school_id, school_data, restore_deadline) values ('${sid}', '{"name":"Beta"}', now() - interval '1 day')`);
  // A restore holds the school row while the purge starts (it read the archive list before the restore committed).
  const { spawn } = await import("node:child_process");
  const psql = (q) => spawn("psql", [...psqlArgs(), "-v", "ON_ERROR_STOP=1", "-q", "-c", q]);
  const done = (p) => new Promise((r) => { let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d)); p.on("close", (code) => r({ code, out })); });
  const restore = done(psql(`begin; update schools set deleted_at = null, is_active = true where id = '${sid}'; select pg_sleep(2); update school_archive set restored_at = now() where school_id = '${sid}'; commit;`));
  await settle(700);
  const purge = done(psql(`select public.purge_expired_school_archives()`));
  const [r1, r2] = await Promise.all([restore, purge]);
  expect(r1.code === 0, "restore tx " + r1.out);
  expect(r2.code === 0, "purge " + r2.out);
  expect(sql(`select count(*) from schools where id = '${sid}'`).trim() === "1", "the restored school was purged: " + r2.out.slice(0, 200));
  expect(sql(`select count(*) from courses where id = '${u("cB")}'`).trim() === "1", "its courses survive");
  // The other way round: the purge won -> the API restore says so instead of 'success'.
  db.profiles.push({ id: "super", role: "super_admin", school_id: null, email: "super@x.test", first_name: "Sue", last_name: "Per" });
  sql(`update schools set is_active = false, deleted_at = now() where id = '${u("sA")}'`);
  const entry = sql(`insert into school_archive (school_id, school_data, restore_deadline) values ('${u("sA")}', '{"name":"Alpha"}', now() + interval '1 day') returning id`).trim().split("\n")[0];
  sql(`select public.purge_school('${u("sA")}')`);
  const r = await call("POST", `/super-admin/archive/${entry}/restore`, "super", {});
  expect(r.status >= 400 && r.status < 500, "restore of a purged school answered " + show(r));
  expect(sql(`select restored_at is null from school_archive where id = '${entry}'`).trim() === "t", "archive entry not marked restored");
});

// ── F8 ───────────────────────────────────────────────────────────────────────
await check("F8 join a school: a platform supervisor can't turn itself into a school's student", async () => {
  db.profiles.push({ id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" });
  sql(`insert into platform_supervisor_permissions (user_id, permissions) values ('${u("sup")}', array['schools.toggle_active'])`);
  const r = await call("PUT", "/users/me/join-school", "sup", { schoolId: "sA" });
  expect(r.status === 410 || r.status === 403, "supervisor joined a school: " + show(r));
  expect(sql(`select role || ':' || coalesce(school_id::text, '-') from profiles where id = '${u("sup")}'`).trim() === "platform_supervisor:-", "profile unchanged");
  expect((await call("GET", "/users/search", "sup")).status === 403, "no school directory");
});

// ── AuthN: suspended / deleted accounts, suspended school ───────────────────
await check("authn: suspended account, suspended school and deleted account get nothing (school switcher stays open for a suspended school)", async () => {
  const probes = ["/auth/me", "/courses", "/notifications", "/search?q=Bio", "/calendar", "/transcript/s2"];
  sql(`update profiles set is_suspended = true where id = '${u("s2")}'`);
  for (const p of probes) { const r = await call("GET", p, "s2"); expect(r.status === 403, `suspended ${p}: ${r.status}`); }
  expect((await call("GET", "/me/schools", "s2")).status === 403, "suspended account lists schools");
  sql(`update schools set is_active = false where id = '${u("sB")}'`);
  for (const p of probes.slice(0, 5)) { const r = await call("GET", p, "sB1"); expect(r.status === 403, `suspended school ${p}: ${r.status}`); }
  expect((await call("GET", "/me/schools", "sB1")).status === 200, "suspended school: switcher still answers");
  sql(`select public.purge_user('${u("s3")}')`);
  for (const p of probes) { const r = await call("GET", p, "s3"); expect(r.status === 401, `deleted account ${p}: ${r.status}`); }
  expect((await call("POST", "/notes", "s3", { title: "x", content: "y" })).status === 401, "deleted account writes");
});

// ── Races / stress on the newest features ───────────────────────────────────
await check("race: 6 concurrent commits of the same 300 past grades -> 300 rows, no 5xx; a 10,000-row file commits once", async () => {
  const rows = Array.from({ length: 300 }, (_, i) => ({ studentEmail: i % 2 ? "s1@x.test" : "s2@x.test", course: `Course ${i}`, term: "Fall", schoolYear: "2024", percent: String(50 + (i % 50)) }));
  const t0 = Date.now();
  const rs = await Promise.all(Array.from({ length: 6 }, () => call("POST", "/bulk-import/prior-grades/commit", "adminA", { rows })));
  note(`6 parallel commits of 300 rows: ${rs.map((r) => r.status).join(",")} in ${Date.now() - t0} ms`);
  expect(rs.every((r) => r.status < 500), "statuses " + rs.map((r) => r.status + " " + r.text.slice(0, 80)).join(" | "));
  const n = sql(`select count(*) from prior_course_grades where school_id = '${u("sA")}'`).trim();
  expect(n === "300", "rows after concurrent re-imports: " + n);
  const big = Array.from({ length: 10000 }, (_, i) => ({ studentEmail: i % 2 ? "s1@x.test" : "s2@x.test", course: `Big ${i}`, term: "Spring", percent: "80" }));
  const t1 = Date.now();
  const c = await call("POST", "/bulk-import/prior-grades/commit", "adminA", { rows: big });
  note(`10,000-row prior-grade commit: ${c.status} in ${Date.now() - t1} ms`);
  expect(c.status < 300, "10k commit " + show(c));
  expect(sql(`select count(*) from prior_course_grades where school_id = '${u("sA")}'`).trim() === "10300", "10k rows stored once");
  const ex = await call("GET", "/prior-grades/export", "adminA");
  expect(ex.status === 200 && ex.text.split("\n").length >= 10301, "export of 10,300 rows " + ex.status + " lines " + ex.text.split("\n").length);
});

await check("race: held invitation sent twice at once, bulk role change x5 at once, attendance saved x8 at once -> one effect each", async () => {
  emails.length = 0;
  ok(await call("POST", "/bulk-import/students/commit", "adminA", { rows: [{ name: "Held Kid", email: "heldkid@x.test" }], sendInvitations: false }), "held invite");
  const inv = sql(`select id from invitations where email = 'heldkid@x.test'`).trim();
  const sends = await Promise.all([1, 2, 3].map(() => call("POST", `/invitations/${inv}/send`, "adminA", {})));
  expect(sends.every((r) => r.status < 500), "send statuses " + sends.map((r) => r.status));
  await settle(400);
  const n = emails.filter((e) => /heldkid@x\.test/.test(String(e.to))).length;
  note(`held invitation sent 3x at once: ${n} email(s)`);
  expect(sql(`select count(*) from invitations where email = 'heldkid@x.test'`).trim() === "1", "one invitation row");
  const rr = await Promise.all(Array.from({ length: 5 }, () => call("POST", "/bulk/users/role", "adminA", { ids: ["s2", "s3"], role: "staff" })));
  expect(rr.every((r) => r.status < 500), "bulk role statuses " + rr.map((r) => r.status));
  expect(sql(`select string_agg(role, ',' order by id) from profiles where id in ('${u("s2")}', '${u("s3")}')`).trim() === "staff,staff", "roles");
  expect(sql(`select count(*) from school_memberships where user_id in ('${u("s2")}', '${u("s3")}') and school_id = '${u("sA")}'`).trim() === "2", "one membership each");
  const day = new Date().toISOString().slice(0, 10);
  const saves = await Promise.all(Array.from({ length: 8 }, (_, i) => call("PUT", "/courses/cA/attendance/roll", "tA", { date: day, entries: [{ studentId: "s1", status: i % 2 ? "present" : "late" }] })));
  expect(saves.every((r) => r.status < 500), "attendance statuses " + saves.map((r) => r.status + r.text.slice(0, 60)));
  const att = sql(`select count(*) from attendance where course_id = '${u("cA")}' and student_id = '${u("s1")}'`).trim();
  expect(att === "1", "attendance rows for one student/day: " + att);
});

// ── Platform supervisor sweeps ───────────────────────────────────────────────
function fill(p, ids) {
  return p.replace(/:(\w+)/g, (_, param) => {
    if (/student_?[iI]d|userId/.test(param)) return ids.student;
    if (/schoolId/.test(param)) return ids.school;
    if (/courseId/.test(param)) return ids.course;
    if (/slug/.test(param)) return "alpha";
    if (param === "id" || /Id$/.test(param)) return ids.generic(p);
    return ids.other;
  });
}
// What a supervisor holding only the default permission may get a 2xx from.
const SUP_OK = [
  /^GET \/super-admin\/schools(\/:id)?$/, /^PATCH \/super-admin\/schools\/:id\/toggle-active$/,
  // Self-service / public routes every signed-in account has.
  /^GET \/auth\/me$/, /^GET \/me\/schools$/, /^POST \/me\/end-views$/, /^GET \/notifications(\/unread-count)?$/, /^(PUT|GET) \/users\/me\//, /^PATCH \/notifications\//, /^POST \/notifications\//, /^PUT \/notifications\//,
  /^GET \/schools(\/:slug|\/slug\/:slug|\/by-domain\/:domain)?$/, /^GET \/healthz$/, /^GET \/help/, /^GET \/sops/, /^GET \/platform-settings\/public/, /^POST \/activity-log$/, /^GET \/permissions\/my$/,
  /^POST \/transcripts\/verify$/, /^GET \/invitations\/accept\/:token$/, /^GET \/certificates\/verify/, /^GET \/school-requests\/mine$/, /^GET \/search$/, /^GET \/calendar$/, /^GET \/notes$/,
  /^GET \/chat\/(channels|unread|users)/, /^GET \/messages/, /^GET \/forum\/topics$/, /^GET \/announcements$/, /^GET \/me\/schools\/overview$/, /^GET \/admissions\/public/, /^GET \/application-form/, /^GET \/applications\/mine/, /^GET \/schools\/slug-check$/,
];
await check("supervisor sweep: a supervisor with the default permission gets no 2xx outside schools.toggle_active (+ its read)", async () => {
  db.profiles.push({ id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" });
  db.platform_supervisor_permissions = db.platform_supervisor_permissions ?? [];
  sql(`insert into platform_supervisor_permissions (user_id, permissions) values ('${u("sup")}', array['schools.toggle_active'])`);
  const a = ok(await call("POST", "/courses/cA/assignments", "tA", { title: "SECRETA", points: 10, isPublished: true }), "assignment", 201);
  const hits = [];
  const reads = [];
  let n = 0;
  for (const line of routes) {
    const [method, p] = line.split(" ");
    if (/^\/(internal|stripe\/webhook)/.test(p)) continue;
    const filled = fill(p, { student: u("s1"), school: u("sA"), course: u("cA"), generic: () => (/assignments/.test(p) ? a.id : u("cA")), other: u("cA") });
    n++;
    const r = await raw(method, filled, { token: tokenFor("sup"), body: method === "GET" ? undefined : { schoolId: u("sA"), role: "admin", permissions: ["users.change_role"], isActive: false, suspended: true } , headers: { "X-Forwarded-For": `10.200.${n % 250}.${Math.floor(n / 250)}` } });
    if (r.status >= 500 && !(r.status === 503 && /checkout-session|fee-checkout|stripe/.test(line))) hits.push(`5xx ${line} -> ${r.status} ${r.text.slice(0, 80)}`);
    // A write outside the grant is a finding; a read is one only if it returns school data (empty lists for a school-less account are fine).
    else if (r.status < 300 && method !== "GET" && !SUP_OK.some((rx) => rx.test(line))) hits.push(`${line} -> ${r.status} ${r.text.slice(0, 100)}`);
    else if (r.status < 300 && method === "GET" && !SUP_OK.some((rx) => rx.test(line))) reads.push(line);
    if (r.status < 300 && /SECRETA|"Sam"|s1@x\.test/.test(r.text) && !/super-admin\/schools/.test(p)) hits.push(`school data via ${line}: ${r.text.slice(0, 120)}`);
  }
  console.log(`supervisor sweep: ${n} routes; 2xx reads with no school data: ${reads.length}`);
  note("supervisor 2xx reads (empty, school-less): " + reads.join(", "));
  // the toggle above (PATCH toggle-active) is allowed: put the school back
  sql(`update schools set is_active = true where id = '${u("sA")}'`);
  expect(!hits.length, "supervisor reached:\n   " + hits.join("\n   "));
  const perms = sql(`select array_to_string(permissions, ',') from platform_supervisor_permissions where user_id = '${u("sup")}'`).trim();
  expect(perms === "schools.toggle_active", "permissions unchanged: " + perms);
  expect(sql(`select role from profiles where id = '${u("sup")}'`).trim() === "platform_supervisor", "role unchanged");
});

await check("supervisor: revoke / suspend / remove take effect on the very next request; can't act on staff or grant itself", async () => {
  db.profiles.push({ id: "super", role: "super_admin", school_id: null, email: "super@x.test", first_name: "Sue", last_name: "Per" });
  db.profiles.push({ id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" });
  db.profiles.push({ id: "sup2", role: "platform_supervisor", school_id: null, first_name: "Sam", last_name: "Sup2", email: "sup2@x.test" });
  sql(`insert into platform_supervisor_permissions (user_id, permissions) values ('${u("sup")}', array['users.view','users.suspend','users.change_role']), ('${u("sup2")}', array['users.view'])`);
  ok(await call("GET", "/super-admin/users", "sup"), "granted users.view");
  // never on super admin / other supervisor / itself, never to super admin
  for (const [m, p, b] of [["PATCH", "/super-admin/users/super/suspend", { suspended: true }], ["PATCH", "/super-admin/users/sup2/suspend", { suspended: true }], ["PATCH", "/super-admin/users/super/role", { role: "student" }], ["PATCH", "/super-admin/users/s1/role", { role: "super_admin" }], ["PATCH", "/super-admin/users/sup/role", { role: "admin" }], ["PATCH", "/super-admin/platform-team/sup/permissions", { permissions: ["schools.archive"] }], ["POST", "/super-admin/platform-team/invite", { email: "x@x.test" }], ["DELETE", "/super-admin/users/s1", undefined], ["POST", "/admin/impersonate/s1", {}], ["PATCH", "/users/s1/role", { role: "admin" }], ["POST", "/users/admin/reset-password", { user_id: "s1", new_password: "pwned-12345" }]]) {
    const r = await call(m, p, "sup", b);
    expect(r.status >= 400 && r.status < 500, `${m} ${p}: ${show(r)}`);
  }
  expect(sql(`select role || ':' || coalesce(is_suspended, false) from profiles where id in ('${u("super")}', '${u("sup2")}', '${u("s1")}') order by id`).split("\n").filter(Boolean).every((l) => /:false$/.test(l)), "nobody suspended");
  // revoke through the API -> 403 at once
  ok(await call("PATCH", "/super-admin/platform-team/sup/permissions", "super", { permissions: [] }), "revoke");
  expect((await call("GET", "/super-admin/users", "sup")).status === 403, "revoked");
  ok(await call("PATCH", "/super-admin/platform-team/sup/permissions", "super", { permissions: ["users.view"] }), "regrant");
  ok(await call("GET", "/super-admin/users", "sup"), "regranted");
  ok(await call("PATCH", "/super-admin/platform-team/sup/suspend", "super", { suspended: true }), "suspend");
  const s = await call("GET", "/super-admin/users", "sup");
  expect(s.status === 403 && /suspended/i.test(s.text), "suspended " + show(s));
  expect((await call("GET", "/auth/me", "sup")).status === 403, "suspended /auth/me");
  ok(await call("PATCH", "/super-admin/platform-team/sup/suspend", "super", { suspended: false }), "reinstate");
  ok(await call("DELETE", "/super-admin/platform-team/sup", "super"), "remove");
  expect((await call("GET", "/super-admin/users", "sup")).status === 403, "removed");
  // A DB-side revoke (another instance) applies within the 10 s permission cache.
  sql(`insert into platform_supervisor_permissions (user_id, permissions) values ('${u("sup2")}', array['users.view']) on conflict (user_id) do update set permissions = excluded.permissions`);
  ok(await call("GET", "/super-admin/users", "sup2"), "sup2 reads");
  sql(`update platform_supervisor_permissions set permissions = '{}' where user_id = '${u("sup2")}'`);
  const t0 = Date.now();
  let st = 200;
  while (st === 200 && Date.now() - t0 < 15000) { await settle(500); st = (await call("GET", "/super-admin/users", "sup2")).status; }
  note(`DB-side revoke (no API invalidation) took ${Date.now() - t0} ms to apply`);
  expect(st === 403 && Date.now() - t0 <= 12000, `DB-side revoke applied within the cache window (${Date.now() - t0} ms, ${st})`);
});

// ── Multi-school member sweep ────────────────────────────────────────────────
await check("multi-school sweep: a member active in Beta sees no Alpha data on any GET route (own records aside)", async () => {
  // mm: teacher in Beta (active), student in Alpha with work there.
  db.profiles.push({ id: "mm", role: "teacher", school_id: "sB", first_name: "Max", last_name: "Multi", email: "mm@x.test" });
  member("mm", "sA", "student");
  db.course_enrollments.push({ course_id: "cA", student_id: "mm", status: "active" });
  const a = ok(await call("POST", "/courses/cA/assignments", "tA", { title: "SECRETA assignment", points: 10, isPublished: true }), "assignment", 201);
  activate("mm", "sA", "student");
  await call("POST", "/me/active-school", "mm", { schoolId: "sA" });
  const sub = ok(await call("POST", `/assignments/${a.id}/submissions`, "mm", { content: "SECRETA essay" }), "submit", 201);
  const ann = ok(await call("POST", "/announcements", "adminA", { title: "SECRETA news", content: "x" }), "announcement", 201);
  const t = ok(await call("POST", "/forum/topics", "tA", { title: "SECRETA topic", content: "c" }), "topic", 201);
  const ch = ok(await call("POST", "/chat/channels", "tA", { name: "SECRETA chan", type: "private", memberIds: ["s1", "mm"] }), "chan", 201);
  ok(await call("POST", `/chat/channels/${ch.id}/messages`, "s1", { content: "SECRETA msg" }), "msg", 201);
  const back = await call("POST", "/me/active-school", "mm", { schoolId: "sB" });
  expect(back.status === 200, "switch to Beta " + show(back));
  // Public routes (the school's public page: its programs, application form, stand-alone courses and prices) are left out.
  const ids = { courses: "cA", assignments: a.id, submissions: sub.id, "forum/topics": t.id, "chat/channels": ch.id, announcements: ann.id, users: "s1", students: "s1", schools: "sA" };
  const list = routes.filter((l) => l.startsWith("GET ") && l !== "GET /schools" && !/super-admin|\/public|verify|by-domain|slug|admissions\/public|application-form|standalone-courses|accept\/|^GET \/me\/schools/.test(l));
  const leaks = [];
  const markers = /SECRETA|Biology|History|"Ada"|"Sam"|adminA@x|s1@x\.test|tA@x\.test/;
  for (const line of list) {
    const p = line.slice(4).replace(/\/([a-z-]+(?:\/[a-z-]+)?)\/:(\w+)/g, (full, seg, param) => {
      if (/student_?[iI]d|userId/.test(param)) return `/${seg}/s1`;
      if (/schoolId/.test(param)) return `/${seg}/sA`;
      if (/courseId/.test(param)) return `/${seg}/cA`;
      const key = Object.keys(ids).find((k) => seg.endsWith(k));
      return `/${seg}/${(key && ids[key]) || "00000000-0000-4000-8000-000000000777"}`;
    }).replace(/:(\w+)/g, "00000000-0000-4000-8000-000000000778");
    const r = await call("GET", p + (p.includes("?") ? "&" : "?") + "courseId=cA&course_id=cA&studentId=s1&student_id=s1&schoolId=sA", "mm");
    if (r.status < 300 && markers.test(r.text)) leaks.push(`${p}: ${r.text.match(markers)[0]} in ${r.text.slice(0, 200)}`);
  }
  console.log(`multi-school sweep: ${list.length} routes`);
  for (const l of leaks) note("multi-school (triage): " + l);
  // Intended: the person's own transcript/notes/notifications across schools.
  const real = leaks.filter((l) => !/^\/(transcript\/s1|transcripts\/|notifications|notes|calendar|users\/me|my\/|students\/s1\/(progress-report|attendance)|parents|student\/)/.test(l));
  expect(!real.length, "LEAKS:\n   " + real.join("\n   "));
});

// ── School-less accounts that still carry a role (left behind when their school was purged) ──
await check("orphan sweep: a teacher/student/staff/parent whose school was deleted sees no school's data on any GET route", async () => {
  for (const [id, role] of [["oT", "teacher"], ["oS", "student"], ["oF", "staff"], ["oP", "parent"]]) db.profiles.push({ id, role, school_id: null, first_name: "Orphan", last_name: role, email: `${id}@x.test` });
  const a = ok(await call("POST", "/courses/cA/assignments", "tA", { title: "SECRETA assignment", points: 10, isPublished: true }), "assignment", 201);
  ok(await call("POST", `/assignments/${a.id}/submissions`, "s1", { content: "SECRETA essay" }), "submit", 201);
  ok(await call("POST", "/announcements", "adminA", { title: "SECRETA news", content: "x" }), "announcement", 201);
  ok(await call("POST", "/forum/topics", "tA", { title: "SECRETA topic", content: "c" }), "topic", 201);
  // School-wide reminders to every teacher / student (no course), due soon.
  const soon = new Date(Date.now() + 2 * 86400000).toISOString();
  for (const r of ["teacher", "student", "staff", "parent"]) sql(`insert into reminders (school_id, created_by, message, send_at, target_role) values ('${u("sA")}', '${u("adminA")}', 'SECRETA reminder for ${r}s', '${soon}', '${r}')`);
  const list = routes.filter((l) => l.startsWith("GET ") && l !== "GET /schools" && !/super-admin|\/public|verify|by-domain|slug|admissions\/public|application-form|standalone-courses|accept\//.test(l));
  const leaks = [];
  const markers = /SECRETA|Biology|History|"Ada"|"Sam"|adminA@x|s1@x\.test|tA@x\.test/;
  for (const line of list) {
    const p = line.slice(4).replace(/\/:(\w+)/g, "/00000000-0000-4000-8000-000000000777");
    for (const who of ["oT", "oS", "oF", "oP"]) {
      const r = await call("GET", p, who);
      if (r.status < 300 && markers.test(r.text)) leaks.push(`${p} as ${who}: ${r.text.match(markers)[0]} in ${r.text.slice(0, 160)}`);
    }
  }
  console.log(`orphan sweep: ${list.length} routes x 4 roles`);
  expect(!leaks.length, "LEAKS:\n   " + leaks.join("\n   "));
});

process.on("exit", () => { if (notes.length) console.log("\nnotes:\n  " + notes.join("\n  ")); });
process.exit(ctx.finish() ? 1 : 0);
