// Enrolling in a STAND-ALONE course from the school's public page
// (standalone-enrollment.sql, lib/standaloneEnrollment.ts): the public list,
// the three ways to pay (free / one price / enrollment fee + the rest), guests
// (email code -> enrolled, account made) and account holders, card (the real
// Stripe SDK against a local stand-in that keeps session state, signed
// webhooks) and Zelle ("Mark Zelle payment received"), declines, races
// (double clicks, two tabs, webhook + admin at once), code limits, other
// schools' admins, the awkward accounts (CLAUDE.md rule 2), what a student
// who enrolled this way can see, the money bugs fixed alongside, and the
// admissions emails to every admin and the owner.
//   node suites/standalone/run.mjs [filter]
import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import { makeCtx } from "../../realctx.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";
import { tokenFor, fromDb } from "../../harness.mjs";
import { gw } from "../../gateway.mjs";

function seedObject() {
  const S = coreSeed();
  S.schools[0].applications_open = true;
  S.schools[1].applications_open = false;
  S.profiles.push(
    // The owner of Alpha (also one of its admins) and a second admin who is working in Beta right now.
    { id: "owner", role: "admin", school_id: "sA", first_name: "Olive", last_name: "Owner", email: "owner@x.test", locale: "fr" },
    { id: "adminA2", role: "teacher", school_id: "sB", first_name: "Abe", last_name: "Away", email: "admina2@x.test", locale: "es" },
    // Awkward accounts: several roles across two schools, a parent of a child elsewhere, a platform supervisor, a role with no school.
    { id: "mm", role: "teacher", school_id: "sB", first_name: "Max", last_name: "Multi", email: "mm@x.test" },
    { id: "pX", role: "parent", school_id: "sB", first_name: "Paz", last_name: "Elsewhere", email: "px@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "orph", role: "teacher", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
    { id: "boss", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "boss@x.test" },
  );
  S.school_memberships = [
    { user_id: "owner", school_id: "sA", role: "admin" }, { user_id: "adminA", school_id: "sA", role: "admin" },
    { user_id: "adminA2", school_id: "sA", role: "admin" }, { user_id: "adminA2", school_id: "sB", role: "teacher" },
    { user_id: "adminB", school_id: "sB", role: "admin" }, { user_id: "tA", school_id: "sA", role: "teacher" },
    { user_id: "s1", school_id: "sA", role: "student" }, { user_id: "s3", school_id: "sA", role: "student" },
    { user_id: "sB1", school_id: "sB", role: "student" }, { user_id: "p1", school_id: "sA", role: "parent" },
    { user_id: "mm", school_id: "sB", role: "teacher" }, { user_id: "mm", school_id: "sA", role: "student" },
    { user_id: "pX", school_id: "sB", role: "parent" },
  ];
  S.programs = [{ id: "pA", school_id: "sA", name: "Diploma" }];
  S.courses.push(
    { id: "cFree", school_id: "sA", teacher_id: "tA", title: "Free Course", is_published: true },
    { id: "cPrice", school_id: "sA", teacher_id: "tA", title: "Priced Course", is_published: true },
    { id: "cFeeFlex", school_id: "sA", teacher_id: "tA", title: "Fee Flex Course", is_published: true },
    { id: "cFeeFixed", school_id: "sA", teacher_id: "tA", title: "Fee Fixed Course", is_published: true },
    { id: "cDraftS", school_id: "sA", teacher_id: "tA", title: "Draft Standalone", is_published: false },
    { id: "cProg1", school_id: "sA", teacher_id: "tA", title: "Program One", is_published: true, program_id: "pA" },
    { id: "cProg2", school_id: "sA", teacher_id: "tA", title: "Program Two", is_published: true, program_id: "pA" },
    { id: "cBS", school_id: "sB", teacher_id: "tB", title: "Beta Standalone", is_published: true },
  );
  S.tuition_plans = [{ id: "tpProg", school_id: "sA", program_id: "pA", course_id: null, amount_cents: 300000, currency: "usd", allow_full_payment: true, allow_installments: false, installment_count: 1 }];
  S.parent_student_links.push({ id: "lX", parent_id: "pX", student_id: "s1" });
  S.student_applications = []; S.application_course_selections = []; S.application_email_codes = [];
  return S;
}

const ctx = await makeCtx({
  name: "standalone",
  seedObject,
  afterSeed: () => {
    // The schools' admins confirmed their email: payout changes wait for it (lib/emailGate.ts, suites/ownership-transfer).
    ctx.sql(`update profiles p set email_verified_at = now(), email_verified_address = lower(u.email) from auth.users u where u.id = p.id and p.role = 'admin'`);
    // Alpha's owner (set after the profiles exist).
    ctx.sql(`update schools set owner_id = '${ctx.A.toU.get("owner")}' where id = '${ctx.A.toU.get("sA")}'`);
    // adminA sets the Zelle recipient in these checks: the owner allowed them payment details (lib/ownerPowers.ts).
    ctx.sql(`insert into school_owner_power_grants (school_id, user_id, power) values ('${ctx.A.toU.get("sA")}', '${ctx.A.toU.get("adminA")}', 'payouts') on conflict do nothing`);
    ctx.sql(`insert into platform_supervisor_permissions (user_id, permissions) values ('${ctx.A.toU.get("sup")}', array['schools.toggle_active']) on conflict (user_id) do update set permissions = excluded.permissions;`);
    seenOverpay.clear();
  },
});
const { call, check, expect, ok, show, sql, A, emails, settle } = ctx;
const seenOverpay = new Set();
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const n = (q) => Number(one(q));
const rowOf = (q) => fromDb(JSON.parse(one(q) || "null"));
const AWKWARD = ["mm", "pX", "sup", "orph"];

// ── pricing, as the course creator sets it (POST /tuition-plans + PUT /tuition/registration-fee) ──
async function price(course, { mode, priceCents = 0, feeCents = 0, installments = "none", count = 3, payBy = null }, who = "adminA") {
  if (mode === "free") {
    // A plan of 0 (or none) and an explicit 0 fee (the school default doesn't apply).
    ok(await call("PUT", "/tuition/registration-fee", who, { scope: "course", id: course, amountCents: 0, currency: "usd" }), "fee 0");
    const has = n(`select count(*) from tuition_plans where course_id='${u(course)}'`);
    if (has) ok(await call("POST", "/tuition-plans", who, { courseId: course, amountCents: 0, currency: "usd", allowFullPayment: true, allowInstallments: false }), "plan 0", 201);
    return;
  }
  const plan = mode === "price"
    ? { courseId: course, amountCents: priceCents, currency: "usd", allowFullPayment: true, allowInstallments: false }
    : installments === "flexible"
      ? { courseId: course, amountCents: priceCents, currency: "usd", allowFullPayment: true, allowInstallments: true, installmentMode: "flexible", balanceDueDate: payBy }
      : { courseId: course, amountCents: priceCents, currency: "usd", allowFullPayment: false, allowInstallments: true, installmentMode: "fixed", installmentCount: count };
  ok(await call("POST", "/tuition-plans", who, plan), "plan", 201);
  ok(await call("PUT", "/tuition/registration-fee", who, { scope: "course", id: course, amountCents: mode === "fee" ? feeCents : 0, currency: "usd" }), "fee");
}

// ── email codes ─────────────────────────────────────────────────────────────
const codeMails = (to) => emails.filter((m) => m.to === to && /\b\d{6}\b/.test(m.subject ?? ""));
const lastCode = (to) => { const m = codeMails(to).at(-1); return m ? (m.subject.match(/\b(\d{6})\b/) || [])[1] : null; };
const sendCode = (email, courseId, extra = {}) => call("POST", "/guest-applications/send-code", null, { email, purpose: "enroll", courseId, ...extra });
async function ticket(email, courseId) {
  ok(await sendCode(email, courseId), "send code " + email);
  const code = lastCode(email);
  expect(code, "code mail for " + email);
  return ok(await call("POST", "/guest-applications/verify-code", null, { email, code }), "verify").verificationToken;
}
const guestEnroll = async (email, courseId, extra = {}) => {
  const tk = await ticket(email, courseId);
  return call("POST", "/guest-enrollments", null, { verificationToken: tk, firstName: "Gina", lastName: "Guest", courseId, locale: "en", ...extra });
};
const authUser = (email) => one(`select id from auth.users where lower(email)=lower('${email}')`);
const enrolments = (student) => one(`select coalesce(string_agg(c.title || ':' || e.status, ',' order by c.title), '') from course_enrollments e join courses c on c.id = e.course_id where e.student_id = '${student}'`);
const appRow = (id) => rowOf(`select row_to_json(a) from student_applications a where id='${u(id)}'`);
const charges = (student) => JSON.parse(one(`select coalesce(json_agg(json_build_object('kind', charge_kind, 'amount', amount_cents, 'method', payment_method, 'count', installment_count, 'course', course_id) order by charge_kind, amount_cents), '[]') from tuition_payments where student_id='${student}'`));
const ledger = (student) => JSON.parse(one(`select coalesce(json_agg(json_build_object('amount', amount_cents, 'kind', kind, 'method', method, 'source', source, 'ref', reference, 'payment', payment_id) order by recorded_at), '[]') from tuition_ledger_entries where student_id='${student}'`));
const statementOf = async (studentAlias) => ok(await call("GET", `/accounting/students/${studentAlias}/statement`, "adminA"), "statement");
const usd = (st) => st.statement.totals.find((x) => x.currency === "usd") ?? { outstandingCents: 0, paidCents: 0, creditCents: 0, billedCents: 0 };
const zelleOn = async () => ok(await call("PUT", "/accounting/zelle/settings", "adminA", { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "" }), "zelle on");

// ── Stripe, in-process: api.stripe.com -> a local stand-in that keeps sessions ──
const sessions = new Map();
const stripeCalls = [];
let seq = 0;
const fakeStripe = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const params = Object.fromEntries(new URLSearchParams(body));
    const account = req.headers["stripe-account"];
    stripeCalls.push({ method: req.method, path: req.url, account, params });
    const reply = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Request-Id": `req_${++seq}` }); res.end(JSON.stringify(obj)); };
    let m;
    if (req.method === "POST" && req.url === "/v1/checkout/sessions") {
      const id = `cs_test_${++seq}`;
      const metadata = {};
      for (const [k, v] of Object.entries(params)) { const mm = k.match(/^metadata\[(.+)\]$/); if (mm) metadata[mm[1]] = v; }
      const s = { id, object: "checkout.session", status: "open", payment_status: "unpaid", url: `https://checkout.stripe.test/${id}`, account,
        amount_total: Number(params["line_items[0][price_data][unit_amount]"]), currency: params["line_items[0][price_data][currency]"], metadata, payment_intent: null };
      sessions.set(id, s);
      return reply(200, s);
    }
    if ((m = req.url.match(/^\/v1\/checkout\/sessions\/([^/?]+)\/expire/)) && req.method === "POST") {
      const s = sessions.get(m[1]);
      if (!s || s.status !== "open") return reply(400, { error: { type: "invalid_request_error", message: "Only Checkout Sessions with a status of open can be expired." } });
      s.status = "expired";
      return reply(200, s);
    }
    if ((m = req.url.match(/^\/v1\/checkout\/sessions\/([^/?]+)/)) && req.method === "GET") {
      const s = sessions.get(m[1]);
      return s ? reply(200, s) : reply(404, { error: { type: "invalid_request_error", message: "No such checkout.session" } });
    }
    if ((m = req.url.match(/^\/v1\/disputes\/([^/?]+)/)) && stripeDisputes.has(m[1])) return reply(200, stripeDisputes.get(m[1]));
    if ((m = req.url.match(/^\/v1\/refunds\?(.*)/)) && req.method === "GET") return reply(200, { object: "list", data: stripeRefunds.get(new URLSearchParams(m[1]).get("payment_intent")) ?? [], has_more: false, url: "/v1/refunds" });
    return reply(200, { id: `obj_${++seq}`, object: "unknown" });
  });
});
await new Promise((r) => fakeStripe.listen(0, "127.0.0.1", r));
const fakePort = fakeStripe.address().port;
const realHttpsRequest = https.request;
https.request = function (opts, ...rest) {
  if (opts && typeof opts === "object" && !(opts instanceof URL) && opts.host === "api.stripe.com") {
    const req = http.request({ host: "127.0.0.1", port: fakePort, path: opts.path, method: opts.method, headers: opts.headers }, ...rest);
    req.once("socket", (sock) => (sock.connecting ? sock.once("connect", () => sock.emit("secureConnect")) : setImmediate(() => sock.emit("secureConnect"))));
    return req;
  }
  return realHttpsRequest.call(this, opts, ...rest);
};
const stripeRefunds = new Map();
const stripeDisputes = new Map();
const WHSEC = "whsec_realstack_standalone";
function stripeOn() {
  process.env.STRIPE_SECRET_KEY = "sk_test_realstack";
  process.env.STRIPE_WEBHOOK_SECRET = WHSEC;
  sql(`update schools set stripe_connect_account_id = 'acct_alpha', stripe_connect_charges_enabled = true where id = '${u("sA")}';
       update schools set stripe_connect_account_id = 'acct_beta', stripe_connect_charges_enabled = true where id = '${u("sB")}'`);
}
function stripeOff() { delete process.env.STRIPE_SECRET_KEY; delete process.env.STRIPE_WEBHOOK_SECRET; }
async function sendEvent(session, account = session.account ?? "acct_alpha") {
  const event = { id: `evt_${++seq}`, object: "event", type: "checkout.session.completed", account, data: { object: session } };
  const payload = JSON.stringify(event);
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", WHSEC).update(`${ts}.${payload}`).digest("hex");
  const r = await fetch(`${ctx.base}/stripe/webhook`, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${ts},v1=${sig}` }, body: payload });
  await settle(200);
  return { status: r.status, text: await r.text() };
}
/** The payer completes a session on Stripe's page (only an open one can be paid), then Stripe sends the webhook. */
async function pay(sessionId, { force = false } = {}) {
  const s = sessions.get(sessionId);
  expect(s, "no such session " + sessionId);
  if (s.status !== "open" && !force) return { paid: false, status: s.status };
  Object.assign(s, { status: "complete", payment_status: "paid", payment_intent: `pi_${sessionId}` });
  const w = await sendEvent({ ...s });
  return { paid: true, webhook: w, pi: s.payment_intent };
}
const lastSession = () => [...sessions.values()].at(-1);

// ── 1. The public list ───────────────────────────────────────────────────────
await check("public list: an active school's published stand-alone courses with how to pay; never program courses, drafts, another school's, or a suspended / deleted school", async () => {
  await price("cFree", { mode: "free" });
  await price("cPrice", { mode: "price", priceCents: 50000 });
  await price("cFeeFlex", { mode: "fee", feeCents: 5000, priceCents: 45000, installments: "flexible", payBy: "2027-06-30" });
  await price("cFeeFixed", { mode: "fee", feeCents: 2500, priceCents: 30000, installments: "fixed", count: 3 });
  const r = ok(await call("GET", "/schools/sA/standalone-courses", null), "list");
  const byId = Object.fromEntries(r.courses.map((c) => [c.id, c]));
  expect(r.enrollmentOpen === true, "enrollment open " + JSON.stringify(r).slice(0, 200));
  for (const bad of ["cProg1", "cProg2", "cDraftS", "cBS"]) expect(!byId[bad], `${bad} listed`);
  expect(byId.cFree.pricing.mode === "free" && byId.cFree.pricing.priceCents === 0 && byId.cFree.pricing.feeCents === 0, "free " + JSON.stringify(byId.cFree.pricing));
  expect(byId.cPrice.pricing.mode === "price" && byId.cPrice.pricing.priceCents === 50000 && byId.cPrice.pricing.installments === "none", "price " + JSON.stringify(byId.cPrice.pricing));
  expect(byId.cFeeFlex.pricing.mode === "fee" && byId.cFeeFlex.pricing.feeCents === 5000 && byId.cFeeFlex.pricing.priceCents === 45000 && byId.cFeeFlex.pricing.installments === "flexible" && byId.cFeeFlex.pricing.payByDate === "2027-06-30", "fee flex " + JSON.stringify(byId.cFeeFlex.pricing));
  expect(byId.cFeeFixed.pricing.mode === "fee" && byId.cFeeFixed.pricing.installments === "fixed" && byId.cFeeFixed.pricing.installmentCount === 3, "fee fixed " + JSON.stringify(byId.cFeeFixed.pricing));
  // A course left with no explicit fee follows the school's default registration fee (the fee option).
  ok(await call("PUT", "/tuition/registration-fee", "adminA", { scope: "school", amountCents: 1000, currency: "usd" }), "school fee");
  const r2 = ok(await call("GET", "/schools/sA/standalone-courses", null), "list 2");
  expect(r2.courses.find((c) => c.id === "cA").pricing.mode === "fee" && r2.courses.find((c) => c.id === "cFree").pricing.mode === "free", "school default only where no explicit fee");
  // Card is off without Stripe; Zelle follows the school's setting.
  expect(r.paymentOptions.card === false && r.paymentOptions.zelle === false, "options " + JSON.stringify(r.paymentOptions));
  // Fields that aren't public never appear.
  expect(!/pricing_note|created_by|school_id|teacher_id/.test(JSON.stringify(r)), "raw fields");
  sql(`update schools set is_active = false where id='${u("sA")}'`);
  // Suspended: "temporarily unavailable" to the public (lib/publicSchool.ts), nothing listed.
  const sus = await call("GET", "/schools/sA/standalone-courses", null);
  expect(sus.status === 403 && sus.json?.code === "school_unavailable" && !sus.json?.courses, "suspended school listed " + sus.status);
  sql(`update schools set is_active = true, deleted_at = now() where id='${u("sA")}'`);
  expect((await call("GET", "/schools/sA/standalone-courses", null)).status === 404, "deleted school listed");
  expect((await call("GET", "/schools/not-a-uuid/standalone-courses", null)).status === 404, "junk id");
});

// ── 2. Free ──────────────────────────────────────────────────────────────────
await check("free, guest: code -> enrolled at once in that ONE course; account made with a set-password email; status link says enrolled; ticket single-use", async () => {
  await price("cFree", { mode: "free" });
  gw.generatedLinks.length = 0;
  const tk = await ticket("gina@x.test", "cFree");
  expect(authUser("gina@x.test") === "", "no account before enrolling");
  const r = await call("POST", "/guest-enrollments", null, { verificationToken: tk, firstName: "Gina", lastName: "Guest", courseId: "cFree", locale: "en", studentId: "s1", amountCents: 1, status: "approved", schoolId: "sB", role: "admin" });
  expect(r.status === 201 && r.json.status === "enrolled" && r.json.dueCents === 0 && r.json.accountCreated === true && r.json.emailSent === true, "enrolled " + show(r));
  const id = authUser("gina@x.test");
  expect(id, "account created");
  expect(enrolments(id) === "Free Course:active", "only the course: " + enrolments(id));
  const prof = rowOf(`select row_to_json(p) from profiles p where id='${id}'`);
  expect(prof.role === "student" && prof.school_id === "sA" && prof.first_name === "Gina", "profile " + JSON.stringify(prof));
  expect(n(`select count(*) from school_memberships where user_id='${id}' and school_id='${u("sA")}' and role='student'`) === 1, "membership");
  expect(charges(id).length === 0, "nothing charged: " + JSON.stringify(charges(id)));
  await settle(300);
  const mail = emails.find((m) => m.to === "gina@x.test" && /enrolled in Free Course/i.test(m.subject));
  expect(mail && /Set up my password/.test(mail.html) && gw.generatedLinks.some((l) => l.type === "recovery" && l.email === "gina@x.test"), "set-up email " + emails.map((m) => `${m.to}:${m.subject}`).join(" | "));
  expect(mail.html.includes("/auth/v1/verify?token="), "the email carries the set-up link");
  const again = await call("POST", "/guest-enrollments", null, { verificationToken: tk, firstName: "Gina", lastName: "Guest", courseId: "cFree" });
  expect(again.status === 401, "ticket reused " + show(again));
  const st = ok(await call("POST", "/guest-applications/status", null, { token: r.json.statusToken }), "status page");
  expect(st.kind === "enrollment" && st.status === "approved" && st.accountReady === true && st.enrollment.course.title === "Free Course" && st.enrollment.enrolled === true, "status " + JSON.stringify(st).slice(0, 400));
  // The new student sees that one course only.
  const mine = ok(await call("GET", "/courses/my", id), "courses/my");
  expect(mine.length === 1 && mine[0].title === "Free Course", "my courses " + JSON.stringify(mine.map((c) => c.title)));
  const stmt = ok(await call("GET", "/tuition/me/statement", id), "statement");
  expect(stmt.statement.items.length === 0, "no charges on the statement");
  for (const p of ["/courses/cProg1/assignments", "/courses/cA/students", "/courses/cA/assignments", "/applications", "/tuition-payments/me"]) {
    const x = await call("GET", p, id);
    expect(x.status >= 400 || !/Sam|s1@x\.test|Biology/.test(x.text), `${p}: ${show(x)}`);
  }
});

await check("free, someone who already has an account: enrolled into it (sign-in email, no set-up link); a student of another school keeps their active school and gets a student membership here", async () => {
  await price("cFree", { mode: "free" });
  gw.generatedLinks.length = 0;
  const r = await guestEnroll("s3@x.test", "cFree", { firstName: "Sid", lastName: "NotEnrolled" });
  expect(r.status === 201 && r.json.status === "enrolled" && r.json.accountCreated === false && r.json.accountExisted === true, "s3 " + show(r));
  expect(enrolments(u("s3")) === "Free Course:active", "s3 enrolled " + enrolments(u("s3")));
  expect(n(`select count(*) from auth.users where lower(email)='s3@x.test'`) === 1, "no second account");
  await settle(300);
  const mail = emails.find((m) => m.to === "s3@x.test" && /enrolled/i.test(m.subject));
  expect(mail && /Go to my course/.test(mail.html) && !gw.generatedLinks.some((l) => l.email === "s3@x.test"), "sign-in email, no recovery link: " + JSON.stringify(gw.generatedLinks));
  // sB1 studies at Beta: Alpha becomes another school of theirs, Beta stays active.
  const b = await guestEnroll("sb1@x.test", "cFree", { firstName: "Bo", lastName: "Beta" });
  expect(b.status === 201 && b.json.status === "enrolled", "sB1 " + show(b));
  expect(one(`select school_id || '|' || role from profiles where id='${u("sB1")}'`) === `${u("sB")}|student`, "sB1 still active in Beta as a student");
  expect(n(`select count(*) from school_memberships where user_id='${u("sB1")}' and school_id='${u("sA")}' and role='student'`) === 1, "student membership in Alpha");
  expect(n(`select count(*) from school_memberships where user_id='${u("sB1")}' and school_id='${u("sB")}' and role='student'`) === 1, "Beta membership kept");
  // A set-up link is never made for an account of another school.
  expect(!gw.generatedLinks.some((l) => l.email === "sb1@x.test"), "set-up link for a Beta account");
  // Signed in, the same: already enrolled, nothing new.
  const s = ok(await call("POST", "/standalone-enrollments", "sB1", { courseId: "cFree" }), "signed in again");
  expect(s.status === "enrolled", "already " + JSON.stringify(s));
  expect(n(`select count(*) from student_applications where kind='enrollment' and applicant_id='${u("sB1")}'`) === 1, "one request");
  expect(s.switchSchool === true, "told to switch to Alpha");
});

await check("free, signed in: Enroll; ten clicks at once enrol, notify and email once", async () => {
  await price("cFree", { mode: "free" });
  const rs = await Promise.all(Array.from({ length: 10 }, () => call("POST", "/standalone-enrollments", "s3", { courseId: "cFree" })));
  expect(rs.every((r) => r.status === 201 || r.status === 200) && rs.every((r) => r.json.status === "enrolled"), "answers " + rs.map((r) => `${r.status}:${r.json?.status ?? r.json?.error}`).join(","));
  await settle(400);
  expect(n(`select count(*) from course_enrollments where student_id='${u("s3")}' and course_id='${u("cFree")}'`) === 1, "one enrolment");
  expect(n(`select count(*) from student_applications where kind='enrollment' and applicant_id='${u("s3")}'`) === 1, "one request");
  expect(emails.filter((m) => m.to === "s3@x.test" && /enrolled/i.test(m.subject)).length === 1, "one email: " + emails.filter((m) => m.to === "s3@x.test").length);
  expect(n(`select count(*) from notifications where user_id='${u("s3")}' and type='course_enrolled'`) === 1, "one notification");
});

await check("already in the course (the school enrolled them): Enroll says so, signed in or by email code; no request, no email, no alert to the school", async () => {
  await price("cFree", { mode: "free" });
  sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cFree")}', '${u("s3")}', 'active')`);
  const mailed = emails.length;
  const r = await call("POST", "/standalone-enrollments", "s3", { courseId: "cFree" });
  expect(r.status === 200 && r.json.status === "enrolled" && r.json.alreadyEnrolled === true && r.json.id === null, "signed in " + show(r));
  const g = await guestEnroll("s3@x.test", "cFree");
  expect(g.status === 200 && g.json.status === "enrolled" && g.json.alreadyEnrolled === true, "by code " + show(g));
  await settle(300);
  expect(n(`select count(*) from student_applications where kind='enrollment' and applicant_id='${u("s3")}'`) === 0, "a request was stored");
  const sent = emails.slice(mailed).filter((m) => !/\b\d{6}\b/.test(m.subject ?? ""));
  expect(!sent.length, "emails: " + sent.map((m) => `${m.to}: ${m.subject}`).join(" | "));
  expect(n(`select count(*) from notifications where type in ('course_enrolled', 'student_enrolled')`) === 0, "notifications");
});

// ── 3. Who may enroll themselves ─────────────────────────────────────────────
await check("who: staff and parents of the school, platform accounts and a student the school dropped are refused; the awkward accounts get what they should", async () => {
  await price("cFree", { mode: "free" });
  await price("cA", { mode: "free" });
  const before = one(`select string_agg(id::text || role || coalesce(school_id::text,'-'), ',' order by id) from profiles`);
  for (const [who, code] of [["tA", "staff_here"], ["adminA", "staff_here"], ["p1", "staff_here"], ["sup", "platform_account"], ["boss", "platform_account"]]) {
    const r = await call("POST", "/standalone-enrollments", who, { courseId: "cFree" });
    expect(r.status === 409 && r.json.code === code, `${who}: ${show(r)}`);
  }
  const drop = await call("POST", "/standalone-enrollments", "sDrop", { courseId: "cA" });
  expect(drop.status === 409 && drop.json.code === "previously_enrolled", "dropped " + show(drop));
  // As a guest with the same emails: the same answers, and the code ticket stays usable.
  const g = await guestEnroll("ta@x.test", "cFree");
  expect(g.status === 409 && g.json.code === "staff_here", "teacher as guest " + show(g));
  expect(one(`select string_agg(id::text || role || coalesce(school_id::text,'-'), ',' order by id) from profiles`) === before, "a profile changed");
  expect(n(`select count(*) from course_enrollments where course_id='${u("cFree")}'`) === 0, "someone was enrolled");
  // mm: a teacher at Beta, a student at Alpha: enrolled, Beta untouched.
  const mm = ok(await call("POST", "/standalone-enrollments", "mm", { courseId: "cFree" }), "mm");
  expect(mm.status === "enrolled" && one(`select role || '|' || school_id from profiles where id='${u("mm")}'`) === `teacher|${u("sB")}`, "mm keeps teaching at Beta " + JSON.stringify(mm));
  // pX: a Beta parent (child at Alpha): becomes a student of Alpha too, still a Beta parent.
  const px = ok(await call("POST", "/standalone-enrollments", "pX", { courseId: "cFree" }), "pX");
  expect(px.status === "enrolled" && one(`select role from school_memberships where user_id='${u("pX")}' and school_id='${u("sB")}'`) === "parent", "pX still a Beta parent");
  // orph: a role with no school: a student of Alpha now (no school's role is taken away).
  const or = ok(await call("POST", "/standalone-enrollments", "orph", { courseId: "cFree" }), "orph");
  expect(or.status === "enrolled" && one(`select role || '|' || school_id from profiles where id='${u("orph")}'`) === `student|${u("sA")}`, "orph is a student here");
  // Beta's admin takes a course at Alpha: a student there, still Beta's admin (and still working in Beta).
  const ab = ok(await call("POST", "/standalone-enrollments", "adminB", { courseId: "cFree" }), "adminB");
  expect(ab.status === "enrolled" && ab.switchSchool === true, "adminB enrolled " + JSON.stringify(ab));
  expect(one(`select role || '|' || school_id from profiles where id='${u("adminB")}'`) === `admin|${u("sB")}`, "adminB's profile changed");
  expect(one(`select string_agg(school_id::text || ':' || role, ',' order by role) from school_memberships where user_id='${u("adminB")}'`) === `${u("sB")}:admin,${u("sA")}:student`, "adminB's memberships");
  // Working in Alpha they are a student there: nothing of Alpha's admin side.
  ok(await call("POST", "/me/active-school", "adminB", { schoolId: "sA" }), "adminB switches to Alpha");
  expect(one(`select role || '|' || school_id from profiles where id='${u("adminB")}'`) === `student|${u("sA")}`, "a student while in Alpha");
  for (const [m, p] of [["GET", "/accounting/summary"], ["GET", "/admissions/settings"], ["GET", "/accounting/export/payments"], ["PATCH", "/schools/sA"], ["POST", "/programs"]]) {
    const r = await call(m, p, "adminB", m === "GET" ? undefined : { name: "PWNED" });
    expect(r.status === 403 || r.status === 401, `adminB ${m} ${p} in Alpha: ${show(r)}`);
  }
  // A teacher of Alpha who studies at Beta (reverse of mm) is still refused here.
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("tB")}', '${u("sA")}', 'teacher') on conflict do nothing`);
  const tb = await call("POST", "/standalone-enrollments", "tB", { courseId: "cFree" });
  expect(tb.status === 409 && tb.json.code === "staff_here", "teacher of Alpha active at Beta " + show(tb));
});

await check("what can be enrolled in: never a program course, a draft, another school's course with this school's code, a suspended school; codes for enrolling work while applications are closed", async () => {
  await price("cBS", { mode: "free" }, "adminB");
  // Beta takes no applications, but its stand-alone course takes enrollments.
  const b = await guestEnroll("newb@x.test", "cBS");
  expect(b.status === 201 && b.json.status === "enrolled", "Beta course with applications closed " + show(b));
  const prog = await sendCode("q@x.test", "cProg1");
  expect(prog.status === 409 && prog.json.code === "program_course", "program course " + show(prog));
  const draft = await sendCode("q@x.test", "cDraftS");
  expect(draft.status === 409 && draft.json.code === "not_open", "draft " + show(draft));
  const junk = await sendCode("q@x.test", "00000000-0000-4000-8000-00000000abcd");
  expect(junk.status === 404, "unknown course " + show(junk));
  const mismatch = await sendCode("q@x.test", "cFree", { schoolId: "sB" });
  expect(mismatch.status === 404, "course of another school than named " + show(mismatch));
  for (const c of ["cProg1", "cDraftS"]) {
    const r = await call("POST", "/standalone-enrollments", "s3", { courseId: c });
    expect(r.status === 409, `signed in ${c}: ${show(r)}`);
  }
  // A ticket confirmed for Beta can't enrol at Alpha.
  const tk = await ticket("cross@x.test", "cBS");
  const cross = await call("POST", "/guest-enrollments", null, { verificationToken: tk, firstName: "C", lastName: "X", courseId: "cFree" });
  expect(cross.status === 400 && cross.json.code === "email_not_verified", "cross-school ticket " + show(cross));
  sql(`update schools set is_active = false where id='${u("sA")}'`);
  const susp = await sendCode("late@x.test", "cFree");
  expect(susp.status === 409 && susp.json.code === "not_open", "suspended school " + show(susp));
  expect(codeMails("q@x.test").length === 0 && codeMails("late@x.test").length === 0, "codes sent anyway");
});

await check("codes: the enroll code shares the apply limits (cooldown, 5 an hour per email, 5 tries, per IP); wrong / forged tickets are refused", async () => {
  ok(await sendCode("rate@x.test", "cFree"), "first");
  const cool = await sendCode("rate@x.test", "cFree");
  expect(cool.status === 429 && cool.json.code === "code_cooldown", "cooldown " + show(cool));
  // The apply code for the same address counts too.
  const applyToo = await call("POST", "/guest-applications/send-code", null, { email: "rate@x.test", schoolId: "sA" });
  expect(applyToo.status === 429, "apply code during the enroll cooldown " + show(applyToo));
  for (let i = 0; i < 4; i++) {
    sql(`update application_email_codes set created_at = created_at - interval '61 seconds' where email='rate@x.test'`);
    ok(await sendCode("rate@x.test", "cFree"), `resend ${i + 2}`);
  }
  sql(`update application_email_codes set created_at = created_at - interval '61 seconds' where email='rate@x.test'`);
  const six = await sendCode("rate@x.test", "cFree");
  expect(six.status === 429 && six.json.code === "too_many_codes", "6th " + show(six));
  // Five wrong tries lock the code.
  sql(`delete from application_email_codes where email='tries@x.test'`);
  ok(await sendCode("tries@x.test", "cFree"), "send");
  const code = lastCode("tries@x.test");
  const wrong = String((Number(code) + 1) % 1000000).padStart(6, "0");
  const st = [];
  for (let i = 0; i < 5; i++) st.push((await call("POST", "/guest-applications/verify-code", null, { email: "tries@x.test", code: wrong })).status);
  expect(st.join() === "400,400,400,400,429", "tries " + st);
  expect((await call("POST", "/guest-applications/verify-code", null, { email: "tries@x.test", code })).status === 429, "locked");
  for (const tk of [undefined, "x".repeat(43), code]) {
    const r = await call("POST", "/guest-enrollments", null, { verificationToken: tk, firstName: "A", lastName: "B", courseId: "cFree" });
    expect(r.status === 401, "ticket " + tk + ": " + show(r));
  }
  expect(n(`select count(*) from student_applications`) === 0 && authUser("tries@x.test") === "", "nothing stored");
});

await check("codes: the per-IP limit on sending enroll codes (different emails, same IP)", async () => {
  const st2 = [];
  for (let i = 0; i < 11; i++) st2.push((await sendCode(`ipx${i}@x.test`, "cFree")).status);
  expect(st2.slice(0, 10).every((x) => x === 200) && st2[10] === 429, "per IP: " + st2);
});

// ── 4. Paid: Zelle ───────────────────────────────────────────────────────────
await check("one price by Zelle (guest): pending with Zelle instructions and a status link; no account yet; admin marks it received -> enrolled, charged once, paid in the ledger; not an application fee in the P&L", async () => {
  await price("cPrice", { mode: "price", priceCents: 50000 });
  await zelleOn();
  const r = await guestEnroll("zed@x.test", "cPrice");
  expect(r.status === 201 && r.json.status === "awaiting_payment" && r.json.dueCents === 50000 && r.json.paymentOptions.zelle === true && r.json.paymentOptions.card === false, "pending " + show(r));
  expect(authUser("zed@x.test") === "", "no account before payment");
  const st = ok(await call("POST", "/guest-applications/status", null, { token: r.json.statusToken }), "status");
  expect(st.kind === "enrollment" && st.fee.status === "awaiting_payment" && st.fee.amountCents === 50000 && st.payment?.zelle && st.enrollment.course.title === "Priced Course", "status " + JSON.stringify(st).slice(0, 400));
  await settle(300);
  const pend = emails.find((m) => m.to === "zed@x.test" && /Finish enrolling in Priced Course/.test(m.subject));
  expect(pend && pend.html.includes(`/applications/status#${r.json.statusToken}`) && /\$500\.00/.test(pend.html), "pending email with the link");
  const co = await call("POST", "/guest-applications/fee-checkout", null, { token: r.json.statusToken });
  expect(co.status === 503 && co.json.code === "card_unavailable", "card not available " + show(co));
  // Admissions lists it as an enrollment.
  const list = ok(await call("GET", "/applications", "adminA"), "admissions list");
  const row = list.find((a) => a.id === r.json.id);
  expect(row && row.kind === "enrollment" && row.enrollCourseId === "cPrice" && row.feeStatus === "awaiting_payment" && row.courseTitles.includes("Priced Course") && row.applicantEmail === "zed@x.test", "admissions row " + JSON.stringify(row).slice(0, 300));
  // Approving without payment is refused; advancing through review steps too.
  const early = await call("PATCH", `/applications/${r.json.id}/status`, "adminA", { status: "approved" });
  expect(early.status === 409 && early.json.code === "fee_unpaid", "approve unpaid " + show(early));
  const review = await call("PATCH", `/applications/${r.json.id}/status`, "adminA", { status: "under_review" });
  expect(review.status === 409, "review step " + show(review));
  const rec = ok(await call("POST", `/applications/${r.json.id}/fee-received`, "adminA", { reference: "ZL-123" }), "mark received");
  expect(rec.status === "approved" && rec.fee.status === "paid", "enrolled " + JSON.stringify(rec).slice(0, 300));
  const id = authUser("zed@x.test");
  expect(enrolments(id) === "Priced Course:active", "enrolled " + enrolments(id));
  const ch = charges(id);
  expect(ch.length === 1 && ch[0].kind === "tuition" && ch[0].amount === 50000 && ch[0].method === "full", "charge " + JSON.stringify(ch));
  const le = ledger(id);
  expect(le.length === 1 && le[0].amount === 50000 && le[0].method === "zelle" && le[0].ref === "ZL-123", "ledger " + JSON.stringify(le));
  ctx.A.toU.set("zed", id); ctx.A.toA.set(id, "zed");
  const sm = await statementOf("zed");
  expect(usd(sm).outstandingCents === 0 && usd(sm).paidCents === 50000 && usd(sm).creditCents === 0, "statement " + JSON.stringify(usd(sm)));
  const again = await call("POST", `/applications/${r.json.id}/fee-received`, "adminA", {});
  expect(again.status === 400, "marked twice " + show(again));
  expect(ledger(id).length === 1, "recorded twice");
  const today = new Date().toISOString().slice(0, 10);
  const pl = ok(await call("GET", `/accounting/summary?from=${today}&to=${today}`, "adminA"), "P&L");
  expect(pl.applicationFeesCents === 0, "counted as an application fee: " + JSON.stringify(pl).slice(0, 400));
  expect(pl.revenueCents === 50000, "revenue (tuition): " + JSON.stringify(pl).slice(0, 300));
});

await check("decline: the admin declines a pending enrollment (the guest is emailed); they can ask again; another school's admin can do nothing with it", async () => {
  await price("cPrice", { mode: "price", priceCents: 50000 });
  const r = await guestEnroll("dec@x.test", "cPrice");
  expect(r.status === 201, "pending " + show(r));
  const id = r.json.id;
  const before = JSON.stringify(appRow(id));
  for (const who of ["adminB", "tB", "tA", "s1", "p1", ...AWKWARD]) {
    for (const [m, p, b] of [
      ["PATCH", `/applications/${id}/status`, { status: "approved", waiveFee: true }], ["PATCH", `/applications/${id}/status`, { status: "rejected" }],
      ["POST", `/applications/${id}/fee-received`, {}], ["POST", `/applications/${id}/waive-fee`, {}], ["GET", `/applications/${id}/summary`, null],
      ["POST", `/applications/${id}/fee-checkout`, {}],
    ]) {
      const x = await call(m, p, who, b);
      expect(x.status >= 400, `${who} ${m} ${p}: ${show(x)}`);
    }
    const list = await call("GET", "/applications", who);
    expect(list.status >= 400 || !list.text.includes(id), `${who} lists Alpha's enrollment`);
  }
  expect(JSON.stringify(appRow(id)) === before, "the request changed");
  const d = ok(await call("PATCH", `/applications/${id}/status`, "adminA", { status: "rejected", rejectionReason: "Course full" }), "decline");
  expect(d.status === "rejected", "declined");
  await settle(300);
  const mail = emails.find((m) => m.to === "dec@x.test" && /Your enrollment in Priced Course/.test(m.subject));
  expect(mail && /Course full/.test(mail.html), "declined email");
  const reopen = await call("PATCH", `/applications/${id}/status`, "adminA", { status: "received" });
  expect(reopen.status === 409, "reopened " + show(reopen));
  sql(`update application_email_codes set created_at = created_at - interval '2 minutes' where email='dec@x.test'`);
  const again = await guestEnroll("dec@x.test", "cPrice");
  expect(again.status === 201 && again.json.id !== id, "asks again " + show(again));
  expect(authUser("dec@x.test") === "", "no account for a declined request");
});

await check("enroll without payment (admin waives) and enrollment by an admin of a request whose course closed meanwhile", async () => {
  await price("cPrice", { mode: "price", priceCents: 50000 });
  const r = await guestEnroll("waive@x.test", "cPrice");
  const w = ok(await call("PATCH", `/applications/${r.json.id}/status`, "adminA", { status: "approved", waiveFee: true, waiverReason: "Scholarship" }), "waive + enrol");
  expect(w.status === "approved" && w.feeStatus === "waived", "waived " + JSON.stringify(w).slice(0, 200));
  const id = authUser("waive@x.test");
  expect(enrolments(id) === "Priced Course:active" && charges(id).length === 1 && ledger(id).length === 0, "enrolled, charged, nothing paid");
  // A request whose course was moved into a program before payment: never enrolled through it.
  const r2 = await guestEnroll("moved@x.test", "cPrice");
  expect(r2.status === 201 && r2.json.status === "awaiting_payment", "pending " + show(r2));
  sql(`update courses set program_id='${u("pA")}' where id='${u("cPrice")}'`);
  const m = await call("PATCH", `/applications/${r2.json.id}/status`, "adminA", { status: "approved", waiveFee: true });
  expect(m.status === 409 && m.json.code === "course_unavailable", "moved course " + show(m));
  expect(authUser("moved@x.test") === "", "account made for it");
});

await check("paid, but the course closed meanwhile: the admins are told, the money is in the books while it is held, and enrolling them later records it once (it was recorded nowhere and billed again)", async () => {
  await price("cPrice", { mode: "price", priceCents: 50000 });
  stripeOn();
  try {
    const today = new Date().toISOString().slice(0, 10);
    const pl = async () => ok(await call("GET", `/accounting/summary?from=${today}&to=${today}`, "adminA"), "P&L");
    const online = (x) => x.revenueByMethod.find((m) => m.method === "online")?.amountCents ?? 0;
    const r = await guestEnroll("held@x.test", "cPrice");
    ok(await call("POST", "/guest-applications/fee-checkout", null, { token: r.json.statusToken }), "checkout"); const s = lastSession();
    // The course is moved into a program while the payer is on Stripe's page.
    sql(`update courses set program_id='${u("pA")}' where id='${u("cPrice")}'`);
    const p = await pay(s.id);
    expect(p.webhook.status === 200 && authUser("held@x.test") === "" && one(`select fee_status || '/' || status from student_applications where id='${u(r.json.id)}'`).startsWith("paid/") , "paid, not enrolled");
    expect(n(`select count(*) from notifications where type='enrollment_needs_review' and user_id='${u("adminA")}'`) === 1, "the admins are told");
    let b = await pl();
    expect(b.revenueCents === 50000 && b.admissionDepositsCents === 50000 && online(b) === 50000 && b.applicationFeesCents === 0, "money the school holds isn't in the books: " + JSON.stringify(b).slice(0, 300));
    // The school puts the course back and enrols them: the payment goes on their account, once.
    sql(`update courses set program_id=null where id='${u("cPrice")}'`);
    ok(await call("PATCH", `/applications/${r.json.id}/status`, "adminA", { status: "approved" }), "enrol");
    const id = authUser("held@x.test");
    expect(id && enrolments(id) === "Priced Course:active", "enrolled");
    expect(ledger(id).length === 1 && ledger(id)[0].amount === 50000 && ledger(id)[0].ref === p.pi && ledger(id)[0].source === "stripe", "the payment on their account: " + JSON.stringify(ledger(id)));
    const st = ok(await call("GET", `/accounting/students/${id}/statement`, "adminA"), "statement").statement.totals[0];
    expect(st.outstandingCents === 0, "billed again: " + JSON.stringify(st));
    await sendEvent({ ...sessions.get(s.id) });
    b = await pl();
    expect(ledger(id).length === 1 && b.revenueCents === 50000 && b.admissionDepositsCents === 0 && b.tuitionRevenueCents === 50000 && online(b) === 50000, "counted once: " + JSON.stringify(b).slice(0, 300));

    // Another one, declined instead and refunded in Stripe: out of the books when Stripe says so.
    const r2 = await guestEnroll("heldback@x.test", "cPrice");
    ok(await call("POST", "/guest-applications/fee-checkout", null, { token: r2.json.statusToken }), "checkout"); const s2 = lastSession();
    sql(`update courses set program_id='${u("pA")}' where id='${u("cPrice")}'`);
    const p2 = await pay(s2.id);
    expect(online(await pl()) === 100000, "held: " + online(await pl()));
    ok(await call("PATCH", `/applications/${r2.json.id}/status`, "adminA", { status: "rejected", rejectionReason: "The course closed" }), "decline");
    expect(online(await pl()) === 100000, "declined, not refunded yet: still at Stripe");
    const refund = { id: "re_held1", object: "refund", amount: 50000, currency: "usd", status: "succeeded", payment_intent: p2.pi };
    stripeRefunds.set(p2.pi, [refund]);
    const ev = { id: `evt_${++seq}`, object: "event", type: "refund.created", account: "acct_alpha", data: { object: refund } };
    const payload = JSON.stringify(ev); const ts = Math.floor(Date.now() / 1000);
    await fetch(`${ctx.base}/stripe/webhook`, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${ts},v1=${crypto.createHmac("sha256", WHSEC).update(`${ts}.${payload}`).digest("hex")}` }, body: payload });
    await settle(200);
    b = await pl();
    expect(online(b) === 50000 && b.revenueCents === 50000, "after the refund: " + JSON.stringify(b).slice(0, 300));
  } finally { stripeOff(); sql(`update courses set program_id=null where id='${u("cPrice")}'`); }
});

await check("a payment held for an enrolment is disputed with the bank: the school is told, the books follow, and enrolling them later carries it onto their account", async () => {
  await price("cPrice", { mode: "price", priceCents: 50000 });
  stripeOn();
  try {
    const r = await guestEnroll("dispute@x.test", "cPrice");
    ok(await call("POST", "/guest-applications/fee-checkout", null, { token: r.json.statusToken }), "checkout"); const s = lastSession();
    sql(`update courses set program_id='${u("pA")}' where id='${u("cPrice")}'`);
    const p = await pay(s.id);
    const d = { id: "dp_held", object: "dispute", amount: 50000, currency: "usd", status: "needs_response", reason: "fraudulent", payment_intent: p.pi, evidence_details: { due_by: Math.floor(Date.now() / 1000) + 5 * 86400 }, created: Math.floor(Date.now() / 1000) };
    stripeDisputes.set(d.id, d);
    const payload = JSON.stringify({ id: `evt_${++seq}`, object: "event", type: "charge.dispute.created", account: "acct_alpha", data: { object: d } }); const ts = Math.floor(Date.now() / 1000);
    const w = await fetch(`${ctx.base}/stripe/webhook`, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${ts},v1=${crypto.createHmac("sha256", WHSEC).update(`${ts}.${payload}`).digest("hex")}` }, body: payload });
    await settle(200);
    expect(w.status === 200 && n(`select count(*) from payment_disputes where stripe_dispute_id='dp_held' and money_taken`) === 1, "the dispute isn't recorded");
    expect(n(`select count(*) from notifications where type='payment_dispute_opened' and user_id='${u("adminA")}'`) === 1, "the admins are told, with the days left to answer");
    const today = new Date().toISOString().slice(0, 10);
    expect(ok(await call("GET", `/accounting/summary?from=${today}&to=${today}`, "adminA"), "P&L").revenueCents === 0, "money the bank holds is counted");
    // Enrolled later by an admin: paid, and taken back by the bank.
    sql(`update courses set program_id=null where id='${u("cPrice")}'`);
    ok(await call("PATCH", `/applications/${r.json.id}/status`, "adminA", { status: "approved" }), "enrol");
    const id = authUser("dispute@x.test");
    expect(ledger(id).map((x) => `${x.kind}:${x.amount}`).sort().join() === "payment:50000,refund:50000", "their account: " + JSON.stringify(ledger(id)));
    const st = ok(await call("GET", `/accounting/students/${id}/statement`, "adminA"), "statement").statement.totals[0];
    expect(st.outstandingCents === 50000, "the money the bank took back is owed: " + JSON.stringify(st));
  } finally { stripeOff(); stripeDisputes.clear(); sql(`update courses set program_id=null where id='${u("cPrice")}'`); }
});

// ── 5. Paid: card ────────────────────────────────────────────────────────────
await check("one price by card (guest): checkout on the school's account -> webhook -> enrolled, ledger once per PaymentIntent; the redirect check and replays add nothing", async () => {
  await price("cPrice", { mode: "price", priceCents: 50000 });
  stripeOn();
  try {
    const r = await guestEnroll("card@x.test", "cPrice");
    expect(r.status === 201 && r.json.paymentOptions.card === true && r.json.status === "awaiting_payment", "pending " + show(r));
    const co = ok(await call("POST", "/guest-applications/fee-checkout", null, { token: r.json.statusToken }), "checkout");
    const s = lastSession();
    expect(co.url === s.url && s.account === "acct_alpha" && s.amount_total === 50000 && s.metadata.kind === "enrollment" && s.metadata.applicationId === u(r.json.id), "session " + JSON.stringify(s));
    expect(/Enrollment - Priced Course/.test(stripeCalls.filter((c) => c.method === "POST" && c.path === "/v1/checkout/sessions").at(-1).params["line_items[0][price_data][product_data][name]"]), "line item names the course");
    // A session on another school's account carrying this id does nothing.
    const forged = { ...s, id: "cs_forged", status: "complete", payment_status: "paid", payment_intent: "pi_forged" };
    await sendEvent(forged, "acct_beta");
    expect(authUser("card@x.test") === "", "forged event enrolled");
    const p = await pay(s.id);
    expect(p.webhook.status === 200, "webhook " + p.webhook.text);
    const id = authUser("card@x.test");
    expect(id && enrolments(id) === "Priced Course:active", "enrolled " + enrolments(id));
    expect(ledger(id).length === 1 && ledger(id)[0].ref === p.pi && ledger(id)[0].source === "stripe", "ledger " + JSON.stringify(ledger(id)));
    // Back from Stripe + a replayed event: nothing more.
    ok(await call("POST", "/guest-applications/fee-checkout/confirm", null, { token: r.json.statusToken }), "confirm");
    await sendEvent({ ...sessions.get(s.id) });
    expect(ledger(id).length === 1 && charges(id).length === 1 && n(`select count(*) from course_enrollments where student_id='${id}'`) === 1, "twice");
    const st = ok(await call("POST", "/guest-applications/status", null, { token: r.json.statusToken }), "status");
    expect(st.status === "approved" && st.fee.status === "paid" && st.accountReady, "status after card");
    const more = await call("POST", "/guest-applications/fee-checkout", null, { token: r.json.statusToken });
    expect(more.status === 400, "checkout after paying " + show(more));
  } finally {
    stripeOff();
  }
});

await check("card, signed in, via the redirect check only (webhook late): enrolled once; then the webhook adds nothing", async () => {
  await price("cPrice", { mode: "price", priceCents: 50000 });
  stripeOn();
  try {
    const r = ok(await call("POST", "/standalone-enrollments", "s3", { courseId: "cPrice" }), "request");
    expect(r.status === "awaiting_payment" && r.dueCents === 50000, "pending " + JSON.stringify(r));
    ok(await call("POST", `/applications/${r.id}/fee-checkout`, "s3", {}), "checkout");
    const s = lastSession();
    Object.assign(s, { status: "complete", payment_status: "paid", payment_intent: "pi_redirect" });
    const c = ok(await call("POST", `/applications/${r.id}/fee-checkout/confirm`, "s3", {}), "confirm");
    expect(c.feeStatus === "paid" && enrolments(u("s3")) === "Priced Course:active", "enrolled by the redirect " + JSON.stringify(c));
    await sendEvent({ ...s });
    expect(ledger(u("s3")).length === 1 && charges(u("s3")).length === 1, "webhook after the redirect: " + JSON.stringify(ledger(u("s3"))));
    // Someone else can't pay or confirm s3's enrollment.
    for (const who of ["s1", "adminA", "mm", "pX"]) {
      const x = await call("POST", `/applications/${r.id}/fee-checkout`, who, {});
      expect(x.status === 403, `${who} checkout: ${show(x)}`);
    }
  } finally {
    stripeOff();
  }
});

await check("two tabs: a second checkout closes the first (it can't be paid); if both get paid anyway the second is kept as credit and the school told; webhook + admin Zelle at once enrol and record once", async () => {
  await price("cPrice", { mode: "price", priceCents: 50000 });
  await zelleOn();
  stripeOn();
  try {
    const r = await guestEnroll("tabs@x.test", "cPrice");
    ok(await call("POST", "/guest-applications/fee-checkout", null, { token: r.json.statusToken }), "tab 1");
    const s1 = lastSession();
    ok(await call("POST", "/guest-applications/fee-checkout", null, { token: r.json.statusToken }), "tab 2");
    const s2 = lastSession();
    expect(s1.id !== s2.id && sessions.get(s1.id).status === "expired" && s2.status === "open", "tab 1 closed: " + sessions.get(s1.id).status);
    expect((await pay(s1.id)).paid === false, "an expired session was paid");
    await pay(s2.id);
    const id = authUser("tabs@x.test");
    expect(enrolments(id) === "Priced Course:active" && ledger(id).length === 1, "one enrolment, one payment");
    // Ten checkout clicks at once on another request: one session stays open.
    const r2 = await guestEnroll("tabs2@x.test", "cPrice");
    await Promise.all(Array.from({ length: 10 }, () => call("POST", "/guest-applications/fee-checkout", null, { token: r2.json.statusToken })));
    const open = [...sessions.values()].filter((s) => s.metadata.applicationId === u(r2.json.id) && s.status === "open");
    expect(open.length === 1, "open sessions after 10 clicks: " + open.length);
    // Both paid anyway (e.g. another server): the second payment is kept as credit, the school is told.
    const all = [...sessions.values()].filter((s) => s.metadata.applicationId === u(r2.json.id));
    emails.length = 0;
    await pay(open[0].id);
    await pay(all.find((s) => s.id !== open[0].id).id, { force: true });
    const id2 = authUser("tabs2@x.test");
    const le = ledger(id2);
    expect(le.length === 2 && le.reduce((t, e) => t + e.amount, 0) === 100000, "both payments recorded " + JSON.stringify(le));
    ctx.A.toU.set("tabs2", id2); ctx.A.toA.set(id2, "tabs2");
    const st = await statementOf("tabs2");
    expect(usd(st).creditCents === 50000 && usd(st).outstandingCents === 0, "credit " + JSON.stringify(usd(st)));
    await settle(300);
    expect(n(`select count(*) from notifications where type='enrollment_extra_payment' and user_id='${u("adminA")}'`) === 1, "admin told about the second payment");
    expect(n(`select count(*) from course_enrollments where student_id='${id2}'`) === 1, "enrolled twice");
    // The webhook and an admin confirming Zelle at the same moment: one wins, recorded once.
    const r3 = await guestEnroll("race@x.test", "cPrice");
    ok(await call("POST", "/guest-applications/fee-checkout", null, { token: r3.json.statusToken }), "checkout");
    const s3 = lastSession();
    Object.assign(s3, { status: "complete", payment_status: "paid", payment_intent: "pi_race" });
    const [w, z] = await Promise.all([sendEvent({ ...s3 }), call("POST", `/applications/${r3.json.id}/fee-received`, "adminA", { reference: "ZL-RACE" })]);
    await settle(400);
    const id3 = authUser("race@x.test");
    expect(w.status === 200 && [200, 400, 409].includes(z.status), "answers " + w.status + " " + show(z));
    expect(n(`select count(*) from course_enrollments where student_id='${id3}'`) === 1 && charges(id3).length === 1, "enrolled / charged twice");
    const le3 = ledger(id3);
    // The card money always arrives; when the admin's Zelle won, the card payment is kept as credit.
    expect(le3.length === (z.status === 200 ? 2 : 1) && le3.some((e) => e.ref === "pi_race"), "ledger " + JSON.stringify(le3) + " / admin " + z.status);
    expect(n(`select count(*) from student_applications where id='${u(r3.json.id)}' and status='approved'`) === 1, "approved");
  } finally {
    stripeOff();
  }
});

// ── 6. Enrollment fee + the rest ────────────────────────────────────────────
await check("fee + flexible rest: pay the fee to enrol; the rest is a flexible balance with its pay-by date; a student who already paid this school's registration fee enrols at once", async () => {
  await price("cFeeFlex", { mode: "fee", feeCents: 5000, priceCents: 45000, installments: "flexible", payBy: "2027-06-30" });
  await zelleOn();
  const r = await guestEnroll("fee@x.test", "cFeeFlex");
  expect(r.status === 201 && r.json.dueCents === 5000, "fee due " + show(r));
  ok(await call("POST", `/applications/${r.json.id}/fee-received`, "adminA", {}), "fee received");
  const id = authUser("fee@x.test");
  const ch = charges(id);
  expect(ch.length === 2 && ch.find((c) => c.kind === "registration").amount === 5000 && ch.find((c) => c.kind === "tuition").amount === 45000 && ch.find((c) => c.kind === "tuition").method === "flexible", "charges " + JSON.stringify(ch));
  ctx.A.toU.set("fee", id); ctx.A.toA.set(id, "fee");
  const st = await statementOf("fee");
  const reg = st.statement.items.find((i) => i.chargeKind === "registration");
  const tui = st.statement.items.find((i) => i.chargeKind === "tuition");
  expect(reg.remainingCents === 0 && tui.remainingCents === 45000 && tui.flexible && tui.dueDate === "2027-06-30", "fee paid, rest owed " + JSON.stringify(st.statement.items));
  await settle(300);
  const mail = emails.find((m) => m.to === "fee@x.test" && /enrolled/i.test(m.subject));
  expect(mail && /dashboard\/student\/tuition/.test(mail.html), "email points at the Tuition page");
  // s1 already paid Alpha's registration fee once: nothing due now, enrolled, tuition billed.
  sql(`insert into tuition_payments (school_id, student_id, amount_cents, currency, payment_method, installment_count, status, provider, charge_kind) values ('${u("sA")}', '${u("s1")}', 1000, 'usd', 'full', 1, 'paid', 'manual', 'registration')`);
  const s1 = ok(await call("POST", "/standalone-enrollments", "s1", { courseId: "cFeeFlex" }), "s1");
  expect(s1.status === "enrolled" && s1.dueCents === 0, "s1 enrolled at once " + JSON.stringify(s1));
  const c1 = charges(u("s1"));
  expect(c1.filter((c) => c.kind === "registration").length === 1 && c1.some((c) => c.kind === "tuition" && c.amount === 45000), "s1 charges " + JSON.stringify(c1));
});

await check("fee + fixed installments by card: the fee enrols; the rest is billed in the set number of monthly installments", async () => {
  await price("cFeeFixed", { mode: "fee", feeCents: 2500, priceCents: 30000, installments: "fixed", count: 3 });
  stripeOn();
  try {
    const r = ok(await call("POST", "/standalone-enrollments", "s3", { courseId: "cFeeFixed" }), "request");
    expect(r.dueCents === 2500, "fee due " + JSON.stringify(r));
    ok(await call("POST", `/applications/${r.id}/fee-checkout`, "s3", {}), "checkout");
    await pay(lastSession().id);
    expect(enrolments(u("s3")) === "Fee Fixed Course:active", "enrolled");
    const inst = JSON.parse(one(`select json_agg(i.amount_cents order by i.installment_number) from tuition_installments i join tuition_payments p on p.id=i.payment_id where p.student_id='${u("s3")}' and p.charge_kind='tuition'`));
    expect(JSON.stringify(inst) === "[10000,10000,10000]", "3 x 100: " + JSON.stringify(inst));
    const le = ledger(u("s3"));
    expect(le.length === 1 && le[0].amount === 2500, "fee in the ledger " + JSON.stringify(le));
  } finally {
    stripeOff();
  }
});

await check("tuition switched off for the school: every course is free to enrol in, nothing is billed", async () => {
  await price("cPrice", { mode: "price", priceCents: 50000 });
  sql(`update schools set enabled_features = '{"tuition": false}'::jsonb where id='${u("sA")}'`);
  await new Promise((r) => setTimeout(r, 16000)); // the feature cache lives 15 s
  const list = ok(await call("GET", "/schools/sA/standalone-courses", null), "list");
  expect(list.courses.find((c) => c.id === "cPrice").pricing.mode === "free", "shown free");
  const r = ok(await call("POST", "/standalone-enrollments", "s3", { courseId: "cPrice" }), "enrol");
  expect(r.status === "enrolled" && charges(u("s3")).length === 0, "free, no charges " + JSON.stringify(charges(u("s3"))));
  sql(`update schools set enabled_features = '{}'::jsonb where id='${u("sA")}'`);
  await new Promise((r) => setTimeout(r, 16000));
});

// ── 7. Admissions emails (every admin + the owner, admin wording, link) ─────
function adminMails(id) {
  return emails.filter((m) => /admissions\?review=/.test(m.html ?? "") && (m.html ?? "").includes(id));
}
await check("admissions emails: a new application (guest and signed in) reaches every admin of THAT school and its owner once, in their language, naming the school, linking to it, in an admin's words", async () => {
  // Guest application.
  ok(await call("POST", "/guest-applications/send-code", null, { email: "app@x.test", schoolId: "sA" }), "code");
  const v = ok(await call("POST", "/guest-applications/verify-code", null, { email: "app@x.test", code: lastCode("app@x.test") }), "verify");
  const g = await call("POST", "/guest-applications", null, { verificationToken: v.verificationToken, firstName: "Ann", lastName: "Applicant", schoolId: "sA", programId: "pA" });
  expect(g.status === 201, "guest application " + show(g));
  await settle(500);
  const id = u(g.json.id);
  const to = adminMails(id).map((m) => m.to).sort();
  expect(JSON.stringify(to) === JSON.stringify(["admina2@x.test", "adminA@x.test", "owner@x.test"].sort()), "recipients " + JSON.stringify(to) + " / all: " + emails.map((m) => `${m.to}:${m.subject}`).join(" | "));
  const own = adminMails(id).find((m) => m.to === "owner@x.test");
  expect(/Nouvelle candidature à Alpha/.test(own.subject) && /Ann Applicant/.test(own.html) && /Diploma/.test(own.html), "owner's email in French: " + own.subject);
  expect(/Nueva solicitud en Alpha/.test(adminMails(id).find((m) => m.to === "admina2@x.test").subject), "admin away in Beta, in Spanish");
  expect(/New application to Alpha/.test(adminMails(id).find((m) => m.to === "adminA@x.test").subject), "admin in English");
  expect(!emails.some((m) => /^admin/i.test(m.to) && /Your application|has been updated/i.test(m.subject + (m.html ?? ""))), "applicant wording sent to an admin");
  expect(!emails.some((m) => m.to === "adminB@x.test"), "Beta's admin emailed");
  expect(n(`select count(*) from notifications where link like '%admissions?review=${id}%'`) === 3, "three in-app notifications");
  expect(n(`select count(*) from notifications where user_id='${u("adminB")}'`) === 0, "Beta's admin notified");
  // Signed in.
  emails.length = 0;
  const s = await call("POST", "/applications", "s3", { schoolId: "sA", programId: "pA" });
  expect(s.status === 201, "signed-in application " + show(s));
  await settle(500);
  expect(adminMails(u(s.json.id)).map((m) => m.to).sort().join() === ["admina2@x.test", "adminA@x.test", "owner@x.test"].sort().join(), "signed-in recipients " + adminMails(u(s.json.id)).map((m) => m.to));
});

await check("application fee paid twice by card (two tabs, both paid): the second payment isn't dropped without a word; THAT school's admins and owner are told once", async () => {
  sql(`insert into school_admission_settings (school_id, application_fee_enabled, application_fee_cents, application_fee_currency) values ('${u("sA")}', true, 2500, 'usd')
       on conflict (school_id) do update set application_fee_enabled = true, application_fee_cents = 2500, application_fee_currency = 'usd'`);
  stripeOn();
  try {
    ok(await call("POST", "/guest-applications/send-code", null, { email: "fee2@x.test", schoolId: "sA" }), "code");
    const v = ok(await call("POST", "/guest-applications/verify-code", null, { email: "fee2@x.test", code: lastCode("fee2@x.test") }), "verify");
    const g = await call("POST", "/guest-applications", null, { verificationToken: v.verificationToken, firstName: "Fay", lastName: "Fee", schoolId: "sA", programId: "pA" });
    expect(g.status === 201 && g.json.feeStatus === "awaiting_payment", "application with a fee " + show(g));
    ok(await call("POST", "/guest-applications/fee-checkout", null, { token: g.json.statusToken }), "tab 1");
    const s1 = lastSession();
    ok(await call("POST", "/guest-applications/fee-checkout", null, { token: g.json.statusToken }), "tab 2");
    const s2 = lastSession();
    expect(sessions.get(s1.id).status === "expired", "the first tab's session is closed: " + sessions.get(s1.id).status);
    await pay(s2.id);
    // Paid anyway (the first page was already submitting): Stripe took the money twice.
    await pay(s1.id, { force: true });
    await settle(400);
    expect(one(`select fee_status || ':' || fee_stripe_payment_intent_id from student_applications where id='${u(g.json.id)}'`) === `paid:pi_${s2.id}`, "the first payment is the fee");
    const told = (who) => n(`select count(*) from notifications where user_id='${u(who)}' and type='application_fee_paid_twice'`);
    expect(told("adminA") === 1 && told("owner") === 1 && told("adminA2") === 1, `admins and owner told: ${told("adminA")}/${told("owner")}/${told("adminA2")}`);
    expect(told("adminB") === 0, "Beta's admin told");
    expect(emails.some((m) => m.to === "owner@x.test" && /pi_|Fay Fee|25/.test(m.html ?? "")), "the owner's email names the payment");
    // Stripe retries the event: nobody is told twice.
    await sendEvent({ ...sessions.get(s1.id) });
    await settle(300);
    expect(told("adminA") === 1 && told("owner") === 1, "told again on a retried event");
  } finally {
    stripeOff();
  }
});

await check("admissions emails: enrollments (free, pending Zelle, paid by card) reach every admin and the owner once, with a link to the enrollment", async () => {
  await price("cFree", { mode: "free" });
  await price("cPrice", { mode: "price", priceCents: 50000 });
  await zelleOn();
  const f = await guestEnroll("free1@x.test", "cFree");
  await settle(500);
  const fm = adminMails(u(f.json.id));
  expect(fm.map((m) => m.to).sort().join() === ["admina2@x.test", "adminA@x.test", "owner@x.test"].sort().join() && fm.every((m) => /Free Course/.test(m.subject + m.html) && /Alpha/.test(m.html)), "free enrollment " + fm.map((m) => `${m.to}:${m.subject}`).join(" | "));
  expect(/Nouvelle inscription : Free Course/.test(fm.find((m) => m.to === "owner@x.test").subject), "owner in French");
  emails.length = 0;
  const z = await guestEnroll("zel1@x.test", "cPrice");
  await settle(500);
  const zm = adminMails(u(z.json.id));
  expect(zm.length === 3 && zm.every((m) => /Enrollment request|Demande d'inscription|Solicitud de matrícula/.test(m.subject) && /500/.test(m.html)), "pending Zelle " + zm.map((m) => `${m.to}:${m.subject}`).join(" | "));
  stripeOn();
  try {
    emails.length = 0;
    const c = await guestEnroll("card1@x.test", "cPrice");
    ok(await call("POST", "/guest-applications/fee-checkout", null, { token: c.json.statusToken }), "checkout");
    await pay(lastSession().id);
    await settle(500);
    const cm = adminMails(u(c.json.id));
    const done = cm.filter((m) => /New enrollment|Nouvelle inscription|Nueva matrícula/.test(m.subject));
    expect(done.length === 3 && done.every((m) => /500/.test(m.html)), "card enrollment " + cm.map((m) => `${m.to}:${m.subject}`).join(" | "));
  } finally {
    stripeOff();
  }
  expect(!emails.some((m) => m.to === "adminB@x.test"), "Beta emailed");
});

// ── 8. The money bugs fixed alongside ───────────────────────────────────────
async function cardCheckout(student, paymentId, extra = {}) {
  return call("POST", `/tuition-payments/${paymentId}/checkout-session`, student, { returnTo: "dashboard", ...extra });
}
await check("fixed plan: the same installment paid twice by card (two tabs) is recorded and applied to the next one, never dropped", async () => {
  ok(await call("POST", "/tuition-plans", "adminA", { courseId: "cA2", amountCents: 90000, currency: "usd", allowFullPayment: false, allowInstallments: true, installmentCount: 3 }), "fixed plan", 201);
  ok(await call("PUT", "/tuition/registration-fee", "adminA", { scope: "course", id: "cA2", amountCents: 0, currency: "usd" }), "no fee");
  ok(await call("POST", "/courses/cA2/enroll", "adminA", { studentId: "s3" }), "enrol", 201);
  const pay0 = one(`select id from tuition_payments where student_id='${u("s3")}' and charge_kind='tuition'`);
  const inst1 = one(`select id from tuition_installments where payment_id='${pay0}' and installment_number=1`);
  stripeOn();
  try {
    // Two sessions for installment 1, both paid (as Stripe does when two tabs are paid before either webhook).
    const a = { id: "cs_tab_a", object: "checkout.session", status: "complete", payment_status: "paid", amount_total: 30000, currency: "usd", payment_intent: "pi_tab_a", metadata: { tuition_payment_id: pay0, tuition_installment_id: inst1 } };
    const b = { ...a, id: "cs_tab_b", payment_intent: "pi_tab_b" };
    await sendEvent(a);
    await sendEvent(b);
    const le = ledger(u("s3"));
    expect(le.length === 2 && le.every((e) => e.amount === 30000), "second payment of the installment taken but not recorded: " + JSON.stringify(le));
    const st = await statementOf("s3");
    expect(usd(st).paidCents === 60000 && usd(st).outstandingCents === 30000, "applied to the next installment " + JSON.stringify(usd(st)));
    await sendEvent(b); // a replay of the second one
    expect(ledger(u("s3")).length === 2, "a replay recorded");
  } finally {
    stripeOff();
  }
});

await check("flexible plan: two checkouts at once can't overshoot (the earlier session is closed, one stays open); paid anyway -> recorded as credit and the school told", async () => {
  ok(await call("POST", "/tuition-plans", "adminA", { courseId: "cA2", amountCents: 120000, currency: "usd", allowFullPayment: true, allowInstallments: true, installmentMode: "flexible" }), "flex plan", 201);
  ok(await call("PUT", "/tuition/registration-fee", "adminA", { scope: "course", id: "cA2", amountCents: 0, currency: "usd" }), "no fee");
  ok(await call("POST", "/courses/cA2/enroll", "adminA", { studentId: "s3" }), "enrol", 201);
  const pid = one(`select id from tuition_payments where student_id='${u("s3")}' and charge_kind='tuition'`);
  stripeOn();
  try {
    const rs = await Promise.all([cardCheckout("s3", pid), cardCheckout("s3", pid)]);
    expect(rs.every((r) => r.status === 200), "checkouts " + rs.map(show).join(" "));
    const mine = [...sessions.values()].filter((s) => s.metadata.tuition_payment_id === pid);
    expect(mine.length === 2 && mine.filter((s) => s.status === "open").length === 1, "open sessions: " + mine.map((s) => s.status).join(","));
    const expired = mine.find((s) => s.status === "expired");
    expect((await pay(expired.id)).paid === false, "the closed session was paid");
    await pay(mine.find((s) => s.status === "open").id);
    const after = await cardCheckout("s3", pid, { amountCents: 100 });
    expect(after.status === 400, "checkout on a paid balance " + show(after));
    // A paid session whose webhook hasn't arrived yet blocks a new checkout.
    ok(await call("POST", "/tuition-plans", "adminA", { courseId: "cFree", amountCents: 10000, currency: "usd", allowFullPayment: true, allowInstallments: true, installmentMode: "flexible" }), "flex 3", 201);
    ok(await call("POST", "/courses/cFree/enroll", "adminA", { studentId: "s3" }), "enrol cFree", 201);
    const p3 = one(`select id from tuition_payments where student_id='${u("s3")}' and course_id='${u("cFree")}'`);
    ok(await cardCheckout("s3", p3, { amountCents: 4000 }), "pay 40");
    Object.assign(lastSession(), { status: "complete", payment_status: "paid", payment_intent: "pi_inflight" });
    const blocked = await cardCheckout("s3", p3, { amountCents: 4000 });
    expect(blocked.status === 409 && blocked.json.code === "payment_processing", "payment in flight " + show(blocked));
  } finally {
    stripeOff();
  }
  const st = await statementOf("s3");
  expect(usd(st).paidCents === 120000 && usd(st).creditCents === 0, "paid once " + JSON.stringify(usd(st)));
  // Across servers both could still be paid: the extra is credit, the school is told.
  stripeOn();
  try {
    ok(await call("POST", "/courses/cFree/enroll", "adminA", { studentId: "s2" }), "enrol s2", 201);
    const p2 = one(`select id from tuition_payments where student_id='${u("s2")}' and course_id='${u("cFree")}'`);
    const i2 = one(`select id from tuition_installments where payment_id='${p2}'`);
    const base = { object: "checkout.session", status: "complete", payment_status: "paid", amount_total: 10000, currency: "usd", metadata: { tuition_payment_id: p2, tuition_installment_id: i2, tuition_flexible: "true" } };
    await Promise.all([sendEvent({ ...base, id: "cs_x1", payment_intent: "pi_x1" }), sendEvent({ ...base, id: "cs_x2", payment_intent: "pi_x2" })]);
    await settle(400);
    const st2 = await statementOf("s2");
    const owed = st2.statement.items.find((i) => i.paymentId === p2);
    expect(owed.remainingCents === 0 && usd(st2).creditCents >= 10000, "credit " + JSON.stringify(usd(st2)));
    expect(n(`select count(*) from tuition_ledger_entries where reference in ('pi_x1','pi_x2')`) === 2, "both recorded");
    expect(n(`select count(*) from notifications where type='tuition_overpaid' and user_id='${u("owner")}'`) >= 1, "owner told");
  } finally {
    stripeOff();
  }
});

await check("a student of two schools sees only the active school's charges on their Tuition page", async () => {
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("s1")}', '${u("sB")}', 'student') on conflict do nothing;
       insert into tuition_payments (school_id, student_id, amount_cents, currency, payment_method, installment_count, status, provider, charge_kind) values
         ('${u("sA")}', '${u("s1")}', 1111, 'usd', 'full', 1, 'pending', 'manual', 'tuition'),
         ('${u("sB")}', '${u("s1")}', 2222, 'usd', 'full', 1, 'pending', 'manual', 'tuition')`);
  const a = ok(await call("GET", "/tuition-payments/me", "s1"), "at Alpha");
  expect(a.length === 1 && a[0].amountCents === 1111, "Alpha shows Beta's charge too: " + JSON.stringify(a.map((p) => p.amountCents)));
  ok(await call("POST", "/me/active-school", "s1", { schoolId: "sB" }), "switch to Beta");
  const b = ok(await call("GET", "/tuition-payments/me", "s1"), "at Beta");
  expect(b.length === 1 && b[0].amountCents === 2222, "Beta: " + JSON.stringify(b.map((p) => p.amountCents)));
  expect(ok(await call("GET", "/tuition-payments/me", "orph"), "no school").length === 0, "no school, no charges");
});

// ── 9. Deep sweep 2026-12-21: admissions and enrollment (each failed before its fix) ──
const feeOn = (cents = 2500) =>
  sql(`insert into school_admission_settings (school_id, application_fee_enabled, application_fee_cents, application_fee_currency) values ('${u("sA")}', true, ${cents}, 'usd')
       on conflict (school_id) do update set application_fee_enabled = true, application_fee_cents = ${cents}, application_fee_currency = 'usd'`);
async function guestApplication(email, extra = {}) {
  ok(await call("POST", "/guest-applications/send-code", null, { email, schoolId: "sA" }), "code " + email);
  const v = ok(await call("POST", "/guest-applications/verify-code", null, { email, code: lastCode(email) }), "verify " + email);
  return call("POST", "/guest-applications", null, { verificationToken: v.verificationToken, firstName: "Ann", lastName: "Applicant", schoolId: "sA", programId: "pA", ...extra });
}

await check("sweep: a signed-in account can't apply to a school that takes no applications (the apply page refuses it; so must the API)", async () => {
  const r = await call("POST", "/applications", "s3", { schoolId: "sB", courseIds: ["cB"] });
  expect(r.status === 409 && r.json.code === "applications_closed", "closed school " + show(r));
  await settle(300);
  expect(n(`select count(*) from student_applications where school_id='${u("sB")}'`) === 0, "an application was stored");
  expect(n(`select count(*) from notifications where user_id='${u("adminB")}'`) === 0 && !emails.some((m) => m.to === "adminB@x.test"), "Beta's admin was alerted");
  // Open school: still fine.
  ok(await call("POST", "/applications", "s3", { schoolId: "sA", programId: "pA" }), "open school", 201);
});

await check("sweep: applying by id to a draft course of the school is refused (the apply page lists published courses only)", async () => {
  const s = await call("POST", "/applications", "s3", { schoolId: "sA", courseIds: ["cDraftS"] });
  expect(s.status === 400, "signed in, draft " + show(s));
  const g = await guestApplication("drafty@x.test", { programId: null, courseIds: ["cDraftS"] });
  expect(g.status === 400, "guest, draft " + show(g));
  expect(n(`select count(*) from application_course_selections where course_id='${u("cDraftS")}'`) === 0, "a draft course was picked");
});

await check("sweep: approving the application of someone who is an ADMIN (the owner) here but working in another school as a student never demotes them", async () => {
  // The owner of Alpha also studies at Beta and is working there right now.
  sql(`update profiles set role='student', school_id='${u("sB")}' where id='${u("owner")}';
       insert into school_memberships (user_id, school_id, role) values ('${u("owner")}', '${u("sB")}', 'student') on conflict do nothing`);
  const app = ok(await call("POST", "/applications", "owner", { schoolId: "sA", programId: "pA" }), "owner applies", 201);
  const r = await call("PATCH", `/applications/${app.id}/status`, "adminA", { status: "approved", transferStudent: true });
  expect(r.status === 200, "approve " + show(r));
  expect(one(`select role from school_memberships where user_id='${u("owner")}' and school_id='${u("sA")}'`) === "admin", "the owner's Alpha membership became " + one(`select role from school_memberships where user_id='${u("owner")}' and school_id='${u("sA")}'`));
  expect(one(`select role from school_memberships where user_id='${u("owner")}' and school_id='${u("sB")}'`) === "student", "Beta membership kept");
  // A teacher at Beta who is a STUDENT of Alpha is admitted like any student of Alpha (not refused as "staff elsewhere").
  const mm = ok(await call("POST", "/applications", "mm", { schoolId: "sA", programId: "pA" }), "mm applies", 201);
  const m = await call("PATCH", `/applications/${mm.id}/status`, "adminA", { status: "approved" });
  expect(m.status === 200, "mm approve " + show(m));
  expect(one(`select role || '|' || school_id from profiles where id='${u("mm")}'`) === `teacher|${u("sB")}`, "mm still teaching at Beta");
  expect(one(`select role from school_memberships where user_id='${u("mm")}' and school_id='${u("sA")}'`) === "student", "mm a student of Alpha");
  expect(enrolments(u("mm")) === "Program One:active,Program Two:active", "mm enrolled " + enrolments(u("mm")));
});

await check("sweep: an application fee paid by card tells every admin of THAT school and its owner (by membership), naming the school, linking to the application", async () => {
  feeOn();
  stripeOn();
  try {
    const g = await guestApplication("cardfee@x.test");
    expect(g.status === 201 && g.json.feeStatus === "awaiting_payment", "application " + show(g));
    ok(await call("POST", "/guest-applications/fee-checkout", null, { token: g.json.statusToken }), "checkout");
    emails.length = 0;
    await pay(lastSession().id);
    await settle(500);
    const id = u(g.json.id);
    const rows = JSON.parse(one(`select coalesce(json_agg(json_build_object('u', user_id, 's', school_id, 'l', link)), '[]') from notifications where type='application_fee_paid'`));
    const who = rows.map((x) => A.toA.get(x.u) ?? x.u).sort();
    expect(JSON.stringify(who) === JSON.stringify(["adminA", "adminA2", "owner"].sort()), "recipients " + JSON.stringify(who));
    expect(rows.every((x) => x.s === u("sA")) && rows.every((x) => (x.l ?? "").includes(`review=${id}`)), "school and link " + JSON.stringify(rows));
    const own = emails.find((m) => m.to === "owner@x.test" && /Alpha/.test(m.subject + m.html));
    expect(own && /Ann Applicant/.test(own.html), "the owner's email names the applicant and school: " + emails.map((m) => `${m.to}:${m.subject}`).join(" | "));
  } finally {
    stripeOff();
  }
});

await check("sweep: a declined enrollment or a rejected application can't be paid any more (no checkout, no 'Pay now', open checkout closed, no Zelle mark or waiver)", async () => {
  await price("cPrice", { mode: "price", priceCents: 50000 });
  await zelleOn();
  stripeOn();
  try {
    const r = await guestEnroll("late@x.test", "cPrice");
    expect(r.status === 201 && r.json.status === "awaiting_payment", "pending " + show(r));
    ok(await call("POST", "/guest-applications/fee-checkout", null, { token: r.json.statusToken }), "checkout before the decline");
    const open = lastSession();
    ok(await call("PATCH", `/applications/${r.json.id}/status`, "adminA", { status: "rejected", rejectionReason: "Full" }), "decline");
    await settle(300);
    expect(sessions.get(open.id).status === "expired", "the open checkout still takes money: " + sessions.get(open.id).status);
    const co = await call("POST", "/guest-applications/fee-checkout", null, { token: r.json.statusToken });
    expect(co.status === 409 && co.json.code === "declined", "checkout after the decline " + show(co));
    const st = ok(await call("POST", "/guest-applications/status", null, { token: r.json.statusToken }), "status");
    expect(st.payment === null && st.fee.status !== "awaiting_payment", "the status page still asks for money: " + JSON.stringify({ payment: st.payment, fee: st.fee }));
    for (const p of ["fee-received", "waive-fee"]) {
      const x = await call("POST", `/applications/${r.json.id}/${p}`, "adminA", {});
      expect(x.status === 409 || x.status === 400, `${p} on a declined enrollment: ${show(x)}`);
    }
    expect(authUser("late@x.test") === "" && n(`select count(*) from tuition_ledger_entries`) === 0, "enrolled or recorded");
    // A rejected application with its fee unpaid: the same.
    feeOn();
    const g = await guestApplication("rej@x.test");
    ok(await call("PATCH", `/applications/${g.json.id}/status`, "adminA", { status: "rejected" }), "reject");
    const c2 = await call("POST", "/guest-applications/fee-checkout", null, { token: g.json.statusToken });
    expect(c2.status === 409 && c2.json.code === "declined", "rejected application checkout " + show(c2));
    const s2 = ok(await call("POST", "/guest-applications/status", null, { token: g.json.statusToken }), "status 2");
    expect(s2.payment === null, "rejected application status asks for money " + JSON.stringify(s2.payment));
    // Re-opened by the school: payable again.
    ok(await call("PATCH", `/applications/${g.json.id}/status`, "adminA", { status: "under_review" }), "re-open");
    ok(await call("POST", "/guest-applications/fee-checkout", null, { token: g.json.statusToken }), "payable again after re-opening");
  } finally {
    stripeOff();
  }
});

await check("sweep: the enrollment fee is charged once per school even when two fee courses were requested before either was paid", async () => {
  await price("cFeeFlex", { mode: "fee", feeCents: 5000, priceCents: 45000, installments: "flexible", payBy: "2027-06-30" });
  await price("cFeeFixed", { mode: "fee", feeCents: 2500, priceCents: 30000, installments: "fixed", count: 3 });
  const a = ok(await call("POST", "/standalone-enrollments", "s3", { courseId: "cFeeFlex" }), "first");
  const b = ok(await call("POST", "/standalone-enrollments", "s3", { courseId: "cFeeFixed" }), "second");
  expect(a.dueCents === 5000 && b.dueCents === 2500, "both pending " + JSON.stringify([a.dueCents, b.dueCents]));
  ok(await call("POST", `/applications/${a.id}/fee-received`, "adminA", { reference: "Z1" }), "first fee received");
  await settle(300);
  const row = appRow(b.id);
  expect(row.fee_status !== "awaiting_payment" && row.status === "approved", "the second request still asks for a second enrollment fee: " + JSON.stringify({ fee: row.fee_status, status: row.status, cents: row.fee_amount_cents }));
  expect(enrolments(u("s3")) === "Fee Fixed Course:active,Fee Flex Course:active", "enrolled " + enrolments(u("s3")));
  const ch = charges(u("s3"));
  expect(ch.filter((c) => c.kind === "registration").length === 1, "one registration charge " + JSON.stringify(ch));
  expect(ledger(u("s3")).reduce((s, e) => s + e.amount, 0) === 5000, "paid once " + JSON.stringify(ledger(u("s3"))));
  const co = await call("POST", `/applications/${b.id}/fee-checkout`, "s3", {});
  expect(co.status === 400, "a checkout for the second fee " + show(co));
});

await check("sweep: an invitation to a school that was deleted (archived) or suspended can't be accepted", async () => {
  const inv = ok(await call("POST", "/invitations", "adminA", { email: "tB@x.test", role: "teacher" }), "invite", 201).invitation;
  const before = one(`select role || '|' || school_id from profiles where id='${u("tB")}'`);
  for (const state of ["deleted_at = now(), is_active = false", "is_active = false"]) {
    sql(`update schools set ${state} where id='${u("sA")}'`);
    const g = await call("GET", `/invitations/accept/${inv.token}`, null);
    expect(g.status === 410 && g.json.code === "school_unavailable", `preview (${state}): ${show(g)}`);
    const r = await call("POST", `/invitations/accept/${inv.token}`, "tB", {});
    expect(r.status === 410 && r.json.code === "school_unavailable", `accept (${state}): ${show(r)}`);
    expect(one(`select role || '|' || school_id from profiles where id='${u("tB")}'`) === before, "tB moved into the closed school");
    expect(n(`select count(*) from school_memberships where user_id='${u("tB")}' and school_id='${u("sA")}'`) === 0, "membership in the closed school");
    sql(`update schools set deleted_at = null, is_active = true where id='${u("sA")}'`);
  }
  ok(await call("POST", `/invitations/accept/${inv.token}`, "tB", {}), "open again: accepted");
});

await check("sweep: a parent can be invited for a student of this school who is working in another school right now", async () => {
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("sB1")}', '${u("sA")}', 'student') on conflict do nothing`);
  const r = await call("POST", "/invitations", "adminA", { email: "newpar@x.test", role: "parent", studentId: "sB1" });
  expect(r.status === 201, "parent invitation for a two-school student " + show(r));
  // Not for a student of another school only.
  const x = await call("POST", "/invitations", "adminA", { email: "newpar2@x.test", role: "parent", studentId: "tB" });
  expect(x.status === 404, "parent invitation for someone who isn't a student here " + show(x));
});

await check("sweep: 'Copy account link' works for an admitted student who is working in another of their schools (sign-in link, never a set-up link)", async () => {
  const app = ok(await call("POST", "/applications", "sB1", { schoolId: "sA", programId: "pA" }), "sB1 applies", 201);
  ok(await call("PATCH", `/applications/${app.id}/status`, "adminA", { status: "approved", transferStudent: true }), "approve");
  ok(await call("POST", "/me/active-school", "sB1", { schoolId: "sB" }), "back to Beta");
  gw.generatedLinks.length = 0;
  const r = await call("POST", `/applications/${app.id}/account-link`, "adminA", {});
  expect(r.status === 200 && r.json.kind === "sign_in", "account link " + show(r));
  expect(!gw.generatedLinks.length, "a set-up link was made for a two-school account");
  // Someone no longer in the school at all: refused.
  sql(`delete from school_memberships where user_id='${u("sB1")}' and school_id='${u("sA")}'`);
  const gone = await call("POST", `/applications/${app.id}/account-link`, "adminA", {});
  expect(gone.status === 409 && gone.json.code === "not_in_school", "left the school " + show(gone));
});

await check("sweep: the applicant's status notices go through the shared delivery: they name the school (school_id, ?school= link) and are sent once", async () => {
  const app = ok(await call("POST", "/applications", "s3", { schoolId: "sA", programId: "pA" }), "apply", 201);
  ok(await call("PATCH", `/applications/${app.id}/status`, "adminA", { status: "under_review" }), "under review");
  await settle(300);
  const st = rowOf(`select row_to_json(x) from (select school_id, link, type from notifications where user_id='${u("s3")}' order by created_at desc limit 1) x`);
  expect(st && st.school_id === "sA" && /school=/.test(st.link ?? "") && st.type === "application_status", "status notice " + JSON.stringify(st));
  await Promise.all([1, 2].map(() => call("PATCH", `/applications/${app.id}/status`, "adminA", { status: "approved" })));
  await settle(400);
  const ap = JSON.parse(one(`select coalesce(json_agg(json_build_object('s', school_id, 'l', link)), '[]') from notifications where user_id='${u("s3")}' and type='application_approved'`));
  expect(ap.length === 1 && ap[0].s === u("sA") && /school=/.test(ap[0].l ?? ""), "approved notice " + JSON.stringify(ap));
});

await check("sweep: twenty at once: approve, mark Zelle received, one ticket, one invitation, Enroll on a priced course: each happens once", async () => {
  await price("cPrice", { mode: "price", priceCents: 50000 });
  await zelleOn();
  const app = ok(await call("POST", "/applications", "s3", { schoolId: "sA", programId: "pA" }), "apply", 201);
  const ap = await Promise.all(Array.from({ length: 20 }, () => call("PATCH", `/applications/${app.id}/status`, "adminA", { status: "approved" })));
  expect(ap.every((r) => r.status === 200), "approvals " + ap.map((r) => r.status).join());
  await settle(500);
  expect(n(`select count(*) from tuition_payments where student_id='${u("s3")}' and program_id='${u("pA")}'`) === 1, "program tuition billed more than once");
  expect(emails.filter((m) => m.to === "s3@x.test" && /congrat|admit/i.test(m.subject)).length === 1, "congratulations emails: " + emails.filter((m) => m.to === "s3@x.test").map((m) => m.subject).join(" | "));
  expect(n(`select count(*) from notifications where user_id='${u("s3")}' and type='application_approved'`) === 1, "approved notices");
  // Zelle marked received by many clicks at once.
  const r = await guestEnroll("race@x.test", "cPrice");
  const zs = await Promise.all(Array.from({ length: 20 }, () => call("POST", `/applications/${r.json.id}/fee-received`, "adminA", { reference: "ZR" })));
  expect(zs.filter((x) => x.status === 200).length === 1, "marked received " + zs.map((x) => x.status).join());
  const id = authUser("race@x.test");
  expect(n(`select count(*) from tuition_ledger_entries where student_id='${id}'`) === 1 && n(`select count(*) from tuition_payments where student_id='${id}'`) === 1, "ledger / charges more than once");
  // One ticket, twenty submits.
  const tk = await ticket("tick@x.test", "cFree");
  await price("cFree", { mode: "free" });
  const gs = await Promise.all(Array.from({ length: 20 }, () => call("POST", "/guest-enrollments", null, { verificationToken: tk, firstName: "T", lastName: "K", courseId: "cFree" })));
  expect(gs.filter((x) => x.status === 201).length === 1, "ticket used " + gs.map((x) => x.status).join());
  expect(n(`select count(*) from auth.users where lower(email)='tick@x.test'`) === 1, "accounts");
  // One invitation accepted twenty times.
  const inv = ok(await call("POST", "/invitations", "adminA", { email: "tB@x.test", role: "teacher" }), "invite", 201).invitation;
  emails.length = 0;
  const as = await Promise.all(Array.from({ length: 20 }, () => call("POST", `/invitations/accept/${inv.token}`, "tB", {})));
  expect(as.some((x) => x.status === 200), "accepted " + as.map((x) => x.status).join());
  await settle(500);
  expect(emails.filter((m) => m.to === "tb@x.test" || m.to === "tB@x.test").length <= 1 && n(`select count(*) from school_memberships where user_id='${u("tB")}' and school_id='${u("sA")}'`) === 1, "welcome emails / memberships");
  // Enroll on a priced course, twenty clicks: one request.
  const es = await Promise.all(Array.from({ length: 20 }, () => call("POST", "/standalone-enrollments", "s1", { courseId: "cPrice" })));
  expect(es.every((x) => x.status === 200 || x.status === 201 || x.status === 429), "enroll answers " + es.map((x) => x.status).join());
  expect(n(`select count(*) from student_applications where kind='enrollment' and applicant_id='${u("s1")}' and enroll_course_id='${u("cPrice")}'`) === 1, "requests");
});

// ── 10. The owner's decisions after the 2026-12-21 sweep (each failed before its change) ──
await check("decision: a rejected application can't be approved directly; re-opened first, then it can", async () => {
  const app = ok(await call("POST", "/applications", "s3", { schoolId: "sA", programId: "pA" }), "apply", 201);
  ok(await call("PATCH", `/applications/${app.id}/status`, "adminA", { status: "rejected", rejectionReason: "Incomplete" }), "reject");
  for (const body of [{ status: "approved" }, { status: "approved", waiveFee: true }]) {
    const r = await call("PATCH", `/applications/${app.id}/status`, "adminA", body);
    expect(r.status === 409 && r.json.code === "application_rejected", "approve a rejected application " + show(r));
  }
  // Bulk approve runs the same handler.
  const b = await call("POST", "/bulk/applications/status", "adminA", { ids: [app.id], status: "approved" });
  expect(b.status >= 400 || JSON.stringify(b.json).includes("application_rejected"), "bulk approve " + show(b));
  expect(one(`select status from student_applications where id='${u(app.id)}'`) === "rejected", "status changed");
  expect(enrolments(u("s3")) === "", "enrolled " + enrolments(u("s3")));
  ok(await call("PATCH", `/applications/${app.id}/status`, "adminA", { status: "under_review" }), "re-open");
  const a = ok(await call("PATCH", `/applications/${app.id}/status`, "adminA", { status: "approved" }), "approve after re-opening");
  expect(a.status === "approved" && enrolments(u("s3")).includes("Program One"), "approved " + enrolments(u("s3")));
});

await check("decision: a stranger can't lock someone else's address out of email codes (asking, guessing), and floods still stop", async () => {
  const at = (ip) => ({ "X-Forwarded-For": ip });
  const ask = (email, ip, extra = {}) => call("POST", "/guest-applications/send-code", null, { email, schoolId: "sA", ...extra }, at(ip));
  const check6 = (email, code, ip) => call("POST", "/guest-applications/verify-code", null, { email, code }, at(ip));
  const age = (email) => sql(`update application_email_codes set created_at = created_at - interval '61 seconds' where email='${email}'`);
  const V = "victim@x.test", STRANGER = "10.201.0.1", VICTIM = "10.201.0.2";
  // The stranger asks first; the victim can still ask at once.
  ok(await ask(V, STRANGER), "stranger asks");
  ok(await ask(V, VICTIM), "the victim asks right after a stranger did");
  // The stranger uses up their own five an hour; the victim still gets codes.
  for (let i = 0; i < 4; i++) { age(V); ok(await ask(V, STRANGER), `stranger ${i + 2}`); }
  age(V);
  const six = await ask(V, STRANGER);
  expect(six.status === 429 && six.json.code === "too_many_codes", "stranger's 6th " + show(six));
  ok(await ask(V, VICTIM), "the victim asks again after the stranger's five");
  const code = lastCode(V);
  const wrong = String((Number(code) + 1) % 1000000).padStart(6, "0");
  // Guesses from the stranger (who asked) and from someone who never asked don't burn the victim's code.
  for (let i = 0; i < 6; i++) await check6(V, wrong, STRANGER);
  const third = [];
  for (let i = 0; i < 4; i++) third.push((await check6(V, wrong, "10.201.0.3")).status);
  expect(third.join() === "400,400,429,429", "a stranger who never asked gets a small budget: " + third);
  const v = await check6(V, code, VICTIM);
  expect(v.status === 200 && v.json.verificationToken, "the victim's own code after strangers guessed " + show(v));
  // Someone who switched networks (phone off Wi-Fi) can still type the code they got.
  sql(`delete from application_email_codes where email='mover@x.test'`);
  ok(await ask("mover@x.test", "10.201.0.4"), "mover asks");
  const mv = await check6("mover@x.test", lastCode("mover@x.test"), "10.201.0.5");
  expect(mv.status === 200, "code typed from another network " + show(mv));
  // Floods still stop: at most 15 an hour per address, whoever asks.
  const F = "flood@x.test";
  const st = [];
  for (let ip = 1; ip <= 4; ip++) for (let i = 0; i < 5; i++) { age(F); st.push((await ask(F, `10.202.${ip}.1`)).status); }
  expect(st.filter((x) => x === 200).length === 15 && st.slice(15).every((x) => x === 429), "flood " + st.join());
  // The enroll codes follow the same rules.
  const E = "enrollee@x.test";
  ok(await call("POST", "/guest-applications/send-code", null, { email: E, purpose: "enroll", courseId: "cFree" }, at(STRANGER)), "stranger asks an enroll code");
  ok(await call("POST", "/guest-applications/send-code", null, { email: E, purpose: "enroll", courseId: "cFree" }, at(VICTIM)), "the person asks at once");
});

await check("decision: staff, teachers and parents of another school (and a role with no school) can apply here as students; they keep their roles elsewhere and get nothing more here", async () => {
  const roles = (who) => one(`select string_agg(school_id::text || ':' || role, ',' order by role, school_id) from school_memberships where user_id='${u(who)}'`);
  const before = { tB: roles("tB"), pX: roles("pX"), adminB: roles("adminB") };
  // A guest application with a Beta admin's email: attached to that account, admitted as a student here.
  const g = await guestApplication("adminb@x.test");
  ok(await call("PATCH", `/applications/${g.json.id}/status`, "adminA", { status: "approved", existingAccountConfirmed: true }), "guest with a Beta admin's email");
  expect(one(`select role from school_memberships where user_id='${u("adminB")}' and school_id='${u("sA")}'`) === "student", "guest adminB a student of Alpha");
  expect(n(`select count(*) from auth.users where lower(email)='adminb@x.test'`) === 1, "a second account");
  for (const who of ["tB", "pX", "adminB", "orph"]) {
    const app = ok(await call("POST", "/applications", who, { schoolId: "sA", programId: "pA" }), `${who} applies`, 201);
    const r = await call("PATCH", `/applications/${app.id}/status`, "adminA", { status: "approved" });
    expect(r.status === 200, `${who} approved: ${show(r)}`);
    expect(one(`select role from school_memberships where user_id='${u(who)}' and school_id='${u("sA")}'`) === "student", `${who} a student of Alpha`);
    expect(enrolments(u(who)).includes("Program One:active"), `${who} enrolled ` + enrolments(u(who)));
  }
  // Their roles elsewhere and the school they work in stay.
  expect(one(`select role || '|' || school_id from profiles where id='${u("tB")}'`) === `teacher|${u("sB")}`, "tB moved");
  expect(one(`select role || '|' || school_id from profiles where id='${u("adminB")}'`) === `admin|${u("sB")}`, "adminB moved");
  for (const who of ["tB", "pX", "adminB"]) expect(before[who].split(",").every((m) => roles(who).includes(m)), `${who} lost a role: ${before[who]} -> ${roles(who)}`);
  expect(n(`select count(*) from parent_student_links where parent_id='${u("pX")}'`) === 1, "pX's child link");
  // A role with no school starts working here as a student.
  expect(one(`select role || '|' || school_id from profiles where id='${u("orph")}'`) === `student|${u("sA")}`, "orph " + one(`select role || '|' || coalesce(school_id::text,'-') from profiles where id='${u("orph")}'`));
  // Nothing of Alpha's staff side for them.
  ok(await call("POST", "/me/active-school", "tB", { schoolId: "sA" }), "tB switches to Alpha");
  for (const [m, p] of [["GET", "/admissions/settings"], ["GET", "/accounting/summary"], ["GET", "/courses/cA/students"], ["POST", "/invitations"]]) {
    const x = await call(m, p, "tB", m === "GET" ? undefined : { email: "x@x.test", role: "teacher" });
    expect(x.status === 403 || x.status === 401, `tB ${m} ${p} in Alpha: ${show(x)}`);
  }
  const mine = ok(await call("GET", "/applications", "tB"), "tB's applications");
  expect(mine.every((a) => !a.applicantEmail), "tB sees the admissions list");
  // Platform accounts are still refused.
  const sp = await call("POST", "/applications", "sup", { schoolId: "sA", programId: "pA" });
  if (sp.status === 201) {
    const r = await call("PATCH", `/applications/${sp.json.id}/status`, "adminA", { status: "approved" });
    expect(r.status === 409 && r.json.code === "platform_account", "supervisor admitted " + show(r));
  }
  expect(n(`select count(*) from school_memberships where user_id='${u("sup")}'`) === 0, "supervisor got a membership");
});

await check("decision: an enrollment (registration) fee is 0 or at least 0.50", async () => {
  for (const [scope, id] of [["course", "cFree"], ["school", undefined], ["program", "pA"]]) {
    for (const cents of [1, 49]) {
      const r = await call("PUT", "/tuition/registration-fee", "adminA", { scope, id, amountCents: cents, currency: "usd" });
      expect(r.status === 400 && r.json.code === "fee_below_minimum", `${scope} ${cents}: ${show(r)}`);
    }
    for (const cents of [0, 50]) ok(await call("PUT", "/tuition/registration-fee", "adminA", { scope, id, amountCents: cents, currency: "usd" }), `${scope} ${cents}`);
  }
});

await check("guest enrolment into an address taken by an unconfirmed sign-up: the stranger's password stops working", async () => {
  const squat = "11111111-2222-4333-8444-666666666666";
  const pw = () => sql(`select encrypted_password from auth.users where id='${squat}'`).trim();
  sql(`insert into auth.users (id, email, encrypted_password, email_confirmed_at) values ('${squat}', 'vera@x.test', encode(sha256('strangers-password'::bytea), 'hex'), null);
       insert into profiles (id, email, first_name) values ('${squat}', 'vera@x.test', 'Not Vera') on conflict (id) do update set email = excluded.email`);
  const before = pw();
  const r = await guestEnroll("vera@x.test", "cFree");
  expect(r.status < 300, "enrolled " + show(r));
  expect(pw() !== before && pw().length > 0, "the stranger's password was replaced");
});

await check("the course is gone since they asked (moved into a program, deleted, or its school closed): nothing can be paid for it, and its page asks for nothing; put back, it can", async () => {
  await price("cPrice", { mode: "price", priceCents: 50000 });
  stripeOn();
  try {
    const page = async (r) => ok(await call("POST", "/guest-applications/status", null, { token: r.json.statusToken }), "page");
    const go = (r) => call("POST", "/guest-applications/fee-checkout", null, { token: r.json.statusToken });
    const c = u("cPrice"), school = u("sA");
    for (const [i, [what, gone, back]] of [
      ["in a program", `update courses set program_id='${u("pA")}' where id='${c}'`, `update courses set program_id=null where id='${c}'`],
      ["suspended", `update schools set is_active=false where id='${school}'`, `update schools set is_active=true where id='${school}'`],
      ["archived", `update schools set deleted_at=now() where id='${school}'`, `update schools set deleted_at=null where id='${school}'`],
      ["deleted", `delete from courses where id='${c}'`, ""],
    ].entries()) {
      const r = await guestEnroll(`gone${i}@x.test`, "cPrice"); expect(r.status === 201, show(r));
      const mine = i === 0 ? ok(await call("POST", "/standalone-enrollments", "s1", { courseId: "cPrice" }), "signed in", 201) : null;
      const made = sessions.size;
      sql(gone);
      const x = await go(r), v = await page(r), y = mine && (await call("POST", `/applications/${mine.id}/fee-checkout`, "s1", {}));
      if (back) sql(back);
      expect(x.status === 409 && x.json.code === "no_longer_available" && (!y || y.json.code === "no_longer_available") && sessions.size === made, `${what}: ${show(x)} ${y ? show(y) : ""}`);
      expect(v.noLongerAvailable === true && v.payment === null, `${what}: page ${JSON.stringify(v).slice(0, 400)}`);
      if (back) { ok(await go(r), what + ": back"); expect((await page(r)).noLongerAvailable === false, "back"); }
    }
  } finally { stripeOff(); sql(`update schools set is_active=true, deleted_at=null where id='${u("sA")}'`); }
});

await check("the database doesn't say whether they paid the enrollment fee before: they aren't asked for it again, and a guest's confirmation isn't used up", async () => {
  await price("cFeeFlex", { mode: "fee", feeCents: 5000, priceCents: 60000, installments: "flexible" });
  await price("cFeeFixed", { mode: "fee", feeCents: 5000, priceCents: 60000, installments: "fixed" });
  const a = ok(await call("POST", "/standalone-enrollments", "s1", { courseId: "cFeeFlex" }), "first", 201);
  ok(await call("POST", `/applications/${a.id}/fee-received`, "adminA", {}), "paid");
  const failing = async (rx, fn) => { ctx.allow500(); let hits = 0; gw.failRest = (m, p) => { const f = rx.test(`${m} ${p}`); if (f) hits++; return f; }; try { return await fn(); } finally { gw.failRest = null; expect(hits > 0, "the fault was never met " + rx); } };
  const r = await failing(/^GET \/tuition_payments\?.*charge_kind/, () => call("POST", "/standalone-enrollments", "s1", { courseId: "cFeeFixed" }));
  expect(r.status >= 500, "asked for the fee a second time: " + show(r));
  expect(ok(await call("POST", "/standalone-enrollments", "s1", { courseId: "cFeeFixed" }), "again", 201).status === "enrolled", "enrolled without paying again");
  // A guest: whichever lookup fails after the confirmation was claimed.
  const tk = await ticket("lookup@x.test", "cFeeFlex");
  const send = () => call("POST", "/guest-enrollments", null, { verificationToken: tk, firstName: "Gina", lastName: "Guest", courseId: "cFeeFlex", locale: "en" });
  const g = await failing(/^GET \/(tuition_plans|registration_fees)/, send); expect(g.status >= 500, show(g));
  const again = await send(); expect(again.status === 201 && again.json.status === "awaiting_payment", "the confirmation was used up by the failure: " + show(again));
});

await check("each database request failing in turn: a guest's enrollment, free and paid, is made whole or can be sent again", async () => {
  await price("cPrice", { mode: "price", priceCents: 50000 }); await price("cFree", { mode: "free" }); ctx.allow500();
  const wrong = [];
  for (const course of ["cPrice", "cFree"]) {
    let k = 0;
    for (; k < 120; k++) {
      const email = `walk${course}${k}@x.test`.toLowerCase(), ip = { "X-Forwarded-For": `10.61.${course === "cFree" ? 1 : 2}.${k + 1}` };
      ok(await call("POST", "/guest-applications/send-code", null, { email, schoolId: "sA", locale: "en" }, ip), "send code");
      const tk = ok(await call("POST", "/guest-applications/verify-code", null, { email, code: lastCode(email) }, ip), "verify").verificationToken; let i = 0, hit = null;
      const send = () => call("POST", "/guest-enrollments", null, { verificationToken: tk, firstName: "Gina", lastName: "Guest", courseId: course, locale: "en" }, ip);
      gw.fault = (service, m, p) => { if (service !== "rest" || i++ !== k) return false; hit = `${m} ${p.split("?")[0]}`; return "fail"; };
      let r; try { r = await send(); } finally { gw.fault = null; }
      await settle(60); if (!hit) break;
      const again = r.status < 300 ? r : await send();
      const id = authUser(email), kept = n(`select count(*) from student_applications where applicant_email='${email}' and status not in ('rejected')`);
      if (again.status >= 300 || kept !== 1 || (course === "cFree" && again.json.status === "enrolled" && !enrolments(id))) wrong.push(`${course} #${k} ${hit}: ${r.status}, then ${show(again).slice(0, 170)}, ${kept} stored`);
    }
    expect(k > 5 && k < 120, `${course}: ${k} walked`);
  }
  expect(!wrong.length, "\n   " + wrong.join("\n   "));
});

const failed = ctx.finish();
https.request = realHttpsRequest;
fakeStripe.close();
process.exit(failed ? 1 : 0);
