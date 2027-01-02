// Sponsorships and donations (sponsorship-donations.sql) on the REAL stack: settings, the
// smallest share per school and program, applying for someone else as a guest and signed in,
// who is emailed what and when, approval (confirming the sponsor, an address that already has
// an account, bulk approve), the sponsor's parent access and how it ends, the share on the
// tuition pages, donations by Zelle and card (forged, replayed, refunded), and other schools'
// people trying all of it.
//   node suites/giving/run.mjs [filter]
import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import { makeCtx } from "../../realctx.mjs";
import { gw } from "../../gateway.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const seedObject = () => {
  const s = coreSeed();
  s.schools[0].applications_open = true;
  s.schools[1].applications_open = true;
  s.profiles.push(
    { id: "owen", role: "parent", school_id: "sB", first_name: "Owen", last_name: "Giver", email: "owen@x.test" },
    { id: "loner", role: null, school_id: null, first_name: "Lou", last_name: "Loner", email: "loner@x.test" },
    { id: "superP", role: "platform_supervisor", school_id: null, first_name: "Pat", last_name: "Platform", email: "superp@x.test" },
    { id: "boss", role: "super_admin", school_id: null, first_name: "Bo", last_name: "Boss", email: "boss@x.test" },
  );
  s.school_memberships = [
    { user_id: "adminA", school_id: "sA", role: "admin" }, { user_id: "adminB", school_id: "sB", role: "admin" },
    { user_id: "tA", school_id: "sA", role: "teacher" }, { user_id: "s1", school_id: "sA", role: "student" }, { user_id: "s2", school_id: "sA", role: "student" },
    { user_id: "p1", school_id: "sA", role: "parent" }, { user_id: "p2", school_id: "sA", role: "parent" },
    { user_id: "sB1", school_id: "sB", role: "student" }, { user_id: "owen", school_id: "sB", role: "parent" },
  ];
  s.programs = [{ id: "prog1", school_id: "sA", name: "Diploma", is_active: true }, { id: "prog2", school_id: "sA", name: "Certificate", is_active: true }, { id: "progB", school_id: "sB", name: "Beta Diploma", is_active: true }];
  s.courses.push({ id: "cP1", school_id: "sA", teacher_id: "tA", title: "Algebra", is_published: true, program_id: "prog1" });
  s.tuition_plans = [{ id: "tp1", school_id: "sA", program_id: "prog1", course_id: null, amount_cents: 120000, currency: "usd", allow_full_payment: true, allow_installments: false, installment_count: 1 }];
  s.registration_fees = [{ id: "rf1", school_id: "sA", program_id: null, course_id: null, amount_cents: 20000, currency: "usd" }];
  s.student_applications = []; s.application_course_selections = []; s.application_form_responses = []; s.application_email_codes = [];
  s.school_giving_settings = [{ school_id: "sA", sponsorship_enabled: true, sponsor_min_percent: 50, donations_enabled: true, donation_instructions: "Bring a cheque to the office." }];
  s.program_sponsor_minimums = [{ program_id: "prog2", school_id: "sA", min_percent: 75 }];
  s.application_sponsors = []; s.donations = [];
  return s;
};

const ctx = await makeCtx({ name: "giving", seedObject });
const { call, expect, ok, show, sql, A, emails, settle, base } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const n = (q) => Number(one(q));
// The sponsorship settings are the owner's (owner power "admission_payments"): the admins here own their schools.
// Their emails are confirmed: how donors send money waits for it (lib/emailGate.ts; suites/owner-powers).
const check = (name, fn) => ctx.check(name, async () => { sql(`update schools set owner_id='${u("adminA")}' where id='${u("sA")}'; update schools set owner_id='${u("adminB")}' where id='${u("sB")}';
  update profiles p set email_verified_at = now(), email_verified_address = lower(u.email) from auth.users u where u.id = p.id and p.role = 'admin'`); await fn(); });

// The public form takes 20 submissions an hour from one address: more cases than that need another.
let ipN = 0;
const nextIp = () => ({ "X-Forwarded-For": `10.77.0.${(ipN++ % 12) + 1}` });

// ── helpers ────────────────────────────────────────────────────────────────
const mailTo = (to) => emails.filter((m) => m.to.toLowerCase() === to.toLowerCase());
async function ticket(email, schoolId = "sA") {
  ok(await call("POST", "/guest-applications/send-code", null, { email, schoolId }), "send code");
  const code = mailTo(email).map((m) => /\b(\d{6})\b/.exec(m.subject)?.[1]).filter(Boolean).at(-1);
  return ok(await call("POST", "/guest-applications/verify-code", null, { email, code }), "verify").verificationToken;
}
const sponsorship = (extra = {}) => ({
  student: { firstName: "Stella", lastName: "Star", email: "stella@x.test" },
  phone: "+1 (555) 010-2030", relationship: "friend", percent: 60, responsible: true, ...extra,
});
const guestBody = (token, extra = {}, sp = {}) => ({ verificationToken: token, firstName: "Grace", lastName: "Giver", schoolId: "sA", programId: "prog1", message: "She is brilliant", locale: "en", sponsorship: sponsorship(sp), ...extra });
async function sponsored(sp = {}, extra = {}, email = "grace@x.test") {
  const token = await ticket(email);
  const r = await call("POST", "/guest-applications", null, guestBody(token, extra, sp));
  expect(r.status === 201, "sponsored application " + show(r));
  await settle(150);
  return r.json;
}
const approve = (id, extra = {}, who = "adminA") => call("PATCH", `/applications/${id}/status`, who, { status: "approved", ...extra });
const uid = (email) => one(`select id from profiles where lower(email)=lower('${email}')`);
const linked = (parent, student) => n(`select count(*) from parent_student_links where parent_id='${parent}' and student_id='${student}'`);
const roleIn = (id, school = "sA") => one(`select coalesce((select role from school_memberships where user_id='${id}' and school_id='${u(school)}'), '')`);
const settings = (extra = {}) => ({ sponsorshipEnabled: true, minPercent: 50, sponsorshipMessage: null, donationsEnabled: true, donationMessage: null, donationInstructions: "Bring a cheque.", amounts: [2500], currency: "usd", programMinimums: [], ...extra });
const gift = (extra = {}, school = "sA") => call("POST", `/schools/${school}/donations`, null, { name: "Dana Donor", email: "dana@x.test", amountCents: 5000, method: "other", locale: "en", ...extra });

// ── Stripe, in-process ──────────────────────────────────────────────────────
const sessions = new Map(); const refunds = new Map(); let seq = 0; let stripeDown = false;
const fakeStripe = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (stripeDown) { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { type: "invalid_request_error", message: "no" } })); return; }
    const p = Object.fromEntries(new URLSearchParams(body)); seq += 1;
    let out = { id: `obj_${seq}` };
    if (req.method === "POST" && req.url === "/v1/checkout/sessions") {
      out = { id: `cs_test_giving${seq}`, object: "checkout.session", status: "open", payment_status: "unpaid", url: `https://checkout.stripe.test/${seq}`, amount_total: Number(p["line_items[0][price_data][unit_amount]"]), currency: p["line_items[0][price_data][currency]"],
        metadata: Object.fromEntries(Object.entries(p).filter(([k]) => /^metadata\[/.test(k)).map(([k, v]) => [k.slice(9, -1), v])), account: req.headers["stripe-account"], success_url: p.success_url };
      sessions.set(out.id, out);
    } else if (req.url.startsWith("/v1/checkout/sessions/")) out = sessions.get(req.url.split("/")[4].split("?")[0]) ?? out;
    else if (req.url.startsWith("/v1/refunds")) out = { object: "list", data: refunds.get(new URL(req.url, "http://x").searchParams.get("payment_intent")) ?? [], has_more: false, url: "/v1/refunds" };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(out));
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
const WHSEC = "whsec_giving";
async function withStripe(fn) {
  process.env.STRIPE_SECRET_KEY = "sk_test_giving"; process.env.STRIPE_WEBHOOK_SECRET = WHSEC;
  sql(`update schools set stripe_connect_account_id='acct_alpha', stripe_connect_charges_enabled=true where id='${u("sA")}'; update schools set stripe_connect_account_id='acct_beta', stripe_connect_charges_enabled=true where id='${u("sB")}'`);
  try { await fn(); } finally {
    delete process.env.STRIPE_SECRET_KEY; delete process.env.STRIPE_WEBHOOK_SECRET; stripeDown = false;
    sql(`update schools set stripe_connect_account_id=null, stripe_connect_charges_enabled=false`);
  }
}
async function event(type, object, account = "acct_alpha") {
  const payload = JSON.stringify({ id: `evt_${++seq}`, object: "event", type, account, data: { object } });
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", WHSEC).update(`${ts}.${payload}`).digest("hex");
  const r = await fetch(`${base}/stripe/webhook`, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${ts},v1=${sig}` }, body: payload });
  await settle(200);
  return r.status;
}
const paid = (s, extra = {}) => ({ ...s, status: "complete", payment_status: "paid", payment_intent: `pi_${s.id}`, ...extra });

// ── 1. Settings ─────────────────────────────────────────────────────────────
await check("settings: only this school's admins read or change them; programs of another school refused; bad values refused; a partial save changes nothing", async () => {
  for (const who of ["tA", "s1", "p1", "loner", "superP"]) {
    for (const [m, p] of [["GET", "/giving/settings"], ["PUT", "/giving/settings"], ["GET", "/giving/sponsorships"], ["GET", "/giving/donations"]]) {
      const r = await call(m, p, who, m === "PUT" ? settings() : undefined);
      expect(r.status === 403 || (who === "loner" && r.status === 400), `${who} ${m} ${p}: ${show(r)}`);
    }
  }
  expect((await call("GET", "/giving/settings", null)).status === 401, "signed out");
  const v = ok(await call("GET", "/giving/settings", "adminA"), "read");
  expect(v.sponsorshipEnabled && v.minPercent === 50 && v.programs.find((p) => p.id === "prog2").minPercent === 75 && !v.programs.some((p) => p.id === "progB"), JSON.stringify(v));
  const b = ok(await call("GET", "/giving/settings", "adminB"), "Beta reads its own");
  expect(b.sponsorshipEnabled === false && b.programs.length === 1, "Beta starts off " + JSON.stringify(b));
  for (const bad of [{ minPercent: 52 }, { minPercent: 0 }, { minPercent: 105 }, { minPercent: "50" }, { amounts: [10] }, { amounts: [1, 2, 3, 4, 5, 6, 7].map((x) => x * 1000) }, { currency: "xxx" }, { sponsorshipEnabled: undefined }, { programMinimums: [{ programId: "progB", minPercent: 60 }] }, { programMinimums: [{ programId: "prog1", minPercent: 3 }] }, { donationMessage: "x".repeat(1001) }]) {
    const r = await call("PUT", "/giving/settings", "adminA", settings(bad));
    expect(r.status === 400, JSON.stringify(bad).slice(0, 80) + " " + show(r));
  }
  expect(n(`select sponsor_min_percent from school_giving_settings where school_id='${u("sA")}'`) === 50 && n("select count(*) from program_sponsor_minimums") === 1, "nothing changed");
  const saved = ok(await call("PUT", "/giving/settings", "adminA", settings({ minPercent: 30, programMinimums: [{ programId: "prog1", minPercent: 40 }] })), "save");
  expect(saved.minPercent === 30 && saved.programs.find((p) => p.id === "prog1").minPercent === 40 && saved.programs.find((p) => p.id === "prog2").minPercent === null, "saved, the other program is back on the school's " + JSON.stringify(saved.programs));
  const none = await call("PUT", "/giving/settings", "adminB", settings({ donationInstructions: "" }));
  expect(none.status === 409 && none.json.code === "no_way_to_give", "no way to pay " + show(none));
});

await check("public: what a visitor sees; off, closed, suspended and deleted schools show nothing", async () => {
  const p = ok(await call("GET", "/schools/sA/giving/public", null), "public");
  expect(p.sponsorship.minPercent === 50 && p.sponsorship.programs.find((x) => x.id === "prog2").minPercent === 75, JSON.stringify(p));
  expect(p.sponsorship.programs.find((x) => x.id === "prog1").tuition.amountCents === 120000, "tuition without the separate registration fee");
  expect(p.donations.methods.join() === "other" && !JSON.stringify(p).includes("cheque"), "methods, and no payment details before a gift " + JSON.stringify(p.donations));
  sql(`update tuition_plans set registration_included = true where id='${u("tp1")}'`);
  const inc = ok(await call("GET", "/schools/sA/giving/public", null), "included");
  expect(inc.sponsorship.programs.find((x) => x.id === "prog1").tuition.amountCents === 100000, "a registration fee inside the price is taken off");
  const b = ok(await call("GET", "/schools/sB/giving/public", null), "Beta");
  expect(b.sponsorship === null && b.donations === null, "off " + JSON.stringify(b));
  sql(`update schools set applications_open=false where id='${u("sA")}'`);
  const closed = ok(await call("GET", "/schools/sA/giving/public", null), "closed");
  expect(closed.sponsorship === null && closed.donations, "closed to applications: no sponsoring, donations stay");
  sql(`update schools set is_active=false where id='${u("sA")}'`);
  expect((await call("GET", "/schools/sA/giving/public", null)).status === 403 && (await gift()).status === 403, "suspended");
  sql(`update schools set is_active=true, deleted_at=now() where id='${u("sA")}'`);
  expect((await call("GET", "/schools/sA/giving/public", null)).status === 404 && (await gift()).status === 404, "deleted");
  expect((await call("GET", "/schools/nope/giving/public", null)).status === 404, "not an id");
});

// ── 2. Applying ─────────────────────────────────────────────────────────────
await check("sponsoring as a guest: the student's application; the sponsor is thanked at once; the student hears nothing; the school is told whom to call", async () => {
  const r = await sponsored();
  const a = JSON.parse(one(`select row_to_json(a) from student_applications a where id='${u(r.id)}'`));
  expect(a.applicant_id === null && a.applicant_email === "stella@x.test" && a.applicant_first_name === "Stella" && a.sponsored === true && a.email_verified_at === null, "the application is Stella's, her address unproven " + JSON.stringify(a));
  const s = JSON.parse(one(`select row_to_json(x) from application_sponsors x where application_id='${u(r.id)}'`));
  expect(s.email === "grace@x.test" && s.phone === "+1 (555) 010-2030" && s.relationship === "friend" && s.percent === 60 && s.responsible_at && !s.contacted_at, JSON.stringify(s));
  const g = mailTo("grace@x.test").at(-1);
  expect(/Thank you for sponsoring Stella Star at Alpha/.test(g.subject) && /60%/.test(g.html) && g.html.includes("/applications/status#"), "thank-you " + g.subject);
  expect(mailTo("stella@x.test").length === 0, "Stella was written to before approval");
  const admin = mailTo("adminA@x.test").at(-1);
  expect(/sponsored/i.test(admin.subject + admin.html) && admin.html.includes("Grace Giver"), "the school hears " + admin?.subject);
  expect(n("select count(*) from auth.users where email in ('stella@x.test','grace@x.test')") === 0, "no accounts yet");
  const st = ok(await call("POST", "/guest-applications/status", null, { token: r.statusToken }), "status page");
  expect(st.sponsorship.percent === 60 && st.sponsorship.firstName === "Grace" && st.applicant.firstName === "Stella", JSON.stringify(st.sponsorship));
  const row = ok(await call("GET", "/applications", "adminA"), "list").find((x) => x.id === r.id);
  expect(row.sponsor.phone === "+1 (555) 010-2030" && row.sponsor.email === "grace@x.test" && !row.status_token_hash, "admin sees how to reach the sponsor");
});

await check("sponsoring: every missing or wrong detail is refused, the code can be used again after fixing it; the smallest share is the program's, else the school's", async () => {
  const token = await ticket("grace@x.test");
  const cases = [
    [{ phone: undefined }, "invalid_phone"], [{ phone: "12" }, "invalid_phone"], [{ phone: "call me maybe 5550102030" }, "invalid_phone"],
    [{ relationship: undefined }, "invalid_relationship"], [{ relationship: "stranger" }, "invalid_relationship"], [{ relationship: "other" }, "invalid_relationship"],
    [{ percent: 45 }, "invalid_percent"], [{ percent: 51 }, "invalid_percent"], [{ percent: 101 }, "invalid_percent"], [{ percent: "60" }, "invalid_percent"], [{ percent: 105 }, "invalid_percent"],
    [{ responsible: false }, "not_responsible"], [{ responsible: "true" }, "not_responsible"],
    [{ student: { firstName: "Stella", lastName: "Star" } }, "invalid_student_email"], [{ student: { firstName: "", lastName: "Star", email: "stella@x.test" } }, "invalid_student_name"],
    [{ student: { firstName: "Me", lastName: "Myself", email: " GRACE@x.test" } }, "same_email"],
  ];
  for (const [sp, code] of cases) {
    const r = await call("POST", "/guest-applications", null, guestBody(token, {}, sp), nextIp());
    expect(r.status === 400 && r.json.code === code, `${JSON.stringify(sp)} ${show(r)}`);
  }
  for (const bad of [null, "x", [], 5]) expect((await call("POST", "/guest-applications", null, { ...guestBody(token), sponsorship: bad }, nextIp())).status === 400, "sponsorship " + JSON.stringify(bad));
  // Told what is wrong only once the code can be used again, however slow the database is just then.
  let released = 0;
  gw.fault = (service, m, p) => (m === "PATCH" && /application_email_codes/.test(p) && ++released === 2 ? { hold: settle(500) } : null);
  const t0 = Date.now();
  const refused = await call("POST", "/guest-applications", null, guestBody(token, {}, { percent: 45 }), nextIp());
  gw.fault = null;
  expect(refused.status === 400 && released === 2 && Date.now() - t0 >= 450, `answered after ${Date.now() - t0} ms, before the code was given back (${released})`);
  const low = await call("POST", "/guest-applications", null, guestBody(token, { programId: "prog2" }, { percent: 70 }), nextIp());
  expect(low.status === 400 && low.json.minPercent === 75, "the program's own minimum " + show(low));
  expect(n("select count(*) from student_applications") === 0 && n("select count(*) from application_sponsors") === 0, "nothing stored");
  const good = await call("POST", "/guest-applications", null, guestBody(token, { programId: "prog2" }, { percent: 75 }));
  expect(good.status === 201, "fixed, same code " + show(good));
  expect((await call("POST", "/guest-applications", null, guestBody(token))).status === 401, "but only once");
});

await check("sponsoring: a school that has it off, or takes no applications, refuses; twenty submits with one code store one application", async () => {
  sql(`update school_giving_settings set sponsorship_enabled=false`);
  const token = await ticket("grace@x.test");
  const off = await call("POST", "/guest-applications", null, guestBody(token));
  expect(off.status === 409 && off.json.code === "sponsorship_off", show(off));
  expect((await call("POST", "/applications", "owen", { schoolId: "sA", programId: "prog1", sponsorship: sponsorship() })).status === 409, "signed in too");
  sql(`update school_giving_settings set sponsorship_enabled=true`);
  const rs = await Promise.all(Array.from({ length: 20 }, () => call("POST", "/guest-applications", null, guestBody(token))));
  await settle(300);
  expect(rs.filter((r) => r.status === 201).length === 1 && n("select count(*) from application_sponsors") === 1 && n("select count(*) from student_applications") === 1, "one " + rs.map((r) => r.status));
  sql(`update schools set applications_open=false where id='${u("sA")}'`);
  expect((await call("POST", "/applications", "owen", { schoolId: "sA", programId: "prog1", sponsorship: sponsorship() })).status === 409, "closed");
});

await check("sponsoring signed in: the sponsor is the account (never a name or address in the request); the application isn't listed as their own", async () => {
  const r = ok(await call("POST", "/applications", "owen", { schoolId: "sA", programId: "prog1", sponsorship: sponsorship({ email: "evil@x.test", firstName: "Evil", lastName: "Name", sponsor_id: u("adminA") }) }), "apply", 201);
  await settle(150);
  const s = JSON.parse(one(`select row_to_json(x) from application_sponsors x where application_id='${u(r.id)}'`));
  expect(s.email === "owen@x.test" && s.first_name === "Owen" && s.sponsor_id === u("owen"), JSON.stringify(s));
  expect(/Thank you/.test(mailTo("owen@x.test").at(-1)?.subject ?? ""), "thanked");
  expect(r.statusToken && one(`select applicant_id is null from student_applications where id='${u(r.id)}'`) === "t", "it is the student's application");
  expect((await call("GET", `/applications/${r.id}/summary`, "owen")).status === 403, "not by id");
  const me = await call("POST", "/applications", "owen", { schoolId: "sA", programId: "prog1", sponsorship: sponsorship({ student: { firstName: "O", lastName: "G", email: "OWEN@x.test" } }) });
  expect(me.json.code === "same_email", show(me));
});

await check("an ordinary application is unchanged: no sponsor, and one without a proven address is still refused by the database", async () => {
  const token = await ticket("gina@x.test");
  const r = ok(await call("POST", "/guest-applications", null, { verificationToken: token, firstName: "Gina", lastName: "Guest", schoolId: "sA", programId: "prog1" }), "apply", 201);
  expect(one(`select sponsored from student_applications where id='${u(r.id)}'`) === "f" && n("select count(*) from application_sponsors") === 0, "plain");
  ok(await approve(r.id), "approve without any sponsor question");
  let refused = false;
  try { sql(`insert into student_applications (school_id, applicant_email, status) values ('${u("sA")}', 'x@x.test', 'submitted')`); } catch { refused = true; }
  expect(refused || n("select count(*) from student_applications where applicant_email='x@x.test'") === 0, "unproven address accepted");
});

// ── 3. Review and approval ──────────────────────────────────────────────────
await check("status news and a rejection go to the sponsor, never to the student", async () => {
  const r = await sponsored();
  emails.length = 0;
  ok(await call("PATCH", `/applications/${r.id}/status`, "adminA", { status: "under_review" }), "review"); await settle(150);
  expect(mailTo("grace@x.test").length === 1 && /Under review/.test(mailTo("grace@x.test")[0].html), "sponsor told " + emails.map((m) => m.to));
  ok(await call("PATCH", `/applications/${r.id}/status`, "adminA", { status: "rejected", rejectionReason: "Full <b>this year</b>" }), "reject"); await settle(150);
  const last = mailTo("grace@x.test").at(-1);
  expect(/not able to offer/.test(last.html) && last.html.includes("Full &lt;b&gt;this year"), "declined, escaped");
  expect(mailTo("stella@x.test").length === 0, "the student was written to");
});

await check("approval: refused until the school has confirmed the sponsor (one by one and in bulk); then the student gets one letter naming the sponsor, the sponsor a parent account and their own email", async () => {
  const r = await sponsored();
  const no = await approve(r.id);
  expect(no.status === 409 && no.json.code === "sponsor_unconfirmed", show(no));
  const bulk = await call("POST", "/bulk/applications/status", "adminA", { ids: [r.id], status: "approved" });
  expect(one(`select status from student_applications where id='${u(r.id)}'`) === "submitted", "bulk approve went around it " + show(bulk));
  const c = ok(await call("PATCH", `/giving/sponsorships/${r.id}`, "adminA", { contacted: true }), "confirm");
  expect(c.contactedAt && one(`select contacted_by from application_sponsors`) === u("adminA"), "who confirmed");
  emails.length = 0;
  ok(await approve(r.id), "approve"); await settle(200);
  const stella = uid("stella@x.test"), grace = uid("grace@x.test");
  expect(roleIn(stella) === "student" && roleIn(grace) === "parent" && linked(grace, stella) === 1, "accounts and link");
  const letters = mailTo("stella@x.test");
  expect(letters.length === 1, "one letter: " + emails.map((m) => `${m.to}: ${m.subject}`).join(" | "));
  const L = letters[0].html;
  expect(L.includes("Grace Giver is sponsoring your place") && L.includes("Diploma") && L.includes("Alpha") && L.includes("60%") && /data-account-kind="set_up"/.test(L), "the letter names sponsor, program, school, share, and has the set-up link");
  const g = mailTo("grace@x.test");
  expect(g.length === 1 && /has been admitted/.test(g[0].subject) && g[0].html.includes("$720.00") && !g[0].html.includes("Stella Star is sponsoring"), "sponsor: 60% of 1,200 " + g[0]?.subject);
  expect(one(`select phone from profiles where id='${grace}'`) === "+1 (555) 010-2030", "their phone on the account");
  const kids = ok(await call("GET", "/parents/my-children", grace), "as a parent");
  expect(kids.length === 1 && kids[0].id === stella, JSON.stringify(kids));
  const st = ok(await call("GET", `/tuition/students/${stella}/statement`, grace), "statement");
  expect(st.sponsorships.length === 1 && st.sponsorships[0].mine && st.sponsorships[0].shareCents === 72000 && st.sponsorships[0].tuitionCents === 120000, "the share, without the registration fee " + JSON.stringify(st.sponsorships));
  const mine = ok(await call("GET", "/tuition/me/statement", stella), "the student's own");
  expect(mine.sponsorships[0].sponsorName === "Grace Giver" && mine.sponsorships[0].mine === false, JSON.stringify(mine.sponsorships));
  ok(await approve(r.id), "again"); await settle(150);
  expect(mailTo("stella@x.test").length === 1 && mailTo("grace@x.test").length === 1, "approved twice, one letter each");
  emails.length = 0;
  ok(await call("POST", `/applications/${r.id}/resend-congratulations`, "adminA"), "resend");
  expect(mailTo("stella@x.test")[0].html.includes("Grace Giver is sponsoring"), "resend names the sponsor too");
  ok(await call("POST", `/giving/sponsorships/${r.id}/email`, "adminA"), "sponsor email again");
  expect(mailTo("grace@x.test").length === 1, "sponsor resend");
});

await check("approval can confirm the sponsor in the same step; twenty at once admit, link and write once", async () => {
  const r = await sponsored();
  emails.length = 0;
  const rs = await Promise.all(Array.from({ length: 20 }, () => approve(r.id, { sponsorConfirmed: true })));
  await settle(500);
  expect(rs.every((x) => x.status === 200), rs.map((x) => x.status).join());
  expect(mailTo("stella@x.test").length === 1 && mailTo("grace@x.test").length === 1, "one letter each " + emails.map((m) => m.to));
  expect(n("select count(*) from parent_student_links where parent_id='" + uid("grace@x.test") + "'") === 1 && one("select contacted_at is not null from application_sponsors") === "t", "one link");
});

await check("ATTACK: naming an existing student's address gives no look at their grades: the admin is warned, there is no link, only the school can give access", async () => {
  // Someone offers to 'sponsor' s2, a student here already, to become their 'parent'.
  const r = await sponsored({ student: { firstName: "Sue", lastName: "Two", email: "S2@x.test" } }, {}, "mallory@x.test");
  const no = await approve(r.id, { sponsorConfirmed: true });
  expect(no.status === 409 && no.json.code === "sponsored_account_exists", "warned " + show(no));
  ok(await approve(r.id, { sponsorConfirmed: true, existingAccountConfirmed: true }), "approve anyway"); await settle(200);
  const m = uid("mallory@x.test");
  expect(linked(m, u("s2")) === 0 && one("select access_note from application_sponsors") === "existing_account", "no link");
  expect(ok(await call("GET", "/parents/my-children", m), "children").length === 0 && (await call("GET", `/parents/children/s2/overview`, m)).status === 403, "sees nothing");
  expect((await call("GET", `/tuition/students/s2/statement`, m)).status === 403, "nor the tuition");
  const letter = mailTo("s2@x.test").at(-1).html;
  expect(!/can see your grades/.test(letter), "the letter doesn't claim they can");
  for (const who of ["tA", "p1", m, "adminB", "superP", "s2"]) {
    const x = await call("POST", `/giving/sponsorships/${r.id}/access`, who);
    expect([403, 404].includes(x.status), `${who} gave access: ${show(x)}`);
  }
  const given = ok(await call("POST", `/giving/sponsorships/${r.id}/access`, "adminA"), "the school gives access");
  expect(given.linked && !given.accessNote && linked(m, u("s2")) === 1, "now linked");
});

await check("a sponsor who already has a role here keeps it, and the parent role is added to it; a parent of another school joins as a parent and stays where they work; platform staff get nothing", async () => {
  const holds = (a) => one(`select string_agg(role, ',' order by role) from school_member_roles where user_id = '${u(a)}' and school_id = '${u("sA")}'`);
  const run = async (who, email, student) => {
    const r = ok(await call("POST", "/applications", who, { schoolId: "sA", programId: "prog1", sponsorship: sponsorship({ student: { firstName: "Kid", lastName: student, email: `${student}@x.test` } }) }), "apply " + who, 201);
    ok(await approve(r.id, { sponsorConfirmed: true }), "approve " + who); await settle(150);
    return { r, kid: uid(`${student}@x.test`), note: one(`select coalesce(access_note,'') from application_sponsors where application_id='${u(r.id)}'`) };
  };
  const t = await run("tA", "tA@x.test", "kt");
  expect(roleIn(u("tA")) === "teacher" && t.note === "" && linked(u("tA"), t.kid) === 1 && holds("tA") === "parent,teacher", `teacher, and parent of the student they sponsor: ${t.note} ${holds("tA")}`);
  const a = await run("adminA", "adminA@x.test", "ka");
  expect(roleIn(u("adminA")) === "admin" && holds("adminA") === "admin,parent", `admin, and parent: ${holds("adminA")}`);
  const o = await run("owen", "owen@x.test", "ko");
  expect(roleIn(u("owen")) === "parent" && roleIn(u("owen"), "sB") === "parent" && linked(u("owen"), o.kid) === 1 && one(`select school_id from profiles where id='${u("owen")}'`) === u("sB"), "Owen: parent here too, still working in Beta");
  expect(ok(await call("GET", "/parents/my-children", "owen"), "in Beta").length === 0, "in Beta he doesn't see Alpha's student");
  const l = await run("loner", "loner@x.test", "kl");
  expect(one(`select role || ' ' || (school_id='${u("sA")}') from profiles where id='${u("loner")}'`) === "parent true" && linked(u("loner"), l.kid) === 1, "someone with no school starts here as a parent");
  const p = await run("superP", "superp@x.test", "kp");
  expect(p.note === "platform_account" && one(`select role from profiles where id='${u("superP")}'`) === "platform_supervisor" && roleIn(u("superP")) === "", "supervisor untouched");
});

await check("changing the share: the sponsor is told once; bounds; another school, staff and the sponsor can't; ending takes back only the access it gave", async () => {
  const r = await sponsored();
  for (const who of ["tA", "s1", "p1", "adminB", "superP", null]) {
    for (const [m, p, b] of [["PATCH", `/giving/sponsorships/${r.id}`, { contacted: true }], ["PATCH", `/giving/sponsorships/${r.id}`, { percent: 100 }], ["POST", `/giving/sponsorships/${r.id}/end`], ["POST", `/giving/sponsorships/${r.id}/email`]]) {
      const x = await call(m, p, who, b);
      expect([401, 403, 404].includes(x.status), `${who} ${m} ${p}: ${show(x)}`);
    }
  }
  expect(!ok(await call("GET", "/giving/sponsorships", "adminB"), "Beta's list").sponsorships.length, "Beta sees none");
  for (const percent of [0, 3, 51, 105, "60", null]) expect((await call("PATCH", `/giving/sponsorships/${r.id}`, "adminA", { percent })).status === 400, "percent " + percent);
  expect((await call("POST", `/giving/sponsorships/${r.id}/end`, "adminA")).json.code === "not_approved", "ends only after approval");
  expect((await call("POST", `/giving/sponsorships/${r.id}/access`, "adminA")).json.code === "not_approved", "no access before approval");
  emails.length = 0;
  ok(await call("PATCH", `/giving/sponsorships/${r.id}`, "adminA", { percent: 80 }), "80%"); await settle(150);
  ok(await call("PATCH", `/giving/sponsorships/${r.id}`, "adminA", { percent: 80 }), "80% again"); await settle(150);
  expect(mailTo("grace@x.test").length === 1 && mailTo("grace@x.test")[0].html.includes("80%"), "told once");
  ok(await approve(r.id, { sponsorConfirmed: true }), "approve"); await settle(200);
  const stella = uid("stella@x.test"), grace = uid("grace@x.test");
  const ended = ok(await call("POST", `/giving/sponsorships/${r.id}/end`, "adminA"), "end");
  expect(ended.endedAt && linked(grace, stella) === 0, "access taken back");
  expect(ok(await call("GET", `/accounting/students/${stella}/statement`, "adminA"), "statement").sponsorships.length === 0, "no longer on the tuition page");
  expect((await call("POST", `/giving/sponsorships/${r.id}/end`, "adminA")).status === 409 && (await call("PATCH", `/giving/sponsorships/${r.id}`, "adminA", { percent: 50 })).status === 409 && (await call("POST", `/giving/sponsorships/${r.id}/access`, "adminA")).status === 409, "ended stays ended");
  // A parent who was linked before they sponsored keeps the link when it ends.
  const r2 = ok(await call("POST", "/applications", "p1", { schoolId: "sA", programId: "prog2", sponsorship: sponsorship({ percent: 100, student: { firstName: "Sam", lastName: "One", email: "s1@x.test" } }) }), "the parent sponsors their child", 201);
  ok(await approve(r2.id, { sponsorConfirmed: true, existingAccountConfirmed: true }), "approve"); await settle(150);
  ok(await call("POST", `/giving/sponsorships/${r2.id}/access`, "adminA"), "access: they had it already");
  ok(await call("POST", `/giving/sponsorships/${r2.id}/end`, "adminA"), "end");
  expect(linked(u("p1"), u("s1")) === 1, "a parent lost their child");
});

await check("two sponsorships of the same pair: ending one keeps the access while the other runs", async () => {
  const a = await sponsored(); ok(await approve(a.id, { sponsorConfirmed: true }), "first"); await settle(200);
  sql(`update application_email_codes set created_at = created_at - interval '2 minutes'`);
  const b = await sponsored({ percent: 75 }, { programId: "prog2" });
  ok(await approve(b.id, { sponsorConfirmed: true, existingAccountConfirmed: true }), "second"); await settle(200);
  ok(await call("POST", `/giving/sponsorships/${b.id}/access`, "adminA"), "access for the second");
  const stella = uid("stella@x.test"), grace = uid("grace@x.test");
  ok(await call("POST", `/giving/sponsorships/${a.id}/end`, "adminA"), "end the first");
  expect(linked(grace, stella) === 1, "the second still gives access");
  ok(await call("POST", `/giving/sponsorships/${b.id}/end`, "adminA"), "end the second");
  expect(linked(grace, stella) === 0, "now gone");
});

await check("deleting the student or the sponsor's account leaves nothing broken", async () => {
  const r = await sponsored(); ok(await approve(r.id, { sponsorConfirmed: true }), "approve"); await settle(200);
  const grace = uid("grace@x.test");
  sql(`delete from parent_student_links where parent_id='${grace}'; delete from school_memberships where user_id='${grace}'; delete from profiles where id='${grace}'; delete from auth.users where id='${grace}'`);
  expect(one("select sponsor_id is null from application_sponsors") === "t", "record stays");
  ok(await call("GET", "/giving/sponsorships", "adminA"), "list");
  const back = ok(await call("POST", `/giving/sponsorships/${r.id}/access`, "adminA"), "a new account for the same sponsor");
  expect(back.sponsorId && back.sponsorId !== grace, "made again");
});

// ── 4. Donations ────────────────────────────────────────────────────────────
await check("an admin's own gift: that it arrived is for another admin to say, or the owner", async () => {
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("tA")}', '${u("sA")}', 'admin') on conflict (user_id, school_id) do update set role = 'admin'; update profiles set role = 'admin' where id = '${u("tA")}'`);
  const add = (id, mail) => sql(`insert into donations (id, school_id, donor_name, donor_email, amount_cents, method, reference) values ('${id}', '${u("sA")}', 'Me', '${mail}', 5000, 'other', 'GIFT-${id.slice(-6)}')`);
  const [own, other, owners] = ["bbbb0001-0000-4000-8000-00000000000a", "bbbb0001-0000-4000-8000-00000000000b", "bbbb0001-0000-4000-8000-00000000000c"];
  add(own, "TA@x.test"); add(other, "someone@x.test"); add(owners, "admina@x.test");
  await settle(100);
  for (const status of ["received", "cancelled"]) { const r = await call("PATCH", `/giving/donations/${own}`, "tA", { status }); expect(r.status === 403 && r.json.code === "own_record", `${status}: ${show(r)}`); }
  expect(one(`select status from donations where id = '${own}'`) === "pending", "changed");
  ok(await call("PATCH", `/giving/donations/${other}`, "tA", { status: "received" }), "somebody else's");
  ok(await call("PATCH", `/giving/donations/${own}`, "adminA", { status: "received" }), "by another admin");
  ok(await call("PATCH", `/giving/donations/${owners}`, "adminA", { status: "received" }), "the owner's own");
});

await check("donation by the school's own way: how to pay is shown, nothing is emailed until the school confirms; then thanked once; undo; counted as income", async () => {
  const r = ok(await gift({ message: "Keep going <3", phone: "5550102030" }), "give", 201); await settle(150);
  expect(/^GIFT-[A-Z2-9]{6}$/.test(r.reference) && r.instructions.includes("cheque") && !r.url, JSON.stringify(r));
  expect(mailTo("dana@x.test").length === 0, "an unproven address was written to");
  expect(mailTo("adminA@x.test").length === 0 && n(`select count(*) from notifications where user_id='${u("adminA")}' and type='donation_promised'`) === 1, "the school is told in the app only");
  const d = ok(await call("GET", "/giving/donations", "adminA"), "list").donations[0];
  expect(d.donorName === "Dana Donor" && d.amountCents === 5000 && d.status === "pending", JSON.stringify(d));
  for (const who of ["tA", "p1", "s1", "adminB", "superP", null]) expect([401, 403, 404].includes((await call("PATCH", `/giving/donations/${d.id}`, who, { status: "received" })).status), who + " confirmed a gift");
  expect(!ok(await call("GET", "/giving/donations", "adminB"), "Beta").donations.length, "Beta sees none");
  const sum0 = ok(await call("GET", "/accounting/summary", "adminA"), "summary before").donationsCents;
  const rs = await Promise.all(Array.from({ length: 20 }, () => call("PATCH", `/giving/donations/${d.id}`, "adminA", { status: "received", amountCents: 6000 }))); await settle(200);
  expect(rs.every((x) => x.status === 200 || x.status === 409), rs.map((x) => x.status).join());
  expect(mailTo("dana@x.test").length === 1 && mailTo("dana@x.test")[0].html.includes("$60.00"), "thanked once, for what arrived " + mailTo("dana@x.test").length);
  const today = new Date().toISOString().slice(0, 10);
  const sum = ok(await call("GET", `/accounting/summary?from=${today}&to=${today}`, "adminA"), "summary");
  expect(!sum0 && sum.donationsCents === 6000 && sum.revenueCents === 6000 && sum.revenueByCategory.some((c) => c.category === "Donations" && c.amountCents === 6000), "income " + JSON.stringify(sum.revenueByCategory));
  ok(await call("PATCH", `/giving/donations/${d.id}`, "adminA", { status: "pending" }), "undo");
  expect(!ok(await call("GET", `/accounting/summary?from=${today}&to=${today}`, "adminA"), "summary").donationsCents, "no longer income");
  ok(await call("PATCH", `/giving/donations/${d.id}`, "adminA", { status: "received" }), "received after all"); await settle(150);
  expect(mailTo("dana@x.test").length === 1, "not thanked twice");
});

await check("donation form: bad details refused; ways the school doesn't offer refused; off means off; Zelle only in dollars", async () => {
  for (const [bad, code] of [[{ name: " " }, "invalid_name"], [{ email: "nope" }, "invalid_email"], [{ phone: "abc" }, "invalid_phone"], [{ amountCents: 50 }, "invalid_amount"], [{ amountCents: 10.5 }, "invalid_amount"], [{ amountCents: "5000" }, "invalid_amount"], [{ amountCents: 1e12 }, "invalid_amount"], [{ amountCents: -500 }, "invalid_amount"], [{ method: "card" }, "invalid_method"], [{ method: "zelle" }, "invalid_method"], [{ method: undefined }, "invalid_method"], [{ message: "x".repeat(1001) }, "invalid_message"]]) {
    const r = await gift(bad);
    expect(r.status === 400 && r.json.code === code, `${JSON.stringify(bad).slice(0, 60)} ${show(r)}`);
  }
  expect(n("select count(*) from donations") === 0, "nothing stored");
  sql(`insert into school_payment_methods (school_id, zelle_enabled, zelle_recipient_name, zelle_handle, zelle_handle_type) values ('${u("sA")}', true, 'Alpha School', 'pay@alpha.test', 'email')`);
  const z = ok(await gift({ method: "zelle" }), "zelle", 201);
  expect(z.zelle.handle === "pay@alpha.test" && z.instructions === null, JSON.stringify(z));
  sql(`update school_giving_settings set donation_currency='eur'`);
  expect((await gift({ method: "zelle" })).json.code === "invalid_method", "not in euros");
  sql(`update school_giving_settings set donations_enabled=false`);
  expect((await gift()).json.code === "donations_off" && (await gift({}, "sB")).json.code === "donations_off", "off");
});

await check("card donation: Stripe confirms it; forged, foreign, wrong-amount, unpaid and repeated events change nothing; refunds are taken off; an admin can't mark a card gift", async () => withStripe(async () => {
  const r = ok(await gift({ method: "card", amountCents: 7500 }), "give", 201);
  const s = [...sessions.values()].at(-1);
  expect(r.url && s.account === "acct_alpha" && s.amount_total === 7500 && s.success_url.includes("/alpha/donate?checkout=success"), JSON.stringify(s));
  const id = one("select id from donations");
  const st = () => one(`select status from donations where id='${id}'`);
  expect(!ok(await call("GET", "/giving/donations", "adminA"), "list").donations.length, "an unpaid checkout isn't listed");
  expect((await call("PATCH", `/giving/donations/${id}`, "adminA", { status: "received" })).json.code === "card_donation", "only Stripe confirms a card");
  await event("checkout.session.completed", paid(s), "acct_beta"); expect(st() === "pending", "another school's Stripe account");
  await event("checkout.session.completed", paid({ ...s, id: "cs_test_forged" })); expect(st() === "pending", "another session");
  await event("checkout.session.completed", paid(s, { amount_total: 100 })); expect(st() === "pending", "wrong amount");
  await event("checkout.session.completed", paid(s, { currency: "ngn" })); expect(st() === "pending", "wrong currency");
  await event("checkout.session.completed", { ...paid(s), payment_status: "unpaid" }); expect(st() === "pending", "unpaid");
  await event("checkout.session.completed", paid(s, { metadata: { type: "donation", donationId: "x'; drop" } })); expect(st() === "pending", "nonsense id");
  const confirm = (sessionId, school = "sA") => call("POST", `/schools/${school}/donations/confirm`, null, { sessionId });
  expect((await confirm(s.id)).json.received === false && (await confirm(s.id, "sB")).status === 404 && (await confirm("cs_nope")).status === 404 && (await confirm({ a: 1 })).status === 404, "confirm before payment, other school, unknown");
  // Those reached Alpha's own Stripe account as paid: its admins are told about them, and nobody else is.
  await settle(300);
  expect(emails.length > 0 && emails.every((m) => m.to === "adminA@x.test"), "told of the ones that fit nothing: " + emails.map((m) => m.to));
  emails.length = 0;
  Object.assign(s, paid(s));
  const both = await Promise.all([event("checkout.session.completed", s), event("checkout.session.completed", s), confirm(s.id), confirm(s.id)]); await settle(300);
  expect(st() === "received" && mailTo("dana@x.test").length === 1 && mailTo("adminA@x.test").length === 1, `recorded once ${JSON.stringify(both.map((x) => x.status ?? x))} ${emails.map((m) => m.to)}`);
  expect((await confirm(s.id)).json.received === true, "the thank-you page can say so");
  const today = new Date().toISOString().slice(0, 10);
  const income = async () => ok(await call("GET", `/accounting/summary?from=${today}&to=${today}`, "adminA"), "summary").donationsCents;
  expect((await income()) === 7500, "income");
  const pi = s.payment_intent;
  const refund = { id: "re_1", object: "refund", amount: 2500, currency: "usd", status: "succeeded", payment_intent: pi };
  refunds.set(pi, [refund]);
  await event("refund.created", refund, "acct_beta"); expect((await income()) === 7500, "a refund from another account");
  await event("refund.created", refund); await event("refund.updated", refund);
  expect((await income()) === 5000 && st() === "received", "partial refund once");
  const full = { ...refund, id: "re_2", amount: 5000 }; refunds.set(pi, [refund, full]);
  await event("refund.created", full); expect(st() === "refunded" && !(await income()), "all given back");
  refunds.set(pi, [refund, { ...full, status: "failed" }]);
  await event("refund.updated", { ...full, status: "failed" }); expect(st() === "received" && (await income()) === 5000, "a refund that failed counts again");
  stripeDown = true;
  const down = await gift({ method: "card" });
  expect(down.status === 502 && down.json.code === "card_unavailable" && n("select count(*) from donations") === 1, "Stripe says no: nothing left behind " + show(down));
}));

await check("the same gift sent again (its answer was lost): one gift, one notice to the school and the same payment page; another amount or another press is a new gift", async () => withStripe(async () => {
  const requestId = "5a1e0000-0000-4000-8000-00000000000a", other = "5a1e0000-0000-4000-8000-00000000000b";
  const all = () => n("select count(*) from donations");
  const a = ok(await gift({ requestId }), "gift", 201), b = ok(await gift({ requestId }), "again", 201); await settle(300);
  const told = () => n(`select count(*) from notifications where user_id='${u("adminA")}' and type='donation_promised'`);
  expect(a.reference === b.reference && b.instructions === a.instructions && all() === 1 && told() === 1, `${JSON.stringify(b)}: ${all()} gifts, ${told()} notices`);
  const c = ok(await gift({ requestId, amountCents: 9900 }), "another amount", 201), d = ok(await gift(), "no id", 201);
  expect(all() === 3 && new Set([a, c, d].map((x) => x.reference)).size === 3, `${all()} gifts`);
  const e = ok(await gift({ requestId, email: "someone@x.test" }), "someone else with the same id", 201);
  expect(e.reference !== a.reference && all() === 4, "another person never gets this gift's answer");
  const before = sessions.size;
  const card = await Promise.all([1, 2].map(() => gift({ requestId: other, method: "card" })));
  expect(card.some((r) => r.status === 201) && card.every((r) => r.status === 201 || r.json.code === "in_progress"), card.map(show).join());
  const f = ok(await gift({ requestId: other, method: "card" }), "card again", 201);
  expect(f.url === card.find((r) => r.status === 201).json.url && all() === 5 && sessions.size === before + 1, `${f.url}, ${all()} gifts, ${sessions.size - before} payment pages`);
}));

// ── 5. The database ─────────────────────────────────────────────────────────
await check("the browser can't read or write any of the four tables; before the SQL file runs everything is simply off and applying still works", async () => {
  const tables = ["school_giving_settings", "program_sponsor_minimums", "application_sponsors", "donations"];
  expect(one(`select count(*) from information_schema.role_table_grants where table_name in (${tables.map((t) => `'${t}'`).join()}) and grantee in ('anon','authenticated','PUBLIC')`) === "0", "grants");
  expect(one(`select count(*) from pg_class where relname in (${tables.map((t) => `'${t}'`).join()}) and relrowsecurity`) === "4", "row security");
  sql(tables.map((t) => `alter table ${t} rename to x_${t};`).join(" ") + ` alter table student_applications rename column sponsored to x_sponsored; notify pgrst, 'reload schema'`);
  try {
    await settle(1500);
    const p = ok(await call("GET", "/schools/sA/giving/public", null), "public");
    expect(p.sponsorship === null && p.donations === null, "off");
    expect(ok(await call("GET", "/giving/settings", "adminA"), "settings").available === false, "the page says so");
    expect((await call("PUT", "/giving/settings", "adminA", settings())).status === 503, "can't be saved");
    expect((await gift()).status === 503, "no donation");
    const token = await ticket("gina@x.test");
    expect((await call("POST", "/guest-applications", null, guestBody(token))).status === 503, "no sponsoring");
    const r = ok(await call("POST", "/guest-applications", null, { verificationToken: token, firstName: "Gina", lastName: "Guest", schoolId: "sA", programId: "prog1" }), "ordinary application", 201);
    ok(await approve(r.id), "approval");
    ok(await call("GET", "/applications", "adminA"), "list"); ok(await call("GET", "/giving/sponsorships", "adminA"), "sponsorships"); ok(await call("GET", "/giving/donations", "adminA"), "donations");
    ok(await call("GET", "/accounting/summary", "adminA"), "accounting"); ok(await call("GET", "/accounting/students/s1/statement", "adminA"), "statement");
  } finally {
    sql(tables.map((t) => `alter table x_${t} rename to ${t};`).join(" ") + ` alter table student_applications rename column x_sponsored to sponsored; notify pgrst, 'reload schema'`);
    await settle(1500);
  }
});

await check("sponsor's address taken by an unconfirmed sign-up: the stranger's password stops working before the account follows a student", async () => {
  const squat = "11111111-2222-4333-8444-777777777777";
  const pw = () => one(`select encrypted_password from auth.users where id='${squat}'`);
  sql(`insert into auth.users (id, email, encrypted_password, email_confirmed_at) values ('${squat}', 'grace@x.test', encode(sha256('strangers-password'::bytea), 'hex'), null);
       insert into profiles (id, email, first_name) values ('${squat}', 'grace@x.test', 'Not Grace') on conflict (id) do update set email = excluded.email`);
  const before = pw();
  const app = await sponsored();
  ok(await call("PATCH", `/giving/sponsorships/${app.id}`, "adminA", { contacted: true }), "contacted");
  ok(await approve(app.id), "approve");
  await settle(400);
  expect(one(`select sponsor_id from application_sponsors where application_id='${app.id}'`) === squat, "the account with the sponsor's address");
  expect(pw() !== before && pw().length > 0, "the stranger's password was replaced");
});

await check("a school with thousands of gifts and sponsors sees them all, also with a thousand card payments nobody finished in between", async () => {
  sql(`insert into donations (school_id, donor_name, donor_email, amount_cents, method, status, reference, created_at) select '${u("sA")}', 'Old ' || g, 'old' || g || '@give.test', 500, 'other', 'received', 'OLD' || g, now() - interval '300 days' + g * interval '1 minute' from generate_series(1, 1200) g;
    insert into donations (school_id, donor_name, donor_email, amount_cents, method, status, reference, created_at) select '${u("sA")}', 'Gone ' || g, 'gone' || g || '@give.test', 500, 'card', 'pending', 'GONE' || g, now() - g * interval '1 minute' from generate_series(1, 1000) g;`);
  const { donations } = ok(await call("GET", "/giving/donations", "adminA"), "donations");
  expect(donations.length === 1200 && new Set(donations.map((d) => d.reference)).size === 1200, `${donations.length} of 1200 gifts`);
  sql(`with apps as (insert into student_applications (school_id, applicant_first_name, applicant_last_name, applicant_email, status, email_verified_at) select '${u("sA")}', 'Stu' || g, 'Dent', 'stu' || g || '@give.test', 'submitted', now() from generate_series(1, 1100) g returning id)
    insert into application_sponsors (application_id, school_id, first_name, last_name, email, phone, relationship, percent) select id, '${u("sA")}', 'Spo', 'Nsor', 'sp@give.test', '+15550102030', 'friend', 60 from apps`);
  const { sponsorships } = ok(await call("GET", "/giving/sponsorships", "adminA"), "sponsorships");
  expect(sponsorships.length === 1100, `${sponsorships.length} of 1100 sponsors`);
});


fakeStripe.close();
await check("not for yourself: an admin who is the sponsor, or the student, can't change the share, call it confirmed, open the access or end it; another admin can", async () => {
  const a = await sponsored(); const id = u(a.id ?? a.application?.id);
  ok(await approve(id, { sponsorConfirmed: true }), "approve");
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("owen")}', '${u("sA")}', 'admin') on conflict (user_id, school_id) do update set role = 'admin'; update profiles set school_id = '${u("sA")}', role = 'admin' where id = '${u("owen")}'`);
  const tries = [["PATCH", "", { percent: 5 }], ["PATCH", "", { contacted: false }], ["POST", "/access", {}], ["POST", "/end", {}]];
  const row = () => one(`select percent || ' ' || coalesce(ended_at::text, '-') || ' ' || (contacted_at is null) from application_sponsors where application_id = '${id}'`);
  const mine = { sponsor: `update application_sponsors set sponsor_id = '${u("owen")}' where application_id = '${id}'`, "sponsor, by address": `update application_sponsors set sponsor_id = null, email = 'Owen@x.test' where application_id = '${id}'`, student: `update application_sponsors set email = 'grace@x.test' where application_id = '${id}'; update student_applications set applicant_id = '${u("owen")}' where id = '${id}'` };
  for (const [as, q] of Object.entries(mine)) {
    sql(q); const before = row();
    for (const [m, p, b] of tries) { const r = await call(m, `/giving/sponsorships/${id}${p}`, "owen", b); expect(r.status === 403 && r.json?.code === "own_record", `${as}: ${m} ${p} ${JSON.stringify(b)}: ${show(r)}`); }
    expect(row() === before, `${as}: ${before} -> ${row()}`);
  }
  ok(await call("PATCH", `/giving/sponsorships/${id}`, "adminA", { percent: 80 }), "another admin");
});

process.exit(ctx.finish() ? 1 : 0);
