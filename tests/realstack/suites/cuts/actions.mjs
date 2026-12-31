import crypto from "node:crypto";
import { ctx, u, one, PASSWORD, stripe } from "./lab.mjs";
const { sql, ok } = ctx;
const invite = (o) => sql(`insert into invitations (email, role, school_id, status, token, expires_at, invited_by, program_id, student_id, parent_emails, course_ids)
  values ('${o.email}', '${o.role}', '${u("sA")}', 'pending', 'tok-1', now() + interval '3 days', '${u("adminA")}', ${o.program ? `'${u(o.program)}'` : "null"}, ${o.student ? `'${u(o.student)}'` : "null"}, ${o.parents ? `'${JSON.stringify(o.parents)}'` : "null"}, ${o.courses ? `'${JSON.stringify(o.courses.map(u))}'` : "null"})`);
const accept = (who) => (s) => s.call("POST", "/invitations/accept/tok-1", who);
export const ALL = {
  "accept teacher": { setup: async () => invite({ email: "new@x.test", role: "teacher" }), act: accept("neu") },
  "accept student": { setup: async () => {
    invite({ email: "new@x.test", role: "student", program: "prog1", courses: ["cA"], parents: ["p1@x.test", "mum@x.test"] });
    sql(`insert into prior_course_grades (school_id, student_key, course_key, term_key, pending_email, course_title, term_name, letter_grade) values ('${u("sA")}', 'email:new@x.test', 'latin', '2020', 'new@x.test', 'Latin', '2020', 'A')`);
  }, act: accept("neu") },
  "accept parent": { setup: async () => invite({ email: "new@x.test", role: "parent", student: "s1" }), act: accept("neu") },
  // Staff who will teach as well, with their classes chosen; and what somebody is, chosen in the Users page.
  "staff accepts a teacher's courses": { setup: async () => { sql(`update courses set teacher_id = null where id in ('${u("cA")}', '${u("cP1")}')`); invite({ email: "staffA@x.test", role: "teacher", courses: ["cA", "cP1"] }); }, act: accept("staffA") },
  "roles chosen": { setup: async () => {
    sql(`select sq_add_member_role('${u("tA2")}', '${u("sA")}', 'parent', false); insert into parent_student_links (parent_id, student_id) values ('${u("tA2")}', '${u("s1")}') on conflict do nothing`);
    invite({ email: "ta2@x.test", role: "parent", student: "s1" });
  }, act: (s) => s.call("PUT", "/users/tA2/roles", "adminA", { roles: ["student", "staff"], expected: ["teacher", "parent"], privileges: { staff: { chat: false } } }) },
  "teacher becomes student": { setup: async () => { invite({ email: "ta2@x.test", role: "student", program: "prog1" }); sql(`update profiles set test_mode_enabled = true where id = '${u("tA2")}'`); }, act: accept("tA2") },
  "teacher of Beta joins as student": { setup: async () => invite({ email: "tb@x.test", role: "student", program: "prog1" }), act: accept("tB") },

  // ── money by card ──
  "card tuition": { setup: async (h) => {
    ok(await h.call("POST", "/courses/cP1/enroll", "adminA", { studentId: "s3" }), "enrol");
    const [p, i] = one(`select p.id || ' ' || i.id from tuition_payments p join tuition_installments i on i.payment_id = p.id where p.student_id = '${u("s3")}' and p.charge_kind = 'tuition'`).split(" ");
    return { p, i };
  }, act: (s, g) => s.stripe("checkout.session.completed", session(130000, { tuition_payment_id: g.p, tuition_installment_id: g.i })) },
  "paid in cash": { setup: async (h) => { ok(await h.call("POST", "/courses/cP1/enroll", "adminA", { studentId: "s3" }), "enrol"); }, act: (s) => s.call("POST", `/accounting/students/${u("s3")}/ledger`, "adminA", { kind: "payment", amountCents: 10000, currency: "usd", method: "cash" }) },
  "card admission payment": { setup: async () => application({ pay: "due", accepted: true, tuition: 10000 }), act: (s) => s.stripe("checkout.session.completed", session(12500, { type: "admission_payment", admissionPaymentId: PAY })) },
  "card admission payment, by a sponsor": { setup: async () => { application({ pay: "due", accepted: true, tuition: 10000, sponsor: true }); }, act: (s) => s.stripe("checkout.session.completed", session(12500, { type: "admission_payment", admissionPaymentId: PAY })) },
  "card admission payment, not accepted yet": { setup: async () => application({ pay: "due", tuition: 10000 }), act: (s) => s.stripe("checkout.session.completed", session(12500, { type: "admission_payment", admissionPaymentId: PAY })) },
  "card application fee": { setup: async () => application({ fee: 5000 }), act: (s) => s.stripe("checkout.session.completed", session(5000, { type: "application_fee", applicationId: APP, schoolId: u("sA") })) },
  "card course": { setup: async () => application({ fee: 5000, course: "cA2" }), act: (s) => s.stripe("checkout.session.completed", session(5000, { type: "application_fee", applicationId: APP, schoolId: u("sA") })) },
  "card donation": { setup: async () => donation("card", "pending"), act: (s) => s.stripe("checkout.session.completed", session(5000, { type: "donation", donationId: GIFT })) },
  // ── given back ──
  "refund of tuition": { setup: async (h) => {
    const g = await ALL["card tuition"].setup(h);
    ok(await ALL["card tuition"].act(h, g), "paid");
    stripe.refunds.set("pi_1", [refund(130000)]);
  }, act: (s) => s.stripe("refund.created", refund(130000)) },
  "refund of a donation": { setup: async () => { donation("card", "received"); stripe.refunds.set("pi_1", [refund(5000)]); }, act: (s) => s.stripe("refund.created", refund(5000)) },
  "refund of an application fee": { setup: async () => { application({ fee: 5000, paid: true }); stripe.refunds.set("pi_1", [refund(5000)]); }, act: (s) => s.stripe("refund.created", refund(5000)) },
  "declined, paid by card": { setup: async () => application({ pay: "paid", tuition: 10000 }), act: (s) => s.call("PATCH", `/applications/${APP}/status`, "adminA", { status: "rejected", rejectionReason: "Full" }) },
  "declined, paid by hand": { setup: async () => application({ pay: "paid", tuition: 10000, hand: true }), act: (s) => s.call("PATCH", `/applications/${APP}/status`, "adminA", { status: "rejected", rejectionReason: "Full" }) },
  // ── zelle ──
  "zelle tuition confirmed": { setup: async (h) => zelleReport(h), act: (s) => s.call("POST", `/accounting/zelle/reports/${REPORT}/confirm`, "adminA", {}) },
  "zelle tuition undone": { setup: async (h) => { await zelleReport(h); ok(await h.call("POST", `/accounting/zelle/reports/${REPORT}/confirm`, "adminA", {}), "confirm"); }, act: (s) => s.call("POST", `/accounting/zelle/reports/${REPORT}/reopen`, "adminA", { reason: "by mistake" }) },
  "zelle course confirmed": { setup: async () => { application({ fee: 5000, course: "cA2" }); zelleRow("application_fee", 5000); }, act: (s) => s.call("POST", `/accounting/zelle/reports/${REPORT}/confirm`, "adminA", {}) },
  // ── a school ──
  "school made from a request": { setup: async () => { sql(`insert into school_creation_requests (id, requester_id, requester_name, requester_email, requester_phone, suggested_school_name, requested_slug, reason, country, status, email_verified_at) values ('${REQ}', '${u("neu")}', 'Nell New', 'new@x.test', '+15550000000', 'New School', 'new-school', 'For children', 'Peru', 'pending', now())`); }, act: (s) => s.call("POST", `/school-requests/${REQ}/approve`, "super", {}) },
  "ownership accepted": { setup: async (h) => {
    ok(await h.call("POST", "/schools/sA/ownership-transfer", "adminA", { newOwnerId: "tA", password: PASSWORD }), "start");
    const code = ok(await h.call("POST", "/schools/sA/transfer-code/reveal", "adminA", { password: PASSWORD }), "code").code;
    return { id: one(`select id from school_ownership_transfers`), code };
  }, act: (s, g) => s.call("POST", `/ownership-transfers/${g.id}/accept`, "tA", { password: PASSWORD, code: g.code }) },
  "ownership moved by support": { act: (s) => s.call("POST", "/schools/sA/ownership-transfer/override", "super", { newOwnerId: "tA", password: PASSWORD, reason: "The owner has died, papers seen" }) },
  "school deleted": { act: (s) => s.call("POST", "/super-admin/schools/sA/delete", "super", { reason: "x" }) },
  "school restored": { setup: async (h) => { ok(await h.call("POST", "/super-admin/schools/sA/delete", "super", { reason: "x" }), "delete"); return one(`select id from school_archive`); }, act: (s, id) => s.call("POST", `/super-admin/archive/${id}/restore`, "super", {}) },
  "school deleted for good": { setup: async (h) => { ok(await h.call("POST", "/super-admin/schools/sB/delete", "super", { reason: "x" }), "delete"); return one(`select id from school_archive`); }, act: (s, id) => s.call("POST", `/super-admin/archive/${id}/delete-permanently`, "super", { confirmName: "Beta" }) },
  // ── people ──
  "person of two schools removed": { setup: async () => { twoSchools("tA2"); sql(`insert into invitations (email, role, school_id, status, token, expires_at) values ('ta2@x.test', 'staff', '${u("sA")}', 'pending', 'old', now() + interval '2 days')`); }, act: (s) => s.call("DELETE", "/users/tA2", "adminA", {}) },
  "parent of two schools removed": { setup: async () => { twoSchools("p1", "parent"); }, act: (s) => s.call("DELETE", "/users/p1", "adminA", {}) },
  "person deleted": { setup: async () => { sql(`insert into invitations (email, role, school_id, status, token, expires_at) values ('s1@x.test', 'student', '${u("sA")}', 'pending', 'old', now() + interval '2 days')`); }, act: (s) => s.call("DELETE", "/users/s1", "adminA", { confirmPayments: true }) },
  "person deleted by the platform": { setup: async () => { sql(`insert into invitations (email, role, school_id, status, token, expires_at) values ('s1@x.test', 'student', '${u("sA")}', 'pending', 'old', now() + interval '2 days')`); }, act: (s) => s.call("DELETE", "/super-admin/users/s1?confirmPayments=1", "super", {}) },
  "teacher made a student": { setup: async () => { sql(`update profiles set test_mode_enabled = true, test_mode_admin_access = true where id = '${u("tA2")}'`); }, act: (s) => s.call("PATCH", "/users/tA2/role", "adminA", { role: "student" }) },
  "teacher made a student by the platform": { setup: async () => { sql(`update profiles set test_mode_enabled = true, test_mode_admin_access = true where id = '${u("tA2")}'`); }, act: (s) => s.call("PATCH", "/super-admin/users/tA2/role", "super", { role: "student" }) },
  "supervisor made a teacher": { setup: async () => { sql(`insert into platform_supervisor_permissions (user_id, permissions) values ('${u("neu")}', array['users.view']); update profiles set role = 'platform_supervisor' where id = '${u("neu")}'`); }, act: (s) => s.call("PATCH", "/super-admin/users/neu/role", "super", { role: "teacher" }) },
  "several made students": { act: (s) => s.call("POST", "/bulk/users/role", "adminA", { ids: ["tA", "tA2"], role: "student" }) },
  // ── courses ──
  "course deleted": { act: (s) => s.call("DELETE", "/courses/cA", "adminA", { password: PASSWORD }) },
  "empty course deleted": { setup: async () => { sql(`insert into announcements (school_id, course_id, title, content) values ('${u("sA")}', '${u("cP1")}', 'Hi', 'x')`); }, act: (s) => s.call("DELETE", "/courses/cP1", "adminA", { password: PASSWORD }) },
  "program deleted": { setup: async (h) => { ok(await h.call("POST", "/courses/cP1/enroll", "adminA", { studentId: "s3" }), "enrol"); }, act: (s) => s.call("DELETE", "/programs/prog1", "adminA", { password: PASSWORD }) },
  "enrolled by hand": { act: (s) => s.call("POST", "/courses/cP1/enroll", "adminA", { studentId: "s3" }) },
  "several enrolled in a program": { act: (s) => s.call("POST", "/bulk/users/program", "adminA", { ids: ["s2", "s3"], programId: "prog1" }) },
  "students imported": { act: (s) => s.call("POST", "/bulk-import/students/commit", "adminA", { rows: [
    { name: "Ana One", email: "ana@x.test", program: "Diploma", parentEmails: "mum@x.test" }, { name: "Sid NotEnrolled", email: "s3@x.test", program: "Diploma", parentEmails: "p2@x.test, dad@x.test" }] }) },
  "a grade given": { setup: async () => { work(); }, act: (s) => s.call("PATCH", `/submissions/${SUB}/grade`, "tA", { grade: 70 }) },
  "a quiz handed in": { setup: async (h) => quiz(h), act: (s, g) => s.call("PUT", `/quizzes/${QUIZ}/attempts/${g}`, "s1", { answers: { [Q]: "a" } }) },
  "a certificate": { setup: async () => sql(`insert into certificate_settings (school_id, enabled, configured_at) values ('${u("sA")}', true, now())`), act: (s) => s.call("POST", "/certificates/issue", "adminA", { studentId: "s1", courseId: "cA", approved: true }) },
  "sponsor connected again": { setup: async () => { application({ sponsor: true, approved: true }); }, act: (s) => s.call("POST", `/giving/sponsorships/${APP}/access`, "adminA", {}) },
};
/** New ones every time: a stopped server keeps its locks on the old ones, and a server remembers what it tried. */
let APP, PAY, GIFT, REPORT, REQ, SUB, WORK, QUIZ, Q;
const newIds = () => { [APP, PAY, GIFT, REPORT, REQ, SUB, WORK, QUIZ, Q] = Array.from({ length: 9 }, () => crypto.randomUUID()); stripe.refunds.clear(); };
for (const a of Object.values(ALL)) { const setup = a.setup ?? (async () => null); a.setup = (h) => { newIds(); return setup(h); }; }
const session = (amount, metadata) => ({ id: "cs_1", object: "checkout.session", payment_status: "paid", status: "complete", amount_total: amount, currency: "usd", payment_intent: "pi_1", metadata });
const refund = (amount) => ({ id: "re_1", object: "refund", amount, currency: "usd", status: "succeeded", payment_intent: "pi_1" });
function application({ fee = 0, paid = false, course = null, pay = null, accepted = false, tuition = 0, hand = false, sponsor = false, approved = false } = {}) {
  if (course) sql(`insert into tuition_plans (school_id, course_id, amount_cents, currency, allow_full_payment, allow_installments, installment_count) values ('${u("sA")}', '${u(course)}', ${fee}, 'usd', true, false, 1); delete from registration_fees`);
  sql(`insert into student_applications (id, school_id, program_id, applicant_id, applicant_email, applicant_first_name, applicant_last_name, applicant_locale, email_verified_at, status, kind, enroll_course_id, fee_status, fee_amount_cents, fee_currency, fee_stripe_session_id, sponsored, fee_paid_at, fee_payment_method, fee_stripe_payment_intent_id, reviewed_at, congrats_email_status)
    values ('${APP}', '${u("sA")}', ${course ? "null" : `'${u("prog1")}'`}, ${approved ? `'${u("s3")}'` : "null"}, 'gil@x.test', 'Gil', 'Guest', 'en', now(), '${approved ? "approved" : "submitted"}', '${course ? "enrollment" : "application"}', ${course ? `'${u(course)}'` : "null"},
      '${fee ? (paid ? "paid" : "awaiting_payment") : "not_required"}', ${fee || "null"}, 'usd', ${fee ? "'cs_1'" : "null"}, ${sponsor}, ${paid ? "now(), 'stripe', 'pi_1'" : "null, null, null"}, ${approved ? "now(), 'sent'" : "null, null"})`);
  if (sponsor) sql(`insert into application_sponsors (application_id, school_id, first_name, last_name, email, phone, relationship, percent) values ('${APP}', '${u("sA")}', 'Grace', 'Giver', 'grace@x.test', '+15550102030', 'friend', 100)`);
  if (pay) sql(`insert into admission_payments (id, school_id, application_id, payer_kind, payer_name, payer_email, student_name, due_when, registration_cents, tuition_cents, currency, status, accepted_at, accepted_by, method, stripe_session_id, stripe_payment_intent_id, paid_at)
    values ('${PAY}', '${u("sA")}', '${APP}', '${sponsor ? "sponsor" : "applicant"}', '${sponsor ? "Grace Giver" : "Gil"}', '${sponsor ? "grace" : "gil"}@x.test', 'Gil Guest', '${accepted ? "approval" : "application"}', 2500, ${tuition}, 'usd', '${pay}', ${accepted ? `now(), '${u("adminA")}'` : "null, null"},
      ${pay === "paid" ? (hand ? "'zelle', null, null" : "'stripe', 'cs_1', 'pi_1'") : "null, 'cs_1', null"}, ${pay === "paid" ? "now()" : "null"})`);
}
const donation = (method, status) => { sql(`insert into donations (id, school_id, donor_name, donor_email, amount_cents, currency, method, status, reference, stripe_session_id, locale, received_at, thanked_at, stripe_payment_intent_id) values ('${GIFT}', '${u("sA")}', 'Dana', 'dana@x.test', 5000, 'usd', '${method}', '${status}', 'GIFT-1', 'cs_1', 'en', ${status === "received" ? "now(), now(), 'pi_1'" : "null, null, null"})`); };
const zelleRow = (purpose, amount) => sql(`insert into school_payment_methods (school_id, zelle_enabled, zelle_recipient_name, zelle_handle, zelle_handle_type) values ('${u("sA")}', true, 'Alpha', 'pay@alpha.test', 'email');
  insert into manual_payment_reports (id, school_id, method, payer_id, student_id, purpose, application_id, amount_cents, currency, memo_code, status) values ('${REPORT}', '${u("sA")}', 'zelle', '${u("s3")}', '${u("s3")}', '${purpose}', ${purpose === "tuition" ? "null" : `'${APP}'`}, ${amount}, 'usd', 'SQ-ABC', 'pending')`);
async function zelleReport(h) { ok(await h.call("POST", "/courses/cP1/enroll", "adminA", { studentId: "s3" }), "enrol"); zelleRow("tuition", 10000); }
const twoSchools = (who, role = "teacher") => sql(`insert into school_memberships (user_id, school_id, role) values ('${u(who)}', '${u("sB")}', '${role}') on conflict do nothing`);
const work = () => sql(`insert into assignments (id, course_id, title, points_possible, is_published) values ('${WORK}', '${u("cA")}', 'Essay', 100, true); insert into submissions (id, assignment_id, student_id, content, status) values ('${SUB}', '${WORK}', '${u("s1")}', 'mine', 'submitted')`);
async function quiz(h) {
  sql(`insert into quizzes (id, course_id, title, is_published, release_scores_immediately) values ('${QUIZ}', '${u("cA")}', 'Cells', true, true);
    insert into quiz_questions (id, quiz_id, question_text, question, question_type, type, points, options, correct_answer, order_index) values ('${Q}', '${QUIZ}', 'A?', 'A?', 'multiple_choice', 'multiple_choice', 5, '[{"id":"a","text":"A"},{"id":"b","text":"B"}]', '"a"', 0)`);
  return ok(await h.call("POST", `/quizzes/${QUIZ}/attempts`, "s1", {}), "start").id;
}
