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
import { alias } from "../../harness.mjs";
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

const ALL = ["teacher", "student", "staff"];
/** Every switch and the roles it is offered for (api-server lib/roleFeatures.ts FEATURE_ROLES). */
const FEATURE_ROLES = {
  chat: ALL, forum: ALL, messages: ALL, announcements: ALL,
  assignments: ALL, quizzes: ALL, question_banks: ["teacher"], resources: ALL, video: ALL, attendance: ALL, classmates: ["student", "staff"],
  grades: ALL, certificates: ["student", "staff"], reports: ["teacher"],
  calendar: ALL, notes: ALL, reminders: ["teacher"], ai_assistant: ["teacher", "staff"], sops: ["teacher", "staff"], terms: ["staff"],
  applications: ALL,
};
const FEATURES = Object.keys(FEATURE_ROLES);
const ROLES = { teacher: "tA", student: "s1", staff: "stA" };
/** One route per feature and role that the role normally reaches. */
const probe = (feature, role) => ({
  messages: "/messages/inbox",
  calendar: "/calendar",
  notes: "/notes",
  question_banks: "/question-banks",
  attendance: role === "teacher" ? `/courses/${u("cA")}/attendance/roll` : "/attendance/my-today",
  classmates: `/courses/${u("cA")}/students`,
  certificates: "/certificates/mine",
  reports: "/at-risk",
  reminders: "/reminders",
  ai_assistant: "/agent/settings",
  sops: "/sops",
  terms: "/terms",
  chat: "/chat/channels",
  forum: "/forum/topics",
  quizzes: `/quizzes?course_id=${u("cA")}`,
  resources: `/courses/${u("cA")}/resources`,
  video: `/video/sessions?course_id=${u("cA")}`,
  assignments: `/courses/${u("cA")}/assignments`,
  announcements: "/announcements",
  grades: role === "teacher" ? `/gradebook?course_id=${u("cA")}` : "/grades/recent",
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
    const mineAll = FEATURES.filter((f) => FEATURE_ROLES[f].includes(role));
    expect(Object.keys(my.features).sort().join() === [...mineAll].sort().join() && mineAll.every((f) => my.features[f] === true), `${role} defaults: ${JSON.stringify(my.features)}`);
  }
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
      expect(!(f in my.features) && FEATURES.filter((x) => x !== f && FEATURE_ROLES[x].includes(role)).every((x) => my.features[x] === true), `${role} my: ${JSON.stringify(my.features)}`);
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

await check("never blocked: admins, parents, platform staff and an account with no school, with every switch off", async () => {
  for (const role of Object.keys(ROLES)) for (const f of FEATURES.filter((x) => FEATURE_ROLES[x].includes(role))) await setSwitch(role, f, false);
  for (const who of ["adminA", "p1", "super", "sup", "orph"]) {
    for (const f of FEATURES) {
      const r = await call("GET", probe(f, "student"), who);
      expect(!isOff(r), `${who} ${f}: ${r.status}`);
    }
    const my = await call("GET", "/permissions/my", who);
    expect(my.status === 200 && my.json.unrestricted === true && Object.keys(my.json.features).length === 0, `${who} my: ${my.status} ${my.text.slice(0, 160)}`);
  }
});

await check("a switch exists only for the roles it is offered to", async () => {
  for (const [role, f] of [["student", "question_banks"], ["teacher", "classmates"], ["student", "terms"], ["teacher", "certificates"], ["student", "ai_assistant"], ["student", "student_contact_info"]]) {
    const r = await call("PUT", "/permissions", "adminA", { school_id: u("sA"), role, feature: f, enabled: false });
    expect(r.status === 400, `${role}:${f} accepted: ${r.status}`);
  }
  // A teacher keeps the course roster with students' classmates switch off.
  await setSwitch("student", "classmates", false);
  expect(!isOff(await call("GET", `/courses/${u("cA")}/students`, "tA")), "teacher's roster refused");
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
  const want = FEATURES.filter((f) => FEATURE_ROLES[f].includes("student") && f !== "forum").sort();
  expect(keys.join() === want.join(), `student's list: ${keys}`);
  expect(Object.values(mine.features).every((v) => v === true), "lists a switched-off feature");
  expect(!/student_contact_info|question_banks|terms|reports|ai_assistant|teacher|staff"/.test(JSON.stringify(mine.features)), `another role's or a settings key: ${JSON.stringify(mine)}`);
  const t = ok(await call("GET", "/permissions/my", "tA"), "teacher");
  expect(!("classmates" in t.features) && !("student_contact_info" in t.features) && !("terms" in t.features), `teacher's list: ${Object.keys(t.features)}`);
  // Admins, parents, platform staff, an orphan: no switch list at all.
  for (const who of ["adminA", "p1", "super", "sup", "orph"]) {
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

process.exit(ctx.finish() ? 1 : 0);
