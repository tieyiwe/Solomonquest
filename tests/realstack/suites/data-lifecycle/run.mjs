// What must SURVIVE a delete (deepsweep 2026-12-24). The purge walker (sq_purge_rows,
// purge-tools.sql) follows every foreign key from the row being deleted and removes what
// "belongs to" it, whatever the key's own ON DELETE rule says. These checks go through the
// real routes (DELETE /users/:id, DELETE /courses/:id, the console's delete), never a
// hand-written `delete from`, which follows the key's rule and proves nothing.
//   node suites/data-lifecycle/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { sql as hsql } from "../../harness.mjs";

const seedObject = () => ({
  schools: [{ id: "sA", name: "Alpha", slug: "alpha", is_active: true }, { id: "sB", name: "Beta", slug: "beta", is_active: true }],
  profiles: [
    { id: "adminA", role: "admin", school_id: "sA", first_name: "Ada", last_name: "Admin", email: "adminA@x.test" },
    { id: "adminB", role: "admin", school_id: "sB", first_name: "Bea", last_name: "Admin", email: "adminB@x.test" },
    { id: "boss", role: "super_admin", school_id: null, first_name: "Bo", last_name: "Boss", email: "boss@x.test" },
    { id: "tA", role: "teacher", school_id: "sA", first_name: "Tom", last_name: "Teach", email: "tA@x.test" },
    { id: "staffA", role: "staff", school_id: "sA", first_name: "Stan", last_name: "Staff", email: "staffA@x.test" },
    { id: "stuDep", role: "student", school_id: "sA", first_name: "Dina", last_name: "Deposit", email: "dina@x.test" },
    { id: "stuReq", role: "student", school_id: "sA", first_name: "Rita", last_name: "Request", email: "rita@x.test" },
    { id: "sponsor", role: "parent", school_id: "sA", first_name: "Grace", last_name: "Giver", email: "grace@x.test" },
    { id: "stuSp", role: "student", school_id: "sA", first_name: "Stella", last_name: "Star", email: "stella@x.test" },
    // Belong to Alpha only, but Beta holds something of theirs: an application waiting there / the books of a former student.
    { id: "stuApplies", role: "student", school_id: "sA", first_name: "Amy", last_name: "Applies", email: "amy@x.test" },
    { id: "stuFormer", role: "student", school_id: "sA", first_name: "Fred", last_name: "Former", email: "fred@x.test" },
  ],
  school_memberships: [
    { user_id: "adminA", school_id: "sA", role: "admin" }, { user_id: "adminB", school_id: "sB", role: "admin" },
    { user_id: "tA", school_id: "sA", role: "teacher" }, { user_id: "staffA", school_id: "sA", role: "staff" },
    { user_id: "stuDep", school_id: "sA", role: "student" }, { user_id: "stuReq", school_id: "sA", role: "student" },
    { user_id: "sponsor", school_id: "sA", role: "parent" }, { user_id: "stuSp", school_id: "sA", role: "student" },
    { user_id: "stuApplies", school_id: "sA", role: "student" }, { user_id: "stuFormer", school_id: "sA", role: "student" },
  ],
  programs: [{ id: "prog1", school_id: "sA", name: "Diploma", is_active: true }, { id: "progB", school_id: "sB", name: "Beta Diploma", is_active: true }],
  courses: [
    { id: "cSolo", school_id: "sA", teacher_id: "tA", title: "Evening Pottery", is_published: true },
    { id: "cP1", school_id: "sA", teacher_id: "tA", title: "Algebra", is_published: true, program_id: "prog1" },
  ],
  course_enrollments: [],
  assignments: [{ id: "aSolo", course_id: "cSolo", title: "Glazing", is_published: true, points_possible: 10 }],
  student_applications: [
    // Declined, with a deposit the school still owes back.
    { id: "appDep", school_id: "sA", program_id: "prog1", applicant_id: "stuDep", status: "rejected", kind: "application" },
    // A request to join the standalone course, still waiting.
    { id: "appReq", school_id: "sA", applicant_id: "stuReq", status: "submitted", kind: "enrollment", enroll_course_id: "cSolo", fee_status: "paid", fee_amount_cents: 5000, fee_currency: "usd", fee_paid_at: "2026-12-02T10:00:00Z", fee_payment_method: "zelle" },
    { id: "appAtB", school_id: "sB", program_id: "progB", applicant_id: "stuApplies", status: "submitted", kind: "application", fee_status: "paid", fee_amount_cents: 7500, fee_currency: "usd", fee_paid_at: "2026-12-03T10:00:00Z", fee_payment_method: "zelle" },
    // Approved, sponsored.
    { id: "appSp", school_id: "sA", program_id: "prog1", applicant_id: "stuSp", status: "approved", kind: "application", sponsored: true },
  ],
  admission_payments: [
    { id: "depOwed", school_id: "sA", application_id: "appDep", payer_kind: "applicant", payer_name: "Dina Deposit", payer_email: "dina@x.test", student_name: "Dina Deposit", due_when: "application", registration_cents: 20000, tuition_cents: 0, currency: "usd", status: "refund_owed", method: "zelle", paid_at: "2026-12-01T10:00:00Z", refund_cents: 20000 },
  ],
  application_sponsors: [
    { id: "spRow", application_id: "appSp", school_id: "sA", first_name: "Grace", last_name: "Giver", email: "grace@x.test", phone: "+1 555 010 2030", relationship: "friend", percent: 80, sponsor_id: "sponsor", linked_student_id: "stuSp" },
  ],
  school_change_log: [
    { school_id: "sA", user_id: "staffA", role: "staff", via: "school", method: "PATCH", path: "/courses/:id", status: 200, item_name: "Algebra", fields: ["title"] },
    { school_id: "sA", user_id: "staffA", role: "staff", via: "school", method: "DELETE", path: "/announcements/:id", status: 403, item_name: "Welcome" },
  ],
  // The program's price contains the registration fee (registration-in-tuition.sql): Dina paid it.
  tuition_plans: [{ id: "tp1", school_id: "sA", program_id: "prog1", course_id: null, amount_cents: 100000, currency: "usd", allow_full_payment: true, allow_installments: false, installment_count: 1, registration_included: true }],
  tuition_payments: [{ id: "payB", school_id: "sB", student_id: "stuFormer", tuition_plan_id: null, course_id: null, program_id: "progB", amount_cents: 30000, currency: "usd", payment_method: "full", installment_count: 1, status: "paid", provider: "manual" }, { id: "regPay", school_id: "sA", student_id: "stuSp", tuition_plan_id: null, course_id: null, program_id: null, amount_cents: 10000, currency: "usd", payment_method: "full", installment_count: 1, status: "paid", provider: "manual", charge_kind: "registration", part_of_program_id: "prog1" }],
  tuition_installments: [{ id: "instB", payment_id: "payB", installment_number: 1, status: "paid", amount_cents: 30000, due_date: "2026-06-01" }, { id: "regInst", payment_id: "regPay", installment_number: 1, status: "paid", amount_cents: 10000, due_date: "2026-12-01" }],
  tuition_ledger_entries: [{ id: "ledgerB", school_id: "sB", student_id: "stuFormer", payment_id: "payB", installment_id: "instB", amount_cents: 30000, currency: "usd", kind: "payment", method: "cash", paid_on: "2026-06-01", source: "manual", recorded_by: "adminB" }, { id: "regLedger", school_id: "sA", student_id: "stuSp", payment_id: "regPay", installment_id: "regInst", amount_cents: 10000, currency: "usd", kind: "payment", method: "cash", paid_on: "2026-12-01", source: "manual", recorded_by: "adminA" }],
  school_giving_settings: [{ school_id: "sA", sponsorship_enabled: true, sponsor_min_percent: 50 }],
});

const ctx = await makeCtx({ name: "data-lifecycle", seedObject, afterSeed: () => hsql(`update auth.users set encrypted_password = encode(sha256('admin-pw'::bytea), 'hex')`) });
const { call, check, expect, ok, show, sql, A } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const n = (q) => Number(one(q));
const gone = (who) => n(`select count(*) from profiles where id='${u(who)}'`) === 0;

await check("a student deleted while the school owes their deposit back: the money still shows as owed", async () => {
  const before = ok(await call("GET", "/admissions/refunds", "adminA"), "list").refunds;
  expect(before.some((r) => r.id === "depOwed" && r.owedCents === 20000), "seed: " + JSON.stringify(before.map((r) => [r.id, r.owedCents])));
  const d = await call("DELETE", `/users/${u("stuDep")}`, "adminA", { confirmPayments: true });
  expect(d.status === 200 && gone("stuDep"), "delete " + show(d));
  expect(n(`select count(*) from admission_payments where id='${u("depOwed")}'`) === 1, "the deposit row went with the account");
  const after = ok(await call("GET", "/admissions/refunds", "adminA"), "list").refunds.find((r) => r.id === "depOwed");
  expect(after?.owedCents === 20000 && after.payerName === "Dina Deposit", "owed: " + JSON.stringify(after));
});

await check("the same through the platform console's delete", async () => {
  // Never while the school still has to give their deposit back (owner's decision, 2026-12-26).
  const owed = await call("DELETE", `/super-admin/users/${u("stuDep")}`, "boss");
  expect(owed.status === 409 && owed.json.code === "money_owed" && !gone("stuDep"), "with a refund owed: " + show(owed));
  sql(`update admission_payments set status='refunded', refunded_cents=refund_cents where id='${u("depOwed")}'`);
  const d = await call("DELETE", `/super-admin/users/${u("stuDep")}`, "boss");
  expect(d.status < 300 && gone("stuDep"), "delete " + show(d));
  expect(n(`select count(*) from admission_payments where id='${u("depOwed")}' and status='refunded'`) === 1, "the deposit row went with the account");
});

await check("deleting a standalone course that has records keeps the requests to join it, with the fee paid for them", async () => {
  const r = await call("DELETE", "/courses/cSolo", "adminA", { password: "admin-pw" });
  expect(r.status === 204, "delete " + show(r));
  expect(n(`select count(*) from courses where id='${u("cSolo")}'`) === 0, "course still there");
  expect(n(`select count(*) from student_applications where id='${u("appReq")}' and fee_status='paid' and fee_amount_cents=5000 and enroll_course_id is null`) === 1, "the request (and the fee paid with it) went with the course");
});

await check("deleting a sponsor's account keeps the sponsorship on the student's application", async () => {
  const d = await call("DELETE", `/users/${u("sponsor")}`, "adminA", {});
  expect(d.status === 200 && gone("sponsor"), "delete " + show(d));
  expect(one(`select coalesce(sponsor_id::text,'none') || ':' || percent from application_sponsors where id='${u("spRow")}'`) === "none:80", "sponsorship row: " + one(`select count(*) from application_sponsors`));
});

await check("deleting a person doesn't erase what the change log says they did", async () => {
  const d = await call("DELETE", `/users/${u("staffA")}`, "adminA", {});
  expect(d.status === 200 && gone("staffA"), "delete " + show(d));
  expect(n(`select count(*) from school_change_log where school_id='${u("sA")}' and path in ('/courses/:id','/announcements/:id') and user_id is null`) === 2, "change log rows left: " + n(`select count(*) from school_change_log where path in ('/courses/:id','/announcements/:id')`));
});

await check("a request whose course was deleted (either way) is still listed, can't be approved, and can be declined", async () => {
  for (const withRecords of [true, false]) {
    ctx.seed(); hsql(`update auth.users set encrypted_password = encode(sha256('admin-pw'::bytea), 'hex')`);
    if (!withRecords) sql(`delete from assignments where course_id='${u("cSolo")}'`);
    const r = await call("DELETE", "/courses/cSolo", "adminA", { password: "admin-pw" });
    expect(r.status === 204, `delete (records: ${withRecords}) ` + show(r));
    const row = ok(await call("GET", "/applications", "adminA"), "list").find((a) => a.id === "appReq");
    expect(row && row.fee_status === "paid" && row.fee_amount_cents === 5000, `listed with its fee (records: ${withRecords}): ` + JSON.stringify(row)?.slice(0, 200));
    const ap = await call("PATCH", `/applications/${u("appReq")}/status`, "adminA", { status: "approved" });
    expect(ap.status === 409 && ap.json?.code === "course_unavailable", "approve " + show(ap));
    ok(await call("PATCH", `/applications/${u("appReq")}/status`, "adminA", { status: "rejected", rejectionReason: "course closed" }), "decline");
  }
});

await check("a deleted program purged after its 10 days: the registration fee that was part of its price stays in the books", async () => {
  const d = await call("DELETE", "/programs/prog1", "adminA", { password: "admin-pw" });
  expect(d.status === 200 && d.json.status === "scheduled", "delete " + show(d));
  sql(`update programs set purge_after = now() - interval '1 minute' where id='${u("prog1")}'`);
  const out = JSON.parse(one(`select public.purge_deleted_programs()`));
  expect(out.purged === 1 && out.failed.length === 0, "purge " + JSON.stringify(out).slice(0, 400));
  expect(n(`select count(*) from programs where id='${u("prog1")}'`) === 0, "program still there");
  expect(n(`select count(*) from tuition_payments where id='${u("regPay")}' and part_of_program_id is null`) === 1, "the registration charge went with the program");
  expect(n(`select count(*) from tuition_ledger_entries where id='${u("regLedger")}' and amount_cents=10000`) === 1, "the payment went with the program");
  const books = ok(await call("GET", "/accounting/summary", "adminA"), "summary");
  expect(JSON.stringify(books).includes("10000") , "books: " + JSON.stringify(books).slice(0, 300));
  // The deposit owed on a declined application of that program is still owed.
  expect(n(`select count(*) from admission_payments where id='${u("depOwed")}' and status='refund_owed'`) === 1, "deposit owed went with the program");
});

await check("a school can't delete for good an account another school holds records of: an application waiting there, or its books", async () => {
  const a = await call("DELETE", `/users/${u("stuApplies")}`, "adminA", { confirmPayments: true });
  expect(a.status === 200 && a.json.removedFromSchoolOnly === true && !gone("stuApplies"), "applicant elsewhere: " + show(a));
  expect(n(`select count(*) from student_applications where id='${u("appAtB")}' and fee_status='paid'`) === 1, "Beta's application went");
  expect(n(`select count(*) from school_memberships where user_id='${u("stuApplies")}'`) === 0, "still a member of Alpha");
  const f = await call("DELETE", `/users/${u("stuFormer")}`, "adminA", { confirmPayments: true });
  expect(f.status === 200 && f.json.removedFromSchoolOnly === true && !gone("stuFormer"), "former student of Beta: " + show(f));
  expect(n(`select count(*) from tuition_ledger_entries where id='${u("ledgerB")}'`) === 1 && n(`select count(*) from tuition_payments where id='${u("payB")}'`) === 1, "Beta's books lost a payment");
  // Someone with nothing anywhere else is still deleted for good.
  const d = await call("DELETE", `/users/${u("stuReq")}`, "adminA", { confirmPayments: true });
  expect(d.status === 200 && !d.json.removedFromSchoolOnly && gone("stuReq"), "plain delete: " + show(d));
});

await check("when a student's payment records can't be counted, they are not taken for none: nothing is deleted", async () => {
  sql(`revoke select on public.tuition_ledger_entries from service_role`);
  let r;
  try { r = await call("DELETE", `/users/${u("stuSp")}`, "adminA", {}); } finally { sql(`grant select on public.tuition_ledger_entries to service_role`); }
  expect(r.status >= 400 && !gone("stuSp") && n(`select count(*) from tuition_ledger_entries where id='${u("regLedger")}'`) === 1, "deleted without asking: " + show(r));
  ctx.allow500?.();
  const ask = await call("DELETE", `/users/${u("stuSp")}`, "adminA", {});
  expect(ask.status === 409 && ask.json.code === "has_payment_records" && ask.json.count === 1, "asks first: " + show(ask));
});

await check("someone who became the school's owner a moment ago: a clean refusal, not a server error", async () => {
  // The state a transfer accepted between the route's checks and the purge leaves behind.
  sql(`alter table schools disable trigger user; update schools set owner_id='${u("stuReq")}' where id='${u("sA")}'; alter table schools enable trigger user`);
  const r = await call("DELETE", `/users/${u("stuReq")}`, "adminA", { confirmPayments: true });
  expect(r.status === 409 && r.json.code === "owns_school" && !gone("stuReq"), show(r));
});

await check("only a student can be put on a course's roster: not a parent, a teacher or an admin of the school", async () => {
  for (const who of ["sponsor", "staffA", "adminA"]) {
    const r = await call("POST", "/courses/cP1/enroll", "adminA", { studentId: u(who) });
    expect(r.status === 400 && r.json.code === "not_student", `${who}: ` + show(r));
  }
  const r = await call("POST", "/courses/cP1/enroll", "tA", { studentId: u("sponsor") });
  expect(r.status >= 400, "by the teacher: " + show(r));
  expect(n(`select count(*) from course_enrollments where course_id='${u("cP1")}'`) === 0 && n(`select count(*) from tuition_payments where student_id in ('${u("sponsor")}','${u("staffA")}','${u("adminA")}')`) === 0, "enrolled or billed");
  ok(await call("POST", "/courses/cP1/enroll", "adminA", { studentId: u("stuReq") }), "a student");
});

// ── Scheduled jobs ──────────────────────────────────────────────────────────
const cron = () => call("POST", "/internal/run-scheduled", null, {}, { "X-Cron-Secret": process.env.CRON_SECRET });
const notes = (who, type) => n(`select count(*) from notifications where user_id='${u(who)}' and type='${type}'`);

await check("a reminder that couldn't be sent is tried again on the next run, and sent once", async () => {
  sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cP1")}', '${u("stuReq")}', 'active');
       insert into reminders (school_id, created_by, target_role, course_id, message, send_at, type, sent) values ('${u("sA")}', '${u("tA")}', 'student', '${u("cP1")}', 'Bring your calculator', now() - interval '2 minutes', 'teacher_to_student', false)`);
  sql(`revoke select on public.course_enrollments from service_role`);
  try { ok(await cron(), "run while the roster can't be read"); await ctx.settle(300); } finally { sql(`grant select on public.course_enrollments to service_role`); }
  expect(notes("stuReq", "reminder") === 0, "seed: sent although the roster was unreadable");
  expect(one(`select sent from reminders where message='Bring your calculator'`) === "f", "the reminder was dropped: marked sent with nobody told");
  ok(await cron(), "run again"); await ctx.settle(300); ok(await cron(), "and again"); await ctx.settle(300);
  expect(notes("stuReq", "reminder") === 1 && one(`select sent from reminders where message='Bring your calculator'`) === "t", "after the retry: " + notes("stuReq", "reminder"));
});

await check("a finished program still open: the school's admins are told once per step, however often the job runs; never for a deleted program or a closed school", async () => {
  sql(`update programs set start_date = current_date - 90, end_date = current_date - 3 where id='${u("prog1")}';
       update programs set start_date = current_date - 90, end_date = current_date - 3 where id='${u("progB")}';
       update schools set is_active = false where id='${u("sB")}'`);
  for (let i = 0; i < 3; i++) { ok(await cron(), "run"); await ctx.settle(200); }
  expect(notes("adminA", "program_finished") === 1, "Alpha's admin told " + notes("adminA", "program_finished") + " times");
  expect(notes("adminB", "program_finished") === 0, "a suspended school's admin was told");
  expect(notes("tA", "program_finished") + notes("stuSp", "program_finished") === 0, "someone who isn't an admin was told");
  // Closed after finishing: the 'next season' reminders start 7 days after closing, not before.
  ok(await call("PATCH", "/programs/prog1", "adminA", { isActive: false }), "close");
  ok(await cron(), "run"); await ctx.settle(200);
  expect(notes("adminA", "program_next_dates") === 0, "asked for next dates on the day it was closed");
  sql(`update programs set closed_at = now() - interval '8 days' where id='${u("prog1")}'`);
  for (let i = 0; i < 2; i++) { ok(await cron(), "run"); await ctx.settle(200); }
  expect(notes("adminA", "program_next_dates") === 1, "next dates: " + notes("adminA", "program_next_dates"));
  // New dates end it.
  ok(await call("PATCH", "/programs/prog1", "adminA", { startDate: "2099-01-10", endDate: "2099-06-30", isActive: true }), "new season");
  sql(`delete from notifications`); ok(await cron(), "run"); await ctx.settle(200);
  expect(notes("adminA", "program_finished") + notes("adminA", "program_next_dates") === 0, "still reminded after new dates");
});

await check("an admin's reminder goes to teaching staff only: not to a student or parent, and not with a made-up role", async () => {
  const at = new Date(Date.now() + 3600_000).toISOString();
  for (const who of ["stuReq", "sponsor"]) {
    const r = await call("POST", "/reminders", "adminA", { target_user_id: u(who), target_role: "teacher", message: "Staff meeting", send_at: at });
    expect(r.status === 400, `${who}: ` + show(r));
  }
  const odd = await call("POST", "/reminders", "adminA", { target_user_id: u("tA"), target_role: "student", message: "Staff meeting", send_at: at });
  expect(odd.status === 400 && n(`select count(*) from reminders`) === 0, "odd role: " + show(odd));
  ok(await call("POST", "/reminders", "adminA", { target_user_id: u("tA"), message: "Staff meeting", send_at: at }), "to a teacher", 201);
  ok(await call("POST", "/reminders", "adminA", { target_role: "teacher", message: "Staff meeting", send_at: at }), "to all teachers", 201);
});

await check("more than 1,000 students with work due tomorrow: every one of them is reminded, not the first thousand", async () => {
  const N = 1130;
  sql(`insert into auth.users (id, email, email_confirmed_at) select ('00000000-0000-4000-9000-' || lpad(g::text, 12, '0'))::uuid, 'big' || g || '@x.test', now() from generate_series(1, ${N}) g;
       update profiles set role='student', school_id='${u("sA")}', first_name='Big', last_name='Class', email=null where id::text like '00000000-0000-4000-9000-%';
       insert into school_memberships (user_id, school_id, role) select id, '${u("sA")}', 'student' from profiles where id::text like '00000000-0000-4000-9000-%' on conflict do nothing;
       insert into course_enrollments (course_id, student_id, status) select '${u("cP1")}', id, 'active' from profiles where id::text like '00000000-0000-4000-9000-%';
       insert into assignments (course_id, title, is_published, points_possible, due_date) values ('${u("cP1")}', 'Big essay', true, 10, now() + interval '12 hours')`);
  ok(await cron(), "run"); await ctx.settle(1500);
  const told = n(`select count(distinct user_id) from notifications where type='assignment_due_soon' and user_id::text like '00000000-0000-4000-9000-%'`);
  expect(told === N, `${told} of ${N} students were reminded`);
});

await check("an export asked for 'up to 10,000 rows' gives them all, not the first thousand", async () => {
  const N = 1240;
  sql(`insert into manual_payment_reports (school_id, payer_id, student_id, purpose, amount_cents, memo_code, status, created_at)
       select '${u("sA")}', '${u("stuReq")}', '${u("stuReq")}', 'tuition', 1000 + g, 'MEMO' || lpad(g::text, 5, '0'), 'cancelled', now() - (g || ' minutes')::interval from generate_series(1, ${N}) g`);
  const r = await ctx.callText("GET", "/accounting/export/zelle", "adminA");
  expect(r.status === 200, "export " + r.status);
  const got = new Set(r.text.match(/MEMO\d{5}/g) ?? []).size;
  expect(got === N, `${got} of ${N} Zelle reports in the export`);
  expect(r.text.indexOf("MEMO00001") < r.text.indexOf("MEMO01240"), "newest first");
});

await check("closing a program records when (the next-season reminders count from it), whatever the form sends; a program needs a name", async () => {
  const bad = await call("PATCH", "/programs/prog1", "adminA", { isActive: "false" });
  expect(bad.status === 400 && one(`select is_active::text || coalesce(closed_at::text, '') from programs where id='${u("prog1")}'`) === "true", "text 'false': " + show(bad));
  for (const name of [null, "", "   ", 7]) {
    const r = await call("PATCH", "/programs/prog1", "adminA", { name });
    expect(r.status === 400, `name ${JSON.stringify(name)}: ` + show(r));
  }
  ok(await call("PATCH", "/programs/prog1", "adminA", { isActive: false }), "close");
  expect(one(`select (closed_at is not null)::text from programs where id='${u("prog1")}'`) === "true", "closed_at not set");
  ok(await call("PATCH", "/programs/prog1", "adminA", { isActive: true }), "reopen");
  expect(one(`select (closed_at is null)::text from programs where id='${u("prog1")}'`) === "true", "closed_at kept after reopening");
});

await check("while the database can't say whether a notice was already sent, the every-minute jobs wait instead of sending it again each run", async () => {
  sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cP1")}', '${u("stuReq")}', 'active');
       insert into assignments (course_id, title, is_published, points_possible, due_date) values ('${u("cP1")}', 'Lab report', true, 10, now() + interval '10 hours');
       update programs set start_date = current_date - 90, end_date = current_date - 3 where id='${u("prog1")}';
       alter function public.claim_notification_event(text, integer) rename to claim_notification_event_real;
       create function public.claim_notification_event(p_key text, p_window_seconds integer default null) returns boolean language plpgsql as $$ begin raise exception 'canceling statement due to statement timeout'; end $$;
       grant execute on function public.claim_notification_event(text, integer) to service_role;
       notify pgrst, 'reload schema'`);
  try {
    await ctx.settle(1500);
    for (let i = 0; i < 3; i++) { ok(await cron(), "run"); await ctx.settle(300); }
    expect(notes("stuReq", "assignment_due_soon") <= 1, `the student was told ${notes("stuReq", "assignment_due_soon")} times in three runs`);
    expect(notes("adminA", "program_finished") <= 1, `the admin was told ${notes("adminA", "program_finished")} times in three runs`);
  } finally {
    sql(`drop function public.claim_notification_event(text, integer);
         alter function public.claim_notification_event_real(text, integer) rename to claim_notification_event;
         notify pgrst, 'reload schema'`);
    await ctx.settle(1500);
  }
  for (let i = 0; i < 2; i++) { ok(await cron(), "run"); await ctx.settle(300); }
  expect(notes("stuReq", "assignment_due_soon") === 1 && notes("adminA", "program_finished") === 1, `once it answers again: ${notes("stuReq", "assignment_due_soon")} / ${notes("adminA", "program_finished")}`);
});

await check("the hourly check that wakes a sleeping server counts due-tomorrow notices and program reminders, and stops counting once they are sent", async () => {
  const due = () => n(`select public.scheduled_work_due()`);
  expect(due() === 0, "seed: " + due());
  sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cP1")}', '${u("stuReq")}', 'active');
       insert into assignments (course_id, title, is_published, points_possible, due_date) values ('${u("cP1")}', 'Lab report', true, 10, now() + interval '10 hours'), ('${u("cP1")}', 'Next week', true, 10, now() + interval '6 days'), ('${u("cP1")}', 'Draft', false, 10, now() + interval '10 hours')`);
  expect(due() === 1, "an assignment due in ten hours: " + due());
  sql(`update programs set start_date = current_date - 90, end_date = current_date - 3 where id='${u("prog1")}';
       update programs set start_date = current_date - 300, end_date = current_date - 200 where id='${u("progB")}'`);
  expect(due() === 2, "and a program that finished three days ago (not one that finished 200 days ago): " + due());
  ok(await cron(), "run"); await ctx.settle(400);
  expect(notes("stuReq", "assignment_due_soon") === 1 && notes("adminA", "program_finished") === 1, "sent");
  expect(due() === 0, "after sending, still counted: " + due());
  // Closed 8 days ago: the first 'next dates' step. In the bin: nothing.
  sql(`update programs set is_active = false, closed_at = now() - interval '8 days' where id='${u("prog1")}'`);
  expect(due() === 1, "closed eight days ago: " + due());
  sql(`update programs set deleted_at = now(), purge_after = now() + interval '10 days' where id='${u("prog1")}'`);
  expect(due() === 0, "a deleted program: " + due());
});

await check("the change log keeps 90 days, also on a day the hourly database job ran the clean-up first", async () => {
  sql(`delete from scheduled_job_runs`);
  sql(`insert into school_change_log (school_id, user_id, role, via, method, path, status, fields, page, created_at) values ('${u("sA")}', '${u("staffA")}', 'staff', 'school', 'PATCH', '/old/one', 200, '{}', null, now() - interval '100 days'), ('${u("sA")}', '${u("staffA")}', 'staff', 'school', 'PATCH', '/recent/one', 200, '{}', null, now() - interval '80 days')`);
  sql(`select public.run_db_maintenance()`);
  ok(await cron(), "run"); await ctx.settle(300);
  expect(n(`select count(*) from school_change_log where path = '/old/one'`) === 0, "a 100-day-old entry is still there");
  expect(n(`select count(*) from school_change_log where path = '/recent/one'`) === 1, "an 80-day-old entry was removed");
});

await check("on the 31st, the admin's twelve-month enrolment chart still has all twelve months (February is not folded into March)", async () => {
  sql(`insert into course_enrollments (course_id, student_id, status, enrolled_at) values ('${u("cP1")}', '${u("stuReq")}', 'active', '2027-02-10T12:00:00Z'), ('${u("cP1")}', '${u("stuSp")}', 'active', '2026-04-15T12:00:00Z')`);
  const RealDate = Date;
  const at = RealDate.parse("2027-03-31T12:00:00Z");
  class FixedDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(at); } static now() { return at; } }
  let r;
  globalThis.Date = FixedDate;
  try { r = await call("GET", "/analytics/admin", "adminA"); } finally { globalThis.Date = RealDate; }
  const months = (ok(r, "analytics").enrollments_over_time ?? []).map((m) => m.month);
  expect(months.length === 12 && months[0] === "2026-04" && months.includes("2027-02") && months[11] === "2027-03", "months: " + months.join(" "));
  const count = (m) => r.json.enrollments_over_time.find((x) => x.month === m)?.count;
  expect(count("2027-02") === 1 && count("2026-04") === 1, `February ${count("2027-02")}, April ${count("2026-04")}`);
});

await check("a program in Deleted programs is not offered anywhere: the public apply and sponsor pages, admissions, giving and payment settings, pricing, digest options, the dashboard count", async () => {
  const before = ok(await call("GET", "/dashboard/admin/stats", "adminA"), "stats");
  sql(`insert into school_giving_settings (school_id, sponsorship_enabled) values ('${u("sA")}', true) on conflict (school_id) do update set sponsorship_enabled = true; update schools set applications_open = true where id='${u("sA")}'`);
  const pages = [
    ["GET", "/schools/sA/admissions/public", null], ["GET", "/schools/sA/giving/public", null],
    ["GET", "/admissions/settings", "adminA"], ["GET", "/giving/settings", "adminA"], ["GET", "/admissions/payment-settings", "adminA"],
    ["GET", "/tuition/pricing", "adminA"], ["GET", "/parent-digest/options", "adminA"], ["GET", "/programs", "adminA"],
  ];
  const shown = async () => { const out = []; for (const [m, p, who] of pages) { const r = await call(m, p, who); if (r.status === 200 && r.text.includes("prog1")) out.push(p); } return out; };
  const listed = await shown();
  expect(listed.length >= 6, "seed: the program should be on these pages while it exists: " + listed.join(", "));
  const d = await call("DELETE", "/programs/prog1", "adminA", { password: "admin-pw" });
  expect(d.status === 200 && d.json.deleted === false || d.json?.purgeAfter || d.json?.inBin || d.status === 200, "to the bin: " + show(d));
  expect(one(`select (deleted_at is not null)::text from programs where id='${u("prog1")}'`) === "true", "not in the bin: " + show(d));
  const still = await shown();
  expect(still.length === 0, "still offered on: " + still.join(", "));
  const after = ok(await call("GET", "/dashboard/admin/stats", "adminA"), "stats");
  const key = Object.keys(before).find((k) => /program/i.test(k));
  expect(key && after[key] === before[key] - 1, `dashboard ${key}: ${before[key]} -> ${after[key]}`);
});

await check("an owner of two schools reads the same figures on My schools, the school's dashboard and the platform's page: courses and enrolments of a program in Deleted programs left out, an application being looked at still counted", async () => {
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("adminA")}', '${u("sB")}', 'admin') on conflict (user_id, school_id) do update set role = 'admin';
       update programs set deleted_at = now() where id = '${u("prog1")}';
       insert into course_enrollments (course_id, student_id, status, enrolled_at) values ('${u("cP1")}', '${u("stuSp")}', 'active', now()) on conflict do nothing;
       update student_applications set status = 'under_review' where id = (select id from student_applications where school_id = '${u("sA")}' and status = 'submitted' limit 1)`);
  globalThis.__resetDeletedPrograms?.();
  const pending = n(`select count(*) from student_applications where school_id = '${u("sA")}' and status in ('submitted','received','under_review','finalizing')`);
  const courses = n(`select count(*) from courses where school_id = '${u("sA")}' and is_published and program_id is distinct from '${u("prog1")}'`);
  const month = new Date().toISOString().slice(0, 8) + "01";
  const enrolled = n(`select count(*) from course_enrollments e join courses c on c.id = e.course_id where c.school_id = '${u("sA")}' and e.enrolled_at >= '${month}' and c.program_id is distinct from '${u("prog1")}'`);
  const mine = ok(await call("GET", "/me/schools/overview", "adminA"), "overview").schools.find((x) => x.schoolId === "sA" || x.schoolId === u("sA"));
  const dash = ok(await call("GET", "/dashboard/admin/stats", "adminA"), "dashboard");
  const got = { courses: mine.activeCourses, enrolled: mine.newEnrolmentsThisMonth, pending: mine.pendingApplications, dashPending: dash.pendingApplications };
  expect(got.courses === courses && got.enrolled === enrolled && got.pending === pending && got.dashPending === pending, `expected ${courses} courses, ${enrolled} enrolments, ${pending} waiting: ` + JSON.stringify(got));
  sql(`delete from school_memberships where user_id = '${u("adminA")}' and school_id = '${u("sB")}'`);
});

await check("a course of a program in Deleted programs counts in no figure: one average and one attendance for a student on every page, and the teacher's and the school's figures without it", async () => {
  const k = (n) => `00000000-0000-4000-8000-00000000fa0${n}`;
  sql(`update programs set deleted_at = now() where id = '${u("prog1")}';
       insert into auth.users (id, email) values ('${k(0)}', 'una@x.test');
       update profiles set first_name = 'Una', role = 'student', school_id = '${u("sA")}', email = 'una@x.test' where id = '${k(0)}';
       insert into school_memberships (user_id, school_id, role) values ('${k(0)}', '${u("sA")}', 'student') on conflict do nothing;
       insert into course_enrollments (course_id, student_id, status) values ('${u("cSolo")}', '${k(0)}', 'active'), ('${u("cP1")}', '${k(0)}', 'active');
       insert into assignments (id, course_id, title, is_published, points_possible, due_date) values ('${k(1)}', '${u("cSolo")}', 'Glaze', true, 10, null), ('${k(2)}', '${u("cP1")}', 'Sums', true, 10, now() + interval '2 days'), ('${k(3)}', '${u("cP1")}', 'More sums', true, 10, now() + interval '2 days'), ('${k(4)}', '${u("cSolo")}', 'Draft', false, 10, null);
       insert into submissions (assignment_id, student_id, status, grade, submitted_at) values ('${k(1)}', '${k(0)}', 'graded', 9, now()), ('${k(2)}', '${k(0)}', 'graded', 1, now()), ('${k(4)}', '${k(0)}', 'graded', 0, now()), ('${k(3)}', '${k(0)}', 'submitted', null, now());
       insert into attendance (course_id, student_id, session_date, status) values ('${u("cSolo")}', '${k(0)}', current_date - 1, 'present'), ('${u("cP1")}', '${k(0)}', current_date - 1, 'absent')`);
  globalThis.__resetDeletedPrograms?.();
  const get = async (p, who) => ok(await call("GET", p, who), p);
  const report = await get(`/students/${k(0)}/progress-report`, "adminA");
  const mine = await get("/dashboard/student/stats", k(0));
  const roll = await get(`/students/${k(0)}/attendance`, "adminA");
  const desk = await get("/dashboard/teacher/stats", "tA");
  const school = await get("/analytics/admin", "adminA");
  const tom = school.teacher_performance.find((x) => x.name.startsWith("Tom"));
  const solo = n(`select count(*) from course_enrollments where course_id = '${u("cSolo")}' and status = 'active'`);
  const marks = JSON.parse(one(`select coalesce(json_agg(100.0 * s.grade / a.points_possible), '[]') from submissions s join assignments a on a.id = s.assignment_id where a.course_id = '${u("cSolo")}' and a.is_published and s.grade is not null`));
  const got = { report: [report.summary.averageGrade, report.summary.attendancePercent], mine: [mine.averageGrade, mine.enrolledCourses], roll: [roll.overall.percent, roll.records?.length], desk: [desk.totalCourses, desk.totalStudents, desk.dueThisWeek], tom: [tom?.courses, tom?.avg_student_grade] };
  const want = { report: [90, 100], mine: [90, 1], roll: [100, 1], desk: [1, solo, 0], tom: [1, Math.round((marks.reduce((a, b) => a + Number(b), 0) / marks.length) * 10) / 10] };
  expect(JSON.stringify(got) === JSON.stringify(want), `expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
});

await check("a deleted account takes its invitation (name, e-mail, the parents' addresses) and its e-mail codes along; an open invitation from another school stays", async () => {
  const id = "00000000-0000-4000-8000-00000000d001";
  sql(`insert into auth.users (id, email) values ('${id}', 'ina_vited@x.test');
       update profiles set first_name = 'Ina', role = 'student', school_id = '${u("sA")}', email = 'ina_vited@x.test' where id = '${id}';
       insert into school_memberships (user_id, school_id, role) values ('${id}', '${u("sA")}', 'student') on conflict do nothing;
       insert into invitations (school_id, email, role, status, accepted_at, first_name, parent_emails) values
         ('${u("sA")}', 'ina_vited@x.test', 'student', 'accepted', now(), 'Ina', '["mum@x.test"]'), ('${u("sB")}', 'ina_vited@x.test', 'student', 'pending', null, 'Ina', null), ('${u("sA")}', 'inaXvited@x.test', 'student', 'accepted', now(), 'Other', null);
       insert into application_email_codes (school_id, email, code_hash, expires_at) values ('${u("sA")}', 'ina_vited@x.test', repeat('a', 64), now())`);
  ok(await call("DELETE", `/users/${id}`, "adminA", {}), "delete");
  const left = sql(`select status || ' ' || email from invitations where first_name in ('Ina','Other') union all select 'code ' || email from application_email_codes where email = 'ina_vited@x.test' order by 1`).trim().split("\n").join(", ");
  expect(left === "accepted inaXvited@x.test, pending ina_vited@x.test", "left: " + left);
});

await check("the platform deleting a student who has no school: asked about their payment records in every school, never a 500", async () => {
  // Fred left Alpha; his books at Beta remain. He has no school now.
  sql(`delete from school_memberships where user_id='${u("stuFormer")}'; update profiles set school_id = null where id='${u("stuFormer")}'`);
  const r = await call("DELETE", `/users/${u("stuFormer")}`, "boss", {});
  expect(r.status === 409 && r.json.code === "has_payment_records" && r.json.count === 1, "asked first: " + show(r));
  expect(n(`select count(*) from profiles where id='${u("stuFormer")}'`) === 1, "deleted without asking");
  // And one with no payments anywhere, no school: deleted, not refused.
  sql(`delete from school_memberships where user_id='${u("stuReq")}'; update profiles set school_id = null where id='${u("stuReq")}'; delete from tuition_ledger_entries where student_id='${u("stuReq")}'`);
  // Paid for a course and not let in yet: that money is held for them, so not at all.
  const held = await call("DELETE", `/users/${u("stuReq")}`, "boss", {});
  expect(held.status === 409 && held.json.code === "money_owed" && held.json.owed[0].kind === "held", "with money held for them: " + show(held));
  sql(`update student_applications set status='approved' where applicant_id='${u("stuReq")}'`);
  // The application fee they paid counts as well.
  const fee = await call("DELETE", `/users/${u("stuReq")}`, "boss", {});
  expect(fee.status === 409 && fee.json.code === "has_payment_records", "a paid application fee: " + show(fee));
  sql(`update student_applications set fee_status='not_required', fee_amount_cents=0 where applicant_id='${u("stuReq")}'`);
  const d = await call("DELETE", `/users/${u("stuReq")}`, "boss", {});
  expect(d.status === 200 && n(`select count(*) from profiles where id='${u("stuReq")}'`) === 0, "no payments: " + show(d));
});

await check("every table that points at a person is classified for a school's delete: held by a school, the family's, only signed by them, or their own", async () => {
  const unknown = sql(`select tbl || '.' || col from public.sq_person_links() where kind = 'UNKNOWN'`).trim();
  expect(unknown === "", "not classified in sq_person_links (membership-lifecycle.sql): " + unknown);
  const held = sql(`select tbl from public.sq_person_links() where kind = 'holds'`);
  for (const t of ["course_enrollments", "submissions", "quiz_attempts", "attendance", "lesson_completions", "assignment_extensions", "courses", "student_applications", "tuition_ledger_entries", "certificates", "transcripts", "manual_payment_reports"]) expect(held.split("\n").includes(t), t + " is not checked");
});

const CB = "00000000-0000-4000-a000-0000000000b1", AB = "00000000-0000-4000-a000-0000000000b2", QB = "00000000-0000-4000-a000-0000000000b3", MB = "00000000-0000-4000-a000-0000000000b4", LB = "00000000-0000-4000-a000-0000000000b5";
const betaCourse = () => sql(`insert into courses (id, school_id, title, is_published) values ('${CB}', '${u("sB")}', 'Beta Biology', true);
  insert into assignments (id, course_id, title, is_published, points_possible) values ('${AB}', '${CB}', 'Cells', true, 10);
  insert into quizzes (id, course_id, title) values ('${QB}', '${CB}', 'Cells quiz');
  insert into course_modules (id, course_id, title) values ('${MB}', '${CB}', 'Unit 1');
  insert into course_lessons (id, course_id, module_id, title) values ('${LB}', '${CB}', '${MB}', 'Lesson 1')`);
const HELD_AT_BETA = {
  "an enrolment in one of its courses": ["stuReq", (p) => `insert into course_enrollments (course_id, student_id, status) values ('${CB}', '${p}', 'dropped')`, "course_enrollments where student_id"],
  "handed-in work": ["stuReq", (p) => `insert into submissions (assignment_id, student_id, status) values ('${AB}', '${p}', 'graded')`, "submissions where student_id"],
  "a quiz attempt": ["stuReq", (p) => `insert into quiz_attempts (quiz_id, student_id) values ('${QB}', '${p}')`, "quiz_attempts where student_id"],
  "attendance": ["stuReq", (p) => `insert into attendance (course_id, student_id, status, session_date) values ('${CB}', '${p}', 'present', current_date)`, "attendance where student_id"],
  "a finished lesson": ["stuReq", (p) => `insert into lesson_completions (lesson_id, course_id, student_id) values ('${LB}', '${CB}', '${p}')`, "lesson_completions where student_id"],
  "an extension": ["stuReq", (p) => `insert into assignment_extensions (assignment_id, student_id, extended_due_at) values ('${AB}', '${p}', now() + interval '3 days')`, "assignment_extensions where student_id"],
  "a course they teach": ["tA", (p) => `update courses set teacher_id = '${p}' where id = '${CB}'`, "courses where id = '" + CB + "' and teacher_id"],
  "a child who studies there": ["sponsor", (p) => `insert into parent_student_links (parent_id, student_id) values ('${p}', '${u("stuFormer")}'); delete from school_memberships where user_id = '${u("stuFormer")}'; insert into school_memberships (user_id, school_id, role) values ('${u("stuFormer")}', '${u("sB")}', 'student'); update profiles set school_id = '${u("sB")}' where id = '${u("stuFormer")}'`, "parent_student_links where parent_id"],
  "a certificate": ["stuReq", (p) => `insert into certificates (school_id, student_id, course_id, verification_code, student_name, school_name, title, body) values ('${u("sB")}', '${p}', '${CB}', 'BETA-0001-ABCD', 'Rita', 'Beta', 'Beta Biology', 'Completed')`, "certificates where student_id"],
};
let turn = 0;
for (const [what, [who, seedSql, where]] of Object.entries(HELD_AT_BETA)) {
  const bulk = turn++ % 2 === 1;
  await check(`a school can't delete for good someone of whom another school holds ${what} (${bulk ? "bulk delete" : "delete"})`, async () => {
    betaCourse();
    sql(`update student_applications set fee_status='not_required', fee_amount_cents=0 where applicant_id='${u(who)}' and school_id='${u("sA")}'`);
    sql(seedSql(u(who)));
    const left = () => n(`select count(*) from ${where} = '${u(who)}'`);
    expect(left() === 1, "seed");
    let r, only;
    if (bulk) {
      r = await call("POST", "/bulk/users/delete", "adminA", { ids: [u(who)], confirmCount: 1, confirmPayments: true });
      only = r.status === 200 && JSON.stringify(r.json).includes("removedFromSchoolOnly");
    } else {
      r = await call("DELETE", `/users/${u(who)}`, "adminA", { confirmPayments: true });
      only = r.status === 200 && r.json.removedFromSchoolOnly === true;
    }
    expect(left() === 1, `Beta lost it: ` + show(r));
    expect(only && n(`select count(*) from profiles where id='${u(who)}'`) === 1, "the account: " + show(r));
    expect(n(`select count(*) from school_memberships where user_id='${u(who)}' and school_id='${u("sA")}'`) === 0, "still a member of Alpha");
  });
}

// ── Round 2: teaching and learning ──────────────────────────────────────────
await check("a forum topic's cover is an https image address: not plain http, a script, data: text or megabytes", async () => {
  for (const coverImage of ["javascript:alert(1)", "http://tracker.example/p.gif", "data:image/png;base64," + "A".repeat(50000), "not an address", "https://x.example/" + "a".repeat(3000)]) {
    const r = await call("POST", "/forum/topics", "tA", { title: "Hello", content: "Welcome", coverImage });
    expect(r.status === 400, coverImage.slice(0, 30) + ": " + show(r));
  }
  expect(n(`select count(*) from forum_topics`) === 0, "stored");
  ok(await call("POST", "/forum/topics", "tA", { title: "Hello", content: "Welcome", coverImage: "https://images.example/cover.jpg" }), "https", 201);
  ok(await call("POST", "/forum/topics", "tA", { title: "No cover", content: "Welcome" }), "none", 201);
});

await check("while the list of deleted programs can't be read, their content is not shown: the last known list is used, and with none the page waits", async () => {
  sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cP1")}', '${u("stuSp")}', 'active'), ('${u("cSolo")}', '${u("stuSp")}', 'active')`);
  const sees = async () => { const r = await call("GET", "/courses", "stuSp"); return { status: r.status, shown: r.status === 200 && r.text.includes("Algebra") }; };
  expect((await sees()).shown, "seed: the student sees Algebra");
  ok(await call("DELETE", "/programs/prog1", "adminA", { password: "admin-pw" }), "to the bin");
  expect(!(await sees()).shown, "hidden after the delete");
  sql(`revoke select on public.programs from service_role`);
  try {
    // The 15-second list is still remembered: used although it can't be refreshed.
    await ctx.settle(16000);
    const stale = await sees();
    expect(!stale.shown, "shown again once the list could not be refreshed: " + stale.status);
    // A server that has no list yet (just started): nothing may be shown.
    globalThis.__resetDeletedPrograms();
    const cold = await sees();
    expect(!cold.shown, "a server with no list showed the deleted program's course");
    expect(cold.status === 503, "it should say 'try again', got " + cold.status);
    ctx.allow500?.();
  } finally { sql(`grant select on public.programs to service_role`); }
  globalThis.__resetDeletedPrograms();
  const back = await sees();
  expect(back.status === 200 && !back.shown, "afterwards: " + back.status);
});

await check("a program in Deleted programs: its course and work are on no transcript, shared transcript, progress report, calendar, gradebook, certificate list or digest preview", async () => {
  sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cP1")}', '${u("stuSp")}', 'active'), ('${u("cSolo")}', '${u("stuSp")}', 'active');
       insert into parent_student_links (parent_id, student_id) values ('${u("sponsor")}', '${u("stuSp")}');
       insert into assignments (id, course_id, title, is_published, points_possible, due_date) values ('00000000-0000-4000-a000-0000000000c1', '${u("cP1")}', 'Quadratics', true, 10, now() + interval '3 days');
       insert into submissions (id, assignment_id, student_id, status, grade, graded_at, submitted_at) values ('00000000-0000-4000-a000-0000000000c2', '00000000-0000-4000-a000-0000000000c1', '${u("stuSp")}', 'graded', 9, now(), now());
       insert into transcripts (student_id, school_id, course_id, assignment_id, submission_id, grade, graded_at) values ('${u("stuSp")}', '${u("sA")}', '${u("cP1")}', '00000000-0000-4000-a000-0000000000c1', '00000000-0000-4000-a000-0000000000c2', 9, now())`);
  const share = ok(await call("POST", "/transcripts/shares", "stuSp", { expiresInDays: 7 }), "share", 201);
  const pages = [
    ["GET", `/transcript/${u("stuSp")}`, "stuSp"], ["GET", `/transcript/${u("stuSp")}`, "adminA"], ["GET", `/transcript/${u("stuSp")}`, "sponsor"],
    ["POST", "/transcripts/verify", null, { code: share.code }],
    ["GET", `/students/${u("stuSp")}/progress-report`, "adminA"], ["GET", `/students/${u("stuSp")}/progress-report`, "sponsor"],
    ["GET", "/calendar", "stuSp"], ["GET", "/calendar", "tA"], ["GET", "/gradebook", "tA"], ["GET", "/gradebook", "adminA"], ["GET", "/grades/recent", "stuSp"],
    ["GET", "/certificates/pending", "adminA"], ["GET", "/at-risk", "adminA"], ["GET", "/submissions", "tA"], ["GET", "/dashboard/student/stats", "stuSp"],
    ["GET", "/dashboard/teacher/stats", "tA"], ["GET", "/analytics/admin", "adminA"], ["GET", "/analytics/teacher", "tA"], ["POST", "/parent-digest/preview", "adminA", {}],
    ["GET", "/search?q=Quadratics", "stuSp"], ["GET", "/search?q=Algebra", "adminA"],
  ];
  const shown = async () => { const out = []; for (const [m, p, who, b] of pages) { const r = await call(m, p, who, b); if (r.status < 300 && /Algebra|Quadratics/.test(r.text)) out.push(`${who ?? "public"} ${p.split("?")[0].replace(u("stuSp"), "stuSp")}`); } return out; };
  const before = await shown();
  expect(before.length >= 8, "seed: only on " + before.join(", "));
  ok(await call("DELETE", "/programs/prog1", "adminA", { password: "admin-pw" }), "to the bin");
  const after = await shown();
  expect(after.length === 0, "still shown to: " + after.join("; "));
  const issue = await call("POST", "/certificates/issue", "adminA", { studentId: u("stuSp"), courseId: u("cP1"), approved: true });
  expect(issue.status >= 400 && n(`select count(*) from certificates`) === 0, "a certificate was issued for a deleted program's course: " + show(issue));
  // Restored: everything is back.
  ok(await call("POST", "/programs/prog1/restore", "adminA", {}), "restore");
  const back = await shown();
  expect(back.length === before.length, "after restoring, missing from: " + before.filter((x) => !back.includes(x)).join("; "));
});

await check("a term's dates stay in order when one of them is edited, and an edit that can't be saved doesn't answer 'not found'", async () => {
  const t = ok(await call("POST", "/terms", "adminA", { name: "Spring", startDate: "2027-01-10", endDate: "2027-05-30" }), "term", 201);
  const early = await call("PATCH", `/terms/${t.id}`, "adminA", { endDate: "2026-12-01" });
  expect(early.status === 400, "finish before the start: " + show(early));
  const late = await call("PATCH", `/terms/${t.id}`, "adminA", { startDate: "2027-09-01" });
  expect(late.status === 400, "start after the finish: " + show(late));
  for (const body of [{ name: "" }, { name: null }, { startDate: "not a date" }, { endDate: "2027-13-45" }]) {
    const r = await call("PATCH", `/terms/${t.id}`, "adminA", body);
    expect(r.status === 400, JSON.stringify(body) + ": " + show(r));
  }
  expect(one(`select name || start_date || end_date from terms`) === "Spring2027-01-102027-05-30", "changed: " + one(`select name || start_date || end_date from terms`));
  const bad = await call("POST", "/terms", "adminA", { name: "Bad", startDate: "soon", endDate: "later" });
  expect(bad.status === 400 && !/syntax|invalid input/i.test(bad.text), "a made-up date: " + show(bad));
  ok(await call("PATCH", `/terms/${t.id}`, "adminA", { startDate: "2027-02-01", endDate: "2027-06-30", name: "Spring 2027" }), "a real edit");
});

await check("a term is renamed or moved: its classes say the new name and dates; one that says something of its own keeps it", async () => {
  sql("delete from terms");
  const t = ok(await call("POST", "/terms", "adminA", { name: "Quarter 1", startDate: "2027-01-10", endDate: "2027-03-30" }), "term", 201);
  const other = ok(await call("POST", "/terms", "adminA", { name: "Quarter 2", startDate: "2027-04-01", endDate: "2027-06-30" }), "term", 201);
  const make = async (title, term, start, end, termId) => ok(await call("POST", "/courses", "adminA", { title, term, termStartDate: start, termEndDate: end, termId }), title, 201).id;
  const follows = await make("Follows", "Quarter 1", "2027-01-10", "2027-03-30", t.id);
  const own = await make("Own words", "Winter", "2027-01-15", "2027-03-01", t.id);
  const elsewhere = await make("Elsewhere", "Quarter 1", "2027-01-10", "2027-03-30", other.id);
  const says = (id) => one(`select coalesce(term, '') || '|' || coalesce(term_start_date::text, '') || '|' || coalesce(term_end_date::text, '') from courses where id = '${id}'`);
  expect(says(follows) === "Quarter 1|2027-01-10|2027-03-30", "made as: " + says(follows));
  ok(await call("PATCH", `/terms/${t.id}`, "adminA", { name: "First quarter" }), "renamed");
  ok(await call("PATCH", `/terms/${t.id}`, "adminA", { startDate: "2027-01-12", endDate: "2027-04-02" }), "moved");
  expect(says(follows) === "First quarter|2027-01-12|2027-04-02", "its class says: " + says(follows));
  expect(says(own) === "Winter|2027-01-15|2027-03-01", "a class with its own words lost them: " + says(own));
  expect(says(elsewhere) === "Quarter 1|2027-01-10|2027-03-30", "a class of another term changed: " + says(elsewhere));
});

// ── owner's decisions 13 and 14 (2026-12-30) ─────────────────────────────────
const pid = (k) => `00000000-0000-4000-8000-00000000e0${k}`;
/** An account at Alpha (and at Beta, when asked) with nothing else to it. */
const person = (k, first, last, role = "student", schools = ["sA"]) => {
  sql(`insert into auth.users (id, email) values ('${pid(k)}', 'p${k}@x.test') on conflict do nothing;
       update profiles set first_name = '${first}', last_name = '${last}', role = '${role}', school_id = '${u(schools[0])}', email = 'p${k}@x.test' where id = '${pid(k)}';
       ${schools.map((s) => `insert into school_memberships (user_id, school_id, role) values ('${pid(k)}', '${u(s)}', '${role}') on conflict do nothing;`).join("\n")}`);
  return pid(k);
};
const notice = (to, title, meta = {}, link = null, type = "grade") => sql(`insert into notifications (user_id, title, body, type, metadata, link) values ('${u(to)}', '${title}', 'b', '${type}', '${JSON.stringify(meta)}', ${link ? `'${link}'` : "null"})`);
const titles = () => sql(`select title from notifications order by title`).trim().split("\n").filter(Boolean).join(", ");
/** Ana, and another Ana of the same name; what others were told about both. */
const twoAnas = () => {
  sql(`delete from notifications`);
  const ana = person("01", "Ana", "Silva", "student", ["sA"]), other = person("02", "Ana", "Silva");
  const app = pid("11"), sub = pid("12"), dm = pid("13"), group = pid("14");
  sql(`delete from chat_channels where id in ('${dm}', '${group}')`);
  sql(`insert into student_applications (id, school_id, program_id, applicant_id, status, kind) values ('${app}', '${u("sA")}', '${u("prog1")}', '${ana}', 'approved', 'application');
       insert into submissions (id, assignment_id, student_id, status, content, submitted_at) values ('${sub}', '${u("aSolo")}', '${ana}', 'submitted', 'x', now());
       insert into chat_channels (id, school_id, name, type, created_by) values ('${dm}', '${u("sA")}', 'd', 'direct', '${ana}'), ('${group}', '${u("sA")}', 'g', 'public', '${ana}');
       insert into chat_channel_members (channel_id, user_id) values ('${dm}', '${ana}'), ('${dm}', '${u("tA")}'), ('${group}', '${ana}'), ('${group}', '${u("tA")}')`);
  // Go: by who it is about, and by the older ways an id got in.
  notice("sponsor", "go about", { about: [ana] });
  notice("tA", "go sender", { channelId: group, about: [ana] }, "/chat", "chat_message");
  notice("sponsor", "go studentId", { studentId: ana });
  notice("adminA", "go digest", { studentIds: [other, ana] });
  notice("sponsor", "go link", {}, `/reports/students/${ana.toUpperCase()}`);
  notice("adminA", "go application", { applicationId: app }, null, "application_received");
  notice("tA", "go submission", { submissionId: sub }, null, "submission_copy");
  notice("tA", "go direct chat", { channelId: dm }, "/chat", "chat_message");
  // Stay: the other Ana's; no id at all; the power she gave him (it doesn't name her).
  notice("sponsor", "stay namesake Ana Silva", { about: [other] });
  notice("sponsor", "stay Ana Silva without an id");
  notice("tA", "stay group chat without an id", { channelId: group }, "/chat", "chat_message");
  notice("tA", "stay power", { by: ana }, null, "permissions_changed");
  return { ana, other };
};
const STAY = "stay Ana Silva without an id, stay group chat without an id, stay namesake Ana Silva, stay power";

for (const [how, path, who] of [["the school", "/users/", "adminA"], ["the platform's console", "/super-admin/users/", "boss"]]) await check(`an account deleted for good (${how}) takes along the notices other people hold about it, by id only: a namesake's, and one with no id, stay`, async () => {
  const { ana } = twoAnas();
  const d = await call("DELETE", path + ana, who, {});
  expect(d.status < 300 && n(`select count(*) from profiles where id = '${ana}'`) === 0, "delete " + show(d));
  expect(titles() === STAY, "left: " + titles());
});

await check("the same for several at once, for test accounts, and for an account deleted in the Supabase dashboard", async () => {
  let { ana } = twoAnas();
  const b = await call("POST", "/bulk/users/delete", "adminA", { ids: [ana], confirmCount: 1 });
  expect(b.status < 300 && n(`select count(*) from profiles where id = '${ana}'`) === 0, "bulk " + show(b));
  expect(titles() === STAY, "bulk, left: " + titles());
  ({ ana } = twoAnas());
  sql(`select public.purge_test_users((select array_agg(email::text) from auth.users where email <> 'p01@x.test'), false)`);
  expect(n(`select count(*) from profiles where id = '${ana}'`) === 0 && titles() === STAY, "test accounts, left: " + titles());
  ({ ana } = twoAnas());
  sql(`delete from notifications where title in ('go submission', 'go application'); delete from submissions where student_id = '${ana}'; delete from student_applications where applicant_id = '${ana}'; delete from chat_channel_members where channel_id = '${pid("13")}'; delete from notifications where title = 'go direct chat'; delete from chat_channels where created_by = '${ana}'; delete from school_memberships where user_id = '${ana}'; delete from auth.users where id = '${ana}'; delete from profiles where id = '${ana}'`);
  expect(titles() === STAY, "dashboard, left: " + titles());
});

await check("while a deletion can still be undone, or is refused, no notice is lost: leaving the school, a program in the bin, an archived school, money owed", async () => {
  const { ana } = twoAnas();
  const all = titles();
  sql(`insert into admission_payments (id, school_id, application_id, payer_kind, payer_name, payer_email, student_name, due_when, registration_cents, tuition_cents, currency, status, method, paid_at, refund_cents) values
       ('${pid("21")}', '${u("sA")}', '${pid("11")}', 'applicant', 'Ana', 'p01@x.test', 'Ana', 'application', 100, 0, 'usd', 'refund_owed', 'zelle', now(), 100)`);
  const no = await call("DELETE", `/super-admin/users/${ana}`, "boss", {});
  expect(no.status === 409 && titles() === all, "refused: " + show(no) + " left " + titles());
  ok(await call("DELETE", "/programs/prog1", "adminA", { password: "admin-pw" }), "program to the bin");
  sql(`update schools set deleted_at = now() where id = '${u("sA")}'`);
  expect(all.split(", ").every((x) => titles().includes(x)), "lost: " + titles());
  sql(`update schools set deleted_at = null where id = '${u("sA")}'; delete from school_memberships where user_id = '${ana}'; update profiles set school_id = null where id = '${ana}'`);
  expect(all.split(", ").every((x) => titles().includes(x)), "leaving lost: " + titles());
});

await check("kept for one year: assistant conversations are deleted after it; the audit log keeps the event without the address; the job says how many", async () => {
  sql(`delete from scheduled_job_runs; delete from agent_conversations; delete from platform_audit_log;
       insert into agent_conversations (school_id, user_id, role, content, created_at) values ('${u("sA")}', '${u("tA")}', 'user', 'old', now() - interval '366 days'), ('${u("sA")}', '${u("tA")}', 'user', 'recent', now() - interval '364 days');
       insert into platform_audit_log (actor_id, actor_email, action, target_type, target_id, target_name, details, metadata, created_at) values
         ('${u("boss")}', 'boss@x.test', 'invitation.sent', 'invitation', 'i1', 'gone@x.test', '{"note":"for\\ngone@x.test, twice"}', '{"to":["gone@x.test",{"cc":"Ana <a.b+c@y.test>"}],"count":2,"none":null}', now() - interval '400 days'),
         ('${u("boss")}', 'boss@x.test', 'school.renamed', 'school', 's1', 'Bread @ Home', null, '{"at":"@"}', now() - interval '400 days'),
         ('${u("boss")}', 'boss@x.test', 'invitation.sent', 'invitation', 'i2', 'new@x.test', null, '{"to":"new@x.test"}', now() - interval '300 days')`);
  const r = ok(await cron(), "run").retention;
  expect(r?.assistant_messages_deleted === 1 && r.audit_addresses_removed === 2 && r.past_grade_addresses_removed === 0, "counted: " + JSON.stringify(r));
  expect(one(`select string_agg(content, ',') from agent_conversations`) === "recent", "conversations: " + one(`select string_agg(content, ',') from agent_conversations`));
  const log = JSON.parse(one(`select json_object_agg(target_id, json_build_object('who', actor_id, 'email', actor_email, 'name', target_name, 'action', action, 'd', details, 'm', metadata)) from platform_audit_log`));
  expect(log.i1.email === null && log.i1.name === null && log.i1.who === u("boss") && log.i1.action === "invitation.sent", "the event: " + JSON.stringify(log.i1));
  expect(!/@/.test(JSON.stringify(log.i1)) && log.i1.d.note === "for\n…, twice" && log.i1.m.count === 2 && log.i1.m.none === null && log.i1.m.to[1].cc === "Ana <…>", "its details: " + JSON.stringify(log.i1));
  expect(log.s1.name === "Bread @ Home" && log.s1.m.at === "@" && log.s1.email === null, "not an address: " + JSON.stringify(log.s1));
  expect(log.i2.email === "boss@x.test" && log.i2.name === "new@x.test", "within the year: " + JSON.stringify(log.i2));
  expect(/"audit_addresses_removed": 0/.test(sql(`select public.run_retention_cleanup()`)), "the same rows are taken again every day");
  const page = await call("GET", "/super-admin/audit-log", "boss");
  expect(page.status < 300, "the audit page " + show(page));
});

await check("past grades of someone who never joined: after a year the address is gone and the grade stays; it is updated, not doubled, by a new import, and still theirs when they join", async () => {
  const mail = "late.joiner@x.test";
  const row = (over = {}) => ({ studentEmail: mail, course: "Botany", term: "Fall 2024", percent: 91, ...over });
  // Grades wait for someone who is invited: the school invites them again before it sends the file again.
  const invite = (left) => sql(`delete from invitations where email = '${mail}'; insert into invitations (school_id, email, role, status, expires_at) values ('${u("sA")}', '${mail}', 'student', 'pending', now() + interval '${left}')`);
  const send = async (rows) => { invite("3 days"); const v = ok(await call("POST", "/bulk-import/prior-grades/validate", "adminA", { rows }), "validate"); return { v, c: ok(await call("POST", "/bulk-import/prior-grades/commit", "adminA", { rows }), "commit") }; };
  sql(`delete from prior_course_grades; delete from scheduled_job_runs`);
  await send([row(), row({ course: "Zoology" })]);
  expect(n(`select count(*) from prior_course_grades where pending_email = '${mail}'`) === 2, "seed: " + one(`select json_agg(p) from prior_course_grades p`));
  const age = () => sql(`alter table prior_course_grades disable trigger user; update prior_course_grades set updated_at = now() - interval '400 days', created_at = now() - interval '400 days'; alter table prior_course_grades enable trigger user`);
  // An invitation still open: nothing is touched.
  age();
  sql(`select public.run_retention_cleanup()`);
  expect(n(`select count(*) from prior_course_grades where pending_email = '${mail}'`) === 2, "taken while an invitation is open");
  invite("-1 day"); // run out
  const counts = one(`select public.run_retention_cleanup()`);
  expect(/"past_grade_addresses_removed": 2/.test(counts), "counted: " + counts);
  expect(n(`select count(*) from prior_course_grades p where p::text like '%@%'`) === 0 && n(`select count(*) from prior_course_grades`) === 2, "left: " + one(`select json_agg(p) from prior_course_grades p`));
  const list = await call("GET", "/prior-grades/export", "adminA");
  expect(list.status === 200 && !/sha256/.test(list.text) && /Botany/.test(list.text), "the page: " + show(list));
  const edited = (JSON.parse(one(`select json_agg(id) from prior_course_grades where course_title = 'Zoology'`)))[0];
  const patch = await call("PATCH", `/prior-grades/${edited}`, "adminA", { percent: 70 });
  expect(patch.status === 200 && n(`select count(*) from prior_course_grades where id = '${edited}' and pending_email like 'sha256:%'`) === 1, "an edit lost whose it is: " + show(patch));
  expect(!/sha256/.test(sql(`select coalesce(json_agg(l), '[]') from platform_audit_log l where action like 'prior_grade%'`)), "the fingerprint in the audit log");
  // The school sends the file again: the same grade, updated.
  const { v } = await send([row({ percent: 95 })]);
  expect(/update/i.test(JSON.stringify(v)), "not seen as already there: " + JSON.stringify(v).slice(0, 400));
  expect(one(`select string_agg(course_title || ':' || final_percent::float8, ',' order by course_title) from prior_course_grades`) === "Botany:95,Zoology:70", "after the import: " + one(`select string_agg(course_title || ':' || final_percent::float8, ',' order by course_title) from prior_course_grades`));
  // And again a year on, with an older fingerprint of the same grade beside it: the later one stands.
  sql(`insert into prior_course_grades (school_id, pending_email, course_title, term_name, final_percent) select school_id, public.sq_address_print(school_id, '${mail}'), course_title, term_name, 10 from prior_course_grades where course_title = 'Botany'`);
  age(); invite("-1 day");
  sql(`select public.run_retention_cleanup()`);
  expect(one(`select string_agg(final_percent::float8::text, ',') from prior_course_grades where course_title = 'Botany'`) === "95", "two grades for one course: " + one(`select string_agg(final_percent::float8::text, ',') from prior_course_grades`));
  // They join at last.
  const id = person("31", "Lia", "Late");
  sql(`update auth.users set email = '${mail}', email_confirmed_at = now() where id = '${id}'; update profiles set email = '${mail}' where id = '${id}'`);
  const mine = await call("GET", `/students/${id}/prior-grades`, "adminA");
  expect(mine.status === 200, "their record: " + show(mine));
  expect(n(`select count(*) from prior_course_grades where student_id = '${id}' and pending_email is null`) === 2, "not theirs: " + one(`select json_agg(p) from prior_course_grades p`));
});

await check("bulk import never places a student in a program or course that is in the bin; a new one of the same name is used", async () => {
  ok(await call("DELETE", "/programs/prog1", "adminA", { password: "admin-pw" }), "to the bin");
  const row = async (extra) => ok(await call("POST", "/bulk-import/students/validate", "adminA", { rows: [{ name: "Ivy New", email: "ivy@x.test", ...extra }] }), "validate").rows[0];
  const gone = await row({ program: "Diploma" });
  expect(!gone.programId, "matched a deleted program: " + show({ json: gone, status: 200 }));
  const course = await row({ courses: "Algebra" });
  expect(!(course.courseIds ?? []).length, "matched a deleted program's course: " + JSON.stringify(course).slice(0, 300));
  const fresh = one(`insert into programs (school_id, name, is_active) values ('${u("sA")}', 'Diploma', true) returning id`).split("\n")[0];
  const again = await row({ program: "Diploma" });
  expect(u(again.programId) === fresh || A.toA?.get(fresh) === again.programId, "the new Diploma: " + JSON.stringify(again).slice(0, 300));
});

process.exit(ctx.finish() ? 1 : 0);
