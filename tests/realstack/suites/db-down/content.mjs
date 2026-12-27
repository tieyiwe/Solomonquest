// The rest of what a school writes while the database is failing (kit.mjs): attendance for the whole
// class, lessons and their locks, question banks, settings that are merged into what is saved, notes,
// programs, certificates given by themselves. A read that fails before a write must stop it: "nobody
// is marked yet", "no settings are saved yet" and "this lesson isn't locked" are answers, not failures.
//   node suites/db-down/content.mjs [filter]       DB_DOWN_SHOW=1, DB_DOWN_MODES=blip,lost,pair,down
import { makeKit } from "./kit.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const day = new Date().toISOString().slice(0, 10);
const START = Date.now();
const at = (d) => new Date(START + d * 86400000).toISOString();
function seedObject() {
  const s = coreSeed();
  s.profiles.push({ id: "boss", role: "super_admin", school_id: null, first_name: "Bo", last_name: "Boss", email: "boss@x.test" });
  Object.assign(s.profiles.find((p) => p.id === "s1"), { notification_prefs: { email: false, chat: false } });
  Object.assign(s.schools[0], { branding: { stats_visible: false, announcement_text: "Open day" }, enabled_features: { chat: false, forum: true }, assignment_routing: null });
  s.programs = [{ id: "prog1", school_id: "sA", name: "Diploma", is_active: true }];
  s.registration_fees = [{ id: "rf1", school_id: "sA", program_id: null, course_id: null, amount_cents: 2000, currency: "usd" }];
  s.tuition_plans = [{ id: "tp1", school_id: "sA", program_id: "prog1", course_id: null, amount_cents: 60000, currency: "usd", allow_full_payment: true, allow_installments: false, installment_count: 1, registration_included: true }];
  s.attendance = [{ id: "att1", course_id: "cA", student_id: "s1", session_date: day, status: "absent", marked_by: "tA", note: "Ill" }];
  s.assignments = [{ id: "as1", course_id: "cA", title: "Essay", max_grade: 100, points_possible: 100, is_published: true, due_date: at(-2), created_by: "tA" }, { id: "asLock", course_id: "cA", title: "After the lesson", points_possible: 10, is_published: true, created_by: "tA" }];
  s.submissions = [{ id: "sub1", assignment_id: "as1", student_id: "s1", content: "Mine", status: "submitted", submitted_at: at(-1) }];
  s.quizzes = [{ id: "qz", course_id: "cA", title: "Quiz", created_by: "tA", is_published: true, release_scores_immediately: true }];
  s.quiz_questions = [{ id: "q1", quiz_id: "qz", type: "short_answer", question: "2+2?", correct_answer: "4", points: 10, order_index: 0 }];
  s.course_modules = [{ id: "m1", course_id: "cA", title: "One", position: 0, is_published: true }, { id: "m2", course_id: "cA", title: "Two", position: 1, is_published: true, prerequisite_mode: "previous" }];
  s.course_lessons = [{ id: "le1", course_id: "cA", module_id: "m1", title: "Read this", is_published: true }];
  s.course_module_items = [
    { id: "it1", course_id: "cA", module_id: "m1", item_type: "lesson", lesson_id: "le1", position: 0 },
    { id: "it2", course_id: "cA", module_id: "m2", item_type: "quiz", quiz_id: "qz", position: 0 },
    { id: "it3", course_id: "cA", module_id: "m2", item_type: "assignment", assignment_id: "asLock", position: 1 },
  ];
  s.question_banks = [{ id: "bk", school_id: "sA", name: "Bank", created_by: "tA" }];
  s.question_bank_questions = [{ id: "bq1", bank_id: "bk", type: "short_answer", question: "3+3?", correct_answer: "6", points: 5, position: 0 }];
  s.school_risk_settings = [{ school_id: "sA", min_grade_percent: 45, min_attendance_percent: 55, max_missing_or_late: 9, inactive_days: 40 }];
  s.certificate_settings = [{ school_id: "sA", enabled: true, configured_at: at(-3), issue_mode: "auto", pass_percent: 50 }];
  s.forum_topics = [{ id: "ft1", school_id: "sA", course_id: "cA", created_by: "tA", posted_by: "tA", title: "Topic", content: "c" }];
  s.forum_comments = [{ id: "fc1", topic_id: "ft1", content: "Yes", posted_by: "s1", author_id: "s1" }];
  s.notes = [{ id: "nt1", school_id: "sA", owner_id: "tA", title: "Mine", content: "Text" }];
  s.terms = [{ id: "te1", school_id: "sA", name: "Autumn", start_date: "2026-09-01", end_date: "2026-12-20" }];
  s.prior_course_grades = [];
  return s;
}
const kit = await makeKit({ name: "db-down-content", seedObject, afterSeed: () => after(), compared: ["certificates"] });
const { ctx, writes, guards, reads, u } = kit;
const { sql, expect } = ctx;
function after() {
  sql(`update schools set owner_id='${u("adminA")}' where id='${u("sA")}'; delete from certificates`);
}
/** Handed in a day after the date, which costs 10 points; this student had until tomorrow, and pays nothing. */
const given = () => sql(`update assignments set late_penalty_per_day = 10 where id = '${u("as1")}'; insert into assignment_extensions (assignment_id, student_id, extended_due_at) values ('${u("as1")}', '${u("s1")}', now() + interval '1 day')`);
const waiting = () => sql(`insert into invitations (email, role, school_id, invited_by, status, expires_at) values ('wait@x.test', 'student', '${u("sA")}', '${u("adminA")}', 'pending', now() + interval '5 days')`);
const done = [404, 409, 410];
const WRITES = {
  "attendance: everyone else is here": ["tA", "PUT", "/courses/cA/attendance/roll", { date: day, markAllPresent: true }],
  "attendance: a class day started": ["tA", "POST", "/courses/cA/attendance/sessions", { date: day }],
  "at-risk: one of the limits": ["adminA", "PUT", "/at-risk/settings", { minGradePercent: 65 }],
  "a person's notification choices": ["s1", "PUT", "/users/me/notification-prefs", { grades: false }],
  "someone's role changed by the platform": ["boss", "PATCH", "/users/tA2/role", { role: "staff" }],
  "the school's page": ["adminA", "PUT", "/schools/sA/branding", { hero_settings: { a: 1 } }],
  "the school's switches": ["boss", "PATCH", "/super-admin/schools/sA/features", { enabled_features: { notes: true } }],
  "the school's details": ["adminA", "PATCH", "/schools/sA", { description: "A school", applicationsOpen: true }],
  "a price changed": ["adminA", "POST", "/tuition-plans", { programId: "prog1", amountCents: 70000, currency: "usd", allowFullPayment: true, allowInstallments: false }],
  "a program changed": ["adminA", "PATCH", "/programs/prog1", { name: "Degree", isActive: false }],
  "a course changed": ["adminA", "PATCH", "/courses/cA", { title: "Biology 2", teacherId: "tA2", programId: "prog1", termId: "te1" }],
  "a course's live class": ["tA", "PUT", "/courses/cA/live-settings", { is_live: true, class_date: at(2) }],
  "a term changed": ["adminA", "PATCH", "/terms/te1", { endDate: "2026-12-22" }],
  "an assignment changed": ["tA", "PATCH", "/assignments/as1", { title: "Essay 2", dueDate: at(3) }, () => sql("update assignments set open_notified_at = now()")],
  "an assignment deleted": ["tA", "DELETE", "/assignments/asLock", undefined, undefined, { done }],
  "more time for a student": ["tA", "PUT", "/assignments/as1/extensions/s1", { extendedDueAt: at(4), waivePenalty: true }],
  "more time taken back": ["tA", "DELETE", "/assignments/as1/extensions/s1", undefined, given],
  "a grade for work with more time": ["tA", "PATCH", "/submissions/sub1/grade", { grade: 90 }, given],
  "a grade that finishes nothing yet": ["tA", "PATCH", "/submissions/sub1/grade", { grade: 90 }],
  "a module changed": ["tA", "PATCH", "/modules/m2", { title: "Second", prerequisiteMode: "module", prerequisiteModuleId: "m1" }],
  "a new module": ["tA", "POST", "/courses/cA/modules", { title: "Three" }],
  "modules in another order": ["tA", "PUT", "/courses/cA/modules/order", { moduleIds: ["m2", "m1"] }],
  "a new lesson": ["tA", "POST", "/modules/m1/lessons", { title: "Next", body: "Text", isPublished: true }],
  "a lesson changed": ["tA", "PATCH", "/lessons/le1", { title: "Read that", isSequential: true }],
  "a quiz put in a module": ["tA", "POST", "/modules/m1/items", { itemType: "quiz", quizId: "qz" }],
  "a module's items in another order": ["tA", "PUT", "/modules/m2/items/order", { itemIds: ["it3", "it2"] }],
  "a module deleted": ["tA", "DELETE", "/modules/m1", undefined, undefined, { done }],
  "a lesson finished": ["s1", "POST", "/lessons/le1/complete", {}],
  "a new question bank": ["tA", "POST", "/question-banks", { name: "Second" }],
  "a question in a bank": ["tA", "POST", "/question-banks/bk/questions", { type: "short_answer", question: "1+1?", correct_answer: "2", points: 3 }],
  "a quiz's questions into a bank": ["tA", "POST", "/question-banks/bk/import-quiz", { quizId: "qz" }],
  "a bank's question into a quiz": ["tA", "POST", "/quizzes/qz/bank-questions", { bankId: "bk", questionIds: ["bq1"] }],
  "questions drawn from a bank": ["tA", "POST", "/quizzes/qz/draws", { bankId: "bk", count: 1 }],
  "a quiz changed": ["tA", "PUT", "/quizzes/qz", { title: "Quiz 2" }, () => sql("update quizzes set open_notified_at = now()")],
  "a like": ["s1", "POST", "/forum/topics/ft1/react", { reaction: "like" }],
  "a comment deleted": ["adminA", "DELETE", "/forum/comments/fc1", undefined, undefined, { done }],
  "a note": ["tA", "POST", "/notes", { title: "Note", content: "Text" }],
  "a note shared": ["tA", "POST", "/notes/nt1/share", { user_id: "adminA", permission: "edit" }],
  "a transcript code": ["s1", "POST", "/transcripts/shares", { expiresInDays: 30 }],
  // Someone here already, someone invited already, someone new.
  "a list of students brought in": ["adminA", "POST", "/bulk-import/students/commit", { rows: [{ email: "s1@x.test", courses: "History" }, { email: "wait@x.test", firstName: "Will", lastName: "Wait", courses: "Biology" }, { email: "fresh@x.test", firstName: "Fay", lastName: "Fresh", program: "Diploma" }] }, waiting, { settle: 100 }],
  "a list of courses brought in": ["adminA", "POST", "/bulk-import/courses/commit", { rows: [{ title: "Chemistry", code: "CHEM1", teacherEmail: "ta@x.test", term: "Autumn" }, { title: "Biology again", code: "BIO1" }] }, () => sql(`update courses set code = 'BIO1' where id = '${u("cA")}'`)],
  "a digest set up": ["adminA", "PUT", "/parent-digest/settings", { enabled: true, frequency: "weekly", weekday: 5, sendTime: "16:00", timezone: "UTC" }],
};
const GUARDS = {
  "a quiz whose lesson comes first": ["s1", "POST", "/quizzes/qz/attempts", {}],
  "work whose lesson comes first": ["s1", "POST", "/assignments/asLock/submissions", { content: "Too soon" }],
};
await writes(WRITES);
await guards(GUARDS);
await kit.check("whichever database request fails while a grade is saved, no certificate is made for a course that isn't finished", async () => {
  ctx.allow500();
  // Everything is graded and passed; a lesson is still open.
  const last = () => sql(`delete from assignments where id='${u("asLock")}'; delete from quizzes where id='${u("qz")}'`);
  const grade = ["tA", "PATCH", "/submissions/sub1/grade", { grade: 90 }, undefined, { settle: 250 }];
  const made = () => Number(sql("select count(*) from certificates").trim());
  last();
  const good = await kit.under(grade);
  expect(good.r.status === 200 && made() === 0, `without a fault: ${good.r.status}, ${made()} certificates`);
  const wrong = [];
  for (const t of good.order.slice()) {
    ctx.seed(); last();
    const { hit } = await kit.under(grade, (i, method, key) => key === t && "fail");
    if (made()) wrong.push(hit[0]);
  }
  expect(!wrong.length, `a certificate was made when this failed: ${wrong.join("; ")}`);
  ctx.seed(); last();
  sql(`insert into lesson_completions (lesson_id, course_id, student_id) values ('${u("le1")}', '${u("cA")}', '${u("s1")}')`);
  await kit.under(grade);
  expect(made() === 1, `with the lesson done: ${made()} certificates (1)`);
});
await kit.check("whichever database request fails while the parents' digest is written, every parent still gets it, once and complete", async () => {
  ctx.allow500();
  const due = () => sql(`insert into school_digest_settings (school_id, enabled, frequency, next_run_at) values ('${u("sA")}', true, 'weekly', now() - interval '1 minute');
    insert into announcements (school_id, title, content, posted_by, created_at) values ('${u("sA")}', 'School trip', 'On Friday', '${u("adminA")}', now() - interval '1 hour')`);
  const job = [null, "POST", "/internal/run-scheduled", {}, undefined, { headers: { "X-Cron-Secret": process.env.CRON_SECRET }, settle: 250 }];
  const got = (from) => ctx.emails.slice(from).filter((e) => /p1@x\.test/i.test(JSON.stringify(e.to ?? ""))).map((e) => String(e.html ?? e.text ?? "").replace(/<[^>]*>|https?:\S+/g, " ").replace(/\s+/g, " "));
  due();
  let from = ctx.emails.length;
  const good = await kit.under(job);
  const [want, ...more] = got(from);
  expect(want?.includes("School trip") && !more.length, `without a fault: ${good.r.status}, ${more.length + (want ? 1 : 0)} digests: ${String(want).slice(0, 300)}`);
  const wrong = [];
  for (const t of good.order.slice()) {
    ctx.seed(); due();
    from = ctx.emails.length;
    const { hit } = await kit.under(job, (i, method, key) => key === t && "fail");
    if (!hit.length) continue;
    for (let i = 0; i < 2; i++) await kit.once(job);
    const all = got(from);
    if (all.length !== 1) wrong.push(`${hit[0]}: ${all.length} digests`);
    else if (all[0] !== want) { let i = 0; while (all[0][i] === want[i]) i++; wrong.push(`${hit[0]}: it says "${all[0].slice(Math.max(0, i - 30), i + 60)}" instead of "${want.slice(Math.max(0, i - 30), i + 60)}"`); }
  }
  expect(!wrong.length, `${wrong.length} of ${good.order.length}:\n    ${wrong.join("\n    ")}`);
});
process.exit(ctx.finish() ? 1 : 0);
