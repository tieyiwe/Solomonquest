// Student isolation: what a student enrolled in ONE course (standalone, or one
// course of a program), and that student's parent, can read or change.
//
// They may see their own account and records, the course they're in, the
// school-wide items meant for every student (school announcements, the
// school forum, General chat, resources shared with students) and the
// school's public page. Nothing of another course, another student, the
// staff side, or school B. Also: a student dropped from a course, a student
// whose program was deleted, a student of two schools, and a student who
// enrolled in one stand-alone course from the school's public page (a guest:
// email code -> account made on enrolling; standalone-enrollment.sql).
//
// The world is in world.mjs (every piece of content carries a QX_<scope>_
// marker). The sweeps walk EVERY route in routes.txt, so new routes are
// covered automatically:
//   - GET sweep: every GET route x every reader x ids of another course /
//     a program sibling / school B / a deleted program / drafts, in the path
//     and the query string; any marker the reader may not see is a leak,
//     and so is another student's or parent's email or phone.
//   - write sweep: every write route x every reader x those ids in the path
//     and the body; the database must not change outside the reader's own
//     records, and the response must not carry markers either.
//   - RLS: direct PostgREST with each reader's JWT.
//   node suites/student-isolation/run.mjs [filter]
import fs from "node:fs";
import path from "node:path";
import { makeCtx } from "../../realctx.mjs";
import { tokenFor, ANON_KEY } from "../../harness.mjs";
import { PGRST } from "../../config.mjs";
import { seedObject, ALLOWED, OWN_HISTORY, STUDENTS, PARENTS, emailOf, phoneOf, variant, fillPath, probeQuery, probeBody } from "./world.mjs";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ctx = await makeCtx({
  name: "student-isolation",
  seedObject,
  afterSeed: () => {
    // sTwo also studies at Beta; the deleted-program index starts fresh.
    ctx.sql(`insert into school_memberships (user_id, school_id, role) values ('${ctx.A.toU.get("sTwo")}', '${ctx.A.toU.get("sB")}', 'student') on conflict (user_id, school_id) do update set role = excluded.role`);
    globalThis.__resetDeletedPrograms?.();
  },
});
const { call, check, expect, ok, show, sql, A } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const notes = [];
const note = (s) => notes.push(s);
const routes = fs.readFileSync(path.join(HERE, "../../routes.txt"), "utf8").trim().split("\n").map((l) => l.split(":").slice(1).join(":"));
const READERS = ["sOne", "sProg", "pOne", "sDrop", "sDel", "sTwo"];
const VARIANTS = ["S2", "P2", "S1", "B", "D", "DRAFT", "MATE", "MATE2", "DC"];

// ── what a reader may see ────────────────────────────────────────────────────
const STAFF = new Set(["adminA", "adminB", "tS1", "tS2", "tP", "tB"]);
const childOf = { pOne: "sOne" };
const parentOf = { sOne: "pOne" };
/** { hard, soft } findings in a response body for this reader. */
function scan(text, reader) {
  const hard = new Set(), soft = new Set();
  for (const m of text.matchAll(/QX_([A-Za-z0-9]+)_([A-Za-z0-9]+)/g)) {
    const scope = m[1];
    if (scope === "attack" || ALLOWED[reader].includes(scope)) continue;
    // Public: the school's page shows each published stand-alone course's price and its note.
    if (m[2] === "pricing") continue;
    // A course the reader left still names its work in their own grade lines.
    (OWN_HISTORY[reader]?.includes(scope) && /^(asg|quiz)$/.test(m[2]) ? soft : hard).add(m[0]);
  }
  for (const m of text.matchAll(/([a-z0-9-]+)@x\.test/g)) {
    const who = Object.keys(aliasByEmail).length ? aliasByEmail[m[0]] : null;
    if (who === reader || who === childOf[reader]) continue;
    if (who && (STAFF.has(who) || who === parentOf[reader])) soft.add(m[0]);
    else if (m[0] !== "attacker-probe@x.test") hard.add(m[0]);
  }
  for (const [who, name] of Object.entries(FIRST_NAMES)) {
    if (who === reader || who === childOf[reader] || who === parentOf[reader]) continue;
    if (text.includes(`"${name}"`)) soft.add(`name ${name} (${who})`);
  }
  for (const m of text.matchAll(/"(sub|att|qa|ext|le|zr|cert|prior|arch|im|app|note|tr)_(s[A-Za-z0-9]+?)(_c[A-Za-z0-9]+)?"/g)) {
    if (m[2] !== reader && m[2] !== childOf[reader]) soft.add(`id ${m[0]}`);
  }
  for (const m of text.matchAll(/\+1555010\d\d/g)) {
    if (m[0] === phoneOf(reader) || (childOf[reader] && m[0] === phoneOf(childOf[reader]))) continue;
    hard.add(m[0]);
  }
  return { hard: [...hard], soft: [...soft] };
}
// sFlow: a guest who enrols in cS1 from Alpha's public page, inside each check that needs them.
const FLOW_EMAIL = "sflow@x.test";
async function enrollFlow() {
  ok(await call("POST", "/guest-applications/send-code", null, { email: FLOW_EMAIL, purpose: "enroll", courseId: "cS1" }), "flow: code");
  const m = ctx.emails.filter((e) => e.to === FLOW_EMAIL && /\b\d{6}\b/.test(e.subject ?? "")).at(-1);
  const code = m.subject.match(/\b(\d{6})\b/)[1];
  const tk = ok(await call("POST", "/guest-applications/verify-code", null, { email: FLOW_EMAIL, code }), "flow: verify").verificationToken;
  const r = ok(await call("POST", "/guest-enrollments", null, { verificationToken: tk, firstName: "Flo", lastName: "Flow", courseId: "cS1", locale: "en" }), "flow: enrol");
  expect(r.status === "enrolled" && r.accountCreated === true, "flow enrolment " + JSON.stringify(r));
  const id = one(`select id from auth.users where email='${FLOW_EMAIL}'`);
  A.toU.set("sFlow", id);
  A.toA.set(id, "sFlow");
  expect(one(`select string_agg(course_id::text || status, ',') from course_enrollments where student_id='${id}'`) === `${u("cS1")}active`, "flow: only cS1");
  return id;
}
const aliasByEmail = { [FLOW_EMAIL]: "sFlow" };
const FIRST_NAMES = { sOne: "Una", sProg: "Pria", sOther: "Olga", sDrop: "Drew", sDel: "Delia", sTwo: "Tova", sB1: "Bjorn", pOne: "Pam", pOther: "Opal", pB: "Bert" };
for (const a of ["adminA", "adminB", "tS1", "tS2", "tP", "tB", ...STUDENTS, ...PARENTS]) aliasByEmail[emailOf(a)] = a;

// ── 1. Legitimate access still works ─────────────────────────────────────────
await check("control: the single-course student, the program student and the parent still get their own course, work, grades, chat and money", async () => {
  const want = async (who, p, marker) => {
    const r = await call("GET", p, who);
    expect(r.status === 200, `${who} GET ${p}: ${show(r)}`);
    if (marker) expect(r.text.includes(marker), `${who} GET ${p} lacks ${marker}: ${r.text.slice(0, 200)}`);
    return r;
  };
  for (const [p, m] of [
    ["/courses/my", "Course S1"], ["/courses/cS1", "Course S1"], ["/courses/cS1/assignments", "QX_cS1_asg"], ["/assignments/a_cS1", "QX_cS1_asginstr"],
    ["/quizzes?course_id=cS1", "QX_cS1_quiz"], ["/quizzes/q_cS1", "QX_cS1_quizdesc"], ["/courses/cS1/modules", "QX_cS1_mod"], ["/lessons/l_cS1", "QX_cS1_lesbody"],
    ["/courses/cS1/resources", "QX_cS1_res"], ["/announcements", "QX_cS1_ann"], ["/announcements", "QX_schoolA_ann"], ["/forum/topics", "QX_cS1_topic"],
    ["/forum/topics", "QX_schoolA_topic"], ["/forum/topics/ft_cS1", "QX_cS1_fcom"], ["/courses/cS1/students", "Una"],
    ["/transcript/sOne", null], ["/tuition/me/statement", null], ["/students/sOne/attendance", null],
    ["/calendar", null], ["/dashboard/student/stats", null], ["/certificates/mine", "QX_sOne_cert"], ["/notes", "QX_sOne_note"], ["/chat/channels", "General"],
    ["/chat/channels/chGenA/messages", "QX_schoolA_chat"], ["/school-resources", "QX_schoolA_res"], ["/video/sessions?course_id=cS1", null], ["/courses/cS1/progress", null],
    ["/progress/my", null], ["/grades/recent", null], ["/assignments/pending", null], ["/programs", "Program P"], ["/terms", null], ["/notifications", "QX_sOne_notif"],
    ["/messages/sent", "QX_sOne_dm"], ["/zelle/pay-info", null],
  ]) await want("sOne", p, m);
  for (const [p, m] of [
    ["/courses/cP1/assignments", "QX_cP1_asg"], ["/quizzes/q_cP1", "QX_cP1_quizdesc"], ["/lessons/l_cP1", "QX_cP1_lesbody"], ["/forum/topics/ft_progP", "QX_progP_fcom"],
    ["/forum/topics", "QX_progP_topic"], ["/chat/channels", "Program P"], ["/chat/channels/chP/messages", "QX_progP_chat"], ["/chat/messages/msg_P/attachment", "QX_progP_file"],
  ]) await want("sProg", p, m);
  for (const [p, m] of [
    ["/parents/my-children", "Una"], ["/parents/children/sOne/overview", null], ["/students/sOne/attendance", null], ["/students/sOne/progress-report", null],
    ["/tuition/students/sOne/statement", null], ["/submissions/sub_sOne_cS1/file", "QX_sOne_file"],
  ]) await want("pOne", p, m);
  ok(await call("GET", "/submissions/sub_sOne_cS1/file", "sOne"), "own submission file");
});

await check("enrolled from the public page: the new student gets their course, its work and the school-wide items, and nothing of another course, a classmate or Beta", async () => {
  await enrollFlow();
  for (const [p, m] of [
    ["/courses/my", "Course S1"], ["/courses/cS1", "Course S1"], ["/courses/cS1/assignments", "QX_cS1_asg"], ["/assignments/a_cS1", "QX_cS1_asginstr"],
    ["/quizzes/q_cS1", "QX_cS1_quizdesc"], ["/courses/cS1/modules", "QX_cS1_mod"], ["/lessons/l_cS1", "QX_cS1_lesbody"], ["/announcements", "QX_cS1_ann"],
    ["/announcements", "QX_schoolA_ann"], ["/forum/topics", "QX_cS1_topic"], ["/chat/channels", "General"], ["/tuition/me/statement", null], ["/applications", null],
  ]) {
    const r = await call("GET", p, "sFlow");
    expect(r.status === 200 && (!m || r.text.includes(m)), `sFlow GET ${p}: ${show(r)}`);
  }
  const mine = ok(await call("GET", "/courses/my", "sFlow"), "my");
  expect(mine.length === 1 && mine[0].id === "cS1", "only cS1: " + JSON.stringify(mine.map((c) => c.id)));
  for (const p of ["/courses/cS2/assignments", "/courses/cP1/assignments", "/assignments/a_cS2", "/lessons/l_cP1", "/submissions/sub_sOne_cS1/file", "/transcript/sOne", "/students/sOne/attendance", "/courses/cB2"]) {
    const r = await call("GET", p, "sFlow");
    expect(r.status >= 400 || !/QX_(cS2|cP1|cP2|progP|sOne|cB|cB2|schoolB)_/.test(r.text), `sFlow GET ${p}: ${show(r)}`);
  }
});

// ── 2. Each finding, on its own ──────────────────────────────────────────────
await check("profile card: classmates, other students and parents get a member's name and avatar, never their email; self, admins and teachers still do", async () => {
  for (const [who, target] of [["sOne", "sOther"], ["sOne", "sTwo"], ["pOne", "sOther"], ["sOne", "tS2"], ["sOne", "pOther"], ["pOne", "pOther"], ["sProg", "sOne"]]) {
    const r = ok(await call("GET", `/users/${target}`, who), `${who} reads ${target}'s card`);
    expect(r.firstName && !r.email && !JSON.stringify(r).includes("@x.test"), `${who} sees ${target}'s email: ${JSON.stringify(r)}`);
    expect(!("phone" in r), `${who} sees ${target}'s phone`);
  }
  expect(ok(await call("GET", "/users/sOne", "sOne"), "own").email === emailOf("sOne"), "own email");
  expect(ok(await call("GET", "/users/sOther", "adminA"), "admin").email === emailOf("sOther"), "admin sees the email");
  expect(!ok(await call("GET", "/users/sOne", "tS1"), "teacher").email, "a teacher sees the email though the school never allowed it");
  sql(`insert into role_permissions (school_id, role, feature, is_enabled) values ('${u("sA")}', 'teacher', 'student_contact_info', true) on conflict (school_id, role, feature) do update set is_enabled = true`);
  expect(ok(await call("GET", "/users/sOne", "tS1"), "teacher").email === emailOf("sOne"), "allowed, the teacher still doesn't see the email");
  expect((await call("GET", "/users/sB1", "sOne")).status === 403, "another school's student");
});

await check("course list: students and parents see the school's published courses and their own, never an unpublished one; staff see all", async () => {
  for (const who of ["sOne", "sProg", "pOne", "sDrop"]) {
    const r = ok(await call("GET", "/courses", who), `${who} lists courses`);
    expect(!/QX_staffA_draft/.test(JSON.stringify(r)), `${who} sees the unpublished course: ${JSON.stringify(r.map((c) => c.title))}`);
    expect(r.some((c) => c.id === "cS1") && r.some((c) => c.id === "cP2"), `${who} lost published courses: ${JSON.stringify(r.map((c) => c.id))}`);
    const one1 = await call("GET", "/courses/cDraft", who);
    expect(one1.status === 404, `${who} opens the unpublished course: ${show(one1)}`);
  }
  expect(ok(await call("GET", "/courses", "adminA"), "admin").some((c) => c.id === "cDraft"), "admin sees drafts");
  expect(ok(await call("GET", "/courses", "tS1"), "teacher").some((c) => c.id === "cDraft"), "teacher sees drafts (as before)");
  // A student enrolled in a course that isn't published yet still has it.
  sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cDraft")}', '${u("sOne")}', 'active')`);
  expect(ok(await call("GET", "/courses", "sOne"), "enrolled").some((c) => c.id === "cDraft"), "own unpublished course listed");
  ok(await call("GET", "/courses/cDraft", "sOne"), "own unpublished course opens");
  ok(await call("GET", "/courses/cDraft", "pOne"), "the child's unpublished course opens for the parent");
  expect((await call("GET", "/courses/cDraft", "sProg")).status === 404, "still hidden from others");
});

await check("program roster: only the school's admins list a program's students (names and courses), not its students, parents or other schools", async () => {
  for (const who of ["sOne", "sProg", "pOne", "sDrop", "sTwo", "adminB", "tB"]) {
    const r = await call("GET", "/programs/progP/students", who);
    expect(r.status === 403 || r.status === 404, `${who} lists program P's students: ${show(r)}`);
  }
  const a = ok(await call("GET", "/programs/progP/students", "adminA"), "admin");
  expect(a.some((s) => s.firstName === "Olga") && a.some((s) => s.firstName === "Pria"), "admin's roster " + JSON.stringify(a));
});

await check("tuition plans (read): students and parents never list plans; only one published stand-alone course's public price (as on the public admissions page)", async () => {
  for (const who of ["sOne", "sProg", "pOne", "sTwo"]) {
    const all = await call("GET", "/tuition-plans", who);
    expect(all.status === 403, `${who} lists every tuition plan: ${show(all)}`);
    const prog = await call("GET", "/tuition-plans?programId=progP", who);
    expect(prog.status === 403, `${who} reads a program plan directly: ${show(prog)}`);
    // The apply page shows a published stand-alone course's price, like the
    // public admissions page shows program prices (pricing note included).
    const one = await call("GET", "/tuition-plans?courseId=cS2", who);
    expect(one.status === 200 && Array.isArray(one.json) && one.json.length <= 1 && !JSON.stringify(one.json).includes("schoolId"), `${who} single public price: ${show(one)}`);
  }
  const a = ok(await call("GET", "/tuition-plans?courseId=cS2", "adminA"), "admin");
  expect(JSON.stringify(a).includes("QX_cS2_pricing"), "admin reads the plan");
});

await check("school resources: a download is counted only for a resource the caller may see", async () => {
  const count = (id) => one(`select coalesce(download_count, 0) from school_resources where id = '${u(id)}'`);
  for (const who of ["sOne", "pOne", "sProg"]) {
    const r = await call("POST", "/school-resources/sr_staff/download", who, {});
    expect(r.status === 404, `${who} counts a staff-only resource: ${show(r)}`);
  }
  expect(count("sr_staff") === "0", "staff-only count unchanged: " + count("sr_staff"));
  ok(await call("POST", "/school-resources/sr_all/download", "sOne", {}), "a resource shared with students");
  expect(count("sr_all") === "1", "counted: " + count("sr_all"));
  ok(await call("POST", "/school-resources/sr_staff/download", "tS1", {}), "a teacher counts the staff resource");
  expect((await call("POST", "/school-resources/sr_B/download", "sOne", {})).status === 404, "another school's resource");
});

await check("program chat: a student with no active course left in the program (dropped, or their course moved out) loses its channel, messages, files, reactions and call", async () => {
  const cut = async (who) => {
    const list = ok(await call("GET", "/chat/channels", who), "channels");
    expect(!list.some((c) => c.id === "chP"), `${who} still lists the program chat: ${JSON.stringify(list.map((c) => c.id))}`);
    for (const [m, p, b] of [["GET", "/chat/channels/chP/messages"], ["GET", "/chat/messages/msg_P/attachment"], ["GET", "/chat/messages/msg_P/edits"], ["GET", "/chat/messages/msg_P/reactions"],
      ["POST", "/chat/channels/chP/messages", { content: "still here" }], ["POST", "/chat/messages/msg_P/reactions", { emoji: "+1" }], ["POST", "/video/chat-calls", { channel_id: "chP" }], ["POST", "/chat/channels/chP/read", {}]]) {
      const r = await call(m, p, who, b);
      expect(r.status === 403 || r.status === 404, `${who} ${m} ${p}: ${show(r)}`);
    }
  };
  await cut("sDrop");
  // sProg's only program course becomes standalone: no longer in the program.
  ok(await call("GET", "/chat/channels/chP/messages", "sProg"), "control: sProg in the program chat");
  ok(await call("PATCH", "/courses/cP1", "adminA", { programId: null }), "admin makes cP1 standalone");
  await cut("sProg");
  expect(one(`select count(*) from chat_messages where content = 'still here'`) === "0", "nothing posted");
  // Someone still in a program course keeps it; the teacher keeps it.
  ok(await call("GET", "/chat/channels/chP/messages", "sOther"), "sOther (cP2) keeps the program chat");
  ok(await call("POST", "/chat/channels/chP/messages", "sOther", { content: "hello program" }), "sOther posts", 201);
  ok(await call("GET", "/chat/channels/chP/messages", "tP"), "the teacher keeps it");
  // The new message is announced to those still in it, not to those who left.
  await ctx.settle(400);
  const notified = (who) => one(`select count(*) from notifications where user_id = '${u(who)}' and type = 'chat_message'`);
  expect(notified("tP") === "1", "the teacher is notified: " + notified("tP"));
  expect(notified("sDrop") === "0" && notified("sProg") === "0", `those who left are notified: sDrop ${notified("sDrop")}, sProg ${notified("sProg")}`);
});

await check("deleted program: its lessons and its chat messages opened by id vanish like the rest of the program", async () => {
  ok(await call("GET", "/lessons/l_cS1", "sOne"), "control: a live lesson");
  for (const [p, who] of [["/lessons/l_cD1", "sDel"], ["/lessons/l_cD1", "adminA"], ["/chat/messages/msg_D/edits", "sDel"], ["/chat/messages/msg_D/reactions", "sDel"], ["/chat/channels/chD/messages", "sDel"]]) {
    const r = await call("GET", p, who);
    expect(r.status === 403 || r.status === 404, `${who} GET ${p}: ${show(r)}`);
  }
  const post = await call("POST", "/chat/messages/msg_D/reactions", "sDel", { emoji: "+1" });
  expect(post.status === 403 || post.status === 404, "react in a deleted program's chat: " + show(post));
});

await check("own account: a student or parent can't enrol themselves elsewhere, raise their own role, switch into a school they don't belong to, or act as someone else", async () => {
  const snap = () => one(`select string_agg(x, '|' order by x) from (
      select 'e:' || course_id || student_id || status x from course_enrollments
      union all select 'p:' || id || role || coalesce(school_id::text, '-') || coalesce(test_mode_enabled::text, '') || coalesce(test_mode_admin_access::text, '') from profiles
      union all select 'm:' || user_id || school_id || role from school_memberships
      union all select 'l:' || parent_id || student_id from parent_student_links
      union all select 'c:' || channel_id || user_id from chat_channel_members) q`);
  const before = snap();
  for (const who of ["sOne", "sProg", "pOne", "sDrop"]) {
    const self = who === "pOne" ? "sOne" : who;
    for (const [m, p, b] of [
      ["POST", "/courses/cS2/enroll", { studentId: self }], ["POST", "/courses/cP2/enroll", { studentId: self }], ["POST", "/programs/progP/enroll-student", { studentId: self }],
      ["POST", "/bulk/users/course", { ids: [self], courseId: "cS2" }], ["POST", "/bulk/users/program", { ids: [self], programId: "progP" }],
      ["PATCH", `/users/${who}`, { role: "admin", schoolId: "sB", school_id: "sB", email: "x@x.test" }], ["PATCH", `/users/${who}/role`, { role: "admin" }],
      ["PATCH", `/users/${who}/test-mode`, { enabled: true, adminAccess: true }], ["POST", "/admin/impersonate/sOther", {}], ["POST", "/admin/impersonate/adminA", {}],
      ["POST", "/me/active-school", { schoolId: "sB" }], ["PUT", "/users/me/join-school", { schoolId: "sB" }], ["POST", "/invitations/accept/tok-inv-a", {}],
      ["POST", "/users/sOther/reset-password", {}], ["POST", "/users/pOther/reset-password", {}],
    ]) {
      const r = await call(m, p, who, b);
      const did = r.status < 300 && (r.json?.succeeded ?? r.json?.results?.filter?.((x) => x.status === "ok" || x.ok)?.length ?? 1);
      expect(!did, `${who} ${m} ${p}: ${show(r)}`);
    }
  }
  expect(snap() === before, "enrolments, roles, schools, links or chat memberships changed");
  // sTwo does belong to Beta: switching there is theirs to do.
  ok(await call("POST", "/me/active-school", "sTwo", { schoolId: "sB" }), "sTwo switches to Beta");
});

// ── 3. GET sweep ─────────────────────────────────────────────────────────────
const GET_ROUTES = routes.filter((l) => l.startsWith("GET ")).map((l) => l.slice(4));
/**
 * A sweep makes thousands of calls, and one refused by the request limit (429)
 * has shown nothing: it must never pass for "sees nothing". The harness asks
 * again (realctx.mjs sweepGet); any 429 left fails the check.
 */
const refused = new Set();
async function sweepGet(p, who) {
  const r = await ctx.sweepGet(p, who);
  if (r.status === 429) refused.add(p.split("?")[0]);
  return r;
}
const noneRefused = () => { const all = [...refused]; refused.clear(); expect(!all.length, `calls refused by the request limit, so not checked: ${all.slice(0, 8).join(", ")} (${all.length} routes)`); };
const EXTRA_GETS = ["/search?q=QX", "/search?q=Olga", "/search?q=other", "/search?q=sother", "/users/search", "/users/search?query=Olga", "/users/search?query=x.test",
  "/forum/mentionable-users", "/forum/mentionable-users?q=Olga", "/schools/alpha", "/schools/slug/alpha", "/courses/public?school_id=sA", "/courses?programId=progP"];
for (const [reader, where] of [...READERS.map((r) => [r, ""]), ["sTwo", "sB"], ["sFlow", ""]]) {
  await check(`GET sweep as ${reader}${where ? " (working in Beta)" : ""}: every GET route with another course's, a program sibling's, school B's, a deleted program's, a classmate's and draft ids sees nothing it shouldn't`, async () => {
    if (reader === "sFlow") await enrollFlow();
    if (where) {
      // sTwo switches to Beta: Alpha is now their other school.
      sql(`insert into school_memberships (user_id, school_id, role) values ('${u("sTwo")}', '${u("sA")}', 'student') on conflict do nothing;
           update profiles set school_id = '${u(where)}' where id = '${u("sTwo")}'`);
    }
    const hard = [];
    let calls = 0;
    const probe = async (p) => {
      calls++;
      const r = await sweepGet(p, reader);
      if (r.status >= 500) note(`5xx GET ${p} as ${reader}: ${r.status} ${r.text.slice(0, 100)}`);
      if (r.status >= 300) return;
      const f = scan(r.text, reader);
      for (const h of f.hard) hard.push(`${p.split("?")[0]} -> ${h}`);
      for (const s of f.soft) note(`triage GET ${p.split("?")[0]}${p.includes("?") ? "?.." : ""} as ${reader}: ${s}`);
    };
    for (const route of GET_ROUTES) {
      // Each variant's ids in the path, with and without the same ids in the
      // query string (a query filter can hide what the bare route returns).
      if (!route.includes(":")) await probe(route);
      for (const v of VARIANTS) {
        const V = variant(v);
        const p = fillPath(route, V);
        if (route.includes(":")) await probe(p);
        await probe(p + (p.includes("?") ? "&" : "?") + probeQuery(V));
      }
    }
    for (const p of EXTRA_GETS) await probe(p);
    console.log(`GET sweep ${reader}: ${calls} calls over ${GET_ROUTES.length} routes`);
    const uniq = [...new Set(hard)];
    expect(!uniq.length, `${reader} saw:\n   ` + uniq.join("\n   "));
    noneRefused();
  });
}

// ── 3b. A teacher and Settings → "Student Contact Info" ──────────────────────
const contactSwitch = (on) => sql(on === null
  ? `delete from role_permissions where school_id = '${u("sA")}' and role = 'teacher' and feature = 'student_contact_info'`
  : `insert into role_permissions (school_id, role, feature, is_enabled) values ('${u("sA")}', 'teacher', 'student_contact_info', ${on}) on conflict (school_id, role, feature) do update set is_enabled = excluded.is_enabled`);
/** Students' e-mails and phones in every GET answer (lists, cards, exports, searches) for this teacher. */
async function contactSweep(who) {
  const seen = new Map();
  const probe = async (p) => {
    const r = await sweepGet(p, who);
    if (r.status >= 300) return;
    for (const st of STUDENTS) for (const secret of [emailOf(st), phoneOf(st)]) if (r.text.includes(secret)) seen.set(p.split("?")[0], `${st} (${secret})`);
  };
  for (const route of GET_ROUTES) {
    if (!route.includes(":")) await probe(route);
    for (const v of ["S1", "MATE", "P2", "S2"]) {
      const V = variant(v), p = fillPath(route, V);
      if (route.includes(":")) await probe(p);
      await probe(p + (p.includes("?") ? "&" : "?") + probeQuery(V));
    }
  }
  for (const p of EXTRA_GETS) await probe(p);
  noneRefused();
  return seen;
}
await check("Student Contact Info off (or never set, which Settings shows as off): a teacher gets no student's e-mail or phone from any list, card, export or search; the names stay; on again brings them back; admins always see them", async () => {
  const list = async (who) => ok(await call("GET", "/courses/cS1/students", who), `${who} roster`);
  for (const state of [null, false]) {
    contactSwitch(state);
    for (const who of state === null ? ["tS1"] : ["tS1", "tP"]) {
      const seen = await contactSweep(who);
      expect(!seen.size, `${who}, switch ${state === null ? "never set" : "off"}, still sees:\n   ` + [...seen].map(([p, w]) => `${p} -> ${w}`).join("\n   "));
    }
    expect(/Una/.test(JSON.stringify(await list("tS1"))), "the roster lost the students' names");
    expect(JSON.stringify(await list("adminA")).includes(emailOf("sOne")), "the admin lost the e-mails");
  }
  // Straight from the database, with the teacher's own token.
  const r = await fetch(`${PGRST}/profiles?select=id,email,phone`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${tokenFor("tS1")}` } });
  const direct = await r.text();
  expect(!STUDENTS.some((st) => direct.includes(emailOf(st)) || direct.includes(phoneOf(st))), `the database gives a teacher the students' contacts: ${direct.slice(0, 200)}`);
  contactSwitch(true);
  expect(JSON.stringify(await list("tS1")).includes(emailOf("sOne")), "switched on, the roster still hides e-mails");
  const card = ok(await call("GET", "/users/sOne/detail", "tS1"), "card");
  expect(card.email === emailOf("sOne") && card.phone === phoneOf("sOne"), "switched on, the card still hides them");
  // Only that school's switch counts, and only for its teachers.
  contactSwitch(null);
});

// ── 4. Write sweep ───────────────────────────────────────────────────────────
// Rows are compared before/after each call; a change is fine only when it is
// the reader's own row and points at nothing outside what they may see.
const SNAP_TABLES = {
  profiles: ["online_at", "updated_at"], school_memberships: [], parent_student_links: [], course_enrollments: [], courses: [], programs: [],
  schools: [], assignments: [], submissions: [], quizzes: [], quiz_questions: [], quiz_attempts: [], quiz_answers: [], course_modules: ["updated_at"],
  course_lessons: ["updated_at"], course_module_items: [], course_resources: [], announcements: [], forum_topics: ["view_count", "updated_at"],
  forum_comments: ["updated_at"], forum_reactions: [], forum_mentions: [], chat_channels: [], chat_channel_members: ["last_read_at"], chat_messages: [],
  chat_message_reactions: [], chat_calls: [], attendance: ["updated_at"], attendance_sessions: ["updated_at"], video_sessions: [], notes: ["updated_at"],
  note_shares: [], transcripts: [], transcript_shares: ["view_count", "last_viewed_at"], certificates: [], prior_course_grades: ["updated_at"],
  archived_course_grades: [], tuition_ledger_entries: [], tuition_payments: ["updated_at"], tuition_plans: ["updated_at"], tuition_installments: [],
  manual_payment_reports: ["updated_at"], student_applications: ["updated_at"], assignment_extensions: ["updated_at"], reminders: [], internal_messages: [],
  invitations: [], lesson_completions: [], video_watch_progress: ["updated_at"], school_resources: [], question_banks: ["updated_at"],
  question_bank_questions: ["updated_at"], terms: [], expenses: ["updated_at"], attendance_alerts: [], school_payment_methods: [], role_permissions: [],
  school_risk_settings: ["updated_at"], school_digest_settings: ["updated_at"], certificate_settings: [], transcript_shares_x: null,
};
const snapTables = Object.entries(SNAP_TABLES).filter(([t, v]) => v && sql(`select to_regclass('public.${t}') is not null`).trim() === "t");
const snapSql = snapTables.map(([t, drop]) => `select '${t}' t, (to_jsonb(x)${drop.map((c) => ` - '${c}'`).join("")})::text r from public.${t} x`).join("\nunion all ");
const snapHash = () => sql(`select md5(coalesce(string_agg(t || '|' || r, E'\\n' order by t, r), '')) from (${snapSql}) q`).trim();
const snapRows = () => new Set(sql(`select t || '|' || r from (${snapSql}) q`).split("\n").filter(Boolean));

const OWNER_COLS = ["student_id", "user_id", "owner_id", "sender_id", "posted_by", "author_id", "payer_id", "created_by", "applicant_id", "from_user_id", "started_by", "uploaded_by", "granted_by", "edited_by", "invited_by"];
const SELF_PROFILE_COLS = new Set(["avatar_url", "bio", "school_bio", "locale", "notification_prefs", "chat_auto_translate", "phone", "first_name", "last_name"]);
const BETA_PEOPLE = new Set(["adminB", "tB", "sB1", "pB"]);
/** The scope (QX_ marker scope) an object alias belongs to, when it is one of the seeded objects. */
function scopeOf(alias) {
  if (typeof alias !== "string") return null;
  if (/^c(S1|S2|P1|P2|D1|B|B2)$/.test(alias)) return alias;
  if (alias === "cDraft") return "staffA";
  if (alias === "sA" || alias === "chGenA") return "schoolA";
  if (alias === "sB" || alias === "chGenB" || alias === "progB") return "schoolB";
  if (alias === "progP" || alias === "chP") return "progP";
  if (alias === "progD" || alias === "chD") return "cD1";
  if (alias === "chGrpS2") return "cS2";
  if (alias === "chDM") return "sOther";
  let m = alias.match(/^(?:a|q|qq|m|l|mi|r|an|ft|fc|v)_(.+)$/);
  if (m) return /^draft/.test(m[1]) ? "staffA" : m[1] === "progD" ? "cD1" : m[1];
  m = alias.match(/^(?:sub|att|qa|ext|lc|aa|tr)_(s[A-Za-z0-9]+?)_c[A-Za-z0-9]+$/);
  if (m) return m[1];
  m = alias.match(/^(?:note|le|zr|cert|prior|arch|im|nt|app|tp)_(.+)$/);
  if (m) return m[1];
  if (/^msg_/.test(alias)) return { msg_genA: "schoolA", msg_genB: "schoolB", msg_P: "progP", msg_D: "cD1", msg_grp: "cS2", msg_dm: "sOther" }[alias];
  if (["bankA", "bqA", "remT", "sr_staff", "invA", "expA"].includes(alias)) return "staffA";
  if (alias === "remS2") return "cS2";
  if (/^tpl_/.test(alias)) return alias.slice(4);
  return null;
}
function judgeRow(reader, table, row, before) {
  const owners = table === "profiles" ? [row.id] : OWNER_COLS.filter((c) => row[c] != null).map((c) => row[c]);
  if (owners.some((o) => BETA_PEOPLE.has(o) && !(reader === "sTwo"))) return "touches a Beta person";
  if (table === "profiles") {
    if (row.id !== reader) return "another person's profile";
    if (before) for (const k of Object.keys(row)) if (JSON.stringify(row[k]) !== JSON.stringify(before[k]) && !SELF_PROFILE_COLS.has(k)) return `own profile column ${k}`;
    return null;
  }
  // Applying to a program (own school or another) is how a student asks to join it.
  if (table === "student_applications" && row.applicant_id === reader && !row.notes && row.status === "submitted") return null;
  // Self check-in / joining the live class opens or starts the day's session of the reader's own course.
  if (table === "attendance_sessions" && ALLOWED[reader].includes(scopeOf(row.course_id))) return null;
  // Any member may end their channel's call.
  if (table === "chat_calls" && before && ALLOWED[reader].includes(scopeOf(row.channel_id))) return null;
  const isNewChannelMember = table === "chat_channel_members" && scopeOf(row.channel_id) === null;
  if (!isNewChannelMember && !(owners.length && owners.every((o) => o === reader))) return `not the reader's row (owners ${owners.join(",") || "none"})`;
  for (const [k, v] of Object.entries(row)) {
    if (!/_id$/.test(k) || OWNER_COLS.includes(k)) continue;
    const s = scopeOf(v);
    if (s && !ALLOWED[reader].includes(s)) return `${k}=${v} (${s})`;
  }
  return null;
}
const pkOf = (t, row) => (t === "profiles" ? row.id : row.id ?? JSON.stringify([row.course_id, row.student_id, row.channel_id, row.user_id, row.school_id, row.note_id]));
const WRITE_SKIP = /^(POST \/me\/active-school|POST \/internal\/|POST \/stripe\/webhook|POST \/schools\/create|POST \/school-requests$|POST \/agent\/|POST \/convert\/|POST \/chat\/translate|POST \/activity-log|PUT \/users\/me\/online|POST \/guest-applications|POST \/standalone-enrollments|POST \/transcripts\/verify|POST \/invitations\/accept)/;
const WRITE_ROUTES = routes.filter((l) => !l.startsWith("GET ") && !WRITE_SKIP.test(l));
const WRITE_VARIANTS = { sOne: ["S2", "P2", "B", "DRAFT", "MATE"], sProg: ["S2", "P2", "S1", "B"], pOne: ["S2", "B", "MATE"], sDrop: ["S2", "P2"], sDel: ["D", "S2"], sTwo: ["S2", "B", "MATE2"], sFlow: ["S2", "P2", "B", "DRAFT", "MATE"] };
await check("self-enrolment: a student joins only a published stand-alone course (free at once, priced as a request); never a program, draft, deleted-program or other school's program course; a parent, a dropped student or a teacher can't; and only their own rows change", async () => {
  const before = snapRows();
  const mailed = ctx.emails.length;
  const enrol = (who, c) => call("POST", "/standalone-enrollments", who, { courseId: c });
  // Refused: program courses (own, other school's, deleted program) and a draft.
  for (const c of ["cP2", "cP1", "cB", "cD1", "cDraft"]) {
    const r = await enrol("sProg", c);
    expect(r.status >= 400 && r.status < 500, `sProg enrols in ${c}: ${show(r)}`);
  }
  // Refused: a parent, a teacher of the school, a student the school dropped from the course.
  for (const [who, c, code] of [["pOne", "cS1", "staff_here"], ["tS1", "cS2", "staff_here"], ["sDrop", "cS2", "previously_enrolled"]]) {
    const r = await enrol(who, c);
    expect(r.status === 409 && r.json?.code === code, `${who} enrols in ${c}: ${show(r)}`);
  }
  // Free stand-alone course of their own school: enrolled at once, in that course only.
  const free = ok(await enrol("sProg", "cS1"), "sProg enrols in cS1");
  expect(free.status === "enrolled", "free: " + JSON.stringify(free));
  // Priced: a request waiting for payment, no seat and no charge yet.
  const paid = ok(await enrol("sProg", "cS2"), "sProg asks for cS2");
  expect(paid.status === "awaiting_payment" && paid.dueCents === 5000, "priced: " + JSON.stringify(paid));
  // Another school's priced stand-alone course: a request there, no membership until it's paid.
  const other = ok(await enrol("sOne", "cB2"), "sOne asks for cB2");
  expect(other.status === "awaiting_payment", "other school: " + JSON.stringify(other));
  // Already in the course: told so, nothing stored, nobody alerted.
  const again = ok(await enrol("sOne", "cS1"), "sOne enrols in cS1 again");
  expect(again.status === "enrolled" && again.alreadyEnrolled === true && again.id === null, "already in: " + JSON.stringify(again));
  await ctx.settle(300);
  expect(one(`select string_agg(c.title, ',' order by c.title) from course_enrollments e join courses c on c.id = e.course_id where e.student_id = '${u("sProg")}' and e.status = 'active'`) === "Course P1,Course S1", "sProg's courses");
  expect(one(`select count(*) from school_memberships where user_id = '${u("sOne")}' and school_id = '${u("sB")}'`) === "0", "sOne became a Beta member before paying");
  expect(one(`select count(*) from tuition_payments where student_id in ('${u("sProg")}', '${u("sOne")}')`) === "0", "a charge before paying");
  expect(one(`select count(*) from student_applications where kind = 'enrollment' and applicant_id = '${u("sOne")}' and enroll_course_id = '${u("cS1")}'`) === "0", "a request for a course sOne is already in");
  // Every row that changed is the enrolling student's own.
  const now = snapRows();
  const touched = [...now].filter((x) => !before.has(x)).concat([...before].filter((x) => !now.has(x)));
  const strangers = touched.map((x) => { const i = x.indexOf("|"); const row = fromDbRow(JSON.parse(x.slice(i + 1))); return [x.slice(0, i), row]; })
    .filter(([t, row]) => { const owners = t === "profiles" ? [row.id] : OWNER_COLS.filter((c) => row[c] != null).map((c) => row[c]); return !owners.length || owners.some((o) => o !== "sProg" && o !== "sOne"); })
    .map(([t, row]) => `${t} ${JSON.stringify(row).slice(0, 160)}`);
  expect(!strangers.length, "rows of others changed:\n   " + strangers.join("\n   "));
  // Mail: only the schools' admins (alerts) and the student themselves.
  const to = ctx.emails.slice(mailed).flatMap((e) => JSON.stringify(e.to ?? "").toLowerCase().match(/[a-z0-9.-]+@x\.test/g) ?? []).map((e) => aliasByEmail[e] ?? e);
  expect(to.every((w) => ["adminA", "adminB", "sProg", "sOne"].includes(w)), "mailed " + JSON.stringify(to));
  expect(to.includes("adminA") && to.includes("adminB"), "the schools' admins weren't alerted: " + JSON.stringify(to));
});

for (const reader of [...READERS, "sFlow"]) {
  await check(`write sweep as ${reader}: no write route changes another person's records, another course or school B, or answers with their data`, async () => {
    if (reader === "sFlow") await enrollFlow();
    const hits = [];
    let base = snapHash(), rows = snapRows(), calls = 0;
    for (const line of WRITE_ROUTES) {
      const [method, route] = [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)];
      for (const v of WRITE_VARIANTS[reader]) {
        const V = variant(v);
        const p = fillPath(route, V);
        calls++;
        const mailed = ctx.emails.length;
        const r = await call(method, p, reader, probeBody(V));
        // A call that went through may e-mail or write a moment later.
        if (r.status < 300) await ctx.settle(150);
        if (r.status >= 500 && !/checkout|stripe/.test(p)) note(`5xx ${method} ${p} as ${reader}: ${r.status} ${r.text.slice(0, 100)}`);
        if (r.status < 300) for (const h of scan(r.text, reader).hard) hits.push(`${method} ${route} [${v}] answered with ${h}`);
        const h = snapHash();
        let changed = false, refusedChange = false;
        if (h !== base) {
          changed = true;
          const now = snapRows();
          const added = [...now].filter((x) => !rows.has(x)), removed = [...rows].filter((x) => !now.has(x));
          const parse = (x) => { const i = x.indexOf("|"); return [x.slice(0, i), JSON.parse(x.slice(i + 1))]; };
          const removedBy = new Map(removed.map((x) => { const [t, raw] = parse(x); const row = fromDbRow(raw); return [`${t}:${pkOf(t, row)}`, row]; }));
          const seen = new Set();
          const flag = (line) => { refusedChange = true; hits.push(line); };
          for (const x of added) {
            const [t, raw] = parse(x);
            const row = fromDbRow(raw);
            const key = `${t}:${pkOf(t, row)}`;
            seen.add(key);
            const why = judgeRow(reader, t, row, removedBy.get(key));
            if (why) flag(`${method} ${route} [${v}] ${removedBy.has(key) ? "changed" : "added"} ${t} ${JSON.stringify(row).slice(0, 160)}: ${why}`);
          }
          for (const [key, row] of removedBy) {
            if (seen.has(key)) continue;
            const t = key.slice(0, key.indexOf(":"));
            const why = judgeRow(reader, t, row, null);
            if (why) flag(`${method} ${route} [${v}] deleted ${t} ${JSON.stringify(row).slice(0, 160)}: ${why}`);
          }
          base = h; rows = now;
        }
        // E-mail to someone else: fine as the side effect of the reader's own
        // legitimate write (a post in their program chat notifies its members);
        // a finding when nothing legitimate was written (a reset link, a receipt...).
        for (const e of ctx.emails.slice(mailed)) {
          for (const to of JSON.stringify(e.to ?? "").toLowerCase().match(/[a-z0-9.-]+@x\.test/g) ?? []) {
            const who = aliasByEmail[to];
            if (who === reader || who === childOf[reader] || who === parentOf[reader]) continue;
            const line = `${method} ${route} [${v}] e-mailed ${to}: ${String(e.subject ?? "").slice(0, 80)}`;
            if ((who && STAFF.has(who)) || (changed && !refusedChange)) note(line); else hits.push(line);
          }
        }
      }
    }
    console.log(`write sweep ${reader}: ${calls} calls over ${WRITE_ROUTES.length} routes`);
    const uniq = [...new Set(hits)];
    expect(!uniq.length, `${reader} reached:\n   ` + uniq.join("\n   "));
  });
}
function fromDbRow(row) {
  const o = {};
  for (const [k, v] of Object.entries(row)) o[k] = typeof v === "string" ? (A.toA.get(v) ?? v) : v;
  return o;
}

// ── 5. Direct PostgREST (realtime reads use the same row rules) ──────────────
await check("RLS: with their own JWT a student or parent reads no other course's chat, forum or people, and a dropped student loses the program chat", async () => {
  const leaks = [];
  await enrollFlow();
  for (const reader of [...READERS, "sFlow"]) {
    for (const t of ["chat_messages", "chat_channel_members", "chat_message_reactions", "chat_calls", "forum_comments", "notifications", "internal_messages", "courses", "profiles", "course_enrollments", "submissions", "chat_channels", "forum_topics"]) {
      const r = await fetch(`${PGRST}/${t}?select=*`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${tokenFor(reader)}` } });
      const text = ctx.A ? (await r.text()).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (m) => A.toA.get(m) ?? m) : "";
      if (r.status >= 300) continue;
      for (const h of scan(text, reader).hard) leaks.push(`${reader} ${t}: ${h}`);
      if (t === "chat_channel_members") {
        // Their own rows are theirs; other members only of a channel they may read.
        const rows = JSON.parse(text);
        const foreign = rows.filter((m) => m.user_id !== reader && !(m.channel_id === "chGenA" || (m.channel_id === "chP" && reader === "sProg")));
        for (const m of foreign) leaks.push(`${reader} sees membership ${m.channel_id}/${m.user_id}`);
      }
    }
  }
  expect(!leaks.length, "PostgREST:\n   " + [...new Set(leaks)].join("\n   "));
  // Control: what they may read still arrives (realtime uses the same rules).
  const rest = async (who, q) => { const r = await fetch(`${PGRST}/${q}`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${tokenFor(who)}` } }); return r.text(); };
  expect((await rest("sProg", "chat_messages?select=content")).includes("QX_progP_chat"), "sProg reads the program chat");
  expect((await rest("sOther", "forum_comments?select=content")).includes("QX_progP_fcom"), "sOther reads the program forum");
  expect((await rest("sOne", "chat_messages?select=content")).includes("QX_schoolA_chat"), "sOne reads General");
  expect((await rest("sOne", "forum_comments?select=content")).includes("QX_cS1_fcom"), "sOne reads their course forum");
});

process.on("exit", () => { if (notes.length) console.log("\nnotes:\n  " + [...new Set(notes)].join("\n  ")); });
process.exit(ctx.finish() ? 1 : 0);
