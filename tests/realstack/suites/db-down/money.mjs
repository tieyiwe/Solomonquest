// Money while the database is failing (kit.mjs): tuition settings, charges, recorded payments,
// voids, Zelle reports, donations and sponsorships. Besides the request that fails once: a write
// that is done with its answer lost, two failures together, a database gone until the person
// tries again, and a second click while the first still waits. In every case the books end up
// as after one success, once.
//   node suites/db-down/money.mjs [filter]       DB_DOWN_SHOW=1, DB_DOWN_MODES=blip,lost,pair,down
import { makeKit } from "./kit.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const day = new Date().toISOString().slice(0, 10);
function seedObject() {
  const s = coreSeed();
  Object.assign(s.schools[0], { applications_open: true });
  s.profiles.push({ id: "newS", role: null, school_id: null, first_name: "Nel", last_name: "New", email: "news@x.test" });
  s.school_memberships = s.profiles.filter((p) => p.school_id).map((p) => ({ user_id: p.id, school_id: p.school_id, role: p.role }));
  s.programs = [{ id: "prog1", school_id: "sA", name: "Diploma", is_active: true }];
  s.courses.push({ id: "cP1", school_id: "sA", teacher_id: "tA", title: "Algebra", is_published: true, program_id: "prog1" });
  s.tuition_plans = [
    { id: "tp1", school_id: "sA", program_id: "prog1", course_id: null, amount_cents: 60000, currency: "usd", allow_full_payment: true, allow_installments: true, installment_count: 3 },
    { id: "tp2", school_id: "sA", program_id: null, course_id: "cA", amount_cents: 5000, currency: "usd", allow_full_payment: true, allow_installments: false, installment_count: 1 },
  ];
  s.registration_fees = [{ id: "rf1", school_id: "sA", program_id: null, course_id: null, amount_cents: 2000, currency: "usd" }];
  s.tuition_payments = [{ id: "ch1", school_id: "sA", student_id: "s1", tuition_plan_id: "tp1", program_id: "prog1", amount_cents: 60000, currency: "usd", payment_method: "installments", installment_count: 2, status: "partial" }];
  s.tuition_installments = [{ id: "in1", payment_id: "ch1", installment_number: 1, amount_cents: 30000, due_date: day, status: "paid" }, { id: "in2", payment_id: "ch1", installment_number: 2, amount_cents: 30000, due_date: day, status: "pending" }];
  s.tuition_ledger_entries = [{ id: "le1", school_id: "sA", student_id: "s1", payment_id: "ch1", installment_id: "in1", amount_cents: 30000, currency: "usd", kind: "payment", method: "cash", paid_on: day, source: "manual", receipt_number: "R-OLD-1" }];
  s.student_applications = [
    { id: "apFee", school_id: "sA", applicant_id: "newS", program_id: "prog1", status: "submitted", kind: "application", fee_status: "awaiting_payment", fee_amount_cents: 5000, fee_currency: "usd" },
    { id: "apSp", school_id: "sA", applicant_id: "newS", program_id: "prog1", status: "submitted", kind: "application", fee_status: "not_required" },
  ];
  s.school_payment_methods = [{ school_id: "sA", zelle_enabled: true, zelle_recipient_name: "Alpha School", zelle_handle: "pay@alpha.test", zelle_handle_type: "email" }];
  const report = (id, extra) => ({ id, school_id: "sA", method: "zelle", payer_id: "s1", student_id: "s1", purpose: "tuition", amount_cents: 10000, currency: "usd", memo_code: "M-" + id, confirmation_ref: "BANK-" + id, status: "pending", ...extra });
  s.manual_payment_reports = [report("SQZEL1"), report("SQZEL2", { payer_id: "newS", student_id: "newS", purpose: "application_fee", application_id: "apFee", amount_cents: 5000 })];
  s.school_giving_settings = [{ school_id: "sA", sponsorship_enabled: true, sponsor_min_percent: 50, donations_enabled: true, donation_instructions: "Bring a cheque." }];
  s.donations = [{ id: "dn1", school_id: "sA", donor_name: "Dana", donor_email: "dana@x.test", amount_cents: 5000, method: "other", status: "pending", reference: "DN-OLD1" }];
  s.application_sponsors = [{ id: "sp1", application_id: "apSp", school_id: "sA", first_name: "Grace", last_name: "Giver", email: "grace@x.test", phone: "+15550102030", relationship: "friend", percent: 60 }];
  s.expenses = [];
  return s;
}
const kit = await makeKit({ name: "db-down-money", seedObject, afterSeed: () => after() });
const { ctx, writes, twiceWhileSlow, guards, reads, u } = kit;
const { sql } = ctx;
function after() {
  sql(`update schools set owner_id='${u("adminA")}' where id='${u("sA")}';
    update profiles p set email_verified_at = now(), email_verified_address = lower(x.email) from auth.users x where x.id = p.id and p.role = 'admin'`);
}
/** Confirmed for real, with no faults, as the school had done earlier. */
const confirmed = (id, entry) => sql(`insert into tuition_ledger_entries (id, school_id, student_id, amount_cents, currency, kind, method, reference, paid_on, source, receipt_number)
    select '${entry}', school_id, student_id, amount_cents, 'usd', 'payment', 'zelle', memo_code || ' / ' || confirmation_ref, current_date, 'manual', 'R-Z-1' from manual_payment_reports where id='${u(id)}';
  update manual_payment_reports set status='confirmed', reviewed_at=now(), received_amount_cents=amount_cents, received_on=current_date, ledger_entry_id='${entry}' where id='${u(id)}'`);
const approvedSponsor = () => sql(`insert into school_memberships (user_id, school_id, role) values ('${u("newS")}', '${u("sA")}', 'student') on conflict do nothing;
  update profiles set role='student', school_id='${u("sA")}' where id='${u("newS")}'; update student_applications set status='approved' where id='${u("apSp")}'`);

const LEDGER = "/accounting/students/s1/ledger";
const all = ["blip", "lost", "pair", "down"];
const BOOKS = {
  "a payment recorded": ["adminA", "POST", LEDGER, { kind: "payment", amountCents: 10000, method: "cash", reference: "slip 12" }, undefined, { modes: all }],
  "a discount": ["adminA", "POST", LEDGER, { kind: "discount", amountCents: 5000, note: "Sibling" }],
  "a refund": ["adminA", "POST", LEDGER, { kind: "refund", amountCents: 5000, method: "cash" }],
  "a payment voided": ["adminA", "POST", "/accounting/ledger/le1/void", { reason: "typed twice" }, undefined, { modes: all, done: [409] }],
  "marked paid": ["adminA", "POST", "/tuition-payments/ch1/simulate-pay", {}, undefined, { modes: all }],
  "marked paid: a charge without installments": ["adminA", "POST", "/tuition-payments/ch1/simulate-pay", {}, () => sql(`delete from tuition_ledger_entries; delete from tuition_installments; update tuition_payments set status = 'pending'`), { done: [400] }],
  "a charge started in installments": ["s2", "POST", "/tuition-payments", { tuitionPlanId: "tp1", paymentMethod: "installments" }, undefined, { modes: all }],
  "zelle: reported payment confirmed": ["adminA", "POST", "/accounting/zelle/reports/SQZEL1/confirm", {}, undefined, { modes: all, done: [409] }],
  "zelle: application fee confirmed": ["adminA", "POST", "/accounting/zelle/reports/SQZEL2/confirm", {}, undefined, { modes: all, done: [409] }],
  "zelle: a confirmation undone": ["adminA", "POST", "/accounting/zelle/reports/SQZEL1/reopen", { reason: "wrong one" }, () => confirmed("SQZEL1", "aaaaaaaa-0000-4000-8000-00000000000a"), { modes: all, done: [409] }],
  "zelle: a fee's confirmation undone": ["adminA", "POST", "/accounting/zelle/reports/SQZEL2/reopen", { reason: "wrong one" }, () => sql(`update manual_payment_reports set status='confirmed', reviewed_at=now() where id='${u("SQZEL2")}'; update student_applications set fee_status='paid', fee_payment_method='zelle', fee_paid_at=now() where id='${u("apFee")}'`), { modes: all, done: [409] }],
  "zelle: not received": ["adminA", "POST", "/accounting/zelle/reports/SQZEL1/reject", { reason: "nothing arrived" }, undefined, { done: [409] }],
  "zelle: a report cancelled": ["s1", "POST", "/zelle/reports/SQZEL1/cancel", {}, undefined, { done: [409] }],
  "zelle: where to send it": ["adminA", "PUT", "/accounting/zelle/settings", { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "Write the code", confirmPending: true }],
  "donation: received": ["adminA", "PATCH", "/giving/donations/dn1", { status: "received", amountCents: 6000 }],
};
const MORE = {
  "settings: a price": ["adminA", "POST", "/tuition-plans", { courseId: "cA2", amountCents: 9000, currency: "usd", allowFullPayment: true, allowInstallments: false }],
  "settings: a registration fee": ["adminA", "PUT", "/tuition/registration-fee", { scope: "program", id: "prog1", amountCents: 1500, currency: "usd" }],
  "settings: payment instructions": ["adminA", "PUT", "/accounting/payment-instructions", { paymentInstructions: "At the office" }],
  "an expense": ["adminA", "POST", "/accounting/expenses", { category: "Rent", amountCents: 5000, expenseDate: day, description: "May", requestId: "5a1e0000-0000-4000-8000-000000000001" }, undefined, { modes: all }],
  "reminders sent": ["adminA", "POST", "/accounting/reminders/send", { studentIds: ["s1"] }],
  "reminders sent to the parents as well": ["adminA", "POST", "/accounting/reminders/send", { studentIds: ["s1"], notifyParents: true }, undefined, { also: ["tuition_reminders"], accept: /^POST \/(notifications|tuition_reminders)/, settle: 100 }],
  "donation: promised": [null, "POST", "/schools/sA/donations", { name: "Dan Donor", email: "dan@x.test", amountCents: 5000, method: "other", locale: "en", requestId: "5a1e0000-0000-4000-8000-000000000002" }, undefined, { modes: all }],
  "giving settings": ["adminA", "PUT", "/giving/settings", { sponsorshipEnabled: true, minPercent: 60, sponsorshipMessage: null, donationsEnabled: true, donationMessage: null, donationInstructions: "Bring a cheque.", amounts: [2500], currency: "usd", programMinimums: [{ programId: "prog1", minPercent: 75 }] }],
  "sponsorship: a new share": ["adminA", "PATCH", "/giving/sponsorships/apSp", { percent: 80, contacted: true }],
  "sponsorship: access given": ["adminA", "POST", "/giving/sponsorships/apSp/access", {}, approvedSponsor],
  "sponsorship: ended": ["adminA", "POST", "/giving/sponsorships/apSp/end", {}, approvedSponsor, { done: [409] }],
};
const GUARDS = {
  "a new Zelle recipient while payments wait": ["adminA", "PUT", "/accounting/zelle/settings", { enabled: true, recipientName: "Someone Else", handle: "else@alpha.test" }],
  "more than is owed": ["adminA", "POST", LEDGER, { kind: "payment", amountCents: 90000, method: "cash" }],
  "another school's books": ["adminB", "POST", LEDGER, { kind: "payment", amountCents: 100, method: "cash" }],
  "a refund by hand of a card payment": ["adminA", "POST", LEDGER, { kind: "refund", amountCents: 5000, method: "cash" }, () => sql(`update tuition_ledger_entries set source='stripe', reference='pi_1', method='online' where id='${u("le1")}'`)],
  "a card payment voided": ["adminA", "POST", "/accounting/ledger/le1/void", { reason: "typed twice" }, () => sql(`update tuition_ledger_entries set source='stripe', reference='pi_1', method='online' where id='${u("le1")}'`)],
  "a parent pays someone else's charge": ["p1", "POST", "/tuition-payments/ch1/simulate-pay", {}],
  "a fee unconfirmed after the decision": ["adminA", "POST", "/accounting/zelle/reports/SQZEL2/reopen", { reason: "wrong one" }, () => sql(`update manual_payment_reports set status='confirmed', reviewed_at=now() where id='${u("SQZEL2")}'; update student_applications set fee_status='paid', fee_payment_method='zelle', status='approved' where id='${u("apFee")}'`)],
  "sponsor access before approval": ["adminA", "POST", "/giving/sponsorships/apSp/access", {}],
  "a donation to a school that takes none": [null, "POST", "/schools/sB/donations", { name: "Dan Donor", email: "dan@x.test", amountCents: 5000, method: "other", locale: "en" }],
};
const READS = {
  "balances": ["adminA", "/accounting/balances"],
  "a statement": ["adminA", "/accounting/students/s1/statement"],
  "my statement": ["s1", "/tuition/me/statement"],
  "a child's statement": ["p1", "/tuition/students/s1/statement"],
  "a receipt": ["s1", "/tuition/receipts/le1"],
  "my charges": ["s1", "/tuition-payments/me"],
  "the school's charges": ["adminA", "/tuition-payments"],
  "the prices": ["adminA", "/tuition-plans"],
  "income and expenses": ["adminA", "/accounting/summary"],
  "the payments file": ["adminA", "/accounting/export/payments"],
  "the balances file": ["adminA", "/accounting/export/balances"],
  "zelle: waiting reports": ["adminA", "/accounting/zelle/reports"],
  "zelle: the settings": ["adminA", "/accounting/zelle/settings"],
  "zelle: how to pay": ["s1", "/zelle/pay-info?purpose=tuition"],
  "sponsorships": ["adminA", "/giving/sponsorships"],
  "donations": ["adminA", "/giving/donations"],
  "giving settings": ["adminA", "/giving/settings"],
  "payment instructions": ["adminA", "/accounting/payment-instructions"],
  "disputed payments": ["adminA", "/accounting/disputes"],
  "public: courses and what they cost": [null, "/schools/sA/standalone-courses"],
  "public: programs and what applying costs": [null, "/schools/sA/admissions/public"],
};
await writes(BOOKS, ["blip", "lost"]);
await writes(MORE);
await twiceWhileSlow({ "zelle: reported payment confirmed": BOOKS["zelle: reported payment confirmed"], "zelle: application fee confirmed": BOOKS["zelle: application fee confirmed"], "a charge started in installments": BOOKS["a charge started in installments"], "marked paid": BOOKS["marked paid"], "marked paid: a charge without installments": BOOKS["marked paid: a charge without installments"], "a payment voided": BOOKS["a payment voided"], "donation: received": BOOKS["donation: received"] });
await guards(GUARDS);
await reads(READS);
// A read given up for taking too long: elsewhere a page may go on without it, never where it says what money there is.
await reads(READS, { slow: true });
process.exit(ctx.finish() ? 1 : 0);
