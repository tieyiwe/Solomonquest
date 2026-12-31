// One person, several roles: everything that counts, lists or tells people.
// The assumption this suite breaks is "one member = one role".
//
//   * figures: the same school says the same number everywhere, a person once
//   * notices: once per person, to those who hold the role it is for, and
//     only what that role may open (another role's switches open nothing)
//   * a random walk: many people, random role changes, switches, classes,
//     suspensions and removals; what must always hold is checked after each
//
// The student-isolation world (../student-isolation/world.mjs) plus adm2
// (second admin), stf (staff), stf2 (staff), sup, super.
//
//   node suites/people-counts/run.mjs [filter]      WALK_STEPS=400 WALK_SEEDS=1,2,3
// Database requests are counted (the app and this file share one fetch): "one lookup per person" shows without timing anything.
const realFetch = globalThis.fetch;
const asked = { n: 0 };
globalThis.fetch = (input, init) => { if ((typeof input === "string" ? input : input?.url ?? String(input)).includes("/rest/v1/")) asked.n++; return realFetch(input, init); };
const { makeCtx } = await import("../../realctx.mjs");
const { alias } = await import("../../harness.mjs");
const { seedObject: worldSeed } = await import("../student-isolation/world.mjs");

process.env.POST_SETTLE_MS ??= "25";

function seedObject() {
  const S = worldSeed();
  S.profiles.push(
    { id: "adm2", role: "admin", school_id: "sA", first_name: "Abe", last_name: "Second", email: "adm2@x.test" },
    { id: "stf", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "stf@x.test" },
    { id: "stf2", role: "staff", school_id: "sA", first_name: "Sia", last_name: "Staff", email: "stf2@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
  );
  return S;
}

const ctx = await makeCtx({
  name: "people-counts",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    ctx.sql(`delete from school_owner_power_grants; delete from school_member_privileges; delete from notification_events; delete from notifications;
             delete from user_activity_days; delete from platform_audit_log; delete from school_member_suspensions;
             update schools set owner_id = '${q("adminA")}' where id = '${q("sA")}'; update schools set owner_id = '${q("adminB")}' where id = '${q("sB")}';
             update profiles p set email_verified_at = now(), email_verified_address = lower(au.email) from auth.users au where au.id = p.id;
             insert into school_memberships (user_id, school_id, role) values ('${q("sTwo")}', '${q("sB")}', 'student') on conflict do nothing;`);
  },
});
const { call, check, expect, ok, show, sql, A, emails, quiet } = ctx;
const app = await import(process.env.APP_OUT || new URL("../../out/app.mjs", import.meta.url).href);
const u = (a) => A.toU.get(a) ?? alias(a);
const one = (q) => sql(q).trim();
const give = (who, roles, school = "sA") => { for (const r of roles) one(`select sq_add_member_role('${u(who)}', '${u(school)}', '${r}', false)`); };
const take = (who, role, school = "sA") => one(`delete from school_member_roles where user_id = '${u(who)}' and school_id = '${u(school)}' and role = '${role}'`);
const using = (who, school = "sA") => one(`select role from school_memberships where user_id = '${u(who)}' and school_id = '${u(school)}'`);
const switchTo = (who, role, school = "sA") => call("POST", "/me/active-role", who, { role, schoolId: u(school) });
const close = (who, role, feature) => one(`insert into school_member_privileges (user_id, school_id, role, feature, is_enabled) values ('${u(who)}', '${u("sA")}', '${role}', '${feature}', false)`);
const told = (who, type) => Number(one(`select count(*) from notifications where user_id = '${u(who)}' and type = '${type}'`));
const mailed = (who) => emails.filter((e) => String(e.to).toLowerCase() === `${who.toLowerCase()}@x.test`).length;
const cron = () => call("POST", "/internal/run-scheduled", null, {}, { "X-Cron-Secret": process.env.CRON_SECRET });
const people = (school = "sA") => Number(one(`select count(distinct user_id) from school_memberships where school_id = '${u(school)}'`));

// ── figures ─────────────────────────────────────────────────────────────────

await check("figures: the platform's list of schools counts a person with several roles once, and in each of their roles", async () => {
  const row = async () => ok(await call("GET", "/super-admin/schools", "super"), "schools").find((s) => s.id === "sA" || s.id === u("sA"));
  const before = await row();
  give("sOther", ["staff", "teacher"]);
  give("tS2", ["staff"]);
  const after = await row();
  expect(before.totalUsers === people() && after.totalUsers === people(), `${people()} people; the list said ${before.totalUsers}, then ${after.totalUsers} once two of them had more roles`);
  expect(after.roleCounts.staff === before.roleCounts.staff + 2 && after.teachers === before.teachers + 1 && after.students === before.students, JSON.stringify(after.roleCounts));
});

await check("figures: new people per month on the platform count each role held, not the one in use", async () => {
  give("sOther", ["teacher"]);
  ok(await switchTo("sOther", "teacher"), "switch"); // before the first look: the answer is kept for a minute
  const now = ok(await call("GET", "/super-admin/analytics", "super"), "analytics").usersGrowth.at(-1);
  const holding = (role) => Number(one(`select count(distinct p.id) from profiles p join school_member_roles r on r.user_id = p.id where r.role = '${role}' and to_char(p.created_at at time zone 'utc', 'YYYY-MM') = to_char(now() at time zone 'utc', 'YYYY-MM')`));
  expect(now.students === holding("student") && now.teachers === holding("teacher") && now.students > 0, `students ${now.students} (${holding("student")} hold it), teachers ${now.teachers} (${holding("teacher")})`);
});

await check("figures: a school's ranking of teachers counts sign-ins to that school only", async () => {
  give("tB", ["teacher"], "sA");
  one(`insert into platform_audit_log (action, performed_by, school_id) values ('login', '${u("tB")}', '${u("sB")}'), ('login', '${u("tB")}', '${u("sB")}'), ('login', '${u("tB")}', '${u("sA")}')`);
  const r = ok(await call("GET", "/analytics/admin/teacher-activity", "adminA"), "ranking").teachers.find((t) => t.name === "Tim Beta");
  expect(r?.loginCount === 1, `signed in to Alpha once; the ranking says ${r?.loginCount}`);
});

await check("facts: a student using another of their roles is still a student to the platform (details, report, attendance, sharing a transcript)", async () => {
  give("sOther", ["staff"]);
  const asked = () => Promise.all([
    call("GET", "/users/sOther/detail", "super"), call("GET", "/students/sOther/progress-report", "super"),
    call("GET", "/students/sOther/attendance", "super"), call("POST", "/transcripts/shares", "super", { studentId: "sOther" })]);
  const before = (await asked()).map((r) => r.status);
  ok(await switchTo("sOther", "staff"), "switch");
  const after = (await asked()).map((r) => r.status);
  give("tS2", ["staff"]);
  ok(await switchTo("tS2", "staff"), "a teacher switches");
  const teacher = await call("GET", "/users/tS2/teacher-detail", "super");
  expect(teacher.status === 200, `a teacher using staff: ${show(teacher)}`);
  expect(before.every((s) => s < 300) && after.join() === before.join(), `using student: ${before}, using staff: ${after}`);
});

await check("facts: a direct chat says what the other person is in this school, not the role they use somewhere else", async () => {
  give("tS2", ["student"], "sB");
  const seen = async () => ok(await call("GET", "/chat/channels", "sOther"), "channels").find((c) => c.type === "direct")?.otherUser?.role;
  const a = await seen();
  one(`update profiles set school_id = '${u("sB")}', role = 'student' where id = '${u("tS2")}'`);
  const b = await seen();
  expect(a === "teacher" && b === "teacher", `teacher here; the chat said ${a}, then ${b}`);
});

await check("facts: a class list shows each pupil once, as a student of this school, whatever role or school they are working in", async () => {
  give("sOther", ["staff", "parent"]);
  ok(await switchTo("sOther", "parent"), "switch");
  one(`update profiles set school_id = '${u("sB")}' where id = '${u("sTwo")}'`);
  const a = ok(await call("GET", "/courses/cS2/students", "tS2"), "S2"), b = ok(await call("GET", "/courses/cS1/students", "sOne"), "S1");
  expect(a.length === 1 && a[0].role === "student", `using parent: ${JSON.stringify(a.map((p) => p.role))}`);
  expect(b.length === 2 && b.every((p) => p.schoolId === "sA" && p.role === "student"), `a classmate is told: ${JSON.stringify(b.map((p) => [p.id, p.schoolId, p.role]))}`);
});

await check("facts agree: with many people in several roles, every page gives the same number for the school", async () => {
  give("sOther", ["staff", "parent"]); give("tS2", ["staff"]); give("adm2", ["teacher", "student"]); give("pOne", ["teacher"]); give("sTwo", ["staff"]);
  ok(await switchTo("sOther", "staff"), "switch"); ok(await switchTo("adm2", "student"), "switch");
  one(`update profiles set school_id = '${u("sB")}', role = 'student' where id = '${u("sTwo")}'`);
  const count = (role) => Number(one(`select count(distinct user_id) from school_member_roles where school_id = '${u("sA")}' and role = '${role}'`));
  const want = Object.fromEntries(["admin", "teacher", "staff", "student", "parent"].map((r) => [r, count(r)]));
  const bad = [];
  const same = (where, role, n) => { if (n !== want[role]) bad.push(`${where}: ${n} ${role}, ${want[role]} hold it`); };
  for (const role of Object.keys(want)) {
    const list = ok(await call("GET", `/users?role=${role}`, "adminA"), role);
    same(`list of users (${role})`, role, new Set(list.map((p) => p.id)).size);
    if (list.length !== new Set(list.map((p) => p.id)).size || list.some((p) => p.role !== role || !p.roles.includes(role))) bad.push(`list of ${role}: twice or under another role`);
  }
  const all = ok(await call("GET", "/users", "adminA"), "users");
  if (all.length !== people() || new Set(all.map((p) => p.id)).size !== people()) bad.push(`everyone: ${all.length} rows, ${people()} people`);
  const stats = ok(await call("GET", "/dashboard/admin/stats", "adminA"), "stats");
  same("dashboard", "student", stats.totalStudents); same("dashboard", "teacher", stats.totalTeachers);
  const row = ok(await call("GET", "/super-admin/schools", "super"), "schools").find((s) => s.id === "sA" || s.id === u("sA"));
  for (const r of Object.keys(want)) same("platform's list of schools", r, row.roleCounts[r] ?? 0);
  if (row.totalUsers !== people()) bad.push(`platform's list: ${row.totalUsers} people, not ${people()}`);
  const fig = sql(`select people, admins, teachers, staff, students, parents from platform_school_figures(array['${u("sA")}'::uuid], current_date - 30, current_date, current_date) where school_id is not null`).trim().split("|").map(Number);
  if (fig.join() !== [people(), want.admin, want.teacher, want.staff, want.student, want.parent].join()) bad.push(`platform analytics: ${fig}`);
  for (const who of ["sOther", "adm2", "tS2"]) {
    const r = all.find((p) => p.id === who || p.id === u(who)).role;
    const seen = ok(await call("GET", `/users/${who}`, "adminA"), who).role;
    if (seen !== r) bad.push(`${who}: ${r} in the list, ${seen} on their page`);
  }
  expect(!bad.length, bad.join("\n   "));
});

await check("figures: a teacher's dashboard counts a pupil who takes two of their courses once", async () => {
  await quiet(16_000); // which programs are deleted is remembered for 15 s (tP teaches in one)
  one(`insert into course_enrollments (course_id, student_id, status) values ('${u("cP2")}', '${u("sProg")}', 'active')`);
  const n = ok(await call("GET", "/dashboard/teacher/stats", "tP"), "stats").totalStudents;
  expect(n === 2, `two pupils, one of them in two courses: the dashboard says ${n}`);
});

await check("facts: the platform's usage of a school names what each person is in that school", async () => {
  one(`insert into usage_events (school_id, user_id, event_type) values ('${u("sA")}', '${u("tS2")}', 'chat_message')`);
  one(`insert into school_memberships (user_id, school_id, role) values ('${u("tS2")}', '${u("sB")}', 'student') on conflict do nothing; update profiles set school_id = '${u("sB")}', role = 'student' where id = '${u("tS2")}'`);
  const r = ok(await call("GET", `/super-admin/usage/schools/${u("sA")}/users`, "super"), "usage").users;
  expect(r.length === 1 && r[0].role === "teacher", `a teacher here, studying elsewhere: ${JSON.stringify(r)}`);
});

await check("the list of users keeps its order when someone is seen online", async () => {
  const names = async () => ok(await call("GET", "/users", "adminA"), "users").map((p) => p.id).join();
  const a = await names();
  one(`update profiles set online_at = now() where id = '${u("sOne")}'; update profiles set online_at = now() where id = '${u("tS1")}'`);
  const b = await names();
  expect(a === b, `before ${a}\n   after  ${b}`);
});

// ── notices ─────────────────────────────────────────────────────────────────

await check("notices about a class follow the switches of the student role: another role they hold opens nothing", async () => {
  // Announcements, grades, quizzes, assignments and files closed for sOther as a student; open for staff.
  give("sOther", ["staff"]);
  for (const f of ["announcements", "grades", "resources", "assignments", "quizzes", "video", "certificates"]) close("sOther", "student", f);
  await quiet(16_000);
  emails.length = 0;
  ok(await call("POST", "/announcements", "tS2", { title: "Class news", content: "x", courseId: "cS2" }), "announce");
  ok(await call("PATCH", "/submissions/sub_sOther_cS2/grade", "tS2", { grade: 44 }), "grade");
  ok(await call("POST", "/courses/cS2/resources", "tS2", { title: "New file", resourceType: "link", externalUrl: "https://example.com/a", isPublished: true }), "file");
  ok(await call("POST", "/courses/cS2/assignments", "tS2", { title: "New work", is_published: true, points_possible: 10 }), "assignment");
  await quiet(600);
  const got = ["announcement", "grade", "resource_published", "assignment_published"].filter((x) => told("sOther", x));
  expect(!got.length && mailed("sOther") === 0, `closed to them as a student, still sent: ${got.join(", ")}; ${mailed("sOther")} e-mails`);
});

await check("notices about a child follow the switches of the parent role", async () => {
  give("pOther", ["staff"]);
  close("pOther", "parent", "grades");
  await quiet(16_000);
  ok(await call("PATCH", "/submissions/sub_sOther_cS2/grade", "tS2", { grade: 43 }), "grade");
  await quiet(500);
  expect(told("sOther", "grade") === 1 && told("pOther", "grade") === 0, `student told ${told("sOther", "grade")}, parent (closed) told ${told("pOther", "grade")}`);
});

await check("notices: a class's news once to someone with several roles, also while they use another one or work in another school; never to someone suspended or gone", async () => {
  give("sOther", ["staff", "parent"]);
  ok(await switchTo("sOther", "staff"), "switch");
  give("sTwo", ["staff"]);
  one(`update profiles set school_id = '${u("sB")}', role = 'student' where id = '${u("sTwo")}'`);
  give("sOne", ["staff"]);
  // Suspended: a student only (closed out), and one who also works here (their work goes on).
  one(`insert into school_member_suspensions (user_id, school_id) values ('${u("sOne")}', '${u("sA")}'), ('${u("sDrop")}', '${u("sA")}')`);
  emails.length = 0;
  ok(await call("POST", "/announcements", "adminA", { title: "School news", content: "x" }), "announce");
  await quiet(800);
  expect(told("sOther", "announcement") === 1 && mailed("sOther") === 1, `two roles, another in use: ${told("sOther", "announcement")} notices, ${mailed("sOther")} e-mails`);
  expect(told("sTwo", "announcement") === 1, `working in another school: ${told("sTwo", "announcement")}`);
  expect(told("sDrop", "announcement") === 0 && mailed("sDrop") === 0, "a suspended student was told");
  expect(told("sOne", "announcement") === 1, `suspended as a student, and on the staff: told ${told("sOne", "announcement")} times`);
  const twice = one(`select coalesce(string_agg(user_id::text, ','), '') from (select user_id from notifications where type = 'announcement' group by user_id having count(*) > 1) x`);
  expect(!twice, `told twice: ${twice}`);
});

await check("an admin's reminder to teachers reaches those who teach here, not someone who has stopped", async () => {
  const at = new Date(Date.now() - 60_000).toISOString();
  give("stf", ["teacher"]);
  give("tS2", ["student"]); take("tS2", "teacher");
  one(`delete from reminders`);
  one(`insert into reminders (school_id, created_by, target_user_id, message, send_at, type) values ('${u("sA")}', '${u("adminA")}', '${u("tS2")}', 'Hand in your marks', '${at}', 'admin_to_teacher')`);
  one(`insert into reminders (school_id, created_by, target_role, message, send_at, type) values ('${u("sA")}', '${u("adminA")}', 'teacher', 'Meeting', '${at}', 'admin_to_teacher')`);
  ok(await cron(), "jobs");
  await quiet(500);
  expect(told("stf", "reminder") === 1, `also a teacher: ${told("stf", "reminder")}`);
  expect(told("tS2", "reminder") === 0, `only a student now: told ${told("tS2", "reminder")}`);
});

await check("a copy of handed-in work goes to the staff chosen for it, not to someone who is no longer staff", async () => {
  one(`update schools set assignment_routing = '${JSON.stringify({ copies: { teacher: false, admins: false, staffIds: [u("stf"), u("stf2")] } })}' where id = '${u("sA")}'`);
  give("stf2", ["teacher"]); take("stf2", "staff");
  one(`delete from submissions where student_id = '${u("sOne")}'`);
  ok(await call("POST", "/assignments/a_cS1/submissions", "sOne", { content: "again" }), "hand in");
  await quiet(500);
  expect(told("stf", "submission_received") === 1, `staff: ${told("stf", "submission_received")}`);
  expect(told("stf2", "submission_received") === 0, "someone who isn't staff any more got a pupil's work");
});

await check("no role left to study with: changing a student's one role ends their classes too, by hand, in bulk and from the platform; their grades stay", async () => {
  const active = (who) => Number(one(`select count(*) from course_enrollments where student_id = '${u(who)}' and status = 'active'`));
  const graded = () => one(`select count(*) from submissions where grade is not null`);
  const before = graded();
  ok(await call("PATCH", "/users/sProg/role", "adminA", { role: "teacher" }), "by hand");
  ok(await call("POST", "/bulk/users/role", "adminA", { ids: [u("sOne")], role: "teacher" }), "in bulk");
  ok(await call("PATCH", "/super-admin/users/sOther/role", "super", { role: "admin" }), "from the platform");
  expect([active("sProg"), active("sOne"), active("sOther")].join() === "0,0,0", `still on class lists: ${active("sProg")}, ${active("sOne")}, ${active("sOther")}`);
  expect(one(`select count(*) from chat_channel_members m join chat_channels c on c.id = m.channel_id where c.type = 'program' and m.user_id = '${u("sProg")}'`) === "0", "still in the program's chat");
  expect(graded() === before, "a grade was lost");
  ok(await call("PATCH", "/users/sDrop/role", "adminA", { role: "staff" }), "to staff");
  ok(await call("POST", "/courses/cS1/enroll", "adminA", { studentId: u("sTwo") }).then((r) => (r.status === 409 ? { status: 200 } : r)), "already there");
  ok(await call("PATCH", "/users/sTwo/role", "adminA", { role: "staff" }), "to staff, who may take courses");
  expect(one(`select count(*) from course_enrollments where student_id = '${u("sTwo")}' and status = 'active' and course_id = '${u("cS1")}'`) === "1", "staff lost the course they take");
});

await check("a staff member who teaches a course is no longer its teacher once the staff role is taken away", async () => {
  ok(await call("PATCH", "/courses/cS1", "adminA", { teacherId: u("stf") }), "a course for a staff member");
  give("stf", ["parent"]);
  ok(await call("PUT", "/users/stf/roles", "adminA", { roles: ["parent"], expected: ["staff", "parent"] }), "staff taken away");
  expect(one(`select coalesce(teacher_id::text, '') from courses where id = '${u("cS1")}'`) === "", "a parent is the teacher of record");
});

// ── activity ────────────────────────────────────────────────────────────────

await check("activity stays under the role it was done in: after switching, after the role is gone, and nothing is added by View as", async () => {
  give("sOther", ["staff"]);
  ok(await call("GET", "/courses/my", "sOther"), "as a student");
  ok(await switchTo("sOther", "staff"), "switch");
  ok(await call("GET", "/auth/me", "sOther"), "as staff");
  await quiet(300);
  const lines = () => one(`select coalesce(string_agg(role, ',' order by role), '') from user_activity_days where user_id = '${u("sOther")}'`);
  expect(lines() === "staff,student", `lines: ${lines()}`);
  ok(await call("PUT", "/users/sOther/roles", "adminA", { roles: ["student"], expected: ["student", "staff"] }), "staff taken away");
  expect(lines() === "staff,student", `after losing the role: ${lines()}`);
  const day = ok(await call("GET", "/admin/activity?range=day&role=staff", "adminA"), "activity").active;
  expect(day.people.some((p) => p.id === "sOther" || p.id === u("sOther")), "what they did as staff vanished with the role");
  const token = ok(await call("POST", "/admin/impersonate/sProg", "adminA", {}), "view as").session.access_token;
  ok(await call("GET", "/courses/my", null, undefined, { Authorization: `Bearer ${token}` }), "through the view");
  await quiet(300);
  expect(one(`select count(*) from user_activity_days where user_id = '${u("sProg")}'`) === "0", "View as counted as the person's own activity");
});

// ── random walk ─────────────────────────────────────────────────────────────

/** The same numbers every time for a seed (mulberry32). */
const random = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/** What must hold whatever anybody did. Each query names those for whom it doesn't. */
const ALWAYS = {
  "uses a role they don't hold": `select m.user_id::text from school_memberships m where not exists (select 1 from school_member_roles r where r.user_id = m.user_id and r.school_id = m.school_id and r.role = m.role)`,
  "works in a school they don't belong to": `select p.id::text from profiles p where p.school_id is not null and p.role not in ('super_admin', 'platform_supervisor') and not exists (select 1 from school_memberships m where m.user_id = p.id and m.school_id = p.school_id)`,
  "has another role on the account than in the school they work in": `select p.id::text from profiles p join school_memberships m on m.user_id = p.id and m.school_id = p.school_id where m.role <> p.role`,
  "takes a course without a role to study with": `select e.student_id || ' ' || c.title from course_enrollments e join courses c on c.id = e.course_id where e.status = 'active' and not exists (select 1 from school_member_roles r where r.user_id = e.student_id and r.school_id = c.school_id and r.role in ('student', 'staff'))`,
  "teaches without a role to teach with": `select c.teacher_id || ' ' || c.title from courses c where c.teacher_id is not null and not exists (select 1 from school_member_roles r where r.user_id = c.teacher_id and r.school_id = c.school_id and r.role in ('teacher', 'admin', 'staff'))`,
  "teaches a course they take": `select c.teacher_id || ' ' || c.title from courses c join course_enrollments e on e.course_id = c.id and e.student_id = c.teacher_id and e.status = 'active'`,
  "owns a school without being its admin": `select s.owner_id::text from schools s where s.owner_id is not null and not exists (select 1 from school_member_roles r where r.user_id = s.owner_id and r.school_id = s.id and r.role = 'admin')`,
  "has a power without the admin role": `select g.user_id::text from school_owner_power_grants g where not exists (select 1 from school_member_roles r where r.user_id = g.user_id and r.school_id = g.school_id and r.role = 'admin')`,
  "was told the same thing twice": `select n.user_id || ' ' || (n.metadata->>'announcementId') from notifications n where n.type = 'announcement' group by n.user_id, n.metadata->>'announcementId' having count(*) > 1`,
};

const STEPS = Number(process.env.WALK_STEPS || 300);
for (const seed of (process.env.WALK_SEEDS || "1,2,3").split(",").map(Number)) {
  await check(`random walk, seed ${seed}: whatever people do, everybody is one person with the roles they hold`, async () => {
    const rnd = random(seed), pick = (xs) => xs[Math.floor(rnd() * xs.length)];
    const ROLES = ["admin", "teacher", "staff", "student", "parent"];
    const MOVERS = ["sOne", "sProg", "sOther", "sDrop", "sTwo", "pOne", "pOther", "tS1", "tS2", "tP", "adm2", "stf", "stf2", "tB"];
    const COURSES = ["cS1", "cS2", "cP1", "cP2"];
    const heldBy = (who) => one(`select coalesce(string_agg(role, ',' order by role), '') from school_member_roles where user_id = '${u(who)}' and school_id = '${u("sA")}'`).split(",").filter(Boolean);
    const work = () => Number(one(`select (select count(*) from submissions) + (select count(*) from archived_course_grades)`));
    const kept = work();
    const did = {}, trail = [];
    const ACTIONS = {
      roles: (who) => { const held = heldBy(who); if (!held.length) return null; const roles = ROLES.filter((r) => (r === "parent" ? held.includes(r) && rnd() < 0.8 : rnd() < 0.4)); return call("PUT", `/users/${who}/roles`, "adminA", { roles: roles.length ? roles : ["student"], expected: held }); },
      single: (who) => call("PATCH", `/users/${who}/role`, "adminA", { role: pick(["admin", "teacher", "staff", "student"]) }),
      bulk: () => call("POST", "/bulk/users/role", "adminA", { ids: [...new Set([pick(MOVERS), pick(MOVERS)])].map(u), role: pick(["teacher", "staff", "student"]) }),
      switch: (who) => switchTo(who, pick(ROLES)),
      school: (who) => call("POST", "/me/active-school", who, { schoolId: u(pick(["sA", "sB"])) }),
      enrol: (who) => call("POST", `/courses/${pick(COURSES)}/enroll`, "adminA", { studentId: u(who) }),
      teacher: (who) => call("PATCH", `/courses/${pick(COURSES)}`, "adminA", { teacherId: rnd() < 0.2 ? null : u(who) }),
      invite: async (who) => {
        const [school, by] = pick([["sA", "adminA"], ["sB", "adminB"]]);
        const r = await call("POST", "/invitations", by, { email: `${who.toLowerCase()}@x.test`, role: pick(["student", "staff", "admin"]) });
        const token = one(`select token from invitations where lower(email) = '${who.toLowerCase()}@x.test' and school_id = '${u(school)}' and status = 'pending' order by created_at desc limit 1`);
        return token ? call("POST", `/invitations/accept/${token}`, who, {}) : r;
      },
      suspend: (who) => { if (!heldBy(who).length) return null; one(`insert into school_member_suspensions (user_id, school_id) values ('${u(who)}', '${u("sA")}') on conflict do nothing`); app.invalidateCachedProfile(u(who)); return { status: 200 }; }, // written directly, and forgotten from the cache as the route does (it needs a disputed payment)
      lift: (who) => call("POST", `/users/${who}/lift-suspension`, "adminA", {}),
      remove: (who) => (one(`select count(*) from school_memberships where user_id = '${u(who)}'`) === "2" ? call("DELETE", `/users/${u(who)}`, "adminA", {}) : null),
      grade: () => call("PATCH", `/submissions/${pick(["sub_sOther_cS2", "sub_sOne_cS1", "sub_sTwo_cS1"])}/grade`, "adminA", { grade: Math.floor(rnd() * 100) }),
      pay: (who) => call("POST", `/accounting/students/${who}/ledger`, "adminA", { kind: "payment", amountCents: 100, method: "cash", allowCredit: true }),
      announce: () => call("POST", "/announcements", "adminA", { title: `News ${Math.floor(rnd() * 1e6)}`, content: "x", ...(rnd() < 0.5 ? { courseId: u(pick(COURSES)) } : {}) }),
    };
    const names = Object.keys(ACTIONS), all = names.concat("roles", "roles", "switch", "switch", "enrol", "invite", "invite", "remove", "remove", "remove");
    const where = () => `after ${trail.length} steps: … ${trail.slice(-6).join("; ")}`;
    for (let i = 0; i < STEPS; i++) {
      const name = pick(all), who = pick(MOVERS);
      const r = await ACTIONS[name](who);
      if (!r) continue;
      trail.push(`${name} ${who} ${r.status}${r.json?.code ? ` ${r.json.code}` : ""}`);
      (did[name] ??= [0, 0])[r.status < 300 ? 0 : 1]++;
      expect(r.status < 500, `${where()}: ${show(r)}`);
      const broken = sql(Object.entries(ALWAYS).map(([k, q]) => `select '${k.replace(/'/g, "''")}: ' || string_agg(x, ', ') from (${q}) as t(x) having count(*) > 0`).join(" union all ")).trim();
      expect(!broken, `${broken}\n   ${where()}`);
      if (i % 10) continue;
      // Someone at random asks: they are what the database says, and out of every door without a role or while suspended.
      const role = using(who), at = one(`select school_id from profiles where id = '${u(who)}'`) === u("sA");
      const out = one(`select count(*) from school_member_suspensions where user_id = '${u(who)}' and school_id = '${u("sA")}'`) === "1"
        && !["admin", "teacher", "staff"].includes(role); // work goes on (roles-decisions.sql)
      const people2 = await call("GET", "/users", who);
      if (at && !out && role) expect(people2.status === (role === "admin" || role === "teacher" ? 200 : 403), `${where()}: ${who} using ${role}: GET /users ${people2.status}`);
      if (!role || (at && out)) expect(people2.status >= 400 || !JSON.stringify(people2.json).includes(`"schoolId":"sA"`), `${where()}: ${who} ${role ? "suspended" : "without a role"} still reads the school's people`);
      const list = ok(await call("GET", "/users", "adminA"), "users");
      expect(list.length === people() && new Set(list.map((p) => p.id)).size === people(), `${where()}: the list has ${list.length} rows for ${people()} people`);
      expect(work() >= kept, `${where()}: graded work was lost`);
    }
    const never = names.filter((n) => !did[n]?.[0]);
    console.log(`seed ${seed}: ${trail.length} steps`, JSON.stringify(did));
    expect(never.length === 0, `never succeeded, so never tried: ${never.join(", ")}`);
  });
}

// ── a big school ────────────────────────────────────────────────────────────

await check("a school of 3,000, every third with two roles: lists whole, each once, and no question per person", async () => {
  const id = `('5ca1e000-0000-4000-b000-' || lpad(to_hex(i), 12, '0'))::uuid`;
  sql(`insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) select ${id}, 'big' || i || '@x.test', now(), jsonb_build_object('first_name', translate(md5(i::text), '0123456789', 'ghijklmnop')) from generate_series(1, 3000) i;
       insert into profiles (id, school_id, role, first_name, last_name, email) select ${id}, '${u("sA")}', 'student', 'Big' || i, 'Person', 'big' || i || '@x.test' from generate_series(1, 3000) i on conflict (id) do update set school_id = excluded.school_id, role = excluded.role, first_name = excluded.first_name, last_name = excluded.last_name, email = excluded.email;
       insert into school_memberships (user_id, school_id, role) select ${id}, '${u("sA")}', 'student' from generate_series(1, 3000) i on conflict do nothing;
       insert into school_member_roles (user_id, school_id, role) select ${id}, '${u("sA")}', 'staff' from generate_series(3, 3000, 3) i;
       update school_memberships m set role = 'staff' from generate_series(6, 3000, 6) i where m.user_id = ${id};
       update profiles p set role = 'staff' from generate_series(6, 3000, 6) i where p.id = ${id};
       insert into course_enrollments (course_id, student_id, status) select '${u("cS2")}', ${id}, 'active' from generate_series(1, 3000) i;`);
  const n = (role) => Number(one(`select count(*) from school_member_roles where school_id = '${u("sA")}' and role = '${role}'`));
  const timed = async (what, max, fn) => { asked.n = 0; const at = Date.now(); const r = await fn(); console.log(`${what}: ${asked.n} database requests, ${Date.now() - at} ms`); expect(asked.n <= max, `${what}: ${asked.n} database requests`); return r; };
  const all = ok(await timed("everyone", 180, () => call("GET", "/users", "adminA")), "users");
  expect(all.length === people() && new Set(all.map((p) => p.id)).size === people(), `${all.length} rows, ${people()} people`);
  const staff = ok(await timed("staff", 80, () => call("GET", "/users?role=staff", "adminA")), "staff");
  expect(staff.length === n("staff") && staff.every((p) => p.role === "staff"), `${staff.length} staff listed, ${n("staff")} hold it`);
  const roster = ok(await timed("class list", 80, () => call("GET", "/courses/cS2/students", "adminA")), "roster");
  expect(roster.length === 3001 && roster.every((p) => p.role === "student"), `${roster.length} on the class list, ${roster.filter((p) => p.role !== "student").length} not as students`);
  const row = ok(await timed("platform's schools", 40, () => call("GET", "/super-admin/schools", "super")), "schools").find((s) => s.id === "sA" || s.id === u("sA"));
  expect(row.totalUsers === people() && row.roleCounts.staff === n("staff") && row.students === n("student"), `${row.totalUsers} of ${people()}: ${JSON.stringify(row.roleCounts)}`);
  await timed("school news", 400, async () => { ok(await call("POST", "/announcements", "adminA", { title: "To all", content: "x" }), "announce"); for (let i = 0; i < 300 && emails.length < people() - 1; i++) await quiet(200); });
  const got = one(`select count(*) || ' ' || count(distinct user_id) from notifications where type = 'announcement'`);
  expect(got === `${people() - 1} ${people() - 1}`, `notices and people told: ${got}, of ${people() - 1}`);
  expect(emails.length === new Set(emails.map((e) => String(e.to))).size, "someone got the e-mail twice");
});

process.exit(ctx.finish() ? 1 : 0);
