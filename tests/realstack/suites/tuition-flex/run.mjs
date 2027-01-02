// Flexible installments ("as many payments as the family wants"):
// flexible-installments.sql + POST /tuition-plans installmentMode, billing,
// partial payments by every path (admin record, Zelle, card), overpayment,
// concurrency, fixed plans unchanged, switching mode, the hierarchy rule
// (a course inside a program has no price of its own), reminders, receipts,
// exports, and the awkward accounts (CLAUDE.md rule 2).
//   node suites/tuition-flex/run.mjs [filter]
//
// Card payments: the real Stripe SDK runs in-process; its HTTPS calls to
// api.stripe.com are answered by a small local server (no network), and
// webhooks are signed with a test secret exactly as Stripe signs them.
import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import { makeCtx } from "../../realctx.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

function seedObject() {
  const S = coreSeed();
  S.profiles.push(
    { id: "mm", role: "teacher", school_id: "sB", first_name: "Max", last_name: "Multi", email: "mm@x.test" },
    { id: "pX", role: "parent", school_id: "sB", first_name: "Paz", last_name: "Elsewhere", email: "px@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "orph", role: "teacher", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
    { id: "s4", role: "student", school_id: "sA", first_name: "Fay", last_name: "Four", email: "s4@x.test" },
  );
  S.programs = [
    { id: "pA", school_id: "sA", name: "Diploma Flex" },
    { id: "pF", school_id: "sA", name: "Diploma Fixed" },
    { id: "pB", school_id: "sB", name: "Beta Diploma" },
  ];
  S.courses.push(
    { id: "cP1", school_id: "sA", teacher_id: "tA", title: "Flex One", is_published: true, program_id: "pA" },
    { id: "cP2", school_id: "sA", teacher_id: "tA", title: "Flex Two", is_published: true, program_id: "pA" },
    { id: "cF1", school_id: "sA", teacher_id: "tA", title: "Fixed One", is_published: true, program_id: "pF" },
    { id: "cS", school_id: "sA", teacher_id: "tA", title: "Short Course", is_published: true },
    { id: "cPB", school_id: "sB", teacher_id: "tB", title: "Beta In Program", is_published: true, program_id: "pB" },
  );
  S.parent_student_links.push({ id: "lX", parent_id: "pX", student_id: "s1" });
  return S;
}

const ctx = await makeCtx({
  name: "tuition-flex",
  seedObject,
  afterSeed: () => {
    // adminA owns Alpha (payment details are the owner's to set: lib/ownerPowers.ts).
    ctx.sql(`update schools set owner_id = '${ctx.A.toU.get("adminA")}' where id = '${ctx.A.toU.get("sA")}'`);
    // The schools' admins confirmed their email: payout changes wait for it (lib/emailGate.ts, suites/ownership-transfer).
    ctx.sql(`update profiles p set email_verified_at = now(), email_verified_address = lower(u.email) from auth.users u where u.id = p.id and p.role = 'admin'`);
    ctx.sql(`insert into school_memberships (user_id, school_id, role) values ('${ctx.A.toU.get("mm")}', '${ctx.A.toU.get("sA")}', 'student') on conflict (user_id, school_id) do update set role = excluded.role;
             insert into platform_supervisor_permissions (user_id, permissions) values ('${ctx.A.toU.get("sup")}', array['schools.toggle_active']) on conflict (user_id) do update set permissions = excluded.permissions;`);
  },
});
const { call, check, expect, ok, show, sql, A, base } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const member = (user, school, role) => sql(`insert into school_memberships (user_id, school_id, role) values ('${u(user)}', '${u(school)}', '${role}') on conflict (user_id, school_id) do update set role = excluded.role`);
const activate = (user, school, role) => sql(`update profiles set school_id = '${u(school)}', role = '${role}' where id = '${u(user)}'`);
const AWKWARD = ["mm", "pX", "sup", "orph"];

const FLEX = { programId: "pA", amountCents: 120000, currency: "usd", allowFullPayment: false, allowInstallments: true, installmentMode: "flexible" };
const setPlan = (body, who = "adminA") => call("POST", "/tuition-plans", who, body);
const enroll = (course, student) => call("POST", `/courses/${course}/enroll`, "adminA", { studentId: student });
const charges = (student) =>
  JSON.parse(one(`select coalesce(json_agg(json_build_object('id', p.id, 'method', p.payment_method, 'count', p.installment_count, 'amount', p.amount_cents, 'status', p.status,
      'inst', (select json_agg(json_build_object('id', i.id, 'n', i.installment_number, 'amount', i.amount_cents, 'due', i.due_date, 'status', i.status) order by i.installment_number) from tuition_installments i where i.payment_id = p.id))
      order by p.created_at), '[]') from tuition_payments p where p.student_id = '${u(student)}' and p.charge_kind = 'tuition'`));
const statement = async (student = "s1") => ok(await call("GET", `/accounting/students/${student}/statement`, "adminA"), "statement");
const usd = (st) => st.statement.totals.find((x) => x.currency === "usd") ?? { outstandingCents: 0, paidCents: 0, creditCents: 0, billedCents: 0 };
const record = (amountCents, extra = {}, student = "s1", who = "adminA") =>
  call("POST", `/accounting/students/${student}/ledger`, who, { kind: "payment", amountCents, method: "cash", ...extra });

async function flexBilled(student = "s1", plan = {}) {
  ok(await setPlan({ ...FLEX, ...plan }), "flexible plan", 201);
  ok(await enroll("cP1", student), "enrol", 201);
  const c = charges(student);
  expect(c.length === 1, `one charge: ${JSON.stringify(c)}`);
  return c[0];
}

// ── Stripe, in-process: api.stripe.com -> a local fake; signed webhooks ─────
const stripeCalls = [];
let sessionSeq = 0;
const fakeStripe = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const params = new URLSearchParams(body);
    stripeCalls.push({ method: req.method, path: req.url, account: req.headers["stripe-account"], params: Object.fromEntries(params) });
    sessionSeq += 1;
    res.writeHead(200, { "Content-Type": "application/json", "Request-Id": `req_${sessionSeq}` });
    res.end(JSON.stringify({ id: `cs_test_${sessionSeq}`, object: "checkout.session", url: `https://checkout.stripe.test/cs_test_${sessionSeq}` }));
  });
});
await new Promise((r) => fakeStripe.listen(0, "127.0.0.1", r));
const fakePort = fakeStripe.address().port;
const realHttpsRequest = https.request;
https.request = function (opts, ...rest) {
  if (opts && typeof opts === "object" && !(opts instanceof URL) && opts.host === "api.stripe.com") {
    const req = http.request({ host: "127.0.0.1", port: fakePort, path: opts.path, method: opts.method, headers: opts.headers }, ...rest);
    // The SDK writes its body on the TLS 'secureConnect' event.
    req.once("socket", (sock) => (sock.connecting ? sock.once("connect", () => sock.emit("secureConnect")) : setImmediate(() => sock.emit("secureConnect"))));
    return req;
  }
  return realHttpsRequest.call(this, opts, ...rest);
};
const WHSEC = "whsec_realstack_test";
function stripeOn() {
  process.env.STRIPE_SECRET_KEY = "sk_test_realstack";
  process.env.STRIPE_WEBHOOK_SECRET = WHSEC;
  sql(`update schools set stripe_connect_account_id = 'acct_alpha', stripe_connect_charges_enabled = true where id = '${u("sA")}';
       update schools set stripe_connect_account_id = 'acct_beta', stripe_connect_charges_enabled = true where id = '${u("sB")}'`);
}
function stripeOff() {
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
}
let piSeq = 0;
async function webhook({ paymentId, installmentId, amount, account = "acct_alpha", pi }) {
  const event = {
    id: `evt_${++piSeq}`, object: "event", type: "checkout.session.completed", account,
    data: { object: { id: `cs_paid_${piSeq}`, object: "checkout.session", payment_status: "paid", amount_total: amount, currency: "usd",
      payment_intent: pi ?? `pi_${piSeq}`, metadata: { tuition_payment_id: u(paymentId), tuition_installment_id: u(installmentId) } } },
  };
  const payload = JSON.stringify(event);
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", WHSEC).update(`${ts}.${payload}`).digest("hex");
  const r = await fetch(`${base}/stripe/webhook`, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${ts},v1=${sig}` }, body: payload });
  await ctx.settle(150);
  return { status: r.status, text: await r.text(), pi: event.data.object.payment_intent };
}

// ── 1. The plan ──────────────────────────────────────────────────────────────
await check("flexible plan: saved explicitly, read back by every price screen; bad combinations refused", async () => {
  const p = ok(await setPlan({ ...FLEX, balanceDueDate: "2027-06-30" }), "save", 201);
  expect(p.installmentMode === "flexible" && p.balanceDueDate === "2027-06-30" && p.installmentCount === 1 && p.allowFullPayment === true, "mapped: " + JSON.stringify(p));
  expect(one(`select installment_mode || '|' || allow_full_payment || '|' || installment_count || '|' || balance_due_date from tuition_plans where program_id = '${u("pA")}'`) === "flexible|true|1|2027-06-30", "row");
  const list = ok(await call("GET", "/tuition-plans?programId=pA", "adminA"), "GET plans");
  expect(list[0].installmentMode === "flexible", "GET /tuition-plans: " + JSON.stringify(list));
  const pricing = ok(await call("GET", "/tuition/pricing", "adminA"), "pricing");
  const pr = pricing.programs.find((x) => x.id === "pA");
  expect(pr.plan.installmentMode === "flexible" && pr.plan.balanceDueDate === "2027-06-30", "pricing: " + JSON.stringify(pr));
  const pub = ok(await call("GET", "/schools/sA/admissions/public", null), "public prices");
  const pp = JSON.stringify(pub);
  expect(/"installmentMode":"flexible"/.test(pp), "public price shows flexible: " + pp.slice(0, 300));
  const bad = [
    [{ ...FLEX, installmentMode: "weird" }, "mode"],
    [{ ...FLEX, allowInstallments: false }, "flexible without installments"],
    [{ ...FLEX, installmentMode: "fixed", installmentCount: 3, balanceDueDate: "2027-01-01" }, "pay-by date on a fixed plan"],
    [{ ...FLEX, balanceDueDate: "2027-02-30" }, "not a calendar day"],
    [{ ...FLEX, balanceDueDate: "1999-12-31" }, "date out of range"],
    [{ ...FLEX, installmentMode: "fixed", installmentCount: 500 }, "500 installments"],
    [{ ...FLEX, installmentMode: "fixed", installmentCount: 2.5 }, "2.5 installments"],
  ];
  for (const [b, what] of bad) {
    const r = await setPlan(b);
    expect(r.status === 400, `${what}: ${show(r)}`);
  }
  expect(one(`select installment_mode || '|' || balance_due_date from tuition_plans where program_id = '${u("pA")}'`) === "flexible|2027-06-30", "refused saves changed nothing");
  // The database refuses bad rows too (a direct write, not through the API).
  for (const q of [
    `update tuition_plans set installment_count = 3 where program_id = '${u("pA")}'`,
    `update tuition_plans set installment_mode = 'fixed' where program_id = '${u("pA")}'`,
    `update tuition_plans set allow_full_payment = false where program_id = '${u("pA")}'`,
  ]) {
    let refused = false;
    try { sql(q); } catch { refused = true; }
    expect(refused, "database accepted: " + q);
  }
});

// ── 2. Billing ───────────────────────────────────────────────────────────────
await check("flexible charge: billed once for the whole amount, no schedule; enrolling again or in a sibling course adds nothing", async () => {
  const c = await flexBilled("s1", { balanceDueDate: "2027-06-30" });
  expect(c.method === "flexible" && c.count === 1 && c.amount === 120000, "charge " + JSON.stringify(c));
  expect(c.inst.length === 1 && c.inst[0].amount === 120000 && c.inst[0].due === "2027-06-30", "one installment, due by the plan's date: " + JSON.stringify(c.inst));
  ok(await enroll("cP1", "s1"), "again", 201);
  ok(await enroll("cP2", "s1"), "sibling course", 201);
  ok(await call("POST", "/programs/pA/enroll-student", "adminA", { studentId: "s1" }), "program enrol");
  expect(charges("s1").length === 1, "still one charge: " + JSON.stringify(charges("s1")));
  // Parallel enrolments of another student: one charge.
  await Promise.all([enroll("cP1", "s2"), enroll("cP2", "s2"), call("POST", "/programs/pA/enroll-student", "adminA", { studentId: "s2" })]);
  expect(charges("s2").length === 1, "parallel enrolments billed twice: " + JSON.stringify(charges("s2")));
  const st = await statement("s1");
  const item = st.statement.items[0];
  expect(item.flexible === true && item.installmentCount === 1 && item.dueDate === "2027-06-30" && item.remainingCents === 120000, "statement item " + JSON.stringify(item));
  expect(st.statement.status === "owing" && !st.statement.isOverdue, "not overdue before the date: " + st.statement.status);
});

await check("flexible with no pay-by date: never overdue; a past pay-by date makes it overdue", async () => {
  const c = await flexBilled("s1");
  expect(c.inst[0].due === null, "no due date: " + JSON.stringify(c.inst));
  sql(`update tuition_payments set created_at = now() - interval '400 days' where id = '${u(c.id)}'`);
  const st = await statement("s1");
  expect(!st.statement.isOverdue && st.statement.status === "owing" && st.statement.nextDue.dueDate === null, "no date = never overdue: " + JSON.stringify(st.statement).slice(0, 300));
  // The database keeps "no due date" to flexible charges.
  let refused = false;
  try { sql(`update tuition_installments set due_date = null where payment_id in (select id from tuition_payments where payment_method <> 'flexible' limit 1)`); } catch { refused = true; }
  const fixedRows = one(`select count(*) from tuition_payments where payment_method <> 'flexible'`);
  expect(refused || fixedRows === "0", "a fixed installment lost its due date");
  ok(await setPlan({ ...FLEX, balanceDueDate: "2020-01-31" }), "past date", 201);
  ok(await enroll("cP1", "s2"), "enrol s2", 201);
  const st2 = await statement("s2");
  expect(st2.statement.isOverdue && st2.statement.status === "overdue" && usd(st2).overdueCents === 120000, "past pay-by date: " + JSON.stringify(st2.statement.totals));
});

// ── 3. Paying it, every way ──────────────────────────────────────────────────
await check("partial payments by admin record, Zelle and card reduce the balance; at 0 it is paid", async () => {
  const c = await flexBilled("s1");
  const instId = c.inst[0].id;
  // Admin records cash.
  const r1 = ok(await record(20000), "cash 200", 201);
  expect(usd(r1.statement ? { statement: r1.statement } : await statement()).outstandingCents === 100000, "after cash");
  expect(r1.appliedTo.length === 1 && !/installment/i.test(r1.appliedTo[0].label), "applied label: " + JSON.stringify(r1.appliedTo));
  // Zelle: the student reports 300, the admin confirms it.
  ok(await call("PUT", "/accounting/zelle/settings", "adminA", { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "" }), "zelle on");
  const info = ok(await call("GET", "/zelle/pay-info", "s1"), "pay-info");
  expect(info.available && info.amounts.outstandingCents === 100000, "pay-info amounts: " + JSON.stringify(info.amounts));
  const rep = ok(await call("POST", "/zelle/reports", "s1", { purpose: "tuition", memoCode: info.memoCode, memoToken: info.memoToken, option: "custom", amountCents: 30000 }), "report", 201);
  ok(await call("POST", `/accounting/zelle/reports/${rep.report.id}/confirm`, "adminA", {}), "confirm");
  expect(usd(await statement()).outstandingCents === 70000, "after Zelle");
  // Card: 250 by card, then the rest.
  stripeOn();
  try {
    stripeCalls.length = 0;
    const co = ok(await call("POST", `/tuition-payments/${c.id}/checkout-session`, "s1", { returnTo: "dashboard", amountCents: 25000 }), "checkout 250");
    expect(/checkout\.stripe\.test/.test(co.url), "session url " + JSON.stringify(co));
    const sent = stripeCalls.at(-1);
    expect(sent && sent.account === "acct_alpha" && sent.params["line_items[0][price_data][unit_amount]"] === "25000", "Stripe got 25000 on the school's account: " + JSON.stringify(sent));
    expect(!/installment/i.test(sent.params["line_items[0][price_data][product_data][name]"]), "no installment wording: " + sent.params["line_items[0][price_data][product_data][name]"]);
    expect(sent.params["metadata[tuition_installment_id]"] === u(instId), "metadata names the flexible installment");
    const w1 = await webhook({ paymentId: c.id, installmentId: instId, amount: 25000 });
    expect(w1.status === 200, "webhook " + w1.text);
    let st = await statement();
    expect(usd(st).outstandingCents === 45000, "after card 250: " + usd(st).outstandingCents);
    // Replay of the same event: recorded once, no second receipt.
    ctx.emails.length = 0;
    const replay = await webhook({ paymentId: c.id, installmentId: instId, amount: 25000, pi: w1.pi });
    expect(replay.status === 200 && usd(await statement()).outstandingCents === 45000, "replay recorded twice");
    expect(one(`select count(*) from tuition_ledger_entries where reference = '${w1.pi}'`) === "1", "one ledger row per PaymentIntent");
    // A second card payment on the same (now partly paid) installment is NOT taken for a replay.
    ok(await call("POST", `/tuition-payments/${c.id}/checkout-session`, "s1", { returnTo: "dashboard" }), "checkout rest (no amount = the remaining balance)");
    expect(stripeCalls.at(-1).params["line_items[0][price_data][unit_amount]"] === "45000", "rest = 45000: " + JSON.stringify(stripeCalls.at(-1).params));
    await webhook({ paymentId: c.id, installmentId: instId, amount: 45000 });
    st = await statement();
    expect(usd(st).outstandingCents === 0 && usd(st).paidCents === 120000 && usd(st).creditCents === 0, "paid in full: " + JSON.stringify(usd(st)));
    expect(st.statement.status === "paid", "status " + st.statement.status);
    const after = charges("s1")[0];
    expect(after.status === "paid" && after.inst[0].status === "paid", "stored statuses: " + JSON.stringify(after));
    // Nothing left: no checkout.
    const more = await call("POST", `/tuition-payments/${c.id}/checkout-session`, "s1", { amountCents: 100 });
    expect(more.status === 400, "checkout on a paid balance: " + show(more));
  } finally {
    stripeOff();
  }
  // Student and parent see it the same way.
  const mine = ok(await call("GET", "/tuition/me/statement", "s1"), "own statement");
  expect(mine.statement.items[0].flexible === true && mine.statement.status === "paid", "own " + JSON.stringify(mine.statement).slice(0, 200));
  const par = ok(await call("GET", "/tuition/students/s1/statement", "p1"), "parent");
  expect(par.statement.items[0].flexible === true && par.entries.filter((e) => e.kind === "payment").length === 4, "parent sees 4 payments: " + par.entries.length);
  // Receipts: no "installment 1 of 1", remaining balance right.
  const entry = par.entries.find((e) => e.method === "zelle");
  const rc = ok(await call("GET", `/tuition/receipts/${entry.id}`, "s1"), "receipt");
  expect(rc.appliedTo.length === 1 && rc.appliedTo[0].label === "Diploma Flex" && rc.remaining[0].outstandingCents === 70000, "receipt " + JSON.stringify(rc).slice(0, 300));
});

await check("overpaying is refused on every path (admin, Zelle, card), and amounts below the minimum on card", async () => {
  const c = await flexBilled("s1");
  ok(await record(100000), "1000 of 1200", 201);
  const over = await record(20001);
  expect(over.status === 400 && over.json.code === "overpayment", "admin overpay: " + show(over));
  ok(await call("PUT", "/accounting/zelle/settings", "adminA", { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "" }), "zelle on");
  const info = ok(await call("GET", "/zelle/pay-info", "s1"), "pay-info");
  const zOver = await call("POST", "/zelle/reports", "s1", { purpose: "tuition", memoCode: info.memoCode, memoToken: info.memoToken, option: "custom", amountCents: 20001 });
  expect(zOver.status === 400 && /over_balance/.test(zOver.json.code), "Zelle overpay: " + show(zOver));
  stripeOn();
  try {
    for (const [amt, code] of [[20001, "over_balance"], [99, "too_small"], [0, "invalid_amount"], [-5, "invalid_amount"], [123.5, "invalid_amount"], ["abc", "invalid_amount"]]) {
      const r = await call("POST", `/tuition-payments/${c.id}/checkout-session`, "s1", { amountCents: amt });
      expect(r.status === 400 && r.json.code === code, `card ${amt}: ${show(r)}`);
    }
    // Less than the minimum left: the rest is allowed.
    ok(await record(19950), "leaves 0.50", 201);
    stripeCalls.length = 0;
    ok(await call("POST", `/tuition-payments/${c.id}/checkout-session`, "s1", { amountCents: 50 }), "the last 0.50");
    expect(stripeCalls.at(-1).params["line_items[0][price_data][unit_amount]"] === "50", "0.50 sent");
  } finally {
    stripeOff();
  }
  expect(usd(await statement()).creditCents === 0, "no credit created");
});

await check("concurrent payments never overshoot the balance", async () => {
  await flexBilled("s1");
  const rs = await Promise.all([1, 2, 3, 4].map(() => record(50000)));
  const okN = rs.filter((r) => r.status === 201).length;
  const st = await statement();
  expect(okN === 2 && usd(st).paidCents === 100000 && usd(st).outstandingCents === 20000 && usd(st).creditCents === 0, `4 x 500 on 1200: ${okN} accepted, ${JSON.stringify(usd(st))} / ${rs.map((r) => r.status)}`);
  const rs2 = await Promise.all([1, 2, 3].map(() => record(20000)));
  expect(rs2.filter((r) => r.status === 201).length === 1, "3 x the rest: " + rs2.map((r) => r.status));
  const st2 = await statement();
  expect(usd(st2).outstandingCents === 0 && usd(st2).creditCents === 0 && st2.statement.status === "paid", "settled exactly: " + JSON.stringify(usd(st2)));
  // Two deliveries of one card payment at the same moment: recorded once.
  await flexBilled("s4");
  const c4 = charges("s4")[0];
  stripeOn();
  try {
    const pi = "pi_concurrent_1";
    await Promise.all([1, 2, 3].map(() => webhook({ paymentId: c4.id, installmentId: c4.inst[0].id, amount: 30000, pi })));
    expect(one(`select count(*) from tuition_ledger_entries where reference = '${pi}'`) === "1", "concurrent webhook deliveries recorded more than once");
    expect(usd(await statement("s4")).outstandingCents === 90000, "s4 balance");
  } finally {
    stripeOff();
  }
});

// ── 4. Fixed plans and switching ─────────────────────────────────────────────
await check("fixed plans are billed exactly as before (installments monthly, full payment, card charges the next installment)", async () => {
  const p = ok(await setPlan({ programId: "pF", amountCents: 90000, currency: "usd", allowFullPayment: false, allowInstallments: true, installmentCount: 3 }), "fixed 3", 201);
  expect(p.installmentMode === "fixed" && p.installmentCount === 3 && p.balanceDueDate === null, "fixed plan " + JSON.stringify(p));
  expect(one(`select installment_mode from tuition_plans where program_id = '${u("pF")}'`) === "fixed", "stored fixed");
  ok(await enroll("cF1", "s2"), "enrol", 201);
  const c = charges("s2");
  expect(c.length === 1 && c[0].method === "installments" && c[0].count === 3 && c[0].inst.length === 3 && c[0].inst.every((i) => i.amount === 30000 && i.due), "3 x 300 with due dates: " + JSON.stringify(c));
  const dues = c[0].inst.map((i) => i.due);
  expect(dues[0] < dues[1] && dues[1] < dues[2], "monthly: " + dues);
  const st = await statement("s2");
  expect(st.statement.items.every((i) => i.flexible === false), "no flexible flag on fixed items");
  // Card on a fixed plan: the next installment, whatever amount is sent.
  stripeOn();
  try {
    stripeCalls.length = 0;
    ok(await call("POST", `/tuition-payments/${c[0].id}/checkout-session`, "s2", { amountCents: 100 }), "checkout");
    expect(stripeCalls.at(-1).params["line_items[0][price_data][unit_amount]"] === "30000" && /installment 1 of 3/.test(stripeCalls.at(-1).params["line_items[0][price_data][product_data][name]"]), "fixed checkout: " + JSON.stringify(stripeCalls.at(-1).params));
    await webhook({ paymentId: c[0].id, installmentId: c[0].inst[0].id, amount: 30000 });
    const after = charges("s2")[0];
    expect(after.inst[0].status === "paid" && after.inst[1].status === "pending" && after.status === "partial", "fixed webhook as before: " + JSON.stringify(after));
  } finally {
    stripeOff();
  }
  // Full-payment plan: one installment due today.
  ok(await setPlan({ courseId: "cS", amountCents: 5000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "full", 201);
  ok(await enroll("cS", "s3"), "enrol cS", 201);
  const f = charges("s3");
  expect(f.length === 1 && f[0].method === "full" && f[0].inst.length === 1 && f[0].inst[0].due === new Date().toISOString().slice(0, 10), "full plan: " + JSON.stringify(f));
  // Saving without installmentMode (an older screen) keeps a plan fixed.
  ok(await setPlan({ programId: "pF", amountCents: 90000, currency: "usd", allowFullPayment: true, allowInstallments: true, installmentCount: 4 }), "old client", 201);
  expect(one(`select installment_mode || installment_count from tuition_plans where program_id = '${u("pF")}'`) === "fixed4", "old client save");
});

await check("switching a plan between fixed and flexible never bills a student twice; only new students get the new terms", async () => {
  ok(await setPlan({ ...FLEX, installmentMode: "fixed", allowFullPayment: false, installmentCount: 3 }), "fixed 3", 201);
  ok(await enroll("cP1", "s1"), "s1 under fixed", 201);
  const before = charges("s1");
  expect(before.length === 1 && before[0].method === "installments" && before[0].inst.length === 3, "s1 fixed: " + JSON.stringify(before));
  ok(await record(10000, {}, "s1"), "s1 pays 100", 201);
  ok(await setPlan(FLEX), "switch to flexible", 201);
  expect(one(`select count(*) from tuition_plans where program_id = '${u("pA")}'`) === "1", "plan replaced in place");
  // Billing runs again for s1 (unenrolled, then enrolled again): the charge from before the switch is found.
  sql(`delete from course_enrollments where student_id = '${u("s1")}' and course_id in ('${u("cP1")}', '${u("cP2")}')`);
  ok(await enroll("cP2", "s1"), "s1 again", 201);
  ok(await call("POST", "/programs/pA/enroll-student", "adminA", { studentId: "s1" }), "s1 program enrol");
  const s1 = charges("s1");
  expect(s1.length === 1 && JSON.stringify(s1[0].inst.map((i) => [i.id, i.amount, i.due])) === JSON.stringify(before[0].inst.map((i) => [i.id, i.amount, i.due])), "s1 keeps its 3 installments: " + JSON.stringify(s1));
  ok(await enroll("cP1", "s2"), "s2 after the switch", 201);
  const s2 = charges("s2");
  expect(s2.length === 1 && s2[0].method === "flexible", "s2 flexible: " + JSON.stringify(s2));
  ok(await setPlan({ ...FLEX, installmentMode: "fixed", installmentCount: 2 }), "back to fixed", 201);
  sql(`delete from course_enrollments where student_id = '${u("s2")}' and course_id in ('${u("cP1")}', '${u("cP2")}')`);
  ok(await enroll("cP2", "s2"), "s2 again", 201);
  expect(charges("s2").length === 1 && charges("s2")[0].method === "flexible", "s2 keeps flexible");
  ok(await enroll("cP1", "s3"), "s3 after switching back", 201);
  const s3 = charges("s3");
  expect(s3.length === 1 && s3[0].method === "installments" && s3[0].count === 2, "s3 fixed 2: " + JSON.stringify(s3));
  // Totals: each student billed once.
  expect(one(`select count(*) from tuition_payments where charge_kind = 'tuition'`) === "3", "three charges in all");
  const st = await statement("s1");
  expect(usd(st).billedCents === 120000 && usd(st).paidCents === 10000, "s1 balance unchanged: " + JSON.stringify(usd(st)));
});

// ── 5. The hierarchy: a course inside a program has no price of its own ─────
await check("a course inside a program: a price of its own is kept but never charged (enrolment or the apply page); stand-alone courses still charge, flexible included", async () => {
  ok(await setPlan(FLEX), "program flexible", 201);
  // A price saved on a program course (older screens allowed it): kept as data, never billed.
  ok(await setPlan({ courseId: "cP1", amountCents: 5000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "own price saved (kept, as before)", 201);
  sql(`insert into tuition_plans (school_id, course_id, amount_cents, currency, allow_full_payment, allow_installments, installment_count) values ('${u("sA")}', '${u("cP2")}', 7000, 'usd', true, false, 1)`);
  for (const course of ["cP1", "cP2"]) {
    const plan = one(`select id from tuition_plans where course_id = '${u(course)}'`);
    const start = await call("POST", "/tuition-payments", "s1", { tuitionPlanId: plan, paymentMethod: "full" });
    expect(start.status === 400 && start.json.code === "program_course", `student starts ${course}'s own price on top of the program: ${show(start)}`);
  }
  expect(charges("s1").length === 0, "a charge was created: " + JSON.stringify(charges("s1")));
  ok(await enroll("cP2", "s1"), "enrol in that course", 201);
  ok(await enroll("cP1", "s1"), "and the other", 201);
  const c = charges("s1");
  expect(c.length === 1 && c[0].amount === 120000 && c[0].method === "flexible", "only the program's tuition: " + JSON.stringify(c));
  const pricing = ok(await call("GET", "/tuition/pricing", "adminA"), "pricing");
  expect(pricing.programCoursePrices.some((x) => x.id === "cP2") && pricing.programCoursePrices.some((x) => x.id === "cP1"), "listed as unused program-course prices");
  // A course whose program is being deleted counts as stand-alone (the price list does the same).
  sql(`update programs set deleted_at = now() where id = '${u("pF")}'`);
  ok(await setPlan({ courseId: "cF1", amountCents: 3000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "price on a course of a deleted program", 201);
  const cf = ok(await call("POST", "/tuition-payments", "s4", { tuitionPlanId: one(`select id from tuition_plans where course_id = '${u("cF1")}'`), paymentMethod: "full" }), "start it", 201);
  expect(cf.paymentMethod === "full", "deleted program's course billed as stand-alone: " + JSON.stringify(cf));
  sql(`update programs set deleted_at = null where id = '${u("pF")}'`);
  // Stand-alone course, flexible, started by the student (apply page).
  const sp = ok(await setPlan({ courseId: "cS", amountCents: 40000, currency: "usd", allowFullPayment: true, allowInstallments: true, installmentMode: "flexible" }), "stand-alone flexible", 201);
  const pay = ok(await call("POST", "/tuition-payments", "s3", { tuitionPlanId: sp.id, paymentMethod: "installments" }), "start", 201);
  expect(pay.paymentMethod === "flexible" && pay.installmentCount === 1 && pay.installments.length === 1 && pay.installments[0].dueDate === null, "flexible start: " + JSON.stringify(pay));
  const again = ok(await call("POST", "/tuition-payments", "s3", { tuitionPlanId: sp.id, paymentMethod: "full" }), "start again");
  expect(again.id === pay.id, "same charge returned");
  ok(await enroll("cS", "s3"), "enrol cS", 201);
  expect(charges("s3").length === 1, "enrolment after starting: still one charge: " + JSON.stringify(charges("s3")));
  const fx = await call("POST", "/tuition-payments", "s2", { tuitionPlanId: one(`select id from tuition_plans where program_id = '${u("pA")}'`), paymentMethod: "flexible" });
  expect(fx.status === 201 || fx.status === 200, "program flexible plan started: " + show(fx));
  ok(await setPlan({ programId: "pF", amountCents: 1000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "fixed plan", 201);
  const notFlex = await call("POST", "/tuition-payments", "s2", { tuitionPlanId: one(`select id from tuition_plans where program_id = '${u("pF")}'`), paymentMethod: "flexible" });
  expect(notFlex.status === 400, "flexible on a fixed plan: " + show(notFlex));
});

// ── 6. Reminders, exports, P&L ───────────────────────────────────────────────
await check("reminders: remaining balance and pay-by date, no installment wording; in the reader's language", async () => {
  await flexBilled("s2", { balanceDueDate: "2020-03-15" });
  ok(await record(20000, {}, "s2"), "s2 pays 200", 201);
  const pv = ok(await call("POST", "/accounting/reminders/preview", "adminA", { studentIds: ["s2"] }), "preview");
  const txt = pv.sample.text;
  expect(/any amount, any time/.test(txt) && /\$1,000\.00/.test(txt) && /was due by 15 Mar 2020/.test(txt), "English reminder: " + txt);
  expect(!/installment/i.test(txt), "installment wording: " + txt);
  expect(/Pay any amount, any time/.test(pv.sample.html) && !/installment/i.test(pv.sample.html.replace(/<[^>]+>/g, " ")), "html reminder");
  // s1 reads French; no due date: "until the balance is paid".
  await flexBilled("s1");
  const fr = ok(await call("POST", "/accounting/reminders/preview", "adminA", { studentIds: ["s1"] }), "preview fr");
  expect(/n'importe quel montant/.test(fr.sample.text) && !/échéance/i.test(fr.sample.text), "French reminder: " + fr.sample.text);
  ctx.emails.length = 0;
  const sent = ok(await call("POST", "/accounting/reminders/send", "adminA", { studentIds: ["s2"], notifyParents: false }), "send");
  expect(sent.sent === 1, "sent " + JSON.stringify(sent));
  await ctx.settle(300);
  const mail = ctx.emails.find((e) => /s2@x\.test/.test(String(e.to)));
  expect(mail && /any amount, any time/.test(`${mail.text ?? ""}${mail.html ?? ""}`), "reminder email: " + JSON.stringify(mail ?? ctx.emails.map((e) => e.to)).slice(0, 300));
  const hist = one(`select items::text from tuition_reminders where student_id = '${u("s2")}' order by sent_at desc limit 1`);
  expect(/"flexible": ?true/.test(hist) && /100000/.test(hist), "history line: " + hist);
});

await check("balances list, CSV exports and the P&L count flexible charges and partial payments", async () => {
  await flexBilled("s1");
  ok(await record(30000), "300 cash", 201);
  const bal = ok(await call("GET", "/accounting/balances", "adminA"), "balances");
  const row = bal.rows.find((r) => r.studentId === "s1");
  expect(row && row.balanceCents === 90000 && row.totalPaidCents === 30000 && row.status === "partial", "balance row " + JSON.stringify(row));
  const csv = await ctx.callText("GET", "/accounting/export/balances", "adminA");
  expect(csv.status === 200 && /Sam One.*1200\.00,300\.00,0\.00,900\.00/.test(csv.text), "balances CSV: " + csv.text.slice(0, 400));
  const pay = await ctx.callText("GET", "/accounting/export/payments", "adminA");
  expect(pay.status === 200 && /Sam One,s1@x\.test,payment,,Cash,,USD,300\.00,300\.00,active/.test(pay.text), "payments (ledger) CSV: " + pay.text.slice(-400));
  const today = new Date().toISOString().slice(0, 10);
  const pl = ok(await call("GET", `/accounting/summary?from=${today}&to=${today}`, "adminA"), "summary");
  expect(JSON.stringify(pl).includes("30000"), "P&L counts the 300: " + JSON.stringify(pl).slice(0, 300));
  const list = ok(await call("GET", "/tuition-payments", "adminA"), "charges list");
  const ch = list.find((x) => x.studentId === "s1");
  expect(ch.paymentMethod === "flexible" && ch.remainingCents === 90000 && ch.status === "partial", "charge row " + JSON.stringify(ch));
});

await check("a student billed in two currencies: the next payment is shown in its own currency, on screen and in the CSV", async () => {
  await flexBilled("s1");
  const id = crypto.randomUUID();
  sql(`insert into tuition_payments (id, school_id, student_id, course_id, amount_cents, currency, payment_method, installment_count, status, provider) values ('${id}', '${u("sA")}', '${u("s1")}', '${u("cS")}', 7000, 'eur', 'full', 1, 'pending', 'manual');
       insert into tuition_installments (payment_id, installment_number, status, amount_cents, due_date) values ('${id}', 1, 'pending', 7000, '2026-01-15')`);
  const row = ok(await call("GET", "/accounting/balances?fresh=1", "adminA"), "balances").rows.find((r) => r.studentId === "s1");
  expect(row.currency === "usd" && row.balanceCents === 120000 && row.nextDueAmountCents === 7000 && row.nextDueCurrency === "eur", JSON.stringify(row));
  const csv = (await ctx.callText("GET", "/accounting/export/balances", "adminA")).text.split("\n").filter((l) => l.startsWith("Sam One")).map((l) => l.split(",").slice(3, 12).join());
  expect(csv.length === 2 && /^USD,1200\.00,.*,1200\.00$/.test(csv.find((l) => l.startsWith("USD"))) && /^EUR,70\.00,.*,2026-01-15,70\.00$/.test(csv.find((l) => l.startsWith("EUR"))), JSON.stringify(csv));
});

await check("the courses of a program in Deleted programs are not priced as if they stood alone; a closed program keeps its place", async () => {
  const ids = async () => { const p = ok(await call("GET", "/tuition/pricing", "adminA"), "pricing"); return [p.programs.map((x) => x.id), p.courses.map((x) => x.id)].map((l) => l.sort().join()).join("|"); };
  const before = await ids();
  expect(/\bpA\b/.test(before) && !/cP1/.test(before) && /cS/.test(before), before);
  sql(`update programs set is_active = false where id = '${u("pA")}'`);
  expect((await ids()) === before, "closed: " + (await ids()));
  sql(`update programs set deleted_at = now() where id = '${u("pA")}'`);
  const now = await ids();
  expect(!/\bpA\b|cP1|cP2/.test(now) && /cS/.test(now), "deleted: " + now);
});

// ── 7. Who may touch it ──────────────────────────────────────────────────────
await check("another school's admin can't see, price, pay or confirm anything on Alpha's flexible charge", async () => {
  const c = await flexBilled("s1");
  ok(await call("PUT", "/accounting/zelle/settings", "adminA", { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "" }), "zelle on");
  const info = ok(await call("GET", "/zelle/pay-info", "s1"), "pay-info");
  const rep = ok(await call("POST", "/zelle/reports", "s1", { purpose: "tuition", memoCode: info.memoCode, memoToken: info.memoToken, option: "custom", amountCents: 10000 }), "report", 201);
  const before = one(`select count(*) || '/' || coalesce(sum(amount_cents), 0) from tuition_ledger_entries`);
  const planBefore = one(`select installment_mode || amount_cents from tuition_plans where program_id = '${u("pA")}'`);
  const tries = [
    ["POST", "/tuition-plans", { ...FLEX, amountCents: 1 }],
    ["POST", "/tuition-plans", { ...FLEX, installmentMode: "fixed", installmentCount: 2 }],
    ["POST", "/accounting/students/s1/ledger", { kind: "payment", amountCents: 100, method: "cash" }],
    ["POST", "/accounting/students/s1/ledger", { kind: "waiver", amountCents: 100 }],
    ["POST", `/accounting/zelle/reports/${rep.report.id}/confirm`, {}],
    ["POST", `/accounting/zelle/reports/${rep.report.id}/reject`, { reason: "no" }],
    ["POST", `/tuition-payments/${c.id}/simulate-pay`, {}],
    ["POST", `/tuition-payments/${c.id}/checkout-session`, { amountCents: 100 }],
  ];
  // Card payments on, so the checkout route answers for real (not "not connected").
  stripeOn();
  try {
    for (const who of ["adminB", "tB", "sB1", "tA", ...AWKWARD]) {
      for (const [m, p, b] of tries) {
        const r = await call(m, p, who, b);
        expect(r.status >= 400 && r.status < 500, `${who} ${m} ${p}: ${show(r)}`);
      }
    }
  } finally {
    stripeOff();
  }
  for (const who of ["adminB", "tB", "sB1", "tA", ...AWKWARD]) {
    for (const p of ["/accounting/students/s1/statement", "/tuition/students/s1/statement", "/tuition-payments", "/tuition/pricing", "/accounting/balances"]) {
      const r = await call("GET", p, who);
      expect(r.status >= 400 || (!/120000|Diploma Flex/.test(r.text)), `${who} GET ${p}: ${show(r)}`);
    }
  }
  expect(one(`select count(*) || '/' || coalesce(sum(amount_cents), 0) from tuition_ledger_entries`) === before, "the ledger changed");
  expect(one(`select installment_mode || amount_cents from tuition_plans where program_id = '${u("pA")}'`) === planBefore, "the plan changed");
  expect(one(`select status from manual_payment_reports where id = '${u(rep.report.id)}'`) === "pending", "the report changed");
  // Beta's own flexible plan works for Beta (and Alpha can't touch it).
  ok(await setPlan({ ...FLEX, programId: "pB" }, "adminB"), "Beta flexible", 201);
  const ab = await setPlan({ ...FLEX, programId: "pB", amountCents: 1 }, "adminA");
  expect(ab.status === 404, "Alpha prices Beta's program: " + show(ab));
});

await check("a parent of a child in another school can't see or pay it; the child's own parent can, from the same school's books", async () => {
  await flexBilled("s1");
  ok(await call("PUT", "/accounting/zelle/settings", "adminA", { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "" }), "zelle on");
  // pX: a Beta parent linked to s1, who studies at Alpha only.
  const st = await call("GET", "/tuition/students/s1/statement", "pX");
  expect(st.status === 404 || st.status === 403, "pX statement: " + show(st));
  const pi = await call("GET", "/zelle/pay-info?studentId=s1", "pX");
  expect((pi.status === 404 || pi.status === 403) && !/120000|Alpha/.test(pi.text), "pX reads Alpha's balance through Zelle: " + show(pi));
  const rp = await call("POST", "/zelle/reports", "pX", { purpose: "tuition", studentId: "s1", memoCode: "SQ-23456", memoToken: "x".repeat(32), option: "full" });
  expect(rp.status >= 400, "pX reports a payment: " + show(rp));
  expect(one(`select count(*) from manual_payment_reports`) === "0", "a report was created");
  // p1, s1's parent at Alpha.
  const p1 = ok(await call("GET", "/tuition/students/s1/statement", "p1"), "p1 statement");
  expect(p1.statement.items[0].flexible && usd(p1).outstandingCents === 120000, "p1 sees it");
  const p1z = ok(await call("GET", "/zelle/pay-info?studentId=s1", "p1"), "p1 pay-info");
  expect(p1z.available && p1z.amounts.outstandingCents === 120000, "p1 Zelle amounts: " + JSON.stringify(p1z.amounts));
  ok(await call("POST", "/zelle/reports", "p1", { purpose: "tuition", studentId: "s1", memoCode: p1z.memoCode, memoToken: p1z.memoToken, option: "custom", amountCents: 15000 }), "p1 reports 150", 201);
  // s1 also studies at Beta and works there right now: p1 (Alpha) still pays toward Alpha's books,
  // the same ones its statement page shows.
  member("s1", "sB", "student");
  activate("s1", "sB", "student");
  sql(`insert into tuition_ledger_entries (school_id, student_id, amount_cents, currency, kind, method, note) values ('${u("sB")}', '${u("s1")}', 424242, 'usd', 'payment', 'cash', 'SECRETB')`);
  const p1b = ok(await call("GET", "/zelle/pay-info?studentId=s1", "p1"), "p1 pay-info, s1 active at Beta");
  expect(p1b.schoolName === "Alpha" && p1b.amounts.outstandingCents === 120000 && !/SECRETB|424242/.test(JSON.stringify(p1b)), "p1 Zelle follows the statement's school: " + JSON.stringify(p1b).slice(0, 300));
  // pX, now that s1 is a Beta student too: Beta's books only, never Alpha's.
  const pxb = await call("GET", "/zelle/pay-info?studentId=s1", "pX");
  expect(pxb.status >= 400 || (!/120000|Diploma Flex/.test(pxb.text) && pxb.json.schoolName === "Beta"), "pX after s1 joins Beta: " + show(pxb));
  // The student pays their own balance only.
  stripeOn();
  try {
    for (const who of ["s2", "p1", "pX", "adminA", "mm"]) {
      const r = await call("POST", `/tuition-payments/${charges("s1")[0].id}/checkout-session`, who, { amountCents: 100 });
      expect(r.status === 403, `${who} starts a card payment of s1's balance: ${show(r)}`);
    }
  } finally {
    stripeOff();
  }
});

await check("teachers no longer set prices, list every student's tuition or mark it paid; admins still do", async () => {
  const c = await flexBilled("s1");
  for (const who of ["tA", "mm"]) {
    expect((await setPlan({ ...FLEX, amountCents: 1 }, who)).status === 403, `${who} sets a price`);
    expect((await call("GET", "/tuition-payments", who)).status === 403, `${who} lists charges`);
    expect((await call("POST", `/tuition-payments/${c.id}/simulate-pay`, who, {})).status === 403, `${who} marks paid`);
  }
  expect(usd(await statement()).paidCents === 0, "nothing recorded");
  ok(await call("GET", "/tuition-payments", "adminA"), "admin lists");
  ok(await call("POST", `/tuition-payments/${c.id}/simulate-pay`, "adminA", {}), "admin marks paid (offline money)");
  expect(usd(await statement()).outstandingCents === 0, "marked paid = the whole remaining balance");
  const orph = await call("GET", "/tuition-plans", "orph");
  // A teacher (here one with no school) can't manage prices, so can't read them either (student-isolation fix).
  expect(orph.status === 403, "teacher without a school reads plans: " + show(orph));
  expect((await call("GET", "/tuition-plans", "tA")).status === 403, "teacher reads every price");
});

await check("applicants see the public price of ONE published stand-alone course, nothing more", async () => {
  ok(await setPlan({ courseId: "cS", amountCents: 25000, currency: "usd", allowFullPayment: true, allowInstallments: false, pricingNote: "Public note" }), "admin prices the stand-alone course");
  ok(await setPlan({ ...FLEX }), "admin prices the program");
  // the apply page's tuition step, as a student of this school and a parent of another school
  const mine = await call("GET", "/tuition-plans?courseId=cS", "s1");
  expect(mine.status === 200 && mine.json.length === 1 && mine.json[0].amountCents === 25000, "stand-alone price: " + show(mine));
  expect(!("schoolId" in mine.json[0]) && !("createdAt" in mine.json[0]), "extra fields: " + JSON.stringify(mine.json[0]));
  const other = await call("GET", "/tuition-plans?courseId=cS", "pX");
  expect(other.status === 200 && other.json.length === 1, "someone from another school sees the public price too: " + show(other));
  // never a listing, a program, a program course, or a draft
  expect((await call("GET", "/tuition-plans", "s1")).status === 403, "student lists every plan");
  expect((await call("GET", "/tuition-plans?programId=pA", "s1")).status === 403, "student reads a program's plan directly");
  const progCourse = await call("GET", "/tuition-plans?courseId=cP1", "s1");
  expect(progCourse.status === 200 && progCourse.json.length === 0, "program course priced on its own: " + show(progCourse));
  sql(`update public.courses set is_published=false where id='${A.toU.get("cS")}'`);
  const draft = await call("GET", "/tuition-plans?courseId=cS", "s1");
  expect(draft.status === 200 && draft.json.length === 0, "draft course price: " + show(draft));
});
await check("a registration fee inside the price can't leave installments too small to pay by card, whichever is set first", async () => {
  const pay = (installmentCount, extra = {}) => ({ programId: "pF", amountCents: 1000, currency: "usd", allowFullPayment: false, allowInstallments: true, installmentCount, registrationIncluded: true, ...extra });
  const fee = (amountCents) => call("PUT", "/tuition/registration-fee", "adminA", { scope: "program", id: "pF", amountCents, currency: "usd" });
  ok(await setPlan(pay(5)), "10.00 in 5", 201);
  const high = await fee(900);
  expect(high.status === 400 && high.json.code === "installment_too_small", `9.00 fee, 5 parts of 0.20: ${show(high)}`);
  ok(await fee(700), "7.00 fee leaves 5 x 0.60");
  // Flexible installments aren't split, so nothing is too small.
  ok(await setPlan({ ...pay(2), installmentMode: "flexible" }), "flexible", 201);
  ok(await fee(900), "9.00 with flexible installments");
});

const failed = ctx.finish();
https.request = realHttpsRequest;
fakeStripe.close();
process.exit(failed ? 1 : 0);
