// A database that stops answering (injected through the gateway's failRest hook), route by
// route: every request a route makes is failed in turn, once ("blip"). Whatever fails:
//   - the person is never blamed for it: no 4xx where the same request works (lib/dbFailures.ts);
//   - the message says nothing of the database;
//   - "done" is only answered when it is done: the database ends up as without the fault;
//   - after an honest 500, doing it again puts everything right, once.
//   node suites/db-down/run.mjs [filter]       DB_DOWN_SHOW=1 prints every difference
import { makeKit } from "./kit.mjs";
import { gw } from "../../gateway.mjs";
import { alias } from "../../harness.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const day = new Date().toISOString().slice(0, 10);
// From one moment, so a notice that names the time reads the same after the minute turns.
const START = Date.now();
const at = (d) => new Date(START + d * 86400000).toISOString();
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
const { ctx, only, once, writes, guards, reads, u } = await makeKit({ name: "db-down", seedObject, afterSeed: () => ctx0() });
const { check, expect, show, sql } = ctx;
function ctx0() {
  sql(`update schools set owner_id='${u("adminA")}' where id='${u("sA")}'`);
  sql(`insert into school_owner_power_grants (school_id, user_id, power) values ('${u("sA")}', '${u("adminTwo")}', 'payouts') on conflict do nothing`);
}

// name: [who, method, path, body, before?] — `before` runs without faults.
const WRITES = {
  "admissions: approve an application": ["adminA", "PATCH", "/applications/ap1/status", { status: "approved" }],
  "admissions: decline an application": ["adminA", "PATCH", "/applications/ap1/status", { status: "rejected" }],
  "admissions: apply": ["newS", "POST", "/applications", { schoolId: "sA", programId: "prog1", formResponses: [{ fieldId: "ff1", value: "Because" }], responses: [{ fieldId: "ff1", value: "Because" }] }, () => sql(`delete from student_applications`)],
  "admissions: apply, with a fee": ["newS", "POST", "/applications", { schoolId: "sA", programId: "prog1", formResponses: [{ fieldId: "ff1", value: "Because" }] }, () => sql(`delete from student_applications;
    insert into school_admission_settings (school_id, application_fee_enabled, application_fee_cents, application_fee_currency) values ('${u("sA")}', true, 2500, 'usd');
    insert into program_admission_settings (program_id, school_id, application_fee_cents) values ('${u("prog1")}', '${u("sA")}', 4000)`)],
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
const READS = {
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
const GUARDS = {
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
  "a teacher of a suspended school": ["tA", "POST", "/announcements", { title: "Hi", content: "All", courseId: "cA" }, () => sql(`update schools set is_active=false where id='${u("sA")}'`)],
  "a grade read by a stranger's parent": ["p2", "GET", "/parents/children/s1/overview"],
  "another school's people": ["tB", "GET", "/courses/cA/students"],
  "an owner's power for a suspended admin": ["adminA", "PUT", "/schools/sA/owner-powers/adminTwo", { power: "deletion", allowed: true }, () => sql(`update profiles set is_suspended=true where id='${u("adminTwo")}'`)],
  "an owner's power for an admin the school suspended": ["adminA", "PUT", "/schools/sA/owner-powers/adminTwo", { power: "deletion", allowed: true }, () => sql(`insert into school_member_suspensions (school_id, user_id) values ('${u("sA")}', '${u("adminTwo")}')`)],
  "a member of a school in the platform team": ["boss", "POST", "/super-admin/platform-team/invite", { email: "news@x.test", permissions: [] }, () => sql(`insert into school_memberships (user_id, school_id, role) values ('${u("newS")}', '${u("sB")}', 'teacher'); update profiles set role=null, school_id=null where id='${u("newS")}'`)],
  "a school's owner in the platform team": ["boss", "POST", "/super-admin/platform-team/invite", { email: "news@x.test", permissions: [] }, () => sql(`update schools set owner_id='${u("newS")}' where id='${u("sB")}'; delete from school_memberships where user_id='${u("newS")}'; update profiles set role=null, school_id=null where id='${u("newS")}'`)],
  "the assistant, switched off for the school": ["adminA", "POST", "/agent/chat", { message: "Hello" }, () => sql(`update schools set enabled_features='{"ai_agent": false}' where id='${u("sA")}'`)],
  "a conversation with a suspended account": ["tA", "POST", "/chat/channels", { type: "direct", memberIds: ["s2"] }, () => sql(`update profiles set is_suspended=true where id='${u("s2")}'`)],
  "a program's course bought on top of the program": ["s3", "POST", "/tuition-payments", { tuitionPlanId: "tpC", paymentMethod: "full" }, () => sql(`insert into tuition_plans (id, school_id, course_id, amount_cents, currency, allow_full_payment, allow_installments, installment_count) values ('${alias("tpC")}', '${u("sA")}', '${u("cP1")}', 7000, 'usd', true, false, 1)`)],
};

/** Who hears of it: [who, method, path, body, before?]. A failed look-up isn't "nobody to tell". */
const TOLD = {
  "a school announcement": ["adminA", "POST", "/announcements", { title: "News", content: "x" }],
  "a course announcement": ["tA", "POST", "/announcements", { title: "News", content: "x", courseId: "cA" }],
  "a grade": ["tA", "PATCH", "/submissions/sub1/grade", { grade: 90 }, () => sql(`insert into submissions (id, assignment_id, student_id, content, status, submitted_at) values ('${alias("sub1")}', '${u("as1")}', '${u("s1")}', 'x', 'submitted', now())`)],
  "work handed in": ["s1", "POST", "/assignments/as1/submissions", { content: "My essay" }],
  "scores released": ["tA", "PUT", "/quizzes/qz", { release_scores_immediately: true }, () => sql(`update quizzes set release_scores_immediately=false where id='${u("qz")}'; insert into quiz_attempts (quiz_id, student_id, status, submitted_at, score) values ('${u("qz")}', '${u("s1")}', 'graded', now(), 100)`)],
  // And nobody is e-mailed who didn't ask for it: without its channel, a group message looks like a private one.
  "a message in a group chat": ["tA", "POST", "/chat/channels/chD/messages", { content: "hello" }, () => sql(`insert into chat_channels (id, school_id, name, type, created_by) values ('${alias("chD")}', '${u("sA")}', 'Group', 'public', '${u("tA")}'); insert into chat_channel_members (channel_id, user_id) values ('${alias("chD")}', '${u("tA")}'), ('${alias("chD")}', '${u("s1")}'), ('${alias("chD")}', '${u("s2")}'); update profiles set notification_prefs = null`), () => ctx.emails.map((m) => m.to).join(", ")],
  "how families pay, changed by an admin": ["adminTwo", "PUT", "/accounting/payment-instructions", { paymentInstructions: "To my own account" }, () => sql(`update profiles set email_verified_at=now(), email_verified_address=email where id='${u("adminTwo")}'`)],
  "a school's deletion asked for by an admin": ["adminTwo", "POST", "/schools/sA/request-deletion", { reason: "x" }, () => sql(`insert into school_owner_power_grants (school_id, user_id, power) values ('${u("sA")}', '${u("adminTwo")}', 'deletion') on conflict do nothing; delete from student_applications; delete from tuition_plans; delete from course_enrollments; update courses set school_id='${u("sB")}', program_id=null; update school_memberships set role='admin' where school_id='${u("sA")}'; update profiles set role='admin' where school_id='${u("sA")}'`)],
};

await writes(WRITES);
// What the database refuses (a duplicate, a missing reference, a value it doesn't take) is about what was sent: still 4xx.
if (!only) await check("a refusal by the database stays a 4xx; the same write unanswered is a 500", async () => {
  ctx.allow500();
  const wrong = [];
  for (const [name, table] of [["content: a term", "terms"], ["content: an announcement", "announcements"], ["content: a forum post", "forum_topics"]]) {
    for (const [status, code] of [[409, "23505"], [409, "23503"], [400, "23514"], [500, "XX000"], [503, "57P03"]]) {
      ctx.seed();
      gw.failRest = (m, p) => (m === "POST" && p.startsWith(`/${table}`) ? { status, body: { code, message: `refused ${code}`, details: null, hint: null } } : false);
      const r = await once(WRITES[name].slice(0, 4));
      gw.failRest = null;
      if (status >= 500 ? r.status !== 500 || r.text.includes(code) : r.status < 400 || r.status >= 500) wrong.push(`${name}, ${code}: ${show(r)}`);
    }
  }
  expect(!wrong.length, wrong.join("\n    "));
});

// Pages remembered for a minute (lib/ttlCache.ts): the one who hit the failure is told, but what was
// worked out without the missing rows was kept and shown to the next ones as if it were true.
if (!only || "remembered".includes(only)) await check("a figure worked out while a read failed isn't remembered: the next person gets the true one, also someone who was waiting for the same page", async () => {
  ctx.allow500();
  const PAGES = [["boss", "/super-admin/analytics"], ["boss", "/super-admin/usage"], ["boss", "/super-admin/analytics/schools"], ["adminA", "/certificates/pending"], ["tA", "/at-risk"], ["adminA", "/accounting/balances"], ["adminA", "/admin/activity", "says so"]];
  const wrong = [];
  let tried = 0;
  // A write empties the caches (app.ts); so every round starts from nothing remembered.
  const forget = async () => { await ctx.call("PATCH", "/users/s2", "adminA", { firstName: "Susan" }); await ctx.call("PATCH", `/super-admin/users/s2/suspend`, "boss", { suspended: false }); };
  const stable = (j) => JSON.stringify(j, (k, v) => (typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) ? "T" : v));
  for (const [who, path, saysSo] of PAGES) {
    await forget();
    const good = await once([who, "GET", path]);
    if (good.status !== 200) { wrong.push(`${path}: ${show(good)}`); continue; }
    const want = stable(good.json);
    for (let k = 1; k <= 40; k++) {
      await forget();
      let n = 0, hit = "";
      gw.fault = (service, m, p) => { if (service !== "rest" || (m !== "GET" && !p.startsWith("/rpc/"))) return null; n += 1; if (n !== k) return null; hit = p.slice(0, 80); return "fail"; };
      const [first, waiting] = await Promise.all([once([who, "GET", path]), once([who, "GET", path])]);
      gw.fault = null;
      if (!hit) break;
      tried += 1;
      const next = await once([who, "GET", path]);
      if (next.status !== 200 || stable(next.json) !== want) wrong.push(`${path}, ${hit} failed: the next person is told ${show(next).slice(0, 160)}`);
      if (!saysSo) for (const r of [first, waiting]) if (r.status === 200 && stable(r.json) !== want) wrong.push(`${path}, ${hit} failed: 200 with ${stable(r.json).slice(0, 160)}`);
    }
  }
  expect(tried > 20, `only ${tried} failures tried`);
  expect(!wrong.length, wrong.slice(0, 12).join("\n    ") + ` (${wrong.length})`);
});

if (!only || only.includes("auth/me")) await check("auth/me: a profile that couldn't be read isn't made anew over what the person has changed since", async () => {
  ctx.allow500();
  sql(`update auth.users set raw_user_meta_data = '{"first_name":"Old","last_name":"Signup","phone":"+15550009999"}' where id = '${u("s1")}'; update profiles set phone = '+15551112222' where id = '${u("s1")}'`);
  const mine = () => sql(`select concat_ws('|', first_name, last_name, phone, role) from profiles where id = '${u("s1")}'`).trim();
  const before = mine();
  let hit = 0;
  gw.failRest = (m, p) => m === "GET" && p.startsWith("/profiles") && decodeURIComponent(p).includes("select=*") && ++hit > 0;
  let r;
  try { r = await once(["s1", "GET", "/auth/me"]); } finally { gw.failRest = null; }
  expect(hit > 0 && r.status >= 500, `the read failed ${hit} times: ${show(r)}`);
  expect(mine() === before, `their name and phone were put back: ${before} -> ${mine()}`);
  // Someone who really has none gets one, as before.
  alias("nobody");
  sql(`insert into auth.users (id, email, raw_user_meta_data) values ('${u("nobody")}', 'nobody@x.test', '{"first_name":"Newly"}'); delete from profiles where id = '${u("nobody")}'`);
  const made = await once(["nobody", "GET", "/auth/me"]);
  expect(made.status === 200 && made.json.firstName === "Newly", `made: ${show(made)}`);
});

if (!only || only.includes("confirm e-mail")) await check("confirm e-mail: a confirmation that couldn't be written down isn't called done, and the code still works", async () => {
  ctx.allow500();
  ctx.emails.length = 0;
  const sent = await once(["adminA", "POST", "/me/email-verification/send-code", {}]);
  const code = ctx.emails.map((m) => `${m.text ?? ""} ${m.html ?? ""}`.replace(/#\d{6}/g, "").match(/\b\d{6}\b/)?.[0]).find(Boolean);
  expect(sent.status === 200 && !!code, `the code: ${show(sent)}`);
  let hit = 0;
  gw.failRest = (m, p) => m === "PATCH" && p.startsWith("/profiles") && ++hit > 0;
  let r;
  try { r = await once(["adminA", "POST", "/me/email-verification/verify", { code }]); } finally { gw.failRest = null; }
  expect(hit > 0 && r.status >= 500, `the write failed ${hit} times: ${show(r)}`);
  const again = await once(["adminA", "POST", "/me/email-verification/verify", { code }]);
  const now = await once(["adminA", "GET", "/me/email-verification"]);
  expect(again.status === 200 && now.json.verified === true, `again: ${show(again)} ${show(now)}`);
});

for (const [label, sc] of Object.entries(TOLD)) {
  if (only && !only.split("|").some((o) => `told: ${label}`.includes(o))) continue;
  await check(`told: ${label}: whichever look-up fails once, everybody it is for still hears of it, once`, async () => {
    ctx.allow500();
    const heard = () => sql(`select string_agg(user_id::text || ' ' || type, ',' order by user_id::text, type) from notifications`).trim().replace(/[0-9a-f-]{36}/g, (m) => ctx.A.toA.get(m) ?? m);
    /** Sent after the answer: waited for, up to two seconds. */
    const heardAs = async (want) => { for (let i = 0; i < 20 && heard() !== want; i++) await ctx.settle(100); return heard(); };
    sc[4]?.();
    let want;
    const run = async (k) => {
      let i = 0, hit = "";
      gw.fault = (service, m, p) => { if (service !== "rest" || (m !== "GET" && m !== "HEAD")) return null; i += 1; if (i !== k) return null; hit = decodeURIComponent(p).slice(0, 120); return "fail"; };
      try { const r = await once(sc); if (!k || r.status < 300) await (k ? heardAs(want) : ctx.settle(900)); return { r, hit, n: i }; } finally { gw.fault = null; }
    };
    const good = await run(0);
    expect(good.r.status < 300, `without a fault: ${show(good.r)}`);
    want = heard();
    expect(!!want, "nobody hears of it to begin with");
    const wrong = [];
    for (let k = 1; k <= good.n; k++) {
      ctx.seed();
      sc[4]?.();
      const { r, hit } = await run(k);
      if (r.status < 300 && heard() !== want) wrong.push(`#${k} ${hit}: ${heard() || "nobody"} | expected ${want}`);
      const mailed = sc[5]?.();
      if (mailed) wrong.push(`#${k} ${hit}: e-mailed ${mailed}`);
    }
    expect(!wrong.length, `${wrong.length} of ${good.n}:\n    ` + wrong.join("\n    "));
  });
}

if (!only || only.includes("deleted for good")) await check("deleted for good: an address that couldn't be read doesn't leave an open invitation to come back with", async () => {
  ctx.allow500();
  const wrong = [];
  for (let k = 1; k <= 60; k++) {
    ctx.seed();
    sql(`insert into invitations (school_id, email, role, token, status, invited_by, expires_at) values ('${u("sA")}', 's3@x.test', 'student', 'tok-s3', 'pending', '${u("adminA")}', now() + interval '2 days')`);
    let i = 0, hit = "";
    gw.fault = (service, m, p) => { if (service !== "rest" || m !== "GET") return null; i += 1; if (i !== k) return null; hit = decodeURIComponent(p).slice(0, 120); return "fail"; };
    let r;
    try { r = await once(["boss", "DELETE", "/super-admin/users/s3?confirmPayments=1"]); } finally { gw.fault = null; }
    if (!hit) { expect(k > 3 && r.status < 300, `only ${k} look-ups: ${show(r)}`); break; }
    const gone = sql(`select count(*) from profiles where id='${u("s3")}'`).trim() === "0";
    if (gone && sql(`select count(*) from invitations where email='s3@x.test' and status='pending' and expires_at > now()`).trim() !== "0") wrong.push(`${hit}: deleted, and the invitation still opens`);
  }
  expect(!wrong.length, wrong.join("\n    "));
});

await guards(GUARDS);
await reads(READS);
process.exit(ctx.finish() ? 1 : 0);
