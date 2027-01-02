// The books, reconciled (Dec 2026 full sweep). Long random sequences of real actions on the REAL
// stack (apply, pay by card or Zelle, approve, decline, re-open, refund in Stripe, refund by hand,
// waive, application fees, gifts, tuition by card), and after every step:
//   what Stripe holds for the school  ==  what the P&L says came in by card
//   what came in another way          ==  what the P&L says came in by Zelle / another way
//   every deposit is either on a tuition account once, or held, or given back: never two of these
// plus one check per finding of that sweep.
//   node suites/books/run.mjs [filter]      BOOKS_SEEDS=5 BOOKS_STEPS=60 for a longer run
import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import { makeCtx } from "../../realctx.mjs";
import { gw } from "../../gateway.mjs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { seedObject as coreSeed } from "../seed-core.mjs";

const seedObject = () => {
  const s = coreSeed();
  Object.assign(s.schools[0], { applications_open: true, payment_instructions: "Pay at the office." });
  Object.assign(s.schools[1], { applications_open: true });
  s.profiles.push(
    { id: "adminA2", role: "admin", school_id: "sA", first_name: "Ann", last_name: "Second", email: "ann2@x.test" },
    { id: "appl", role: null, school_id: null, first_name: "Abe", last_name: "Applicant", email: "appl@x.test" },
    { id: "appl2", role: null, school_id: null, first_name: "Bix", last_name: "Applicant", email: "appl2@x.test" },
    { id: "boss", role: "super_admin", school_id: null, first_name: "Pat", last_name: "Platform", email: "boss@x.test" },
  );
  s.school_memberships = [
    { user_id: "adminA", school_id: "sA", role: "admin" }, { user_id: "adminA2", school_id: "sA", role: "admin" }, { user_id: "adminB", school_id: "sB", role: "admin" },
    { user_id: "tA", school_id: "sA", role: "teacher" }, { user_id: "s1", school_id: "sA", role: "student" }, { user_id: "p1", school_id: "sA", role: "parent" },
    { user_id: "sB1", school_id: "sB", role: "student" },
  ];
  s.programs = [{ id: "prog1", school_id: "sA", name: "Diploma", is_active: true }, { id: "prog2", school_id: "sA", name: "Certificate", is_active: true }, { id: "progB", school_id: "sB", name: "Beta Diploma", is_active: true }];
  s.courses.push({ id: "cP1", school_id: "sA", teacher_id: "tA", title: "Algebra", is_published: true, program_id: "prog1" }, { id: "cP2", school_id: "sA", teacher_id: "tA", title: "Bookkeeping", is_published: true, program_id: "prog2" },
    { id: "cS1", school_id: "sA", teacher_id: "tA", title: "Evening Course", is_published: true });
  s.tuition_plans = [
    { id: "tp1", school_id: "sA", program_id: "prog1", course_id: null, amount_cents: 120000, currency: "usd", allow_full_payment: true, allow_installments: false, installment_count: 1 },
    { id: "tp2", school_id: "sA", program_id: "prog2", course_id: null, amount_cents: 33333, currency: "usd", allow_full_payment: true, allow_installments: false, installment_count: 1 },
  ];
  s.registration_fees = [{ id: "rf1", school_id: "sA", program_id: null, course_id: null, amount_cents: 20000, currency: "usd" }];
  s.student_applications = []; s.application_course_selections = []; s.application_form_responses = []; s.application_email_codes = [];
  s.school_giving_settings = [{ school_id: "sA", sponsorship_enabled: true, sponsor_min_percent: 35, donations_enabled: true, donation_currency: "usd" }];
  s.application_sponsors = [];
  return s;
};

const ctx = await makeCtx({ name: "books", seedObject });
const { call, expect, ok, show, sql, A, emails, settle, base } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const n = (q) => Number(one(q));
const check = (name, fn) => ctx.check(name, async () => {
  sql(`update schools set owner_id='${u("adminA")}' where id='${u("sA")}'; update schools set owner_id='${u("adminB")}' where id='${u("sB")}';
       update profiles p set email_verified_at = now(), email_verified_address = lower(x.email) from auth.users x where x.id = p.id and p.role = 'admin'`);
  sessions.clear(); refunds.clear(); idem.clear(); disputes.clear();
  await fn();
});
let ipN = 0;
const nextIp = () => ({ "X-Forwarded-For": `10.77.${Math.floor(ipN / 200) % 200}.${(ipN++ % 200) + 1}` });
const mailTo = (to) => emails.filter((m) => m.to.toLowerCase() === to.toLowerCase());

// ── Stripe, in-process ──────────────────────────────────────────────────────
const sessions = new Map(); const refunds = new Map(); const disputes = new Map(); const idem = new Map(); let seq = 0; let refundMode = "succeeded"; let stripeDown = false; let accountGone = false;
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
      const s = { id: `cs_test_bk${seq}`, object: "checkout.session", status: "open", payment_status: "unpaid", url: `https://checkout.stripe.test/${seq}`, amount_total: lines.reduce((t, k) => t + Number(p[k]), 0), currency: p["line_items[0][price_data][currency]"],
        metadata: Object.fromEntries(Object.entries(p).filter(([k]) => /^metadata\[/.test(k)).map(([k, v]) => [k.slice(9, -1), v])), account: req.headers["stripe-account"] };
      sessions.set(s.id, s); return send(200, s);
    }
    if (url.pathname.startsWith("/v1/checkout/sessions/")) {
      if (stripeDown) return send(500, { error: { type: "api_error", message: "Something went wrong on Stripe's end" } });
      // As Stripe does: a session is only there for the account it was made on.
      const s = sessions.get(parts[4]); if (!s || s.account !== req.headers["stripe-account"]) return send(404, { error: { type: "invalid_request_error", code: "resource_missing", message: "No such checkout.session" } });
      if (parts[5] === "expire") { if (s.status !== "open") return no("not open"); s.status = "expired"; }
      return send(200, s);
    }
    if (url.pathname === "/v1/refunds" && req.method === "POST") {
      const key = req.headers["idempotency-key"]; if (key && idem.has(key)) return send(200, idem.get(key));
      if (refundMode === "refused") return no("Insufficient funds in your Stripe balance");
      const list = refunds.get(p.payment_intent) ?? []; refunds.set(p.payment_intent, list);
      const r = { id: `re_bk${seq}`, object: "refund", amount: Number(p.amount), currency: "usd", status: refundMode, payment_intent: p.payment_intent, account: req.headers["stripe-account"] };
      list.push(r); if (key) idem.set(key, r); return send(200, r);
    }
    if (url.pathname === "/v1/refunds") return send(200, { object: "list", data: refunds.get(url.searchParams.get("payment_intent")) ?? [], has_more: false, url: "/v1/refunds" });
    if (url.pathname.startsWith("/v1/disputes/")) return disputes.has(parts[3]) ? send(200, disputes.get(parts[3])) : no("no such dispute");
    if (url.pathname.startsWith("/v1/payment_intents/")) return send(200, { id: parts[3], object: "payment_intent", status: "succeeded" });
    if (url.pathname.startsWith("/v1/accounts/")) return accountGone ? send(403, { error: { type: "invalid_request_error", code: "account_invalid", message: "The provided key does not have access to this account (or it does not exist)." } }) : send(200, { id: parts[3], object: "account", charges_enabled: true, details_submitted: true, requirements: { currently_due: [] } });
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
const WHSEC = "whsec_books";
async function withStripe(fn) {
  process.env.STRIPE_SECRET_KEY = "sk_test_books"; process.env.STRIPE_WEBHOOK_SECRET = WHSEC; refundMode = "succeeded";
  sql(`update schools set stripe_connect_account_id='acct_alpha', stripe_connect_charges_enabled=true where id='${u("sA")}'; update schools set stripe_connect_account_id='acct_beta', stripe_connect_charges_enabled=true where id='${u("sB")}'`);
  try { await fn(); } finally { delete process.env.STRIPE_SECRET_KEY; delete process.env.STRIPE_WEBHOOK_SECRET; sql(`update schools set stripe_connect_account_id=null, stripe_connect_charges_enabled=false`); }
}
async function event(type, object, account = "acct_alpha", to = base) {
  const payload = JSON.stringify({ id: `evt_${++seq}`, object: "event", type, account, data: { object } });
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", WHSEC).update(`${ts}.${payload}`).digest("hex");
  const r = await fetch(`${to}/stripe/webhook`, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${ts},v1=${sig}` }, body: payload });
  await settle(150);
  return r.status;
}
const pays = (s) => Object.assign(s, { status: "complete", payment_status: "paid", payment_intent: `pi_${s.id}` });
const lastSession = () => Array.from(sessions.values()).at(-1);
/** A refund made in the school's Stripe dashboard: Stripe has it, and says so. */
async function dashboardRefund(pi, amount) {
  const r = { id: `re_dash${++seq}`, object: "refund", amount, currency: "usd", status: "succeeded", payment_intent: pi };
  refunds.set(pi, [...(refunds.get(pi) ?? []), r]);
  await event("refund.created", r);
  await event("charge.refunded", { id: `ch_${seq}`, object: "charge", payment_intent: pi, refunds: { object: "list", data: refunds.get(pi) } });
  return r;
}
/** What Stripe holds on Alpha's account: paid checkouts less refunds that went through. */
const stripeHolds = () => {
  let t = 0;
  for (const s of sessions.values()) if (s.account === "acct_alpha" && s.payment_status === "paid") t += s.amount_total - (refunds.get(s.payment_intent) ?? []).filter((r) => r.status === "succeeded").reduce((a, r) => a + r.amount, 0);
  for (const d of disputes.values()) if (["needs_response", "under_review", "lost"].includes(d.status)) t -= d.amount;
  return t;
};
/** The payer's bank disputes a payment: Stripe has it, and says so. */
async function bankDisputes(pi, amount, extra = {}) {
  const d = { id: `dp_${++seq}`, object: "dispute", amount, currency: "usd", reason: "fraudulent", status: "needs_response", payment_intent: pi, created: Math.floor(Date.now() / 1000), evidence_details: { due_by: Math.floor(Date.now() / 1000) + 7 * 86400 }, ...extra };
  disputes.set(d.id, d);
  await event("charge.dispute.created", d);
  return d;
}
const disputeIs = async (d, status, type = "charge.dispute.closed") => { d.status = status; await event(type, d); };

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
  const r = await call("POST", "/guest-applications", null, { verificationToken: await ticket(email), firstName: "Gina", lastName: `Guest${who}`, schoolId: "sA", programId: "prog1", locale: "en", ...extra }, nextIp());
  expect(r.status === 201, "applied " + show(r));
  await settle(100);
  return { ...r.json, email };
}
const sponsors = (extra = {}, more = {}) => applies({ firstName: "Grace", lastName: "Giver", ...more, sponsorship: { student: { firstName: "Stella", lastName: "Star", email: `stella${who + 1}@x.test` }, phone: "+1 555 010 2030", relationship: "friend", percent: 80, responsible: true, ...extra } });
const status = (id, s, extra = {}, by = "adminA") => call("PATCH", `/applications/${id}/status`, by, { status: s, ...extra });
/** The payer's own actions: a guest by the link they were sent, a person with an account signed in. */
const pay = (a, what, body = {}) => a.by ? call("POST", `/applications/${a.id}/admission-payment/${what}`, a.by, body) : call("POST", `/guest-applications/admission-payment/${what}`, null, { token: a.statusToken, ...body }, nextIp());
const feeCheckout = (a, confirm = false) => a.by ? call("POST", `/applications/${a.id}/fee-checkout${confirm ? "/confirm" : ""}`, a.by, {}) : call("POST", `/guest-applications/fee-checkout${confirm ? "/confirm" : ""}`, null, { token: a.statusToken }, nextIp());
const row = (id) => JSON.parse(one(`select row_to_json(p) from admission_payments p where application_id='${id}'`) || "null");
const appRow = (id) => JSON.parse(one(`select row_to_json(p) from student_applications p where id='${id}'`) || "null");
// From the day the suite began to the day it is now: a run may cross midnight.
const today = new Date().toISOString().slice(0, 10), nowDay = () => new Date().toISOString().slice(0, 10);
const summary = async () => ok(await call("GET", `/accounting/summary?from=${today}&to=${nowDay()}`, "adminA"), "summary");
const byMethod = (pl) => Object.fromEntries(pl.revenueByMethod.map((m) => [m.method, m.amountCents]));

// ── 1. Findings ─────────────────────────────────────────────────────────────
await check("an application fee paid by card and refunded in Stripe comes off the books, once, partial refunds too", () => withStripe(async () => {
  const appId = one(`insert into student_applications (school_id, applicant_id, status, kind, fee_status, fee_amount_cents, fee_currency) values ('${u("sA")}', '${u("appl")}', 'received', 'application', 'awaiting_payment', 2500, 'usd') returning id`);
  ok(await call("POST", `/applications/${appId}/fee-checkout`, "appl", {}), "checkout");
  const s = pays(lastSession()); await event("checkout.session.completed", s);
  let pl = await summary(); expect(pl.applicationFeesCents === 2500 && byMethod(pl).online === 2500, "paid " + JSON.stringify(byMethod(pl)));
  await dashboardRefund(s.payment_intent, 1000);
  pl = await summary(); expect(pl.applicationFeesCents === 1500 && byMethod(pl).online === 1500 && stripeHolds() === 1500, `after a partial refund the P&L says ${pl.applicationFeesCents}, Stripe holds ${stripeHolds()}`);
  await event("refund.created", refunds.get(s.payment_intent)[0]); await event("refund.created", refunds.get(s.payment_intent)[0], "acct_beta");
  expect((await summary()).applicationFeesCents === 1500, "a replay, or another account's event, changes nothing");
  await dashboardRefund(s.payment_intent, 1500);
  pl = await summary(); expect(pl.applicationFeesCents === 0 && !byMethod(pl).online && pl.revenueCents === 0, "all given back " + JSON.stringify(pl).slice(0, 300));
}));

await check("two applications before either is approved: once registered, the other one is not held back for the same registration fee (nor paid twice)", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const a = await call("POST", "/applications", "appl", { schoolId: "sA", programId: "prog1" }); expect(a.status === 201 && a.json.admissionPayment.amountCents === 20000, show(a));
  const b = await call("POST", "/applications", "appl", { schoolId: "sA", programId: "prog2" }); expect(b.status === 201 && b.json.admissionPayment.amountCents === 20000, show(b));
  // The second one has a card checkout open.
  ok(await call("POST", `/applications/${b.json.id}/admission-payment/checkout`, "appl", {}), "checkout"); const open = lastSession();
  ok(await call("POST", `/applications/${a.json.id}/admission-payment/received`, "adminA", { method: "zelle" }), "received");
  ok(await status(a.json.id, "approved"), "approve the first"); await settle(200);
  const p = row(b.json.id);
  expect(p.status === "waived" && /registered/i.test(p.waiver_reason) && open.status === "expired", "the second still asks for the fee: " + JSON.stringify({ s: p.status, open: open.status }));
  expect((await call("POST", `/applications/${b.json.id}/admission-payment/checkout`, "appl", {})).status === 409, "nothing to pay any more");
  ok(await status(b.json.id, "approved"), "approve the second"); await settle(200);
  const reg = JSON.parse(one(`select json_agg(json_build_object('a', amount_cents, 's', status)) from tuition_payments where student_id='${u("appl")}' and charge_kind='registration'`));
  expect(reg.length === 1 && reg[0].a === 20000, "one registration fee: " + JSON.stringify(reg));
  expect(n(`select coalesce(sum(amount_cents),0) from tuition_ledger_entries where student_id='${u("appl")}' and kind='payment'`) === 20000, "paid once");
  // Both approved and waiting for the fee ("due after approval"): paying one enrols them in both.
  ok(await setRules({ applicantWhen: "approval" }), "rules");
  const c = ok(await call("POST", "/applications", "appl2", { schoolId: "sA", programId: "prog1" }), "apply", 201);
  const d = ok(await call("POST", "/applications", "appl2", { schoolId: "sA", programId: "prog2" }), "apply", 201);
  ok(await status(c.id, "approved"), "accept"); ok(await status(d.id, "approved"), "accept");
  expect(row(c.id).status === "due" && row(d.id).status === "due" && appRow(d.id).status !== "approved", "both wait for the fee");
  const got = await Promise.race([call("POST", `/applications/${c.id}/admission-payment/received`, "adminA", { method: "other" }), new Promise((r) => setTimeout(() => r({ status: "no answer in 15 s" }), 15000))]);
  expect(got.status === 200, "received: " + show(got)); await settle(400);
  expect(appRow(c.id).status === "approved" && appRow(d.id).status === "approved" && row(d.id).status === "waived", `after paying one: ${appRow(c.id).status} / ${appRow(d.id).status} (${row(d.id).status})`);
  expect(n(`select count(*) from tuition_payments where student_id='${u("appl2")}' and charge_kind='registration'`) === 1 && n(`select count(*) from tuition_payments where student_id='${u("appl2")}' and charge_kind is distinct from 'registration'`) === 2, "one registration fee, two tuitions");
  // A guest's two applications with the same proven address: the same.
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const email = "twice@x.test";
  const mk = async (programId) => { const r = await call("POST", "/guest-applications", null, { verificationToken: await ticket(email), firstName: "Tess", lastName: "Twice", schoolId: "sA", programId, locale: "en" }, nextIp()); expect(r.status === 201, show(r)); return r.json; };
  const g1 = await mk("prog1"); const g2 = await mk("prog2");
  ok(await call("POST", `/applications/${g1.id}/admission-payment/received`, "adminA", { method: "other" }), "received");
  ok(await status(g1.id, "approved"), "approve"); await settle(200);
  expect(row(g2.id).status === "waived", "guest's second: " + row(g2.id).status);
  // A sponsor's payment is theirs: untouched. Another school's application: untouched.
  ok(await setRules({ applicantWhen: "application", sponsorWhen: "application" }), "rules");
  const sp = await sponsors({}, {}); sql(`update student_applications set applicant_email='late@x.test' where id='${sp.id}'`);
  const late = await call("POST", "/guest-applications", null, { verificationToken: await ticket("late@x.test"), firstName: "Lars", lastName: "Late", schoolId: "sA", programId: "prog1", locale: "en" }, nextIp());
  ok(await call("POST", `/applications/${late.json.id}/admission-payment/received`, "adminA", { method: "other" }), "received"); ok(await status(late.json.id, "approved"), "approve"); await settle(200);
  expect(row(sp.id).status === "due", "the sponsor's payment was changed: " + row(sp.id).status);
}));

await check("deleting a person whose application fee is in the books asks first (it used to take the money off the P&L without a word)", async () => {
  const appId = one(`insert into student_applications (school_id, applicant_id, status, kind, fee_status, fee_amount_cents, fee_currency, fee_paid_at, fee_payment_method) values ('${u("sA")}', '${u("s3")}', 'received', 'application', 'paid', 2500, 'usd', now(), 'zelle') returning id`);
  expect((await summary()).applicationFeesCents === 2500, "in the books");
  const r = await call("DELETE", "/users/s3", "adminA", {});
  expect(r.status === 409 && r.json.code === "has_payment_records" && r.json.count === 1 && (await summary()).applicationFeesCents === 2500 && n(`select count(*) from student_applications where id='${appId}'`) === 1, "deleted without asking: " + show(r));
  // Someone with no payments is deleted as before; with the confirmation, so is this one.
  ok(await call("DELETE", "/users/s2", "adminA", {}), "no payments");
  // A count that fails is not "no payments": nothing is deleted. (Only a database without the table has nothing to ask.)
  sql(`revoke select on public.student_applications from service_role`);
  let blind; try { blind = await call("DELETE", "/users/s3", "adminA", {}); } finally { sql(`grant select on public.student_applications to service_role`); }
  ctx.allow500();
  expect(blind.status === 500 && n(`select count(*) from student_applications where id='${appId}'`) === 1, "deleted without being able to count: " + show(blind));
  // The platform's console: the same question, across schools, naming them; nothing goes before the yes.
  const sa = await call("DELETE", "/super-admin/users/s3", "boss");
  expect(sa.status === 409 && sa.json.code === "has_payment_records" && sa.json.count === 1 && sa.json.schools.length === 1 && n(`select count(*) from profiles where id='${u("s3")}'`) === 1, "the console deleted without asking: " + show(sa));
  // Its other delete (DELETE /users/:id as the platform) asks too, also for someone with no school at all.
  sql(`update student_applications set applicant_id='${u("appl")}' where id='${appId}'; update profiles set role='student' where id in ('${u("appl")}', '${u("appl2")}')`);
  const nos = await call("DELETE", "/users/appl", "boss", {});
  expect(nos.status === 409 && nos.json.code === "has_payment_records", "someone with no school: " + show(nos));
  ok(await call("DELETE", "/users/appl2", "boss", {}), "no school, no payments: deleted");
  sql(`update student_applications set applicant_id='${u("s3")}' where id='${appId}'`);
  ok(await call("DELETE", "/super-admin/users/s3?confirmPayments=1", "boss"), "the console, confirmed");
  expect(n(`select count(*) from profiles where id='${u("s3")}'`) === 0, "deleted after the yes");
});

/** `change()` goes through while the answer to `read()`'s query `match` is on its way back from the database. */
async function during(match, read, change) {
  let release;
  const caught = new Promise((res, rej) => {
    gw.holdRest = { match, until: new Promise((r) => { release = r; }), caught: res };
    setTimeout(() => { gw.holdRest = null; rej(new Error("no such query: " + match)); }, 8000).unref();
  });
  const reading = read();
  try { await caught; } finally { gw.holdRest = null; }
  try { await change(); } finally { release(); }
  return reading;
}

await check("money already at Stripe that Stripe hasn't told us of: an admin's 'received by Zelle' or 'waive' records the card payment, never a second kind of payment", () => withStripe(async () => {
  sql(`insert into school_admission_settings (school_id, application_fee_enabled, application_fee_cents, application_fee_currency) values ('${u("sA")}', true, 2500, 'usd')
       on conflict (school_id) do update set application_fee_enabled = true, application_fee_cents = 2500, application_fee_currency = 'usd'`);
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const online = async () => byMethod(await summary()).online ?? 0;
  const feePaid = async (a) => { ok(await call("POST", "/guest-applications/fee-checkout", null, { token: a.statusToken }, nextIp()), "fee checkout"); return pays(lastSession()); };
  // 1. The payment that completes the admission: paid by card, the webhook is late, the admin marks cash.
  const a = await applies(); ok(await pay(a, "checkout"), "checkout"); pays(lastSession());
  const r = await call("POST", `/applications/${a.id}/admission-payment/received`, "adminA", { method: "zelle" });
  expect(r.status === 409 && r.json.code === "paid_by_card" && row(a.id).method === "stripe" && row(a.id).status === "paid", "recorded as Zelle while the card payment sits at Stripe: " + show(r) + " " + row(a.id).method);
  // 2. The application fee: the same for "received by Zelle", "waive" and "approve and waive".
  await feePaid(a);
  const z = await call("POST", `/applications/${a.id}/fee-received`, "adminA", { reference: "Z" });
  expect(z.status === 409 && z.json.code === "paid_by_card" && appRow(a.id).fee_payment_method === "stripe", "fee recorded as Zelle: " + show(z) + " " + appRow(a.id).fee_payment_method);
  const b = await applies(); await feePaid(b);
  const w = await call("POST", `/applications/${b.id}/waive-fee`, "adminA", { reason: "x" });
  expect(w.status === 409 && w.json.code === "paid_by_card" && appRow(b.id).fee_status === "paid", "fee waived while paid: " + show(w) + " " + appRow(b.id).fee_status);
  const c = await applies(); await feePaid(c); ok(await call("POST", `/applications/${c.id}/admission-payment/received`, "adminA", { method: "other" }), "deposit in cash");
  ok(await status(c.id, "approved", { waiveFee: true }), "approve and waive"); await settle(200);
  expect(appRow(c.id).fee_status === "paid" && appRow(c.id).status === "approved", "approved with the fee waived while it was paid: " + appRow(c.id).fee_status);
  expect((await online()) === stripeHolds() && stripeHolds() === 20000 + 3 * 2500, `Stripe holds ${stripeHolds()}, the P&L says ${await online()} came in by card`);
  // Stripe's own word, when it comes, changes nothing and alarms nobody.
  emails.length = 0; for (const x of sessions.values()) await event("checkout.session.completed", x);
  expect((await online()) === stripeHolds() && !emails.some((m) => /twice/i.test(m.subject)), "after the webhooks: " + emails.map((m) => m.subject).join());
  // The same when the payer also filed an "I've sent it by Zelle" report and the admin confirms it.
  ok(await call("PUT", "/accounting/zelle/settings", "adminA", { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "" }), "zelle on");
  const own = ok(await call("POST", "/applications", "appl2", { schoolId: "sA", programId: "prog2" }), "apply", 201);
  const info = ok(await call("GET", `/zelle/pay-info?applicationId=${own.id}`, "appl2"), "pay-info");
  const rep = ok(await call("POST", "/zelle/reports", "appl2", { purpose: "application_fee", applicationId: own.id, memoCode: info.memoCode, memoToken: info.memoToken }), "report", 201);
  ok(await call("POST", `/applications/${own.id}/fee-checkout`, "appl2", {}), "fee checkout"); pays(lastSession());
  const zc = await call("POST", `/accounting/zelle/reports/${rep.report.id}/confirm`, "adminA", {});
  expect(zc.status === 409 && zc.json.code === "fee_not_due" && appRow(own.id).fee_payment_method === "stripe" && one(`select status from manual_payment_reports where id='${rep.report.id}'`) === "pending", "Zelle report confirmed over a card payment: " + show(zc) + " " + appRow(own.id).fee_payment_method);
  expect((await online()) === stripeHolds(), `Stripe holds ${stripeHolds()}, the P&L says ${await online()}`);
  // With Stripe unreachable the admin's mark still works (nothing can be known).
  const d = await applies(); await feePaid(d); delete process.env.STRIPE_SECRET_KEY;
  ok(await call("POST", `/applications/${d.id}/fee-received`, "adminA", {}), "Stripe not configured: as before"); process.env.STRIPE_SECRET_KEY = "sk_test_books";
}));

await check("a fee paid at the very moment an approval 'waiting for payment' waives it stays paid (it was overwritten with 'waived' and left the books)", () => withStripe(async () => {
  sql(`insert into school_admission_settings (school_id, application_fee_enabled, application_fee_cents, application_fee_currency) values ('${u("sA")}', true, 2500, 'usd')
       on conflict (school_id) do update set application_fee_enabled = true, application_fee_cents = 2500, application_fee_currency = 'usd'`);
  ok(await setRules({ applicantWhen: "approval" }), "rules");
  const a = await applies();
  const r = await during(/admission_payments\?.*application_id=eq\./, () => status(a.id, "approved", { waiveFee: true }), async () => {
    sql(`update student_applications set fee_status='paid', fee_paid_at=now(), fee_payment_method='zelle' where id='${a.id}'`);
  });
  expect(appRow(a.id).fee_status === "paid" && (await summary()).applicationFeesCents === 2500, `the paid fee became '${appRow(a.id).fee_status}': ${show(r)}`);
}));

await check("a card payment (or a refund Stripe made) can't be voided in the ledger: the money is at Stripe, and a refund there later took it off the books twice", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "billed" }), "rules");
  const a = await applies({ programId: "prog1" }); ok(await status(a.id, "approved"), "approve"); await settle(300);
  const student = appRow(a.id).applicant_id;
  const d = JSON.parse(one(`select json_build_object('p', p.id, 'i', i.id, 'a', i.amount_cents) from tuition_payments p join tuition_installments i on i.payment_id = p.id where p.student_id='${student}' and p.charge_kind='registration' limit 1`));
  const sess = { id: `cs_test_void${++seq}`, object: "checkout.session", status: "complete", payment_status: "paid", amount_total: d.a, currency: "usd", payment_intent: `pi_void${seq}`, account: "acct_alpha", metadata: { tuition_payment_id: d.p, tuition_installment_id: d.i } };
  sessions.set(sess.id, sess); await event("checkout.session.completed", sess);
  const entry = () => one(`select id from tuition_ledger_entries where student_id='${student}' and source='stripe' and kind='payment'`);
  const online = async () => byMethod(await summary()).online ?? 0;
  expect(entry() && (await online()) === 20000, "paid by card");
  const v = await call("POST", `/accounting/ledger/${entry()}/void`, "adminA", { reason: "refunding it" });
  // Giving card money back is done in Stripe (it records itself): by hand as well would count it twice.
  const byHand = (extra) => call("POST", `/accounting/students/${student}/ledger`, "adminA", { kind: "refund", amountCents: 5000, currency: "usd", ...extra });
  const r1 = await byHand({ method: "online" }); const r2 = await byHand({ method: "cash" });
  expect(r1.status === 409 && r1.json.code === "card_refund_in_stripe" && r2.status === 409 && r2.json.code === "card_payment_refund" && (await online()) === 20000, `a refund by hand of a card payment: ${r1.status} ${r1.json?.code}, ${r2.status} ${r2.json?.code}`);
  ok(await byHand({ method: "cash", outsideStripe: true }), "given back in cash, after the question", 201);
  await dashboardRefund(sess.payment_intent, 20000);
  expect(v.status === 409 && v.json.code === "card_entry" && (await online()) === 0 && stripeHolds() === 0, `void answered ${v.status}; after the refund in Stripe the P&L says ${await online()} came in by card, Stripe holds ${stripeHolds()}`);
  // The refund Stripe made is as real as the payment.
  const refundEntry = one(`select id from tuition_ledger_entries where student_id='${student}' and source='stripe' and kind='refund'`);
  expect((await call("POST", `/accounting/ledger/${refundEntry}/void`, "adminA", { reason: "by mistake" })).status === 409, "a Stripe refund was voided");
  // What a person recorded by hand can still be voided.
  const manual = ok(await call("POST", `/accounting/students/${student}/ledger`, "adminA", { kind: "payment", amountCents: 5000, currency: "usd", method: "cash", keepCredit: true }), "manual payment", 201);
  ok(await call("POST", `/accounting/ledger/${manual.entry.id}/void`, "adminA", { reason: "typed wrong" }), "void a manual entry");
  // Money given back another way is still recorded, after the question (and without it once nothing is left at Stripe).
  const cash = ok(await call("POST", `/accounting/students/${student}/ledger`, "adminA", { kind: "payment", amountCents: 10000, currency: "usd", method: "cash", allowCredit: true }), "cash payment", 201);
  // Only a currency the school can bill in: any other text used to open a P&L of its own.
  const odd = await call("POST", `/accounting/students/${student}/ledger`, "adminA", { kind: "payment", amountCents: 5000, currency: "xof", method: "cash", allowCredit: true });
  expect(odd.status === 400 && (await summary()).currencies.every((c) => c.currency === "usd"), "a payment in a currency the school can't bill in: " + show(odd).slice(0, 200));
  const last = await byHand({ method: "cash" });
  expect(last.status === 201, "a cash refund when nothing is at Stripe any more: " + show(last).slice(0, 300));
}));

await check("a refund Stripe reports at the very moment a deposit moves to the tuition account is not lost", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "application", registrationRefundable: true }), "rules");
  const a = await applies({ programId: "prog1" }); ok(await pay(a, "checkout"), "checkout"); const sess = pays(lastSession()); await event("checkout.session.completed", sess);
  const r = { id: `re_win${++seq}`, object: "refund", amount: 7000, currency: "usd", status: "succeeded", payment_intent: sess.payment_intent };
  // The approval has claimed the deposit and not yet written it to the ledger: Stripe's word arrives exactly then.
  await during(/admission_payments\?(?=.*kept)(?!.*refunding)(?=.*applied_at=is\.null)/, () => status(a.id, "approved"), async () => { refunds.set(sess.payment_intent, [r]); await event("refund.created", r); await event("charge.refunded", { id: `ch_${seq}`, object: "charge", payment_intent: sess.payment_intent, refunds: { object: "list", data: [r] } }); });
  await settle(400);
  const online = byMethod(await summary()).online ?? 0;
  expect(appRow(a.id).status === "approved" && online === 13000 && stripeHolds() === 13000, `Stripe holds ${stripeHolds()}, the P&L says ${online} came in by card`);
}));

await check("a second checkout is not opened beside one Stripe can't be asked about; a session on an account the school no longer has doesn't block", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const a = await applies(); ok(await pay(a, "checkout"), "checkout"); const first = lastSession();
  stripeDown = true; let again; try { again = await pay(a, "checkout"); } finally { stripeDown = false; }
  const mine = Array.from(sessions.values()).indexOf(first);
  const open = () => Array.from(sessions.values()).slice(mine).filter((x) => x.status === "open");
  expect(again.status === 409 && again.json.code === "payment_processing" && open().length === 1 && row(a.id).stripe_session_id === first.id, `with Stripe not answering: ${show(again).slice(0, 200)}, ${open().length} open checkouts`);
  // Stripe answers again: the old one is closed and a new one opened, as always.
  ok(await pay(a, "checkout"), "checkout again"); expect(open().length === 1 && first.status === "expired", "one open checkout");
  // The school's account was replaced (support did it): the old session isn't there to ask about, and that is an answer.
  sql(`update schools set stripe_connect_account_id='acct_alpha2' where id='${u("sA")}'`);
  const moved = await pay(a, "checkout");
  expect(moved.status === 200 && lastSession().account === "acct_alpha2", "after a new account: " + show(moved).slice(0, 200));
}));

await check("a Zelle payment marked confirmed whose ledger entry was never written goes back to waiting (and one whose link was lost is linked again), by the scheduled jobs", () => withStripe(async () => {
  process.env.CRON_SECRET = "books-cron";
  const cron = () => call("POST", "/internal/run-scheduled", null, {}, { "X-Cron-Secret": "books-cron" });
  ok(await setRules({ applicantWhen: "billed" }), "rules");
  const a = ok(await call("POST", "/applications", "appl", { schoolId: "sA", programId: "prog2" }), "apply", 201); ok(await status(a.id, "approved"), "approve"); await settle(300);
  ok(await call("PUT", "/accounting/zelle/settings", "adminA", { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "" }), "zelle on");
  const info = ok(await call("GET", "/zelle/pay-info", "appl"), "pay-info");
  const rep = ok(await call("POST", "/zelle/reports", "appl", { purpose: "tuition", memoCode: info.memoCode, memoToken: info.memoToken, option: "custom", amountCents: 10000 }), "report", 201).report;
  const state = () => JSON.parse(one(`select json_build_object('s', status, 'l', ledger_entry_id) from manual_payment_reports where id='${rep.id}'`));
  const inBooks = () => n(`select coalesce(sum(amount_cents),0) from tuition_ledger_entries where student_id='${u("appl")}' and method='zelle' and kind='payment' and voided_at is null`);
  // What a server that stopped between the claim and the ledger entry leaves behind.
  sql(`update manual_payment_reports set status='confirmed', reviewed_by='${u("adminA")}', reviewed_at=now() - interval '1 minute', received_amount_cents=10000, received_on=current_date where id='${rep.id}'`);
  ok(await cron(), "cron"); expect(state().s === "confirmed", "a confirmation still running is left alone");
  sql(`update manual_payment_reports set reviewed_at=now() - interval '20 minutes' where id='${rep.id}'`);
  emails.length = 0; ok(await cron(), "cron"); ok(await cron(), "cron again"); await settle(200);
  expect(state().s === "pending" && inBooks() === 0, "still says confirmed with nothing in the books: " + JSON.stringify(state()));
  expect(n(`select count(*) from notifications where user_id='${u("adminA")}' and metadata->>'reportId'='${rep.id}' and title like 'Confirm this Zelle payment again%'`) === 1, "the admins are told once");
  ok(await call("POST", `/accounting/zelle/reports/${rep.id}/confirm`, "adminA", {}), "confirm"); expect(inBooks() === 10000 && state().l, "confirmed for real");
  // The entry was written but its link wasn't: linked again, never counted twice or sent back.
  const entry = state().l; sql(`update manual_payment_reports set ledger_entry_id=null, reviewed_at=now() - interval '20 minutes' where id='${rep.id}'`);
  ok(await cron(), "cron"); expect(state().s === "confirmed" && state().l === entry && inBooks() === 10000, "the link: " + JSON.stringify(state()));
}));

await check("Stripe switches a school's card payments off, or the school disconnects the platform: the pay pages stop offering cards and the admins are told once", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const a = await applies(); const told = () => n(`select count(*) from notifications where user_id='${u("adminA")}' and type='stripe_account_off'`);
  const acct = (over) => ({ id: "acct_alpha", object: "account", charges_enabled: true, details_submitted: true, requirements: { currently_due: [] }, ...over });
  const on = () => one(`select stripe_connect_charges_enabled || '/' || stripe_connect_status from schools where id='${u("sA")}'`);
  sql(`update schools set stripe_connect_status='connected', stripe_connect_details_submitted=true where id in ('${u("sA")}', '${u("sB")}')`);
  await event("account.updated", acct({ charges_enabled: false, requirements: { currently_due: ["external_account"] } })); await event("account.updated", acct({ charges_enabled: false, requirements: { currently_due: ["external_account"] } }));
  await settle(200);
  expect(on() === "false/restricted" && told() === 1 && one(`select stripe_connect_charges_enabled from schools where id='${u("sB")}'`) === "t", `after Stripe switched it off: ${on()}, told ${told()} time(s)`);
  const off = await pay(a, "checkout"); expect(off.status >= 400 && off.json.code === "card_unavailable", "a card checkout was still offered: " + show(off).slice(0, 200));
  await event("account.updated", acct({})); expect(on() === "true/connected", "back on: " + on());
  ok(await pay(a, "checkout"), "checkout works again");
  // The school removed this platform from its Stripe account.
  await event("account.application.deauthorized", { id: "ca_platform", object: "application" }); await settle(200);
  expect(on() === "false/restricted" && told() === 2, `after a disconnect: ${on()}, told ${told()}`);
  // Opening the payment settings when Stripe no longer lets us see the account: restricted, not the "connected" it remembered.
  sql(`update schools set stripe_connect_charges_enabled=true, stripe_connect_status='connected' where id='${u("sA")}'`);
  accountGone = true; let st; try { st = await call("GET", "/schools/sA/stripe/status", "adminA"); } finally { accountGone = false; }
  expect(st.status === 200 && st.json.chargesEnabled === false && on() === "false/restricted", "the settings page: " + show(st));
  // Another school's admin can't see or flip it; an event from another account changes only that account's school.
  expect((await call("GET", "/schools/sA/stripe/status", "adminB")).status === 403, "another school's admin");
}));

await check("across a year end: a deposit paid on 31 December and approved in January stays in December's books; each year's P&L adds up to what Stripe holds", () => withStripe(async () => {
  ok(await setRules({ applicantWhen: "application", registrationRefundable: true }), "rules");
  const a = await applies({ programId: "prog1" }); ok(await pay(a, "checkout"), "checkout"); const sess = pays(lastSession()); await event("checkout.session.completed", sess);
  const y = new Date().getUTCFullYear(); const last = `${y - 1}-12-31`;
  sql(`update admission_payments set paid_at='${last}T23:30:00Z' where application_id='${a.id}'`);
  const year = async (from, to) => { const r = ok(await call("GET", `/accounting/summary?from=${from}&to=${to}`, "adminA"), "P&L"); return r.currencies.find((c) => c.currency === "usd")?.revenueCents ?? 0; };
  expect((await year(`${y - 1}-01-01`, last)) === 20000 && (await year(`${y}-01-01`, today)) === 0, "held: last year's");
  ok(await status(a.id, "approved"), "approve"); await settle(300);
  expect((await year(`${y - 1}-01-01`, last)) === 20000 && (await year(`${y}-01-01`, today)) === 0, `approved in the new year: last year ${await year(`${y - 1}-01-01`, last)}, this year ${await year(`${y}-01-01`, today)}`);
  expect((await year(last, last)) === 20000 && (await year(`${y}-01-01`, `${y}-01-01`)) === 0, "the last day of the year is in it, the first day of the next isn't");
  // A refund this year of last year's payment is this year's: last year's closed figure doesn't move.
  await dashboardRefund(sess.payment_intent, 5000); await settle(200);
  const both = (await year(`${y - 1}-01-01`, last)) + (await year(`${y}-01-01`, today));
  expect(both === stripeHolds() && (await year(`${y - 1}-01-01`, last)) === 20000, `the two years add up to ${both}, Stripe holds ${stripeHolds()}; last year ${await year(`${y - 1}-01-01`, last)}`);
}));

// The app runs as several instances; the turn-taking locks are per instance. Instance 2 is a second copy in this process.
const mod2 = await import(pathToFileURL(process.env.APP_OUT || path.join(path.dirname(fileURLToPath(import.meta.url)), "../../out/app.mjs")).href + "?instance=2");
const server2 = mod2.app.listen(0);
const base2 = `http://127.0.0.1:${server2.address().port}/api`;

const tuitionByCard = async (student = "s1", cents = 40000) => {
  const [pay1, inst] = sql(`with p as (insert into tuition_payments (school_id, student_id, amount_cents, currency, payment_method, status) values ('${u("sA")}', '${u(student)}', ${cents}, 'usd', 'full', 'pending') returning id), i as (insert into tuition_installments (payment_id, installment_number, amount_cents, due_date, status) select id, 1, ${cents}, current_date, 'pending' from p returning id, payment_id) select payment_id, id from i`).trim().split("|");
  const s = { id: `cs_test_tu${++seq}`, object: "checkout.session", status: "complete", payment_status: "paid", amount_total: cents, currency: "usd", account: "acct_alpha", payment_intent: `pi_tu${seq}`, metadata: { tuition_payment_id: pay1, tuition_installment_id: inst } };
  sessions.set(s.id, s); await event("checkout.session.completed", s);
  return { pi: s.payment_intent, inst };
};
const agrees = async (what) => { const pl = await summary(); expect((byMethod(pl).online ?? 0) === stripeHolds(), `${what}: the P&L says ${byMethod(pl).online ?? 0} by card, Stripe holds ${stripeHolds()}`); };
const owes = async (student) => ok(await call("GET", `/accounting/students/${student}/statement`, "adminA"), "statement").statement.totals.find((x) => x.currency === "usd").outstandingCents;
const listed = async (d, by = "adminA") => ok(await call("GET", "/accounting/disputes", by), "disputes").disputes.find((x) => x.reference === d.id);

await check("a tuition payment disputed with the bank: off the books at once, owed again, the admins told why and until when; back when the school wins", () => withStripe(async () => {
  const { pi, inst } = await tuitionByCard(); await agrees("paid"); expect(await owes("s1") === 0, "paid in full");
  const mails = emails.length;
  const d = await bankDisputes(pi, 40000);
  await agrees("disputed"); expect(await owes("s1") === 40000 && one(`select status from tuition_installments where id='${inst}'`) !== "paid", "owed again: " + (await owes("s1")));
  const it = await listed(d);
  expect(it && it.reason === "fraudulent" && it.moneyTaken && it.amountCents === 40000 && it.respondBy && it.canSuspend && !it.suspended && it.studentId === "s1", "listed: " + JSON.stringify(it));
  const note = JSON.parse(one(`select coalesce(json_agg(json_build_object('u', user_id, 'b', body)), '[]') from notifications where type='payment_dispute_opened'`));
  expect(note.length === 2 && note.every((x) => /fraud/.test(x.b) && /\$400/.test(x.b) && /Answer in Stripe by/.test(x.b) && !/\{\{|disputes\./.test(x.b)), "both admins, with the reason and the date: " + JSON.stringify(note));
  expect(emails.length > mails, "and by e-mail");
  // Told twice, late, by another account, through two servers: one entry, one notice.
  await Promise.all([event("charge.dispute.funds_withdrawn", d), event("charge.dispute.updated", d), event("charge.dispute.created", d, "acct_beta")]);
  expect(n(`select count(*) from tuition_ledger_entries where reference='${d.id}'`) === 1 && n(`select count(*) from notifications where type='payment_dispute_opened'`) === 2 && n(`select count(*) from payment_disputes`) === 1, "recorded once");
  await agrees("replayed");
  // Nobody can take the entry out by hand.
  const hand = await call("POST", `/accounting/ledger/${one(`select id from tuition_ledger_entries where reference='${d.id}'`)}/void`, "adminA", { reason: "by hand" });
  expect(hand.status === 409 && hand.json.code === "card_entry", "a dispute's entry was voided by hand: " + show(hand));
  await disputeIs(d, "won"); await agrees("won"); expect(await owes("s1") === 0 && (await listed(d)).closedAt, "paid again");
  // An event from before the win arrives after it: Stripe's word now is what counts.
  await event("charge.dispute.created", { ...d, status: "needs_response" }); await agrees("late event"); expect(await owes("s1") === 0, "a late event undid the win");
  await disputeIs(d, "lost"); await agrees("lost after all"); expect(await owes("s1") === 40000, "owed");
}));

await check("a question from the bank takes nothing; a dispute of part of a payment takes that part; an unknown payment is left alone", () => withStripe(async () => {
  const { pi } = await tuitionByCard();
  const q = await bankDisputes(pi, 40000, { status: "warning_needs_response", reason: "general" });
  await agrees("question"); expect(await owes("s1") === 0 && !(await listed(q)).moneyTaken && n(`select count(*) from notifications where type='payment_dispute_question'`) === 2, "a question took money or told nobody");
  await disputeIs(q, "warning_closed"); await agrees("closed");
  await bankDisputes(pi, 15000, { reason: "duplicate" }); await agrees("part"); expect(await owes("s1") === 15000, "part");
  const x = await bankDisputes("pi_somebody_elses", 999); disputes.delete(x.id);
  expect(n(`select count(*) from payment_disputes where stripe_payment_intent_id='pi_somebody_elses'`) === 0, "a payment not made here was recorded");
}));

await check("disputes of the other card payments: an application fee, a gift, a deposit before and after enrolment, and one waived and then won", () => withStripe(async () => {
  const appId = one(`insert into student_applications (school_id, applicant_id, status, kind, fee_status, fee_amount_cents, fee_currency) values ('${u("sA")}', '${u("appl")}', 'received', 'application', 'awaiting_payment', 2500, 'usd') returning id`);
  ok(await call("POST", `/applications/${appId}/fee-checkout`, "appl", {}), "checkout");
  const fee = pays(lastSession()); await event("checkout.session.completed", fee); await agrees("fee");
  const d1 = await bankDisputes(fee.payment_intent, 2500); await agrees("fee disputed"); expect((await listed(d1)).kind === "application_fee" && !(await listed(d1)).canSuspend, "an applicant isn't a member to suspend");
  await disputeIs(d1, "won"); await agrees("fee won");
  sql(`insert into donations (reference, school_id, donor_name, donor_email, amount_cents, currency, method, status, received_at, stripe_payment_intent_id) values ('GIFT-1', '${u("sA")}', 'Dora Donor', 'dora@x.test', 5000, 'usd', 'card', 'received', now(), 'pi_gift')`);
  sessions.set("gift", { account: "acct_alpha", payment_status: "paid", payment_intent: "pi_gift", amount_total: 5000 }); await agrees("gift");
  const d2 = await bankDisputes("pi_gift", 5000); await agrees("gift disputed"); expect((await listed(d2)).personName === "Dora Donor", "named");
  await disputeIs(d2, "won"); await agrees("gift won");
  // A deposit: disputed before the decision, then won, then enrolled, then disputed again.
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const dep = async () => { const a = await applies(); ok(await pay(a, "checkout"), "checkout"); const s = pays(lastSession()); await event("checkout.session.completed", s); return { a, pi: s.payment_intent }; };
  const one1 = await dep(); await agrees("deposit");
  const d3 = await bankDisputes(one1.pi, 20000); await agrees("deposit disputed");
  expect((await status(one1.a.id, "approved")).status === 409, "approved on money the bank took back");
  await disputeIs(d3, "won"); await agrees("deposit won"); ok(await status(one1.a.id, "approved"), "approve"); await settle(300); await agrees("enrolled");
  const d4 = await bankDisputes(one1.pi, 20000); await agrees("disputed after enrolment"); expect((await listed(d4)).kind === "tuition" && (await listed(d4)).canSuspend, "now a student's: " + JSON.stringify(await listed(d4)));
  // Part disputed, enrolled meanwhile: the dispute follows the deposit to the tuition account.
  const two = await dep(); const d5 = await bankDisputes(two.pi, 5000); await agrees("part"); ok(await status(two.a.id, "approved"), "approve"); await settle(300); await agrees("part, enrolled"); await disputeIs(d5, "won"); await agrees("part won");
  // Let in without it, and then the school wins.
  const three = await dep(); const d6 = await bankDisputes(three.pi, 20000); ok(await call("POST", `/applications/${three.a.id}/admission-payment/waive`, "adminA", { reason: "sorting it out" }), "waive"); ok(await status(three.a.id, "approved"), "approve"); await settle(300); await agrees("waived");
  await disputeIs(d6, "won"); await settle(300); await agrees("won after a waiver");
  // Declined while the bank has the money: nothing is refunded a second time.
  const four = await dep(); await bankDisputes(four.pi, 20000); ok(await status(four.a.id, "rejected"), "decline"); await settle(300); expect(!(refunds.get(four.pi) ?? []).length, "refunded money the bank had already taken"); await agrees("declined");
}));

// ── Stripe's word about a refund or a dispute, with the database failing at each request ──
// Each case: arrange() makes the payment (no faults) and returns what Stripe
// then says, as [type, object] events. The books after it must be the same
// whether the database failed at any one request (Stripe is answered 500 and
// says it again) or not, and nobody is told twice.
// Every request takes half an hour: each case tries every third one, starting
// at another than the case before it. BOOKS_ALL=1 tries them all (do that
// after changing lib/stripeRefunds, stripeDisputes, tuitionLedger or notifications).
const EVERY = process.env.BOOKS_ALL ? 1 : 3;
const stripeOn = () => sql(`update schools set stripe_connect_account_id='acct_alpha', stripe_connect_charges_enabled=true, owner_id='${u("adminA")}' where id='${u("sA")}';
  update profiles p set email_verified_at = now(), email_verified_address = lower(x.email) from auth.users x where x.id = p.id and p.role = 'admin'`);
const feeByCard = async () => {
  const appId = one(`insert into student_applications (school_id, applicant_id, status, kind, fee_status, fee_amount_cents, fee_currency) values ('${u("sA")}', '${u("appl")}', 'received', 'application', 'awaiting_payment', 2500, 'usd') returning id`);
  ok(await call("POST", `/applications/${appId}/fee-checkout`, "appl", {}), "checkout");
  const s = pays(lastSession()); await event("checkout.session.completed", s);
  return s.payment_intent;
};
const giftByCard = () => {
  sql(`insert into donations (reference, school_id, donor_name, donor_email, amount_cents, currency, method, status, received_at, stripe_payment_intent_id) values ('GIFT-1', '${u("sA")}', 'Dora Donor', 'dora@x.test', 5000, 'usd', 'card', 'received', now(), 'pi_gift')`);
  sessions.set("gift", { account: "acct_alpha", payment_status: "paid", payment_intent: "pi_gift", amount_total: 5000 });
  return "pi_gift";
};
const depositByCard = async () => {
  ok(await setRules({ applicantWhen: "application" }), "rules");
  const a = await applies(); ok(await pay(a, "checkout"), "checkout");
  const s = pays(lastSession()); await event("checkout.session.completed", s);
  return s.payment_intent;
};
const refundSaid = (pi, amount) => {
  const r = { id: `re_dash${++seq}`, object: "refund", amount, currency: "usd", status: "succeeded", payment_intent: pi };
  refunds.set(pi, [...(refunds.get(pi) ?? []), r]);
  return [["refund.created", r]];
};
const disputeSaid = (pi, amount) => {
  const d = { id: `dp_${++seq}`, object: "dispute", amount, currency: "usd", reason: "fraudulent", status: "needs_response", payment_intent: pi, created: Math.floor(Date.now() / 1000), evidence_details: { due_by: Math.floor(Date.now() / 1000) + 7 * 86400 } };
  disputes.set(d.id, d);
  return [["charge.dispute.created", d]];
};
const closedSaid = async (pi, amount, how) => { const d = await bankDisputes(pi, amount); d.status = how; return [["charge.dispute.closed", d]]; };
const stripeSays = {
  "tuition refunded in part": async () => refundSaid((await tuitionByCard()).pi, 15000),
  "an application fee refunded": async () => refundSaid(await feeByCard(), 2500),
  "a gift refunded": async () => refundSaid(giftByCard(), 5000),
  "a deposit refunded": async () => refundSaid(await depositByCard(), 20000),
  "tuition disputed": async () => disputeSaid((await tuitionByCard()).pi, 40000),
  "an application fee disputed": async () => disputeSaid(await feeByCard(), 2500),
  "a gift disputed": async () => disputeSaid(giftByCard(), 5000),
  "a deposit disputed": async () => disputeSaid(await depositByCard(), 20000),
  "a tuition dispute won": async () => closedSaid((await tuitionByCard()).pi, 40000, "won"),
  "a tuition dispute lost": async () => closedSaid((await tuitionByCard()).pi, 40000, "lost"),
  "a gift's dispute won": async () => closedSaid(giftByCard(), 5000, "won"),
};
/** The money as the school sees it, without ids or times. */
const moneyNow = () => one(`select json_build_object(
  'ledger', (select coalesce(json_agg(json_build_array(kind, amount_cents, method, voided_at is not null) order by kind, amount_cents, method, voided_at is not null), '[]') from tuition_ledger_entries),
  'installments', (select coalesce(json_agg(json_build_array(status, amount_cents) order by status, amount_cents), '[]') from tuition_installments),
  'bills', (select coalesce(json_agg(json_build_array(status, amount_cents) order by status, amount_cents), '[]') from tuition_payments),
  'disputes', (select coalesce(json_agg(json_build_array(kind, status, amount_cents, regexp_replace(person_name, '[0-9]+', ''), student_id is not null, closed_at is not null) order by kind, status), '[]') from payment_disputes),
  'gifts', (select coalesce(json_agg(json_build_array(status, amount_cents, refunded_cents) order by status), '[]') from donations),
  'fees', (select coalesce(json_agg(json_build_array(status, fee_status, fee_amount_cents, fee_refunded_cents) order by status, fee_status), '[]') from student_applications),
  'deposits', (select coalesce(json_agg(json_build_array(status, registration_cents, refund_cents) order by status), '[]') from admission_payments),
  'told', (select coalesce(json_agg(json_build_array(type, c) order by type), '[]') from (select type, count(*) c from notifications where type like 'payment_dispute%' or type like '%refund%' group by type) t))::text`);
for (const [nth, [what, arrange]] of Object.entries(stripeSays).entries()) {
  await check(`${what}, with the database failing at any one request or gone from any request on: Stripe is asked to say it again, and the books end the same, nobody told twice`, async () => {
    ctx.allow500();
    process.env.STRIPE_SECRET_KEY = "sk_test_books"; process.env.STRIPE_WEBHOOK_SECRET = WHSEC; refundMode = "succeeded";
    const fresh = async () => { gw.failRest = null; ctx.seed(); sessions.clear(); refunds.clear(); idem.clear(); disputes.clear(); stripeOn(); const said = await arrange(); await settle(200); return said; };
    const say = async (said) => { let worst = 200; for (const [type, object] of said) worst = Math.max(worst, await event(type, object)); await settle(250); return worst; };
    const wrong = [];
    try {
      let said = await fresh();
      const before = moneyNow();
      let count = 0;
      gw.failRest = () => { count++; return false; };
      expect((await say(said)) === 200, "without a fault");
      gw.failRest = null;
      const steps = count, clean = moneyNow();
      expect(steps > 2 && clean !== before, `Stripe's word changed nothing (${steps} requests): ${clean}`);
      await agrees("without a fault");
      for (const mode of ["blip", "down"]) {
        for (let k = 1 + (nth % EVERY); k <= steps; k += EVERY) {
          said = await fresh();
          let i = 0, hit = "";
          gw.failRest = (m, p) => { i++; const f = mode === "blip" ? i === k : i >= k; if (f && !hit) hit = `${m} ${p.split("?")[0]}`; return f; };
          const first = await say(said);
          gw.failRest = null;
          if (!hit) continue;
          const after = moneyNow();
          if (first === 200 && after !== clean) { wrong.push(`${mode} at ${k} (${hit}): answered 200, so Stripe won't say it again, but the books are ${after}`); continue; }
          if (first === 200) continue;
          if (first !== 500) wrong.push(`${mode} at ${k} (${hit}): answered ${first}`);
          const again = await say(said);
          const end = moneyNow();
          if (again !== 200 || end !== clean) wrong.push(`${mode} at ${k} (${hit}): first ${first}, said again ${again}: ${end}`);
        }
      }
      if (wrong.length) wrong.push(`right is: ${clean}`);
    } finally { gw.failRest = null; delete process.env.STRIPE_SECRET_KEY; delete process.env.STRIPE_WEBHOOK_SECRET; }
    expect(!wrong.length, `${wrong.length - 1} wrong:\n    ` + wrong.slice(0, 14).join("\n    "));
  });
}

await check("suspending the student: closed out of this school only, by this school's admins only, until lifted", () => withStripe(async () => {
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("s1")}', '${u("sB")}', 'student') on conflict do nothing`);
  const { pi } = await tuitionByCard(); const d = await bankDisputes(pi, 40000); const id = (await listed(d)).id;
  expect((await call("GET", "/dashboard/student", "s1")).status !== 403, "open before");
  for (const by of ["s1", "p1", "tA", "adminB"]) { const r = await call("POST", `/accounting/disputes/${id}/suspend`, by, {}); expect(r.status === 403 || r.status === 404, `${by} could suspend: ${show(r)}`); }
  expect((await call("GET", "/accounting/disputes", "tA")).status === 403 && !(await listed(d, "adminB")), "others see the dispute");
  ok(await call("POST", `/accounting/disputes/${id}/suspend`, "adminA", { note: "until the bank answers" }), "suspend"); ok(await call("POST", `/accounting/disputes/${id}/suspend`, "adminA2", {}), "twice is fine");
  const shut = await call("GET", "/courses", "s1");
  expect(shut.status === 403 && shut.json.code === "member_suspended" && !/bank/.test(JSON.stringify(shut.json)), "still in: " + show(shut));
  expect((await call("POST", "/messages", "s1", { to_user_id: u("tA"), subject: "a", body: "b" })).status === 403, "could still write");
  // Straight from the browser to the database: closed as well.
  const asS1 = (q) => sql(`begin; set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${u("s1")}","role":"authenticated"}', true); ${q}; commit`).trim().split("\n").filter((l) => !/^(BEGIN|SET|COMMIT|\{.*)$/.test(l)).join("");
  expect(asS1("select coalesce(public.current_user_role(), 'none')") === "none" && asS1("select coalesce(public.current_user_school_id()::text, 'none')") === "none", "the database still lets them read");
  // The other school stays open, and they can go there and not come back.
  const mine = ok(await call("GET", "/me/schools", "s1"), "schools").schools;
  expect(mine.find((x) => x.schoolId === "sA").suspended && !mine.find((x) => x.schoolId === "sB").suspended, "their schools " + JSON.stringify(mine));
  ok(await call("POST", "/me/active-school", "s1", { schoolId: "sB" }), "to the other school"); expect((await call("GET", "/courses", "s1")).status === 200, "the other school is closed too");
  const back = await call("POST", "/me/active-school", "s1", { schoolId: "sA" }); expect(back.status === 403 && back.json.code === "member_suspended", "came back in: " + show(back));
  expect((await call("GET", "/users?role=student", "adminA")).json.find((x) => x.id === "s1").suspendedHere === true, "not shown in Users");
  // Lifting: this school's admins only.
  for (const by of ["s1", "tA"]) expect((await call("POST", "/users/s1/lift-suspension", by, {})).status === 403, by + " lifted it");
  await call("POST", "/users/s1/lift-suspension", "adminB", {}); expect(n(`select count(*) from school_member_suspensions`) === 1, "another school's admin lifted it");
  ok(await call("POST", "/users/s1/lift-suspension", "adminA", {}), "lift"); ok(await call("POST", "/me/active-school", "s1", { schoolId: "sA" }), "back"); expect((await call("GET", "/courses", "s1")).status === 200, "open again");
  expect(n(`select count(*) from platform_audit_log where action in ('user.suspended_in_school', 'user.suspension_lifted')`) >= 2, "in the activity log");
  // Leaving the school ends it; the dispute stays, with their name.
  ok(await call("POST", `/accounting/disputes/${id}/suspend`, "adminA", {}), "again"); ok(await call("DELETE", "/users/s1", "adminA", { confirmPayments: true }), "remove from the school");
  expect(n(`select count(*) from school_member_suspensions`) === 0 && (await listed(d)).personName && !(await listed(d)).canSuspend, "after leaving");
}));

await check("two instances: Stripe's word through one, the payer's return and the admin's decision through the other, all at once: one payment, one enrolment, one refund", () => withStripe(async () => {
  for (let round = 0; round < 6; round++) {
    ok(await setRules({ applicantWhen: round % 2 ? "approval" : "application", registrationRefundable: true }), "rules");
    const a = await applies({ programId: "prog1" });
    if (round % 2) ok(await status(a.id, "approved"), "approve first");
    ok(await pay(a, "checkout"), "checkout"); const sess = pays(lastSession());
    // Paid: both instances hear it twice, the payer's page asks, and the admin approves, at the same moment.
    await Promise.all([event("checkout.session.completed", sess), event("checkout.session.completed", sess, "acct_alpha", base2), event("checkout.session.async_payment_succeeded", sess, "acct_alpha", base2), pay(a, "confirm"), status(a.id, "approved"), status(a.id, "approved", {}, "adminA2")]);
    await settle(400);
    const student = appRow(a.id).applicant_id;
    expect(appRow(a.id).status === "approved" && student, `round ${round}: not approved: ${appRow(a.id).status} / ${row(a.id).status}`);
    const led = () => JSON.parse(one(`select coalesce(json_agg(json_build_object('k', kind, 'a', amount_cents, 'v', voided_at is not null)), '[]') from tuition_ledger_entries where student_id='${student}'`));
    expect(led().filter((e) => e.k === "payment").length === 1 && led()[0].a === 20000, `round ${round}: on the tuition account: ${JSON.stringify(led())}`);
    expect(n(`select count(*) from tuition_payments where student_id='${student}' and charge_kind='registration'`) === 1 && n(`select count(*) from school_memberships where user_id='${student}' and school_id='${u("sA")}'`) === 1, `round ${round}: enrolled or billed twice`);
    // Given back in Stripe: both instances hear of it at once, more than once.
    const r = { id: `re_two${++seq}`, object: "refund", amount: 7000, currency: "usd", status: "succeeded", payment_intent: sess.payment_intent };
    refunds.set(sess.payment_intent, [r]);
    await Promise.all([event("refund.created", r), event("refund.created", r, "acct_alpha", base2), event("refund.updated", r, "acct_alpha", base2), event("charge.refunded", { id: `ch_${seq}`, object: "charge", payment_intent: sess.payment_intent, refunds: { object: "list", data: [r] } })]);
    await settle(300);
    expect(led().filter((e) => e.k === "refund" && !e.v).reduce((t, e) => t + e.a, 0) === 7000, `round ${round}: the refund on the account: ${JSON.stringify(led())}`);
    expect((byMethod(await summary()).online ?? 0) === stripeHolds(), `round ${round}: Stripe holds ${stripeHolds()}, the P&L says ${byMethod(await summary()).online}`);
  }
}));

// ── 2. Long random sequences: the books must agree after every step ─────────
function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const SEEDS = (process.env.BOOKS_SEED ? [Number(process.env.BOOKS_SEED)] : Array.from({ length: Number(process.env.BOOKS_SEEDS ?? 3) }, (_, i) => Number(process.env.BOOKS_FROM ?? 1101) + i));
const STEPS = Number(process.env.BOOKS_STEPS ?? 45);

for (const seed of SEEDS) await check(`random sequence ${seed}: Stripe, cash, deposits, the ledger, statements and the P&L agree after each of ${STEPS} steps`, () => withStripe(async () => {
  const R = rng(seed); const pick = (xs) => xs[Math.floor(R() * xs.length)]; const chance = (p) => R() < p;
  sql(`insert into school_admission_settings (school_id, application_fee_enabled, application_fee_cents, application_fee_currency) values ('${u("sA")}', true, 2500, 'usd')
       on conflict (school_id) do update set application_fee_enabled = true, application_fee_cents = 2500, application_fee_currency = 'usd'`);
  const apps = []; const log = []; let cash = 0; const held = [];
  // A stand-alone course people enrol in and pay for on the spot; gifts promised by Zelle or another way.
  ok(await call("POST", "/tuition-plans", "adminA", { courseId: "cS1", amountCents: 45000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "course price", 201);
  ok(await call("PUT", "/tuition/registration-fee", "adminA", { scope: "course", id: "cS1", amountCents: 0, currency: "usd" }), "no fee on the course");
  ok(await call("PUT", "/accounting/zelle/settings", "adminA", { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "" }), "zelle on");
  sql(`update school_giving_settings set donation_instructions = 'Bring it to the office' where school_id='${u("sA")}'`);
  const enrols = []; const gifts = []; let enrolN = 0;
  const enrolRow = (id) => JSON.parse(one(`select json_build_object('s', status, 'f', fee_status, 'm', fee_payment_method, 'pi', fee_stripe_payment_intent_id, 'who', applicant_id) from student_applications where id='${id}'`));
  const courseOpen = (yes) => sql(`update courses set program_id=${yes ? "null" : `'${u("prog1")}'`} where id='${u("cS1")}'`);
  const heldCents = () => held.reduce((t, x) => t + x.amount_total, 0);
  /** An application this action can do something with (now and then any, to try things in the wrong order). */
  const suited = (name) => {
    if (chance(0.15)) return pick(apps);
    const st = new Map(JSON.parse(one(`select coalesce(json_agg(json_build_array(a.id, json_build_object('s', a.status, 'f', a.fee_status, 'p', p.status, 'acc', p.accepted_at is not null, 'when', p.due_when))), '[]') from student_applications a left join admission_payments p on p.application_id = a.id where a.school_id='${u("sA")}'`)));
    const fits = { fee: (x) => x.f === "awaiting_payment", feeZelle: (x) => x.f === "awaiting_payment", terms: (x) => x.p === "due", card: (x) => x.p === "due" && x.s !== "rejected" && (x.when === "application" || x.acc), cash: (x) => x.p === "due" && x.s !== "rejected" && (x.when === "application" || x.acc),
      approve: (x) => x.s !== "approved" && x.s !== "rejected", reject: (x) => x.s !== "approved" && x.s !== "rejected", reopen: (x) => x.s === "rejected", waive: (x) => x.p === "due" || x.p === "refunded" }[name];
    return pick(apps.filter((a) => st.has(a.id) && (!fits || fits(st.get(a.id))))) ?? null;
  };
  const approveFlags = { sponsorConfirmed: true, existingAccountConfirmed: true, transferStudent: true };
  const livePi = () => Array.from(sessions.values()).filter((x) => x.payment_status === "paid" && x.account === "acct_alpha" && !held.includes(x)).map((x) => ({ pi: x.payment_intent, left: x.amount_total - (refunds.get(x.payment_intent) ?? []).filter((r) => r.status === "succeeded").reduce((t, r) => t + r.amount, 0) })).filter((x) => x.left > 0);

  const actions = {
    async apply() {
      const sponsor = chance(0.4);
      const feeToo = chance(0.7); const when = () => pick(["application", "application", "approval", "approval", "billed"]);
      sql(`update school_admission_settings set application_fee_enabled = ${chance(0.4)} where school_id='${u("sA")}'`);
      ok(await setRules({ applicantWhen: when(), sponsorWhen: when(), sponsorRegistration: feeToo, sponsorTuition: !feeToo || chance(0.6), registrationRefundable: chance(0.5) }), "rules");
      // Now and then someone with an account (new to the school, or a student of it already) applies, perhaps a second time.
      if (!sponsor && chance(0.35)) {
        const by = pick(["appl", "appl2", "s1", "s2"]);
        const r = await call("POST", "/applications", by, { schoolId: "sA", programId: pick(["prog1", "prog2"]) });
        if (r.status !== 201) return `${by} applies: ${r.status} ${r.json?.code ?? r.json?.error}`;
        apps.push({ ...r.json, by }); return `${by} ${r.json.id.slice(0, 4)} owes ${r.json.admissionPayment?.amountCents ?? 0} (${r.json.admissionPayment?.when ?? "-"}), fee ${r.json.requiresPayment}`;
      }
      const a = sponsor ? await sponsors({ percent: pick([35, 50, 80, 100]) }, { programId: pick(["prog1", "prog2"]) }) : await applies({ programId: pick(["prog1", "prog2"]) });
      apps.push(a); return `${sponsor ? "sponsor" : "applicant"} ${a.id.slice(0, 4)} owes ${a.admissionPayment?.amountCents ?? 0} (${a.admissionPayment?.when ?? "-"}), fee ${a.requiresPayment}`;
    },
    async fee(a) {
      const r = await feeCheckout(a); if (r.status !== 200) return `fee checkout ${r.status}`;
      const sess = pays(lastSession()); if (chance(0.7)) await event("checkout.session.completed", sess); if (chance(0.5)) await feeCheckout(a, true);
      if (appRow(a.id).fee_status !== "paid") await event("checkout.session.completed", sess);
      return "fee paid by card";
    },
    async feeZelle(a) { const r = await call("POST", `/applications/${a.id}/fee-received`, "adminA", { method: "zelle", reference: "Z" }); if (r.status === 200) cash += 2500; return `fee received ${r.status}`; },
    async terms(a) { return `terms ${(await pay(a, "terms")).status}`; },
    async card(a) {
      const r = await pay(a, "checkout"); if (r.status !== 200) return `checkout ${r.status} ${r.json?.code}`;
      const sess = pays(lastSession()); const how = R();
      // Stripe's word arrives later (after a decision, perhaps): until then Stripe holds money the books can't know of.
      if (how < 0.25) { held.push(sess); return `paid ${sess.amount_total} by card, Stripe hasn't said so yet`; }
      if (how < 0.5) await Promise.all([event("checkout.session.completed", sess), pay(a, "confirm")]); else if (how < 0.75) await event("checkout.session.completed", sess); else { await pay(a, "confirm"); await event("checkout.session.completed", sess); }
      await settle(250); return `paid ${sess.amount_total} by card`;
    },
    async stripeSpeaks() { const sess = held.splice(Math.floor(R() * held.length), 1)[0]; if (!sess) return "nothing held"; await event(pick(["checkout.session.completed", "checkout.session.async_payment_succeeded"]), sess); await settle(300); return `Stripe says ${sess.amount_total} was paid`; },
    async refundSettles() {
      const open = Array.from(refunds.values()).flat().filter((r) => r.status === "pending"); const r = pick(open); if (!r) return "no pending refund";
      r.status = chance(0.6) ? "succeeded" : "failed"; await event(r.status === "failed" ? "refund.failed" : "refund.updated", r); await settle(150); return `refund ${r.amount} ${r.status}`;
    },
    async cash(a) { const before = row(a.id); const r = await call("POST", `/applications/${a.id}/admission-payment/received`, pick(["adminA", "adminA2"]), { method: pick(["zelle", "other"]) }); if (r.status === 200) cash += before.registration_cents + before.tuition_cents; return `received ${r.status}`; },
    async approve(a) { const r = await status(a.id, "approved", { ...approveFlags, ...(chance(0.25) ? { waivePayment: true } : {}), ...(chance(0.3) ? { waiveFee: true } : {}) }); await settle(250); return `approve ${r.status} ${r.json?.code ?? r.json?.status}`; },
    async reject(a) { refundMode = pick(["succeeded", "succeeded", "pending", "refused"]); const r = await status(a.id, "rejected", { rejectionReason: "No" }); await settle(250); refundMode = "succeeded"; return `reject ${r.status} ${r.json?.code ?? ""}`; },
    async reopen(a) { const r = await status(a.id, "under_review"); return `reopen ${r.status}`; },
    async waive(a) { const r = await call("POST", `/applications/${a.id}/admission-payment/waive`, "adminA", { reason: "x" }); await settle(200); return `waive ${r.status}`; },
    async refundInStripe() { const x = pick(livePi()); if (!x) return "nothing to refund"; const amount = chance(0.4) ? x.left : Math.max(1, Math.floor(x.left * R())); await dashboardRefund(x.pi, amount); await settle(150); return `Stripe refund ${amount} of ${x.pi}`; },
    async refundSent() {
      const list = ok(await call("GET", "/admissions/refunds", "adminA"), "refunds").refunds; const it = pick(list); if (!it) return "no refunds owed";
      if (it.method === "stripe") { const r = await call("POST", `/admissions/refunds/${it.id}/retry`, "adminA", {}); await settle(150); return `retry ${r.status}`; }
      const r = await call("POST", `/admissions/refunds/${it.id}/sent`, "adminA", { reference: "back" }); if (r.status === 200) cash -= it.owedCents; return `sent ${r.status} ${it.owedCents}`;
    },
    async tuition() {
      const due = JSON.parse(one(`select coalesce(json_agg(json_build_object('p', p.id, 'i', i.id, 'a', i.amount_cents)), '[]') from tuition_payments p join tuition_installments i on i.payment_id = p.id where p.school_id='${u("sA")}' and i.status <> 'paid' and p.status <> 'paid'`));
      const d = pick(due); if (!d) return "no tuition due";
      const sess = { id: `cs_test_tu${++seq}`, object: "checkout.session", status: "complete", payment_status: "paid", amount_total: d.a, currency: "usd", payment_intent: `pi_tu${seq}`, account: "acct_alpha", metadata: { tuition_payment_id: d.p, tuition_installment_id: d.i } };
      sessions.set(sess.id, sess); await event("checkout.session.completed", sess); if (chance(0.3)) await event("checkout.session.completed", sess); return `tuition ${d.a} by card`;
    },
    async gift() {
      const r = await call("POST", "/schools/sA/donations", null, { name: "Dana Donor", email: "dana@x.test", amountCents: pick([500, 2599, 10000]), method: "card", locale: "en" }, nextIp()); if (r.status !== 201) return `gift ${r.status}`;
      const sess = pays(lastSession()); await event("checkout.session.completed", sess); return `gift ${sess.amount_total}`;
    },
  };
  Object.assign(actions, {
    // Someone enrols in the stand-alone course and pays; now and then the course closes while they are paying.
    async enrol() {
      const email = `eve${seed}n${++enrolN}@x.test`; const ip = nextIp();
      ok(await call("POST", "/guest-applications/send-code", null, { email, purpose: "enroll", courseId: "cS1" }, ip), "send code");
      const code = mailTo(email).map((m) => /\b(\d{6})\b/.exec(m.subject)?.[1]).filter(Boolean).at(-1);
      const tk = ok(await call("POST", "/guest-applications/verify-code", null, { email, code }, ip), "verify").verificationToken;
      const r = await call("POST", "/guest-enrollments", null, { verificationToken: tk, firstName: "Eve", lastName: `Ning${enrolN}`, courseId: "cS1", locale: "en" }, nextIp());
      if (r.status !== 201) return `enrol ${r.status} ${r.json?.code}`;
      const e = { id: u(r.json.id), token: r.json.statusToken }; enrols.push(e);
      const closes = chance(0.3); const how = pick(["card", "card", "zelle", "later"]);
      if (how === "later") return "asked to enrol, not paid";
      if (how === "card") {
        const c = await call("POST", "/guest-applications/fee-checkout", null, { token: e.token }, nextIp()); if (c.status !== 200) return `enrol checkout ${c.status}`;
        const sess = pays(lastSession()); if (closes) courseOpen(false);
        try { await event("checkout.session.completed", sess); if (chance(0.3)) await event("checkout.session.completed", sess); await settle(250); } finally { courseOpen(true); }
        return `enrolment paid by card${closes ? " while the course was closed" : ""}: ${enrolRow(e.id).s}`;
      }
      if (closes) courseOpen(false);
      try { const z = await call("POST", `/applications/${e.id}/fee-received`, "adminA", { method: "zelle", reference: "ZE" }); if (enrolRow(e.id).f === "paid" && enrolRow(e.id).m === "zelle") cash += 45000; await settle(250); return `enrolment paid by Zelle ${z.status}${closes ? " while the course was closed" : ""}: ${enrolRow(e.id).s}`; } finally { courseOpen(true); }
    },
    // A request that is still open (paid and stuck, or never paid): the admin enrols them, or declines and gives the money back.
    async enrolDecide() {
      const open = enrols.filter((e) => !["approved", "rejected"].includes(enrolRow(e.id).s)); const e = pick(open); if (!e) return "no open enrolment";
      const before = enrolRow(e.id);
      if (chance(0.6)) { const r = await status(e.id, "approved", chance(0.5) ? { waiveFee: true } : {}); await settle(250); return `enrol ${e.id.slice(0, 4)} (${before.f}): ${r.status} ${r.json?.code ?? r.json?.status}`; }
      const r = await status(e.id, "rejected", { rejectionReason: "Full" }); await settle(150);
      // Declined: money that came by Zelle goes back outside the app; a card payment when it is refunded in Stripe.
      if (r.status === 200 && before.f === "paid" && before.m === "zelle") cash -= 45000;
      if (r.status === 200 && before.pi && chance(0.7)) { await dashboardRefund(before.pi, 45000); await settle(150); }
      return `decline ${e.id.slice(0, 4)} (${before.f}): ${r.status}`;
    },
    async sponsorEdit() {
      const list = JSON.parse(one(`select coalesce(json_agg(application_id), '[]') from application_sponsors where school_id='${u("sA")}'`)); const id = pick(list); if (!id) return "no sponsorship";
      const r = chance(0.3) ? await call("POST", `/giving/sponsorships/${id}/end`, "adminA", {}) : await call("PATCH", `/giving/sponsorships/${id}`, "adminA", { percent: pick([35, 50, 65, 80, 100]) });
      await settle(150); return `sponsorship ${id.slice(0, 4)}: ${r.status} ${r.json?.code ?? r.json?.percent ?? ""}`;
    },
    async giftPromised() {
      const method = pick(["zelle", "other"]); const amountCents = pick([1000, 3333, 25000]);
      const r = await call("POST", "/schools/sA/donations", null, { name: "Paula Promise", email: "paula@x.test", amountCents, method, locale: "en" }, nextIp()); if (r.status !== 201) return `promised gift ${r.status} ${r.json?.code}`;
      gifts.push(one(`select id from donations where reference='${r.json.reference}'`)); return `gift of ${amountCents} promised by ${method}`;
    },
    async giftDecide() {
      const id = pick(gifts); if (!id) return "no promised gift";
      const was = JSON.parse(one(`select json_build_object('s', status, 'a', amount_cents) from donations where id='${id}'`));
      const to = pick(["received", "received", "cancelled", "pending"]); const other = to === "received" && chance(0.3) ? { amountCents: pick([500, 4000]) } : {};
      const r = await call("PATCH", `/giving/donations/${id}`, pick(["adminA", "adminA2"]), { status: to, ...other });
      const now = JSON.parse(one(`select json_build_object('s', status, 'a', amount_cents) from donations where id='${id}'`));
      cash += (now.s === "received" ? now.a : 0) - (was.s === "received" ? was.a : 0);
      return `gift ${was.s} -> ${to}: ${r.status}`;
    },
  });
  const weights = [["enrol", 3], ["enrolDecide", 3], ["sponsorEdit", 2], ["giftPromised", 2], ["giftDecide", 3], ["apply", 5], ["fee", 3], ["feeZelle", 1], ["terms", 3], ["card", 6], ["cash", 3], ["approve", 6], ["reject", 3], ["reopen", 2], ["waive", 1], ["refundInStripe", 4], ["refundSent", 3], ["tuition", 3], ["gift", 1], ["stripeSpeaks", 4], ["refundSettles", 3]];
  const bag = weights.flatMap(([k, w]) => Array(w).fill(k));

  async function agree(step) {
    await settle(120);
    // What the app has learned of by asking Stripe itself (an admin's action does) is no longer unknown to it.
    for (const x of [...held]) if (n(`select count(*) from admission_payments where stripe_payment_intent_id='${x.payment_intent}' and status <> 'due'`)) held.splice(held.indexOf(x), 1);
    const pl = await summary(); const m = byMethod(pl); const where = `seed ${seed} step ${step}\n   ` + log.slice(process.env.BOOKS_LOG ? 0 : -12).join("\n   ");
    expect((m.online ?? 0) === stripeHolds() - heldCents(), `Stripe holds ${stripeHolds() - heldCents()} (that it has told us of) but the P&L says ${m.online ?? 0} came in by card. ${where}`);
    expect((m.zelle ?? 0) + (m.other ?? 0) === cash, `cash in hand ${cash} but the P&L says ${(m.zelle ?? 0) + (m.other ?? 0)}. ${where}`);
    expect(pl.revenueCents === Object.values(m).reduce((t, x) => t + x, 0) && pl.revenueCents === pl.tuitionRevenueCents + pl.applicationFeesCents + pl.admissionDepositsCents + pl.donationsCents, `P&L parts don't add up ${JSON.stringify(pl).slice(0, 300)}. ${where}`);
    // The payments export is the tuition part of the P&L, line by line.
    const csv = (await call("GET", `/accounting/export/payments?from=${today}&to=${nowDay()}`, "adminA")).text.split("\n").slice(1).map((l) => l.split(","));
    const csvNet = csv.filter((c) => c[11] === "active" && (c[4] === "payment" || c[4] === "refund")).reduce((t, c) => t + Math.round(Number(c[10]) * 100), 0);
    expect(csvNet === pl.tuitionRevenueCents, `the export adds up to ${csvNet}, the P&L's tuition to ${pl.tuitionRevenueCents}. ${where}`);
    // Every deposit: on a tuition account once, or held / given back; never both.
    const bad = JSON.parse(one(`select coalesce(json_agg(json_build_object('id', p.id, 'status', p.status, 'applied', p.applied_at, 'n', x.n)), '[]') from admission_payments p
      left join lateral (select count(*) n from tuition_ledger_entries l where l.kind = 'payment' and l.school_id = p.school_id and ((p.method = 'stripe' and l.reference = p.stripe_payment_intent_id) or (p.method <> 'stripe' and l.note in ('Paid to complete the admission', 'Paid by the sponsor, ' || p.payer_name) and l.student_id = (select applicant_id from student_applications a where a.id = p.application_id)))) x on true
      where (p.applied_at is not null and (p.status <> 'paid' or x.n <> 1)) or (p.applied_at is null and p.method = 'stripe' and x.n <> 0) or p.refunded_cents > p.registration_cents + p.tuition_cents`));
    expect(bad.length === 0, `a deposit is both held and on a tuition account (or neither): ${JSON.stringify(bad)}. ${where}`);
    // Approved without the money on the account, or enrolled twice.
    const lost = JSON.parse(one(`select coalesce(json_agg(json_build_object('app', a.id, 'pay', p.status)), '[]') from student_applications a join admission_payments p on p.application_id = a.id where a.status = 'approved' and ((p.status = 'paid' and p.applied_at is null) or p.status in ('due', 'refunding', 'refund_owed'))`));
    expect(lost.length === 0, `approved, but its payment is ${JSON.stringify(lost)}. ${where}`);
    // Each student's statement against the ledger.
    const students = JSON.parse(one(`select coalesce(json_agg(distinct student_id), '[]') from tuition_payments where school_id='${u("sA")}'`));
    for (const id of students) {
      const st = ok(await call("GET", `/accounting/students/${id}/statement`, "adminA"), "statement"); const t = st.statement.totals.find((x) => x.currency === "usd") ?? { billedCents: 0, outstandingCents: 0, creditCents: 0, discountCents: 0 };
      const net = n(`select coalesce(sum(case when kind = 'refund' then -abs(amount_cents) else amount_cents end), 0) from tuition_ledger_entries where student_id='${id}' and school_id='${u("sA")}' and kind in ('payment', 'refund') and voided_at is null`);
      const billed = n(`select coalesce(sum(amount_cents), 0) from tuition_payments where student_id='${id}' and school_id='${u("sA")}'`);
      expect(t.billedCents === billed && t.outstandingCents - t.creditCents === billed - (t.discountCents ?? 0) - net, `statement of ${id}: ${JSON.stringify(t)} but billed ${billed}, net paid ${net}. ${where}`);
    }
  }

  for (let step = 1; step <= STEPS; step++) {
    let name = apps.length < 2 ? "apply" : pick(bag); let a = actions[name].length ? suited(name) : null;
    if (actions[name].length && !a) { name = "apply"; a = null; }
    const said = await actions[name](a); log.push(`${step}. ${name}${a && actions[name].length ? " " + a.id.slice(0, 4) : ""}: ${said}`);
    await agree(step);
  }
  // Everything Stripe still had to say arrives: the books end exactly on what Stripe holds.
  while (held.length) { log.push("end: " + (await actions.stripeSpeaks())); await agree("end"); }
  if (process.env.BOOKS_LOG) console.log(log.join("\n"));
}));

await check("a day that doesn't exist (30 February) never gives empty books: the usual period is shown", async () => {
  const good = ok(await call("GET", "/accounting/summary", "adminA"), "summary");
  const bad = ok(await call("GET", "/accounting/summary?from=2026-02-30&to=2026-02-31", "adminA"), "impossible days");
  expect(!/2026-02-3/.test(JSON.stringify(bad)) && JSON.stringify(bad) === JSON.stringify(good), "answered for days that don't exist: " + JSON.stringify(bad).slice(0, 300));
  expect((await call("GET", "/admin/activity?range=day&date=2026-02-30", "adminA")).status === 400, "activity for 30 February");
});

server2.close(); fakeStripe.close();
process.exit(ctx.finish() ? 1 : 0);
