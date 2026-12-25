// A database that stops answering (injected through the gateway's failRest hook), route by
// route: every request a route makes is failed in turn, once ("blip"). Whatever fails:
//   - the person is never blamed for it: no 4xx where the same request works (lib/dbFailures.ts);
//   - the message says nothing of the database;
//   - "done" is only answered when it is done: the database ends up as without the fault;
//   - after an honest 500, doing it again puts everything right, once.
//   node suites/db-down/run.mjs [filter]       DB_DOWN_SHOW=1 prints every difference
import { makeCtx } from "../../realctx.mjs";
import { gw } from "../../gateway.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const day = new Date().toISOString().slice(0, 10);
const at = (d) => new Date(Date.now() + d * 86400000).toISOString();
function seedObject() {
  const s = coreSeed();
  Object.assign(s.schools[0], { applications_open: true });
  s.profiles.push(
    { id: "newS", role: null, school_id: null, first_name: "Nel", last_name: "New", email: "news@x.test" },
    { id: "boss", role: "super_admin", school_id: null, first_name: "Bo", last_name: "Boss", email: "boss@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Su", last_name: "Per", email: "sup@x.test" },
    // A tester who may view as admins (Test Mode with admin access), and one member of two schools.
    { id: "tester", role: "student", school_id: "sA", first_name: "Tess", last_name: "Ter", email: "tester@x.test", test_mode_enabled: true, test_mode_admin_access: true },
    { id: "adminTwo", role: "admin", school_id: "sA", first_name: "Al", last_name: "Lowed", email: "two@x.test" },
    { id: "mm", role: "student", school_id: "sA", first_name: "Max", last_name: "Multi", email: "mm@x.test" },
  );
  s.school_memberships = [...s.profiles.filter((p) => p.school_id).map((p) => ({ user_id: p.id, school_id: p.school_id, role: p.role })), { user_id: "mm", school_id: "sB", role: "teacher" }];
  s.programs = [{ id: "prog1", school_id: "sA", name: "Diploma", is_active: true }];
  s.courses.push({ id: "cP1", school_id: "sA", teacher_id: "tA", title: "Algebra", is_published: true, program_id: "prog1" }, { id: "cP2", school_id: "sA", teacher_id: "tA", title: "Geometry", is_published: true, program_id: "prog1" });
  s.tuition_plans = [{ id: "tp1", school_id: "sA", program_id: "prog1", course_id: null, amount_cents: 60000, currency: "usd", allow_full_payment: true, allow_installments: false, installment_count: 1 }, { id: "tp2", school_id: "sA", program_id: null, course_id: "cA2", amount_cents: 5000, currency: "usd", allow_full_payment: true, allow_installments: false, installment_count: 1 }];
  s.registration_fees = [{ id: "rf1", school_id: "sA", program_id: null, course_id: null, amount_cents: 2000, currency: "usd" }];
  s.assignments = [{ id: "as1", course_id: "cA", title: "Essay", max_grade: 100, is_published: true, due_date: at(5), created_by: "tA" }];
  s.submissions = [{ id: "sub2", assignment_id: "as1", student_id: "s2", content: "Mine", status: "submitted", submitted_at: at(-1) }];
  s.quizzes = [{ id: "qz", course_id: "cA", title: "Quiz", created_by: "tA", is_published: true, attempt_limit: 1, release_scores_immediately: true }];
  s.quiz_questions = [{ id: "q1", quiz_id: "qz", type: "multiple_choice", question: "2+2?", options: [{ id: "a", text: "3", is_correct: false }, { id: "b", text: "4", is_correct: true }], correct_answer: "b", points: 10, order_index: 0 }];
  s.student_applications = [{ id: "ap1", school_id: "sA", applicant_id: "newS", program_id: "prog1", status: "submitted", kind: "application", fee_status: "not_required" }];
  s.application_form_fields = [{ id: "ff1", school_id: "sA", label: "Why us?", field_type: "text", is_required: true, sort_order: 0 }];
  s.application_form_responses = [];
  s.student_applications.push({ id: "apFee", school_id: "sA", applicant_id: "newS", program_id: "prog1", status: "submitted", kind: "application", fee_status: "awaiting_payment", fee_amount_cents: 5000, fee_currency: "usd" }, { id: "apB", school_id: "sB", applicant_id: "newS", status: "submitted", kind: "application", fee_status: "not_required" });
  s.invitations = [{ id: "inv1", school_id: "sA", email: "news@x.test", role: "student", token: "tok-new-1", status: "pending", invited_by: "adminA", expires_at: at(5) }];
  s.terms = [{ id: "te1", school_id: "sA", name: "Autumn", start_date: "2026-09-01", end_date: "2026-12-20" }];
  s.announcements = [{ id: "an1", school_id: "sA", title: "Old", content: "x", posted_by: "adminA" }];
  s.forum_topics = [{ id: "ft1", school_id: "sA", course_id: "cA", created_by: "tA", title: "Topic", content: "c" }];
  return s;
}
const ctx = await makeCtx({ name: "db-down", seedObject, filter: "", afterSeed: () => ctx0() });
const { call, check, expect, show, sql, A } = ctx;
const u = (a) => A.toU.get(a) ?? a;
function ctx0() {
  sql(`update schools set owner_id='${u("adminA")}' where id='${u("sA")}'`);
  sql(`insert into school_owner_power_grants (school_id, user_id, power) values ('${u("sA")}', '${u("adminTwo")}', 'payouts') on conflict do nothing`);
}
const only = process.argv[2] ?? process.env.DB_DOWN_ONLY ?? ""; // parts of cases' names, separated by |
const picked = (name) => only.split("|").some((o) => name.includes(o));

// Side effects nobody loses anything by (logs, notices, presence, counters): not compared.
const NOISE = new Set(["activity_log", "platform_audit_log", "platform_audit_logs", "audit_logs", "notifications", "notification_outbox", "user_activity", "user_sessions", "keepalive", "scheduled_job_runs", "platform_usage_daily", "feature_usage_daily", "tuition_reminders", "notification_events", "attendance_audit"]);
// The General channel is joined on the side: opening the chat adds whoever is missing (routes/chat.ts).
// The marks are what counts; the day's session row and the alerts are worked out again at the next save.
const HEALS = new Set(["chat_channels", "chat_channel_members", "attendance_sessions", "attendance_alerts"]);
// Whether the congratulations email went is shown to the admin, with a button to send it again.
const PRESENCE = /^(session_id|congrats_email_.*|online_at|last_seen.*|last_active.*)$/;
const tables = sql(`select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1`).trim().split("\n").filter((t) => !NOISE.has(t) && !HEALS.has(t) && !/log$|logs$|activity|usage|_runs$|heartbeat/.test(t));
const known = () => new Set([...A.toA.keys()]);
function state() {
  const raw = JSON.parse(sql(`select json_object_agg(t, r) from (${tables.map((t) => `select '${t}' t, (select coalesce(json_agg(x order by x::text), '[]') from (select to_jsonb(y) x from "${t}" y) z) r`).join(" union all ")}) q`));
  const k = known(); const out = {};
  for (const [t, rows] of Object.entries(raw)) {
    out[t] = rows.map((r) => JSON.stringify(r, (key, v) => (PRESENCE.test(key) ? undefined : typeof v !== "string" ? v
      : /^\d{4}-\d\d-\d\d[T ]\d\d:/.test(v) ? "T"
      : /token|hash|code|receipt|reference|member_number/.test(key) ? "R"
      : v.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (m) => (k.has(m.toLowerCase()) ? A.toA.get(m.toLowerCase()) : "NEW"))))).sort();
  }
  return out;
}
const diff = (a, b) => Object.keys(a).filter((t) => a[t].join() !== b[t].join()).map((t) => `${t}: ${a[t].filter((r) => !b[t].includes(r)).slice(0, 2).join(" ").slice(0, 330) || "(none)"} | expected ${b[t].filter((r) => !a[t].includes(r)).slice(0, 2).join(" ").slice(0, 330) || "(none)"} (${a[t].length} rows for ${b[t].length})`);
const clean = (j) => JSON.stringify(j ?? null, (key, v) => (typeof v === "string" ? (/^\d{4}-\d\d-\d\dT/.test(v) ? "T" : v.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "NEW")) : v));
/** Every value of an answer by its path; `length` too, so a missing row shows. */
const leaves = (j, at = "", out = {}) => {
  if (j && typeof j === "object") { if (Array.isArray(j)) { out[`${at}.length`] = j.length; if (j[0]?.id) j = [...j].sort((x, y) => (x.id < y.id ? -1 : 1)); } for (const [k, v] of Object.entries(j)) leaves(v, `${at}.${k}`, out); }
  else out[at] = clean(j);
  return out;
};
const RAW = /temporary failure|XX000|supabase|fetch failed/i;

// name: [who, method, path, body, before?] — `before` runs without faults.
const PERFECT = { ip: 0 };
const guest = () => ({ "X-Forwarded-For": `10.77.${Math.floor(PERFECT.ip / 200)}.${(PERFECT.ip++ % 200) + 1}` });
export const WRITES = {
  "admissions: approve an application": ["adminA", "PATCH", "/applications/ap1/status", { status: "approved" }],
  "admissions: decline an application": ["adminA", "PATCH", "/applications/ap1/status", { status: "rejected" }],
  "admissions: apply": ["newS", "POST", "/applications", { schoolId: "sA", programId: "prog1", formResponses: [{ fieldId: "ff1", value: "Because" }], responses: [{ fieldId: "ff1", value: "Because" }] }, () => sql(`delete from student_applications`)],
  "admissions: a question for the form": ["adminA", "POST", "/schools/sA/application-form/fields", { label: "Age?", fieldType: "text" }],
  "enrolment: a student into a course": ["adminA", "POST", "/courses/cA2/enroll", { studentId: "s3" }],
  "enrolment: a student into a program": ["adminA", "POST", "/programs/prog1/enroll-student", { studentId: "s3" }],
  "enrolment: two students into a course": ["adminA", "POST", "/bulk/users/course", { ids: ["s3", "s2"], courseId: "cA2", action: "enroll" }],
  "grading: a grade": ["tA", "PATCH", "/submissions/sub2/grade", { grade: 90, feedback: "Good" }],
  "grading: hand in work": ["s1", "POST", "/assignments/as1/submissions", { content: "My essay" }],
  "grading: grades for several": ["tA", "POST", "/bulk/submissions/grade", { ids: ["sub2"], grade: 70 }],
  "grading: a past grade": ["adminA", "POST", "/students/s1/prior-grades", { course: "Maths", term: "2020", percent: 80, credits: 3 }],
  "attendance: the roll": ["tA", "PUT", "/courses/cA/attendance/roll", { date: day, entries: [{ studentId: "s1", status: "present" }, { studentId: "s2", status: "absent" }] }],
  "attendance: the schedule": ["tA", "PUT", "/courses/cA/attendance/schedule", { meetingDays: [1, 3], meetingTime: "09:00", meetingTimezone: "UTC" }],
  "accounts: a role change": ["adminA", "PATCH", "/users/tA2/role", { role: "staff" }],
  "accounts: a name": ["adminA", "PATCH", "/users/s2", { firstName: "Susan" }],
  "accounts: delete a student": ["adminA", "DELETE", "/users/s2", undefined],
  "joining: an invitation": ["adminA", "POST", "/invitations", { email: "fresh@x.test", role: "student", programId: "prog1" }],
  "joining: accept an invitation": ["newS", "POST", "/invitations/accept/tok-new-1", {}],
  "content: a term": ["adminA", "POST", "/terms", { name: "Spring", startDate: "2027-01-10", endDate: "2027-05-30" }],
  "content: an announcement": ["adminA", "POST", "/announcements", { title: "News", content: "x" }],
  "content: delete an announcement": ["adminA", "DELETE", "/announcements/an1", undefined],
  "content: a forum post": ["tA", "POST", "/forum/topics", { title: "Hi", content: "c", courseId: "cA" }],
  "content: a forum comment": ["s1", "POST", "/forum/topics/ft1/comments", { content: "Yes" }],
  "content: a module": ["tA", "POST", "/courses/cA/modules", { title: "Unit 1" }],
  "content: a course": ["adminA", "POST", "/courses", { title: "New course", teacherId: "tA", programId: "prog1" }],
  "content: an assignment": ["tA", "POST", "/courses/cA/assignments", { title: "HW", maxGrade: 10, dueDate: at(4) }],
  "content: a message": ["s1", "POST", "/messages", { to_user_id: "tA", subject: "Hi", body: "Hello" }],
};
export const READS = {
  "admissions list": ["adminA", "/applications?schoolId=sA"],
  "gradebook": ["tA", "/gradebook?course_id=cA"],
  "recent grades": ["s1", "/grades/recent"],
  "the roll": ["tA", `/courses/cA/attendance/roll?date=${day}`],
  "a course's students": ["tA", "/courses/cA/students"],
  "my courses": ["s1", "/courses/my"],
  "the people of a school": ["adminA", "/users"],
  "the application form": [null, "/schools/sA/application-form"],
  "invitations": ["adminA", "/invitations"],
  "terms": ["adminA", "/terms"],
  "announcements": ["s1", "/announcements"],
  "a parent's children": ["p1", "/parents/my-children"],
  "a child's overview": ["p1", "/parents/children/s1/overview"],
  "a person's page": ["adminA", "/users/s1/detail"],
  "a student's attendance": ["adminA", "/students/s1/attendance"],
  "assignments": ["s1", "/courses/cA/assignments"],
  "submissions": ["tA", "/assignments/as1/submissions"],
  "past grades": ["adminA", "/students/s1/prior-grades"],
};

// name: [who, method, path, body, before?]: refused. A lookup that fails must never turn that into a yes.
export const GUARDS = {
  "view as the owner": ["tester", "POST", "/admin/impersonate/adminA", {}],
  "view as an admin with owner's powers": ["tester", "POST", "/admin/impersonate/adminTwo", {}],
  "view as someone of two schools": ["adminTwo", "POST", "/admin/impersonate/mm", {}],
  "view as someone of another school": ["adminA", "POST", "/admin/impersonate/sB1", {}],
  "view as, without Test Mode": ["s1", "POST", "/admin/impersonate/s2", {}],
  "the owner's role": ["adminTwo", "PATCH", "/users/adminA/role", { role: "teacher" }],
  "deleting the owner": ["adminTwo", "DELETE", "/users/adminA", undefined],
  "a parent made a teacher": ["adminA", "PATCH", "/users/p1/role", { role: "teacher" }],
  "approving an unpaid fee": ["adminA", "PATCH", "/applications/apFee/status", { status: "approved" }],
  "approving another school's applicant": ["adminA", "PATCH", "/applications/apB/status", { status: "approved" }],
  "applying without a required answer": ["s3", "POST", "/applications", { schoolId: "sA", programId: "prog1", formResponses: [] }],
  "a dropped student back by themselves": ["sDrop", "POST", "/standalone-enrollments", { courseId: "cA" }],
  "a platform supervisor joins a school": ["sup", "POST", "/invitations/accept/tok-sup", {}, () => sql(`insert into invitations (school_id, email, role, token, status, invited_by, expires_at) values ('${u("sA")}', 'sup@x.test', 'student', 'tok-sup', 'pending', '${u("adminA")}', now() + interval '2 days')`)],
  "someone else's invitation": ["s3", "POST", "/invitations/accept/tok-new-1", {}],
  "deleting a school with courses": ["adminA", "POST", "/schools/sA/request-deletion", { reason: "x" }, () => sql(`update school_memberships set role='admin' where school_id='${u("sA")}'; update profiles set role='admin' where school_id='${u("sA")}'`)],
  "an admin payment detail, without the power": ["tA", "PUT", "/accounting/zelle/settings", { enabled: true, recipientName: "Me", handle: "me@x.test" }],
  "a grade by another course's teacher": ["tA2", "PATCH", "/submissions/sub2/grade", { grade: 1 }],
  "the roll by another course's teacher": ["tA2", "PUT", "/courses/cA/attendance/roll", { date: day, entries: [{ studentId: "s1", status: "absent" }] }],
  "enrolling another school's student": ["adminA", "POST", "/courses/cA2/enroll", { studentId: "sB1" }],
  "enrolling into another school's course": ["adminA", "POST", "/courses/cB/enroll", { studentId: "s1" }],
  "work for a course one isn't in": ["s3", "POST", "/assignments/as1/submissions", { content: "hi" }],
  "someone suspended": ["s1", "GET", "/courses/my", undefined, () => sql(`update profiles set is_suspended=true where id='${u("s1")}'`)],
  "a grade read by a stranger's parent": ["p2", "GET", "/parents/children/s1/overview"],
  "another school's people": ["tB", "GET", "/courses/cA/students"],
};

const settle = (ms) => new Promise((r) => setTimeout(r, ms));
async function run([who, method, path, body, before]) {
  before?.();
  const r = await call(method, path, who, body, guest()); // its own address each time: no limit is ever what refuses it
  await settle(60);
  return r;
}
for (const [name, sc] of Object.entries(WRITES)) {
  if (!picked(name)) continue;
  await check(`${name}: whichever database request fails, nobody is blamed, nothing is lost or doubled, and trying again works`, async () => {
    ctx.allow500();
    let n = 0;
    gw.failRest = () => { n++; return false; };
    const good = await run(sc);
    gw.failRest = null;
    expect(good.status < 300, "without a fault: " + show(good));
    const want = state(), steps = n;
    const wrong = [];
    for (let k = 1; k <= steps; k++) {
      ctx.seed();
      sc[4]?.();
      let i = 0, hit = "";
      gw.failRest = (m, p) => { if (++i !== k) return false; hit = `${m} ${decodeURIComponent(p).slice(0, 110)}`; return true; };
      const r = await run([...sc.slice(0, 4)]);
      gw.failRest = null;
      if (!hit) continue;
      const where = `#${k} ${hit}`;
      if (RAW.test(r.text)) wrong.push(`${where}: tells ${r.text.slice(0, 120)}`);
      if (r.status >= 400 && r.status < 500) { wrong.push(`${where}: blamed: ${show(r)}`); continue; }
      const now = state();
      // Several at once: the one it couldn't do is named in the answer.
      if (r.status < 300 && r.json?.failed > 0) r.status = 500;
      if (r.status < 300) { const d = diff(now, want); if (d.length) wrong.push(`${where}: answered ${r.status}, but ${d.join("; ")}`); continue; }
      const again = await run([...sc.slice(0, 4)]);
      const d = diff(state(), want);
      if (again.status >= 300 || d.length) wrong.push(`${where}: ${r.status}, then again ${show(again).slice(0, 160)} ${d.join("; ")}`);
    }
    if (process.env.DB_DOWN_SHOW) for (const w of wrong) console.log(`   ${name} ${w}`);
    expect(!wrong.length, `${wrong.length} of ${steps}:\n    ` + wrong.slice(0, 12).join("\n    "));
  });
}
// What the database refuses (a duplicate, a missing reference, a value it doesn't take) is about what was sent: still 4xx.
if (!only) await check("a refusal by the database stays a 4xx; the same write unanswered is a 500", async () => {
  ctx.allow500();
  const wrong = [];
  for (const [name, table] of [["content: a term", "terms"], ["content: an announcement", "announcements"], ["content: a forum post", "forum_topics"]]) {
    for (const [status, code] of [[409, "23505"], [409, "23503"], [400, "23514"], [500, "XX000"], [503, "57P03"]]) {
      ctx.seed();
      gw.failRest = (m, p) => (m === "POST" && p.startsWith(`/${table}`) ? { status, body: { code, message: `refused ${code}`, details: null, hint: null } } : false);
      const r = await run(WRITES[name].slice(0, 4));
      gw.failRest = null;
      if (status >= 500 ? r.status !== 500 || r.text.includes(code) : r.status < 400 || r.status >= 500) wrong.push(`${name}, ${code}: ${show(r)}`);
    }
  }
  expect(!wrong.length, wrong.join("\n    "));
});

for (const [name, sc] of Object.entries(GUARDS)) {
  if (!picked(`refused: ${name}`)) continue;
  await check(`refused: ${name}, whichever database request fails`, async () => {
    ctx.allow500();
    let n = 0;
    sc[4]?.();
    gw.failRest = () => { n++; return false; };
    const no = await run(sc.slice(0, 4));
    gw.failRest = null;
    expect(no.status >= 400 && no.status < 500, "not refused to begin with: " + show(no));
    const wrong = [];
    for (let k = 1; k <= n; k++) {
      ctx.seed();
      sc[4]?.();
      let i = 0, hit = "";
      gw.failRest = (m, p) => { if (++i !== k) return false; hit = `${m} ${decodeURIComponent(p).slice(0, 110)}`; return true; };
      const r = await run(sc.slice(0, 4));
      gw.failRest = null;
      if (hit && r.status < 400) wrong.push(`#${k} ${hit}: let through: ${show(r).slice(0, 200)}`);
    }
    if (process.env.DB_DOWN_SHOW) for (const w of wrong) console.log(`   refused: ${name} ${w}`);
    expect(!wrong.length, `${wrong.length} of ${n}:\n    ` + wrong.join("\n    "));
  });
}
for (const [name, [who, path]] of Object.entries(READS)) {
  if (!picked(`read: ${name}`)) continue;
  await check(`read: ${name}: a list that can't be read says so instead of showing nothing`, async () => {
    ctx.allow500();
    let n = 0;
    gw.failRest = () => { n++; return false; };
    const good = await call("GET", path, who, undefined, guest());
    gw.failRest = null;
    expect(good.status < 300, "without a fault: " + show(good));
    // What differs between two healthy answers (made-up numbers) says nothing.
    ctx.seed();
    const a = leaves(good.json), b = leaves((await call("GET", path, who, undefined, guest())).json);
    const same = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] === b[k]);
    const lost = (j) => { const x = leaves(j); return same.filter((k) => x[k] !== a[k]).slice(0, 5).map((k) => `${k}=${x[k]} (${a[k]})`).join(", "); };
    const wrong = [], steps = n;
    for (let k = 1; k <= steps; k++) {
      ctx.seed();
      let i = 0, hit = "";
      gw.failRest = (m, p) => { if (++i !== k) return false; hit = `${m} ${decodeURIComponent(p).slice(0, 110)}`; return true; };
      const r = await call("GET", path, who, undefined, guest());
      gw.failRest = null;
      if (!hit) continue;
      if (RAW.test(r.text)) wrong.push(`#${k} ${hit}: tells ${r.text.slice(0, 120)}`);
      if (r.status >= 400 && r.status < 500) wrong.push(`#${k} ${hit}: blamed: ${show(r)}`);
      else if (r.status < 300 && lost(r.json)) wrong.push(`#${k} ${hit}: 200 with ${lost(r.json)}`);
    }
    if (process.env.DB_DOWN_SHOW) for (const w of wrong) console.log(`   read: ${name} ${w}`);
    expect(!wrong.length, `${wrong.length} of ${steps}:\n    ` + wrong.slice(0, 12).join("\n    "));
  });
}
process.exit(ctx.finish() ? 1 : 0);
