// Role Permissions suite: Settings → Role Permissions switches (chat, forum,
// quizzes, resources, video, assignments, announcements, grades,
// applications) are enforced by the API (lib/roleFeatures.ts) for teachers,
// students and staff of the school, by their role in the ACTIVE school.
// Defaults are on; admins, parents and platform staff are never blocked.
//
// Cast (plus seed-core's Alpha/Beta people):
//   stA    staff at Alpha
//   mX     teacher at Alpha (working there) and student at Beta
//   sup    platform supervisor with only the default permission
//   orph   an account with a role (student) but no school
//   super  super admin
//
//   node suites/role-permissions/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { alias, tokenFor, ANON_KEY } from "../../harness.mjs";
import { PGRST } from "../../config.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

function seedObject() {
  const S = coreSeed();
  S.profiles.push(
    { id: "stA", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "sta@x.test" },
    { id: "mX", role: "teacher", school_id: "sA", first_name: "Max", last_name: "Multi", email: "mx@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "orph", role: "student", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
    { id: "mAS", role: "student", school_id: "sB", first_name: "Ada", last_name: "AdminStudent", email: "mas@x.test" },
  );
  S.courses.push({ id: "cX", school_id: "sA", teacher_id: "mX", title: "Multi course", is_published: true });
  S.course_enrollments.push({ course_id: "cB", student_id: "mX", status: "active" });
  return S;
}

const ctx = await makeCtx({
  name: "role-permissions",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    ctx.sql(`insert into school_memberships (user_id, school_id, role) values ('${q("mX")}', '${q("sB")}', 'student'), ('${q("mAS")}', '${q("sA")}', 'admin'), ('${q("mAS")}', '${q("sB")}', 'student')
             on conflict (user_id, school_id) do update set role = excluded.role;
             insert into platform_supervisor_permissions (user_id, permissions) values ('${q("sup")}', array[]::text[]) on conflict (user_id) do update set permissions = excluded.permissions;
             insert into assignments (id, course_id, title, points_possible, is_published, due_date) values ('${ctx.alias("asg")}', '${q("cA")}', 'Essay', 10, true, now() + interval '2 days');
             insert into submissions (id, assignment_id, student_id, status, content, grade, submitted_at, graded_at) values ('${ctx.alias("sub")}', '${ctx.alias("asg")}', '${q("s1")}', 'graded', 'x', 9, now(), now());`);
  },
});
const { call, check, expect, ok, sql, A } = ctx;
const u = (a) => A.toU.get(a) ?? alias(a);
ctx.alias = (a) => u(a);

const ALL = ["teacher", "student", "staff"], EVERYONE = [...ALL, "parent"];
/** Every area and the roles it is offered for (api-server lib/roleFeatures.ts AREAS). */
const FEATURE_ROLES = {
  chat: ALL, forum: ALL, messages: EVERYONE, announcements: EVERYONE,
  assignments: ALL, quizzes: ALL, question_banks: ["teacher"], resources: EVERYONE, video: ALL, attendance: EVERYONE, classmates: ["student", "staff"],
  grades: EVERYONE, certificates: ["student", "staff", "parent"], reports: ["teacher"],
  calendar: EVERYONE, notes: ALL, reminders: ["teacher"], ai_assistant: ["teacher", "staff"], sops: ["teacher", "staff"], terms: ["staff"],
  applications: ALL,
};
const FEATURES = Object.keys(FEATURE_ROLES);
/** What may be done in an area: normally on, except the extras. */
const LEARNERS = ["student", "staff"], T = ["teacher"], WORKERS = ["teacher", "staff"];
const ACTIONS = {
  chat_send: ["chat", ALL], chat_start: ["chat", ALL], forum_post: ["forum", ALL], messages_send: ["messages", EVERYONE],
  announcements_post: ["announcements", T], announcements_school: ["announcements", WORKERS, "extra"], course_content: [null, T],
  assignments_submit: ["assignments", LEARNERS], assignments_manage: ["assignments", T], assignments_grade: ["assignments", T],
  quizzes_take: ["quizzes", LEARNERS], quizzes_manage: ["quizzes", T], quizzes_grade: ["quizzes", T], resources_share: ["resources", WORKERS],
  video_start: ["video", T], attendance_checkin: ["attendance", LEARNERS], attendance_take: ["attendance", T], grades_share: ["grades", LEARNERS],
  notes_share: ["notes", ALL], ai_assistant_actions: ["ai_assistant", WORKERS], terms_manage: ["terms", ["staff"]],
  student_contact_info: [null, T, "extra"], student_program_info: [null, T, "extra"], student_attendance: [null, T, "extra"],
};
/** What a role has when its school never changed anything. */
const normal = (role) => [...FEATURES.filter((f) => FEATURE_ROLES[f].includes(role)), ...Object.keys(ACTIONS).filter((a) => ACTIONS[a][1].includes(role) && !ACTIONS[a][2])];
const ROLES = { teacher: "tA", student: "s1", staff: "stA", parent: "p1" };
/** One route per feature and role that the role normally reaches. */
const probe = (feature, role) => ({
  messages: "/messages/inbox",
  calendar: "/calendar",
  notes: "/notes",
  question_banks: "/question-banks",
  attendance: role === "parent" ? `/students/${u("s1")}/attendance` : role === "teacher" ? `/courses/${u("cA")}/attendance/roll` : "/attendance/my-today",
  classmates: `/courses/${u("cA")}/students`,
  certificates: role === "parent" ? `/certificates/${u("nope")}` : "/certificates/mine",
  reports: "/at-risk",
  reminders: "/reminders",
  ai_assistant: "/agent/settings",
  sops: "/sops",
  terms: "/terms",
  chat: "/chat/channels",
  forum: "/forum/topics",
  quizzes: `/quizzes?course_id=${u("cA")}`,
  resources: role === "parent" ? "/school-resources" : `/courses/${u("cA")}/resources`,
  video: `/video/sessions?course_id=${u("cA")}`,
  assignments: `/courses/${u("cA")}/assignments`,
  announcements: "/announcements",
  grades: role === "parent" ? `/students/${u("s1")}/progress-report` : role === "teacher" ? `/gradebook?course_id=${u("cA")}` : "/grades/recent",
  applications: "/applications",
})[feature];
const setSwitch = async (role, feature, enabled, school = "sA", admin = "adminA") =>
  ok(await call("PUT", "/permissions", admin, { school_id: u(school), role, feature, enabled }), `switch ${role}:${feature} ${enabled}`);
const isOff = (r) => r.status === 403 && r.json?.code === "feature_off";

await check("defaults: nothing switched off, nobody refused; /permissions/my says all on", async () => {
  for (const [role, who] of Object.entries(ROLES)) {
    for (const f of FEATURES.filter((x) => FEATURE_ROLES[x].includes(role))) {
      const r = await call("GET", probe(f, role), who);
      expect(!isOff(r), `${role} ${f}: ${r.status} ${r.text.slice(0, 100)}`);
    }
    const my = ok(await call("GET", "/permissions/my", who), `${role} my`);
    const mineAll = normal(role);
    expect(Object.keys(my.features).sort().join() === [...mineAll].sort().join() && mineAll.every((f) => my.features[f] === true), `${role} defaults: ${JSON.stringify(my.features)}`);
  }
});

await check("staff: told whether they study in the school they are working in (a course, also a dropped one; a certificate; something to pay), never because of another school; nobody else is told anything", async () => {
  const studies = async (who) => ok(await call("GET", "/permissions/my", who), who).studies;
  const st = ROLES.staff;
  const wipe = () => sql(`delete from course_enrollments where student_id = '${u(st)}'`);
  wipe();
  expect((await studies(st)) === false, `a staff member without a course: ${await studies(st)}`);
  for (const status of ["active", "dropped"]) {
    sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cA")}', '${u(st)}', '${status}')`);
    expect((await studies(st)) === true, `${status} course: ${await studies(st)}`);
    wipe();
  }
  sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cB")}', '${u(st)}', 'active')`);
  expect((await studies(st)) === false, "a course of another school counted here");
  wipe();
  sql(`insert into tuition_payments (school_id, student_id, amount_cents, currency, status, payment_method) values ('${u("sA")}', '${u(st)}', 5000, 'usd', 'pending', 'full')`);
  expect((await studies(st)) === true, "someone who owes the school lost Tuition from their menu");
  sql(`delete from tuition_payments where student_id = '${u(st)}'`);
  for (const who of [ROLES.teacher, ROLES.student, "adminA"]) expect(!("studies" in ok(await call("GET", "/permissions/my", who), who)), `${who} is told`);
});

for (const f of FEATURES) {
  await check(`${f}: off refuses exactly that role (route and /permissions/my), on again restores it`, async () => {
    for (const [role, who] of Object.entries(ROLES).filter(([r]) => FEATURE_ROLES[f].includes(r))) {
      const before = await call("GET", probe(f, role), who);
      expect(!isOff(before), `${role} before: ${before.status}`);
      await setSwitch(role, f, false);
      const r = await call("GET", probe(f, role), who);
      expect(isOff(r), `${role} with ${f} off: ${r.status} ${r.text.slice(0, 120)}`);
      expect(r.json.feature === f, `names the feature: ${r.text}`);
      const my = ok(await call("GET", "/permissions/my", who), "my");
      // With an area goes everything done in it, and nothing else.
      const left = normal(role).filter((x) => x !== f && ACTIONS[x]?.[0] !== f);
      expect(Object.keys(my.features).sort().join() === left.sort().join(), `${role} my: ${JSON.stringify(my.features)}`);
      // The other roles and the admin are untouched.
      for (const [other, ow] of Object.entries(ROLES).filter(([r]) => FEATURE_ROLES[f].includes(r))) {
        if (other === role) continue;
        const o = await call("GET", probe(f, other), ow);
        expect(!isOff(o), `${other} refused when only ${role} is off: ${o.status}`);
      }
      const adm = await call("GET", probe(f, "teacher"), "adminA");
      expect(!isOff(adm), `admin refused: ${adm.status}`);
      await setSwitch(role, f, true);
      const back = await call("GET", probe(f, role), who);
      expect(back.status === before.status, `${role} ${f} back on: ${back.status} (was ${before.status})`);
    }
  });
}

await check("writes too: a student can't hand in with assignments off, a teacher can't post an announcement with announcements off", async () => {
  await setSwitch("student", "assignments", false);
  const r = await call("POST", "/assignments/asg/submissions", "s2", { content: "mine" });
  expect(isOff(r), `hand in: ${r.status}`);
  expect(sql(`select count(*) from submissions where student_id = '${u("s2")}'`).trim() === "0", "stored anyway");
  await setSwitch("teacher", "announcements", false);
  const a = await call("POST", "/announcements", "tA", { title: "x", content: "y", courseId: u("cA") });
  expect(isOff(a), `post: ${a.status}`);
  // Path spelling doesn't get round it (Express ignores case and a trailing slash).
  await setSwitch("student", "chat", false);
  for (const p of ["/Chat/Channels", "/chat/channels/", "/CHAT/channels?x=1"]) {
    const c = await call("GET", p, "s1");
    expect(isOff(c), `${p}: ${c.status}`);
  }
  // Applying to a school is never blocked by "applications".
  await setSwitch("student", "applications", false);
  const apply = await call("POST", "/applications", "s3", {});
  expect(!isOff(apply), `applying: ${apply.status}`);
});

await check("never blocked: admins, platform staff and an account with no school, with every switch off", async () => {
  for (const role of Object.keys(ROLES)) for (const f of FEATURES.filter((x) => FEATURE_ROLES[x].includes(role))) await setSwitch(role, f, false);
  for (const who of ["adminA", "super", "sup", "orph"]) {
    for (const f of FEATURES) {
      const r = await call("GET", probe(f, "student"), who);
      expect(!isOff(r), `${who} ${f}: ${r.status}`);
    }
    const my = await call("GET", "/permissions/my", who);
    expect(my.status === 200 && my.json.unrestricted === true && Object.keys(my.json.features).length === 0, `${who} my: ${my.status} ${my.text.slice(0, 160)}`);
  }
});

await check("a switch exists only for the roles it is offered to", async () => {
  for (const [role, f] of [["student", "question_banks"], ["teacher", "classmates"], ["student", "terms"], ["teacher", "certificates"], ["student", "ai_assistant"], ["student", "student_contact_info"], ["student", "announcements_post"], ["student", "announcements_school"], ["parent", "chat"], ["parent", "grades_share"], ["admin", "chat"]]) {
    const r = await call("PUT", "/permissions", "adminA", { school_id: u("sA"), role, feature: f, enabled: false });
    expect(r.status === 400, `${role}:${f} accepted: ${r.status}`);
  }
  // A teacher keeps the course roster with students' classmates switch off.
  await setSwitch("student", "classmates", false);
  expect(!isOff(await call("GET", `/courses/${u("cA")}/students`, "tA")), "teacher's roster refused");
});

const actionOff = (r, a) => r.status === 403 && r.json?.code === "action_off" && r.json.feature === a;
const post = (body, who, courseId) => call("POST", "/announcements", who, { title: "T", content: body, ...(courseId ? { courseId } : {}) });

await check("announcements are read only for students, staff and parents; a teacher posts to a course, and to the whole school only once the school allows it (so may staff)", async () => {
  for (const who of ["s1", "p1", "stA"]) for (const c of [undefined, u("cA")]) {
    const r = await post(`by ${who}`, who, c); expect(r.status === 403, `${who} posted: ${r.status}`);
  }
  expect(sql("select count(*) from announcements where content like 'by %'").trim() === "0", "stored anyway");
  ok(await post("to my course", "tA", u("cA")), "a teacher's course");
  for (const [role, who] of [["teacher", "tA"], ["staff", "stA"]]) {
    expect(actionOff(await post("early", who), "announcements_school"), `${who} posted to everybody`);
    await setSwitch(role, "announcements_school", true);
    ok(await post(`school by ${who}`, who), `${who}, allowed`);
    expect((await post("x", who, u("cB"))).status >= 400, `${who} posted to another school's course`);
    await setSwitch(role, "announcements_school", false);
    expect(actionOff(await post("late", who), "announcements_school"), `${who} still posts`);
  }
  expect((await post("x", "stA", u("cA"))).status === 403, "staff posted to a course");
  // The course switch is its own; reading stays.
  await setSwitch("teacher", "announcements_post", false);
  expect(actionOff(await post("no", "tA", u("cA")), "announcements_post"), "still posts to the course");
  ok(await call("GET", "/announcements", "tA"), "reads");
});

/** A request per action, as the role; what it says besides "not allowed" doesn't matter. */
const deeds = {
  chat_send: (r) => ["POST", `/chat/channels/${u("nope")}/messages`, { content: "x" }], chat_start: () => ["POST", "/chat/channels", {}],
  forum_post: () => ["POST", `/forum/topics/${u("nope")}/comments`, { content: "x" }], messages_send: () => ["POST", "/messages", {}],
  course_content: () => ["PATCH", `/courses/${u("cA")}`, {}],
  assignments_submit: () => ["POST", `/assignments/${u("nope")}/submissions`, { content: "x" }], assignments_manage: () => ["POST", `/courses/${u("cA")}/assignments`, {}],
  assignments_grade: () => ["PATCH", `/submissions/${u("nope")}/grade`, { grade: 1 }], quizzes_manage: () => ["POST", "/quizzes", {}],
  quizzes_grade: () => ["PATCH", `/quizzes/${u("nope")}/attempts/${u("nope2")}/grade`, {}],
  resources_share: (r) => (r === "teacher" ? ["POST", `/courses/${u("cA")}/resources`, {}] : null), video_start: () => ["POST", "/video/sessions", {}],
  attendance_checkin: () => ["POST", "/attendance/checkin", {}], attendance_take: () => ["PUT", `/courses/${u("cA")}/attendance/roll`, {}],
  grades_share: () => ["POST", "/transcripts/shares", {}], notes_share: () => ["POST", `/notes/${u("nope")}/share`, {}],
  ai_assistant_actions: () => ["POST", "/agent/execute-action", {}], terms_manage: () => ["POST", "/terms", {}],
};
await check("what may be done is its own switch: off, exactly that is refused, for that role alone, and the area can still be read; on again, it works", async () => {
  for (const [a, make] of Object.entries(deeds)) for (const role of ACTIONS[a][1]) {
    const d = make(role); if (!d) continue;
    const who = ROLES[role], [m, path, body] = d;
    const before = await call(m, path, who, body);
    expect(!["action_off", "feature_off"].includes(before.json?.code), `${role} ${a}, never changed: ${before.status} ${before.text.slice(0, 90)}`);
    await setSwitch(role, a, false);
    const r = await call(m, path, who, body);
    expect(actionOff(r, a), `${role} ${a} off: ${r.status} ${r.text.slice(0, 120)}`);
    const area = ACTIONS[a][0];
    if (area) { const see = await call("GET", probe(area, role), who); expect(!["feature_off", "action_off"].includes(see.json?.code), `${role} can't read ${area}: ${see.status}`); }
    expect(!(a in ok(await call("GET", "/permissions/my", who), "my").features), `${role} is told ${a} is on`);
    for (const other of ACTIONS[a][1].filter((x) => x !== role)) { const od = make(other); if (od) expect((await call(od[0], od[1], ROLES[other], od[2])).json?.code !== "action_off", `${other} refused ${a} too`); }
    expect((await call(m, path, "adminA", body)).json?.code !== "action_off", `an admin refused ${a}`);
    await setSwitch(role, a, true);
    expect((await call(m, path, who, body)).status === before.status, `${role} ${a} on again`);
  }
});

await check("quizzes: with taking them off none can be started; the one under way is opened again and handed in", async () => {
  const q = u("qz"), start = () => call("POST", `/quizzes/${q}/attempts`, "s1", {});
  sql(`insert into quizzes (id, course_id, title, is_published, created_by) values ('${q}', '${u("cA")}', 'Q', true, '${u("tA")}');
       insert into quiz_questions (quiz_id, question, type, options, correct_answer, points) values ('${q}', '2+2?', 'short_answer', '[]', '4', 1)`);
  await setSwitch("student", "quizzes_take", false);
  expect(actionOff(await start(), "quizzes_take"), "started");
  await setSwitch("student", "quizzes_take", true);
  const a = ok(await start(), "start");
  await setSwitch("student", "quizzes_take", false);
  expect(ok(await start(), "open again").resumed === true, "a new one");
  ok(await call("PUT", `/quizzes/${q}/attempts/${a.id}`, "s1", { answers: {} }), "hand in");
  expect(actionOff(await start(), "quizzes_take"), "another try");
});

await check("parents: marks and attendance leave their page and their weekly e-mail when switched off, one by one; the child keeps them", async () => {
  const see = async () => ok(await call("GET", `/parents/children/${u("s1")}/overview`, "p1"), "overview");
  const before = await see(); expect(before.recentGrades.length === 1 && before.closed && !before.closed.grades, `before: ${JSON.stringify(before.recentGrades)}`);
  await setSwitch("parent", "grades", false);
  let now = await see(); expect(now.recentGrades.length === 0 && now.closed.grades === true && now.closed.attendance === false, `grades off: ${JSON.stringify(now)}`);
  expect(!isOff(await call("GET", "/grades/recent", "s1")), "the student lost theirs");
  await setSwitch("parent", "attendance", false);
  now = await see(); expect(now.closed.attendance === true && now.attendanceSummary.total === 0, `attendance off: ${JSON.stringify(now)}`);
});

await check("the progress report leaves attendance out for a role it is switched off for (student, parent, teacher); the others and the admin keep it", async () => {
  const see = async (who) => ok(await call("GET", `/students/${u("s1")}/progress-report`, who), `${who}'s report`);
  sql(`delete from attendance where student_id = '${u("s1")}'; insert into attendance (course_id, student_id, session_date, status) values ('${u("cA")}', '${u("s1")}', current_date, 'absent')`);
  const shows = (r) => [r.summary.attendance.absent > 0, r.summary.attendancePercent !== null, r.courses.some((c) => c.attendancePercent !== null || c.attendance.total > 0), r.summary.flags.some((f) => f.rule === "attendance" || f.rule === "absences")];
  for (const [role, who] of [["student", "s1"], ["parent", "p1"], ["teacher", "tA"]]) {
    expect(shows(await see(who)).slice(0, 3).every(Boolean), `${role}, on: ${shows(await see(who))}`);
    await setSwitch(role, "attendance", false);
    const r = await see(who);
    expect(!shows(r).some(Boolean) && r.closed.attendance === true && r.courses.length > 0, `${role}, off: ${shows(r)}`);
    const admin = await see("adminA");
    expect(shows(admin)[0] && admin.closed.attendance === false, "the admin's lost it too");
  }
});

await check("attendance off: a progress report has none of it either (figures, each course, warnings); marks stay; one role's switch leaves the others'", async () => {
  sql(`insert into attendance (course_id, student_id, session_date, status) select '${u("cA")}', '${u("s1")}', current_date - d, 'absent' from generate_series(1, 5) d`);
  const report = async (who) => ok(await call("GET", `/students/${u("s1")}/progress-report`, who), `report for ${who}`);
  const shown = (r) => r.summary.attendancePercent !== null || r.summary.attendance.total > 0 || r.summary.flags.some((f) => f.rule === "attendance" || f.rule === "absences")
    || r.courses.some((c) => c.attendancePercent !== null || c.attendance.total > 0 || c.absenceStreak > 0);
  for (const [role, who] of [["parent", "p1"], ["student", "s1"]]) {
    expect(shown(await report(who)), `${who}: nothing to hide in this test`);
    await setSwitch(role, "attendance", false);
    const r = await report(who);
    expect(!shown(r), `${who} still sees it: ${JSON.stringify(r.summary)}`);
    expect(r.summary.averageGrade !== null, `${who} lost the marks`);
  }
  expect(shown(await report("adminA")), "the admin lost it");
});

await check("back to normal: one button puts a role's switches back, for that role and school alone; only its admins; the change is in the audit log", async () => {
  await setSwitch("teacher", "chat", false); await setSwitch("teacher", "announcements_school", true); await setSwitch("student", "chat", false); await setSwitch("teacher", "chat", false, "sB", "adminB");
  for (const who of ["tA", "s1", "p1", "adminB"]) expect((await call("PUT", "/permissions", who, { school_id: u("sA"), role: "teacher", reset: true })).status === 403, `${who} did it`);
  ok(await call("PUT", "/permissions", "adminA", { school_id: u("sA"), role: "teacher", reset: true }), "reset");
  expect(Object.keys(ok(await call("GET", "/permissions/my", "tA"), "my").features).sort().join() === normal("teacher").sort().join(), "not back to normal");
  expect(isOff(await call("GET", "/chat/channels", "s1")), "students' too");
  expect(sql(`select count(*) from role_permissions where school_id = '${u("sB")}' and role = 'teacher' and not is_enabled`).trim() === "1", "Beta's too");
  const list = ok(await call("GET", `/permissions?school_id=${u("sA")}`, "adminA"), "the page").list;
  for (const role of Object.keys(ROLES)) {
    const mine = Object.fromEntries(list[role].map((x) => [x.feature, x]));
    const all = [...FEATURES.filter((f) => FEATURE_ROLES[f].includes(role)), ...Object.keys(ACTIONS).filter((a) => ACTIONS[a][1].includes(role))];
    expect(Object.keys(mine).sort().join() === all.sort().join(), `${role}: ${Object.keys(mine)}`);
    expect(all.every((f) => mine[f].normal === normal(role).includes(f) && (mine[f].of ?? null) === (ACTIONS[f]?.[0] ?? null)), `${role} normal settings`);
  }
  await new Promise((r) => setTimeout(r, 300));
  const logged = sql(`select string_agg(distinct coalesce(metadata->>'feature', 'reset'), ',') from platform_audit_log where action = 'permissions.changed' and metadata->>'forRole' = 'teacher'`).trim();
  expect(/announcements_school/.test(logged) && /chat/.test(logged) && /reset/.test(logged), `logged: ${logged}`);
});

await check("the web app's list of switches is the server's", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../../../../artifacts/solomonquest/src/lib/featureGroups.ts", import.meta.url), "utf8").replace(/import .*\n/, "const t = (x) => x;\n");
  const { transformSync } = (await import("node:module")).createRequire(new URL("../../../../artifacts/api-server/package.json", import.meta.url))("esbuild");
  const web = await import(`data:text/javascript;base64,${Buffer.from(transformSync(src, { loader: "ts", format: "esm" }).code).toString("base64")}`);
  const list = ok(await call("GET", `/permissions?school_id=${u("sA")}`, "adminA"), "the page").list;
  for (const role of Object.keys(ROLES)) {
    const shown = web.switchesOf(role).flatMap((g) => g.items.flatMap((i) => [i.key, ...i.actions])).sort().join();
    expect(shown === list[role].map((x) => x.feature).sort().join(), `${role} on screen: ${shown}`);
    for (const x of list[role]) expect(web.normally(x.feature, role) === x.normal && (web.areaOf(x.feature) ?? null) === x.of, `${role} ${x.feature} differs`);
  }
});

await check("same role in two schools: a teacher at Alpha (switched off) and at Beta (on)", async () => {
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("tA")}', '${u("sB")}', 'teacher') on conflict (user_id, school_id) do update set role = excluded.role`);
  await setSwitch("teacher", "reports", false);
  await setSwitch("teacher", "messages", false);
  expect(isOff(await call("GET", "/at-risk", "tA")), "tA in Alpha: reports");
  expect(isOff(await call("GET", "/messages/inbox", "tA")), "tA in Alpha: messages");
  ok(await call("POST", "/me/active-school", "tA", { schoolId: u("sB") }), "switch to Beta");
  expect(!isOff(await call("GET", "/at-risk", "tA")), "tA in Beta follows Alpha's switch (reports)");
  expect(!isOff(await call("GET", "/messages/inbox", "tA")), "tA in Beta follows Alpha's switch (messages)");
  const my = ok(await call("GET", "/permissions/my", "tA"), "my in Beta");
  expect(my.features.reports === true && my.features.messages === true, JSON.stringify(my.features));
  // The bell doesn't count messages that can't be opened.
  ok(await call("POST", "/me/active-school", "tA", { schoolId: u("sA") }), "back to Alpha");
  sql(`insert into internal_messages (school_id, from_user_id, to_user_id, subject, body) values ('${u("sA")}', '${u("adminA")}', '${u("tA")}', 'Hi', 'x')`);
  const c = ok(await call("GET", "/notifications/unread-count", "tA"), "count");
  expect(c.messages === 0, `messages counted while switched off: ${JSON.stringify(c)}`);
});

await check("two schools: the active school's switches for the role there (teacher at Alpha, student at Beta)", async () => {
  await setSwitch("teacher", "chat", false); // Alpha, teachers
  const inA = await call("GET", "/chat/channels", "mX");
  expect(isOff(inA), `mX teaching in Alpha: ${inA.status}`);
  ok(await call("POST", "/me/active-school", "mX", { schoolId: u("sB") }), "switch to Beta");
  const inB = await call("GET", "/chat/channels", "mX");
  expect(!isOff(inB), `mX studying in Beta follows Beta's (on): ${inB.status}`);
  // Beta switches grades off for students: mX in Beta is refused, Alpha's teachers aren't.
  await setSwitch("student", "grades", false, "sB", "adminB");
  expect(isOff(await call("GET", "/grades/recent", "mX")), "mX in Beta with Beta's grades off");
  expect(!isOff(await call("GET", `/gradebook?course_id=${u("cA")}`, "tA")), "Alpha's teacher affected by Beta's switch");
  ok(await call("POST", "/me/active-school", "mX", { schoolId: u("sA") }), "back to Alpha");
  expect(!isOff(await call("GET", `/gradebook?course_id=${u("cX")}`, "mX")), "mX teaching in Alpha isn't bound by Beta's student switch");
  // Another school's admin can't change Alpha's switches.
  expect((await call("PUT", "/permissions", "adminB", { school_id: u("sA"), role: "teacher", feature: "chat", enabled: true })).status === 403, "Beta's admin changed Alpha");
});

await check("grades off for students: marks leave their assignment lists too; assignments/quizzes off leave the course modules", async () => {
  let list = ok(await call("GET", `/courses/${u("cA")}/assignments`, "s1"), "list");
  expect(list.find((a) => a.title === "Essay")?.grade === 9, `mark shown while on: ${JSON.stringify(list[0]).slice(0, 200)}`);
  await setSwitch("student", "grades", false);
  list = ok(await call("GET", `/courses/${u("cA")}/assignments`, "s1"), "list");
  const e = list.find((a) => a.title === "Essay");
  expect(e && e.grade === null && e.feedback === null && e.hasSubmitted === true, `with grades off: ${JSON.stringify(e).slice(0, 300)}`);
  // Course modules: an assignment item is listed while on, gone while off.
  const mod = ok(await call("POST", `/courses/${u("cA")}/modules`, "tA", { title: "Week 1", isPublished: true }), "module");
  ok(await call("POST", `/modules/${mod.id}/items`, "tA", { itemType: "assignment", assignmentId: u("asg") }), "item");
  const items = async () => ok(await call("GET", `/courses/${u("cA")}/modules`, "s1"), "modules").modules.flatMap((m) => m.items).filter((i) => i.itemType === "assignment").length;
  expect((await items()) === 1, "assignment item listed while on");
  await setSwitch("student", "assignments", false);
  expect((await items()) === 0, "assignment item still listed with assignments off");
  // Calendar and search leave them out too.
  const cal = ok(await call("GET", "/calendar", "s1"), "calendar");
  expect(!JSON.stringify(cal).includes("Essay"), "calendar shows the assignment");
  const found = ok(await call("GET", "/search?q=Essay", "s1"), "search");
  expect(!(found.assignments ?? []).length, "search finds the assignment");
});

// ── who sees which features, guides and SOPs (layered) ─────────────────────

await check("feature list: each role gets only its own enabled features, names only; the school's matrix is for its admins (and super admins)", async () => {
  await setSwitch("student", "forum", false);
  const mine = ok(await call("GET", "/permissions/my", "s1"), "student");
  const keys = Object.keys(mine.features).sort();
  const want = normal("student").filter((f) => f !== "forum" && f !== "forum_post").sort();
  expect(keys.join() === want.join(), `student's list: ${keys}`);
  expect(Object.values(mine.features).every((v) => v === true), "lists a switched-off feature");
  expect(!/student_contact_info|question_banks|terms|reports|ai_assistant|teacher|staff"/.test(JSON.stringify(mine.features)), `another role's or a settings key: ${JSON.stringify(mine)}`);
  const t = ok(await call("GET", "/permissions/my", "tA"), "teacher");
  expect(!("classmates" in t.features) && !("student_contact_info" in t.features) && !("terms" in t.features), `teacher's list: ${Object.keys(t.features)}`);
  // Admins, platform staff, an orphan: no switch list at all.
  for (const who of ["adminA", "super", "sup", "orph"]) {
    const r = ok(await call("GET", "/permissions/my", who), who);
    expect(r.unrestricted === true && Object.keys(r.features).length === 0, `${who}: ${JSON.stringify(r)}`);
  }
  // The full matrix (every role's switches): Alpha's admin and a super admin only.
  ok(await call("GET", `/permissions?school_id=${u("sA")}`, "adminA"), "Alpha's admin");
  ok(await call("GET", `/permissions?school_id=${u("sA")}`, "super"), "super admin");
  for (const who of ["tA", "s1", "stA", "p1", "sup", "orph", "adminB", "mAS"]) {
    const r = await call("GET", `/permissions?school_id=${u("sA")}`, who);
    expect(r.status === 403 && !/forum|chat/.test(r.text), `${who} read Alpha's matrix: ${r.status} ${r.text.slice(0, 120)}`);
  }
  // Admin at Alpha working in Beta as a student: the student view.
  const mas = ok(await call("GET", "/permissions/my", "mAS"), "mAS in Beta");
  expect(mas.role === "student" && mas.unrestricted === false && "classmates" in mas.features && !("question_banks" in mas.features), `mAS: ${JSON.stringify(mas)}`);
});

await check("SOPs: filtered by role on the server; an admin-only SOP by id is not found for others; an admin working as a student gets none", async () => {
  const ids = (r) => (r.json?.sops ?? []).map((x) => x.id);
  const adm = ok(await call("GET", "/sops", "adminA"), "admin");
  expect(ids({ json: adm }).includes("admin-launch-checklist"), "admin sees admin SOPs");
  const tea = ok(await call("GET", "/sops", "tA"), "teacher");
  expect(ids({ json: tea }).length > 0 && ids({ json: tea }).every((id) => !id.startsWith("admin-") && !id.startsWith("staff-")), `teacher's SOPs: ${ids({ json: tea })}`);
  const stf = ok(await call("GET", "/sops", "stA"), "staff");
  expect(ids({ json: stf }).every((id) => !id.startsWith("admin-") && !id.startsWith("teacher-")), `staff's SOPs: ${ids({ json: stf })}`);
  for (const who of ["tA", "stA"]) {
    const r = await call("GET", "/sops/admin-launch-checklist", who);
    expect(r.status === 404 && !/Launch/.test(r.text), `${who} opened an admin SOP: ${r.status}`);
  }
  for (const who of ["s1", "p1", "sup", "orph", "mAS", null]) {
    const list = await call("GET", "/sops", who);
    const one = await call("GET", "/sops/admin-launch-checklist", who);
    expect(list.status >= 401 && list.status <= 403 && one.status >= 401 && one.status <= 404 && !/Launch your school/.test(list.text + one.text), `${who ?? "visitor"}: ${list.status}/${one.status}`);
  }
});

// ── side doors (deepsweep 2026-12-22): routes outside the feature's own path ──

await check("side door: bulk grading and bulk extensions follow the teacher's Assignments switch", async () => {
  sql(`insert into submissions (id, assignment_id, student_id, status, content, submitted_at) values ('${u("sub2")}', '${u("asg")}', '${u("s2")}', 'submitted', 'mine', now())`);
  const due = new Date(Date.now() + 9 * 86400000).toISOString();
  await setSwitch("teacher", "assignments", false);
  const g = await call("POST", "/bulk/submissions/grade", "tA", { ids: [u("sub2")], grade: 7, feedback: "bulk" });
  expect(isOff(g) && g.json.feature === "assignments", `bulk grade with assignments off: ${g.status} ${g.text.slice(0, 160)}`);
  expect(sql(`select coalesce(grade::text, 'none') from submissions where id = '${u("sub2")}'`).trim() === "none", "graded anyway");
  const e = await call("POST", `/bulk/assignments/${u("asg")}/extensions`, "tA", { studentIds: [u("s2")], extendedDueAt: due, reason: "x" });
  expect(isOff(e), `bulk extensions with assignments off: ${e.status} ${e.text.slice(0, 160)}`);
  expect(sql(`select count(*) from assignment_extensions`).trim() === "0", "extension stored anyway");
  for (const p of ["/Bulk/Submissions/Grade/", "/BULK/submissions/grade"]) expect(isOff(await call("POST", p, "tA", { ids: [u("sub2")], grade: 7 })), `${p} not refused`);
  // Admins, and the switch back on: the bulk routes work.
  expect(!isOff(await call("POST", "/bulk/submissions/grade", "adminA", { ids: [u("sub2")], grade: 7 })), "admin refused");
  await setSwitch("teacher", "assignments", true);
  sql(`update submissions set grade = null, status = 'submitted' where id = '${u("sub2")}'`);
  const on = ok(await call("POST", "/bulk/submissions/grade", "tA", { ids: [u("sub2")], grade: 8 }), "bulk grade back on");
  expect(on.succeeded === 1, `back on: ${JSON.stringify(on).slice(0, 200)}`);
});

await check("side door: the AI assistant's actions follow the switch of what they create (announcements, forum, reminders)", async () => {
  const soon = new Date(Date.now() + 3 * 86400000).toISOString();
  const actions = {
    announcements: ["announcements", { tool: "create_announcement", input: { title: "RPX via assistant", content: "x", course_id: u("cA") } }],
    forum: ["forum_topics", { tool: "post_forum_note", input: { title: "RPX via assistant", content: "x" } }],
    reminders: ["reminders", { tool: "create_reminder", input: { message: "RPX via assistant", target_role: "student", send_at: soon, course_id: u("cA") } }],
  };
  for (const [feature, [table, body]] of Object.entries(actions)) {
    const count = () => Number(sql(`select count(*) from ${table}`).trim());
    const n0 = count();
    await setSwitch("teacher", feature, false);
    const r = await call("POST", "/agent/execute-action", "tA", body);
    expect(isOff(r) && r.json.feature === feature, `${body.tool} with ${feature} off: ${r.status} ${r.text.slice(0, 160)}`);
    expect(count() === n0, `${body.tool} stored a row with ${feature} off`);
    // The admin is never bound by a teacher's switch; and back on, the teacher's action works.
    await setSwitch("teacher", feature, true);
    // And of the one deed, with the area itself still open.
    const deed = { announcements: "announcements_post", forum: "forum_post" }[feature];
    if (deed) {
      await setSwitch("teacher", deed, false);
      expect(actionOff(await call("POST", "/agent/execute-action", "tA", body), deed) && count() === n0, `${body.tool} with ${deed} off`);
      await setSwitch("teacher", deed, true);
    }
    const back = await call("POST", "/agent/execute-action", "tA", body);
    expect(back.status < 300 && count() === n0 + 1, `${body.tool} with ${feature} on: ${back.status} ${back.text.slice(0, 160)}`);
  }
});

await check("side door: the dashboard tiles give no mark with Grades off and no assignment figures with Assignments off", async () => {
  const before = ok(await call("GET", "/dashboard/student/stats", "s1"), "student stats");
  expect(before.averageGrade === 90 && before.recentActivity.length === 1, `while on: ${JSON.stringify(before)}`);
  await setSwitch("student", "grades", false);
  let st = ok(await call("GET", "/dashboard/student/stats", "s1"), "student stats");
  expect(st.averageGrade === null, `average mark with grades off: ${JSON.stringify(st)}`);
  expect(st.recentActivity.every((a) => !/graded/i.test(a.description)), `"graded" in recent activity with grades off: ${JSON.stringify(st.recentActivity)}`);
  await setSwitch("student", "assignments", false);
  st = ok(await call("GET", "/dashboard/student/stats", "s2"), "s2 stats");
  expect(st.pendingAssignments === 0 && st.recentActivity.length === 0 && st.enrolledCourses === 1, `assignment figures with assignments off: ${JSON.stringify(st)}`);
  // The teacher's tiles.
  sql(`insert into submissions (id, assignment_id, student_id, status, content, submitted_at) values ('${u("sub2")}', '${u("asg")}', '${u("s2")}', 'submitted', 'mine', now())`);
  let t = ok(await call("GET", "/dashboard/teacher/stats", "tA"), "teacher stats");
  expect(t.pendingGrading === 1 && t.dueThisWeek === 1 && t.recentActivity.length === 2, `teacher while on: ${JSON.stringify(t)}`);
  await setSwitch("teacher", "assignments", false);
  t = ok(await call("GET", "/dashboard/teacher/stats", "tA"), "teacher stats");
  expect(t.pendingGrading === 0 && t.dueThisWeek === 0 && t.recentActivity.length === 0 && t.totalCourses === 1 && t.totalStudents === 2, `teacher with assignments off: ${JSON.stringify(t)}`);
  // Another role's switch changes nothing for the admin's view or the other role.
  const s3 = ok(await call("GET", "/dashboard/student/stats", "s1"), "s1 again");
  expect(s3.averageGrade === null, "grades stayed off for students");
});

/** A row for each of the three in every table the browser reads directly. */
const liveRows = () => {
  sql(`insert into chat_channels (id, school_id, name, type, created_by) values ('${u("chA")}', '${u("sA")}', 'Alpha room', 'private', '${u("tA")}');
       insert into chat_channel_members (channel_id, user_id) values ('${u("chA")}', '${u("tA")}'), ('${u("chA")}', '${u("s1")}'), ('${u("chA")}', '${u("stA")}');
       insert into chat_messages (id, channel_id, sender_id, content) values ('${u("cm1")}', '${u("chA")}', '${u("tA")}', 'RPX chat line'), ('${u("cm2")}', '${u("chA")}', '${u("s1")}', 'RPX own line');
       insert into internal_messages (school_id, from_user_id, to_user_id, subject, body) values ('${u("sA")}', '${u("adminA")}', '${u("s1")}', 'RPX subject', 'RPX private'), ('${u("sA")}', '${u("adminA")}', '${u("tA")}', 'RPX subject', 'RPX private'), ('${u("sA")}', '${u("adminA")}', '${u("stA")}', 'RPX subject', 'RPX private');
       insert into forum_topics (id, school_id, title, posted_by) values ('${u("ft1")}', '${u("sA")}', 'Alpha topic', '${u("tA")}');
       insert into forum_comments (topic_id, content, posted_by) values ('${u("ft1")}', 'RPX comment', '${u("tA")}');`);
};

await check("side door: direct database reads (the live-update tables) follow the chat, messages and forum switches (role-permission-rls.sql)", async () => {
  liveRows();
  const rows = async (who, table) => {
    const r = await fetch(`${PGRST}/${table}?select=*`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${tokenFor(u(who))}` } });
    const j = await r.json().catch(() => null);
    return Array.isArray(j) ? j.length : -1;
  };
  const DOORS = { chat: ["chat_messages", "chat_channel_members"], messages: ["internal_messages"], forum: ["forum_comments"] };
  for (const [role, who] of Object.entries(ROLES).filter(([r]) => r !== "parent")) {
    for (const [feature, tables] of Object.entries(DOORS)) {
      for (const t of tables) expect((await rows(who, t)) > 0, `${role} reads ${t} while ${feature} is on: ${await rows(who, t)}`);
      await setSwitch(role, feature, false);
      for (const t of tables) expect((await rows(who, t)) === 0, `${role} still reads ${t} from the database with ${feature} off: ${await rows(who, t)} row(s)`);
      // Another role, and the admin, are untouched; back on, the rows are back.
      const other = role === "teacher" ? "s1" : "tA";
      for (const t of tables) expect((await rows(other, t)) > 0, `${other} lost ${t} when ${feature} went off for ${role}s`);
      await setSwitch(role, feature, true);
      for (const t of tables) expect((await rows(who, t)) > 0, `${role} ${t} not back with ${feature} on`);
    }
  }
  // Beta's switch doesn't close Alpha's people out; an admin and a parent are never switched off.
  await setSwitch("student", "chat", false, "sB", "adminB");
  expect((await rows("s1", "chat_messages")) > 0, "Alpha's student closed out by Beta's switch");
  // The function only ever answers about the caller, and never to a visitor.
  const anon = await fetch(`${PGRST}/rpc/role_feature_on`, { method: "POST", headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ p_feature: "chat" }) });
  expect(anon.status >= 400, `a visitor called role_feature_on: ${anon.status}`);
});

await check("side door: the platform's own switch for the school, a school that is switched off and a suspended account close the direct database reads too (live-door-switches.sql)", async () => {
  const rows = async (who, table) => {
    const r = await fetch(`${PGRST}/${table}?select=*`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${tokenFor(u(who))}` } });
    const j = await r.json().catch(() => null);
    return Array.isArray(j) ? j.length : -1;
  };
  const features = async (f) => ok(await call("PATCH", `/super-admin/schools/${u("sA")}/features`, "super", { enabled_features: f }), "features");
  const EVERY = ["tA", "s1", "stA"];
  liveRows();
  for (const who of EVERY) for (const t of ["chat_messages", "chat_channel_members", "internal_messages", "forum_comments"]) expect((await rows(who, t)) > 0, `${who} reads ${t} to begin with: ${await rows(who, t)}`);
  // The console switches chat off for Alpha: the API refuses chat to everyone of the school, admins too.
  await features({ chat: false });
  const api = await call("GET", "/chat/channels", "s1");
  expect(api.status === 403, `the API with chat off for the school: ${api.status}`);
  for (const who of EVERY) for (const t of ["chat_messages", "chat_channel_members"]) expect((await rows(who, t)) === 0, `${who} still reads ${t} from the database with chat switched off for the school: ${await rows(who, t)} row(s)`);
  for (const who of EVERY) expect((await rows(who, "internal_messages")) > 0 && (await rows(who, "forum_comments")) > 0, `${who} lost messages or the forum when chat went off`);
  await features({ chat: true, forum: false });
  for (const who of EVERY) expect((await rows(who, "forum_comments")) === 0, `${who} still reads forum comments from the database with the forum switched off for the school`);
  for (const who of EVERY) expect((await rows(who, "chat_messages")) > 0, `${who}: chat not back`);
  await features({ forum: true });
  for (const who of EVERY) expect((await rows(who, "forum_comments")) > 0, `${who}: forum not back`);
  // Beta's switch is Beta's.
  ok(await call("PATCH", `/super-admin/schools/${u("sB")}/features`, "super", { enabled_features: { chat: false } }), "Beta");
  expect((await rows("s1", "chat_messages")) > 0, "Alpha closed by Beta's switch");
  // The school is switched off (not paid, or by the platform): nothing of it is read any more.
  sql(`update schools set is_active = false where id = '${u("sA")}'`);
  for (const who of EVERY) for (const t of ["chat_messages", "internal_messages", "forum_comments"]) expect((await rows(who, t)) === 0, `${who} still reads ${t} from the database while the school is switched off: ${await rows(who, t)} row(s)`);
  sql(`update schools set is_active = true where id = '${u("sA")}'`);
  for (const who of EVERY) expect((await rows(who, "internal_messages")) > 0, `${who}: not back with the school`);
  // A suspended account: the API refuses every request, and the database door too.
  sql(`update profiles set is_suspended = true where id = '${u("s1")}'`);
  for (const t of ["chat_messages", "chat_channel_members", "internal_messages", "forum_comments"]) expect((await rows("s1", t)) === 0, `a suspended account still reads ${t} from the database: ${await rows("s1", t)} row(s)`);
  expect((await rows("tA", "internal_messages")) > 0, "somebody else");
  sql(`update profiles set is_suspended = false where id = '${u("s1")}'`);
  expect((await rows("s1", "internal_messages")) > 0, "not back after the suspension");
  // The platform team and an account without a school are never switched off.
  for (const who of ["super", "sup", "orph"]) {
    const r = await fetch(`${PGRST}/rpc/role_feature_on`, { method: "POST", headers: { apikey: ANON_KEY, Authorization: `Bearer ${tokenFor(u(who))}`, "Content-Type": "application/json" }, body: JSON.stringify({ p_feature: "chat" }) });
    expect(r.status === 200 && (await r.json()) === true, `${who}: role_feature_on answered ${r.status}`);
  }
});

await check("the people picker (chat, messages, notes) closes for a role when all three are switched off for it, and only then", async () => {
  const search = (who) => call("GET", "/users/search?query=", who);
  for (const [role, who] of Object.entries(ROLES).filter(([r]) => r !== "parent")) {
    expect((await search(who)).status === 200, `${role} to begin with`);
    await setSwitch(role, "chat", false); await setSwitch(role, "messages", false);
    const one = await search(who);
    expect(one.status === 200 && one.json.length > 0, `${role} with notes still on: ${one.status}`);
    await setSwitch(role, "notes", false);
    const off = await search(who);
    expect(off.status === 403 && off.json?.code === "feature_off", `${role} still lists the school's people with chat, messages and notes off: ${off.status} ${JSON.stringify(off.json).slice(0, 160)}`);
    for (const other of ["adminA", "p1", ...Object.values(ROLES).filter((x) => x !== who)]) expect((await search(other)).status === 200, `${other} lost the picker when ${role}s were switched off`);
    await setSwitch(role, "chat", true);
    expect((await search(who)).status === 200, `${role}: not back with chat`);
    await setSwitch(role, "messages", true); await setSwitch(role, "notes", true);
  }
});

await check("side door: what a role is switched off, and what someone is suspended from, isn't sent to them either: no notice and no e-mail with a chat message, message, grade or announcement in it", async () => {
  const about = (who) => Number(sql(`select count(*) from notifications where user_id = '${u(who)}'`));
  const mailed = (who) => ctx.emails.filter((m) => JSON.stringify(m.to ?? "").includes(A.toU.get(who) ? sql(`select email from profiles where id = '${u(who)}'`).trim() : who)).length;
  const dm = ok(await call("POST", "/chat/channels", "tA", { type: "direct", memberIds: [u("s1")] }), "conversation");
  const chat = async (text) => ok(await call("POST", `/chat/channels/${dm.id}/messages`, "tA", { content: text }), "chat message");
  const message = async (text) => ok(await call("POST", "/messages", "tA", { to_user_id: u("s1"), subject: text, body: text }), "message");
  const announce = async (text) => ok(await call("POST", "/announcements", "adminA", { title: text, content: text }), "announcement");
  let g = 5;
  const grade = async () => ok(await call("PATCH", `/submissions/${u("sub")}/grade`, "tA", { grade: g++, feedback: "Good" }), "grade");
  // Each is told once the switch is on again, so the check would see it.
  for (const [feature, act] of [["chat", chat], ["messages", message], ["announcements", announce], ["grades", grade]]) {
    await setSwitch("student", feature, false);
    sql("delete from notifications"); ctx.emails.length = 0;
    await act(`Private words about ${feature}`); await ctx.quiet(300);
    expect(about("s1") === 0, `${feature} off for students: ${about("s1")} notice(s)`);
    expect(mailed("s1") === 0, `${feature} off for students: ${mailed("s1")} e-mail(s)`);
    await setSwitch("student", feature, true);
    await act(`Open words about ${feature}`); await ctx.quiet(300);
    expect(about("s1") > 0 && mailed("s1") > 0, `${feature} back on: ${about("s1")} notice(s), ${mailed("s1")} e-mail(s)`);
  }
  // Suspended by the school: its pages are closed to them, and so is what is written in them.
  sql(`insert into school_member_suspensions (school_id, user_id) values ('${u("sA")}', '${u("s1")}')`);
  for (const [name, act] of [["chat", chat], ["messages", message]]) {
    sql("delete from notifications"); ctx.emails.length = 0;
    await act(`After the suspension: ${name}`); await ctx.quiet(300);
    expect(about("s1") === 0 && mailed("s1") === 0, `suspended by the school, ${name}: ${about("s1")} notice(s), ${mailed("s1")} e-mail(s)`);
  }
  // The AI assistant's broadcast sends its own e-mails and messages.
  ctx.emails.length = 0; sql("delete from internal_messages");
  for (const method of ["email", "chat"]) ok(await call("POST", "/agent/execute-action", "adminA", { tool: "send_broadcast", input: { target_role: "student", method, subject: "Trip", message: "Bring a coat" } }), `broadcast by ${method}`);
  await ctx.quiet(300);
  expect(ctx.emails.length > 0 && mailed("s1") === 0, `broadcast to someone suspended: ${mailed("s1")} of ${ctx.emails.length} e-mail(s)`);
  expect(sql(`select count(*) filter (where to_user_id = '${u("s1")}') || '/' || (count(*) > 0) from internal_messages`).trim() === "0/true", "a broadcast message was stored for someone suspended");
});

await check("starting calls off: a call that is running can still be joined (and counts as attendance); a new one can't be started", async () => {
  await setSwitch("student", "chat_start", false);
  const ch = (await call("POST", "/chat/channels", "tA", { type: "private", name: "Calls", memberIds: [u("s1"), u("s2")] })).json?.id;
  expect(ch, "no channel");
  ctx.sql(`update chat_calls set status = 'ended' where channel_id = '${ch}'`);
  const start = await call("POST", "/video/chat-calls", "s1", { channel_id: ch });
  expect(start.status === 403 && start.json?.code === "action_off", `started one: ${start.status} ${start.text ?? ""}`);
  const t = await call("POST", "/video/chat-calls", "tA", { channel_id: ch });
  expect(t.status < 300, `the call: ${t.status} ${t.text ?? ""}`);
  const join = await call("POST", "/video/chat-calls", "s1", { channel_id: ch });
  expect(join.status === 200 && join.json?.jitsi_room === t.json.jitsi_room, `joining: ${join.status} ${join.text ?? ""}`);
  await setSwitch("student", "chat_start", true);
});

await check("attendance off for teachers: out of the at-risk list (who is only listed for it isn't), the analytics, a transcript and the student's card, at once; other reasons stay, admins keep it all, on again it is back", async () => {
  // s1: absent five days running, all else well. s2: absent too, and with a failing grade.
  sql(`insert into platform_audit_log (action, performed_by) values ('login', '${u("s1")}'), ('login', '${u("s2")}');
       insert into course_enrollments (course_id, student_id, status) values ('${u("cA")}', '${u("s2")}', 'active') on conflict (course_id, student_id) do update set status = 'active';
       delete from attendance where course_id = '${u("cA")}'; update courses set attendance_weight_percent = 20 where id = '${u("cA")}';
       insert into attendance (course_id, student_id, session_date, status) select '${u("cA")}', x::uuid, current_date - d, 'absent' from generate_series(1, 5) d, unnest(array['${u("s1")}', '${u("s2")}']) x;
       insert into submissions (assignment_id, student_id, status, content, grade, submitted_at, graded_at) values ('${u("asg")}', '${u("s2")}', 'graded', 'x', 1, now(), now());`);
  await setSwitch("teacher", "student_attendance", true);
  const risk = async (who) => { const r = ok(await call("GET", "/at-risk", who), `${who}'s list`); return { ...r, of: (s) => r.students.find((x) => x.studentId === s) }; };
  const rate = async () => ok(await call("GET", "/analytics/teacher", "tA"), "analytics").courses.find((c) => c.course_id === "cA");
  const paper = async (who) => ok(await call("GET", `/transcript/${u("s1")}`, who), `${who}'s transcript`).courses.find((c) => c.id === "cA");
  const card = async () => ok(await call("GET", `/users/${u("s1")}/detail`, "tA"), "card");
  const rules = (s) => (s?.flags ?? []).map((f) => f.rule);
  const whole = async (what) => {
    const t = await risk("tA");
    expect(rules(t.of("s1")).includes("attendance") && t.of("s1").attendancePercent === 0 && rules(t.of("s2")).includes("grade") && !t.closed.attendance, `${what}, list: ${JSON.stringify(t.students)}`);
    expect((await rate()).attendance_rate === 0, `${what}, analytics: ${JSON.stringify(await rate())}`);
    const p = await paper("tA"); expect(p.attendancePercent === 0 && p.academicPercent !== null && p.attendanceWeightPercent === 20, `${what}, transcript: ${JSON.stringify(p)}`);
    expect((await card()).attendance?.total === 5, `${what}, card: ${JSON.stringify((await card()).attendance)}`);
  };
  await whole("on");
  const average = (await paper("tA")).courseAverage;
  await setSwitch("teacher", "attendance", false);
  const t = await risk("tA");
  expect(!t.of("s1") && t.closed.attendance === true, `listed only for attendance: ${JSON.stringify(t.of("s1"))}`);
  expect(rules(t.of("s2")).includes("grade") && !rules(t.of("s2")).some((r) => r === "attendance" || r === "absences") && t.of("s2").attendancePercent === null && !/bsen|ttend/.test(JSON.stringify(t.students.flatMap((x) => x.flags))), JSON.stringify(t.of("s2")));
  expect((await rate()).attendance_rate === null, `analytics: ${JSON.stringify(await rate())}`);
  const p = await paper("tA"); expect(p.attendancePercent === null && p.academicPercent === null && p.attendanceWeightPercent === 0 && p.courseAverage === average, `transcript: ${JSON.stringify(p)}`);
  expect((await card()).attendance === undefined, "on the card");
  const a = await risk("adminA"), ap = await paper("adminA");
  expect(rules(a.of("s1")).includes("attendance") && a.of("s1").attendancePercent === 0 && !a.closed.attendance && ap.attendancePercent === 0, "the admin's lost it too");
  await setSwitch("teacher", "attendance", true);
  await whole("on again");
});

await check("a word every JavaScript object has isn't one of ours: the assistant's action and who sees a school resource refuse it, and store nothing", async () => {
  const before = sql(`select count(*) from school_resources`).trim();
  for (const word of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    const a = await call("POST", "/agent/execute-action", "adminA", { tool: word, input: { message: "x" } });
    expect(a.status === 400, `tool ${word}: ${a.status} ${a.text.slice(0, 160)}`);
    const r = await call("POST", "/school-resources", "adminA", { title: "QX odd", resourceType: "link", externalUrl: "https://example.com/x", visibility: word });
    expect(r.status === 400, `visibility ${word}: ${r.status} ${r.text.slice(0, 160)}`);
  }
  expect(sql(`select count(*) from school_resources`).trim() === before, "stored");
});

await check("attendance off for teachers of one school says nothing about someone who teaches in another", async () => {
  await setSwitch("teacher", "attendance", false);
  expect(ok(await call("GET", "/at-risk", "tB"), "Beta's teacher").closed.attendance === false, "Beta's teacher lost it");
  for (const who of ["mAS", "sup", "orph"]) { const r = await call("GET", "/at-risk", who); expect(r.status >= 400 && r.status < 500, `${who}: ${r.status}`); }
});

process.exit(ctx.finish() ? 1 : 0);
