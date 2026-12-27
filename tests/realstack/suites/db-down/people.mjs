// The rest of the school while the database is failing (kit.mjs): quizzes, chat, certificates,
// handing over a school, making, deleting and restoring one, help sessions, reminders, the
// scheduled work, and removing someone who belongs to two schools.
//   node suites/db-down/people.mjs [filter]       DB_DOWN_SHOW=1, DB_DOWN_MODES=blip,lost,pair,down
import { createHash } from "node:crypto";
import { makeKit } from "./kit.mjs";
import { gw } from "../../gateway.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

process.env.TRANSFER_CODE_KEY = "q8nY0m7T1pVb3fZ6cH2kL9sR4wX5aE1dG8jU0iO3yQk="; // test-only
const HS = "cccccccc-0000-4000-8000-0000000000c1", TR = "cccccccc-0000-4000-8000-0000000000c2"; // a help session, a transfer
const AS = "cccccccc-0000-4000-8000-0000000000c3"; // an assignment or a program of the scheduled work
const PW = "right-pw-123";
// From one moment, so a notice that names the time reads the same after the minute turns.
const START = Date.now();
const at = (d) => new Date(START + d * 86400000).toISOString();
function seedObject() {
  const s = coreSeed();
  // sE has nobody but its admin; sG was deleted yesterday and can come back.
  s.schools.push({ id: "sE", name: "Empty", slug: "empty", is_active: true }, { id: "sG", name: "Gone", slug: "gone", is_active: false, deleted_at: at(-1) });
  s.profiles.push(
    { id: "boss", role: "super_admin", school_id: null, first_name: "Bo", last_name: "Boss", email: "boss@x.test" },
    { id: "newS", role: null, school_id: null, first_name: "Nel", last_name: "New", email: "news@x.test" },
    { id: "mm", role: "student", school_id: "sA", first_name: "Max", last_name: "Multi", email: "mm@x.test", test_mode_enabled: true, test_mode_admin_access: true },
    { id: "ed", role: "admin", school_id: "sE", first_name: "Ed", last_name: "Empty", email: "ed@x.test" },
    { id: "gus", role: "admin", school_id: "sG", first_name: "Gus", last_name: "Gone", email: "gus@x.test" },
  );
  s.school_memberships = [...s.profiles.filter((p) => p.school_id).map((p) => ({ user_id: p.id, school_id: p.school_id, role: p.role })), { user_id: "mm", school_id: "sB", role: "teacher" }];
  s.course_enrollments.push({ course_id: "cA", student_id: "mm", status: "active" });
  const q = (quiz_id, id, extra) => ({ id, quiz_id, type: "multiple_choice", question: "2+2?", options: [{ id: "a", text: "3", is_correct: false }, { id: "b", text: "4", is_correct: true }], correct_answer: "b", points: 10, order_index: 0, ...extra });
  s.quizzes = [
    { id: "qz", course_id: "cA", title: "Quiz", created_by: "tA", is_published: true, attempt_limit: 1, release_scores_immediately: true },
    { id: "qn", course_id: "cA", title: "Unpublished", created_by: "tA", is_published: false, release_scores_immediately: true },
  ];
  s.quiz_questions = [q("qz", "q1"), q("qz", "q2", { type: "essay", question: "Why?", options: null, correct_answer: null, order_index: 1 }), q("qn", "q3")];
  // One question comes from a bank, drawn when the quiz is started.
  s.question_banks = [{ id: "bk", school_id: "sA", name: "Bank" }];
  s.question_bank_questions = [{ id: "bq1", bank_id: "bk", type: "multiple_choice", question: "3+3?", options: [{ id: "a", text: "6", is_correct: true }, { id: "b", text: "7", is_correct: false }], correct_answer: "a", points: 10 }];
  s.quiz_bank_draws = [{ id: "dw1", quiz_id: "qz", bank_id: "bk", draw_count: 1 }];
  s.quiz_attempts = [
    { id: "atOpen", quiz_id: "qz", student_id: "s1", status: "in_progress", attempt_number: 1, answers: {}, drawn_question_ids: ["bq1"] },
    { id: "atDone", quiz_id: "qz", student_id: "s2", status: "submitted", attempt_number: 1, submitted_at: at(-1), answers: { q1: "b", q2: "Because" }, earned_points: 10, total_points: 20 },
  ];
  s.chat_channels = [{ id: "ch1", school_id: "sA", name: "Staff", type: "private", is_private: true, created_by: "adminA" }];
  s.chat_channel_members = [{ channel_id: "ch1", user_id: "adminA" }, { channel_id: "ch1", user_id: "tA" }];
  s.chat_messages = [{ id: "cm1", channel_id: "ch1", sender_id: "tA", content: "Hello" }];
  s.certificate_settings = [{ school_id: "sA", enabled: true, configured_at: at(-3) }];
  s.certificates = [{ id: "ce1", school_id: "sA", student_id: "s2", course_id: "cA", verification_code: "OLD-CODE-1", student_name: "Sue Two", course_name: "Biology", school_name: "Alpha", title: "Certificate", body: "Well done" }];
  s.school_archive = [{ id: "ar1", school_id: "sG", school_data: { id: "sG", name: "Gone" }, stats_snapshot: {}, deleted_by: "boss", restore_deadline: at(20) }];
  s.school_creation_requests = [{ id: "rq1", requester_id: "newS", requester_name: "Nel New", requester_email: "news@x.test", requester_phone: "+15550102030", suggested_school_name: "Nova", reason: "A new school", requested_slug: "nova", website: "https://nova.test", status: "pending", email_verified_at: at(-1) }];
  s.school_deletion_requests = [{ id: "dr1", school_id: "sE", school_name: "Empty", requested_by: "ed", status: "pending" }];
  s.reminders = [{ id: "rm1", school_id: "sA", created_by: "tA", target_user_id: "s1", course_id: "cA", message: "Bring a pen", send_at: at(1), type: "teacher_to_student" }];
  return s;
}
const kit = await makeKit({ name: "db-down-people", seedObject, afterSeed: () => after(), compared: ["chat_channels", "chat_channel_members"] });
const { ctx, writes, guards, reads, twiceWhileSlow, u } = kit;
const { sql } = ctx;
function after() {
  sql(`update schools set owner_id='${u("adminA")}' where id='${u("sA")}'; update schools set owner_id='${u("ed")}' where id='${u("sE")}'; truncate help_settings;
    update auth.users set encrypted_password = encode(sha256('${PW}'::bytea), 'hex');
    update profiles p set email_verified_at = now(), email_verified_address = lower(x.email) from auth.users x where x.id = p.id and p.id in ('${u("adminA")}', '${u("tA")}')`);
  globalThis.__resetReauth?.();
  globalThis.__clearHelpCache?.();
}
const hash = (x) => createHash("sha256").update(x).digest("hex");
const help = (extra) => () => { const r = { id: HS, school_id: u("sA"), helped_id: u("s1"), helper_id: u("tA"), helped_name: "Sam One", helper_name: "Tom Teach", kind: "request", helped_role: "student", helper_role: "teacher", expires_at: at(0.02), ...extra }; sql(`insert into help_sessions (${Object.keys(r).join(",")}) values (${Object.values(r).map((v) => `'${v}'`).join(",")})`); };
const waiting = () => sql(`insert into school_ownership_transfers (id, school_id, from_user_id, to_user_id, started_by, status, expires_at) values ('${TR}', '${u("sA")}', '${u("adminA")}', '${u("tA")}', '${u("adminA")}', 'pending', now() + interval '2 days')`);
const approved = () => sql(`update school_deletion_requests set status='approved', reviewed_at=now() where id='${u("dr1")}'`);
const noOpen = () => sql(`delete from school_deletion_requests`);

const done = [400, 404, 409, 410];
/** The archived school gets an owner, a student with work and a grade, and books that are settled. */
const withBooks = () => sql(`
  update schools set owner_id = '${u("ed")}' where id = '${u("sG")}';
  insert into school_memberships (user_id, school_id, role) values ('${u("s3")}', '${u("sG")}', 'student') on conflict do nothing;
  insert into courses (id, school_id, teacher_id, title, is_published) values ('0c0c0c0c-0000-4000-8000-000000000001', '${u("sG")}', null, 'Gone course', true);
  insert into course_enrollments (course_id, student_id, status) values ('0c0c0c0c-0000-4000-8000-000000000001', '${u("s3")}', 'active');
  insert into assignments (id, course_id, title, points_possible, is_published) values ('0c0c0c0c-0000-4000-8000-000000000002', '0c0c0c0c-0000-4000-8000-000000000001', 'Gone essay', 10, true);
  insert into submissions (assignment_id, student_id, content, grade, status) values ('0c0c0c0c-0000-4000-8000-000000000002', '${u("s3")}', 'text', 7, 'graded');
  insert into tuition_payments (school_id, student_id, amount_cents, payment_method, status) values ('${u("sG")}', '${u("s3")}', 10000, 'full', 'paid');
  insert into tuition_ledger_entries (school_id, student_id, amount_cents, kind, method, receipt_number) values ('${u("sG")}', '${u("s3")}', 10000, 'payment', 'cash', 'R-1');
  insert into donations (school_id, donor_name, donor_email, amount_cents, method, status, reference, received_at) values ('${u("sG")}', 'Dora Giver', 'dora@x.test', 7500, 'other', 'received', 'D-1', now());
  insert into expenses (school_id, category, description, amount_cents) values ('${u("sG")}', 'rent', 'Hall', 30000);`);
const all = ["blip", "lost", "pair", "down"];
const WRITES = {
  "quiz: started": ["mm", "POST", "/quizzes/qz/attempts", {}, undefined, { modes: ["blip", "lost"] }],
  "quiz: answers kept while working": ["s1", "PATCH", "/quizzes/qz/attempts/atOpen/answers", { answers: { q1: "b" } }],
  "quiz: handed in": ["s1", "PUT", "/quizzes/qz/attempts/atOpen", { answers: { q1: "b", q2: "Because", bq1: "a" } }, undefined, { modes: all, done: [400, 409] }],
  "quiz: an essay marked": ["tA", "PATCH", "/quizzes/qz/attempts/atDone/grade", { scores: { q2: 7 } }, undefined, { modes: ["blip", "lost"] }],
  // Whether its students were told is noted on it; the scheduled work tells them otherwise.
  "quiz: published": ["tA", "POST", "/quizzes/qn/publish", {}, undefined, { heals: true }],
  "quiz: a new one": ["tA", "POST", "/quizzes", { title: "New quiz", courseId: "cA", course_id: "cA" }],
  "quiz: a question": ["tA", "POST", "/quizzes/qn/questions", { type: "true_false", question: "Sky is blue", options: [{ id: "true", text: "True", is_correct: true }, { id: "false", text: "False", is_correct: false }], correct_answer: "true", points: 2 }],
  "quiz: deleted": ["tA", "DELETE", "/quizzes/qn", undefined, undefined, { done }],
  "chat: a group": ["tA", "POST", "/chat/channels", { name: "Trip", type: "private", memberIds: ["adminA", "tA2"] }],
  "chat: a conversation of two": ["tA", "POST", "/chat/channels", { type: "direct", memberIds: ["adminA"] }, undefined, { modes: all }],
  "chat: a message": ["adminA", "POST", "/chat/channels/ch1/messages", { content: "Hi there" }, undefined, { modes: ["blip"] }],
  "chat: a message corrected": ["tA", "PATCH", "/chat/messages/cm1", { content: "Hello all" }],
  "chat: a message deleted": ["tA", "DELETE", "/chat/messages/cm1", undefined, undefined, { done }],
  "chat: a reaction": ["adminA", "POST", "/chat/messages/cm1/reactions", { emoji: "👍" }],
  "chat: a group archived": ["adminA", "PUT", "/chat/channels/ch1/archive", { archived: true }],
  "certificate: issued": ["adminA", "POST", "/certificates/issue", { studentId: "s1", courseId: "cA", approved: true }, undefined, { modes: ["blip", "lost"], done }],
  "certificate: taken back": ["adminA", "POST", "/certificates/ce1/revoke", { reason: "copied work" }, undefined, { done }],
  "certificate: the wording": ["adminA", "PUT", "/certificates/settings", { title: "Diploma", bodyTemplate: "{{student}} finished", accentColor: "#c9a054", passPercent: 60, issueMode: "approval", signatories: [] }],
  "ownership: offered": ["adminA", "POST", "/schools/sA/ownership-transfer", { newOwnerId: "tA", password: PW }, undefined, { done }],
  "ownership: withdrawn": ["adminA", "POST", "/schools/sA/ownership-transfer/cancel", {}, waiting, { modes: ["blip", "lost"], done }],
  // A new code that couldn't be written is made when the new owner first looks at it.
  "ownership: moved by support": ["boss", "POST", "/schools/sA/ownership-transfer/override", { newOwnerId: "tA", password: PW, reason: "Support ticket 1234 for this school" }, waiting, { modes: ["blip", "lost"], done, ignore: ["school_transfer_codes"] }],
  "ownership: a new code": ["adminA", "POST", "/schools/sA/transfer-code/reveal", { password: PW }],
  "school: made by the platform": ["boss", "POST", "/schools/create", { name: "Delta", slug: "delta" }, undefined, { modes: ["blip"], done }],
  "school: a request approved": ["boss", "POST", "/school-requests/rq1/approve", {}, undefined, { modes: all, done }],
  "school: a request refused": ["boss", "POST", "/school-requests/rq1/reject", { notes: "Not now" }, undefined, { done }],
  "school: asked to be deleted": ["ed", "POST", "/schools/sE/request-deletion", { reason: "closing" }, noOpen, { modes: ["blip", "lost"] }],
  "school: its deletion approved": ["boss", "POST", "/super-admin/deletion-requests/dr1/approve", {}, undefined, { modes: all, done }],
  "school: its deletion refused": ["boss", "POST", "/super-admin/deletion-requests/dr1/reject", { review_notes: "keep" }, undefined, { done }],
  "school: its deletion carried out": ["boss", "POST", "/super-admin/schools/sE/execute-deletion", {}, approved, { modes: all, done }],
  "school: deleted by the platform": ["boss", "POST", "/super-admin/schools/sE/delete", { reason: "closed" }, undefined, { modes: all, done }],
  "school: restored": ["boss", "POST", "/super-admin/archive/ar1/restore", {}, undefined, { modes: all, done }],
  "school: gone for good": ["boss", "POST", "/super-admin/archive/ar1/delete-permanently", { confirmName: "Gone" }, undefined, { modes: all, done }],
  // With people, courses, work and settled books: the books are kept once, whichever request fails.
  "school: one with its books gone for good": ["boss", "POST", "/super-admin/archive/ar1/delete-permanently", { confirmName: "Gone" }, withBooks, { modes: all, done }],
  "school: an empty one deleted": ["boss", "DELETE", "/super-admin/schools/sE/quick-delete", undefined, undefined, { done }],
  "school: suspended": ["boss", "PATCH", "/super-admin/schools/sA/toggle-active", { isActive: false }, undefined, { modes: ["blip", "lost"] }],
  "help: asked": ["s1", "POST", "/help/sessions", { kind: "request", personId: "tA", topic: "Please", category: "assignments" }, undefined, { done }],
  "help: accepted": ["tA", "POST", "/help/sessions/" + HS + "/accept", {}, help({ status: "pending" }), { modes: ["blip", "lost"], done }],
  "help: a code": ["s1", "POST", "/help/sessions/" + HS + "/code", {}, help({ status: "accepted", accepted_at: at(0) })],
  "help: ended": ["s1", "POST", "/help/sessions/" + HS + "/stop", {}, help({ status: "active", started_at: at(0), token_hash: hash("t"), helped_seen_at: at(0), helper_seen_at: at(0) }), { modes: ["blip", "lost"], done }],
  "help: the settings": ["adminA", "PUT", "/help/settings", { enabled: true, adminsOffer: false }],
  "reminder: written": ["tA", "POST", "/reminders", { course_id: "cA", target_role: "student", message: "Test tomorrow", send_at: at(1) }],
  "reminder: deleted": ["tA", "DELETE", "/reminders/rm1", undefined, undefined, { done }],
  "someone of two schools removed": ["adminA", "DELETE", "/users/mm", undefined, undefined, { modes: ["blip", "lost", "pair"], done }],
};
const GUARDS = {
  "a second attempt at a quiz of one": ["s2", "POST", "/quizzes/qz/attempts", {}],
  "a quiz of a course one isn't in": ["s3", "POST", "/quizzes/qz/attempts", {}],
  "marks by another course's teacher": ["tA2", "PATCH", "/quizzes/qz/attempts/atDone/grade", { scores: { q2: 7 } }],
  "someone else's attempt": ["s2", "PUT", "/quizzes/qz/attempts/atOpen", { answers: { q1: "b" } }],
  "a chat one isn't in": ["s1", "POST", "/chat/channels/ch1/messages", { content: "hi" }],
  "someone else's message changed": ["adminA", "PATCH", "/chat/messages/cm1", { content: "I resign" }],
  "a certificate before the course is finished": ["adminB", "POST", "/certificates/issue", { studentId: "s1", courseId: "cA", approved: true }],
  "a school handed over with a wrong password": ["adminA", "POST", "/schools/sA/ownership-transfer", { newOwnerId: "tA", password: "nope-nope" }],
  "a school offered to a student": ["adminA", "POST", "/schools/sA/ownership-transfer", { newOwnerId: "s1", password: PW }],
  "a school offered by another admin": ["tA", "POST", "/schools/sA/ownership-transfer", { newOwnerId: "tA2", password: PW }],
  "a school with people quickly deleted": ["boss", "DELETE", "/super-admin/schools/sA/quick-delete", undefined],
  "a school of that name already": ["boss", "POST", "/schools/create", { name: "Alpha", slug: "alpha-2" }],
  "a request for a name that is taken": ["boss", "POST", "/school-requests/rq1/approve", { name: "Alpha" }],
  "a deletion nobody approved": ["boss", "POST", "/super-admin/schools/sA/execute-deletion", {}],
  "a school restored too late": ["boss", "POST", "/super-admin/archive/ar1/restore", {}, () => sql(`update school_archive set restore_deadline = now() - interval '1 day'`)],
  "help from another school's teacher": ["s1", "POST", "/help/sessions", { kind: "request", personId: "tB", topic: "Please", category: "assignments" }],
  "a wrong help code": ["tA", "POST", "/help/sessions/" + HS + "/enter", { code: "000000" }, help({ status: "accepted", accepted_at: at(0), code_hash: hash("x"), code_expires_at: at(0.01) })],
  "a reminder to another course's student": ["tA", "POST", "/reminders", { course_id: "cA2", target_role: "student", message: "x", send_at: at(1) }],
};
const READS = {
  "the quiz": ["s2", "/quizzes/qz"],
  "the teacher's quiz": ["tA", "/quizzes/qz"],
  "attempts": ["tA", "/quizzes/qz/attempts"],
  "own attempts": ["s2", "/quizzes/qz/attempts"],
  "a quiz's figures": ["tA", "/quizzes/qz/analytics"],
  "conversations": ["tA", "/chat/channels"],
  "messages": ["tA", "/chat/channels/ch1/messages"],
  "certificates": ["adminA", "/certificates"],
  "a certificate checked": [null, "/certificates/verify/OLD-CODE-1"],
  "the owner's card": ["adminA", "/schools/sA/ownership-transfer", waiting],
  "an offered school": ["tA", "/ownership-transfers/" + TR, waiting],
  "school requests": ["boss", "/school-requests"],
  "deletion requests": ["boss", "/super-admin/deletion-requests"],
  "deleted schools": ["boss", "/super-admin/archive"],
  "every school": ["boss", "/super-admin/schools"],
  "help sessions": ["s1", "/help/sessions", help({ status: "pending" })],
  "who can help": ["s1", "/help/people?kind=request"],
  "reminders": ["tA", "/reminders"],
};
await writes(WRITES);
await twiceWhileSlow({ "quiz: started": WRITES["quiz: started"], "quiz: handed in": WRITES["quiz: handed in"], "school: a request approved": WRITES["school: a request approved"], "certificate: issued": WRITES["certificate: issued"] });
// The scheduled work runs again by itself: what one run couldn't do, the next one does, once.
// (A claim whose answer is lost loses its reminder: sending it twice would be worse.)
const run = { headers: { "X-Cron-Secret": process.env.CRON_SECRET }, heals: true, also: ["notifications"], settle: 150, modes: ["blip"] };
const job = (set) => [null, "POST", "/internal/run-scheduled", {}, set, run];
// Another due time at each try (the server remembers what it has told), always within the same minute (the notice names it).
let tries = 0;
const dueTomorrow = () => new Date(Math.floor(START / 60000) * 60000 + 20 * 3600000 + tries++).toISOString();
const assignment = (cols, vals) => () => sql(`insert into assignments (id, course_id, title, is_published${cols}) values ('${AS}', '${u("cA")}', 'Essay', true${typeof vals === "function" ? vals() : vals})`);
await writes({
  "scheduled: a reminder that is due": job(() => sql(`update reminders set send_at = now() - interval '1 minute'`)),
  "scheduled: an assignment that opens": job(assignment(", available_from", ", now() - interval '1 minute'")),
  "scheduled: an assignment due tomorrow": job(assignment(", open_notified_at, due_date", () => `, now(), '${dueTomorrow()}'`)),
  "scheduled: a program that ended": job(() => sql(`insert into programs (id, school_id, name, is_active, start_date, end_date) values (gen_random_uuid(), '${u("sA")}', 'Diploma', true, current_date - 90, current_date - 8)`)),
});
await kit.check("scheduled: a parents' digest whose run can't be recorded goes out at the next run, once", async () => {
  ctx.allow500();
  sql(`insert into school_digest_settings (school_id, enabled, frequency, next_run_at) values ('${u("sA")}', true, 'weekly', now() - interval '1 minute')`);
  let failed = 0;
  const go = (fault) => kit.under(job(), fault);
  gw.failRest = (m, p) => m === "POST" && p.startsWith("/digest_runs") && ++failed === 1;
  try { for (let i = 0; i < 3; i++) await go(); } finally { gw.failRest = null; }
  const runs = sql(`select string_agg(status, ',') from digest_runs`).trim();
  ctx.expect(failed > 1 && runs === "completed" && sql(`select next_run_at > now() from school_digest_settings`).trim() === "t", `runs: ${runs}, tried ${failed}`);
});
await kit.check("someone who became the owner a moment ago isn't removed, and keeps their courses", async () => {
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("tA")}', '${u("sB")}', 'teacher'); update schools set owner_id='${u("tA")}' where id='${u("sA")}'`);
  const before = kit.state();
  const r = await ctx.call("DELETE", "/users/tA", "adminA");
  const changed = kit.diff(kit.state(), before);
  ctx.expect(r.status === 409 && r.json.code === "owns_school" && !changed.length, `${ctx.show(r)} ${changed.join("; ")}`);
});
await guards(GUARDS);
await reads(READS);
process.exit(ctx.finish() ? 1 : 0);
