// The owner's decisions of 2026-12-26 (docs/sweeps/2026-12-24.md section 5, numbers 6 to 12), on the REAL stack:
//   closed:   a closed program takes nobody new (applications, enrolling, inviting, joining); what was sent before can be decided
//   quizzes:  an unpublished quiz counts in no grade anywhere, and counts again once it is published again
//   left:     grades of students who left the course: as they were, read only, for a year
//   digest:   progress e-mails go to parents with a link AND a place in the school
//   chat:     deleting a direct conversation hides it for oneself only
//   groups:   students and parents make groups of 20 people at most
//   dropped:  a certificate for a course the student dropped asks first
//   node suites/agreed-rules/run.mjs [filter]
import { readFileSync } from "node:fs";
import { makeCtx } from "../../realctx.mjs";
import { ANON_KEY, tokenFor } from "../../harness.mjs";
import { PGRST } from "../../config.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

function seedObject() {
  const S = coreSeed();
  S.schools[0].applications_open = true;
  S.profiles.push(
    // teacher at Alpha and student at Beta; a parent (working at Beta) of a child at Alpha; the platform's people; a role without a school
    { id: "mm", role: "teacher", school_id: "sA", first_name: "Max", last_name: "Multi", email: "mm@x.test" },
    { id: "pX", role: "parent", school_id: "sB", first_name: "Paz", last_name: "Elsewhere", email: "px@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "orph", role: "teacher", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
    { id: "boss", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "boss@x.test" },
    { id: "loner", role: null, school_id: null, first_name: "Lou", last_name: "Loner", email: "loner@x.test" },
  );
  S.programs = [
    { id: "pOpen", school_id: "sA", name: "Diploma", is_active: true },
    { id: "pShut", school_id: "sA", name: "Old Diploma", is_active: false },
  ];
  S.courses.push(
    { id: "cOpen", school_id: "sA", teacher_id: "tA", title: "Algebra", is_published: true, program_id: "pOpen" },
    { id: "cShut", school_id: "sA", teacher_id: "tA", title: "Old Algebra", is_published: true, program_id: "pShut" },
  );
  S.student_applications = []; S.application_course_selections = []; S.application_form_responses = []; S.application_email_codes = [];
  return S;
}

const ctx = await makeCtx({
  name: "agreed-rules",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    ctx.sql(`insert into school_memberships (user_id, school_id, role)
               select id, school_id, role from profiles where school_id is not null and role in ('admin','teacher','staff','student','parent')
             on conflict (user_id, school_id) do nothing;
             insert into school_memberships (user_id, school_id, role) values ('${q("mm")}', '${q("sB")}', 'student') on conflict do nothing;`);
  },
});
const { call, check, expect, ok, show, sql, A, emails, settle } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const n = (q) => Number(one(q));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let ipN = 0;
const nextIp = () => ({ "X-Forwarded-For": `10.77.0.${(ipN++ % 250) + 1}` });
const shut = (r, what) => expect(r.status === 409 && r.json?.code === "program_closed", `${what}: ${show(r)}`);
const close = (id, by = "adminA", isActive = false) => call("PATCH", `/programs/${id}`, by, { isActive });

// ── A closed program takes nobody new ───────────────────────────────────────
async function ticket(email) {
  const ip = nextIp();
  ok(await call("POST", "/guest-applications/send-code", null, { email, schoolId: "sA" }, ip), "send code");
  const code = emails.filter((m) => m.to === email).map((m) => /\b(\d{6})\b/.exec(m.subject)?.[1]).filter(Boolean).at(-1);
  return ok(await call("POST", "/guest-applications/verify-code", null, { email, code }, ip), "verify").verificationToken;
}
const apps = () => n(`select count(*) from student_applications`);
const takes = (who, course) => n(`select count(*) from course_enrollments where student_id='${u(who)}' and course_id='${u(course)}' and status='active'`);

await check("closed: applying to it, or to one of its courses, is refused signed in, as a guest and as a sponsor, and stores nothing", async () => {
  sql(`insert into school_giving_settings (school_id, sponsorship_enabled, sponsor_min_percent) values ('${u("sA")}', true, 50) on conflict do nothing`);
  for (const what of [{ programId: "pShut" }, { courseIds: ["cShut"] }, { programId: "pShut", courseIds: ["cShut"] }, { courseIds: ["cA2", "cShut"] }, { programId: "pOpen", courseIds: ["cOpen", "cShut"] }]) {
    for (const who of ["loner", "sB1", "s3", "mm"]) shut(await call("POST", "/applications", who, { schoolId: "sA", ...what }), `${who} ${JSON.stringify(what)}`);
  }
  const t = await ticket("gina@x.test");
  const guest = { verificationToken: t, firstName: "Gina", lastName: "Guest", schoolId: "sA", locale: "en" };
  shut(await call("POST", "/guest-applications", null, { ...guest, courseIds: ["cShut"] }, nextIp()), "guest");
  shut(await call("POST", "/guest-applications", null, { ...guest, courseIds: ["cShut"], sponsorship: { student: { firstName: "Stella", lastName: "Star", email: "stella@x.test" }, phone: "+1 555 010 2030", relationship: "friend", percent: 80, responsible: true } }, nextIp()), "sponsor");
  expect(apps() === 0, "something was stored");
  // The confirmed address isn't used up: they choose another program and send it.
  expect((await call("POST", "/guest-applications", null, { ...guest, programId: "pOpen", courseIds: ["cOpen"] }, nextIp())).status === 201, "the open one");
  expect((await call("POST", "/applications", "loner", { schoolId: "sA", courseIds: ["cA2"] })).status === 201, "a stand-alone course");
});

await check("closed: the public pages offer neither the program nor its courses, and do again once it is open", async () => {
  const ids = async () => ({ c: ok(await call("GET", "/courses/public?school_id=sA", null), "courses").map((c) => c.id), p: ok(await call("GET", "/schools/sA/admissions/public", null), "programs").programs.map((p) => p.id) });
  let v = await ids();
  expect(!v.c.includes("cShut") && v.c.includes("cOpen") && v.c.includes("cA") && same(v.p, ["pOpen"]), JSON.stringify(v));
  ok(await close("pShut", "adminA", true), "open again");
  v = await ids(); expect(v.c.includes("cShut") && v.p.includes("pShut"), "back " + JSON.stringify(v));
});

await check("closed: an application sent before it closed can still be decided, and there is nothing to pay until it is", async () => {
  const a = ok(await call("POST", "/applications", "loner", { schoolId: "sA", programId: "pOpen", courseIds: ["cOpen"] }), "apply", 201);
  const b = ok(await call("POST", "/applications", "sB1", { schoolId: "sA", courseIds: ["cOpen"] }), "apply 2", 201);
  sql(`update student_applications set fee_status='awaiting_payment', fee_amount_cents=2500, fee_currency='usd' where id='${b.id}'`);
  ok(await close("pOpen"), "close");
  shut(await call("POST", `/applications/${b.id}/fee-checkout`, "sB1", {}), "fee checkout");
  const s = ok(await call("GET", `/applications/${b.id}/summary`, "sB1"), "summary"); expect(s.programClosed === true && s.fee.status === "awaiting_payment", JSON.stringify(s));
  ok(await call("PATCH", `/applications/${a.id}/status`, "adminA", { status: "approved" }), "approve");
  expect(takes("loner", "cOpen") === 1, "enrolled by the approval");
  ok(await call("PATCH", `/applications/${b.id}/status`, "adminA", { status: "rejected" }), "decline");
  expect(ok(await call("GET", `/applications/${a.id}/summary`, "loner"), "decided").programClosed === false, "approved: nothing to say");
});

await check("closed: the school or program closes, or its opening time comes, between opening the form and sending it: what counts is the moment it is sent, for everyone", async () => {
  sql(`insert into school_giving_settings (school_id, sponsorship_enabled, sponsor_min_percent) values ('${u("sA")}', true, 50) on conflict do nothing`);
  const people = (i) => ({ firstName: "Gina", lastName: "Guest", schoolId: "sA", programId: "pOpen", locale: "en" });
  const sponsorship = (i) => ({ student: { firstName: "Stella", lastName: "Star", email: `stella${i}@x.test` }, phone: "+1 555 010 2030", relationship: "friend", percent: 80, responsible: true });
  const all = async (i, tickets) => ({
    signed: await call("POST", "/applications", "loner", { schoolId: "sA", programId: "pOpen" }),
    guest: await call("POST", "/guest-applications", null, { ...people(i), verificationToken: tickets[0] }, nextIp()),
    sponsor: await call("POST", "/guest-applications", null, { ...people(i), verificationToken: tickets[1], sponsorship: sponsorship(i) }, nextIp()),
  });
  const soon = `now() + interval '1 hour'`, A1 = u("sA"), P = u("pOpen");
  const open = () => sql(`update schools set applications_open=true, applications_open_at=null where id='${A1}'; update programs set is_active=true, opens_at=null, closed_at=null where id='${P}'`);
  let i = 0;
  // The admin sets the time, it comes, and the form opened before is sent.
  const comes = async (method, path, body, field) => { ok(await call(method, path, "adminA", { ...body, [field]: new Date(Date.now() + 1200).toISOString() }), "plan the opening"); await new Promise((r) => setTimeout(r, 1500)); };
  for (const [what, change, taken] of [
    ["school closed", `update schools set applications_open=false where id='${A1}'`, false],
    ["school opens in an hour", `update schools set applications_open=false, applications_open_at=${soon} where id='${A1}'`, false],
    ["school's time has come", () => comes("PATCH", "/schools/sA", { applicationsOpen: false }, "applicationsOpenAt"), true],
    ["program closed", `update programs set is_active=false where id='${P}'`, false],
    ["program opens in an hour", `update programs set is_active=false, opens_at=${soon} where id='${P}'`, false],
    ["program's time has come", () => comes("PATCH", "/programs/pOpen", { isActive: false }, "opensAt"), true],
    ["program's time has come, the school is closed", async () => { sql(`update schools set applications_open=false where id='${A1}'`); await comes("PATCH", "/programs/pOpen", { isActive: false }, "opensAt"); }, false],
    ["program deleted", `update programs set deleted_at=now(), purge_after=now()+interval '9 days' where id='${P}'`, false],
    ["school suspended", `update schools set is_active=false where id='${A1}'`, false],
    ["school archived", `update schools set deleted_at=now() where id='${A1}'`, false],
  ]) {
    i++; const tickets = [await ticket(`w${i}a@x.test`), await ticket(`w${i}b@x.test`)];
    if (typeof change === "string") sql(change); else await change(); globalThis.__resetDeletedPrograms?.(); const had = apps();
    const r = await all(i, tickets);
    for (const [who, x] of Object.entries(r)) expect(taken ? x.status === 201 : x.status >= 400 && x.status < 500, `${what}, ${who}: ${show(x)}`);
    expect(apps() - had === (taken ? 3 : 0), `${what}: ${apps() - had} stored`);
    open(); sql(`update schools set is_active=true, deleted_at=null where id='${A1}'; update programs set deleted_at=null, purge_after=null where id='${P}'`); globalThis.__resetDeletedPrograms?.();
    // The refused guests' confirmation still works once it is open.
    if (!taken) { const back = await all(i, tickets); for (const [who, x] of Object.entries(back)) expect(x.status === 201, `${what}, open again, ${who}: ${show(x)}`); }
  }
});

await check("closed: nobody is added to it (program, course, both in bulk, import), or invited into it; the open one works", async () => {
  shut(await call("POST", "/programs/pShut/enroll-student", "adminA", { studentId: "s3" }), "program");
  for (const who of ["adminA", "tA"]) shut(await call("POST", "/courses/cShut/enroll", who, { studentId: "s3" }), "course by " + who);
  shut(await call("POST", "/bulk/users/program", "adminA", { ids: ["s3"], programId: "pShut" }), "bulk program");
  shut(await call("POST", "/bulk/users/course", "adminA", { ids: ["s3"], courseId: "cShut" }), "bulk course");
  shut(await call("POST", "/invitations", "adminA", { email: "new@x.test", role: "student", programId: "pShut" }), "invite");
  const bulk = await call("POST", "/invitations/bulk", "adminA", { rows: [{ email: "new1@x.test", role: "student", programId: "pShut" }, { email: "new2@x.test", role: "student", programId: "pOpen" }] });
  expect(bulk.json.results[0].code === "program_closed" && bulk.json.results[1].success, show(bulk));
  for (const row of [{ name: "New Kid", email: "kid@x.test", program: "Old Diploma" }, { name: "New Kid", email: "kid@x.test", courses: "Old Algebra" }, { email: "s3@x.test", program: "Old Diploma" }]) {
    const v = ok(await call("POST", "/bulk-import/students/validate", "adminA", { rows: [row] }), "import check");
    expect(v.rows[0].errorCodes.some((e) => e.code === "program_closed"), JSON.stringify(v.rows[0]));
  }
  expect(takes("s3", "cShut") === 0 && n(`select count(*) from invitations where program_id='${u("pShut")}'`) === 0, "someone got in");
  ok(await call("POST", "/programs/pOpen/enroll-student", "adminA", { studentId: "s3" }), "open one");
  // Another school's admin learns nothing about it.
  const other = await call("POST", "/programs/pShut/enroll-student", "adminB", { studentId: "sB1" }); expect(other.status === 404, show(other));
});

await check("closed: an invitation sent before it closed says so, joins nobody halfway, and works once it is open again", async () => {
  ok(await call("POST", "/invitations", "adminA", { email: "loner@x.test", role: "student", programId: "pOpen" }), "invite", 201);
  const [token, id] = one(`select token || '|' || id from invitations where email='loner@x.test'`).split("|");
  ok(await close("pOpen"), "close");
  shut(await call("GET", `/invitations/accept/${token}`, null), "look");
  shut(await call("POST", `/invitations/accept/${token}`, "loner", {}), "accept");
  shut(await call("POST", `/invitations/${id}/send`, "adminA", {}), "send again");
  expect(one(`select coalesce(school_id::text,'none') from profiles where id='${u("loner")}'`) === "none" && one(`select status from invitations where id='${id}'`) === "pending", "half joined");
  ok(await close("pOpen", "adminA", true), "open");
  ok(await call("POST", `/invitations/accept/${token}`, "loner", {}), "accept"); expect(takes("loner", "cOpen") === 1, "enrolled");
  // A staff invitation has nothing to do with it.
  ok(await call("POST", "/invitations", "adminA", { email: "orph@x.test", role: "staff" }), "staff", 201);
});

// ── An unpublished quiz counts in no grade ──────────────────────────────────
// s1 in cA: an essay 90/100, quiz "Kept" 10/10, quiz "Pulled" 0/100. With it 47.6%, without 90.9%.
const Q = "00000000-0000-4000-a000-0000000000b1", QK = "00000000-0000-4000-a000-0000000000b2", ES = "00000000-0000-4000-a000-0000000000b3";
const WITH = 47.6, WITHOUT = 90.9;
function graded(who = "s1") {
  sql(`insert into assignments (id, course_id, title, is_published, points_possible) values ('${ES}', '${u("cA")}', 'Essay', true, 100);
       insert into submissions (assignment_id, student_id, status, grade, submitted_at, graded_at) values ('${ES}', '${u(who)}', 'graded', 90, now(), now());
       insert into transcripts (student_id, course_id, assignment_id, grade, graded_at) values ('${u(who)}', '${u("cA")}', '${ES}', '90', now());
       insert into quizzes (id, course_id, title, is_published, release_scores_immediately) values ('${QK}', '${u("cA")}', 'Kept', true, true), ('${Q}', '${u("cA")}', 'Pulled', true, true);
       insert into quiz_attempts (quiz_id, student_id, status, score, earned_points, total_points, submitted_at) values
         ('${QK}', '${u(who)}', 'graded', 100, 10, 10, now()), ('${Q}', '${u(who)}', 'graded', 50, 50, 100, now() - interval '1 hour'), ('${Q}', '${u(who)}', 'graded', 0, 0, 100, now());
       insert into quiz_questions (quiz_id, question_text, question_type, options, correct_answer, points) values ('${Q}', 'Two?', 'multiple_choice', '[{"id":"a","text":"1"},{"id":"b","text":"2"}]', '"b"', 100)`);
}
const figures = {
  gradebook: async () => ok(await call("GET", "/gradebook?course_id=cA", "tA"), "gradebook").students.find((x) => x.student_id === "s1").course_average,
  "own transcript": async () => ok(await call("GET", "/transcript/s1", "s1"), "transcript").courses.find((c) => c.id === "cA").courseAverage,
  "transcript for the school": async () => ok(await call("GET", "/transcript/s1", "adminA"), "transcript").overallPercent,
  "student's home": async () => ok(await call("GET", "/dashboard/student/stats", "s1"), "stats").averageGrade,
  "progress report": async () => ok(await call("GET", "/students/s1/progress-report", "tA"), "report").summary.averageGrade,
  "a parent's progress report": async () => ok(await call("GET", "/students/s1/progress-report", "p1"), "report").summary.averageGrade,
  "shared transcript": async () => {
    const s = ok(await call("POST", "/transcripts/shares", "adminA", { studentId: "s1", expiresInDays: 7 }), "share", 201);
    const v = ok(await call("POST", "/transcripts/verify", null, { code: s.code ?? s.share?.code }, nextIp()), "verify");
    return v.courses.find((c) => c.title === "CA" || c.finalPercent !== null)?.finalPercent;
  },
};
const everywhere = async (want, when) => { for (const [name, read] of Object.entries(figures)) { const got = await read(); expect(got === want, `${when}, ${name}: ${got}, not ${want}`); } };
const digestSays = async () => ok(await call("POST", "/parent-digest/preview", "adminA", { studentId: "s1" }), "digest").inApp.body.replace(/,/g, ".");

await check("quizzes: unpublished, one counts in no average, transcript, report, digest or analytics; published again it does", async () => {
  graded();
  await everywhere(WITH, "published");
  const before = JSON.stringify(await digestSays()); expect(before.includes("47.6"), before);
  const asked = await call("PUT", `/quizzes/${Q}`, "tA", { is_published: false });
  expect(asked.status === 409 && asked.json.code === "quiz_has_results" && asked.json.students === 1, `asks first: ${show(asked)}`);
  expect(one(`select is_published from quizzes where id='${Q}'`) === "t", "unpublished without an answer");
  ok(await call("PUT", `/quizzes/${Q}`, "tA", { is_published: false, confirmUnpublish: true }), "unpublish");
  await everywhere(WITHOUT, "unpublished");
  const after = JSON.stringify(await digestSays()); expect(after.includes("90.9") && !after.includes("47.6"), after);
  const an = ok(await call("GET", "/analytics/teacher", "tA"), "analytics").courses.find((c) => c.course_id === "cA"); expect(an.quiz_avg_score === 100, `analytics: ${JSON.stringify(an)}`);
  const told = ok(await call("GET", "/gradebook?course_id=cA", "tA"), "gradebook").unpublished_quizzes;
  expect(told.length === 1 && told[0].title === "Pulled" && told[0].students === 1, `the teacher is told: ${JSON.stringify(told)}`);
  ok(await call("POST", `/quizzes/${Q}/publish`, "tA"), "publish");
});

await check("quizzes: a certificate looks at the grade without it, and so does the copy kept when the course is deleted", async () => {
  graded();
  ok(await call("PUT", "/certificates/settings", "adminA", { enabled: true, issueMode: "approval", passPercent: 70, title: "Certificate", bodyTemplate: "{{student_name}} finished {{course_name}}", accentColor: "#112233", signatories: [] }), "certificates on");
  const waiting = async () => ok(await call("GET", "/certificates/pending", "adminA"), "pending").pending.filter((x) => x.studentId === "s1" && x.courseId === "cA");
  expect((await waiting()).length === 0, "47.6% passes 70%");
  sql(`update quizzes set is_published = false where id='${Q}'`);
  ok(await call("PUT", "/certificates/settings", "adminA", { enabled: true, issueMode: "approval", passPercent: 71, title: "Certificate", bodyTemplate: "{{student_name}} finished {{course_name}}", accentColor: "#112233", signatories: [] }), "a fresh list");
  const w = await waiting(); expect(w.length === 1 && w[0].finalPercent === WITHOUT, JSON.stringify(w));
  sql(`select purge_course('${u("cA")}')`);
  expect(Number(one(`select final_percent from archived_course_grades where student_id='${u("s1")}' and course_id_snapshot='${u("cA")}'`)) === WITHOUT, "the kept copy");
});

await check("quizzes: no question when nobody has a result; only who runs the course may ask, and learns nothing else", async () => {
  graded();
  sql(`delete from quiz_attempts where quiz_id='${Q}'; insert into quiz_attempts (quiz_id, student_id, status, score, earned_points, total_points, submitted_at) values ('${Q}', '${u("sDrop")}', 'graded', 1, 1, 100, now()), ('${Q}', '${u("s2")}', 'in_progress', null, null, null, null)`);
  for (const who of ["s1", "p1", "tB", "adminB", "orph", "sup", "mm"]) { const r = await call("PUT", `/quizzes/${Q}`, who, { is_published: false }); expect(r.status === 403 || r.status === 404, `${who}: ${show(r)}`); }
  ok(await call("PUT", `/quizzes/${Q}`, "tA", { is_published: false }), "nobody here has a result: no question");
  expect(ok(await call("GET", "/gradebook?course_id=cA", "adminA"), "gradebook").unpublished_quizzes.length === 0, "nothing to tell");
});

// ── Deleting a direct conversation hides it for oneself only ───────────────
const dm = async (from, to) => { const r = await call("POST", "/chat/channels", from, { type: "direct", memberIds: [to] }); expect(r.status === 200 || r.status === 201, `open: ${show(r)}`); return r.json.id; };
const say = async (who, ch, content, extra = {}) => ok(await call("POST", `/chat/channels/${ch}/messages`, who, { content, ...extra }), `${who} writes`, 201).id;
const listed = async (who, ch) => ok(await call("GET", "/chat/channels?archived=true", who), "list").find((c) => c.id === ch);
const reads = async (who, ch) => ok(await call("GET", `/chat/channels/${ch}/messages`, who), "messages").map((m) => (m.deleted ? "-" : m.content));
const hide = async (who, ch) => { const r = await call("DELETE", `/chat/channels/${ch}`, who); expect(r.status === 204, `${who} deletes: ${show(r)}`); };
/** What the browser itself can read, past the API (realtime follows the same rule). */
async function direct(who, path) {
  const r = await fetch(`${PGRST}/${path}`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${tokenFor(who)}` } });
  return { status: r.status, json: await r.json().catch(() => null) };
}

await check("chat: deleted by one, it is gone for them alone; the other keeps it all and is told nothing", async () => {
  const ch = await dm("s1", "s2");
  const old = await say("s2", ch, "old one"); const mine = await say("s1", ch, "old two");
  sql(`insert into chat_message_reactions (message_id, user_id, emoji) values ('${old}', '${u("s2")}', 'x')`);
  sql(`update chat_messages set attachment_url='${ch}/f.pdf', attachment_name='f.pdf' where id='${old}'`);
  await settle();
  expect(n(`select count(*) from notifications where user_id='${u("s1")}' and metadata->>'collapseKey'='chat:${ch}'`) === 1, "the notification with the preview");
  const seen = one(`select last_read_at from chat_channel_members where channel_id='${ch}' and user_id='${u("s1")}'`);
  await hide("s1", ch);
  expect(!(await listed("s1", ch)), "still on the list"); expect(same(await reads("s1", ch), []), "still readable");
  expect(n(`select count(*) from notifications where user_id='${u("s1")}' and metadata->>'collapseKey'='chat:${ch}'`) === 0, "the notification still quotes it");
  for (const [m, path, body] of [["GET", `/chat/messages/${old}/attachment`], ["GET", `/chat/messages/${old}/reactions`], ["POST", `/chat/messages/${old}/reactions`, { emoji: "👍" }], ["GET", `/chat/messages/${old}/edits`], ["PATCH", `/chat/messages/${mine}`, { content: "changed" }], ["DELETE", `/chat/messages/${mine}`]]) {
    const r = await call(m, path, "s1", body); expect(r.status === 403 || r.status === 404, `${m} ${path}: ${show(r)}`);
  }
  const tr = ok(await call("POST", "/chat/translate", "s1", { messageIds: [old], target: "pt" }), "translate"); expect(!tr.results?.[old], `translated: ${JSON.stringify(tr)}`);
  expect((await direct("s1", `chat_messages?channel_id=eq.${ch}&select=content`)).json.length === 0 && (await direct("s1", `chat_message_reactions?message_id=eq.${old}&select=emoji`)).json.length === 0, "the browser reads it past the API");
  // The other person
  const theirs = await listed("s2", ch);
  expect(theirs && theirs.lastMessage.content === "old two" && theirs.unreadCount === 1 && same(await reads("s2", ch), ["old one", "old two"]), `the other lost something: ${JSON.stringify(theirs)}`);
  expect((await direct("s2", `chat_messages?channel_id=eq.${ch}&select=content`)).json.length === 2, "the other's live reads");
  ok(await call("PATCH", `/chat/messages/${old}`, "s2", { content: "old one, edited" }), "the other can edit");
  const peek = await direct("s2", "chat_direct_hides?select=*"); expect(peek.status >= 400, `the other can see that it was deleted: ${JSON.stringify(peek)}`);
  expect(one(`select last_read_at from chat_channel_members where channel_id='${ch}' and user_id='${u("s1")}'`) === seen, "looks as if it had been read");
});

await check("chat: it comes back with only what is new, whoever writes, and can be deleted again", async () => {
  const ch = await dm("s1", "s2");
  const old = await say("s1", ch, "old"); await say("s1", ch, "old reply", { threadParentId: old });
  await hide("s1", ch);
  await say("s2", ch, "new");
  let c = await listed("s1", ch);
  expect(c && c.unreadCount === 1 && c.lastMessage.content === "new" && same(await reads("s1", ch), ["new"]), `back: ${JSON.stringify(c)}`);
  await settle(); expect(n(`select count(*) from notifications where user_id='${u("s1")}' and metadata->>'collapseKey'='chat:${ch}'`) === 1, "notified");
  // A reply to a deleted message arrives, without what it answers; the other still reads both.
  await hide("s1", ch);
  await say("s2", ch, "late reply", { threadParentId: old });
  expect(!!(await listed("s1", ch)) && same(await reads("s1", ch), ["late reply"]), `a late reply: ${JSON.stringify(await reads("s1", ch))}`);
  const answers = async (who) => ok(await call("GET", `/chat/channels/${ch}/messages`, who), "messages").find((m) => m.content === "late reply").replyTo;
  const mine = await answers("s1"), theirs = await answers("s2");
  expect(mine.gone === true && !mine.content && !mine.senderId && !mine.senderName, `what they deleted came along: ${JSON.stringify(mine)}`);
  expect(theirs.content === "old" && theirs.senderId === "s1" && !theirs.gone, `the other's quote: ${JSON.stringify(theirs)}`);
  // Opened with "Message": listed again, empty; writing in it works; both may delete; the other's deletion is their own.
  await hide("s1", ch); expect((await dm("s1", "s2")) === ch, "another conversation"); c = await listed("s1", ch);
  expect(c && c.lastMessage === null && c.unreadCount === 0 && same(await reads("s1", ch), []), `opened again: ${JSON.stringify(c)}`);
  await hide("s2", ch); expect(!(await listed("s2", ch)) && !!(await listed("s1", ch)), "the other's own deletion");
  await say("s1", ch, "hello again"); expect(same(await reads("s2", ch), ["hello again"]), "for the other too");
  expect(n(`select count(*) from chat_messages where channel_id='${ch}'`) === 5, "messages were deleted");
  // Deleted at the same moment, twice, and while the other writes: nothing is lost unseen.
  for (let i = 0; i < 5; i++) { await Promise.all([hide("s1", ch), hide("s1", ch), say("s2", ch, `at once ${i}`)]); const r = await reads("s1", ch); expect(r.length <= 1 && (r.length === 0) === !(await listed("s1", ch)), `at once: ${JSON.stringify(r)}`); }
  // A message that arrives while they delete isn't lost: the page says what it showed.
  await hide("s1", ch); await say("s2", ch, "seen"); const at = (await listed("s1", ch)).lastMessage.createdAt; await say("s2", ch, "not seen"); await settle();
  expect((await call("DELETE", `/chat/channels/${ch}?seen=${encodeURIComponent(at)}`, "s1")).status === 204 && !!(await listed("s1", ch)) && same(await reads("s1", ch), ["not seen"]), `unseen: ${JSON.stringify(await reads("s1", ch))}`);
  expect(n(`select count(*) from notifications where user_id='${u("s1")}' and metadata->>'collapseKey'='chat:${ch}'`) === 1, "its notification went");
  for (const old of ["2020-01-01T00:00:00Z", at, "x", "2026-99-99T00:00:00Z"]) { await call("DELETE", `/chat/channels/${ch}?seen=${encodeURIComponent(old)}`, "s1"); const r = await reads("s1", ch); expect(!r.includes("seen") && !r.includes("new"), `back from the dead with ${old}: ${JSON.stringify(r)}`); }
  await say("s2", ch, "last"); expect((await reads("s1", ch)).at(-1) === "last", "last");
});

await check("chat: only the two in it, each for themselves; admins keep their powers; a call brings it back; groups go as before", async () => {
  const ch = await dm("s1", "tA"); const m = await say("tA", ch, "hi");
  for (const who of ["s2", "p1", "adminA", "adminB", "mm", "orph", "sup", "pX"]) { const r = await call("DELETE", `/chat/channels/${ch}`, who); expect(r.status === 403 || r.status === 404, `${who}: ${show(r)}`); }
  await hide("s1", ch);
  ok(await call("POST", "/video/chat-calls", "tA", { channel_id: ch }), "call", 201);
  expect(!!(await listed("s1", ch)) && same(await reads("s1", ch), []), "the call can't ring");
  ok(await call("DELETE", `/chat/messages/${m}`, "adminA"), "an admin removes a message as before");
  // An admin's own conversation: for themselves too.
  const ad = await dm("adminA", "s2"); await say("s2", ad, "to the admin"); await hide("adminA", ad); expect(same(await reads("s2", ad), ["to the admin"]), "an admin's deletion took the student's");
  const g = ok(await call("POST", "/chat/channels", "s1", { type: "private", name: "Study", memberIds: [u("s2"), u("tA")] }), "group", 201).id;
  expect((await call("DELETE", `/chat/channels/${g}`, "s2")).status === 403, "a member deleted the group"); await hide("s1", g); expect(n(`select count(*) from chat_channels where id='${g}'`) === 0, "a group goes for everyone");
});

await check("chat: a database that fails half way hides nothing by halves, and never shows what was deleted", async () => {
  const ch = await dm("s1", "s2"); await say("s2", ch, "old"); await hide("s1", ch);
  sql(`alter table chat_direct_hides rename column cleared_at to cleared_gone; notify pgrst, 'reload schema'`); await new Promise((r) => setTimeout(r, 1500));
  try {
    ctx.allow500(); const r = await call("GET", `/chat/channels/${ch}/messages`, "s1"); expect(r.status >= 500 && !JSON.stringify(r.json).includes("old"), show(r));
  } finally { sql(`alter table chat_direct_hides rename column cleared_gone to cleared_at; notify pgrst, 'reload schema'`); await new Promise((r) => setTimeout(r, 1500)); }
  expect(same(await reads("s1", ch), []), "after");
});

// ── Students and parents make groups of 20 people at most ───────────────────
await check("groups: 20 people in all for a student or a parent, however it is asked; larger ones for staff; nobody is added by hand", async () => {
  sql(`insert into auth.users (id, email) select ('00000000-0000-4000-b000-' || lpad(g::text, 12, '0'))::uuid, 'k' || g || '@x.test' from generate_series(1, 30) g on conflict do nothing;
       insert into profiles (id, role, school_id, first_name, last_name, email) select ('00000000-0000-4000-b000-' || lpad(g::text, 12, '0'))::uuid, 'student', '${u("sA")}', 'Kid', g::text, 'k' || g || '@x.test' from generate_series(1, 30) g on conflict (id) do update set role = excluded.role, school_id = excluded.school_id;
       insert into school_memberships (user_id, school_id, role) select ('00000000-0000-4000-b000-' || lpad(g::text, 12, '0'))::uuid, '${u("sA")}', 'student' from generate_series(1, 30) g on conflict do nothing`);
  const kids = (k) => Array.from({ length: k }, (_, i) => `00000000-0000-4000-b000-${String(i + 1).padStart(12, "0")}`);
  const make = (who, ids) => call("POST", "/chat/channels", who, { type: "private", name: "Big", memberIds: ids });
  const groups = () => n(`select count(*) from chat_channels where name='Big'`);
  for (const who of ["s1", "p1"]) {
    const no = await make(who, kids(20)); expect(no.status === 403 && no.json.code === "group_too_large" && no.json.max === 20, `${who}, 21: ${show(no)}`);
    ok(await make(who, kids(19)), `${who}, 20`, 201);
    ok(await make(who, [...kids(19), ...kids(19), u(who)]), `${who}, the same people twice and themselves`, 201);
  }
  expect(groups() === 4, "something was left behind"); 
  const many = await Promise.all([1, 2, 3, 4].map(() => make("s1", kids(25)))); expect(many.every((r) => r.status === 403) && groups() === 4, "at once");
  for (const who of ["tA", "adminA", "mm"]) ok(await make(who, kids(30)), `${who}, 31`, 201);
  // mm is a student at Beta: there the student's rule holds.
  sql(`insert into school_memberships (user_id, school_id, role) select id, '${u("sB")}', 'student' from profiles where email like 'k%@x.test' on conflict do nothing`);
  ok(await call("POST", "/me/active-school", "mm", { schoolId: "sB" }), "to Beta");
  expect((await make("mm", kids(20))).status === 403, "a teacher elsewhere made a large one where they study"); ok(await make("mm", kids(19)), "mm, 20", 201);
  // An existing large group keeps working for a student in it, and grows by nobody's hand.
  const big = one(`select id from chat_channels where name='Big' and created_by='${u("tA")}'`);
  sql(`insert into chat_channel_members (channel_id, user_id) values ('${big}', '${u("s1")}')`);
  await say("s1", big, "hello all");
  const r = await fetch(`${PGRST}/chat_channel_members`, { method: "POST", headers: { apikey: ANON_KEY, Authorization: `Bearer ${tokenFor("s1")}`, "Content-Type": "application/json" }, body: JSON.stringify({ channel_id: big, user_id: u("s2") }) });
  expect(r.status >= 400, "added past the API"); expect(n(`select count(*) from chat_channel_members where channel_id='${big}'`) === 32, "grew");
});

// ── Students who left the course ────────────────────────────────────────────
const left = async (who = "tA", course = "cA") => { const r = ok(await call("GET", `/gradebook/left?course_id=${course}`, who), `${who} left`); return r.students; };
const file = (name) => readFileSync(new URL(`../../../../${name}`, import.meta.url), "utf8");
const schemaAgain = async () => { sql(`notify pgrst, 'reload schema'`); await new Promise((r) => setTimeout(r, 1500)); };
/** s1 also studies at Beta, so Alpha's admin removes them from the school instead of deleting the account. */
async function leaves() {
  graded();
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("s1")}', '${u("sB")}', 'student') on conflict do nothing;
       insert into attendance (course_id, student_id, session_date, status) values ('${u("cA")}', '${u("s1")}', '2026-01-05', 'present'), ('${u("cA")}', '${u("s1")}', '2026-01-06', 'absent')`);
  ok(await call("DELETE", "/users/s1", "adminA"), "removed from the school");
  expect(one(`select status from course_enrollments where student_id='${u("s1")}' and course_id='${u("cA")}'`) === "dropped", "still enrolled");
}

await check("left: the teacher sees their grades as they were that day, apart from the gradebook, and nothing done later", async () => {
  await leaves();
  let l = await left(); expect(l.length === 1 && l[0].name === "Sam One" && l[0].grades.average === WITH && l[0].grades.attendance === 50, JSON.stringify(l));
  expect(l[0].grades.assignments[0].title === "Essay" && l[0].grades.assignments[0].grade === 90 && l[0].grades.quizzes.length === 2 && l[0].grades.quizzes.find((x) => x.title === "Pulled").grade === 0, `the work: ${JSON.stringify(l[0].grades)}`);
  expect(Date.now() - Date.parse(l[0].leftAt) < 60_000 && Math.round((Date.parse(l[0].shownUntil) - Date.parse(l[0].leftAt)) / 86400e3) === 365, "the dates");
  expect(!/@x\.test/.test(JSON.stringify(l)), "an e-mail address");
  const before = JSON.stringify(l);
  // Changed afterwards: the copy isn't.
  sql(`update submissions set grade = 10 where assignment_id='${ES}'; update assignments set title='Renamed', points_possible=50 where id='${ES}'; update quizzes set is_published=false where id='${Q}'; delete from quiz_attempts where quiz_id='${QK}'`);
  expect(JSON.stringify(await left()) === before, "the copy changed");
  expect(!ok(await call("GET", "/gradebook?course_id=cA", "tA"), "gradebook").students.some((x) => x.student_id === "s1"), "still in the gradebook");
  expect((await left("tA2", "cA2")).length === 1, "their other course has its own");
});

await check("left: the teacher finds, opens and marks nothing of theirs anywhere else; an admin does as before", async () => {
  await leaves();
  sql(`update submissions set status='submitted', content='Photosynthesis', file_url='x/y.pdf' where assignment_id='${ES}'; insert into attendance_audit (school_id, course_id, student_id, session_date, new_status, source) values ('${u("sA")}', '${u("cA")}', '${u("s1")}', '2026-01-05', 'present', 'teacher')`);
  const sub = one(`select id from submissions where assignment_id='${ES}'`); const att = one(`select id from quiz_attempts where quiz_id='${QK}'`);
  const lists = [["/submissions?course_id=cA"], [`/assignments/${ES}/submissions`], [`/quizzes/${QK}/attempts`], ["/courses/cA/attendance"], ["/courses/cA/attendance/audit"], ["/courses/cA/attendance/export.csv"], ["/search?q=Essay"], ["/search?q=Sam"]];
  const sees = (r) => /Sam|Photosynthesis/.test(r.text) || r.text.includes(u("s1")) || r.text.includes('"s1"');
  for (const [path] of lists) {
    const t = await call("GET", path, "tA"), a = await call("GET", path, "adminA");
    expect(t.status === 200 && !sees(t), `teacher, ${path}: ${show(t)}`);
    if (path !== "/search?q=Sam") expect(a.status === 200 && sees(a), `admin, ${path}: ${show(a)}`);
  }
  const an = ok(await call("GET", `/quizzes/${QK}/analytics`, "tA"), "quiz analytics"); expect(!/"(totalAttempts|attempts|total_attempts)":[1-9]/.test(JSON.stringify(an)), `quiz analytics: ${JSON.stringify(an).slice(0, 300)}`);
  const t = ok(await call("GET", "/analytics/teacher", "tA"), "analytics").courses.find((c) => c.course_id === "cA"); expect(!t.quiz_avg_score && !t.avg_grade, `averages: ${JSON.stringify(t)}`);
  const st = ok(await call("GET", "/dashboard/teacher/stats", "tA"), "home"); expect(st.pendingGrading === 0, `to grade: ${JSON.stringify(st)}`);
  for (const [m, p, b] of [["PATCH", `/submissions/${sub}/grade`, { grade: 5 }], ["PATCH", `/quizzes/${QK}/attempts/${att}/grade`, { score: 5, manualScores: {} }]]) { const r = await call(m, p, "tA", b); expect(r.status === 409 && r.json.code === "student_left", `${p}: ${show(r)}`); }
  const f = await call("GET", `/submissions/${sub}/file`, "tA"); expect(f.status === 403 || f.status === 404, `file: ${show(f)}`);
  const bulk = await call("POST", "/bulk/submissions/grade", "tA", { ids: [sub], grade: 5 }); expect(/student_left/.test(bulk.text), `bulk: ${show(bulk)}`);
  expect(one(`select grade from submissions where id='${sub}'`) === "90", "marked");
  ok(await call("PATCH", `/submissions/${sub}/grade`, "adminA", { grade: 91 }), "an admin marks as before");
});

await check("left: a list of who is in the course that can't be read is an error, never 'they left'", async () => {
  graded(); const sub = one(`select id from submissions where assignment_id='${ES}'`);
  sql(`alter table course_enrollments rename column status to status_gone`); await schemaAgain();
  try {
    ctx.allow500();
    for (const [m, p, b] of [["PATCH", `/submissions/${sub}/grade`, { grade: 5 }], ["POST", "/bulk/submissions/grade", { ids: [sub], grade: 5 }], ["GET", `/assignments/${ES}/submissions`]]) { const r = await call(m, p, "tA", b); expect(r.status >= 500 && !/student_left/.test(r.text), `${p}: ${show(r)}`); }
  } finally { sql(`alter table course_enrollments rename column status_gone to status`); await schemaAgain(); }
  expect(ok(await call("GET", `/assignments/${ES}/submissions`, "tA"), "after").length === 1, "after");
});

await check("left: only who runs the course; for a year, then deleted; back in the course, back in the gradebook", async () => {
  await leaves();
  for (const who of ["s1", "s2", "p1", "tA2", "tB", "adminB", "orph", "sup", "mm", "pX", "loner"]) { const r = await call("GET", "/gradebook/left?course_id=cA", who); expect(r.status === 403 || r.status === 404, `${who}: ${show(r)}`); }
  expect((await left("adminA")).length === 1, "the school's admin");
  const peek = await direct("tA", "course_leavers?select=*"); expect(peek.status >= 400, "readable past the API");
  sql(`update course_leavers set left_at = now() - interval '364 days'`); expect((await left()).length === 1, "364 days");
  sql(`update course_leavers set left_at = now() - interval '366 days'`); expect((await left()).length === 0 && (await left("adminA")).length === 0, "366 days");
  sql(`update course_leavers set left_at = now() - interval '364 days' where course_id='${u("cA2")}'; delete from scheduled_job_runs where job='retention_api'`);
  process.env.CRON_SECRET ??= "agreed-cron";
  ok(await call("POST", "/internal/run-scheduled", null, {}, { "X-Cron-Secret": process.env.CRON_SECRET }), "the daily cleanup"); await settle();
  expect(n(`select count(*) from course_leavers`) === 1, "the cleanup"); expect(n(`select count(*) from submissions where assignment_id='${ES}'`) === 1, "their own records went");
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("s1")}', '${u("sA")}', 'student') on conflict do nothing; update course_leavers set left_at = now()`);
  ok(await call("POST", "/courses/cA2/enroll", "adminA", { studentId: "s1" }), "enrolled again");
  expect((await left("tA2", "cA2")).length === 0 && ok(await call("GET", "/gradebook?course_id=cA2", "tA2"), "gradebook").students.some((x) => x.student_id === "s1"), "back");
});

await check("left: a suspended student, a course or account deleted, a copy that fails, and those who left before", async () => {
  graded();
  sql(`insert into school_member_suspensions (school_id, user_id, note) values ('${u("sA")}', '${u("s1")}', 'x')`);
  expect((await left()).length === 0 && ok(await call("GET", "/gradebook?course_id=cA", "tA"), "gradebook").students.some((x) => x.student_id === "s1"), "suspended is not leaving");
  sql(`delete from school_member_suspensions`);
  // Before this file: only with a date, within the year; safe to run twice; nothing already kept is replaced.
  sql(`insert into platform_audit_log (action, target_id, metadata, created_at) values ('user.removed_from_school', '${u("sDrop")}', '{"schoolId":"${u("sA")}"}', now() - interval '20 days')`);
  expect((await left()).length === 0, "nobody yet"); sql(file("course-leavers.sql")); sql(file("course-leavers.sql"));
  let l = await left(); expect(l.length === 1 && l[0].name === "Dee Dropped" && Math.round((Date.now() - Date.parse(l[0].leftAt)) / 86400e3) === 20, `before: ${JSON.stringify(l)}`);
  sql(`truncate course_leavers; update platform_audit_log set created_at = now() - interval '400 days'`); sql(file("course-leavers.sql")); expect((await left()).length === 0, "over a year ago");
  // The copy fails: they leave all the same, and the page says there is none.
  sql(`alter function sq_course_grades_now(uuid, uuid) rename to sq_course_grades_gone`);
  try { sql(`update course_enrollments set status='dropped' where student_id='${u("s1")}' and course_id='${u("cA")}'`); } finally { sql(`alter function sq_course_grades_gone(uuid, uuid) rename to sq_course_grades_now`); }
  l = await left(); expect(l.length === 1 && l[0].grades === null, `no copy: ${JSON.stringify(l)}`);
  sql(`delete from course_enrollments where student_id='${u("s2")}' and course_id='${u("cA")}'`); expect((await left()).length === 2, "an enrolment taken away");
  sql(`select purge_course('${u("cA")}')`); expect(n(`select count(*) from course_leavers`) === 0, "the course is gone");
});

// ── Progress e-mails: parents of this school ────────────────────────────────
const digestTo = async () => {
  sql(`delete from notifications; update school_digest_settings set last_manual_send_at = null`); emails.length = 0;
  ok(await call("POST", "/parent-digest/send-now", "adminA", {}), "send now", 202); await settle(4000);
  return emails.map((m) => m.to).sort();
};
const digestOn = async () => ok(await call("PUT", "/parent-digest/settings", "adminA", { enabled: true, frequency: "weekly", weekday: 1, sendTime: "08:00", timezone: "UTC", audience: "all", channelEmail: true, channelInApp: true }), "digest on");
const linkX = () => sql(`insert into parent_student_links (parent_id, student_id) values ('${u("pX")}', '${u("s1")}')`);

await check("digest: a linked parent who isn't in the school gets no digest and no grade notice, and the admin is told how many", async () => {
  graded(); linkX(); await digestOn();
  const a = ok(await call("GET", "/parent-digest/audience", "adminA"), "audience"); expect(a.parents === 1 && a.notMembers === 1, `audience: ${JSON.stringify(a)}`);
  expect(ok(await call("GET", "/parent-digest/options", "adminA"), "options").students.find((x) => x.id === "s1").parentCount === 1, "the picker's count");
  expect(ok(await call("POST", "/parent-digest/preview", "adminA", { studentId: "s1" }), "preview").parentCount === 1, "the preview's count");
  let to = await digestTo(); expect(same(to, ["p1@x.test"]), `digest: ${to}`);
  emails.length = 0; ok(await call("PATCH", `/submissions/${one(`select id from submissions where assignment_id='${ES}'`)}/grade`, "tA", { grade: 80 }), "grade"); await settle();
  expect(emails.some((m) => m.to === "p1@x.test") && !emails.some((m) => m.to === "px@x.test") && n(`select count(*) from notifications where user_id='${u("pX")}'`) === 0, `grade: ${emails.map((m) => m.to)}`);
  // In the school too, wherever they are working and whatever they are there.
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("pX")}', '${u("sA")}', 'parent')`);
  to = await digestTo(); expect(same(to, ["p1@x.test", "px@x.test"]), `a parent in both: ${to}`);
  sql(`update profiles set role='staff' where id='${u("pX")}'`); to = await digestTo(); expect(same(to, ["p1@x.test", "px@x.test"]), `staff elsewhere: ${to}`);
  sql(`insert into school_member_suspensions (school_id, user_id, note) values ('${u("sA")}', '${u("pX")}', 'x')`); to = await digestTo(); expect(same(to, ["p1@x.test"]), `suspended: ${to}`);
});

await check("digest: an older parent whose place was never written down gets it back, and nobody else does", async () => {
  linkX(); const run = () => sql(file("parent-memberships.sql"));
  const has = () => one(`select coalesce(max(role), '-') from school_memberships where user_id='${u("pX")}' and school_id='${u("sA")}'`);
  run(); expect(has() === "-", "without an invitation");
  const inv = (extra, email = "PX@x.test") => sql(`delete from invitations; insert into invitations (email, role, school_id, status, student_id, token, accepted_at) values ('${email}', 'parent', '${u("sA")}', ${extra})`);
  inv(`'pending', '${u("s1")}', 'tok1', null`); run(); expect(has() === "-", "not accepted");
  inv(`'accepted', '${u("s2")}', 'tok2', now() - interval '30 days'`); run(); expect(has() === "-", "for another child");
  inv(`'accepted', '${u("s1")}', 'tok3', now() - interval '30 days'`, "other@x.test"); run(); expect(has() === "-", "somebody else's");
  inv(`'accepted', '${u("s1")}', 'tok4', now() - interval '30 days'`);
  sql(`insert into platform_audit_log (action, target_id, metadata) values ('user.removed_from_school', '${u("pX")}', '{"schoolId":"${u("sA")}"}')`); run(); expect(has() === "-", "removed by the school since");
  sql(`update platform_audit_log set created_at = now() - interval '60 days'`); run(); run(); expect(has() === "parent", "the older parent");
  expect(one(`select school_id from profiles where id='${u("pX")}'`) === u("sB") && n(`select count(*) from school_memberships where user_id='${u("pX")}'`) === 2, "their active school moved");
  sql(`update school_memberships set role='staff' where user_id='${u("pX")}' and school_id='${u("sA")}'`); run(); expect(has() === "staff", "another role was replaced");
});

// ── A certificate for a course the student dropped ──────────────────────────
await check("dropped: a certificate for a course or program they dropped asks first; one they take doesn't", async () => {
  ok(await call("PUT", "/certificates/settings", "adminA", { enabled: true, issueMode: "approval", passPercent: 70, title: "Certificate", bodyTemplate: "{studentName} finished {courseName}", accentColor: "#112233", signatories: [] }), "certificates on");
  const issue = (body, who = "adminA") => call("POST", "/certificates/issue", who, body); const made = () => n(`select count(*) from certificates`);
  for (const extra of [{}, { approved: true }, { confirmDropped: "yes" }, { confirmDropped: false }]) { const r = await issue({ studentId: "sDrop", courseId: "cA", ...extra }); expect(r.status === 409 && r.json.code === "student_dropped" && made() === 0, `${JSON.stringify(extra)}: ${show(r)}`); }
  for (const who of ["tA", "s1", "p1", "sup", "orph", "mm", "adminB"]) { const r = await issue({ studentId: "sDrop", courseId: "cA" }, who); expect(r.status >= 400 && r.json.code !== "student_dropped", `${who} learns it: ${show(r)}`); }
  const rs = await Promise.all([1, 2, 3].map(() => issue({ studentId: "sDrop", courseId: "cA", confirmDropped: true }))); expect(rs.filter((r) => r.status === 201).length === 1 && made() === 1, `confirmed, three clicks: ${rs.map((r) => r.status)}`);
  const again = await issue({ studentId: "sDrop", courseId: "cA" }); expect(again.status === 409 && !again.json.code, "asked though they have one");
  ok(await issue({ studentId: "s1", courseId: "cA" }), "a student who takes it", 201);
  sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cOpen")}', '${u("s2")}', 'dropped'), ('${u("cOpen")}', '${u("s1")}', 'active')`);
  expect((await issue({ studentId: "s2", programId: "pOpen" })).json.code === "student_dropped", "the program"); ok(await issue({ studentId: "s2", programId: "pOpen", confirmDropped: true }), "the program, confirmed", 201);
  ok(await issue({ studentId: "s1", programId: "pOpen" }), "the program, taking it", 201);
});

await check("left: with attendance off for teachers, the grades of who left come without it; the admin's keep it", async () => {
  await leaves();
  ok(await call("PUT", "/permissions", "adminA", { school_id: u("sA"), role: "teacher", feature: "attendance", enabled: false }), "off");
  const [t] = await left(), [a] = await left("adminA");
  expect(t.grades.attendance === null && t.grades.average === WITH && t.grades.assignments.length === 1, JSON.stringify(t.grades));
  expect(a.grades.attendance === 50, JSON.stringify(a.grades));
});

process.exit(ctx.finish() ? 1 : 0);
