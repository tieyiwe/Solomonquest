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
//   super   super admin (also opens a "View school (read only)" session)
//
//   node suites/lifecycle/run.mjs [filter]
import path from "node:path";
import { pathToFileURL } from "node:url";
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
  );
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
    const stale = await callOn(b, "POST", "/invitations", "mx", { email: "stale@x.test", role: "teacher" }, { "X-SQ-School": u("sA") });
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
  const inv = ok(await call("POST", "/invitations", "adminB", { email: "ta2@x.test", role: "teacher" }), "adminB invites tA2", 201).invitation;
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

await check("a school whose people are working in another of their schools right now is not 'empty': quick delete and the owner's deletion request count members", async () => {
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


const failed = ctx.finish();
process.exit(failed ? 1 : 0);
