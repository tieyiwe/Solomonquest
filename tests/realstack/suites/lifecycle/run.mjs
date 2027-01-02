// Identity and membership lifecycle on the REAL stack (deep sweep, Dec 2026).
//
// One account can belong to several schools (school_memberships), with a role
// in each and a member number per school. profiles.school_id / role mirror the
// school the person is working in right now. This suite follows people through
// joining, role changes, switching, removal, re-adding, deletion and school
// deletion / restore, and checks that one school never changes what the person
// is in another, that nothing stale survives a switch, and that twenty
// requests at once never make a second membership, number or owner.
//
// The cast (Alpha = sA, Beta = sB, Gamma = sC, Sigma = sS suspended, Zeta = sZ archived):
//   own     owner of Alpha and Gamma (admin in both), active in Alpha
//   adminA  a second admin of Alpha; adminB owns Beta
//   mx      admin in Alpha (active), teacher in Beta (teaches cBm)
//   ss      student in Alpha (active, in cA), staff in Beta
//   xT      teacher in Alpha (active, teaches cAx), student in Beta (in cB)
//   p1      parent in Alpha with a child (sB1) in Beta
//   tri     teacher in Gamma (active), also a member of Sigma (suspended) and Zeta (archived)
//   sup     platform supervisor with only the default permission
//   orphan  a role but no school;  susp  a suspended teacher of Alpha
//   sigOnly teacher of Sigma only (suspended);  zOnly  teacher of Zeta only (archived)
//   super   super admin
//
//   node suites/lifecycle/run.mjs [filter]
process.env.TRANSFER_CODE_KEY ??= "q8nY0m7T1pVb3fZ6cH2kL9sR4wX5aE1dG8jU0iO3yQk="; // test-only (lib/transferCode.ts)
import { spawn } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { psqlArgs } from "../../config.mjs";
import { makeCtx } from "../../realctx.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";
import { HERE as RS_HERE, tokenFor, translatePath, toDb, fromDb } from "../../harness.mjs";

const seedObject = () => {
  const s = coreSeed();
  s.schools.push(
    { id: "sC", name: "Gamma", slug: "gamma", is_active: true },
    { id: "sS", name: "Aardvark Sigma", slug: "sigma", is_active: false },
    { id: "sZ", name: "Zeta", slug: "zeta", is_active: false, deleted_at: new Date(Date.now() - 86400000).toISOString() },
  );
  s.profiles.push(
    { id: "own", role: "admin", school_id: "sA", first_name: "Olu", last_name: "Owner", email: "own@x.test" },
    { id: "adminC", role: "admin", school_id: "sC", first_name: "Cia", last_name: "Gamma", email: "adminc@x.test" },
    { id: "mx", role: "admin", school_id: "sA", first_name: "Mia", last_name: "Mixed", email: "mx@x.test" },
    { id: "ss", role: "student", school_id: "sA", first_name: "Sol", last_name: "Studentstaff", email: "ss@x.test" },
    { id: "xT", role: "teacher", school_id: "sA", first_name: "Xena", last_name: "Twoschools", email: "xt@x.test" },
    { id: "tri", role: "teacher", school_id: "sC", first_name: "Tri", last_name: "Three", email: "tri@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sue", last_name: "Pervisor", email: "sup@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sal", last_name: "Super", email: "super@x.test" },
    { id: "orphan", role: "student", school_id: null, first_name: "Orla", last_name: "Phan", email: "orphan@x.test" },
    { id: "susp", role: "teacher", school_id: "sA", first_name: "Sus", last_name: "Pended", email: "susp@x.test", is_suspended: true },
    { id: "newbie", role: null, school_id: null, first_name: "Nia", last_name: "New", email: "newbie@x.test" },
    { id: "sigOnly", role: "teacher", school_id: "sS", first_name: "Sig", last_name: "Only", email: "sigonly@x.test" },
    { id: "zOnly", role: "teacher", school_id: "sZ", first_name: "Zed", last_name: "Only", email: "zonly@x.test" },
  );
  // Sixteen single-school students of Alpha for the delete-against-join race.
  for (let i = 1; i <= 16; i++) s.profiles.push({ id: `rc${i}`, role: "student", school_id: "sA", first_name: "Race", last_name: `R${i}`, email: `rc${i}@x.test` });
  s.school_memberships = [
    { user_id: "own", school_id: "sC", role: "admin" },
    { user_id: "mx", school_id: "sB", role: "teacher" },
    { user_id: "ss", school_id: "sB", role: "staff" },
    { user_id: "xT", school_id: "sB", role: "student" },
    { user_id: "tri", school_id: "sS", role: "teacher" },
    { user_id: "tri", school_id: "sZ", role: "teacher" },
  ];
  s.courses.push(
    { id: "cBm", school_id: "sB", teacher_id: "mx", title: "Beta by Mia", is_published: true },
    { id: "cAx", school_id: "sA", teacher_id: "xT", title: "Alpha by Xena", is_published: true },
    { id: "cC", school_id: "sC", teacher_id: "tri", title: "Gamma Course", is_published: true },
  );
  s.course_enrollments.push(
    { course_id: "cA", student_id: "ss", status: "active" },
    { course_id: "cB", student_id: "xT", status: "active" },
  );
  s.parent_student_links.push({ id: "lFar", parent_id: "p1", student_id: "sB1" });
  return s;
};

const ctx = await makeCtx({
  name: "lifecycle",
  seedObject,
  afterSeed: () => ctx.sql(`
    update schools set owner_id = '${ctx.A.toU.get("own")}' where id in ('${ctx.A.toU.get("sA")}', '${ctx.A.toU.get("sC")}');
    update schools set owner_id = '${ctx.A.toU.get("adminB")}' where id = '${ctx.A.toU.get("sB")}';`),
});
const { call, check, expect, ok, show, sql, A, emails } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The role the membership row holds for `who` in `school` ("" when none). */
const mRole = (who, school) => one(`select role from school_memberships where user_id='${u(who)}' and school_id='${u(school)}'`);
const num = (who, school) => one(`select member_number from school_member_numbers where user_id='${u(who)}' and school_id='${u(school)}'`);
const profile = (who) => {
  const [school, role] = one(`select coalesce(school_id::text,''), coalesce(role,'') from profiles where id='${u(who)}'`).split("|");
  return { school: fromDb(school), role };
};
const switchTo = async (who, school) => ok(await call("POST", "/me/active-school", who, { schoolId: school }), `${who} switches to ${school}`);
/** The account's active school and role agree with its membership there (the mirror is never out of step). */
function mirrorOk(who, what) {
  const p = profile(who);
  if (!p.school) return;
  const m = mRole(who, p.school);
  expect(m === p.role, `${what}: ${who} works in ${p.school} as "${p.role}" but the membership there says "${m}"`);
}
/** Everything the database holds about a person in one school (to prove another school's action changed none of it). */
const footprint = (who, school) => one(`select json_build_object(
  'role', (select role from school_memberships where user_id='${u(who)}' and school_id='${u(school)}'),
  'number', (select member_number from school_member_numbers where user_id='${u(who)}' and school_id='${u(school)}'),
  'teaches', (select coalesce(json_agg(id order by id), '[]') from courses where school_id='${u(school)}' and teacher_id='${u(who)}'),
  'enrolled', (select coalesce(json_agg(e.course_id || ':' || e.status order by e.course_id), '[]') from course_enrollments e join courses c on c.id=e.course_id where c.school_id='${u(school)}' and e.student_id='${u(who)}'),
  'chats', (select count(*) from chat_channel_members m join chat_channels c on c.id=m.channel_id where c.school_id='${u(school)}' and m.user_id='${u(who)}'),
  'owner', (select owner_id='${u(who)}' from schools where id='${u(school)}'))`);

// A second, independent copy of the API (its own in-memory caches), like a second autoscale instance.
let base2 = null;
async function instance2() {
  if (base2) return base2;
  const mod2 = await import(pathToFileURL(process.env.APP_OUT || path.join(RS_HERE, "out/app.mjs")).href + "?instance=2");
  const server2 = mod2.app.listen(0);
  await new Promise((r) => server2.once("listening", r));
  server2.unref();
  base2 = `http://127.0.0.1:${server2.address().port}/api`;
  return base2;
}
let ipN = 0;
async function callOn(b, method, p, who, body, headers = {}) {
  const r = await fetch(b + translatePath(p), {
    method,
    headers: { Authorization: `Bearer ${tokenFor(who)}`, "Content-Type": "application/json", "X-Forwarded-For": `10.77.0.${++ipN % 250}`, ...headers },
    body: body ? JSON.stringify(toDb(body)) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = fromDb(JSON.parse(text)); } catch {}
  return { status: r.status, json, text };
}

// ── 0. A school's own reports don't depend on where its people are working ──
/** A course nobody teaches: a teacher is invited with at least one. */
const spare = (school) => one(`insert into courses (school_id, title) values ('${u(school)}', 'Waiting for a teacher') returning id`).split("\n")[0];

await check("a school's analytics, digest student list and bulk teacher assignment go by membership: people working in another of their schools right now are still this school's", async () => {
  // mx teaches "Beta by Mia" in Beta and is working in Alpha (as its admin) right now; xT is a student of Beta working in Alpha.
  const dash = ok(await call("GET", "/analytics/admin", "adminB"), "Beta's analytics");
  expect((dash.teacher_performance ?? []).some((t) => t.teacher_id === "mx"), "Beta's teacher performance leaves out mx, who teaches there: " + JSON.stringify(dash.teacher_performance));
  const act = ok(await call("GET", "/analytics/admin/teacher-activity", "adminB"), "Beta's teacher activity");
  expect(JSON.stringify(act.teachers ?? []).includes('"mx"'), "Beta's teacher activity leaves out mx: " + JSON.stringify(act.teachers).slice(0, 300));
  // Alpha's lists hold Alpha's teachers only: mx is its admin, Beta's teacher tB is not there.
  const a = ok(await call("GET", "/analytics/admin/teacher-activity", "adminA"), "Alpha's teacher activity");
  expect(!/"(mx|tB)"/.test(JSON.stringify(a.teachers ?? [])) && JSON.stringify(a.teachers).includes('"xT"'), "Alpha's teacher activity: " + JSON.stringify(a.teachers).slice(0, 300));
  // The digest's student picker and the bulk "assign a teacher" follow the same rule.
  const opts = ok(await call("GET", "/parent-digest/options", "adminB"), "Beta's digest options");
  expect((opts.students ?? []).some((x) => x.id === "xT") && !(opts.students ?? []).some((x) => x.id === "s1"), "Beta's digest students: " + JSON.stringify(opts.students));
  const bulk = ok(await call("POST", "/bulk/courses/update", "adminB", { ids: ["cB"], teacherId: "mx" }), "Beta assigns mx to a course in bulk");
  expect(one(`select teacher_id from courses where id='${u("cB")}'`) === u("mx"), "bulk assign of a teacher working elsewhere: " + JSON.stringify(bulk));
  // ... and never someone who is a teacher only in ANOTHER school, or this school's admin.
  for (const [admin, course, who] of [["adminB", "cB", "tA"], ["adminA", "cA", "mx"], ["adminA", "cA", "tB"]]) {
    const r = await call("POST", "/bulk/courses/update", admin, { ids: [course], teacherId: who });
    expect(r.status === 400 && one(`select teacher_id from courses where id='${u(course)}'`) !== u(who), `${admin} bulk-assigned ${who} to ${course}: ${show(r)}`);
  }
  ok(await call("POST", "/bulk/courses/update", "adminB", { ids: ["cB"], teacherId: "tB" }), "cB back to tB");
  // The same after mx switches to Beta: nothing changes for either school.
  await switchTo("mx", "sB");
  const act2 = ok(await call("GET", "/analytics/admin/teacher-activity", "adminB"), "Beta's teacher activity again");
  expect((act2.teachers ?? []).length === (act.teachers ?? []).length, "Beta's teacher list changed when mx switched");
  await switchTo("mx", "sA");
});

// ── 1. A role in one school never changes the role in another ───────────────
await check("role change racing a school switch: Alpha's admin changing a role never lands on the person's role in Beta", async () => {
  // ss is a student of Alpha and staff of Beta. While ss switches back and
  // forth, Alpha's admin makes them a teacher, then a student again, many
  // times. Whatever the timing, Beta's role is Beta's.
  for (let round = 0; round < 6; round++) {
    const switching = (async () => { for (let i = 0; i < 10; i++) await call("POST", "/me/active-school", "ss", { schoolId: i % 2 ? "sA" : "sB" }); })();
    const changing = (async () => { for (let i = 0; i < 10; i++) await call("PATCH", "/users/ss/role", "adminA", { role: i % 2 ? "student" : "teacher" }); })();
    await Promise.all([switching, changing]);
    expect(mRole("ss", "sB") === "staff", `round ${round}: Beta's role for ss became "${mRole("ss", "sB")}" after Alpha's admin changed their role in Alpha`);
    mirrorOk("ss", `round ${round}`);
  }
});

await check("a demotion racing a school switch stays: the person's own switch never writes their old role back", async () => {
  // mx is an admin of Alpha and a teacher of Beta. The owner demotes mx to
  // teacher in Alpha while mx is switching schools. mx must end as a teacher.
  for (let round = 0; round < 12; round++) {
    sql(`update school_memberships set role='admin' where user_id='${u("mx")}' and school_id='${u("sA")}';
         update profiles set role='admin', school_id='${u("sA")}' where id='${u("mx")}';`);
    await call("GET", "/auth/me", "mx");
    let stop = false;
    const switching = (async () => { for (let i = 0; !stop && i < 60; i++) await callOn(ctx.base, "POST", "/me/active-school", "mx", { schoolId: i % 2 ? "sA" : "sB" }); })();
    await sleep(15 + round * 7);
    const d = await callOn(ctx.base, "PATCH", "/users/mx/role", "own", { role: "teacher" });
    expect(d.status === 200, "demotion: " + show(d));
    await sleep(40);
    stop = true;
    await switching;
    await switchTo("mx", "sA");
    expect(mRole("mx", "sA") === "teacher" && profile("mx").role === "teacher", `round ${round}: mx was demoted to teacher in Alpha but is "${mRole("mx", "sA")}" (working as "${profile("mx").role}")`);
    expect(mRole("mx", "sB") === "teacher", `round ${round}: Beta's role changed to ${mRole("mx", "sB")}`);
    const admin = await call("GET", "/invitations", "mx");
    expect(admin.status === 403, `round ${round}: the demoted admin still opens an admin page: ${show(admin)}`);
  }
});

await check("demoting a teacher who is working here takes the courses they teach away, like demoting one who is working elsewhere", async () => {
  // tA teaches cA and works in Alpha. Made a student, they must not stay teacher of record.
  ok(await call("GET", "/courses/cA/students", "tA"), "tA reads the gradebook as its teacher");
  ok(await call("PATCH", "/users/tA/role", "adminA", { role: "student" }), "adminA makes tA a student");
  expect(one(`select coalesce(teacher_id::text,'') from courses where id='${u("cA")}'`) === "", "tA is still the teacher of record of cA after being made a student");
  const g = await call("GET", "/courses/cA/students", "tA");
  expect(g.status === 403 || g.status === 404, "the demoted teacher still reads the gradebook: " + show(g));
  // xT (teacher of Alpha) working in Beta: the same result (this path already did it).
  await switchTo("xT", "sB");
  ok(await call("PATCH", "/users/xT/role", "adminA", { role: "student" }), "adminA makes xT a student");
  expect(one(`select coalesce(teacher_id::text,'') from courses where id='${u("cAx")}'`) === "", "xT kept cAx");
  expect(mRole("xT", "sB") === "student" && profile("xT").school === "sB", "xT's Beta side changed");
});

// ── 2. Switching, and what survives it ──────────────────────────────────────
await check("two server instances: after a switch the new tab works at once on the other instance, and the old tab is refused there too", async () => {
  const b2 = await instance2();
  // Both instances know mx in Alpha.
  ok(await callOn(ctx.base, "GET", "/courses", "mx"), "instance 1");
  ok(await callOn(b2, "GET", "/courses", "mx"), "instance 2");
  // mx switches to Beta on instance 1; the reloaded tab's next request reaches instance 2.
  ok(await callOn(ctx.base, "POST", "/me/active-school", "mx", { schoolId: "sB" }), "switch on instance 1");
  const fresh = await callOn(b2, "GET", "/courses", "mx", undefined, { "X-SQ-School": u("sB") });
  expect(fresh.status === 200, "the tab showing Beta is refused by the other instance: " + show(fresh));
  expect(/Beta/.test(fresh.text) && !/Biology|History/.test(fresh.text), "the other instance answered with the previous school's courses: " + fresh.text.slice(0, 200));
  // A tab still showing Alpha is refused on both, and told the school the account is really in.
  for (const b of [ctx.base, b2]) {
    const stale = await callOn(b, "POST", "/invitations", "mx", { email: "stale@x.test", role: "staff" }, { "X-SQ-School": u("sA") });
    expect(stale.status === 409 && stale.json?.code === "school_changed" && stale.json?.activeSchoolId === "sB", "stale tab: " + show(stale));
  }
  expect(one(`select count(*) from invitations where email='stale@x.test'`) === "0", "the stale tab's invitation was created");
});

await check("removal from the school someone is working in moves them to a school that is open, not a suspended or deleted one", async () => {
  // tri works in Gamma and also belongs to "Aardvark Sigma" (suspended) and Zeta (archived).
  // Give tri a live school too, then remove them from Gamma.
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("tri")}', '${u("sB")}', 'student')`);
  const r = ok(await call("DELETE", "/users/tri", "adminC"), "adminC removes tri");
  expect(r.removedFromSchoolOnly === true, "removed from Gamma only: " + JSON.stringify(r));
  const p = profile("tri");
  expect(p.school === "sB" && p.role === "student", `tri should now work in Beta (open) as a student, but is in ${p.school} as ${p.role}`);
  ok(await call("GET", "/auth/me", "tri"), "tri still signs in");
  ok(await call("GET", "/courses", "tri"), "tri opens their school");
});

// ── 3. Grants and counts that follow the membership ─────────────────────────
await check("Test Mode granted by Alpha is gone when the person's Alpha membership goes with the school (they can't open sessions in Beta)", async () => {
  // tA2 is a teacher of Alpha only; Alpha's admin gives them Test Mode with admin access.
  ok(await call("PATCH", "/users/tA2/test-mode", "adminA", { enabled: true, adminAccess: true }), "adminA grants Test Mode");
  // They join Beta too (invited as a teacher), so Test Mode stops working: two schools.
  const inv = ok(await call("POST", "/invitations", "adminB", { email: "ta2@x.test", role: "teacher", courseIds: [spare("sB")] }), "adminB invites tA2", 201).invitation;
  const token = one(`select token from invitations where id='${u(inv.id)}'`);
  ok(await call("POST", `/invitations/accept/${token}`, "tA2"), "tA2 accepts");
  const multi = await call("POST", "/admin/impersonate/adminB", "tA2");
  expect(multi.status === 403, "Test Mode worked for a person in two schools: " + show(multi));
  // Alpha is deleted for good (archived, then permanently deleted by the super admin).
  ok(await call("POST", "/super-admin/schools/sA/delete", "super", { reason: "closed" }), "archive Alpha");
  const archiveId = one(`select id from school_archive where school_id='${u("sA")}'`);
  ok(await call("POST", `/super-admin/archive/${archiveId}/delete-permanently`, "super", { confirmName: "Alpha" }), "delete Alpha for good");
  expect(profile("tA2").school === "sB" && mRole("tA2", "sB") === "teacher", "tA2 now works in Beta: " + JSON.stringify(profile("tA2")));
  // Beta never granted Test Mode: tA2 must not get a real session as Beta's admin (or anyone).
  for (const target of ["adminB", "tB", "sB1"]) {
    const r = await call("POST", `/admin/impersonate/${target}`, "tA2");
    expect(r.status === 403, `tA2 opened a session as ${target} in Beta with the Test Mode Alpha granted: ${r.status} ${JSON.stringify(r.json)?.slice(0, 120)}`);
  }
  expect(one(`select test_mode_enabled::text || '/' || test_mode_admin_access::text from profiles where id='${u("tA2")}'`) === "false/false", "the flags are still on the account");
});

await check("a school whose people are working in another of their schools right now is not 'empty': quick delete and the owner's deletion request count members; ten clicks file one request", async () => {
  // Gamma: its only teacher (tri) and a student (xT, added here) both work elsewhere today; no courses yet.
  sql(`delete from courses where school_id='${u("sC")}';
       insert into school_memberships (user_id, school_id, role) values ('${u("xT")}', '${u("sC")}', 'student');
       update profiles set school_id='${u("sB")}', role='student' where id='${u("tri")}';
       insert into school_memberships (user_id, school_id, role) values ('${u("tri")}', '${u("sB")}', 'student') on conflict do nothing;
       update school_memberships set role='teacher' where user_id='${u("tri")}' and school_id='${u("sC")}';`);
  const q = await call("DELETE", "/super-admin/schools/sC/quick-delete", "super");
  expect(q.status === 400, "quick delete treated Gamma (1 teacher, 1 student, both working elsewhere) as empty and deleted it for good: " + show(q));
  expect(one(`select count(*) from schools where id='${u("sC")}'`) === "1" && mRole("tri", "sC") === "teacher" && mRole("xT", "sC") === "student", "Gamma or its memberships are gone");
  // The owner asking for deletion is told about them too.
  await switchTo("own", "sC");
  const d = await call("POST", "/schools/sC/request-deletion", "own", { reason: "closing" });
  expect(d.status === 400 && /student|teacher/i.test(d.json?.error ?? ""), "the deletion request ignored Gamma's student and teacher: " + show(d));
  expect(one(`select count(*) from school_deletion_requests where school_id='${u("sC")}'`) === "0", "a deletion request was filed");
  // With nobody left but admins, the request is filed ONCE, however often it is sent, and the platform team is told once.
  sql(`delete from school_memberships where school_id='${u("sC")}' and role <> 'admin'; update profiles set school_id=null where school_id='${u("sC")}' and role <> 'admin';`);
  const filed = await Promise.all([...Array(10)].map(() => callOn(ctx.base, "POST", "/schools/sC/request-deletion", "own", { reason: "closing" })));
  expect(filed.every((r) => r.status === 200 || r.status === 201), "requests: " + filed.map((r) => r.status).join(","));
  await sleep(500);
  expect(one(`select count(*) from school_deletion_requests where school_id='${u("sC")}' and status='pending'`) === "1", `ten clicks filed ${one(`select count(*) from school_deletion_requests where school_id='${u("sC")}' and status='pending'`)} deletion requests`);
  expect(new Set(filed.map((r) => r.json?.request_id)).size === 1, "the answers name different requests");
  expect(one(`select count(*) from notifications where type='school_deletion_requested' and user_id='${u("super")}'`) === "1", "the super admin was told " + one(`select count(*) from notifications where type='school_deletion_requested' and user_id='${u("super")}'`) + " times");
  sql(`delete from school_deletion_requests where school_id='${u("sC")}'; insert into school_memberships (user_id, school_id, role) values ('${u("xT")}', '${u("sC")}', 'student'), ('${u("tri")}', '${u("sC")}', 'teacher') on conflict do nothing;`);
  // The archive's snapshot counts them as well.
  ok(await call("POST", "/super-admin/schools/sC/delete", "super", { reason: "x" }), "archive Gamma");
  const snap = JSON.parse(one(`select stats_snapshot from school_archive where school_id='${u("sC")}'`));
  expect(snap.students === 1 && snap.teachers === 1, "archive snapshot: " + JSON.stringify(snap));
});

await check("a school request is not approved for someone who has since become platform staff (they are not demoted to a school admin)", async () => {
  // newbie asked for a school, then joined the platform team before the request was reviewed.
  sql(`insert into school_creation_requests (id, requester_id, requester_name, requester_email, suggested_school_name, status, email_verified_at)
       values ('${u("own").replace(/^.{8}/, "abcdef01")}', '${u("newbie")}', 'Nia New', 'newbie@x.test', 'Newbie Academy', 'pending', now())`);
  const reqId = u("own").replace(/^.{8}/, "abcdef01");
  ok(await call("POST", "/super-admin/platform-team/invite", "super", { email: "newbie@x.test", firstName: "Nia", lastName: "New" }), "newbie joins the platform team", 201);
  expect(profile("newbie").role === "platform_supervisor", "newbie is a supervisor");
  const r = await call("POST", `/school-requests/${reqId}/approve`, "super", {});
  expect(r.status === 409, "approving made a platform supervisor a school owner: " + show(r));
  expect(profile("newbie").role === "platform_supervisor" && !profile("newbie").school, "newbie's platform role changed: " + JSON.stringify(profile("newbie")));
  expect(one(`select count(*) from schools where name='Newbie Academy'`) === "0", "the school was created");
  expect(one(`select status from school_creation_requests where id='${reqId}'`) === "pending", "the request is no longer pending");
  const still = ok(await call("GET", "/super-admin/platform-team", "super"), "team list");
  expect(JSON.stringify(still).includes("newbie"), "newbie left the platform team");
});


// ── 4. What must always be true, whatever just happened ─────────────────────
/** Database-wide invariants of memberships, numbers, mirrors and owners. */
function invariants(what) {
  const bad = (q) => one(`select coalesce(json_agg(x), '[]') from (${q}) x`);
  let r = bad(`select m.user_id, m.school_id from school_memberships m left join school_member_numbers n on n.user_id=m.user_id and n.school_id=m.school_id where n.user_id is null`);
  expect(r === "[]", `${what}: memberships without a member number: ${fromDb(r)}`);
  r = bad(`select m.user_id, m.school_id, m.role, n.member_number from school_memberships m join school_member_numbers n on n.user_id=m.user_id and n.school_id=m.school_id
           where not exists (select 1 from school_member_roles h where h.user_id=m.user_id and h.school_id=m.school_id
             and (h.role='teacher') = (n.member_number like 'T-%') and (h.role='staff') = (n.member_number like 'S-%'))`);
  expect(r === "[]", `${what}: a number's prefix matches none of their roles in that school: ${fromDb(r)}`);
  r = bad(`select lower(regexp_replace(member_number, '^[TtSs]-', '')) k, count(*) from school_member_numbers group by 1 having count(*) > 1`);
  expect(r === "[]", `${what}: the same number twice: ${r}`);
  r = bad(`select p.id, p.school_id, p.role, m.role as membership from profiles p left join school_memberships m on m.user_id=p.id and m.school_id=p.school_id
           where p.school_id is not null and coalesce(p.role,'') not in ('super_admin','platform_supervisor') and m.role is distinct from p.role`);
  expect(r === "[]", `${what}: someone's active role differs from their membership in that school: ${fromDb(r)}`);
  r = bad(`select m.user_id from school_memberships m join profiles p on p.id=m.user_id where p.role in ('super_admin','platform_supervisor')`);
  expect(r === "[]", `${what}: platform staff with a school membership: ${fromDb(r)}`);
  r = bad(`select s.id from schools s where s.owner_id is not null and s.deleted_at is null
           and not exists (select 1 from school_memberships m where m.user_id=s.owner_id and m.school_id=s.id and m.role='admin')`);
  expect(r === "[]", `${what}: a school whose owner is not an admin of it: ${fromDb(r)}`);
}

await check("removing, demoting or managing a person in Alpha leaves everything they have in Beta exactly as it was (each person with a role in both)", async () => {
  // A chat channel in each school with the three as members, so chat membership is part of the footprint.
  sql(`insert into chat_channels (id, school_id, name, type, created_by) values
         ('${u("sA").replace(/^.{8}/, "c4a70001")}', '${u("sA")}', 'Alpha room', 'public', '${u("adminA")}'),
         ('${u("sA").replace(/^.{8}/, "c4a70002")}', '${u("sB")}', 'Beta room', 'public', '${u("adminB")}');
       insert into chat_channel_members (channel_id, user_id)
         select c.id, p.id from chat_channels c, profiles p where p.id in ('${u("mx")}', '${u("ss")}', '${u("xT")}');`);
  for (const who of ["mx", "ss", "xT"]) {
    const before = footprint(who, "sB");
    const numA = num(who, "sA");
    // Everything Alpha's owner can try on them, ending with removal.
    const view = await call("POST", `/admin/impersonate/${who}`, "own");
    expect(view.status === 403, `${who}: Alpha's owner opened a session as someone who also belongs to Beta: ${show(view)}`);
    const edit = await call("PATCH", `/users/${who}`, "own", { firstName: "Renamed", phone: "+1 555 0100" });
    expect(edit.status === 403, `${who}: Alpha's owner rewrote the profile Beta sees too: ${show(edit)}`);
    const tm = await call("PATCH", `/users/${who}/test-mode`, "own", { enabled: true, adminAccess: true });
    expect(tm.status === 409, `${who}: Test Mode granted to a person in two schools: ${show(tm)}`);
    for (const role of ["teacher", "student"]) {
      ok(await call("PATCH", `/users/${who}/role`, "own", { role }), `${who} -> ${role} in Alpha`);
      expect(footprint(who, "sB") === before, `${who}: making them a ${role} in Alpha changed Beta: ${fromDb(footprint(who, "sB"))} (was ${fromDb(before)})`);
      invariants(`${who} -> ${role}`);
    }
    // Working in Alpha when removed: they land in Beta with Beta's role. Working in Beta: nothing of theirs moves.
    if (who !== "ss") await switchTo(who, "sB");
    const del = ok(await call("DELETE", `/users/${who}`, "own"), `remove ${who} from Alpha`);
    expect(del.removedFromSchoolOnly === true, `${who}: the account was deleted instead of removed from Alpha: ${JSON.stringify(del)}`);
    expect(footprint(who, "sB") === before, `${who}: removal from Alpha changed Beta: ${fromDb(footprint(who, "sB"))} (was ${fromDb(before)})`);
    const p = profile(who);
    expect(p.school === "sB" && p.role === mRole(who, "sB"), `${who} after removal: ${JSON.stringify(p)}`);
    expect(mRole(who, "sA") === "", `${who} still has an Alpha membership`);
    expect(one(`select count(*) from courses where school_id='${u("sA")}' and teacher_id='${u(who)}'`) === "0", `${who} still teaches in Alpha`);
    expect(one(`select count(*) from course_enrollments e join courses c on c.id=e.course_id where c.school_id='${u("sA")}' and e.student_id='${u(who)}' and e.status='active'`) === "0", `${who} still enrolled in Alpha`);
    expect(one(`select count(*) from chat_channel_members m join chat_channels c on c.id=m.channel_id where c.school_id='${u("sA")}' and m.user_id='${u(who)}'`) === "0", `${who} still in Alpha's chat`);
    // Their own list: Beta only; Alpha's pages are closed; the account still signs in.
    const mine = ok(await call("GET", "/me/schools", who), "their schools");
    expect(mine.schools.length === 1 && mine.schools[0].schoolId === "sB" && mine.activeSchoolId === "sB", `${who}'s schools: ${JSON.stringify(mine).slice(0, 300)}`);
    const back = await call("POST", "/me/active-school", who, { schoolId: "sA" });
    expect(back.status === 404, `${who} switched back into Alpha after removal: ${show(back)}`);
    // Alpha kept their number (so they get it back if they return), but shows them nowhere.
    expect(num(who, "sA").replace(/^[TS]-/, "") === numA.replace(/^[TS]-/, ""), `${who}'s Alpha number was not kept: ${num(who, "sA")} (was ${numA})`);
    const list = ok(await call("GET", "/users", "own"), "Alpha's users");
    expect(!list.some((x) => x.id === who), `${who} still listed in Alpha`);
    invariants(`${who} removed`);
  }
});

await check("removed and added back: the same member number, the role given now, nothing of the other school touched", async () => {
  const numA = num("xT", "sA");
  const beforeB = footprint("xT", "sB");
  ok(await call("DELETE", "/users/xT", "adminA"), "remove xT from Alpha");
  expect(profile("xT").school === "sB", "xT works in Beta now");
  // Invited back, as staff this time.
  const inv = ok(await call("POST", "/invitations", "adminA", { email: "xt@x.test", role: "staff" }), "invite back", 201).invitation;
  const token = one(`select token from invitations where id='${u(inv.id)}'`);
  ok(await call("POST", `/invitations/accept/${token}`, "xT"), "xT accepts");
  expect(mRole("xT", "sA") === "staff" && profile("xT").school === "sA" && profile("xT").role === "staff", "xT is staff of Alpha again: " + JSON.stringify(profile("xT")));
  expect(num("xT", "sA") === "S-" + numA.replace(/^[TS]-/, ""), `the number changed: ${num("xT", "sA")} (was ${numA})`);
  expect(footprint("xT", "sB") === beforeB, "Beta changed: " + fromDb(footprint("xT", "sB")));
  expect(one(`select coalesce(teacher_id::text,'') from courses where id='${u("cAx")}'`) === "", "the course they taught came back to them by itself");
  invariants("re-added");
  const mine = ok(await call("GET", "/me/schools", "xT"), "their schools");
  const a = mine.schools.find((x) => x.schoolId === "sA"), b = mine.schools.find((x) => x.schoolId === "sB");
  expect(a?.role === "staff" && a.memberNumber === num("xT", "sA") && a.active === true && b?.role === "student" && b.memberNumber === num("xT", "sB") && b.active === false, "Your schools: " + JSON.stringify(mine.schools));
});

// ── 5. Twenty at once ───────────────────────────────────────────────────────
await check("twenty at once: accepting one invitation, switching between three schools and a role change never make a second membership, number or a mixed-up role", async () => {
  // newbie accepts the same invitation twenty times at once.
  const theirs = spare("sA");
  const inv = ok(await call("POST", "/invitations", "adminA", { email: "newbie@x.test", role: "teacher", courseIds: [theirs] }), "invite newbie", 201).invitation;
  const token = one(`select token from invitations where id='${u(inv.id)}'`);
  emails.length = 0;
  const rs = await Promise.all([...Array(20)].map(() => callOn(ctx.base, "POST", `/invitations/accept/${token}`, "newbie")));
  expect(rs.some((r) => r.status === 200) && rs.every((r) => r.status === 200 || r.status === 410), "accepts: " + rs.map((r) => r.status).join(","));
  await sleep(300);
  expect(one(`select count(*) from school_memberships where user_id='${u("newbie")}'`) === "1" && mRole("newbie", "sA") === "teacher", "newbie's memberships");
  expect(one(`select teacher_id from courses where id='${theirs}'`) === u("newbie"), "newbie's class");
  expect(one(`select count(*) from school_member_numbers where user_id='${u("newbie")}'`) === "1" && /^T-AL-\d{8}$/.test(num("newbie", "sA")), "newbie's number: " + num("newbie", "sA"));
  expect(emails.filter((e) => /newbie@x\.test/i.test(JSON.stringify(e.to ?? ""))).length <= 1, "welcome e-mails: " + emails.length);
  invariants("20 accepts");
  // Joining puts the person in the school's General chat, made on first need: ONE channel, whoever got there first.
  await sleep(600);
  const generals = () => one(`select count(*) from chat_channels where school_id='${u("sA")}' and type='public' and name='General'`);
  expect(generals() === "1", `Alpha has ${generals()} "General" chat channels after twenty joins at once`);
  // Several different people joining at the same moment (a new school's staff accepting their invitations).
  sql(`delete from chat_channels where school_id='${u("sB")}'`);
  const joiners = ["tA", "tA2", "s1", "s2", "s3", "p2", "orphan", "tri"];
  const tokens = [];
  for (const who of joiners) {
    const i2 = ok(await call("POST", "/invitations", "adminB", { email: `${who.toLowerCase()}@x.test`, role: "teacher", courseIds: [spare("sB")] }), `invite ${who}`, 201).invitation;
    tokens.push(one(`select token from invitations where id='${u(i2.id)}'`));
    sql(`update profiles set email='${who.toLowerCase()}@x.test' where id='${u(who)}'`);
  }
  const joined = await Promise.all(joiners.map((who, i) => callOn(ctx.base, "POST", `/invitations/accept/${tokens[i]}`, who)));
  expect(joined.every((r) => r.status === 200), "joins: " + joined.map((r) => r.status).join(","));
  await sleep(800);
  const gB = one(`select count(*) from chat_channels where school_id='${u("sB")}' and type='public' and name='General'`);
  expect(gB === "1", `Beta has ${gB} "General" chat channels after eight people joined at once`);
  expect(one(`select count(*) from chat_channel_members m join chat_channels c on c.id=m.channel_id where c.school_id='${u("sB")}' and c.name='General' and m.user_id in (${joiners.map((w) => `'${u(w)}'`).join(",")})`) === String(joiners.length), "not everyone who joined is in Beta's General channel");
  invariants("8 joins");

  // own (admin of Alpha and Gamma) gets a third school, then switches between the three, twenty at once, five times.
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("own")}', '${u("sB")}', 'teacher')`);
  const roleIn = { sA: "admin", sB: "teacher", sC: "admin" };
  for (let round = 0; round < 5; round++) {
    const targets = [...Array(20)].map((_, i) => ["sA", "sB", "sC"][(i + round) % 3]);
    const out = await Promise.all(targets.map((t) => callOn(ctx.base, "POST", "/me/active-school", "own", { schoolId: t })));
    out.forEach((r, i) => expect(r.status === 200 && r.json.schoolId === targets[i] && r.json.role === roleIn[targets[i]], `switch ${i} to ${targets[i]}: ${r.status} ${JSON.stringify(r.json)}`));
    const p = profile("own");
    expect(roleIn[p.school] === p.role, `round ${round}: own works in ${p.school} as ${p.role}`);
    for (const [s, r] of Object.entries(roleIn)) expect(mRole("own", s) === r, `round ${round}: own's role in ${s} became ${mRole("own", s)}`);
    const me = ok(await call("GET", "/auth/me", "own"), "auth/me");
    expect(me.schoolId === p.school && me.role === p.role, `round ${round}: /auth/me says ${me.schoolId}/${me.role}, the database ${p.school}/${p.role}`);
  }
  invariants("60 switches");

  // Twenty role changes on ss at once (teacher / staff / student), while ss switches: one role in Alpha, Beta's untouched.
  const roles = ["teacher", "staff", "student"];
  const both = await Promise.all([
    ...[...Array(20)].map((_, i) => callOn(ctx.base, "PATCH", "/users/ss/role", "adminA", { role: roles[i % 3] })),
    ...[...Array(10)].map((_, i) => callOn(ctx.base, "POST", "/me/active-school", "ss", { schoolId: i % 2 ? "sA" : "sB" })),
  ]);
  expect(both.every((r) => r.status === 200), "statuses: " + both.map((r) => r.status).join(","));
  expect(roles.includes(mRole("ss", "sA")) && mRole("ss", "sB") === "staff", `ss: ${mRole("ss", "sA")} in Alpha, ${mRole("ss", "sB")} in Beta`);
  invariants("20 role changes");
});


await check("removal racing the person's own switches: they end outside the school, working in their other one, with no failed request", async () => {
  for (let round = 0; round < 8; round++) {
    // ss back in both schools, working in Alpha or Beta in turn.
    sql(`insert into school_memberships (user_id, school_id, role) values ('${u("ss")}', '${u("sA")}', 'student') on conflict (user_id, school_id) do update set role = 'student';
         update profiles set school_id='${u(round % 2 ? "sA" : "sB")}', role='${round % 2 ? "student" : "staff"}' where id='${u("ss")}';`);
    await call("GET", "/auth/me", "ss");
    const results = await Promise.all([
      callOn(ctx.base, "DELETE", "/users/ss", "adminA"),
      ...[...Array(8)].map((_, i) => callOn(ctx.base, "POST", "/me/active-school", "ss", { schoolId: i % 2 ? "sB" : "sA" })),
    ]);
    const [del, ...switches] = results;
    expect(del.status === 200 && del.json?.removedFromSchoolOnly === true, `round ${round}: removal ${del.status} ${JSON.stringify(del.json)}`);
    // A switch into Alpha either got in before the removal (200) or found the membership gone (404); never an error.
    switches.forEach((r, i) => expect(r.status === 200 || (i % 2 === 0 && r.status === 404), `round ${round}: switch ${i} answered ${r.status} ${JSON.stringify(r.json)}`));
    await sleep(150);
    const p = profile("ss");
    expect(mRole("ss", "sA") === "" && p.school === "sB" && p.role === "staff", `round ${round}: after removal ss is in ${p.school} as ${p.role}, Alpha membership "${mRole("ss", "sA")}"`);
    const closed = await call("GET", "/courses", "ss", undefined, { "X-SQ-School": u("sA") });
    expect(closed.status === 409, `round ${round}: a tab still showing Alpha works after removal: ${show(closed)}`);
    invariants(`removal race ${round}`);
  }
});

// ── 6. Ownership moving (routes/ownership-transfer.ts; its own suite covers the rules) ──
const PW = "right-pw-123";
const readyToOwn = (...who) => sql(`update auth.users set encrypted_password = encode(sha256('${PW}'::bytea), 'hex') where id = '${u("super")}';
  update profiles p set email_verified_at = now(), email_verified_address = lower(au.email) from auth.users au where au.id = p.id and p.id in (${who.map((w) => `'${u(w)}'`).join(", ")})`);
const handOver = (school, to) => call("POST", `/schools/${school}/ownership-transfer/override`, "super", { newOwnerId: to, password: PW, reason: "lifecycle suite hand-over" });
const ownerNow = (s) => fromDb(one(`select coalesce(owner_id::text,'') from schools where id='${u(s)}'`));

await check("a school handed to someone at the moment another admin removes or demotes them, or they switch school: no error, and the owner is always an admin of the school", async () => {
  readyToOwn("mx");
  let became = 0;
  for (let round = 0; round < 12; round++) {
    // mx: admin of Alpha (working there), teacher of Beta. Beta goes to mx while Beta's admin acts on them.
    sql(`update schools set owner_id='${u("adminB")}' where id='${u("sB")}';
         insert into school_memberships (user_id, school_id, role) values ('${u("mx")}', '${u("sB")}', 'teacher') on conflict (user_id, school_id) do update set role='teacher';
         update profiles set school_id='${u("sA")}', role='admin' where id='${u("mx")}';`);
    await Promise.all(["mx", "adminB"].map((w) => call("GET", "/auth/me", w)));
    const act = round % 2 ? () => call("DELETE", "/users/mx", "adminB") : () => call("PATCH", "/users/mx/role", "adminB", { role: "student" });
    const rs = await Promise.all([handOver("sB", "mx"), act(), call("POST", "/me/active-school", "mx", { schoolId: "sB" }), act()]);
    expect(rs[0].status === 200 || rs[0].status === 400 || rs[0].status === 409, `round ${round}: the hand-over: ${show(rs[0])}`);
    if (ownerNow("sB") === "mx") became++;
    invariants(`hand-over race ${round}`);
  }
  console.log(`hand-over race: ${became} of 12 became the owner`);
  // The same, forced: the admin's check saw a teacher, the transfer lands, then the write runs.
  sql(`update schools set owner_id='${u("mx")}' where id='${u("sB")}';
       insert into school_memberships (user_id, school_id, role) values ('${u("mx")}', '${u("sB")}', 'admin') on conflict (user_id, school_id) do update set role='admin';`);
  for (const q of [`sq_remove_membership('${u("mx")}', '${u("sB")}')`, `sq_set_member_role('${u("mx")}', '${u("sB")}', 'student')`]) {
    let refused = "";
    try { sql(`select public.${q}`); } catch (e) { refused = String(e.stderr ?? e.message ?? e); }
    expect(/owns_school/.test(refused), `${q.split("(")[0]} ran on the school's owner: ${refused.slice(0, 200)}`);
  }
  invariants("the owner after late writes");
});

await check("a hand-over and the new owner's own switch into that school at the same moment wait for each other: never a deadlock", async () => {
  // The switch holds the person, then needs the school (its foreign key); the hand-over holds the school, then needs the person.
  readyToOwn("mx");
  sql(`update schools set owner_id='${u("adminB")}' where id='${u("sB")}';
       insert into school_memberships (user_id, school_id, role) values ('${u("mx")}', '${u("sB")}', 'teacher') on conflict (user_id, school_id) do update set role='teacher';
       update profiles set school_id='${u("sA")}', role='admin' where id='${u("mx")}';`);
  const psql = (q) => new Promise((done) => {
    const p = spawn("psql", [...psqlArgs(), "-At", "-v", "ON_ERROR_STOP=1"]);
    let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d)); p.on("close", () => done(out)); p.stdin.end(q);
  });
  const switching = psql(`begin; select 1 from profiles where id='${u("mx")}' for update; select pg_sleep(1.5); select sq_set_active_school('${u("mx")}', '${u("sB")}'); commit;`);
  await new Promise((r) => setTimeout(r, 500));
  const [over, switched] = await Promise.all([handOver("sB", "mx"), switching]);
  expect(!/deadlock|ERROR/.test(switched), "the switch: " + switched);
  ok(over, "the hand-over");
  expect(ownerNow("sB") === "mx" && profile("mx").school === "sB" && profile("mx").role === "admin", `owner ${ownerNow("sB")}, working in ${profile("mx").school} as ${profile("mx").role}`);
  invariants("a hand-over met by a switch");
});

await check("ownership moving to someone working in another of their schools: promoted here only, their other school and active school untouched", async () => {
  readyToOwn("mx");
  sql(`update schools set owner_id='${u("adminB")}' where id='${u("sB")}';
       insert into school_memberships (user_id, school_id, role) values ('${u("mx")}', '${u("sB")}', 'teacher') on conflict (user_id, school_id) do update set role='teacher';
       update profiles set school_id='${u("sA")}', role='admin' where id='${u("mx")}';`);
  const beforeA = footprint("mx", "sA");
  ok(await handOver("sB", "mx"), "Beta handed to mx");
  expect(ownerNow("sB") === "mx", "owner: " + ownerNow("sB"));
  expect(mRole("mx", "sB") === "admin" && /^BE-\d{8}$/.test(num("mx", "sB")), `mx in Beta: ${mRole("mx", "sB")} ${num("mx", "sB")}`);
  expect(footprint("mx", "sA") === beforeA && profile("mx").school === "sA" && profile("mx").role === "admin", "mx's Alpha side or active school changed");
  expect(mRole("adminB", "sB") === "admin", "the former owner lost their admin role");
  invariants("transfer to someone elsewhere");
});


// ── 7. Joining by invitation, as every kind of person ───────────────────────
await check("invitations accepted by every kind of person: the role is added in the invited school, nothing of another school changes, an owner and an admin stay what they were; platform staff and suspended accounts are refused", async () => {
  const EMAIL = { own: "own@x.test", mx: "mx@x.test", ss: "ss@x.test", xT: "xt@x.test", p1: "p1@x.test", tA: "ta@x.test", s1: "s1@x.test", orphan: "orphan@x.test", susp: "susp@x.test", sup: "sup@x.test", super: "super@x.test", newbie: "newbie@x.test", adminB: "adminb@x.test", tri: "tri@x.test", sigOnly: "sigonly@x.test", zOnly: "zonly@x.test" };
  sql(`insert into programs (id, school_id, name) values ('${u("sA").replace(/^.{8}/, "9109a001")}', '${u("sA")}', 'Alpha program'), ('${u("sA").replace(/^.{8}/, "9109b001")}', '${u("sB")}', 'Beta program')`);
  const prog = { sA: u("sA").replace(/^.{8}/, "9109a001"), sB: u("sA").replace(/^.{8}/, "9109b001") };
  const invite = async (admin, school, who, role) => {
    const body = { email: EMAIL[who], role, ...(role === "student" ? { programId: prog[school] } : {}), ...(role === "parent" ? { studentId: school === "sA" ? "s2" : "sB1" } : {}), ...(role === "teacher" ? { courseIds: [spare(school)] } : {}) };
    const inv = ok(await call("POST", "/invitations", admin, body), `${admin} invites ${who} as ${role}`, 201).invitation;
    return one(`select token from invitations where id='${u(inv.id)}'`);
  };
  const others = (who, school) => one(`select coalesce(json_agg(school_id || ':' || role order by school_id), '[]') from school_memberships where user_id='${u(who)}' and school_id <> '${u(school)}'`);
  const held = (who, school) => one(`select coalesce(string_agg(role, ',' order by role), '') from school_member_roles where user_id='${u(who)}' and school_id='${u(school)}'`).split(",").filter(Boolean);
  const cases = [
    // [who, inviting admin, school, role, expected status, what must hold]
    ["super", "adminB", "sB", "teacher", 409], ["sup", "adminB", "sB", "teacher", 409], // platform staff never join a school
    ["susp", "adminB", "sB", "teacher", 403], // a suspended account can do nothing
    ["own", "adminA", "sA", "teacher", 200], ["own", "adminA", "sA", "student", 200], // the owner teaches or studies too, and stays the owner and an admin
    ["mx", "adminA", "sA", "staff", 200], // and so does any admin of that school
    ["adminB", "adminA", "sA", "student", 200], // another school's owner joins Alpha as a student, and stays Beta's owner and admin
    ["mx", "adminB", "sB", "staff", 200], // a teacher of Beta made staff there by Beta: Alpha's admin role untouched
    ["ss", "adminB", "sB", "teacher", 200], ["xT", "adminB", "sB", "staff", 200],
    ["p1", "adminB", "sB", "parent", 200], // a parent of Alpha becomes a parent in Beta too
    ["tA", "adminB", "sB", "student", 200], ["s1", "adminB", "sB", "teacher", 200],
    ["orphan", "adminB", "sB", "student", 200], ["newbie", "adminB", "sB", "staff", 200],
    ["tri", "adminB", "sB", "teacher", 200], // working in Gamma, also in a suspended and an archived school
    // Their only school is suspended, or deleted (archived): they can still take up another school's invitation.
    ["sigOnly", "adminB", "sB", "teacher", 200], ["zOnly", "adminB", "sB", "staff", 200],
  ];
  for (const [who, admin, school, role, want] of cases) {
    const token = await invite(admin, school, who, role);
    const beforeOthers = others(who, school);
    const beforeHere = mRole(who, school);
    const heldHere = held(who, school);
    const beforeProfile = profile(who);
    const r = await call("POST", `/invitations/accept/${token}`, who);
    expect(r.status === want, `${who} accepting a ${role} invitation to ${school}: expected ${want}, got ${show(r)}`);
    expect(others(who, school) === beforeOthers, `${who}: accepting an invitation to ${school} changed their other schools: ${fromDb(others(who, school))} (was ${fromDb(beforeOthers)})`);
    if (want === 200) {
      expect(mRole(who, school) === role && profile(who).school === school && profile(who).role === role, `${who} should now be a ${role} of ${school}: ${mRole(who, school)} ${JSON.stringify(profile(who))}`);
      const wanted = [...new Set([...heldHere, role])].sort().join();
      expect(held(who, school).join() === wanted, `${who} should hold ${wanted} in ${school}: ${held(who, school)}`);
      const again = await call("POST", `/invitations/accept/${token}`, who);
      // Pressed again (the first answer was lost on the way): they are told they are in, and nothing changes.
      const now = JSON.stringify(profile(who));
      expect(again.status === 200 && again.json.role === role, `${who} pressed Accept again: ${show(again)}`);
      expect(mRole(who, school) === role && others(who, school) === beforeOthers && JSON.stringify(profile(who)) === now, `${who}: pressing Accept again changed something`);
      const other = await call("POST", `/invitations/accept/${token}`, who === "s2" ? "s1" : "s2");
      expect(other.status === 410 || other.status === 403, `someone else used ${who}'s invitation: ${show(other)}`);
    } else {
      expect(mRole(who, school) === beforeHere && JSON.stringify(profile(who)) === JSON.stringify(beforeProfile), `${who} was refused but something changed: ${mRole(who, school)} ${JSON.stringify(profile(who))}`);
    }
    if (heldHere.includes("admin")) ok(await call("POST", "/me/active-role", who, { schoolId: u(school), role: "admin" }), `${who} back to being an admin`);
    invariants(`${who} / ${role}`);
    if (who === "adminB") await switchTo("adminB", "sB"); // back to work in Beta
  }
  // The two who came from a closed school work in Beta now; the closed school is still theirs if it reopens.
  for (const who of ["sigOnly", "zOnly"]) ok(await call("GET", "/courses", who), `${who} works in Beta`);
  expect(mRole("sigOnly", "sS") === "teacher" && mRole("zOnly", "sZ") === "teacher", "their closed school's membership was dropped");
  // Still the owners they were.
  expect(one(`select count(*) from schools where owner_id='${u("adminB")}' and id='${u("sB")}'`) === "1" && mRole("adminB", "sB") === "admin", "adminB is no longer Beta's owner and admin");
  // Someone else's invitation can't be used, whoever tries.
  const t2 = await invite("adminA", "sA", "newbie", "teacher");
  for (const thief of ["s1", "tB", "adminB", "orphan", "mx"]) {
    const r = await call("POST", `/invitations/accept/${t2}`, thief);
    expect(r.status === 403, `${thief} used newbie's invitation: ${show(r)}`);
  }
});

await check("a teacher who accepts a student or parent invitation to their own school is that as well, keeps teaching, and sees the roster only as the teacher", async () => {
  sql(`insert into programs (id, school_id, name) values ('${u("sA").replace(/^.{8}/, "9109a001")}', '${u("sA")}', 'Alpha program')`);
  const inv = ok(await call("POST", "/invitations", "adminA", { email: "ta@x.test", role: "student", programId: u("sA").replace(/^.{8}/, "9109a001") }), "adminA invites tA as a student", 201).invitation;
  ok(await call("POST", `/invitations/accept/${one(`select token from invitations where id='${u(inv.id)}'`)}`, "tA"), "tA accepts");
  expect(mRole("tA", "sA") === "student", "tA is a student of Alpha now");
  expect(one(`select coalesce(teacher_id::text,'') from courses where id='${u("cA")}'`) === u("tA"), "tA, now a student too, lost their course");
  const g = await call("GET", "/courses/cA/students", "tA");
  expect(g.status === 403 || g.status === 404, "tA reads the roster while using the student role: " + show(g));
  ok(await call("POST", "/me/active-role", "tA", { schoolId: u("sA"), role: "teacher" }), "back to teacher");
  ok(await call("GET", "/courses/cA/students", "tA"), "the roster, as its teacher");
  // xT (teacher of Alpha, working in Beta) invited as a parent of s2.
  await switchTo("xT", "sB");
  const inv2 = ok(await call("POST", "/invitations", "adminA", { email: "xt@x.test", role: "parent", studentId: "s2" }), "adminA invites xT as a parent", 201).invitation;
  ok(await call("POST", `/invitations/accept/${one(`select token from invitations where id='${u(inv2.id)}'`)}`, "xT"), "xT accepts");
  expect(mRole("xT", "sA") === "parent" && one(`select coalesce(teacher_id::text,'') from courses where id='${u("cAx")}'`) === u("xT"), "xT, now a parent too, lost cAx");
  expect(mRole("xT", "sB") === "student", "xT's Beta role changed");
});


// ── 8. Deleting accounts and schools ────────────────────────────────────────
await check("deleting an account: a school's admin never deletes someone another school relies on; the super admin can, and the other school is left clean", async () => {
  // Single-school people of Alpha: gone for good.
  ok(await call("DELETE", "/users/s3", "adminA"), "adminA deletes s3");
  expect(one(`select count(*) from profiles where id='${u("s3")}'`) === "0", "s3 still exists");
  // People who also belong to Beta (working here or there), an archived or a suspended school: removed from this school only.
  await switchTo("xT", "sB");
  for (const [who, admin, school] of [["mx", "own", "sA"], ["ss", "adminA", "sA"], ["xT", "adminA", "sA"], ["tri", "adminC", "sC"]]) {
    if (who === "mx") ok(await call("PATCH", "/users/mx/role", "own", { role: "teacher" }), "mx made a teacher first (admins can't be deleted)");
    const r = ok(await call("DELETE", `/users/${who}`, admin), `${admin} deletes ${who}`);
    expect(r.removedFromSchoolOnly === true && one(`select count(*) from profiles where id='${u(who)}'`) === "1", `${who}'s account was deleted by ${school}'s admin: ${JSON.stringify(r)}`);
    expect(mRole(who, school) === "", `${who} is still a member of ${school}`);
  }
  expect(mRole("mx", "sB") === "teacher" && mRole("ss", "sB") === "staff" && mRole("xT", "sB") === "student" && mRole("tri", "sS") === "teacher" && mRole("tri", "sZ") === "teacher", "another school's membership was touched");
  // Another school's people, platform staff, the owner, themselves: refused.
  for (const [admin, target, want] of [["adminA", "tB", 404], ["adminA", "adminB", 404], ["adminA", "super", 404], ["adminA", "sup", 404], ["adminA", "orphan", 404], ["adminA", "own", 403], ["adminA", "adminA", 400], ["tA", "s1", 403], ["sup", "s1", 403], ["orphan", "s1", 403]]) {
    const r = await call("DELETE", `/users/${target}`, admin);
    expect(r.status === want, `${admin} deleting ${target}: expected ${want}, got ${show(r)}`);
    expect(one(`select count(*) from profiles where id='${u(target)}'`) === "1", `${target} was deleted by ${admin}`);
  }
  invariants("school admin deletes");
  // The super admin deletes mx (now only a teacher of Beta, teaching cBm): Beta keeps the course, without a teacher.
  ok(await call("DELETE", "/super-admin/users/mx", "super"), "super deletes mx");
  expect(one(`select count(*) from profiles where id='${u("mx")}'`) === "0" && one(`select count(*) from school_memberships where user_id='${u("mx")}'`) === "0" && one(`select count(*) from school_member_numbers where user_id='${u("mx")}'`) === "0", "mx left rows behind");
  expect(one(`select coalesce(teacher_id::text,'none') from courses where id='${u("cBm")}'`) === "none", "Beta's course lost or kept a deleted teacher");
  // The owner of two schools is not deleted while they own them, and both are named.
  const o = await call("DELETE", "/super-admin/users/own", "super");
  expect(o.status === 409 && o.json?.code === "owns_school" && o.json.schools.length === 2, "deleting the owner of two schools: " + show(o));
  invariants("super deletes");
});

await check("a school is deleted, restored, then deleted for good: people who also belong to another school keep it, land in it, and get the deleted school back exactly as it was on restore", async () => {
  // ss works in Beta when it is deleted; mx works in Alpha.
  await switchTo("ss", "sB");
  const before = Object.fromEntries(["mx", "ss", "xT", "adminB", "tB"].map((w) => [w, footprint(w, "sB")]));
  const alpha = Object.fromEntries(["mx", "ss", "xT"].map((w) => [w, footprint(w, "sA")]));
  ok(await call("POST", "/super-admin/schools/sB/delete", "super", { reason: "closing" }), "archive Beta");
  // Their schools list no longer offers Beta; nobody can switch into it.
  for (const who of ["mx", "ss", "xT"]) {
    const mine = ok(await call("GET", "/me/schools", who), `${who}'s schools`);
    expect(mine.schools.length === 1 && mine.schools[0].schoolId === "sA", `${who} is still offered the deleted school: ${JSON.stringify(mine.schools)}`);
    const sw = await call("POST", "/me/active-school", who, { schoolId: "sB" });
    expect(sw.status === 404, `${who} switched into a deleted school: ${show(sw)}`);
  }
  // ss was working there: locked out of it, but can move to Alpha and work.
  const locked = await call("GET", "/courses", "ss");
  expect(locked.status === 403, "ss still works in the deleted school: " + show(locked));
  await switchTo("ss", "sA");
  ok(await call("GET", "/courses", "ss"), "ss works in Alpha");
  // Beta's own admin (only school) is locked out.
  expect((await call("GET", "/users", "adminB")).status === 403, "adminB still runs the deleted school");
  // Nothing of theirs in Alpha moved.
  for (const who of ["mx", "ss", "xT"]) expect(footprint(who, "sA") === alpha[who], `${who}'s Alpha side changed when Beta was deleted`);

  // Restore: everything of Beta is back exactly, and they can switch into it again.
  const archiveId = one(`select id from school_archive where school_id='${u("sB")}'`);
  ok(await call("POST", `/super-admin/archive/${archiveId}/restore`, "super"), "restore Beta");
  for (const who of Object.keys(before)) expect(footprint(who, "sB") === before[who], `${who} in Beta after restore: ${fromDb(footprint(who, "sB"))} (was ${fromDb(before[who])})`);
  const back = ok(await call("POST", "/me/active-school", "mx", { schoolId: "sB" }), "mx switches into restored Beta");
  expect(back.role === "teacher", "mx's role in Beta after restore: " + JSON.stringify(back));
  ok(await call("GET", "/users", "adminB"), "adminB runs Beta again");
  invariants("restored");

  // Deleted again, and for good. mx is working in Beta at that moment.
  ok(await call("POST", "/super-admin/schools/sB/delete", "super", { reason: "closing" }), "archive Beta again");
  const archive2 = one(`select id from school_archive where school_id='${u("sB")}' and restored_at is null`);
  ok(await call("POST", `/super-admin/archive/${archive2}/delete-permanently`, "super", { confirmName: "Beta" }), "delete Beta for good");
  expect(one(`select count(*) from school_memberships where school_id='${u("sB")}'`) === "0" && one(`select count(*) from school_member_numbers where school_id='${u("sB")}'`) === "0", "Beta's memberships or numbers were left behind");
  const p = profile("mx");
  expect(p.school === "sA" && p.role === "admin", "mx, who was working in Beta, should be back in Alpha as its admin: " + JSON.stringify(p));
  ok(await call("GET", "/invitations", "mx"), "mx runs Alpha");
  for (const who of ["mx", "ss", "xT"]) expect(footprint(who, "sA") === alpha[who], `${who}'s Alpha side changed when Beta was deleted for good: ${fromDb(footprint(who, "sA"))}`);
  // Beta's own people have an account with no school: every school page is closed to them.
  const b = profile("adminB");
  expect(!b.school, "adminB still has a school: " + JSON.stringify(b));
  for (const pth of ["/users", "/invitations", "/courses", "/applications"]) {
    const r = await call("GET", pth, "adminB");
    expect(r.status >= 400 || (Array.isArray(r.json) && r.json.length === 0), `adminB (no school left) reads ${pth}: ${show(r)}`);
  }
  expect(ok(await call("GET", "/me/schools", "adminB"), "adminB's schools").schools.length === 0, "adminB is offered a school");
  invariants("purged");
});


await check("a platform decision about a school reaches all its admins, also the owner working in another of their schools that day", async () => {
  // own (owner of Alpha and Gamma) works in Gamma today; mx (admin of Alpha) works in Beta.
  await switchTo("own", "sC");
  await switchTo("mx", "sB");
  sql(`update schools set custom_domain='learn.alpha.test', custom_domain_status='requested' where id='${u("sA")}'`);
  ok(await call("POST", "/super-admin/schools/sA/custom-domain/approve", "super", {}), "super approves Alpha's domain");
  await sleep(500);
  const got = sql(`select user_id || ':' || coalesce(school_id::text,'none') from notifications where type='domain_approved'`).trim().split("\n").filter(Boolean).map(fromDb).sort();
  expect(got.join() === ["adminA:sA", "mx:sA", "own:sA"].join(), `told: ${got.join(", ") || "nobody"} (expected Alpha's three admins, each with Alpha on the notice)`);
});

// ── 9. The awkward accounts on the routes that list and switch schools ──────
await check("the switch, 'Your schools', the overview and locate: only the person's own open schools, with their role and number there; nothing for platform staff, a suspended account or an account without a school", async () => {
  // own: owner of Alpha and Gamma. A third membership in a suspended school and one in an archived school are added.
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("own")}', '${u("sS")}', 'admin'), ('${u("own")}', '${u("sZ")}', 'admin')`);
  const mine = ok(await call("GET", "/me/schools", "own"), "own's schools");
  const by = Object.fromEntries(mine.schools.map((x) => [x.schoolId, x]));
  expect(Object.keys(by).sort().join() === "sA,sC,sS", "own's list (the archived school must not be offered): " + Object.keys(by).join());
  expect(by.sA.active && by.sA.isOwner && by.sA.role === "admin" && by.sA.memberNumber === num("own", "sA"), "Alpha row: " + JSON.stringify(by.sA));
  expect(!by.sC.active && by.sC.isOwner && by.sC.memberNumber === num("own", "sC") && by.sC.memberNumber !== by.sA.memberNumber, "Gamma row: " + JSON.stringify(by.sC));
  expect(by.sS.suspended === true && by.sS.isOwner === false, "Sigma row: " + JSON.stringify(by.sS));
  expect(mine.adminSchoolCount === 3 && mine.canViewOverview === true, "counts: " + JSON.stringify({ n: mine.adminSchoolCount, o: mine.canViewOverview }));
  // No other person's number, e-mail or id rides along.
  const text = JSON.stringify(mine);
  for (const other of ["adminA", "mx", "tA", "adminB"]) expect(!text.includes(u(other)) && !text.includes(num(other, "sA") || "~none~"), `own's list mentions ${other}`);
  // Switching: into Gamma yes; a suspended, an archived, someone else's, a made-up school no.
  for (const [school, want] of [["sC", 200], ["sS", 403], ["sZ", 404], ["sB", 404], ["not-a-school", 404], ["", 400]]) {
    const r = await call("POST", "/me/active-school", "own", { schoolId: school });
    expect(r.status === want, `own switching to "${school}": expected ${want}, got ${show(r)}`);
  }
  expect(profile("own").school === "sC", "own should be working in Gamma: " + JSON.stringify(profile("own")));
  // A role lowered in Gamma while own works in Alpha is what the next switch gives (never the role remembered from before).
  await switchTo("own", "sA");
  sql(`update schools set owner_id='${u("adminC")}' where id='${u("sC")}'`);
  ok(await call("PATCH", "/users/own/role", "adminC", { role: "teacher" }), "Gamma's new owner makes own a teacher there");
  const sw = ok(await call("POST", "/me/active-school", "own", { schoolId: "sC" }), "own switches to Gamma");
  expect(sw.role === "teacher" && sw.home === "/dashboard/teacher", "switch answer: " + JSON.stringify(sw));
  expect((await call("GET", "/invitations", "own")).status === 403, "own, now a teacher in Gamma, opens Gamma's admin pages");
  const after = ok(await call("GET", "/me/schools", "own"), "own's schools again");
  const g = after.schools.find((x) => x.schoolId === "sC");
  expect(g.role === "teacher" && g.isOwner === false && /^T-GA-\d{8}$/.test(g.memberNumber) && after.adminSchoolCount === 2, "Gamma row after the role change: " + JSON.stringify(g));
  expect(mRole("own", "sA") === "admin", "Alpha's role changed");
  invariants("own's schools");

  // The awkward accounts.
  const none = (r) => r.status === 200 && r.json.schools.length === 0 && r.json.activeSchoolId === null;
  for (const who of ["sup", "super", "orphan", "newbie"]) {
    expect(none(await call("GET", "/me/schools", who)), `${who}'s schools: ${show(await call("GET", "/me/schools", who))}`);
    for (const school of ["sA", "sB", "sS", "sZ"]) {
      const r = await call("POST", "/me/active-school", who, { schoolId: school });
      expect(r.status === 403 || r.status === 404, `${who} switched into ${school}: ${show(r)}`);
    }
    expect((await call("GET", "/me/schools/overview", who)).status === 403, `${who} opened the overview`);
    expect((await call("GET", `/me/schools/locate?id=${u("cA")}`, who)).status === 404, `${who} located a course`);
    expect(!profile(who).school, `${who} got a school: ${JSON.stringify(profile(who))}`);
  }
  for (const [m, pth, b] of [["GET", "/me/schools"], ["POST", "/me/active-school", { schoolId: "sA" }], ["GET", "/me/schools/overview"], ["GET", "/auth/me"]]) {
    const r = await call(m, pth, "susp", b);
    expect(r.status === 403, `the suspended account reached ${m} ${pth}: ${show(r)}`);
  }
  // No token, a forged token.
  expect((await call("POST", "/me/active-school", null, { schoolId: "sA" })).status === 401, "no token");
  const forged = await fetch(ctx.base + "/me/active-school", { method: "POST", headers: { Authorization: "Bearer " + tokenFor("own").replace(/.$/, "x"), "Content-Type": "application/json" }, body: JSON.stringify({ schoolId: u("sA") }) });
  expect(forged.status === 401, "forged token: " + forged.status);
  // locate names only the caller's OTHER open schools: mx (Alpha / Beta) asking about each school's course.
  await switchTo("mx", "sA");
  const loc = ok(await call("GET", `/me/schools/locate?id=${u("cBm")}`, "mx"), "mx locates Beta's course from Alpha");
  expect(loc.schoolId === "sB" && loc.role === "teacher", "locate: " + JSON.stringify(loc));
  for (const id of ["cA", "cC"]) expect((await call("GET", `/me/schools/locate?id=${u(id)}`, "mx")).status === 404, `mx located ${id} (the active school's, or a school they don't belong to)`);
});

await check("the database functions behind memberships are closed to the browser (no rpc for signed-in users or visitors)", async () => {
  // What the browser roles may execute in the public schema: the read helpers the row rules use, nothing else.
  const open = sql(`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.prorettype <> 'trigger'::regtype
      and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute')) order by 1`).trim().split("\n").filter(Boolean);
  // sq_chat_not_cleared: read by the chat_messages policy; it only answers about the caller.
  const allowed = ["can_view_chat_message", "sq_chat_not_cleared", "can_view_forum_topic", "chat_typing_channel_id", "current_user_role", "current_user_school_id", "is_channel_member",
    // Yes/no about the caller themselves: the role switches (role-permission-rls.sql) and what they may upload (storage-buckets.sql).
    "role_feature_on", "sq_storage_can_manage_course", "sq_storage_can_manage_school", "sq_storage_change_allowed",
    // Yes/no about the caller's own sign-in: is it a view that ended (view-as-standing.sql).
    "sq_sign_in_open"];
  const extra = open.filter((f) => !allowed.includes(f));
  expect(extra.length === 0, "functions the browser can call: " + extra.join(", "));
  // And really called, with the right arguments, as a student and as a visitor: refused, nothing changed.
  const rest = async (fn, key, body) => {
    const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return r.status;
  };
  const { ANON_KEY } = await import("../../keys.mjs");
  for (const key of [tokenFor("s1"), ANON_KEY]) {
    for (const [fn, body] of [
      ["sq_set_member_role", { p_user: u("s1"), p_school: u("sA"), p_role: "admin" }],
      ["sq_set_active_school", { p_user: u("s1"), p_school: u("sB") }],
      ["sq_assign_member_number", { p_user_id: u("s1"), p_school_id: u("sB"), p_role: "admin" }],
      ["purge_user", { p_user: u("s2") }],
    ]) {
      const st = await rest(fn, key, body);
      expect(st === 401 || st === 403 || st === 404, `${fn} answered ${st} to the browser`);
    }
  }
  expect(mRole("s1", "sA") === "student" && profile("s1").school === "sA" && num("s1", "sB") === "" && one(`select count(*) from profiles where id='${u("s2")}'`) === "1", "something changed");
});

await check("an account with a school but no role is not made that school's admin by signing in (only the school's owner is)", async () => {
  // A half-written account: a school on the profile, no role (no membership).
  sql(`update profiles set school_id='${u("sA")}' where id='${u("newbie")}'`);
  const me = await call("GET", "/auth/me", "newbie");
  expect(me.status === 200, "auth/me: " + show(me));
  expect(profile("newbie").role !== "admin" && mRole("newbie", "sA") !== "admin", `signing in made a role-less account an admin of Alpha: ${JSON.stringify(profile("newbie"))}`);
  expect((await call("GET", "/users", "newbie")).status === 403, "newbie reads Alpha's users");
  // The school's real owner without a role (older data) is still repaired.
  sql(`delete from school_memberships where user_id='${u("adminB")}'; update profiles set role=null where id='${u("adminB")}';`);
  const owner = ok(await call("GET", "/auth/me", "adminB"), "the owner signs in");
  expect(owner.role === "admin" && mRole("adminB", "sB") === "admin", "the owner of Beta was not repaired: " + JSON.stringify(owner).slice(0, 200));
});


// ── 10. Activity follows the school the person is working in ────────────────
await check("a person who works in two schools on the same day is counted as active in both, with their role there, also while they are in the other one", async () => {
  const mod = await import(process.env.APP_OUT || path.join(RS_HERE, "out/app.mjs"));
  mod.__resetActivityThrottle();
  const rows = () => sql(`select school_id || ':' || coalesce(role,'') from user_activity_days where user_id='${u("xT")}' order by 1`).trim().split("\n").filter(Boolean).map(fromDb).sort();
  // xT teaches at Alpha in the morning...
  ok(await call("GET", "/courses", "xT"), "xT works in Alpha");
  await sleep(300);
  expect(rows().join() === "sA:teacher", "after working in Alpha: " + rows().join());
  // ...and studies at Beta in the afternoon.
  await switchTo("xT", "sB");
  ok(await call("GET", "/courses", "xT"), "xT works in Beta");
  await sleep(300);
  expect(rows().join() === "sA:teacher,sB:student", `xT worked in both schools today, the activity table says: ${rows().join() || "nothing"}`);
  // Each school's Activity page counts them, with the role they have THERE (xT is in Beta right now).
  for (const [admin, school, role] of [["adminA", "sA", "teacher"], ["adminB", "sB", "student"]]) {
    const a = ok(await call("GET", "/admin/activity?range=day", admin), `${school}'s activity`);
    const period = a.period ?? a;
    const text = JSON.stringify(a);
    const person = (period.active?.people ?? []).find((x) => x.id === "xT");
    expect(person && person.role === role, `${school}: xT should be listed as a ${role}: ${JSON.stringify(person ?? null)} ${text.slice(0, 300)}`);
    expect((period.active?.byRole?.[role] ?? 0) >= 1, `${school}: active ${role}s today: ${JSON.stringify(period.active?.byRole)}`);
  }
  // Someone of another school is never listed, and the two schools' lists don't mix.
  const a = ok(await call("GET", "/admin/activity?range=day", "adminA"), "Alpha again");
  expect(!JSON.stringify(a).includes('"adminB"'), "Alpha's activity lists Beta's admin");
});

await check("a school's admin deleting a single-school person at the moment another school takes them in never deletes the account the other school now relies on", async () => {
  // rcN is a student of Alpha only. Beta invites them as a teacher; they accept
  // at the very moment Alpha's admin deletes them. Whoever wins, an account
  // that Beta has just taken in is not purged: it is removed from Alpha only.
  let purgedAfterJoin = 0, kept = 0, purged = 0;
  for (let i = 1; i <= 16; i++) {
    const who = `rc${i}`;
    const inv = ok(await call("POST", "/invitations", "adminB", { email: `${who}@x.test`, role: "teacher", courseIds: [spare("sB")] }), `invite ${who}`, 201).invitation;
    const token = one(`select token from invitations where id='${u(inv.id)}'`);
    const [acc, del] = await Promise.all([
      callOn(ctx.base, "POST", `/invitations/accept/${token}`, who),
      sleep(i % 8).then(() => callOn(ctx.base, "DELETE", `/users/${who}`, "adminA", { confirmPayments: true })),
    ]);
    expect(del.status === 200 || del.status === 409, `delete ${who}: ${del.status} ${del.text}`);
    const exists = one(`select count(*) from profiles where id='${u(who)}'`) === "1";
    if (acc.status === 200 && !exists) purgedAfterJoin++;
    if (exists) {
      kept++;
      // Joined Beta: a teacher there, whatever Alpha did.
      if (acc.status === 200) expect(mRole(who, "sB") === "teacher", `${who} joined Beta but is "${mRole(who, "sB")}" there`);
    } else purged++;
    expect(one(`select count(*) from school_memberships m where m.user_id='${u(who)}' and not exists (select 1 from profiles p where p.id=m.user_id)`) === "0", `${who} left a membership without an account`);
  }
  expect(purgedAfterJoin === 0, `${purgedAfterJoin} of 16 accounts were deleted for good after Beta had taken them in (kept ${kept}, purged ${purged})`);
});


const failed = ctx.finish();
process.exit(failed ? 1 : 0);
