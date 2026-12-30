// Payments deep sweep (Dec 2026): Stripe, Zelle, tuition and the ledger.
// One check per finding (each failed on the code before its fix), plus the
// probes that found nothing (they stay as regression checks): the books agree,
// formulas in exports, twenty at once, the webhook refusing safely.
//   node suites/money/run.mjs [filter]
//
// Card payments: the real Stripe SDK runs in-process; its HTTPS calls to
// api.stripe.com are answered by a small local server (no network), and
// webhooks are signed with a test secret exactly as Stripe signs them.
import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { makeCtx } from "../../realctx.mjs";
import { gw } from "../../gateway.mjs";
import { tokenFor, translatePath, toDb, HERE as RS_HERE } from "../../harness.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

function seedObject() {
  const S = coreSeed();
  S.profiles.push(
    // pX: a parent at Beta, linked to s1 (who studies at Alpha).
    { id: "pX", role: "parent", school_id: "sB", first_name: "Paz", last_name: "Elsewhere", email: "px@x.test" },
    // pN: a parent with no school, linked to s1.
    { id: "pN", role: "parent", school_id: null, first_name: "Nia", last_name: "Noschool", email: "pn@x.test" },
    { id: "mm", role: "teacher", school_id: "sB", first_name: "Max", last_name: "Multi", email: "mm@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "orph", role: "teacher", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
    { id: "staffA", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "staffA@x.test" },
    // appl: applied to Alpha (no school yet); applR: applied and was turned down.
    { id: "appl", role: null, school_id: null, first_name: "Abe", last_name: "Applicant", email: "appl@x.test" },
    { id: "applR", role: null, school_id: null, first_name: "Rae", last_name: "Rejected", email: "applr@x.test" },
  );
  S.programs = [{ id: "pF", school_id: "sA", name: "Diploma Fixed" }];
  S.courses.push(
    { id: "cF1", school_id: "sA", teacher_id: "tA", title: "Fixed One", is_published: true, program_id: "pF" },
    { id: "cS", school_id: "sA", teacher_id: "tA", title: "Short Course", is_published: true },
  );
  S.parent_student_links.push({ id: "lX", parent_id: "pX", student_id: "s1" }, { id: "lN", parent_id: "pN", student_id: "s1" });
  return S;
}

const ctx = await makeCtx({
  name: "money",
  seedObject,
  afterSeed: () => {
    // The schools' admins confirmed their email: payout changes wait for it (lib/emailGate.ts, suites/ownership-transfer).
    ctx.sql(`update profiles p set email_verified_at = now(), email_verified_address = lower(u.email) from auth.users u where u.id = p.id and p.role = 'admin'`);
    // mm: a teacher at Beta who is a student at Alpha. adminA owns Alpha
    // (payment details are the owner's to set: lib/ownerPowers.ts).
    ctx.sql(`update schools set owner_id = '${ctx.A.toU.get("adminA")}' where id = '${ctx.A.toU.get("sA")}';
             insert into school_memberships (user_id, school_id, role) values ('${ctx.A.toU.get("mm")}', '${ctx.A.toU.get("sA")}', 'student') on conflict (user_id, school_id) do update set role = excluded.role;
             insert into platform_supervisor_permissions (user_id, permissions) values ('${ctx.A.toU.get("sup")}', array['schools.toggle_active']) on conflict (user_id) do update set permissions = excluded.permissions;`);
  },
});
const { call, check, expect, ok, show, sql, A, base, emails } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const AWKWARD = ["mm", "pX", "pN", "sup", "orph", "staffA", "tA"];

const setPlan = (body, who = "adminA") => call("POST", "/tuition-plans", who, body);
const enroll = (course, student) => call("POST", `/courses/${course}/enroll`, "adminA", { studentId: student });
const charges = (student) =>
  JSON.parse(one(`select coalesce(json_agg(json_build_object('id', p.id, 'method', p.payment_method, 'amount', p.amount_cents, 'status', p.status,
      'inst', (select json_agg(json_build_object('id', i.id, 'n', i.installment_number, 'amount', i.amount_cents, 'status', i.status) order by i.installment_number) from tuition_installments i where i.payment_id = p.id))
      order by p.created_at), '[]') from tuition_payments p where p.student_id = '${u(student)}' and p.charge_kind = 'tuition'`));
const statement = async (student = "s1") => ok(await call("GET", `/accounting/students/${student}/statement`, "adminA"), "statement");
const usd = (st) => st.statement.totals.find((x) => x.currency === "usd") ?? { outstandingCents: 0, paidCents: 0, creditCents: 0, billedCents: 0 };
const record = (amountCents, extra = {}, student = "s1", who = "adminA") =>
  call("POST", `/accounting/students/${student}/ledger`, who, { kind: "payment", amountCents, method: "cash", ...extra });
const ledgerSum = (student = "s1") => Number(one(`select coalesce(sum(amount_cents), 0) from tuition_ledger_entries where student_id = '${u(student)}' and kind = 'payment' and voided_at is null`));
/** A fixed plan of 3 x 300.00 on program pF, s1 billed. */
async function fixedBilled(student = "s1") {
  ok(await setPlan({ programId: "pF", amountCents: 90000, currency: "usd", allowFullPayment: false, allowInstallments: true, installmentCount: 3 }), "fixed plan", 201);
  ok(await enroll("cF1", student), "enrol", 201);
  const c = charges(student);
  expect(c.length === 1 && c[0].inst.length === 3, "one charge of 3: " + JSON.stringify(c));
  return c[0];
}
const rawDbError = (r) => /integer|out of range|invalid input syntax|violates|constraint|date\/time|PGRST|22P02|22003|22008|23505/i.test(r.text ?? "");

// ── Stripe, in-process: api.stripe.com -> a local fake; signed webhooks ─────
const stripeCalls = [];
const sessions = new Map();
let seq = 0;
const fake = { accountDelayMs: 0, intents: new Map(), refunds: new Map(), intentsDown: false };
const fakeStripe = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    const params = Object.fromEntries(new URLSearchParams(body));
    stripeCalls.push({ method: req.method, path: req.url, account: req.headers["stripe-account"], params });
    seq += 1;
    let out;
    if (req.method === "POST" && req.url === "/v1/accounts") {
      // Creating an account takes a moment at Stripe: long enough for a second click to arrive.
      await new Promise((r) => setTimeout(r, fake.accountDelayMs));
      out = { id: `acct_new_${seq}`, object: "account" };
    } else if (req.url === "/v1/account_links") out = { object: "account_link", url: `https://connect.stripe.test/${seq}` };
    else if (req.url.startsWith("/v1/accounts/")) out = { id: req.url.split("/")[3], object: "account", details_submitted: true, charges_enabled: true, requirements: { currently_due: [] } };
    else if (req.method === "POST" && req.url === "/v1/checkout/sessions") {
      const metadata = Object.fromEntries(Object.entries(params).filter(([k]) => /^metadata\[/.test(k)).map(([k, v]) => [k.slice(9, -1), v]));
      out = { id: `cs_test_${seq}`, object: "checkout.session", status: "open", payment_status: "unpaid", url: `https://checkout.stripe.test/cs_test_${seq}`,
        amount_total: Number(params["line_items[0][price_data][unit_amount]"]), currency: params["line_items[0][price_data][currency]"], metadata, account: req.headers["stripe-account"] };
      sessions.set(out.id, out);
    } else if (/^\/v1\/checkout\/sessions\/[^/]+\/expire$/.test(req.url)) {
      const sess = sessions.get(req.url.split("/")[4]);
      if (sess) sess.status = "expired";
      out = sess ?? { id: req.url.split("/")[4], object: "checkout.session", status: "expired" };
    } else if (req.url.startsWith("/v1/checkout/sessions/")) out = sessions.get(req.url.split("/")[4].split("?")[0]) ?? { id: req.url.split("/")[4], object: "checkout.session", status: "open" };
    else if (req.url.startsWith("/v1/payment_intents/")) {
      if (fake.intentsDown) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { type: "api_error", message: "down" } }));
        return;
      }
      const id = req.url.split("/")[3].split("?")[0];
      out = { id, object: "payment_intent", status: fake.intents.get(id) ?? "succeeded" };
    } else if (req.url.startsWith("/v1/refunds")) {
      const pi = new URL(req.url, "http://x").searchParams.get("payment_intent");
      out = { object: "list", data: fake.refunds.get(pi) ?? [], has_more: false, url: "/v1/refunds" };
    }
    else out = { id: `obj_${seq}`, object: "unknown" };
    res.writeHead(200, { "Content-Type": "application/json", "Request-Id": `req_${seq}` });
    res.end(JSON.stringify(out));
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
const WHSEC = "whsec_realstack_test";
function stripeOn({ connected = true } = {}) {
  process.env.STRIPE_SECRET_KEY = "sk_test_realstack";
  process.env.STRIPE_WEBHOOK_SECRET = WHSEC;
  if (connected) {
    sql(`update schools set stripe_connect_account_id = 'acct_alpha', stripe_connect_charges_enabled = true where id = '${u("sA")}';
         update schools set stripe_connect_account_id = 'acct_beta', stripe_connect_charges_enabled = true where id = '${u("sB")}'`);
  }
}
function stripeOff() {
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
}
let evSeq = 0;
async function webhook({ type = "checkout.session.completed", paymentStatus = "paid", paymentId, installmentId, amount, account = "acct_alpha", pi, session }) {
  evSeq += 1;
  const event = {
    id: `evt_m${evSeq}`, object: "event", type, account,
    data: { object: { id: session ?? `cs_paid_m${evSeq}`, object: "checkout.session", payment_status: paymentStatus, status: "complete", amount_total: amount, currency: "usd",
      payment_intent: pi ?? `pi_m${evSeq}`, metadata: { tuition_payment_id: u(paymentId), tuition_installment_id: u(installmentId) } } },
  };
  const payload = JSON.stringify(event);
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", WHSEC).update(`${ts}.${payload}`).digest("hex");
  const r = await fetch(`${base}/stripe/webhook`, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${ts},v1=${sig}` }, body: payload });
  await ctx.settle(150);
  return { status: r.status, text: await r.text(), pi: event.data.object.payment_intent };
}

async function sendEvent(session, account = "acct_alpha", type = "checkout.session.completed", created = Math.floor(Date.now() / 1000)) {
  evSeq += 1;
  const payload = JSON.stringify({ id: `evt_g${evSeq}`, object: "event", type, account, created, data: { object: { object: "checkout.session", ...session } } });
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", WHSEC).update(`${ts}.${payload}`).digest("hex");
  const r = await fetch(`${base}/stripe/webhook`, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${ts},v1=${sig}` }, body: payload });
  await ctx.settle(200);
  return { status: r.status, text: await r.text() };
}

// ── 1. Card payments that settle later ───────────────────────────────────────
await check("registration fee as part of a program's tuition: a new student is billed fee + the rest (never more than the price), by enrolling, approving or starting it, 20 at once; off = on top; a student who paid registration before gets the full price; what can't fit is refused", async () => {
  const all = (st) => JSON.parse(one(`select coalesce(json_object_agg(k, a), '{}') from (select charge_kind k, sum(amount_cents) a from tuition_payments where student_id = '${u(st)}' group by 1) q`));
  const instSum = (st) => Number(one(`select coalesce(sum(i.amount_cents), 0) from tuition_installments i join tuition_payments p on p.id = i.payment_id where p.student_id = '${u(st)}'`));
  const kid = (n) => {
    const id = `00000000-0000-4000-a000-0000000007${n}`;
    sql(`insert into auth.users (id, email) values ('${id}', 'kid${n}@x.test') on conflict do nothing;
         insert into profiles (id, role, school_id, first_name, email) values ('${id}', 'student', '${u("sA")}', 'Kid${n}', 'kid${n}@x.test') on conflict (id) do update set role = 'student', school_id = excluded.school_id;
         insert into school_memberships (user_id, school_id, role) values ('${id}', '${u("sA")}', 'student') on conflict do nothing`);
    return id;
  };
  const plan = (x = {}) => ({ programId: "pF", amountCents: 100000, currency: "usd", allowFullPayment: false, allowInstallments: true, installmentCount: 3, ...x });
  ok(await call("PUT", "/tuition/registration-fee", "adminA", { scope: "school", amountCents: 10000, currency: "usd" }), "school fee");
  // Off (as before): on top.
  ok(await setPlan(plan({ registrationIncluded: false })), "off", 201);
  const k1 = kid(11); ok(await enroll("cF1", k1), "enrol", 201);
  expect(JSON.stringify(all(k1)) === JSON.stringify({ registration: 10000, tuition: 100000 }) || (all(k1).registration === 10000 && all(k1).tuition === 100000), "on top " + JSON.stringify(all(k1)));
  // On: 100 + 900 = 1,000, and the installments add up; twenty clicks bill once.
  const saved = ok(await setPlan(plan({ registrationIncluded: true })), "on", 201);
  expect(saved.registrationIncluded === true, "saved flag");
  const k2 = kid(12);
  await Promise.all(Array.from({ length: 20 }, () => enroll("cF1", k2)));
  expect(all(k2).registration === 10000 && all(k2).tuition === 90000 && instSum(k2) === 100000, "part of it " + JSON.stringify(all(k2)) + instSum(k2));
  expect(all(k1).tuition === 100000, "someone already billed changed");
  // An older client saving the price without the new field keeps the choice.
  expect(ok(await setPlan(plan()), "old client", 201).registrationIncluded === true, "the choice was lost");
  // Its own fee, saved with the price; then an approved applicant.
  ok(await setPlan(plan({ registrationIncluded: true, registrationFee: { amountCents: 25000, currency: "usd" } })), "own fee", 201);
  sql(`update schools set applications_open = true where id = '${u("sA")}'`);
  const app = ok(await call("POST", "/applications", "appl", { schoolId: "sA", programId: "pF" }), "apply", 201);
  await Promise.all([1, 2, 3].map(() => call("PATCH", `/applications/${app.id}/status`, "adminA", { status: "approved" })));
  expect(all("appl").registration === 25000 && all("appl").tuition === 75000 && instSum("appl") === 100000, "approved " + JSON.stringify(all("appl")));
  // Started by the student first (full price): approval or enrolling adds nothing on top.
  const k3 = kid(13);
  ok(await call("POST", "/tuition-payments", k3, { tuitionPlanId: saved.id, paymentMethod: "installments" }), "self start", 201);
  ok(await enroll("cF1", k3), "enrol", 201);
  expect(!all(k3).registration && all(k3).tuition === 100000, "self-started " + JSON.stringify(all(k3)));
  // Paid registration here before: this program's full price, no second fee.
  const k4 = kid(14);
  ok(await enroll("cS", k4), "short course", 201);
  expect(all(k4).registration === 10000, "first registration");
  ok(await enroll("cF1", k4), "enrol", 201);
  expect(all(k4).registration === 10000 && all(k4).tuition === 100000, "second join " + JSON.stringify(all(k4)));
  // Refused: a fee that doesn't fit, another currency, installments too small, a course, a non-admin.
  const bad = async (body, code, status = 400) => { const r = await setPlan(body); expect(r.status === status && (!code || r.body?.code === code || (r.text ?? "").includes(code)), `${code}: ${show(r)}`); };
  await bad(plan({ registrationIncluded: true, registrationFee: { amountCents: 100000, currency: "usd" } }), "registration_over_price");
  await bad(plan({ registrationIncluded: true, registrationFee: { amountCents: 5000, currency: "eur" } }), "registration_currency");
  await bad(plan({ registrationIncluded: true, installmentCount: 100, amountCents: 26000 }), "installment_too_small");
  await bad(plan({ registrationIncluded: true, registrationFee: { amountCents: 20, currency: "usd" } }), "fee_below_minimum");
  await bad(plan({ registrationIncluded: "yes" }));
  await bad(plan({ programId: undefined, courseId: "cS", registrationIncluded: true }));
  const put = await call("PUT", "/tuition/registration-fee", "adminA", { scope: "program", id: "pF", amountCents: 100000, currency: "usd" });
  expect(put.status === 400 && put.text.includes("registration_over_price"), "fee route " + show(put));
  for (const who of [...AWKWARD, "adminB", "s1"]) {
    const r = await call("POST", "/tuition-plans", who, plan({ registrationIncluded: false, registrationFee: { amountCents: 0, currency: "usd" } }));
    expect([401, 403, 404].includes(r.status), `${who}: ${r.status}`);
  }
  expect(one(`select registration_included::text || ' ' || amount_cents from tuition_plans where id = '${saved.id}'`) === "true 100000" && one(`select amount_cents from registration_fees where program_id = '${u("pF")}'`) === "25000", "a refused save changed something");
  // The school's fee raised above the price later: the price is billed once, whole.
  ok(await setPlan(plan({ registrationIncluded: true, registrationFee: { amountCents: null } })), "school's fee again", 201);
  ok(await call("PUT", "/tuition/registration-fee", "adminA", { scope: "school", amountCents: 150000, currency: "usd" }), "raised");
  const k5 = kid(15); ok(await enroll("cF1", k5), "enrol", 201);
  expect(!all(k5).registration && all(k5).tuition === 100000, "raised fee " + JSON.stringify(all(k5)));
});

await check("an own registration fee left empty is neither free nor the school's fee: it isn't saved; a typed 0 is free", async () => {
  sql(`insert into registration_fees (school_id, amount_cents, currency) values ('${u("sA")}', 10000, 'usd')`);
  const own = (col, id) => one(`select coalesce((select amount_cents::text from registration_fees where ${col} = '${u(id)}'), 'none')`);
  const put = (scope, id, body, who = "adminA") => call("PUT", "/tuition/registration-fee", who, { scope, id, currency: "usd", ...body });
  const wrong = [];
  for (const [scope, id] of [["program", "pF"], ["course", "cS"]]) {
    ok(await put(scope, id, { amountCents: 2500 }), "an own fee");
    for (const body of [{}, { amountCents: "" }, { amountCents: "  " }]) {
      const r = await put(scope, id, body);
      if (r.status !== 400 || r.json?.code !== "fee_empty" || own(`${scope}_id`, id) !== "2500") wrong.push(`${scope} ${JSON.stringify(body)}: ${show(r)}, now ${own(`${scope}_id`, id)}`);
    }
    ok(await put(scope, id, { amountCents: 0 }), "a typed 0");
    if (own(`${scope}_id`, id) !== "0") wrong.push(`${scope}: a typed 0 is ${own(`${scope}_id`, id)}`);
    ok(await put(scope, id, { amountCents: null }), "the school's, chosen");
    if (own(`${scope}_id`, id) !== "none") wrong.push(`${scope}: the school's fee chosen, and it has ${own(`${scope}_id`, id)}`);
  }
  // With the price, on the same form: nothing of it is saved.
  const plan = (registrationFee) => setPlan({ programId: "pF", amountCents: 77700, currency: "usd", allowFullPayment: true, allowInstallments: false, registrationFee });
  for (const fee of [{ currency: "usd" }, { amountCents: "", currency: "usd" }]) {
    const r = await plan(fee);
    if (r.status !== 400 || r.json?.code !== "fee_empty" || one(`select count(*) from tuition_plans where program_id = '${u("pF")}' and amount_cents = 77700`) !== "0") wrong.push(`with the price ${JSON.stringify(fee)}: ${show(r)}`);
  }
  const said = await call("PUT", "/tuition/registration-fee", "adminA", { scope: "program", id: "pF", currency: "usd" }, { "X-SQ-Lang": "es" });
  if (!/0 significa sin cuota/.test(said.json?.error ?? "")) wrong.push(`in Spanish: ${show(said)}`);
  for (const who of [...AWKWARD, "adminB"]) { const r = await put("program", "pF", {}, who); if (![401, 403, 404].includes(r.status) && r.json?.code !== "fee_empty") wrong.push(`${who}: ${show(r)}`); }
  expect(!wrong.length, wrong.join("\n    "));
});

await check("a card checkout paid by bank debit (settles later) is recorded once when Stripe says it succeeded, never when it failed", async () => {
  const c = await fixedBilled("s1");
  const inst = c.inst[0];
  stripeOn();
  try {
    // Checkout finishes, the bank debit is still processing: nothing yet.
    const pi = "pi_async_ok";
    const w0 = await webhook({ paymentId: c.id, installmentId: inst.id, amount: 30000, pi, paymentStatus: "unpaid", session: "cs_async_ok" });
    expect(w0.status === 200 && ledgerSum() === 0, "unpaid session recorded: " + ledgerSum());
    // Days later the debit succeeds.
    const w1 = await webhook({ type: "checkout.session.async_payment_succeeded", paymentId: c.id, installmentId: inst.id, amount: 30000, pi, session: "cs_async_ok" });
    expect(w1.status === 200, "webhook " + w1.text);
    expect(ledgerSum() === 30000, "a settled bank debit was never recorded (money taken, balance unchanged): " + ledgerSum());
    expect(usd(await statement()).outstandingCents === 60000, "balance after the debit");
    expect(charges("s1")[0].inst[0].status === "paid", "installment 1 paid: " + JSON.stringify(charges("s1")[0].inst));
    // Stripe retries it: still once.
    await webhook({ type: "checkout.session.async_payment_succeeded", paymentId: c.id, installmentId: inst.id, amount: 30000, pi, session: "cs_async_ok" });
    expect(one(`select count(*) from tuition_ledger_entries where reference = '${pi}'`) === "1", "retried event recorded twice");
    // Another debit fails: nothing recorded.
    await webhook({ type: "checkout.session.async_payment_failed", paymentId: c.id, installmentId: c.inst[1].id, amount: 30000, pi: "pi_async_failed", paymentStatus: "unpaid" });
    expect(ledgerSum() === 30000, "a failed debit was recorded: " + ledgerSum());
    // The same events from another school's account are ignored.
    await webhook({ type: "checkout.session.async_payment_succeeded", paymentId: c.id, installmentId: c.inst[1].id, amount: 30000, pi: "pi_async_beta", account: "acct_beta" });
    expect(ledgerSum() === 30000, "an event from Beta's account paid Alpha's installment: " + ledgerSum());
  } finally {
    stripeOff();
  }
});

// ── 2. Receipts: a parent of a child in another school ──────────────────────
await check("a parent from another school can't open the child's receipts at this school; the child's own parent (and a parent with no school) can", async () => {
  ok(await setPlan({ courseId: "cS", amountCents: 50000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "price", 201);
  ok(await enroll("cS", "s1"), "enrol", 201);
  const r = ok(await record(12345, { note: "PRIVATE_ALPHA_NOTE" }), "record", 201);
  const id = r.entry.id;
  for (const who of ["pX", "s2", "p2", "tA", "staffA", "adminB", "sB1", "mm", "sup", "orph"]) {
    const g = await call("GET", `/tuition/receipts/${id}`, who);
    expect(g.status === 404 && !/12345|PRIVATE_ALPHA_NOTE|Alpha/.test(g.text), `${who} reads s1's Alpha receipt: ${show(g)}`);
  }
  // s1 also studies at Beta (and pX works there): still not Alpha's books.
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("s1")}', '${u("sB")}', 'student') on conflict do nothing`);
  const g2 = await call("GET", `/tuition/receipts/${id}`, "pX");
  expect(g2.status === 404, "pX reads Alpha's receipt once s1 is at Beta too: " + show(g2));
  // The child's own parent at Alpha, the student, Alpha's admin, and a parent with no school (the child's active school's books).
  for (const who of ["p1", "s1", "adminA", "pN"]) {
    const g = ok(await call("GET", `/tuition/receipts/${id}`, who), `${who} receipt`);
    expect(g.amountCents === 12345, `${who} receipt amount`);
  }
});

await check("two admins (or a double click) sending the same balance reminder at once: each student hears once", async () => {
  ok(await setPlan({ courseId: "cS", amountCents: 50000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "price", 201);
  ok(await enroll("cS", "s1"), "enrol", 201);
  await ctx.settle(300);
  emails.length = 0;
  sql(`delete from notifications; delete from tuition_reminders`);
  const both = await Promise.all([1, 2, 3].map(() => call("POST", "/accounting/reminders/send", "adminA", { studentIds: [u("s1")] })));
  const got = both.map((r) => ok(r, "reminder"));
  await ctx.settle(200);
  const mails = emails.filter((m) => m.to === "s1@x.test").length;
  expect(mails === 1 && one(`select count(*) from notifications where type = 'tuition_reminder'`) === "1", `${mails} e-mails, ${one(`select count(*) from notifications where type = 'tuition_reminder'`)} notices`);
  expect(got.filter((r) => r.sent === 1).length === 1 && got.filter((r) => r.skippedRecent === 1).length === 2, JSON.stringify(got.map((r) => [r.sent, r.skippedRecent])));
});

await check("a balance reminder pressed on two servers at once is sent once; one that reached nobody can be sent again at once, and Send anyway always goes", async () => {
  ok(await setPlan({ courseId: "cS", amountCents: 50000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "price", 201);
  ok(await enroll("cS", "s1"), "enrol", 201);
  await ctx.settle(300);
  const mod2 = await import(pathToFileURL(process.env.APP_OUT || path.join(RS_HERE, "out/app.mjs")).href + "?instance=reminders");
  const server2 = mod2.app.listen(0);
  await new Promise((r) => server2.once("listening", r));
  const bases = [base, `http://127.0.0.1:${server2.address().port}/api`];
  const send = (b, extra = {}) => fetch(`${b}/accounting/reminders/send`, { method: "POST", headers: { Authorization: `Bearer ${tokenFor("adminA")}`, "Content-Type": "application/json" }, body: JSON.stringify({ studentIds: [u("s1")], ...extra }) }).then((r) => r.json());
  const heard = () => [emails.filter((m) => m.to === "s1@x.test").length, Number(one(`select count(*) from notifications where type = 'tuition_reminder'`))].join();
  try {
    sql(`delete from notifications; delete from tuition_reminders`); emails.length = 0;
    // Nobody hears: the notices are off.
    sql(`update profiles set notification_prefs = '{"tuition": false}' where id = '${u("s1")}'`);
    const off = await send(bases[0]);
    expect(off.failed === 1 && heard() === "0,0", "off " + JSON.stringify(off));
    sql(`update profiles set notification_prefs = '{}' where id = '${u("s1")}'`);
    const both = await Promise.all([0, 1, 0, 1].map((i) => send(bases[i])));
    await ctx.settle(300);
    expect(heard() === "1,1" && both.filter((r) => r.sent === 1).length === 1 && both.filter((r) => r.skippedRecent === 1).length === 3, `${heard()} ${JSON.stringify(both.map((r) => [r.sent, r.skippedRecent, r.failed]))}`);
    const again = await send(bases[1], { override: true });
    expect(again.sent === 1 && heard() === "2,2", "on purpose " + heard());
  } finally { server2.close(); }
});

await check("more than 200 Zelle reports waiting: the number shown is how many wait, not how many are listed", async () => {
  sql(`insert into manual_payment_reports (school_id, payer_id, student_id, purpose, amount_cents, currency, memo_code, status) select '${u("sA")}', '${u("s1")}', '${u("s1")}', 'tuition', 100 + g, 'usd', 'SQ-MANY-' || g, 'pending' from generate_series(1, 230) g`);
  const r = ok(await call("GET", "/accounting/zelle/reports?status=pending", "adminA"), "queue");
  expect(r.reports.length === 200 && r.pendingCount === 230, `${r.reports.length} listed, ${r.pendingCount} said to wait`);
});

await check("emailing a receipt or a balance reminder to parents reaches only parents at that school", async () => {
  ok(await setPlan({ courseId: "cS", amountCents: 50000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "price", 201);
  ok(await enroll("cS", "s1"), "enrol", 201);
  const r = ok(await record(10000), "record", 201);
  emails.length = 0;
  const sent = ok(await call("POST", `/tuition/receipts/${r.entry.id}/email`, "adminA", { includeParents: true }), "email receipt");
  const to = emails.map((m) => m.to);
  expect(to.includes("p1@x.test") && to.includes("s1@x.test"), "student and their Alpha parent: " + to.join(", "));
  expect(!to.includes("px@x.test"), "Alpha's receipt e-mailed to a Beta parent: " + to.join(", ") + " " + JSON.stringify(sent));
  // Balance reminders with "notify parents".
  emails.length = 0;
  sql(`delete from notifications`);
  ok(await call("POST", "/accounting/reminders/send", "adminA", { studentIds: [u("s1")], notifyParents: true, override: true }), "reminders");
  await ctx.settle(300);
  const rto = emails.map((m) => m.to);
  expect(rto.includes("p1@x.test") && rto.includes("s1@x.test"), "reminder to the student and their Alpha parent: " + rto.join(", "));
  expect(!rto.includes("px@x.test"), "Alpha's balance reminder e-mailed to a Beta parent: " + rto.join(", "));
  expect(one(`select count(*) from notifications where user_id = '${u("pX")}'`) === "0", "Alpha's balance reminder in a Beta parent's bell");
  // The rows that did go out carry the school.
  expect(one(`select count(*) from notifications where type = 'tuition_reminder' and school_id is distinct from '${u("sA")}'`) === "0", "reminder rows without the school: " + one(`select json_agg(json_build_object('u', user_id, 's', school_id, 'l', link)) from notifications`));
});

// ── 3. Stripe Connect ────────────────────────────────────────────────────────
await check("connecting Stripe: when another admin starts it, the owner is told once (who, which school); the owner's own start tells nobody", async () => {
  stripeOn({ connected: false });
  ctx.db.profiles.push({ id: "adminA9", role: "admin", school_id: "sA", first_name: "Abe", last_name: "Second", email: "admina9@x.test" });
  sql(`update profiles set email_verified_at = now(), email_verified_address = 'admina9@x.test' where id = '${u("adminA9")}'`);
  sql(`update schools set stripe_connect_account_id = null, stripe_connect_charges_enabled = false, owner_id = '${u("adminA")}' where id = '${u("sA")}'`);
  try {
    const told = () => JSON.parse(one(`select coalesce(json_agg(json_build_object('to', user_id, 'body', body, 'link', link, 'school', school_id)), '[]') from notifications where type = 'payout_details_changed'`));
    // Without the owner's say-so another admin gets nowhere, and no account is made.
    const refused = await call("POST", "/schools/sA/stripe/connect", "adminA9", {});
    expect(refused.status === 403 && refused.json?.code === "owner_power_required" && told().length === 0, `admin not allowed payment details: ${show(refused)}`);
    expect(one(`select coalesce(stripe_connect_account_id, '-') from schools where id = '${u("sA")}'`) === "-", "a Stripe account was stored for an admin who wasn't allowed");
    ok(await call("PUT", "/schools/sA/owner-powers/adminA9", "adminA", { power: "payouts", allowed: true }), "owner allows payment details");
    const rs = await Promise.all([1, 2, 3].map(() => call("POST", "/schools/sA/stripe/connect", "adminA9", {})));
    expect(rs.every((r) => r.status === 200), "responses: " + rs.map(show).join(" | "));
    await ctx.settle(400);
    let n = told();
    expect(n.length === 1 && n[0].to === u("adminA") && /Abe Second/.test(n[0].body) && /Stripe/.test(n[0].body) && n[0].school === u("sA") && n[0].link === `/dashboard/admin/accounting?tab=settings&school=${u("sA")}`, `notices: ${JSON.stringify(n)}`);
    // Opening the onboarding link again makes no new account and no new notice.
    ok(await call("POST", "/schools/sA/stripe/connect", "adminA9", {}), "again");
    await ctx.settle(300);
    expect(told().length === 1, "told again for the same account");
    // The owner connecting their own school: nobody to tell.
    sql(`delete from notifications; update schools set stripe_connect_account_id = null where id = '${u("sA")}'`);
    ok(await call("POST", "/schools/sA/stripe/connect", "adminA", {}), "owner connects");
    await ctx.settle(300);
    expect(told().length === 0, `the owner was told about their own change: ${JSON.stringify(told())}`);
  } finally {
    stripeOff();
  }
});

await check("connecting Stripe with two clicks (or two admins) at once makes one Stripe account, not two", async () => {
  stripeOn({ connected: false });
  sql(`update schools set stripe_connect_account_id = null, stripe_connect_charges_enabled = false where id = '${u("sA")}'`);
  fake.accountDelayMs = 300;
  try {
    stripeCalls.length = 0;
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => call("POST", "/schools/sA/stripe/connect", "adminA", {})));
    const created = stripeCalls.filter((c) => c.method === "POST" && c.path === "/v1/accounts").length;
    expect(rs.every((r) => r.status === 200), "responses: " + rs.map(show).join(" | "));
    expect(created === 1, `${created} Stripe accounts created for one school`);
    const stored = one(`select stripe_connect_account_id from schools where id = '${u("sA")}'`);
    const linked = new Set(stripeCalls.filter((c) => c.path === "/v1/account_links").map((c) => c.params.account));
    expect(linked.size === 1 && linked.has(stored), `onboarding links for ${[...linked].join(", ")}, stored ${stored}`);
    // Once connected, connecting again reuses the account.
    stripeCalls.length = 0;
    ok(await call("POST", "/schools/sA/stripe/connect", "adminA", {}), "again");
    expect(stripeCalls.filter((c) => c.path === "/v1/accounts").length === 0, "a second account on a later click");
    // Nobody else may start or open it.
    for (const who of ["adminB", ...AWKWARD]) {
      for (const p of ["/schools/sA/stripe/connect", "/schools/sA/stripe/dashboard-link"]) {
        const r = await call("POST", p, who, {});
        expect(r.status === 403, `${who} POST ${p}: ${show(r)}`);
      }
      const g = await call("GET", "/schools/sA/stripe/status", who);
      expect(g.status === 403, `${who} reads Alpha's Stripe status: ${show(g)}`);
    }
    expect(one(`select stripe_connect_account_id from schools where id = '${u("sA")}'`) === stored, "account changed");
  } finally {
    fake.accountDelayMs = 0;
    stripeOff();
  }
});

// ── 4. "Mark paid" (no card payments yet) ────────────────────────────────────
await check("a double click on Mark paid never records more than is owed", async () => {
  const c = await fixedBilled("s1");
  const rs = await Promise.all([1, 2, 3, 4, 5].map(() => call("POST", `/tuition-payments/${c.id}/simulate-pay`, "adminA", {})));
  const okN = rs.filter((r) => r.status < 300).length;
  const st = await statement();
  expect(usd(st).creditCents === 0 && ledgerSum() <= 90000, `5 clicks at once recorded ${ledgerSum()} on a 900.00 charge (credit ${usd(st).creditCents}): ${rs.map((r) => r.status)}`);
  expect(ledgerSum() === okN * 30000, `${okN} accepted, ${ledgerSum()} recorded`);
  const paid = charges("s1")[0].inst.filter((i) => i.status === "paid").length;
  expect(paid === okN, `${paid} installments paid for ${okN} accepted clicks`);
  // Nobody else marks it paid.
  for (const who of ["adminB", "s1", "p1", ...AWKWARD]) {
    const before = ledgerSum();
    const r = await call("POST", `/tuition-payments/${c.id}/simulate-pay`, who, {});
    expect(r.status === 403 || r.status === 400 || r.status === 503, `${who} marks paid: ${show(r)}`);
    expect(ledgerSum() === before || who === "s1", `${who} changed the books`);
  }
});

// ── 5. Starting a payment twice at once ──────────────────────────────────────
await check("starting the same tuition payment from two tabs at once gives one charge and never an error", async () => {
  const plan = ok(await setPlan({ courseId: "cS", amountCents: 50000, currency: "usd", allowFullPayment: true, allowInstallments: true, installmentCount: 4 }), "price", 201);
  const rs = await Promise.all(Array.from({ length: 10 }, () => call("POST", "/tuition-payments", "s3", { tuitionPlanId: plan.id, paymentMethod: "installments" })));
  expect(rs.every((r) => r.status < 300), "some clicks failed: " + rs.filter((r) => r.status >= 300).map(show).join(" | "));
  expect(new Set(rs.map((r) => r.json?.id)).size === 1, "different charges handed back: " + [...new Set(rs.map((r) => r.json?.id))].join(", "));
  expect(charges("s3").length === 1, "charges: " + JSON.stringify(charges("s3")));
  expect(charges("s3")[0].inst.length === 4, "4 installments");
  // Mass assignment: amount, status and school in the body are ignored.
  const m = await call("POST", "/tuition-payments", "s2", { tuitionPlanId: plan.id, paymentMethod: "full", amountCents: 1, amount_cents: 1, status: "paid", schoolId: u("sB"), school_id: u("sB"), student_id: u("s1") });
  ok(m, "s2 starts", 201);
  const row = charges("s2")[0];
  expect(row && row.amount === 50000 && row.status === "pending" && one(`select school_id from tuition_payments where id = '${row.id}'`) === u("sA"), "mass assignment: " + JSON.stringify(row));
  // Another school's people can't start a charge on Alpha's plan.
  for (const who of ["adminB", "sB1", "pX", "orph", "sup"]) {
    const r = await call("POST", "/tuition-payments", who, { tuitionPlanId: plan.id, paymentMethod: "full" });
    expect(r.status >= 400 && r.status < 500, `${who} starts a charge on Alpha's plan: ${show(r)}`);
  }
  expect(one(`select count(*) from tuition_payments where school_id = '${u("sA")}'`) === "2", "charges: " + one(`select count(*) from tuition_payments`));
});

// ── 6. Amounts and dates the books can't hold ───────────────────────────────
await check("amounts beyond what the books hold and impossible dates are refused with a clear message, never a database error", async () => {
  ok(await setPlan({ courseId: "cS", amountCents: 50000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "price", 201);
  ok(await enroll("cS", "s1"), "enrol", 201);
  const tries = [
    ["POST", "/tuition-plans", { courseId: "cS", amountCents: 3_000_000_000, currency: "usd", allowFullPayment: true, allowInstallments: false }],
    ["POST", "/accounting/students/s1/ledger", { kind: "payment", amountCents: 3_000_000_000, method: "cash", allowCredit: true }],
    ["POST", "/accounting/students/s1/ledger", { kind: "adjustment", amountCents: -3_000_000_000, note: "big" }],
    ["POST", "/accounting/students/s1/ledger", { kind: "payment", amountCents: 100, method: "cash", paidOn: "2026-02-30" }],
    ["POST", "/accounting/expenses", { description: "Rent", amountCents: 3_000_000_000 }],
    ["POST", "/accounting/expenses", { description: "Rent", amountCents: "abc" }],
    ["POST", "/accounting/expenses", { description: "Rent", amountCents: 12.5 }],
    ["POST", "/accounting/expenses", { description: "Rent", amountCents: 100, expenseDate: "2026-02-30" }],
    ["POST", "/accounting/expenses", { description: "Rent", amountCents: 100, expenseDate: "soon" }],
    ["POST", "/accounting/expenses", { description: 42, amountCents: 100 }],
    ["POST", "/accounting/expenses", { description: "Rent", amountCents: 100, category: { x: 1 } }],
  ];
  for (const [m, p, b] of tries) {
    const r = await call(m, p, "adminA", b);
    expect(r.status === 400 && !rawDbError(r), `${p} ${JSON.stringify(b)}: ${show(r)}`);
  }
  const exp = ok(await call("POST", "/accounting/expenses", "adminA", { description: "Rent", amountCents: 100 }), "a real expense", 201);
  for (const b of [{ amountCents: 3_000_000_000 }, { amountCents: "abc" }, { expenseDate: "2026-02-30" }, { description: 7 }]) {
    const r = await call("PUT", `/accounting/expenses/${exp.id}`, "adminA", b);
    expect(r.status === 400 && !rawDbError(r), `PUT expense ${JSON.stringify(b)}: ${show(r)}`);
  }
  // Zelle: what arrived in the bank, too big for the books.
  ok(await call("PUT", "/accounting/zelle/settings", "adminA", { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "" }), "zelle on");
  const info = ok(await call("GET", "/zelle/pay-info", "s1"), "pay-info");
  const rep = ok(await call("POST", "/zelle/reports", "s1", { purpose: "tuition", memoCode: info.memoCode, memoToken: info.memoToken, option: "custom", amountCents: 10000 }), "report", 201);
  for (const b of [{ receivedAmountCents: 3_000_000_000 }, { receivedOn: "2026-02-30" }]) {
    const r = await call("POST", `/accounting/zelle/reports/${rep.report.id}/confirm`, "adminA", b);
    expect(r.status === 400 && !rawDbError(r), `confirm ${JSON.stringify(b)}: ${show(r)}`);
  }
  expect(one(`select status from manual_payment_reports where id = '${u(rep.report.id)}'`) === "pending", "the report stays pending");
  expect(ledgerSum() === 0 && one(`select count(*) from expenses`) === "1", "nothing recorded");
  // An export asked for with an impossible date is still the ledger export.
  for (const qs of ["from=2026-02-30", "to=2026-13-01", "from=abc"]) {
    const x = await ctx.callText("GET", `/accounting/export/payments?${qs}`, "adminA");
    expect(x.status === 200 && x.text.startsWith("Date Received,"), `export ?${qs}: ${x.status} ${x.text.slice(0, 80)}`);
  }
});

// ── 7. The application fee, back from Stripe before the webhook ─────────────
await check("an application fee confirmed on the way back from Stripe is recorded like the webhook's (method, session) and tells every admin of the school once", async () => {
  // adminB is also an admin at Alpha, working at Beta right now.
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("adminB")}', '${u("sA")}', 'admin') on conflict (user_id, school_id) do update set role = 'admin'`);
  const appId = one(`insert into student_applications (school_id, applicant_id, status, kind, fee_status, fee_amount_cents, fee_currency)
                     values ('${u("sA")}', '${u("s3")}', 'received', 'application', 'awaiting_payment', 2500, 'usd') returning id`);
  stripeOn();
  try {
    ok(await call("POST", `/applications/${appId}/fee-checkout`, "s3", {}), "checkout");
    const s = [...sessions.values()].at(-1);
    expect(s && s.account === "acct_alpha" && s.amount_total === 2500, "session " + JSON.stringify(s));
    Object.assign(s, { status: "complete", payment_status: "paid", payment_intent: "pi_fee_redirect" });
    sql(`delete from notifications`);
    const c = ok(await call("POST", `/applications/${appId}/fee-checkout/confirm`, "s3", {}), "confirm");
    expect(c.feeStatus === "paid", "confirm " + JSON.stringify(c));
    const row = JSON.parse(one(`select json_build_object('m', fee_payment_method, 's', fee_stripe_session_id, 'pi', fee_stripe_payment_intent_id) from student_applications where id = '${appId}'`));
    expect(row.m === "stripe" && row.s === s.id && row.pi === "pi_fee_redirect", "recorded as: " + JSON.stringify(row));
    await ctx.settle(300);
    const told = () => JSON.parse(one(`select coalesce(json_agg(json_build_object('u', user_id, 's', school_id)), '[]') from notifications where type = 'application_fee_paid'`));
    const t1 = told();
    expect(t1.some((x) => x.u === u("adminA")) && t1.some((x) => x.u === u("adminB")), "admins told: " + JSON.stringify(t1));
    expect(t1.every((x) => x.s === u("sA")), "told without the school: " + JSON.stringify(t1));
    // The webhook arrives afterwards: no second payment, no second notice.
    await sendEvent({ ...s });
    expect(told().length === t1.length, "told again by the webhook: " + JSON.stringify(told()));
    expect(one(`select fee_status from student_applications where id = '${appId}'`) === "paid", "still paid once");
    // The P&L counts it once, as a card payment.
    const today = new Date().toISOString().slice(0, 10);
    const pl = ok(await call("GET", `/accounting/summary?from=${today}&to=${today}`, "adminA"), "P&L");
    expect(pl.applicationFeesCents === 2500 && pl.revenueByMethod.some((m) => m.method === "online" && m.amountCents === 2500), "P&L: " + JSON.stringify(pl).slice(0, 400));
  } finally {
    stripeOff();
  }
});

// ── 8. Payment notices name their school ─────────────────────────────────────
await check("a confirmed Zelle payment whose link to the ledger was lost: undoing it still takes the payment out, so confirming again doesn't count it twice", async () => {
  ok(await setPlan({ courseId: "cS", amountCents: 50000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "price", 201);
  ok(await enroll("cS", "s1"), "enrol", 201);
  ok(await call("PUT", "/accounting/zelle/settings", "adminA", { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "" }), "zelle on");
  const info = ok(await call("GET", "/zelle/pay-info?studentId=s1", "p1"), "pay-info");
  const rep = ok(await call("POST", "/zelle/reports", "p1", { purpose: "tuition", studentId: "s1", memoCode: info.memoCode, memoToken: info.memoToken, option: "custom", amountCents: 10000 }), "report", 201);
  ok(await call("POST", `/accounting/zelle/reports/${rep.report.id}/confirm`, "adminA", {}), "confirm");
  // What a failed write of the link leaves behind (it was never checked).
  sql(`update manual_payment_reports set ledger_entry_id = null`);
  const live = () => Number(sql(`select coalesce(sum(amount_cents),0) from tuition_ledger_entries where kind='payment' and method='zelle' and voided_at is null`).trim());
  expect(live() === 10000, "seed: " + live());
  const undo = await call("POST", `/accounting/zelle/reports/${rep.report.id}/reopen`, "adminA", { reason: "by mistake" });
  expect(undo.status < 300 ? live() === 0 : live() === 10000 && sql(`select status from manual_payment_reports`).trim() === "confirmed", `after undo (${undo.status}): ${live()} still counted`);
  if (undo.status < 300) ok(await call("POST", `/accounting/zelle/reports/${rep.report.id}/confirm`, "adminA", {}), "confirm again");
  expect(live() === 10000, "counted " + live() + " for one payment of 10000");
});

await check("payment notices (receipt, Zelle reported / confirmed / not received / undone) name their school and open in it", async () => {
  ok(await setPlan({ courseId: "cS", amountCents: 50000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "price", 201);
  ok(await enroll("cS", "s1"), "enrol", 201);
  ok(await call("PUT", "/accounting/zelle/settings", "adminA", { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "" }), "zelle on");
  sql(`delete from notifications`);
  // p1 pays by Zelle, the admin confirms, undoes, confirms again; another is not received.
  const info = ok(await call("GET", "/zelle/pay-info?studentId=s1", "p1"), "pay-info");
  const rep = ok(await call("POST", "/zelle/reports", "p1", { purpose: "tuition", studentId: "s1", memoCode: info.memoCode, memoToken: info.memoToken, option: "custom", amountCents: 10000 }), "report", 201);
  ok(await call("POST", `/accounting/zelle/reports/${rep.report.id}/confirm`, "adminA", {}), "confirm");
  ok(await call("POST", `/accounting/zelle/reports/${rep.report.id}/reopen`, "adminA", { reason: "by mistake" }), "undo");
  ok(await call("POST", `/accounting/zelle/reports/${rep.report.id}/confirm`, "adminA", {}), "confirm again");
  const info2 = ok(await call("GET", "/zelle/pay-info", "s1"), "pay-info 2");
  const rep2 = ok(await call("POST", "/zelle/reports", "s1", { purpose: "tuition", memoCode: info2.memoCode, memoToken: info2.memoToken, option: "custom", amountCents: 5000 }), "report 2", 201);
  ok(await call("POST", `/accounting/zelle/reports/${rep2.report.id}/reject`, "adminA", { reason: "nothing arrived" }), "not received");
  await ctx.settle(400);
  // The books: confirm, undo, confirm = one live payment.
  expect(ledgerSum() === 10000, "confirm, undo, confirm: " + ledgerSum());
  const rows = JSON.parse(one(`select coalesce(json_agg(json_build_object('type', type, 'user', user_id, 'school', school_id, 'link', link)), '[]') from notifications`));
  const types = new Set(rows.map((r) => r.type));
  for (const t of ["zelle_payment_reported", "zelle_payment_confirmed", "zelle_payment_reopened", "zelle_payment_not_received", "tuition_payment_received"]) {
    expect(types.has(t), `no ${t} notice: ${[...types].join(", ")}`);
  }
  const bad = rows.filter((r) => r.school !== u("sA") || !String(r.link ?? "").includes(`school=${u("sA")}`));
  expect(bad.length === 0, "notices without their school or a link into it: " + JSON.stringify(bad.slice(0, 4)));
  // Nobody outside Alpha was told.
  expect(!rows.some((r) => [u("pX"), u("adminB")].includes(r.user)), "a Beta account was told about Alpha's payment");
  // A card payment beyond the balance: the admins' alert opens that student's statement.
  sql(`delete from notifications`);
  stripeOn();
  try {
    const ch = JSON.parse(one(`select json_build_object('p', p.id, 'i', i.id) from tuition_payments p join tuition_installments i on i.payment_id = p.id where p.student_id = '${u("s1")}' limit 1`));
    await webhook({ paymentId: ch.p, installmentId: ch.i, amount: 60000, pi: "pi_over" });
  } finally {
    stripeOff();
  }
  await ctx.settle(300);
  const over = JSON.parse(one(`select coalesce(json_agg(json_build_object('u', user_id, 's', school_id, 'l', link)), '[]') from notifications where type = 'tuition_overpaid'`));
  expect(over.length >= 1 && over.every((r) => r.s === u("sA") && r.l.includes("tab=students") && r.l.includes(`student=${u("s1")}`)), "overpaid alert: " + JSON.stringify(over));
});

// ── 9. Twenty at once ────────────────────────────────────────────────────────
await check("20 confirms, 20 undos, 20 voids and 20 refunds at once: each happens once, and refunds never exceed what was paid", async () => {
  ok(await setPlan({ courseId: "cS", amountCents: 50000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "price", 201);
  ok(await enroll("cS", "s1"), "enrol", 201);
  ok(await call("PUT", "/accounting/zelle/settings", "adminA", { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "" }), "zelle on");
  const info = ok(await call("GET", "/zelle/pay-info", "s1"), "pay-info");
  const rep = ok(await call("POST", "/zelle/reports", "s1", { purpose: "tuition", memoCode: info.memoCode, memoToken: info.memoToken, option: "custom", amountCents: 30000 }), "report", 201);
  const twenty = (fn) => Promise.all(Array.from({ length: 20 }, fn));
  const confirms = await twenty(() => call("POST", `/accounting/zelle/reports/${rep.report.id}/confirm`, "adminA", {}));
  expect(confirms.filter((r) => r.status === 200).length === 1 && ledgerSum() === 30000, `confirms: ${confirms.map((r) => r.status)} ledger ${ledgerSum()}`);
  const undos = await twenty(() => call("POST", `/accounting/zelle/reports/${rep.report.id}/reopen`, "adminA", { reason: "by mistake" }));
  expect(undos.filter((r) => r.status === 200).length === 1 && ledgerSum() === 0, `undos: ${undos.map((r) => r.status)} ledger ${ledgerSum()}`);
  const again = await twenty(() => call("POST", `/accounting/zelle/reports/${rep.report.id}/confirm`, "adminA", {}));
  expect(again.filter((r) => r.status === 200).length === 1 && ledgerSum() === 30000, `confirm again: ${again.map((r) => r.status)} ledger ${ledgerSum()}`);
  expect(one(`select count(*) from tuition_ledger_entries where student_id = '${u("s1")}' and voided_at is not null`) === "1", "one voided entry from the undo");
  // Refunds: 300 was paid; 20 refunds of 100 at once -> at most 3.
  const refunds = await twenty(() => call("POST", "/accounting/students/s1/ledger", "adminA", { kind: "refund", amountCents: 10000, method: "cash" }));
  const refunded = Number(one(`select coalesce(sum(amount_cents), 0) from tuition_ledger_entries where student_id = '${u("s1")}' and kind = 'refund' and voided_at is null`));
  expect(refunded <= 30000 && refunded === refunds.filter((r) => r.status === 201).length * 10000, `refunds: ${refunds.map((r) => r.status)} refunded ${refunded}`);
  // Voids: one entry voided by 20 requests at once.
  const pay = ok(await record(5000), "cash 50", 201);
  const voids = await twenty(() => call("POST", `/accounting/ledger/${pay.entry.id}/void`, "adminA", { reason: "duplicate" }));
  expect(voids.filter((r) => r.status === 200).length === 1, `voids: ${voids.map((r) => r.status)}`);
  const st = await statement();
  expect(usd(st).creditCents >= 0 && usd(st).outstandingCents === 50000 - 30000 + refunded, "balance after it all " + JSON.stringify(usd(st)));
});

// ── 10. The books agree ──────────────────────────────────────────────────────
await check("ledger = statement = receipts = balances = charges list = exports = P&L after payments by every path, a refund, a void, a discount and credit", async () => {
  const c = await fixedBilled("s1");
  ok(await record(20000), "cash 200", 201);
  const voidMe = ok(await record(5000, { method: "bank_transfer" }), "transfer 50", 201);
  ok(await call("POST", `/accounting/ledger/${voidMe.entry.id}/void`, "adminA", { reason: "entered twice" }), "void");
  ok(await call("POST", `/accounting/students/s1/ledger`, "adminA", { kind: "discount", amountCents: 3000, label: "Sibling" }), "discount 30", 201);
  stripeOn();
  try {
    await webhook({ paymentId: c.id, installmentId: c.inst[1].id, amount: 30000, pi: "pi_books" });
  } finally {
    stripeOff();
  }
  ok(await call("PUT", "/accounting/zelle/settings", "adminA", { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "" }), "zelle on");
  const info = ok(await call("GET", "/zelle/pay-info", "s1"), "pay-info");
  const rep = ok(await call("POST", "/zelle/reports", "s1", { purpose: "tuition", memoCode: info.memoCode, memoToken: info.memoToken, option: "custom", amountCents: 15000 }), "report", 201);
  ok(await call("POST", `/accounting/zelle/reports/${rep.report.id}/confirm`, "adminA", {}), "zelle 150");
  ok(await call("POST", `/accounting/students/s1/ledger`, "adminA", { kind: "refund", amountCents: 4000, method: "cash", outsideStripe: true }), "refund 40", 201);
  // What's left (900 - 200 - 300 - 150 + 40 - 30 = 260) plus 100 as credit.
  const last = ok(await record(36000, { allowCredit: true }), "pay the rest + 100 credit", 201);

  const st = await statement();
  const t = usd(st);
  expect(t.billedCents === 90000 && t.outstandingCents === 0 && t.creditCents === 10000 && t.discountCents === 3000, "statement totals " + JSON.stringify(t));
  // Every payment path in the SQL books, voids excluded.
  const payments = Number(one(`select coalesce(sum(case when kind = 'refund' then -amount_cents else amount_cents end), 0) from tuition_ledger_entries where student_id = '${u("s1")}' and kind in ('payment', 'refund') and voided_at is null`));
  expect(payments === 20000 + 30000 + 15000 - 4000 + 36000, "SQL net payments " + payments);
  // The P&L (today), the ledger CSV and the statement agree.
  const today = new Date().toISOString().slice(0, 10);
  const pl = ok(await call("GET", `/accounting/summary?from=${today}&to=${today}`, "adminA"), "P&L");
  expect(pl.tuitionRevenueCents === payments && pl.refundsCents === 4000 && pl.tuitionCollectedCents === payments + 4000 && pl.discountsCents === 3000, "P&L " + JSON.stringify(pl).slice(0, 400));
  const byMethod = Object.fromEntries(pl.revenueByMethod.map((m) => [m.method, m.amountCents]));
  expect(byMethod.cash === 20000 - 4000 + 36000 && byMethod.online === 30000 && byMethod.zelle === 15000 && !byMethod.bank_transfer, "P&L by method " + JSON.stringify(byMethod));
  const csv = await ctx.callText("GET", "/accounting/export/payments", "adminA");
  const lines = csv.text.split("\n").slice(1).map((l) => l.split(","));
  const signedActive = lines.filter((l) => l[11] === "active" && (l[4] === "payment" || l[4] === "refund")).reduce((s, l) => s + Math.round(Number(l[10]) * 100), 0);
  expect(signedActive === payments, `ledger CSV ${signedActive} vs ${payments}`);
  expect(lines.some((l) => l[11] === "void" && l[9] === "50.00"), "the void is in the CSV, marked");
  // Balances (screen and CSV) and the charges list.
  const bal = ok(await call("GET", "/accounting/balances", "adminA"), "balances").rows.find((r) => r.studentId === "s1");
  expect(bal.totalBilledCents === 90000 && bal.balanceCents === 0 && bal.creditCents === 10000 && bal.totalDiscountCents === 3000 && bal.totalPaidCents === t.paidCents && bal.status === "paid", "balances row " + JSON.stringify(bal));
  const bcsv = await ctx.callText("GET", "/accounting/export/balances", "adminA");
  expect(new RegExp(`Sam One,s1@x\\.test,Paid in full,USD,900\\.00,${(t.paidCents / 100).toFixed(2)},30\\.00,0\\.00,100\\.00`).test(bcsv.text), "balances CSV " + bcsv.text.slice(0, 400));
  const list = ok(await call("GET", "/tuition-payments", "adminA"), "charges").find((x) => x.studentId === "s1");
  expect(list.remainingCents === 0 && list.status === "paid" && list.billedCents === 90000, "charges list " + JSON.stringify(list));
  expect(charges("s1")[0].status === "paid" && charges("s1")[0].inst.every((i) => i.status === "paid"), "stored statuses " + JSON.stringify(charges("s1")));
  // The student, the parent and the last receipt see the same.
  const mine = ok(await call("GET", "/tuition/me/statement", "s1"), "own");
  const par = ok(await call("GET", "/tuition/students/s1/statement", "p1"), "parent");
  for (const [who, x] of [["student", mine], ["parent", par]]) {
    expect(JSON.stringify(usd(x)) === JSON.stringify(t), `${who} totals ${JSON.stringify(usd(x))} vs ${JSON.stringify(t)}`);
  }
  const rc = ok(await call("GET", `/tuition/receipts/${last.entry.id}`, "s1"), "receipt");
  expect(rc.amountCents === 36000 && rc.remaining[0].outstandingCents === 0 && rc.remaining[0].creditCents === 10000, "last receipt " + JSON.stringify(rc).slice(0, 300));
  // The void shows to the family as void, the discount only to the admin's view of entries? (discounts are shown to both)
  expect(mine.entries.some((e) => e.id === voidMe.entry.id && e.voidedAt), "the student sees the voided payment as void");
});

await check("exports neutralise spreadsheet formulas in every free-text cell (names, notes, references, Zelle notes)", async () => {
  sql(`update profiles set first_name = '=HYPERLINK("http://evil.test","x")', last_name = '+1' where id = '${u("s1")}'`);
  ok(await setPlan({ courseId: "cS", amountCents: 50000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "price", 201);
  ok(await enroll("cS", "s1"), "enrol", 201);
  ok(await record(1000, { reference: "@SUM(1+1)", note: "-2+3+cmd|' /C calc'!A0" }), "record", 201);
  ok(await call("POST", "/accounting/expenses", "adminA", { description: "=1+1", category: "\t=cmd", amountCents: 100 }), "expense", 201);
  ok(await call("PUT", "/accounting/zelle/settings", "adminA", { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "" }), "zelle on");
  const info = ok(await call("GET", "/zelle/pay-info", "s1"), "pay-info");
  ok(await call("POST", "/zelle/reports", "s1", { purpose: "tuition", memoCode: info.memoCode, memoToken: info.memoToken, option: "custom", amountCents: 1000, note: "=IMPORTXML(\"http://evil.test\")", confirmationRef: "+44" }), "report", 201);
  for (const p of ["/accounting/export/payments", "/accounting/export/balances", "/accounting/export/expenses", "/accounting/export/zelle"]) {
    const r = await ctx.callText("GET", p, "adminA");
    expect(r.status === 200, `${p}: ${r.status}`);
    // A cell that starts (after an optional quote) with = + - @ or a tab is a formula.
    const cells = r.text.split("\n").slice(1).flatMap((l) => l.match(/("([^"]|"")*"|[^,]*)/g) ?? []);
    const bad = cells.map((c) => c.replace(/^"|"$/g, "")).filter((c) => /^[=+@\t]/.test(c) || (/^-/.test(c) && !/^-?\d+(\.\d+)?$/.test(c)));
    expect(bad.length === 0, `${p} formula cells: ${JSON.stringify(bad)}`);
  }
});

await check("the Stripe webhook refuses an unsigned, forged or replayed-with-another-secret event, and a missing secret without saying which setting", async () => {
  const c = await fixedBilled("s1");
  const body = JSON.stringify({ id: "evt_x", object: "event", type: "checkout.session.completed", account: "acct_alpha",
    data: { object: { id: "cs_x", object: "checkout.session", payment_status: "paid", amount_total: 30000, currency: "usd", payment_intent: "pi_x",
      metadata: { tuition_payment_id: u(c.id), tuition_installment_id: u(c.inst[0].id) } } } });
  const post = (headers) => fetch(`${base}/stripe/webhook`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body }).then(async (r) => ({ status: r.status, text: await r.text() }));
  const ts = Math.floor(Date.now() / 1000);
  const signed = (secret, t = ts) => `t=${t},v1=${crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
  // Stripe not set up at all.
  stripeOff();
  expect((await post({ "Stripe-Signature": signed(WHSEC) })).status === 503, "no Stripe: not 503");
  // The key is set but the webhook secret isn't: refused, and the reply doesn't name the setting.
  process.env.STRIPE_SECRET_KEY = "sk_test_realstack";
  sql(`update schools set stripe_connect_account_id = 'acct_alpha', stripe_connect_charges_enabled = true where id = '${u("sA")}'`);
  try {
    const noSecret = await post({ "Stripe-Signature": signed(WHSEC) });
    expect(noSecret.status >= 500 && !/STRIPE_|whsec|secret/i.test(noSecret.text), "missing secret: " + noSecret.status + " " + noSecret.text);
    process.env.STRIPE_WEBHOOK_SECRET = WHSEC;
    for (const [what, h] of [["no signature", {}], ["garbage", { "Stripe-Signature": "t=1,v1=00" }], ["another secret", { "Stripe-Signature": signed("whsec_other") }], ["old timestamp", { "Stripe-Signature": signed(WHSEC, ts - 3600) }]]) {
      const r = await post(h);
      expect(r.status === 400, `${what}: ${r.status} ${r.text}`);
    }
    expect(ledgerSum() === 0, "a refused event recorded money");
    const good = await post({ "Stripe-Signature": signed(WHSEC) });
    expect(good.status === 200 && ledgerSum() === 30000, "the real event: " + good.text + " " + ledgerSum());
  } finally {
    stripeOff();
  }
});


// ── Owner's follow-ups (Dec 2026): each failed before its change ────────────

await check("the P&L is one per currency: USD and EUR are never added together, expenses carry their currency, the expenses export names it", async () => {
  ok(await setPlan({ courseId: "cS", amountCents: 50000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "price", 201);
  ok(await enroll("cS", "s1"), "enrol", 201);
  ok(await record(20000), "usd 200", 201);
  ok(await record(7000, { currency: "eur", allowCredit: true }), "eur 70", 201);
  ok(await call("POST", "/accounting/expenses", "adminA", { description: "Rent", amountCents: 5000 }), "usd expense", 201);
  ok(await call("POST", "/accounting/expenses", "adminA", { description: "Loyer", amountCents: 3000, currency: "eur" }), "eur expense", 201);
  expect(one(`select currency from expenses where description = 'Loyer'`) === "eur", "the expense's currency wasn't kept");
  const bad = await call("POST", "/accounting/expenses", "adminA", { description: "x", amountCents: 1, currency: "xyz" });
  expect(bad.status === 400, "unknown currency accepted: " + show(bad));
  const today = new Date().toISOString().slice(0, 10);
  const pl = ok(await call("GET", `/accounting/summary?from=${today}&to=${today}`, "adminA"), "P&L");
  const byCur = Object.fromEntries((pl.currencies ?? []).map((c) => [c.currency, c]));
  expect(byCur.usd && byCur.eur, "no per-currency P&L: " + JSON.stringify(pl).slice(0, 300));
  expect(byCur.usd.revenueCents === 20000 && byCur.usd.expensesCents === 5000 && byCur.usd.netCents === 15000, "USD " + JSON.stringify(byCur.usd));
  expect(byCur.eur.revenueCents === 7000 && byCur.eur.expensesCents === 3000 && byCur.eur.netCents === 4000, "EUR " + JSON.stringify(byCur.eur));
  expect(byCur.usd.revenueByMethod.every((m) => m.amountCents === 20000) && byCur.eur.expensesByCategory.every((c) => c.amountCents === 3000), "methods/categories mixed");
  expect(pl.currency === "usd" && pl.revenueCents === 20000 && pl.expensesCents === 5000, "top-level figures mix currencies: " + JSON.stringify({ c: pl.currency, r: pl.revenueCents, e: pl.expensesCents }));
  const months = [...byCur.usd.monthly, ...byCur.eur.monthly];
  expect(months.length === 2 && byCur.usd.monthly[0].revenueCents === 20000 && byCur.eur.monthly[0].revenueCents === 7000, "monthly mixed " + JSON.stringify(months));
  const csv = await ctx.callText("GET", `/accounting/export/expenses?from=${today}&to=${today}`, "adminA");
  expect(/^Category,Description,Currency,Amount,Date/.test(csv.text) && /Loyer,EUR,30\.00/.test(csv.text) && /Rent,USD,50\.00/.test(csv.text), "expenses CSV " + csv.text);
});

await check("only a student or an applicant starts a tuition charge on their own account; parents, teachers, staff and admins are refused", async () => {
  const plan = ok(await setPlan({ courseId: "cS", amountCents: 50000, currency: "usd", allowFullPayment: true, allowInstallments: false }), "price", 201);
  sql(`insert into student_applications (school_id, applicant_id, status, kind) values ('${u("sA")}', '${u("appl")}', 'received', 'application'), ('${u("sA")}', '${u("applR")}', 'rejected', 'application')`);
  const start = (who) => call("POST", "/tuition-payments", who, { tuitionPlanId: plan.id, paymentMethod: "full" });
  for (const who of ["p1", "tA", "staffA", "adminA", "applR", "pX", "adminB", "sup", "orph"]) {
    const r = await start(who);
    expect(r.status === 403, `${who} starts a tuition charge on their own account: ${show(r)}`);
  }
  expect(one(`select count(*) from tuition_payments`) === "0", "charges were made: " + one(`select count(*) from tuition_payments`));
  const st = await start("s3");
  expect(st.status === 201, "the student: " + show(st));
  // mm teaches at Beta (working there now) and is a student at Alpha: their own Alpha charge is fine.
  expect((await start("mm")).status === 201, "a student of Alpha who works at Beta");
  const ap = await start("appl");
  expect(ap.status === 201 && one(`select school_id from tuition_payments where student_id = '${u("appl")}'`) === u("sA"), "the applicant: " + show(ap));
  // ... and can pay it: their own charge, by card.
  stripeOn();
  try {
    ok(await call("POST", `/tuition-payments/${ap.json.id}/checkout-session`, "appl", {}), "applicant checkout");
  } finally {
    stripeOff();
  }
  // The student's and the parent's payment screens still work.
  ok(await call("GET", "/tuition-payments/me", "s3"), "student's charges");
  ok(await call("GET", "/tuition/me/statement", "s3"), "student statement");
  ok(await enroll("cS", "s1"), "enrol s1", 201);
  ok(await call("GET", "/tuition/students/s1/statement", "p1"), "parent statement");
});

await check("no installment below 0.50: plans that would produce one are refused (fixed, one payment, flexible), and a student can't pick the split on an older plan", async () => {
  const tries = [
    [{ courseId: "cS", amountCents: 100, currency: "usd", allowFullPayment: false, allowInstallments: true, installmentCount: 3 }, "1.00 in 3"],
    [{ courseId: "cS", amountCents: 500, currency: "usd", allowFullPayment: true, allowInstallments: true, installmentCount: 12 }, "5.00 in 12"],
    [{ courseId: "cS", amountCents: 40, currency: "usd", allowFullPayment: true, allowInstallments: false }, "0.40 in one payment"],
    [{ courseId: "cS", amountCents: 30, currency: "eur", allowFullPayment: true, allowInstallments: true, installmentMode: "flexible" }, "flexible 0.30"],
  ];
  for (const [b, what] of tries) {
    const r = await setPlan(b);
    expect(r.status === 400 && r.json?.code === "installment_too_small", `${what}: ${show(r)}`);
  }
  expect(one(`select count(*) from tuition_plans`) === "0", "a plan was saved");
  ok(await setPlan({ courseId: "cS", amountCents: 150, currency: "usd", allowFullPayment: false, allowInstallments: true, installmentCount: 3 }), "1.50 in 3 (0.50 each)", 201);
  ok(await setPlan({ programId: "pF", amountCents: 0, currency: "usd", allowFullPayment: true, allowInstallments: false }), "free", 201);
  // A plan saved before the rule (written directly): the student can't choose its split.
  sql(`update tuition_plans set amount_cents = 100, installment_count = 3, allow_full_payment = true where course_id = '${u("cS")}'`);
  const planId = one(`select id from tuition_plans where course_id = '${u("cS")}'`);
  const r = await call("POST", "/tuition-payments", "s3", { tuitionPlanId: planId, paymentMethod: "installments" });
  expect(r.status === 400 && r.json?.code === "installment_too_small", "split of an old plan: " + show(r));
  ok(await call("POST", "/tuition-payments", "s3", { tuitionPlanId: planId, paymentMethod: "full" }), "paying it all at once still works", 201);
});

await check("refunds made in Stripe land in the books once each (partial ones too), a failed refund is undone, and the school is told", async () => {
  const c = await fixedBilled("s1");
  stripeOn();
  try {
    const pi = "pi_refund_me";
    await webhook({ paymentId: c.id, installmentId: c.inst[0].id, amount: 30000, pi });
    expect(ledgerSum() === 30000, "card payment");
    const refunds = () => JSON.parse(one(`select coalesce(json_agg(json_build_object('ref', reference, 'cents', amount_cents, 'void', voided_at is not null, 'src', source, 'pay', payment_id) order by recorded_at), '[]') from tuition_ledger_entries where kind = 'refund'`));
    sql(`delete from notifications`);
    // A partial refund (charge.refunded carrying it).
    const charge = { id: "ch_1", object: "charge", payment_intent: pi, amount: 30000, amount_refunded: 10000, currency: "usd", refunds: { object: "list", data: [{ id: "re_1", object: "refund", amount: 10000, currency: "usd", status: "succeeded", payment_intent: pi }] } };
    const ev = (type, object, account = "acct_alpha") => sendEvent(object, account, type);
    expect((await ev("charge.refunded", charge)).status === 200, "event");
    expect(refunds().length === 1 && refunds()[0].cents === 10000 && refunds()[0].ref === "re_1" && refunds()[0].pay === u(c.id), "partial refund not recorded: " + JSON.stringify(refunds()));
    // The same refund again, by both event types, 10 deliveries at once: still once.
    await Promise.all([...Array(5)].flatMap(() => [ev("charge.refunded", charge), ev("refund.created", charge.refunds.data[0])]));
    expect(refunds().length === 1, "recorded twice: " + JSON.stringify(refunds()));
    // A second partial refund, pending first, then succeeded, then failed.
    const re2 = { id: "re_2", object: "refund", amount: 5000, currency: "usd", status: "pending", payment_intent: pi };
    await ev("refund.created", re2);
    expect(refunds().length === 1, "a pending refund was recorded");
    await ev("refund.updated", { ...re2, status: "succeeded" });
    expect(refunds().length === 2 && refunds()[1].cents === 5000 && !refunds()[1].void, "succeeded refund: " + JSON.stringify(refunds()));
    await ev("refund.failed", { ...re2, status: "failed" });
    expect(refunds()[1].void, "a failed refund stayed in the books: " + JSON.stringify(refunds()));
    // charge.refunded without the list: the refunds are asked from Stripe.
    fake.refunds.set(pi, [{ id: "re_1", object: "refund", amount: 10000, currency: "usd", status: "succeeded", payment_intent: pi }, { id: "re_3", object: "refund", amount: 2500, currency: "usd", status: "succeeded", payment_intent: pi }]);
    await ev("charge.refunded", { ...charge, amount_refunded: 12500, refunds: null });
    expect(refunds().filter((r) => !r.void).map((r) => r.ref).sort().join(",") === "re_1,re_3", "listed refunds: " + JSON.stringify(refunds()));
    // From another school's account: ignored.
    await ev("refund.created", { id: "re_beta", object: "refund", amount: 100, currency: "usd", status: "succeeded", payment_intent: pi }, "acct_beta");
    expect(!refunds().some((r) => r.ref === "re_beta"), "a refund from Beta's account changed Alpha's books");
    // The books: 300 paid, 125 refunded.
    const t = usd(await statement());
    expect(t.refundCents === 12500 && t.outstandingCents === 90000 - 30000 + 12500, "statement " + JSON.stringify(t));
    const today = new Date().toISOString().slice(0, 10);
    const pl = ok(await call("GET", `/accounting/summary?from=${today}&to=${today}`, "adminA"), "P&L");
    expect(pl.refundsCents === 12500 && pl.tuitionRevenueCents === 30000 - 12500, "P&L " + JSON.stringify(pl).slice(0, 300));
    await ctx.settle(300);
    const told = JSON.parse(one(`select coalesce(json_agg(json_build_object('t', type, 's', school_id, 'l', link, 'u', user_id)), '[]') from notifications where type like 'tuition_refund%'`));
    const ok1 = told.filter((x) => x.t === "tuition_refunded");
    expect(ok1.length === 3 && ok1.every((x) => x.s === u("sA") && x.l.includes(`student=${u("s1")}`)), "refund alerts (re_1, re_2, re_3 once each): " + JSON.stringify(told));
    expect(told.some((x) => x.t === "tuition_refund_failed"), "no alert for the failed refund");
    expect(!told.some((x) => x.u === u("adminB")), "Beta told");
  } finally {
    stripeOff();
  }
});

await check("while a bank debit for a charge is still processing, a second checkout for it is refused; once it fails, paying again works", async () => {
  const c = await fixedBilled("s1");
  stripeOn();
  try {
    ok(await call("POST", `/tuition-payments/${c.id}/checkout-session`, "s1", { returnTo: "dashboard" }), "first checkout");
    const s = [...sessions.values()].at(-1);
    Object.assign(s, { status: "complete", payment_status: "unpaid", payment_intent: "pi_debit" });
    fake.intents.set("pi_debit", "processing");
    const again = await call("POST", `/tuition-payments/${c.id}/checkout-session`, "s1", { returnTo: "dashboard" });
    expect(again.status === 409 && again.json?.code === "payment_pending", "second checkout while the debit is processing: " + show(again));
    // Stripe can't be asked: refused too, never a second checkout.
    fake.intentsDown = true;
    const down = await call("POST", `/tuition-payments/${c.id}/checkout-session`, "s1", { returnTo: "dashboard" });
    fake.intentsDown = false;
    expect(down.status === 409, "Stripe unreachable: " + show(down));
    // The debit failed: a new checkout is fine.
    fake.intents.set("pi_debit", "requires_payment_method");
    const retry = ok(await call("POST", `/tuition-payments/${c.id}/checkout-session`, "s1", { returnTo: "dashboard" }), "after the debit failed");
    expect(/checkout\.stripe\.test/.test(retry.url), "url " + JSON.stringify(retry));
    // The application fee path refuses the same way.
    const appId = one(`insert into student_applications (school_id, applicant_id, status, kind, fee_status, fee_amount_cents, fee_currency)
                       values ('${u("sA")}', '${u("s3")}', 'received', 'application', 'awaiting_payment', 2500, 'usd') returning id`);
    ok(await call("POST", `/applications/${appId}/fee-checkout`, "s3", {}), "fee checkout");
    Object.assign([...sessions.values()].at(-1), { status: "complete", payment_status: "unpaid", payment_intent: "pi_fee_debit" });
    fake.intents.set("pi_fee_debit", "processing");
    const fee2 = await call("POST", `/applications/${appId}/fee-checkout`, "s3", {});
    expect(fee2.status === 409 && fee2.json?.code === "payment_pending", "second fee checkout: " + show(fee2));
  } finally {
    stripeOff();
  }
});

await check("two server instances: Mark paid and starting a charge are claimed in the database, never twice", async () => {
  // A second, independent copy of the API (its own in-memory locks), like a second server.
  const mod2 = await import(pathToFileURL(process.env.APP_OUT || path.join(RS_HERE, "out/app.mjs")).href + "?instance=2");
  const server2 = mod2.app.listen(0);
  await new Promise((r) => server2.once("listening", r));
  const base2 = `http://127.0.0.1:${server2.address().port}/api`;
  let ipN = 0;
  const callOn = async (b, method, p, who, body) => {
    const r = await fetch(b + translatePath(p), { method, headers: { Authorization: `Bearer ${tokenFor(who)}`, "Content-Type": "application/json", "X-Forwarded-For": `10.88.0.${++ipN % 250}` }, body: body ? JSON.stringify(toDb(body)) : undefined });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  try {
    const c = await fixedBilled("s1");
    const rs = await Promise.all([...Array(8)].map((_, i) => callOn(i % 2 ? base2 : base, "POST", `/tuition-payments/${c.id}/simulate-pay`, "adminA", {})));
    const okN = rs.filter((r) => r.status === 200).length;
    expect(ledgerSum() === okN * 30000 && ledgerSum() <= 90000 && usd(await statement()).creditCents === 0, `8 clicks on two servers: ${okN} accepted, ${ledgerSum()} recorded: ${rs.map((r) => r.status)}`);
    expect(charges("s1")[0].inst.filter((i) => i.status === "paid").length === okN, "installments paid vs accepted");
    const plan = ok(await setPlan({ courseId: "cS", amountCents: 50000, currency: "usd", allowFullPayment: true, allowInstallments: true, installmentCount: 4 }), "price", 201);
    const starts = await Promise.all([...Array(10)].map((_, i) => callOn(i % 2 ? base2 : base, "POST", "/tuition-payments", "s3", { tuitionPlanId: plan.id, paymentMethod: "installments" })));
    expect(starts.every((r) => r.status < 300) && new Set(starts.map((r) => r.json?.id)).size === 1, "starts: " + starts.map((r) => `${r.status}:${r.json?.id ?? r.json?.error}`).join(" "));
    expect(charges("s3").length === 1 && charges("s3")[0].inst.length === 4, "charges " + JSON.stringify(charges("s3")));
  } finally {
    server2.close();
  }
});

// ── A database that stops answering halfway through a payment ───────────────
// Whatever read or write fails, card money is never answered "received" and
// lost: the webhook answers 500, Stripe sends the event again, and the books
// end up exactly as if nothing had gone wrong. Every request the webhook makes
// is failed in turn: that one only ("blip"), and that one and all after it ("down").
const pid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const APPL = `(id, school_id, applicant_id, status, kind, fee_status, fee_amount_cents, fee_currency, enroll_course_id)`;
const paidWays = {
  "a tuition instalment": () => {
    sql(`insert into tuition_payments (id, school_id, student_id, amount_cents, currency, status, payment_method, installment_count) values ('${pid(1)}', '${u("sA")}', '${u("s1")}', 60000, 'usd', 'pending', 'installments', 2);
         insert into tuition_installments (id, payment_id, installment_number, amount_cents, status, due_date) values ('${pid(2)}', '${pid(1)}', 1, 30000, 'pending', '2027-01-01'), ('${pid(3)}', '${pid(1)}', 2, 30000, 'pending', '2027-02-01')`);
    return {
      type: "checkout.session.completed", object: { amount_total: 30000, metadata: { tuition_payment_id: pid(1), tuition_installment_id: pid(2) } },
      state: `select json_build_object('ledger', (select json_agg(json_build_array(kind, amount_cents, reference, installment_id)) from tuition_ledger_entries), 'inst', (select json_agg(json_build_array(status, stripe_payment_intent_id) order by installment_number) from tuition_installments), 'pay', (select json_agg(json_build_array(status, provider)) from tuition_payments))`,
      right: (s) => s.ledger?.length === 1 && s.ledger[0][1] === 30000 && s.inst[0][0] === "paid" && s.pay[0][0] === "partial",
    };
  },
  "a refund made in Stripe": () => {
    sql(`insert into tuition_payments (id, school_id, student_id, amount_cents, currency, status, payment_method, installment_count) values ('${pid(1)}', '${u("sA")}', '${u("s1")}', 30000, 'usd', 'paid', 'full', 1);
         insert into tuition_installments (id, payment_id, installment_number, amount_cents, status, due_date) values ('${pid(2)}', '${pid(1)}', 1, 30000, 'paid', '2027-01-01');
         insert into tuition_ledger_entries (school_id, student_id, payment_id, installment_id, amount_cents, currency, kind, source, reference, method, paid_on) values ('${u("sA")}', '${u("s1")}', '${pid(1)}', '${pid(2)}', 30000, 'usd', 'payment', 'stripe', 'pi_fault', 'online', current_date)`);
    return {
      type: "refund.created", object: { id: "re_fault", object: "refund", amount: 10000, currency: "usd", status: "succeeded" },
      state: `select json_build_object('ledger', (select json_agg(json_build_array(kind, amount_cents, reference) order by kind) from tuition_ledger_entries))`,
      right: (s) => s.ledger.length === 2 && s.ledger[1][1] === 10000,
    };
  },
  "an application fee": () => {
    sql(`insert into student_applications ${APPL} values ('${pid(4)}', '${u("sA")}', '${u("s3")}', 'received', 'application', 'awaiting_payment', 2500, 'usd', null)`);
    return {
      type: "checkout.session.completed", object: { amount_total: 2500, metadata: { type: "application_fee", applicationId: pid(4), schoolId: u("sA") } },
      state: `select json_agg(json_build_array(fee_status, fee_payment_method, fee_stripe_payment_intent_id)) from student_applications`,
      right: (s) => s[0][0] === "paid" && s[0][2] === "pi_fault",
    };
  },
  "a course enrolment": () => {
    sql(`insert into tuition_plans (school_id, course_id, amount_cents, currency, allow_full_payment, allow_installments) values ('${u("sA")}', '${u("cS")}', 50000, 'usd', true, false);
         insert into student_applications ${APPL} values ('${pid(4)}', '${u("sA")}', '${u("s3")}', 'submitted', 'enrollment', 'awaiting_payment', 50000, 'usd', '${u("cS")}')`);
    return {
      type: "checkout.session.completed", object: { amount_total: 50000, metadata: { type: "application_fee", applicationId: pid(4), schoolId: u("sA") } },
      state: `select json_build_object('app', (select json_agg(json_build_array(status, fee_status)) from student_applications), 'ledger', (select json_agg(json_build_array(kind, amount_cents, reference)) from tuition_ledger_entries), 'bills', (select json_agg(amount_cents) from tuition_payments), 'in', (select count(*) from course_enrollments where student_id = '${u("s3")}' and course_id = '${u("cS")}' and status = 'active'))`,
      right: (s) => s.app[0].join() === "approved,paid" && s.ledger?.length === 1 && s.bills?.length === 1 && s.in === 1,
    };
  },
  "a deposit for an approved application": () => {
    sql(`insert into student_applications ${APPL} values ('${pid(4)}', '${u("sA")}', '${u("s3")}', 'approved', 'application', 'not_required', null, 'usd', null);
         insert into admission_payments (id, school_id, application_id, payer_kind, payer_name, payer_email, student_name, due_when, registration_cents, tuition_cents, stripe_session_id) values ('${pid(6)}', '${u("sA")}', '${pid(4)}', 'applicant', 'Sid', 'sid@x.test', 'Sid', 'approval', 10000, 20000, 'cs_fault')`);
    return {
      type: "checkout.session.completed", object: { amount_total: 30000, metadata: { type: "admission_payment", admissionPaymentId: pid(6) } },
      state: `select json_build_object('p', (select json_agg(json_build_array(status, applied_at is not null, stripe_payment_intent_id)) from admission_payments), 'ledger', (select json_agg(json_build_array(kind, amount_cents, reference)) from tuition_ledger_entries))`,
      right: (s) => s.p[0].join() === "paid,true,pi_fault" && s.ledger?.length === 1 && s.ledger[0][1] === 30000,
    };
  },
  "a donation": () => {
    sql(`insert into donations (id, school_id, donor_name, donor_email, amount_cents, method, reference, stripe_session_id) values ('${pid(5)}', '${u("sA")}', 'Dee', 'dee@x.test', 5000, 'card', 'G-1', 'cs_fault')`);
    return {
      type: "checkout.session.completed", object: { amount_total: 5000, metadata: { type: "donation", donationId: pid(5) } },
      state: `select json_agg(json_build_array(status, stripe_payment_intent_id)) from donations`,
      right: (s) => s[0].join() === "received,pi_fault",
    };
  },
};
for (const [what, arrange] of Object.entries(paidWays)) {
  await check(`${what} by card is never lost when the database stops answering at any step: 500, and Stripe's retry puts it right once`, async () => {
    ctx.allow500();
    stripeOn();
    const sendIt = (w) => sendEvent({ id: "cs_fault", object: "checkout.session", payment_status: "paid", status: "complete", currency: "usd", payment_intent: "pi_fault", ...w.object }, "acct_alpha", w.type);
    const stateOf = (w) => JSON.parse(one(w.state) || "null");
    const wrong = [];
    try {
      let n = 0;
      gw.failRest = () => { n++; return false; };
      let w = arrange();
      expect((await sendIt(w)).status === 200 && w.right(stateOf(w)), "without a fault: " + one(w.state));
      const steps = n, clean = one(w.state);
      expect(steps > 2, "the webhook asked the database nothing");
      for (const mode of ["blip", "down"]) {
        for (let k = 1; k <= steps; k++) {
          gw.failRest = null;
          ctx.seed(); stripeOn();
          w = arrange();
          let i = 0, hit = "";
          gw.failRest = (m, p) => { i++; const f = mode === "blip" ? i === k : i >= k; if (f && !hit) hit = `${m} ${p.split("?")[0]}`; return f; };
          const first = await sendIt(w);
          gw.failRest = null;
          const after = one(w.state);
          if (first.status === 200 && !w.right(JSON.parse(after || "null"))) { wrong.push(`${mode} at ${k} (${hit}): answered 200, books ${after}`); continue; }
          if (first.status !== 200 && first.status !== 500) wrong.push(`${mode} at ${k}: ${first.status}`);
          // Stripe tries again minutes later.
          sql(`update student_applications set reviewed_at = reviewed_at - interval '5 minutes'`);
          const again = await sendIt(w);
          const end = one(w.state);
          if (again.status !== 200 || end !== clean) wrong.push(`${mode} at ${k} (${hit}): first ${first.status}, retry ${again.status}: ${end}, not ${clean}`);
        }
      }
    } finally { gw.failRest = null; stripeOff(); }
    expect(!wrong.length, `${wrong.length} lost or wrong:\n    ` + wrong.slice(0, 12).join("\n    "));
  });
}

await check("a refund's events in the wrong order: one that failed is never booked by an earlier 'succeeded' that Stripe sends again later", async () => {
  const c = await fixedBilled("s1");
  stripeOn();
  try {
    await webhook({ paymentId: c.id, installmentId: c.inst[0].id, amount: 30000, pi: "pi_order" });
    const re = { id: "re_order", object: "refund", amount: 10000, currency: "usd", status: "failed", payment_intent: "pi_order" };
    fake.refunds.set("pi_order", [re]);
    expect((await sendEvent(re, "acct_alpha", "refund.failed")).status === 200, "failed first");
    // The event of an hour before, which our server couldn't take then.
    expect((await sendEvent({ ...re, status: "succeeded" }, "acct_alpha", "refund.updated")).status === 200, "succeeded after it");
    const t = usd(await statement());
    expect(t.refundCents === 0 && t.paidCents === 30000 && ledgerSum() === 30000, "a refund that never happened is in the books: " + JSON.stringify(t));
  } finally { fake.refunds.delete("pi_order"); stripeOff(); }
});

await check("a card payment recorded late (Stripe's retry) takes in the refund that arrived before it", async () => {
  const c = await fixedBilled("s1");
  stripeOn();
  try {
    const re = { id: "re_early", object: "refund", amount: 10000, currency: "usd", status: "succeeded", payment_intent: "pi_late" };
    fake.refunds.set("pi_late", [re]);
    expect((await sendEvent(re, "acct_alpha", "refund.created")).status === 200, "refund event");
    const paid = { id: "cs_late", payment_status: "paid", status: "complete", amount_total: 30000, currency: "usd", payment_intent: "pi_late", metadata: { tuition_payment_id: u(c.id), tuition_installment_id: u(c.inst[0].id) } };
    for (let i = 0; i < 2; i++) expect((await sendEvent(paid, "acct_alpha", "checkout.session.completed", Math.floor(Date.now() / 1000) - 7200)).status === 200, "late event");
    const t = usd(await statement());
    // 300.00 paid, 100.00 given back: 200.00 counts, once.
    expect(t.paidCents === 20000 && t.refundCents === 10000 && t.outstandingCents === 70000, "the refund is in no book: " + JSON.stringify(t));
  } finally { fake.refunds.delete("pi_late"); stripeOff(); }
});

await check("Mark paid and a card checkout refuse, changing nothing, when the ledger can't be written or read", async () => {
  ctx.allow500();
  const c = await fixedBilled("s1");
  const inst = () => one(`select string_agg(status, ',' order by installment_number) || '/' || (select status from tuition_payments) from tuition_installments`);
  const before = inst();
  try {
    gw.failRest = (m, p) => m === "POST" && p.startsWith("/tuition_ledger_entries");
    const r = await call("POST", `/tuition-payments/${c.id}/simulate-pay`, "adminA", {});
    expect(r.status === 500 && inst() === before, `Mark paid: ${show(r)}, now ${inst()}`);
    gw.failRest = null;
    ok(await call("POST", `/tuition-payments/${c.id}/simulate-pay`, "adminA", {}), "again");
    expect(ledgerSum() === 30000 && inst() !== before, "recorded once: " + ledgerSum() + inst());
    // 100.00 of the second instalment paid in cash: the card is asked for the other 200.00, never all 300.00.
    ok(await record(10000), "cash", 201);
    stripeOn();
    gw.failRest = (m, p) => m === "GET" && p.startsWith("/tuition_ledger_entries");
    const n = stripeCalls.length;
    const co = await call("POST", `/tuition-payments/${c.id}/checkout-session`, "s1", {});
    expect(co.status === 500 && stripeCalls.length === n, "checkout with an unknown balance: " + show(co) + JSON.stringify(stripeCalls.slice(n)).slice(0, 300));
  } finally { gw.failRest = null; stripeOff(); }
});

await check("a card payment for a deleted student, application or gift, or of another amount: the admins of the school it was paid to are told once, nobody else, and nothing is booked", async () => {
  const c = await fixedBilled("s1");
  sql("delete from notifications");
  const told = () => JSON.parse(one(`select coalesce(json_agg(json_build_object('to', user_id, 'title', title, 'body', body) order by user_id), '[]') from notifications where type = 'stray_card_payment'`));
  const gone = "00000000-0000-4000-a000-00000000dead";
  const paid = (n, metadata, x = {}) => ({ id: `cs_stray_${n}`, payment_status: "paid", status: "complete", amount_total: 12345, currency: "usd", payment_intent: `pi_stray_${n}`, customer_details: { email: "payer@x.test" }, metadata, ...x });
  const KINDS = {
    tuition: { tuition_payment_id: gone, tuition_installment_id: gone },
    fee: { type: "application_fee", applicationId: gone, schoolId: u("sA") },
    deposit: { type: "admission_payment", admissionPaymentId: gone, schoolId: u("sA") },
    gift: { type: "donation", donationId: gone, schoolId: u("sA") },
  };
  stripeOn();
  try {
    for (const [n, meta] of Object.entries(KINDS)) {
      sql("delete from notifications");
      // Not paid yet, or on an account no school here has: nobody is told.
      expect((await sendEvent(paid(n, meta, { payment_status: "unpaid" }))).status === 200 && (await sendEvent(paid(n, meta), "acct_nobody")).status === 200, n);
      expect(told().length === 0, `${n}: told of what isn't theirs ${JSON.stringify(told())}`);
      // Twice: Stripe sends an event again now and then.
      for (let i = 0; i < 2; i++) { const r = await sendEvent(paid(n, meta)); expect(r.status === 200, `${n}: ${r.status} ${r.text}`); }
      const rows = told(), admins = JSON.parse(one(`select json_agg(id order by id) from profiles where role = 'admin' and school_id = '${u("sA")}'`));
      expect(JSON.stringify([...new Set(rows.map((r) => r.to))]) === JSON.stringify(admins) && rows.length === admins.length, `${n}: told ${JSON.stringify(rows)}, admins ${JSON.stringify(admins)}`);
      expect(rows.every((r) => /123\.45/.test(r.title) && r.body.includes(`pi_stray_${n}`) && r.body.includes("payer@x.test") && !/\{\{/.test(r.title + r.body)), `${n}: ${JSON.stringify(rows[0])}`);
    }
    expect(ledgerSum() === 0, "booked " + ledgerSum());
    // A payment that is somebody's is never called a stray one.
    sql("delete from notifications");
    await webhook({ paymentId: c.id, installmentId: c.inst[0].id, amount: 30000, pi: "pi_fine" });
    await webhook({ paymentId: c.id, installmentId: c.inst[0].id, amount: 30000, pi: "pi_fine" });
    expect(told().length === 0 && ledgerSum() === 30000, "a good payment: " + JSON.stringify(told()) + ledgerSum());
  } finally { stripeOff(); }
});

await check("the test payment button: a server whose NODE_ENV is missing or misspelled never lets a student clear their own tuition; staff can still mark it paid", async () => {
  const was = process.env.NODE_ENV, allow = process.env.ALLOW_SIMULATED_PAYMENTS;
  delete process.env.ALLOW_SIMULATED_PAYMENTS;
  const c = await fixedBilled("s1");
  try {
    for (const [i, env] of [undefined, "", "prod", "Production", "production", "live"].entries()) {
      if (env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = env;
      const mod = await import(pathToFileURL(process.env.APP_OUT || path.join(RS_HERE, "out/app.mjs")).href + `?instance=env${i}`);
      const server = mod.app.listen(0);
      await new Promise((r) => server.once("listening", r));
      const pay = (who) => fetch(`http://127.0.0.1:${server.address().port}/api/tuition-payments/${c.id}/simulate-pay`, { method: "POST", headers: { Authorization: `Bearer ${tokenFor(who)}`, "Content-Type": "application/json" }, body: "{}" });
      try {
        const r = await pay("s1");
        expect(r.status === 503 && ledgerSum() === 0, `NODE_ENV=${env}: ${r.status} ${await r.text()}, ${ledgerSum()} credited`);
        if (env === "prod") { expect((await pay("adminA")).status === 200 && ledgerSum() === 30000, "staff could not mark it paid"); sql("delete from tuition_ledger_entries"); }
      } finally { server.close(); }
    }
  } finally {
    process.env.NODE_ENV = was;
    if (allow !== undefined) process.env.ALLOW_SIMULATED_PAYMENTS = allow;
  }
});

const failed = ctx.finish();
https.request = realHttpsRequest;
fakeStripe.close();
process.exit(failed ? 1 : 0);
