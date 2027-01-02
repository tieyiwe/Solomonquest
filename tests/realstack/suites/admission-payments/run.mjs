// Payments that complete an admission (admission-payments.sql) on the REAL stack: who may set
// the rules, what an applicant and a sponsor owe and when, "not refundable" that must be agreed
// to, card (in-process Stripe) and Zelle, enrolment when the money arrives, the deposit on the
// tuition account once, refunds after a decline (whole, partial, failed, retried), waiving, and
// the same thing done twice or at the same moment.
//   node suites/admission-payments/run.mjs [filter]
import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import { makeCtx } from "../../realctx.mjs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gw } from "../../gateway.mjs";
import { tokenFor } from "../../harness.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const seedObject = () => {
  const s = coreSeed();
  Object.assign(s.schools[0], { applications_open: true, payment_instructions: "Pay at the office." });
  Object.assign(s.schools[1], { applications_open: true });
  s.profiles.push(
    { id: "adminA2", role: "admin", school_id: "sA", first_name: "Ann", last_name: "Second", email: "ann2@x.test" },
    { id: "loner", role: null, school_id: null, first_name: "Lou", last_name: "Loner", email: "loner@x.test" },
    { id: "superP", role: "platform_supervisor", school_id: null, first_name: "Pat", last_name: "Platform", email: "superp@x.test" },
    { id: "boss", role: "super_admin", school_id: null, first_name: "Bo", last_name: "Boss", email: "boss@x.test" },
  );
  s.school_memberships = [
    { user_id: "adminA", school_id: "sA", role: "admin" }, { user_id: "adminA2", school_id: "sA", role: "admin" }, { user_id: "adminB", school_id: "sB", role: "admin" },
    { user_id: "tA", school_id: "sA", role: "teacher" }, { user_id: "s1", school_id: "sA", role: "student" }, { user_id: "p1", school_id: "sA", role: "parent" },
    { user_id: "sB1", school_id: "sB", role: "student" },
  ];
  s.programs = [{ id: "prog1", school_id: "sA", name: "Diploma", is_active: true }, { id: "prog2", school_id: "sA", name: "Certificate", is_active: true }, { id: "progB", school_id: "sB", name: "Beta Diploma", is_active: true }];
  s.courses.push({ id: "cP1", school_id: "sA", teacher_id: "tA", title: "Algebra", is_published: true, program_id: "prog1" });
  s.tuition_plans = [{ id: "tp1", school_id: "sA", program_id: "prog1", course_id: null, amount_cents: 120000, currency: "usd", allow_full_payment: true, allow_installments: false, installment_count: 1 }];
  s.registration_fees = [{ id: "rf1", school_id: "sA", program_id: null, course_id: null, amount_cents: 20000, currency: "usd" }];
  s.student_applications = []; s.application_course_selections = []; s.application_form_responses = []; s.application_email_codes = [];
  s.school_giving_settings = [{ school_id: "sA", sponsorship_enabled: true, sponsor_min_percent: 50 }];
  s.application_sponsors = [];
  return s;
};

const ctx = await makeCtx({ name: "admission-payments", seedObject });
const { call, expect, ok, show, sql, A, emails, settle, base } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const n = (q) => Number(one(q));
// The schools are seeded before the people: their owners are set as each case starts.
const check = (name, fn) => ctx.check(name, async () => { sql(`update schools set owner_id='${u("adminA")}' where id='${u("sA")}'; update schools set owner_id='${u("adminB")}' where id='${u("sB")}'`); await fn(); });
let ipN = 0;
const nextIp = () => ({ "X-Forwarded-For": `10.88.0.${(ipN++ % 60) + 1}` });
const mailTo = (to) => emails.filter((m) => m.to.toLowerCase() === to.toLowerCase());

// ── Stripe, in-process: checkouts, refunds (instant, pending, refused) ──────
const sessions = new Map(); const refunds = new Map(); const idem = new Map(); let seq = 0; let refundMode = "succeeded"; let refundCalls = 0;
const fakeStripe = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const p = Object.fromEntries(new URLSearchParams(body)); seq += 1;
    const url = new URL(req.url, "http://x"); const parts = url.pathname.split("/");
    const send = (code, out) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(out)); };
    const no = (m) => send(400, { error: { type: "invalid_request_error", message: m } });
    if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
      const lines = Object.keys(p).filter((k) => /\[unit_amount\]$/.test(k));
      const s = { id: `cs_test_adm${seq}`, object: "checkout.session", status: "open", payment_status: "unpaid", url: `https://checkout.stripe.test/${seq}`, amount_total: lines.reduce((t, k) => t + Number(p[k]), 0), currency: p["line_items[0][price_data][currency]"],
        names: lines.map((k) => p[k.replace("[unit_amount]", "[product_data][name]")]), metadata: Object.fromEntries(Object.entries(p).filter(([k]) => /^metadata\[/.test(k)).map(([k, v]) => [k.slice(9, -1), v])), account: req.headers["stripe-account"], success_url: p.success_url };
      sessions.set(s.id, s); return send(200, s);
    }
    if (url.pathname.startsWith("/v1/checkout/sessions/")) {
      const s = sessions.get(parts[4]); if (!s) return no("no such session");
      if (parts[5] === "expire") { if (s.status !== "open") return no("not open"); s.status = "expired"; }
      return send(200, s);
    }
    if (url.pathname === "/v1/refunds" && req.method === "POST") {
      refundCalls += 1;
      const key = req.headers["idempotency-key"]; if (key && idem.has(key)) return send(200, idem.get(key));
      if (refundMode === "refused") return no("Insufficient funds in your Stripe balance");
      const list = refunds.get(p.payment_intent) ?? []; refunds.set(p.payment_intent, list);
      const r = { id: `re_${seq}`, object: "refund", amount: Number(p.amount), currency: "usd", status: refundMode, payment_intent: p.payment_intent, account: req.headers["stripe-account"] };
      list.push(r); if (key) idem.set(key, r); return send(200, r);
    }
    if (url.pathname === "/v1/refunds") return send(200, { object: "list", data: refunds.get(url.searchParams.get("payment_intent")) ?? [], has_more: false, url: "/v1/refunds" });
    if (url.pathname.startsWith("/v1/payment_intents/")) return send(200, { id: parts[3], object: "payment_intent", status: "succeeded" });
    send(200, { id: `obj_${seq}` });
  });
});
await new Promise((r) => fakeStripe.listen(0, "127.0.0.1", r));
const realRequest = https.request;
https.request = function (opts, ...rest) {
  if (opts && typeof opts === "object" && opts.host === "api.stripe.com") {
    const req = http.request({ host: "127.0.0.1", port: fakeStripe.address().port, path: opts.path, method: opts.method, headers: opts.headers }, ...rest);
    req.once("socket", (s) => (s.connecting ? s.once("connect", () => s.emit("secureConnect")) : setImmediate(() => s.emit("secureConnect"))));
    return req;
  }
  return realRequest.call(this, opts, ...rest);
};
const WHSEC = "whsec_adm";
async function withStripe(fn) {
  process.env.STRIPE_SECRET_KEY = "sk_test_adm"; process.env.STRIPE_WEBHOOK_SECRET = WHSEC; refundMode = "succeeded"; refundCalls = 0;
  sql(`update schools set stripe_connect_account_id='acct_alpha', stripe_connect_charges_enabled=true where id='${u("sA")}'; update schools set stripe_connect_account_id='acct_beta', stripe_connect_charges_enabled=true where id='${u("sB")}'`);
  try { await fn(); } finally { delete process.env.STRIPE_SECRET_KEY; delete process.env.STRIPE_WEBHOOK_SECRET; sql(`update schools set stripe_connect_account_id=null, stripe_connect_charges_enabled=false`); }
}
async function event(type, object, account = "acct_alpha") {
  const payload = JSON.stringify({ id: `evt_${++seq}`, object: "event", type, account, data: { object } });
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", WHSEC).update(`${ts}.${payload}`).digest("hex");
  const r = await fetch(`${base}/stripe/webhook`, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${ts},v1=${sig}` }, body: payload });
  await settle(200);
  return r.status;
}
/** The person pays the open checkout. */
const pays = (s) => Object.assign(s, { status: "complete", payment_status: "paid", payment_intent: `pi_${s.id}` });
const lastSession = () => Array.from(sessions.values()).at(-1);

// ── helpers ────────────────────────────────────────────────────────────────
const RULES = { applicantWhen: "billed", sponsorWhen: "billed", sponsorRegistration: true, sponsorTuition: false, registrationRefundable: true };
const setRules = async (school = {}, programs = [], who = "adminA") => call("PUT", "/admissions/payment-settings", who, { school: { ...RULES, ...school }, programs });
async function ticket(email) {
  const ip = nextIp();
  ok(await call("POST", "/guest-applications/send-code", null, { email, schoolId: "sA" }, ip), "send code");
  const code = mailTo(email).map((m) => /\b(\d{6})\b/.exec(m.subject)?.[1]).filter(Boolean).at(-1);
  return ok(await call("POST", "/guest-applications/verify-code", null, { email, code }, ip), "verify").verificationToken;
}
let who = 0;
async function applies(extra = {}) {
  const email = `gina${++who}@x.test`;
  const r = await call("POST", "/guest-applications", null, { verificationToken: await ticket(email), firstName: "Gina", lastName: "Guest", schoolId: "sA", programId: "prog1", locale: "en", ...extra }, nextIp());
  expect(r.status === 201, "applied " + show(r));
  await settle(120);
  return { ...r.json, email };
}
const sponsors = (extra = {}) => applies({ firstName: "Grace", lastName: "Giver", sponsorship: { student: { firstName: "Stella", lastName: "Star", email: `stella${who + 1}@x.test` }, phone: "+1 555 010 2030", relationship: "friend", percent: 80, responsible: true, ...extra } });
const status = (id, s, extra = {}, by = "adminA") => call("PATCH", `/applications/${id}/status`, by, { status: s, ...extra });
const pay = (a, what, body = {}) => call("POST", `/guest-applications/admission-payment/${what}`, null, { token: a.statusToken, ...body }, nextIp());
const page = async (a) => ok(await call("POST", "/guest-applications/status", null, { token: a.statusToken }, nextIp()), "status page");
const row = (id) => JSON.parse(one(`select row_to_json(p) from admission_payments p where application_id='${id}'`) || "null");
const appStatus = (id) => one(`select status from student_applications where id='${id}'`);
const studentOf = (id) => one(`select coalesce(applicant_id::text,'') from student_applications where id='${id}'`);
const enrolled = (id) => n(`select count(*) from course_enrollments e join student_applications a on a.applicant_id=e.student_id where a.id='${id}' and e.status='active' and e.course_id='${u("cP1")}'`);
const ledger = (id) => JSON.parse(one(`select coalesce(json_agg(json_build_object('kind',l.kind,'amount',l.amount_cents,'method',l.method,'ref',l.reference,'payment',l.payment_id) order by l.recorded_at),'[]') from tuition_ledger_entries l join student_applications a on a.applicant_id=l.student_id where a.id='${id}'`));
const chargeStates = (id) => JSON.parse(one(`select coalesce(json_object_agg(coalesce(p.charge_kind,'tuition'), json_build_object('amount',p.amount_cents,'status',p.status)),'{}') from tuition_payments p join student_applications a on a.applicant_id=p.student_id where a.id='${id}'`));
async function card(a) {
  const r = ok(await pay(a, "checkout"), "checkout");
  expect(/^https:\/\/checkout/.test(r.url), "url");
  return pays(lastSession());
}

// ── 1. Rules ────────────────────────────────────────────────────────────────
await check("rules: only the owner, an admin they allow and the super admin change them; every admin may read; nobody else does either", async () => {
  for (const p of ["tA", "s1", "p1", "loner", "superP"]) for (const m of ["GET", "PUT"]) {
    const r = await call(m, "/admissions/payment-settings", p, m === "PUT" ? { school: RULES, programs: [] } : undefined);
    expect(r.status === 403 || (p === "loner" && r.status === 400), `${p} ${m} ${show(r)}`);
  }
  expect((await call("GET", "/admissions/payment-settings", null)).status === 401, "signed out");
  const v = ok(await call("GET", "/admissions/payment-settings", "adminA"), "owner reads");
  expect(v.canEdit === true && v.school.applicantWhen === "billed" && v.school.registrationRefundable === true, JSON.stringify(v));
  const d = v.programs.find((p) => p.id === "prog1");
  expect(d.amounts.registration.amountCents === 20000 && d.amounts.share.amountCents === 60000 && d.amounts.share.percent === 50 && !v.programs.some((p) => p.id === "progB"), JSON.stringify(d));
  expect(ok(await call("GET", "/admissions/payment-settings", "adminA2"), "admin reads").canEdit === false, "another admin can't edit");
  let r = await setRules({ applicantWhen: "approval" }, [], "adminA2");
  expect(r.status === 403 && r.json.code === "owner_power_required", show(r));
  ok(await call("PUT", "/schools/sA/owner-powers/adminA2", "adminA", { power: "admission_payments", allowed: true }), "granted");
  ok(await setRules({ applicantWhen: "approval" }, [], "adminA2"), "allowed admin saves"); await settle(200);
  expect(mailTo("adminA@x.test").concat(emails).some((m) => /Admission payments or sponsorship settings changed/.test(m.subject)), "the owner is told");
  expect((await call("PUT", "/schools/sB/owner-powers/adminA2", "adminA", { power: "admission_payments", allowed: true })).status === 403, "another school's");
  ok(await call("PUT", "/schools/sA/owner-powers/adminA2", "adminA", { power: "admission_payments", allowed: false }), "withdrawn");
  expect((await setRules({}, [], "adminA2")).status === 403, "counts at once");
});

await check("rules: bad values, another school's program and a school with no way to be paid are refused, and change nothing", async () => {
  ok(await setRules({ applicantWhen: "approval" }), "start");
  for (const bad of [{ applicantWhen: "later" }, { sponsorWhen: null }, { registrationRefundable: "no" }, { sponsorWhen: "approval", sponsorRegistration: false, sponsorTuition: false }]) expect((await setRules(bad)).status === 400, JSON.stringify(bad));
  expect((await setRules({}, [{ ...RULES, programId: "progB" }])).status === 400, "another school's program");
  expect((await call("PUT", "/admissions/payment-settings", "adminA", { school: RULES })).status === 400, "programs missing");
  expect(one(`select applicant_when from admission_payment_settings where school_id='${u("sA")}' and program_id is null`) === "approval", "unchanged");
  const r = await setRules({ applicantWhen: "approval" }, [], "adminB");
  expect(r.status === 409 && r.json.code === "no_way_to_pay", show(r));
  const own = ok(await setRules({ applicantWhen: "approval" }, [{ ...RULES, applicantWhen: "application", programId: "prog2" }]), "program rule");
  expect(own.programs.find((p) => p.id === "prog2").own.applicantWhen === "application" && own.programs.find((p) => p.id === "prog1").own === null, JSON.stringify(own.programs));
  expect(ok(await setRules({ applicantWhen: "approval" }), "removed").programs.every((p) => p.own === null), "back on the school's");
});

await check("the sponsorship settings are the owner's too; any admin still saves the donation part", async () => {
  const body = { sponsorshipEnabled: true, minPercent: 50, sponsorshipMessage: null, donationsEnabled: false, donationMessage: "Thank you", donationInstructions: null, amounts: [2500], currency: "usd", programMinimums: [] };
  ok(await call("PUT", "/giving/settings", "adminA2", body), "donation text");
  for (const change of [{ minPercent: 10 }, { sponsorshipEnabled: false }, { sponsorshipMessage: "hi" }, { programMinimums: [{ programId: "prog1", minPercent: 5 }] }]) {
    const r = await call("PUT", "/giving/settings", "adminA2", { ...body, ...change });
    expect(r.status === 403 && r.json.code === "owner_power_required", JSON.stringify(change) + show(r));
  }
  ok(await call("PUT", "/giving/settings", "adminA", { ...body, minPercent: 60 }), "owner");
});

await check("nothing set: applying, approving and billing are exactly as before", async () => {
  const a = await applies();
  expect(a.requiresPayment === false && a.admissionPayment === null && row(a.id) === null, JSON.stringify(a));
  expect(ok(await status(a.id, "approved"), "approve").status === "approved" && enrolled(a.id) === 1, "enrolled at once");
  const c = chargeStates(a.id); expect(c.registration.status === "pending" && c.tuition.amount === 120000 && ledger(a.id).length === 0, JSON.stringify(c));
});

await check("public page: what an applicant and a sponsor will pay, per program", async () => {
  ok(await setRules({ applicantWhen: "application", registrationRefundable: false, sponsorWhen: "approval", sponsorTuition: true }, [{ ...RULES, programId: "prog2" }]), "rules");
  const p = ok(await call("GET", "/schools/sA/admissions/public", null), "public");
  const d = p.programs.find((x) => x.id === "prog1").admissionPayments;
  expect(d.applicant.when === "application" && d.applicant.registrationCents === 20000 && d.applicant.registrationRefundable === false, JSON.stringify(d));
  expect(d.sponsor.when === "approval" && d.sponsor.registrationCents === 20000 && d.sponsor.tuitionCents === 60000, JSON.stringify(d.sponsor));
  expect(p.programs.find((x) => x.id === "prog2").admissionPayments.applicant === null, "own rule wins");
});

await check("program closed since they applied: no paying before the school decides; it can still decide, and then it is paid as usual", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const a = await applies();
  sql(`update programs set is_active=false where id='${u("prog1")}'`);
  const r = await pay(a, "checkout"); expect(r.status === 409 && r.json.code === "program_closed", show(r));
  const s = await page(a); expect(s.programClosed === true && s.admissionPayment.payable === false && s.admissionPayment.ways === null, JSON.stringify(s.admissionPayment));
  ok(await status(a.id, "approved", { waivePayment: true }), "approved without it"); expect(enrolled(a.id) === 1, "enrolled");
  sql(`update programs set is_active=true where id='${u("prog1")}'`);
  ok(await setRules({ applicantWhen: "approval" }), "rules 2");
  const b = await applies();
  sql(`update programs set is_active=false where id='${u("prog1")}'`);
  ok(await status(b.id, "approved"), "accepted");
  expect((await page(b)).admissionPayment.payable === true, "asked for once accepted");
  ok(await pay(b, "checkout"), "pays");
}));

// ── 2. After approval ───────────────────────────────────────────────────────
await check("after approval, by card: approved but not enrolled; asked to pay; paying enrols, bills, credits and writes the letter, once", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "approval" }), "rules");
  const a = await applies();
  expect(a.requiresPayment === false && a.admissionPayment.payable === false, "nothing to pay yet");
  expect((await pay(a, "checkout")).json.code === "not_yet", "can't pay before the decision");
  emails.length = 0;
  const r = ok(await status(a.id, "approved"), "approve"); await settle(200);
  expect(r.awaitingPayment === true && r.status === "under_review" && r.admissionPayment.accepted, JSON.stringify(r));
  expect(studentOf(a.id) === "" && n(`select count(*) from profiles where email='${a.email}'`) === 0, "no account, no courses yet");
  const m = mailTo(a.email); expect(m.length === 1 && /one step left/.test(m[0].subject) && m[0].html.includes("$200.00") && m[0].html.includes("/applications/status"), JSON.stringify(m.map((x) => x.subject)));
  expect(ok(await status(a.id, "approved"), "again").alreadyAccepted === true && mailTo(a.email).length === 1, "a second click sends nothing");
  const s = await card(a);
  expect(s.amount_total === 20000 && s.account === "acct_alpha" && s.success_url.endsWith("?paid=success"), JSON.stringify(s));
  const back = await Promise.all([event("checkout.session.completed", s), event("checkout.session.completed", s), pay(a, "confirm"), pay(a, "confirm")]);
  expect(back[0] === 200, "webhook"); await settle(400);
  expect(appStatus(a.id) === "approved" && enrolled(a.id) === 1, `enrolled ${appStatus(a.id)} ${enrolled(a.id)}`);
  const l = ledger(a.id); expect(l.length === 1 && l[0].amount === 20000 && l[0].method === "online" && l[0].ref === s.payment_intent, JSON.stringify(l));
  const c = chargeStates(a.id); expect(/paid|completed/.test(c.registration.status) && c.tuition.status === "pending" && c.tuition.amount === 120000, JSON.stringify(c));
  expect(mailTo(a.email).filter((x) => /admitted|Welcome|Congratulations|accepted/i.test(x.subject)).length === 1, JSON.stringify(mailTo(a.email).map((x) => x.subject)));
  await event("checkout.session.completed", s);
  expect(ledger(a.id).length === 1 && row(a.id).applied_at, "a replay changes nothing");
  // From here the tuition account owns it: a refund in Stripe is a tuition refund.
  refunds.set(s.payment_intent, [{ id: "re_later", object: "refund", amount: 5000, currency: "usd", status: "succeeded", payment_intent: s.payment_intent }]);
  await event("refund.created", refunds.get(s.payment_intent)[0]);
  expect(ledger(a.id).filter((x) => x.kind === "refund" && Math.abs(x.amount) === 5000).length === 1 && row(a.id).refunded_cents === 0, JSON.stringify(ledger(a.id)));
}));

await check("after approval, sponsor pays the fee and the smallest share: the sponsor is asked, the student hears nothing until it is paid", () => withStripe(async () => {
  ok(await setRules({ sponsorWhen: "approval", sponsorTuition: true }), "rules");
  const a = await sponsors(); const student = `stella${who}@x.test`;
  emails.length = 0;
  expect((await status(a.id, "approved")).json.code === "sponsor_unconfirmed", "still confirm with the sponsor first");
  ok(await status(a.id, "approved", { sponsorConfirmed: true }), "approve"); await settle(200);
  const g = mailTo(a.email); expect(g.length === 1 && /secure their place/.test(g[0].subject) && g[0].html.includes("$800.00") && g[0].html.includes("50%"), JSON.stringify(g.map((x) => x.subject + x.html.match(/\$[\d.,]+/g))));
  expect(mailTo(student).length === 0, "the student hears nothing");
  const s = await card(a); expect(s.amount_total === 80000 && s.names.length === 2, JSON.stringify(s.names));
  await event("checkout.session.completed", s); await settle(400);
  expect(enrolled(a.id) === 1 && mailTo(student).length === 1 && /admitted|Congratulations|Welcome|accepted/i.test(mailTo(student)[0].subject), JSON.stringify(mailTo(student).map((x) => x.subject)));
  expect(mailTo(a.email).some((x) => /received your payment/.test(x.subject)), "the sponsor's receipt");
  const l = ledger(a.id); expect(l.length === 1 && l[0].amount === 80000, JSON.stringify(l));
  const st = ok(await call("GET", `/accounting/students/${studentOf(a.id)}/statement`, "adminA"), "statement");
  expect(JSON.stringify(st).includes("60000"), "what is left: 1,400 - 800 = 600 " + JSON.stringify(st).slice(0, 300));
}));

await check("after approval: taking the approval back stops the payment; declining closes the checkout; nothing was paid, nothing is refunded", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "approval" }), "rules");
  const a = await applies(); ok(await status(a.id, "approved"), "approve"); ok(await pay(a, "checkout"), "checkout"); const s = lastSession();
  ok(await status(a.id, "received"), "back to review");
  expect(s.status === "expired" && row(a.id).accepted_at === null && (await pay(a, "checkout")).json.code === "not_yet", "closed " + s.status);
  ok(await status(a.id, "approved"), "approve again"); ok(await pay(a, "checkout"), "checkout"); const s2 = lastSession();
  ok(await status(a.id, "rejected", { rejectionReason: "Full" }), "decline");
  expect(s2.status === "expired" && (await pay(a, "checkout")).status === 409 && refundCalls === 0, "closed");
}));

// ── 3. With the application ─────────────────────────────────────────────────
await check("with the application: approval waits; Zelle marked received once; approving credits it; the accounts add up all along", async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const revenue = async () => ok(await call("GET", "/accounting/summary", "adminA"), "summary").revenueCents;
  const before = await revenue();
  const a = await applies();
  expect(a.requiresPayment === false && a.admissionPayment.payable === true && a.admissionPayment.amountCents === 20000, JSON.stringify(a.admissionPayment));
  expect(mailTo(a.email).some((m) => m.html.includes("$200.00")), "the first email says what is due");
  const v = await page(a); expect(v.admissionPayment.ways.instructions === "Pay at the office." && !("payerEmail" in v.admissionPayment), JSON.stringify(v.admissionPayment));
  const no = await status(a.id, "approved"); expect(no.status === 409 && no.json.code === "payment_unpaid", show(no));
  for (const p of ["tA", "s1", "p1", "adminB", "loner", "superP"]) expect([403, 400, 404].includes((await call("POST", `/applications/${a.id}/admission-payment/received`, p, { method: "zelle" })).status), p + " can't mark it");
  expect((await call("POST", `/applications/${a.id}/admission-payment/received`, "adminA", {})).status === 400, "method needed");
  const marks = await Promise.all(Array.from({ length: 6 }, () => call("POST", `/applications/${a.id}/admission-payment/received`, "adminA", { method: "zelle", reference: "Z-1" })));
  expect(marks.filter((r) => r.status === 200).length === 1, marks.map((r) => r.status).join());
  expect((await revenue()) === before + 20000 && ledger(a.id).length === 0, "a deposit: counted, not billed");
  const all = await Promise.all(Array.from({ length: 5 }, () => status(a.id, "approved")));
  expect(all.every((r) => r.status === 200), all.map(show).join()); await settle(300);
  expect(enrolled(a.id) === 1 && ledger(a.id).length === 1 && ledger(a.id)[0].method === "zelle", JSON.stringify(ledger(a.id)));
  expect((await revenue()) === before + 20000, "counted once " + (await revenue()));
});

await check("the amount and terms stay as they were when the person applied", async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const a = await applies();
  sql(`update registration_fees set amount_cents=99900`); ok(await setRules({ applicantWhen: "billed", registrationRefundable: false }), "changed");
  const v = await page(a); expect(v.admissionPayment.amountCents === 20000 && v.admissionPayment.registrationRefundable === true, JSON.stringify(v.admissionPayment));
});

await check("not refundable: said on the page, must be agreed to before paying (server-side), and only then kept after a decline", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "application", registrationRefundable: false }), "rules");
  const a = await applies();
  let v = (await page(a)).admissionPayment;
  expect(v.needsTerms === true && v.ways.instructions === null && v.ways.card === true, "where to pay is held back " + JSON.stringify(v));
  expect((await pay(a, "checkout")).json.code === "terms_required" && sessions.size === sessions.size, "no checkout without it");
  ok(await pay(a, "terms"), "agree"); v = (await page(a)).admissionPayment; expect(v.needsTerms === false && v.ways.instructions, "shown now");
  const s = await card(a); expect(/non-refundable/.test(s.names[0]), s.names[0]);
  await event("checkout.session.completed", s); emails.length = 0;
  ok(await status(a.id, "rejected"), "decline"); await settle(300);
  expect(refundCalls === 0 && row(a.id).status === "kept", JSON.stringify(row(a.id)));
  expect(mailTo(a.email).some((m) => /is not returned/.test(m.html) && m.html.includes("$200.00")), "told why");
  // Paid in cash without ever agreeing: all of it goes back.
  const b = await applies(); ok(await call("POST", `/applications/${b.id}/admission-payment/received`, "adminA", { method: "other" }), "received");
  ok(await status(b.id, "rejected"), "decline"); expect(row(b.id).status === "refund_owed" && row(b.id).refund_cents === 20000, JSON.stringify(row(b.id)));
}));

await check("declined after a card payment: refunded by itself, once, however many clicks; a sponsor's tuition share goes back even when the fee doesn't", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "application", sponsorWhen: "application", sponsorTuition: true, registrationRefundable: false }), "rules");
  const g = await sponsors(); ok(await pay(g, "terms"), "agree"); const s = await card(g); expect(s.amount_total === 80000, "both"); await event("checkout.session.completed", s);
  emails.length = 0;
  const all = await Promise.all(Array.from({ length: 6 }, () => status(g.id, "rejected"))); await settle(400);
  expect(all.some((r) => r.status === 200), all.map((r) => r.status).join());
  const list = refunds.get(s.payment_intent) ?? [];
  expect(list.length === 1 && list[0].amount === 60000 && list[0].account === "acct_alpha", JSON.stringify(list));
  expect(row(g.id).status === "kept" && row(g.id).refunded_cents === 60000, JSON.stringify(row(g.id)));
  expect(mailTo(g.email).filter((m) => /About your payment/.test(m.subject)).length === 1 && mailTo(`stella${who}@x.test`).length === 0, "the sponsor is told once, the student isn't");
  ok(await setRules({ applicantWhen: "application" }), "refundable"); const a = await applies(); const s2 = await card(a); await event("checkout.session.completed", s2);
  ok(await status(a.id, "rejected"), "decline"); expect(refunds.get(s2.payment_intent)[0].amount === 20000 && row(a.id).status === "refunded", JSON.stringify(row(a.id)));
}));

await check("a refund Stripe refuses becomes 'refund owed'; trying again works, once; pending and failed-later refunds are followed", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const a = await applies(); const s = await card(a); await event("checkout.session.completed", s);
  refundMode = "refused"; ok(await status(a.id, "rejected"), "decline"); await settle(200);
  let r = row(a.id); expect(r.status === "refund_owed" && /Insufficient/.test(r.refund_error), JSON.stringify(r));
  const list = ok(await call("GET", "/admissions/refunds", "adminA"), "list").refunds; const it = list.find((x) => x.applicationId === a.id); expect(it.owedCents === 20000, JSON.stringify(it));
  expect(!ok(await call("GET", "/admissions/refunds", "adminB"), "Beta").refunds.length, "not another school's");
  for (const p of ["adminB", "tA", "s1"]) for (const w of ["sent", "retry"]) expect([403, 404].includes((await call("POST", `/admissions/refunds/${r.id}/${w}`, p, {})).status), `${p} ${w}`);
  refundMode = "pending"; const tries = await Promise.all([1, 2, 3].map(() => call("POST", `/admissions/refunds/${r.id}/retry`, "adminA", {})));
  expect(tries.filter((x) => x.status === 200).length === 1 && refunds.get(s.payment_intent).length === 1 && row(a.id).status === "refunding", JSON.stringify(row(a.id)));
  const re = refunds.get(s.payment_intent)[0]; re.status = "failed"; await event("refund.failed", re);
  expect(row(a.id).status === "refund_owed", "failed later " + row(a.id).status);
  refundMode = "succeeded"; ok(await call("POST", `/admissions/refunds/${r.id}/retry`, "adminA", {}), "again");
  expect(row(a.id).status === "refunded" && row(a.id).refunded_cents === 20000, JSON.stringify(row(a.id)));
}));

await check("a refund the server never finished (stopped between its claim and Stripe's answer) is checked with Stripe: owed again if it was never sent, done if it was", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const stuck = async (minutes) => {
    const a = await applies(); const s = await card(a); await event("checkout.session.completed", s);
    const id = row(a.id).id;
    sql(`update student_applications set status='rejected' where id='${u(a.id)}'; set session_replication_role=replica; update admission_payments set status='refunding', refund_cents=20000, updated_at=now()-interval '${minutes} minutes' where id='${id}'`);
    return { a, s, id };
  };
  const list = async () => ok(await call("GET", "/admissions/refunds", "adminA"), "list").refunds;
  const never = await stuck(30); const now = await stuck(1); const sent = await stuck(30);
  refunds.set(sent.s.payment_intent, [{ id: "re_lost", object: "refund", amount: 20000, currency: "usd", status: "succeeded", payment_intent: sent.s.payment_intent }]);
  sql(`delete from notifications`);
  const seen = await list(); await settle(200);
  const at = (x) => row(x.a.id).status;
  expect(at(never) === "refund_owed" && seen.find((x) => x.id === never.id)?.status === "refund_owed", "never sent: " + at(never));
  expect(n(`select count(*) from notifications where type='admission_refund_owed' and user_id='${u("adminA")}'`) === 1, "the admins are told");
  expect(at(now) === "refunding", "one that has only just begun is left alone: " + at(now));
  expect(at(sent) === "refunded" && row(sent.a.id).refunded_cents === 20000 && !seen.some((x) => x.id === sent.id), "sent, but its answer was lost: " + at(sent));
  ok(await call("POST", `/admissions/refunds/${never.id}/retry`, "adminA", {}), "try again");
  expect(at(never) === "refunded" && refunds.get(never.s.payment_intent).length === 1, "sent once: " + at(never));
}));

await check("Zelle: owed until an admin says it was sent; a re-opened application cancels an unsent refund and can be approved with the money", async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const got = async () => { const a = await applies(); ok(await call("POST", `/applications/${a.id}/admission-payment/received`, "adminA", { method: "zelle" }), "received"); ok(await status(a.id, "rejected"), "decline"); return a; };
  const a = await got(); ok(await call("POST", `/admissions/refunds/${row(a.id).id}/sent`, "adminA", { reference: "Z-back" }), "sent");
  expect(row(a.id).status === "refunded" && row(a.id).refund_reference === "Z-back" && (await call("POST", `/admissions/refunds/${row(a.id).id}/sent`, "adminA", {})).status === 409, "once");
  ok(await status(a.id, "under_review"), "re-open"); const no = await status(a.id, "approved"); expect(no.status === 409 && no.json.code === "payment_returned", show(no));
  ok(await status(a.id, "approved", { waivePayment: true }), "without it"); expect(enrolled(a.id) === 1 && ledger(a.id).length === 0 && chargeStates(a.id).registration.status === "pending", "still on the bill");
  const b = await got(); ok(await status(b.id, "under_review"), "re-open"); ok(await status(b.id, "approved"), "approve"); expect(ledger(b.id)[0]?.amount === 20000, "credited");
});

// ── 4. Waiving, reminding, awkward moments ──────────────────────────────────
await check("waive: with a reason, by this school's admins; an approved application is enrolled at once; the fee stays on the bill", async () => {
  ok(await setRules({ applicantWhen: "approval" }), "rules");
  const a = await applies(); ok(await status(a.id, "approved"), "approve");
  for (const p of ["adminB", "tA", "s1", "superP"]) expect([403, 404].includes((await call("POST", `/applications/${a.id}/admission-payment/waive`, p, {})).status), p);
  ok(await call("POST", `/applications/${a.id}/admission-payment/waive`, "adminA2", { reason: "Hardship" }), "waive");
  expect(appStatus(a.id) === "approved" && enrolled(a.id) === 1 && row(a.id).waiver_reason === "Hardship" && chargeStates(a.id).registration.status === "pending", JSON.stringify(row(a.id)));
  const b = await applies(); ok(await call("POST", `/applications/${b.id}/admission-payment/remind`, "adminA", {}).then((r) => ({ ...r, status: r.status === 409 ? 200 : 500 })), "nothing to remind of yet");
  ok(await status(b.id, "approved"), "approve"); expect((await call("POST", `/applications/${b.id}/admission-payment/remind`, "adminA", {})).status === 429, "just sent");
  sql(`update admission_payments set reminded_at=now()-interval '1 day' where application_id='${b.id}'`); emails.length = 0;
  ok(await call("POST", `/applications/${b.id}/admission-payment/remind`, "adminA", {}), "remind"); expect(mailTo(b.email).length === 1, "sent");
});

await check("paying at the very moment it is declined: never both kept and enrolled, and the money goes back once", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "approval" }), "rules");
  for (let i = 0; i < 4; i++) {
    const a = await applies(); ok(await status(a.id, "approved"), "approve"); const s = await card(a);
    await Promise.all([event("checkout.session.completed", s), status(a.id, "rejected"), pay(a, "confirm")]); await settle(500);
    const st = appStatus(a.id), r = row(a.id), back = refunds.get(s.payment_intent)?.length ?? 0;
    expect((st === "approved" && r.applied_at && back === 0 && ledger(a.id).length === 1) || (st === "rejected" && r.status === "refunded" && back === 1 && !r.applied_at), `${i}: ${st} ${JSON.stringify(r)} ${back}`);
  }
}));

await check("ATTACK: forged, unpaid, wrong-amount and other-account events, a second payment, and other people's links change nothing", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const a = await applies(); ok(await pay(a, "checkout"), "checkout"); const s = lastSession(); const p = { ...s, status: "complete", payment_status: "paid", payment_intent: "pi_x" };
  await event("checkout.session.completed", p, "acct_beta"); await event("checkout.session.completed", { ...p, amount_total: 1 }); await event("checkout.session.completed", { ...p, currency: "eur" }); await event("checkout.session.completed", { ...p, payment_status: "unpaid" });
  await event("checkout.session.completed", { ...p, metadata: { ...p.metadata, admissionPaymentId: "nope" } });
  expect(row(a.id).status === "due", "still due");
  for (const w of ["terms", "checkout", "confirm"]) {
    expect((await call("POST", `/guest-applications/admission-payment/${w}`, null, { token: "x".repeat(43) }, nextIp())).status === 404, "bad link " + w);
    for (const who of ["s1", "adminA", "adminB"]) expect((await call("POST", `/applications/${a.id}/admission-payment/${w}`, who, {})).status === 403, `${who} ${w}`);
  }
  ok(await call("POST", `/applications/${a.id}/admission-payment/received`, "adminA", { method: "zelle" }), "zelle"); expect(s.status === "expired", "the open checkout is closed");
  emails.length = 0; await event("checkout.session.completed", p); expect(row(a.id).method === "zelle" && emails.some((m) => /Paid twice/.test(m.subject)), "the school is told to refund " + emails.map((m) => m.subject));
}));

await check("signed in: a person of another school pays from their account; someone already registered here owes nothing", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "approval" }), "rules");
  const r = await call("POST", "/applications", "sB1", { schoolId: "sA", programId: "prog1" }); expect(r.status === 201 && r.json.admissionPayment.amountCents === 20000, show(r)); const id = r.json.id;
  ok(await status(id, "approved", { transferStudent: true }), "approve"); await settle(200);
  expect(one(`select school_id from profiles where id='${u("sB1")}'`) === u("sB") && enrolled(id) === 0, "still only in their school");
  ok(await call("POST", `/applications/${id}/admission-payment/checkout`, "sB1", {}), "checkout"); await event("checkout.session.completed", pays(lastSession())); await settle(300);
  expect(appStatus(id) === "approved" && enrolled(id) === 1 && ledger(id).length === 1, "enrolled with the admin's own confirmation");
  const again = await call("POST", "/applications", "sB1", { schoolId: "sA", programId: "prog2" }); expect(again.status === 201 && again.json.admissionPayment === null, "registered once " + show(again));
}));

await check("paid, but enrolment is blocked: the school is told, the money is safe, and approving again finishes it", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "approval" }), "rules");
  const a = await applies(); ok(await status(a.id, "approved"), "approve"); const s = await card(a);
  // Meanwhile their address became the account of another school's student.
  sql(`update student_applications set applicant_email=(select email from profiles where id='${u("sB1")}') where id='${a.id}'`); emails.length = 0;
  await event("checkout.session.completed", s); await settle(300);
  expect(appStatus(a.id) === "under_review" && row(a.id).status === "paid" && emails.some((m) => /not enrolled yet/.test(m.subject)), emails.map((m) => m.subject).join());
  const asked = await status(a.id, "approved", { transferStudent: true }); expect(asked.status === 409 && asked.json.code === "account_other_name", "somebody else's name: asked first " + show(asked));
  ok(await status(a.id, "approved", { transferStudent: true, existingAccountConfirmed: true }), "again"); expect(enrolled(a.id) === 1 && ledger(a.id).length === 1, "done");
}));

await check("paid on a page opened before the school was suspended or archived: the money is recorded, nobody is enrolled there or congratulated, the school is told why in its language, and it is finished once it is open again", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "approval" }), "rules");
  const school = u("sA");
  try {
    for (const [state, close] of [["suspended", "is_active=false"], ["archived", "deleted_at=now()"]]) {
      const a = await applies(); ok(await status(a.id, "approved"), "approve"); const s = await card(a);
      sql(`update schools set ${close} where id='${school}'; update profiles set locale='es' where id='${u("adminA")}'`); emails.length = 0;
      expect((await event("checkout.session.completed", s)) === 200, "webhook"); await settle(300);
      expect(row(a.id).status === "paid" && appStatus(a.id) === "under_review" && studentOf(a.id) === "", `${state}: ${row(a.id).status} ${appStatus(a.id)} ${studentOf(a.id)}`);
      expect(!mailTo(a.email).some((x) => /admitted|Welcome|Congratulations|accepted/i.test(x.subject)), state + ": " + mailTo(a.email).map((x) => x.subject));
      const told = one(`select body from notifications where user_id='${u("adminA")}' and type='admission_payment_stuck' order by created_at desc limit 1`);
      expect(/escuela está suspendida o archivada/.test(told), state + " told: " + told);
      sql(`update schools set is_active=true, deleted_at=null where id='${school}'`);
      ok(await status(a.id, "approved"), "open again"); await settle(200);
      expect(enrolled(a.id) === 1 && ledger(a.id).length === 1, state + ": finished");
    }
  } finally { sql(`update schools set is_active=true, deleted_at=null where id='${school}'; update profiles set locale=null where id='${u("adminA")}'`); }
}));

await check("an account deleted with a deposit: the money still shows as owed back", async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const a = await applies(); ok(await call("POST", `/applications/${a.id}/admission-payment/received`, "adminA", { method: "zelle" }), "received"); const id = row(a.id).id;
  sql(`delete from student_applications where id='${a.id}'`);
  const l = ok(await call("GET", "/admissions/refunds", "adminA"), "list").refunds.find((x) => x.id === id); expect(l?.owedCents === 20000 && l.payerName === "Gina Guest", JSON.stringify(l));
  ok(await call("POST", `/admissions/refunds/${id}/sent`, "adminA", {}), "sent"); expect(!ok(await call("GET", "/admissions/refunds", "adminA"), "list").refunds.some((x) => x.id === id), "gone");
});

await check("bulk approve: unpaid ones are left out with the reason, ones due after approval wait for payment", async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules"); const a = await applies();
  ok(await setRules({ applicantWhen: "approval" }), "rules"); const b = await applies();
  const r = await call("POST", "/bulk/applications/status", "adminA", { ids: [a.id, b.id], status: "approved" });
  expect(r.status < 300 && JSON.stringify(r.json).includes("payment_unpaid"), show(r)); expect(row(b.id).accepted_at && appStatus(b.id) === "under_review", "b waits");
});

// ── What it was for is gone, a payment page left open, half-done changes ────
const feeOn = (cents = 2500) => sql(`insert into school_admission_settings (school_id, application_fee_enabled, application_fee_cents, application_fee_currency) values ('${u("sA")}', true, ${cents}, 'usd') on conflict (school_id) do update set application_fee_enabled=true, application_fee_cents=${cents}`);
const feePay = (a) => call("POST", "/guest-applications/fee-checkout", null, { token: a.statusToken }, nextIp());
const appOf = (id) => JSON.parse(one(`select row_to_json(a) from student_applications a where id='${id}'`));
const failing = async (rx, fn) => { ctx.allow500(); let hits = 0; gw.failRest = (m, p) => { const f = rx.test(`${m} ${p}`); if (f) hits++; return f; }; try { return await fn(); } finally { gw.failRest = null; expect(hits > 0, "the fault was never met " + rx); } };

await check("what they applied for is gone (program in Deleted programs, deleted for good, school suspended or archived): neither the fee nor the deposit can be paid, also once accepted", () => withStripe(async () => {
  feeOn(); ok(await setRules({ applicantWhen: "approval" }), "rules");
  const prog = u("prog1"), school = u("sA");
  for (const [what, gone, back] of [
    ["in the bin", `update programs set deleted_at=now(), purge_after=now()+interval '10 days' where id='${prog}'`, `update programs set deleted_at=null, purge_after=null where id='${prog}'`],
    ["suspended", `update schools set is_active=false where id='${school}'`, `update schools set is_active=true where id='${school}'`],
    ["archived", `update schools set deleted_at=now() where id='${school}'`, `update schools set deleted_at=null where id='${school}'`],
    ["deleted for good", `update student_applications set program_name_snapshot='Diploma', program_id=null where program_id='${prog}'`, ""],
  ]) {
    const a = await applies(), b = await applies();
    ok(await status(b.id, "approved", { waiveFee: true }), "accepted"); expect(row(b.id).accepted_at, "accepted");
    sql(gone); globalThis.__resetDeletedPrograms?.();
    const made = sessions.size;
    const f = await feePay(a), d = await pay(b, "checkout");
    const v = await page(a), w = await page(b);
    if (back) sql(back); globalThis.__resetDeletedPrograms?.();
    expect(f.status === 409 && f.json.code === "program_closed" && d.status === 409 && d.json.code === "program_closed" && sessions.size === made, `${what}: fee ${show(f)} deposit ${show(d)}`);
    expect(v.programClosed === true && v.payment === null && w.programClosed === true && w.admissionPayment.payable === false && w.admissionPayment.ways === null, `${what}: page ${v.programClosed} ${JSON.stringify(v.payment)} ${JSON.stringify(w.admissionPayment)}`);
    if (back) { ok(await feePay(a), what + ": back, fee"); ok(await pay(b, "checkout"), what + ": back, deposit"); }
  }
  // Neither a program nor courses on it (an old one, or its courses were deleted): still payable, approving it lets them in.
  const plain = await applies(); sql(`update student_applications set program_id=null, program_name_snapshot=null where id='${plain.id}'`);
  ok(await feePay(plain), "nothing chosen"); expect((await page(plain)).programClosed === false, "nothing chosen: said to be closed");
}));

await check("approving someone whose program was deleted for good is refused (one by one, and in bulk) and says so; with a course that is still there, or with nothing ever chosen, they are let in", async () => {
  const gone = async (picks) => { const a = await applies(); sql(`update student_applications set program_name_snapshot='Diploma', program_id=null where id='${a.id}'; delete from application_course_selections where application_id='${a.id}'${picks ? `; insert into application_course_selections (application_id, course_id) values ('${a.id}', '${u("cP1")}')` : ""}`); return a; };
  const a = await gone(false), accounts = one("select count(*) from auth.users"), mails = emails.length;
  const r = await status(a.id, "approved"), w = await status(a.id, "approved", { waiveFee: true });
  const b = await call("POST", "/bulk/applications/status", "adminA", { ids: [a.id], status: "approved" });
  expect([r, w].every((x) => x.status === 409 && x.json.code === "program_gone") && JSON.stringify(b.json).includes("program_gone"), `${show(r)} ${show(w)} bulk ${show(b)}`);
  expect(one(`select status from student_applications where id='${a.id}'`) !== "approved" && one("select count(*) from auth.users") === accounts && emails.length === mails, "something happened all the same");
  ok(await status(a.id, "rejected"), "reject still works");
  const kept = await gone(true); ok(await status(kept.id, "approved", { waiveFee: true, waivePayment: true }), "a course is left"); expect(enrolled(kept.id) === 1, "not enrolled in the course that is left");
  const plain = await applies(); sql(`update student_applications set program_id=null, program_name_snapshot=null where id='${plain.id}'; delete from application_course_selections where application_id='${plain.id}'`);
  ok(await status(plain.id, "approved", { waiveFee: true, waivePayment: true }), "nothing chosen");
});

await check("approving someone who chose courses of two programs, one of them in Deleted programs: enrolled in and billed for the one that is left", async () => {
  sql(`insert into courses (id, school_id, title, is_published, program_id) values ('00000000-0000-4000-a000-00000000c201','${u("sA")}','Welding',true,'${u("prog2")}');
       insert into tuition_plans (school_id, program_id, amount_cents, currency, allow_full_payment, allow_installments, installment_count) values ('${u("sA")}','${u("prog2")}',70000,'usd',true,false,1)`);
  const a = await applies({ programId: undefined, courseIds: ["cP1", "00000000-0000-4000-a000-00000000c201"] });
  sql(`update programs set deleted_at=now(), purge_after=now()+interval '10 days' where id='${u("prog2")}'`); globalThis.__resetDeletedPrograms?.();
  const r = ok(await status(a.id, "approved"), "approve");
  const inIt = n(`select count(*) from course_enrollments e join student_applications s on s.applicant_id=e.student_id where s.id='${a.id}' and e.course_id='00000000-0000-4000-a000-00000000c201'`);
  const billed = one(`select string_agg(p.amount_cents::text, ',' order by p.amount_cents) from tuition_payments p join student_applications s on s.applicant_id=p.student_id where s.id='${a.id}'`);
  sql(`update programs set deleted_at=null, purge_after=null where id='${u("prog2")}'`); globalThis.__resetDeletedPrograms?.();
  expect(r.status === "approved" && enrolled(a.id) === 1 && inIt === 0 && billed === "20000,120000", `in the deleted one: ${inIt}, billed ${billed}`);
});

await check("a fee that is waived, or came by Zelle, while the card page is open: the card page is closed, so it can't be paid twice", () => withStripe(async () => {
  feeOn();
  for (const [what, settleIt] of [
    ["waive", (a) => call("POST", `/applications/${a.id}/waive-fee`, "adminA", { reason: "Hardship" })],
    ["received", (a) => call("POST", `/applications/${a.id}/fee-received`, "adminA", { reference: "Z-9" })],
    ["approved without it", (a) => status(a.id, "approved", { waiveFee: true })],
  ]) {
    const a = await applies(); ok(await feePay(a), "checkout"); const s = lastSession(); expect(s.status === "open", "open");
    ok(await settleIt(a), what); await settle(100);
    expect(s.status === "expired", `${what}: the card page is still ${s.status}`);
  }
  // Accepted with the fee let go, and the deposit still to come.
  ok(await setRules({ applicantWhen: "approval" }), "rules");
  const b = await applies(); ok(await feePay(b), "checkout"); const s = lastSession();
  ok(await status(b.id, "approved", { waiveFee: true }), "accept"); expect(row(b.id).accepted_at && s.status === "expired", `accepted: ${s.status}`);
}));

await check("the database fails while an approval is taken back, or a decline is re-opened: said so, and doing it again puts it right", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "approval" }), "rules");
  const a = await applies(); ok(await status(a.id, "approved"), "accept");
  const r = await failing(/^PATCH \/admission_payments/, () => status(a.id, "under_review"));
  expect(r.status >= 500, "said done, with the approval still standing: " + show(r) + " " + row(a.id).accepted_at);
  ok(await status(a.id, "under_review"), "again"); expect(row(a.id).accepted_at === null && (await pay(a, "checkout")).json.code === "not_yet", "taken back");
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const b = await applies(); ok(await call("POST", `/applications/${b.id}/admission-payment/received`, "adminA", { method: "zelle" }), "received");
  ok(await status(b.id, "rejected"), "decline"); expect(row(b.id).status === "refund_owed", "owed");
  const q = await failing(/^PATCH \/admission_payments/, () => status(b.id, "under_review"));
  expect(q.status >= 500, "said done, with the refund still owed: " + show(q));
  ok(await status(b.id, "under_review"), "again"); expect(row(b.id).status === "paid", "the money counts again: " + row(b.id).status);
}));

await check("declined while the database fails, then re-opened: the earlier approval doesn't come back by itself", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "approval" }), "rules");
  const a = await applies(); ok(await status(a.id, "approved"), "accept");
  await failing(/^PATCH \/admission_payments/, () => status(a.id, "rejected"));
  expect(appStatus(a.id) === "rejected", "declined");
  ok(await status(a.id, "under_review"), "re-open");
  expect(row(a.id).accepted_at === null && (await pay(a, "checkout")).json.code === "not_yet", "still accepted " + row(a.id).accepted_at);
}));

await check("a card page that can't be noted down isn't given out (a second one beside it could be paid too)", () => withStripe(async () => {
  feeOn(); const a = await applies();
  const r = await failing(/^PATCH \/student_applications/, () => feePay(a));
  expect(r.status >= 500 && !r.json.url, "given out: " + show(r));
  ok(await feePay(a), "again"); expect(appOf(a.id).fee_stripe_session_id === lastSession().id, "noted");
}));

await check("the same application sent twice (a double click, or the answer lost): one application, one deposit, the school told once; as a guest too", async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const body = { schoolId: "sA", programId: "prog1", requestId: "00000000-0000-4000-a000-0000000000aa" };
  const all = await Promise.all(Array.from({ length: 5 }, () => call("POST", "/applications", "loner", body)));
  const later = await call("POST", "/applications", "loner", body); await settle(200);
  expect([...all, later].every((r) => r.status === 201 && r.json.id === later.json.id && r.json.admissionPayment?.amountCents === 20000), all.map(show).join(" | ") + show(later));
  expect(n(`select count(*) from student_applications where applicant_id='${u("loner")}'`) === 1 && n(`select count(*) from admission_payments`) === 1, "stored once");
  expect(n(`select count(*) from notifications where user_id='${u("adminA")}' and type like '%application%'`) === 1, "told: " + one(`select string_agg(type, ',') from notifications where user_id='${u("adminA")}'`));
  // The same words from someone else, or with another choice, are another application.
  const other = ok(await call("POST", "/applications", "sB1", body), "someone else", 201); expect(other.id !== later.json.id, "mixed up");
  const changed = ok(await call("POST", "/applications", "loner", { ...body, programId: "prog2" }), "another program", 201); expect(changed.id !== later.json.id && u(changed.programId) === u("prog2"), "the first answer for another choice " + JSON.stringify(changed));
  // A guest whose answer got lost: the confirmation is used, their application is there.
  const email = `lost${++who}@x.test`, guest = { verificationToken: await ticket(email), firstName: "Gina", lastName: "Guest", schoolId: "sA", programId: "prog1", locale: "en", requestId: "00000000-0000-4000-a000-0000000000ab" };
  const first = ok(await call("POST", "/guest-applications", null, guest, nextIp()), "guest", 201);
  const twice = ok(await call("POST", "/guest-applications", null, guest, nextIp()), "again", 201);
  expect(twice.id === first.id && twice.statusToken === first.statusToken && twice.admissionPayment?.amountCents === 20000 && n(`select count(*) from student_applications where applicant_email='${email}'`) === 1, JSON.stringify(twice));
  expect((await call("POST", "/guest-applications", null, { ...guest, requestId: undefined }, nextIp())).status === 401, "the confirmation is still used once");
  expect((await call("POST", "/guest-applications", null, { ...guest, verificationToken: "x".repeat(43) }, nextIp())).status === 401, "nobody else gets it");
  // A sponsor, signed in.
  const sponsor = { ...body, requestId: "00000000-0000-4000-a000-0000000000ac", sponsorship: { firstName: "Lou", lastName: "Loner", student: { firstName: "Stella", lastName: "Star", email: "stella.twice@x.test" }, phone: "+1 555 010 2030", relationship: "friend", percent: 80, responsible: true } };
  const s1 = ok(await call("POST", "/applications", "loner", sponsor), "sponsor", 201), s2 = ok(await call("POST", "/applications", "loner", sponsor), "sponsor again", 201);
  expect(s1.id === s2.id && s1.statusToken === s2.statusToken && n(`select count(*) from application_sponsors`) === 1, "sponsored once");
});

await check("the answer got lost and applications (or the program) closed meanwhile: the same form again says it went in, a new one is told it is closed", async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const body = { schoolId: "sA", programId: "prog1", requestId: "00000000-0000-4000-a000-0000000000ca" };
  const sponsor = { ...body, sponsorship: { firstName: "Lou", lastName: "Loner", student: { firstName: "Stella", lastName: "Star", email: "stella.closed@x.test" }, phone: "+1 555 010 2030", relationship: "friend", percent: 80, responsible: true } };
  const course = { schoolId: "sA", courseIds: ["cP1"], requestId: "00000000-0000-4000-a000-0000000000cb" };
  const forms = [body, sponsor, course];
  const first = []; for (const f of forms) first.push(ok(await call("POST", "/applications", "loner", f), "sent", 201));
  try {
    for (const close of [`update schools set applications_open=false where id='${u("sA")}'`, `update programs set is_active=false where id='${u("prog1")}'`]) {
      sql(close);
      for (let i = 0; i < forms.length; i++) {
        const r = await call("POST", "/applications", "loner", forms[i]);
        expect(r.status === 201 && r.json.id === first[i].id && r.json.statusToken === first[i].statusToken && r.json.requiresPayment === first[i].requiresPayment && r.json.admissionPayment?.amountCents === first[i].admissionPayment?.amountCents, `form ${i}: ${show(r)}`);
      }
      expect((await call("POST", "/applications", "loner", { ...body, requestId: undefined })).status === 409, "a new one");
      const other = await call("POST", "/applications", "sB1", body); expect(other.status === 409 && !JSON.stringify(other.json).includes(first[0].id), "someone else " + show(other));
      sql(`update schools set applications_open=true where id='${u("sA")}'`);
    }
  } finally { sql(`update schools set applications_open=true where id='${u("sA")}'; update programs set is_active=true where id='${u("prog1")}'`); }
});

await check("an application whose saving fails halfway leaves nothing behind, and can be sent again", async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const body = { schoolId: "sA", programId: "prog1", requestId: "00000000-0000-4000-a000-0000000000ba" };
  const r = await failing(/^POST \/admission_payments/, () => call("POST", "/applications", "loner", body));
  expect(r.status >= 500 && n(`select count(*) from student_applications where applicant_id='${u("loner")}'`) === 0, "left " + show(r));
  // Stored, and only the database's answer lost.
  let done = false;
  gw.fault = (service, method, path) => { if (!done && service === "rest" && method === "POST" && /^\/?student_applications/.test(path)) { done = true; return "lose"; } return false; };
  let l; try { l = await call("POST", "/applications", "loner", body); } finally { gw.fault = null; }
  expect(done, "the fault was never met");
  if (l.status !== 201) ok(await call("POST", "/applications", "loner", body), "again", 201);
  expect(n(`select count(*) from student_applications where applicant_id='${u("loner")}'`) === 1 && n(`select count(*) from admission_payments`) === 1, "one, with what is due");
});

await check("notes and reasons that aren't text are refused plainly", async () => {
  const a = await applies();
  for (const bad of [{ notes: { a: 1 } }, { rejectionReason: ["x"] }, { waiverReason: 5, waiveFee: true }, { notes: "x".repeat(5001) }]) {
    const r = await status(a.id, "under_review", bad); expect(r.status === 400, JSON.stringify(bad).slice(0, 60) + show(r));
  }
  expect(appStatus(a.id) === "submitted", "unchanged");
  ok(await status(a.id, "under_review", { notes: null }), "empty is fine");
});

await check("two servers decide the same application at once: one decision, billed and enrolled once; an approval is never both given and refused", async () => {
  const mod2 = await import(pathToFileURL(process.env.APP_OUT || path.join(path.dirname(fileURLToPath(import.meta.url)), "../../out/app.mjs")).href + "?instance=2");
  const srv = mod2.app.listen(0); await new Promise((r) => srv.once("listening", r));
  const base2 = `http://127.0.0.1:${srv.address().port}/api`;
  try {
    const decideOn2 = async (id, s) => { const r = await fetch(`${base2}/applications/${id}/status`, { method: "PATCH", headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("adminA2")}`, "X-Forwarded-For": "10.88.3.3" }, body: JSON.stringify({ status: s }) }); return { status: r.status, text: await r.text() }; };
    for (const [one1, two2] of [["approved", "approved"], ["approved", "rejected"], ["rejected", "approved"]]) for (let k = 0; k < 3; k++) {
      const a = await applies();
      const [x, y] = await Promise.all([status(a.id, one1), decideOn2(a.id, two2)]);
      await settle(150);
      const st = appStatus(a.id), inIt = enrolled(a.id);
      expect((st === "approved") === (inIt === 1), `${one1}/${two2}: ${st}, enrolled ${inIt} ${x.status} ${y.status} ${y.text.slice(0, 200)}`);
      expect(n(`select count(*) from tuition_payments p join student_applications s on s.applicant_id=p.student_id where s.id='${a.id}' and p.amount_cents=120000`) === (st === "approved" ? 1 : 0), `${one1}/${two2}: billed`);
    }
  } finally { srv.close(); }
});

await check("deciding, waiving and reading an application: only this school's admins, whoever else they are", async () => {
  feeOn(); ok(await setRules({ applicantWhen: "application" }), "rules");
  const a = await applies(), before = JSON.stringify(appOf(a.id));
  for (const who of [null, "adminB", "tA", "s1", "p1", "sB1", "loner", "superP"]) {
    for (const [m, p, b] of [
      ["PATCH", `/applications/${a.id}/status`, { status: "approved", waiveFee: true }], ["PATCH", `/applications/${a.id}/status`, { status: "rejected" }],
      ["POST", `/applications/${a.id}/waive-fee`, {}], ["POST", `/applications/${a.id}/fee-received`, {}], ["POST", `/applications/${a.id}/admission-payment/received`, { method: "cash" }],
      ["POST", `/applications/${a.id}/admission-payment/waive`, {}], ["POST", "/bulk/applications/status", { ids: [a.id], status: "approved" }], ["GET", `/applications/${a.id}`], ["GET", `/applications/${a.id}/summary`], ["POST", `/applications/${a.id}/fee-checkout`, {}],
    ]) {
      const r = await call(m, p, who, b);
      expect(r.status >= 400 && r.status < 500 || p.includes("bulk"), `${who} ${m} ${p}: ${show(r)}`);
    }
  }
  expect(JSON.stringify(appOf(a.id)) === before && row(a.id).status === "due", "changed");
});

/** `act` with its 1st, 2nd, 3rd … database request failing: whatever it answers, doing it again must end right, and what is said to be done is done. */
const eachFailing = async (what, start, act, right, max = 70) => {
  ctx.allow500(); const wrong = []; let k = 0;
  for (; k < max; k++) {
    const x = await start(); let i = 0, hit = null;
    gw.fault = (service, m, p) => { if (service !== "rest" || i++ !== k) return false; hit = `${m} ${p.split("?")[0]}`; return "fail"; };
    let r; try { r = await act(x); } finally { gw.fault = null; }
    await settle(60);
    if (!hit) break;
    const said = r.status < 300;
    const first = said ? await right(x, r) : null;
    if (first) { wrong.push(`#${k} ${hit}: said done, but ${first}`); continue; }
    if (!said) { const again = await act(x); await settle(60); const then = again.status < 300 || again.json?.code === "already_done" ? await right(x, again) : `the second try: ${show(again).slice(0, 160)}`; if (then) wrong.push(`#${k} ${hit} (${r.status}): ${then}`); }
  }
  expect(k > 3 && k < max, `${what}: ${k} requests walked`); expect(!wrong.length, `${what}:\n   ` + wrong.join("\n   "));
};
const reqId = () => crypto.randomUUID();
const guestForm = async (extra = {}) => { const email = `walk${++who}@x.test`; return { email, body: { verificationToken: await ticket(email), firstName: "Gina", lastName: "Guest", schoolId: "sA", programId: "prog1", courseIds: ["cP1"], locale: "en", requestId: reqId(), ...extra } }; };
const storedRight = (email) => { const [a, p, c] = [n(`select count(*) from student_applications where applicant_email='${email}'`), n(`select count(*) from admission_payments p join student_applications a on a.id=p.application_id where a.applicant_email='${email}'`), n(`select count(*) from application_course_selections c join student_applications a on a.id=c.application_id where a.applicant_email='${email}'`)]; return a === 1 && p === 1 && c === 1 ? null : `${a} applications, ${p} payments, ${c} courses`; };

await check("each database request failing in turn: a guest's application is stored whole or not at all, and sending it again works", async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  await eachFailing("guest", () => guestForm(), (x) => call("POST", "/guest-applications", null, x.body, nextIp()), (x) => storedRight(x.email));
});

await check("each database request failing in turn: a sponsor's application, with the sponsor, whole or not at all", async () => {
  ok(await setRules({ applicantWhen: "application", sponsorWhen: "application" }), "rules");
  await eachFailing("sponsor", async () => { const student = `kid${++who}@x.test`; return { student, ...(await guestForm({ sponsorship: { student: { firstName: "Stella", lastName: "Star", email: student }, phone: "+1 555 010 2030", relationship: "friend", percent: 80, responsible: true } })) }; },
    (x) => call("POST", "/guest-applications", null, x.body, nextIp()),
    (x) => storedRight(x.student) ?? (n(`select count(*) from application_sponsors s join student_applications a on a.id=s.application_id where a.applicant_email='${x.student}'`) === 1 ? null : "no sponsor"));
});

await check("each database request failing in turn: accepting, taking it back, declining", async () => {
  ok(await setRules({ applicantWhen: "approval" }), "rules");
  await eachFailing("accept", () => applies(), (a) => status(a.id, "approved"), (a) => (row(a.id).accepted_at && enrolled(a.id) === 0 ? null : "not accepted"));
  const accepted = async () => { const a = await applies(); ok(await status(a.id, "approved"), "accept"); return a; };
  await eachFailing("take back", accepted, (a) => status(a.id, "under_review"), (a) => (!row(a.id).accepted_at && appStatus(a.id) === "under_review" ? null : `${appStatus(a.id)}, accepted ${row(a.id).accepted_at}`));
  await eachFailing("decline", accepted, (a) => status(a.id, "rejected"), (a) => (appStatus(a.id) === "rejected" ? null : appStatus(a.id)));
});

await check("each database request failing in turn: letting the fee go, and marking it received", async () => {
  feeOn();
  const settled = (want) => (a) => (appOf(a.id).fee_status === want ? null : appOf(a.id).fee_status);
  const twice = (r) => ([400, 409].includes(r.status) ? { ...r, status: 200 } : r); // "nothing left to waive": done by the first try
  await eachFailing("waive", () => applies(), async (a) => twice(await call("POST", `/applications/${a.id}/waive-fee`, "adminA", { reason: "Hardship" })), settled("waived"));
  await eachFailing("received", () => applies(), async (a) => twice(await call("POST", `/applications/${a.id}/fee-received`, "adminA", { reference: "Z" })), settled("paid"));
});

await check("the browser can't touch either table; before the SQL file runs everything works as before", async () => {
  for (const t of ["admission_payments", "admission_payment_settings"]) for (const r of ["anon", "authenticated"]) expect(one(`select has_table_privilege('${r}','public.${t}','select') or has_table_privilege('${r}','public.${t}','update')`) === "f", `${r} ${t}`);
  sql(`alter table admission_payments rename to ap_x; alter table admission_payment_settings rename to aps_x; notify pgrst, 'reload schema'`); await settle(1500);
  try {
    expect(ok(await call("GET", "/admissions/payment-settings", "adminA"), "read").available === false && (await setRules()).status === 503, "says so");
    const a = await applies(); ok(await status(a.id, "approved"), "approve"); expect(enrolled(a.id) === 1, "as before");
    ok(await call("GET", "/applications", "adminA"), "list"); ok(await call("GET", "/accounting/summary", "adminA"), "summary"); expect(ok(await call("GET", "/admissions/refunds", "adminA"), "refunds").refunds.length === 0, "none");
  } finally { sql(`alter table ap_x rename to admission_payments; alter table aps_x rename to admission_payment_settings; notify pgrst, 'reload schema'`); await settle(1500); }
});

fakeStripe.close();
process.exit(ctx.finish() ? 1 : 0);
