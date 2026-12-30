// Apply-first join (apply-first-join.sql) on the REAL stack: guest email codes, guest
// applications, the private status link, approval creating / attaching the account,
// rejection, races, the retired join-school route, open sign-up, invitations, and the
// signed-in multi-school apply.
//   node suites/join/run.mjs [filter]   (APP_OUT=<bundle> runs it on another build of the API)
import { makeCtx } from "../../realctx.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";
import { gw, signJwt } from "../../gateway.mjs";
import { ANON_KEY } from "../../keys.mjs";
import { fromDb } from "../../harness.mjs";

const seedObject = () => {
  const s = coreSeed();
  s.schools[0].applications_open = true; // Alpha takes applications
  s.schools[1].applications_open = false; // Beta doesn't
  s.profiles.push(
    { id: "adminA2", role: "admin", school_id: "sA", first_name: "Second", last_name: "Admin", email: "adminA2@x.test" },
    { id: "loner", role: null, school_id: null, first_name: "Lou", last_name: "Loner", email: "loner@x.test" },
    { id: "superP", role: "platform_supervisor", school_id: null, first_name: "Pat", last_name: "Platform", email: "superp@x.test" },
    { id: "boss", role: "super_admin", school_id: null, first_name: "Bo", last_name: "Boss", email: "boss@x.test" },
  );
  s.school_memberships = [
    { user_id: "adminA", school_id: "sA", role: "admin" }, { user_id: "adminA2", school_id: "sA", role: "admin" },
    { user_id: "adminB", school_id: "sB", role: "admin" }, { user_id: "tA", school_id: "sA", role: "teacher" },
    { user_id: "s1", school_id: "sA", role: "student" }, { user_id: "s2", school_id: "sA", role: "student" },
    { user_id: "sB1", school_id: "sB", role: "student" },
  ];
  s.programs = [{ id: "prog1", school_id: "sA", name: "Diploma", is_active: true }, { id: "prog2", school_id: "sA", name: "Certificate", is_active: true }];
  s.courses.push(
    { id: "cP1", school_id: "sA", teacher_id: "tA", title: "Algebra", is_published: true, program_id: "prog1" },
    { id: "cP2", school_id: "sA", teacher_id: "tA", title: "Geometry", is_published: true, program_id: "prog1" },
    { id: "cQ1", school_id: "sA", teacher_id: "tA", title: "Writing", is_published: true, program_id: "prog2" },
  );
  s.tuition_plans = [{ id: "tp1", school_id: "sA", program_id: "prog1", course_id: null, amount_cents: 120000, currency: "usd", allow_full_payment: true, allow_installments: false, installment_count: 1 }];
  s.school_admission_settings = [{ school_id: "sA", application_fee_enabled: false, application_fee_cents: 0, application_fee_currency: "usd" }];
  s.application_form_fields = [{ id: "fPrev", school_id: "sA", label: "Previous school", field_type: "text", is_required: true, sort_order: 1 }];
  s.student_applications = []; s.application_course_selections = []; s.application_form_responses = []; s.application_email_codes = [];
  return s;
};

const ctx = await makeCtx({ name: "join", seedObject });
const { call, check, expect, ok, show, sql, A, emails, settle } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const n = (q) => Number(sql(q).trim());
const one = (q) => sql(q).trim();
const hasGuest = n(`select count(*) from information_schema.columns where table_name='student_applications' and column_name='applicant_email'`) === 1;

// ── helpers ────────────────────────────────────────────────────────────────
const codeMails = (to) => emails.filter((m) => m.to === to && /\b\d{6}\b/.test(m.subject ?? ""));
const lastCode = (to) => { const m = codeMails(to).at(-1); return m ? (m.subject.match(/\b(\d{6})\b/) || [])[1] : null; };
const sendCode = (email, schoolId = "sA", extra = {}) => call("POST", "/guest-applications/send-code", null, { email, schoolId, ...extra });
const verify = (email, code) => call("POST", "/guest-applications/verify-code", null, { email, code });
const wrongCode = (c) => String((Number(c) + 1) % 1000000).padStart(6, "0");
async function verifiedTicket(email, schoolId = "sA") {
  ok(await sendCode(email, schoolId), "send code");
  const code = lastCode(email);
  expect(code, "code email captured for " + email + ": " + emails.map((m) => m.subject).join(" | "));
  return ok(await verify(email, code), "verify").verificationToken;
}
const guestBody = (token, extra = {}) => ({
  verificationToken: token, firstName: "Gina", lastName: "Guest", schoolId: "sA", programId: "prog1",
  formResponses: [{ fieldId: "fPrev", value: "Harbor High" }], message: "Hello admissions", locale: "en", ...extra,
});
async function guestApply(email = "gina@x.test", extra = {}) {
  const token = await verifiedTicket(email, extra.schoolId ?? "sA");
  const r = await call("POST", "/guest-applications", null, guestBody(token, extra));
  expect(r.status === 201, "guest apply " + show(r));
  return r.json;
}
const status = (token) => call("POST", "/guest-applications/status", null, { token });
const approve = (user, id, extra = {}) => call("PATCH", `/applications/${id}/status`, user, { status: "approved", ...extra });
const authUsers = (email) => n(`select count(*) from auth.users where lower(email)=lower('${email}')`);
const congrats = (to) => emails.filter((m) => m.to === to && /congrat|admit|welcome/i.test(m.subject ?? "") && !/received/i.test(m.subject ?? ""));
const rowOf = (q) => fromDb(JSON.parse(one(q) || "null"));
const appRow = (id) => rowOf(`select row_to_json(a) from student_applications a where id='${u(id)}'`);

// ── 1. Email codes ─────────────────────────────────────────────────────────
await check("codes: send -> verify gives a single-use ticket; code stored only as an HMAC; 6 digits", async () => {
  ok(await sendCode("Gina@X.test "), "send (email normalised)");
  const code = lastCode("gina@x.test");
  expect(/^\d{6}$/.test(code ?? ""), "6-digit code in the email " + code);
  const row = rowOf(`select row_to_json(c) from application_email_codes c where email='gina@x.test'`);
  expect(row && row.code_hash.length === 64 && !row.code_hash.includes(code) && row.attempts === 0 && row.school_id === "sA", "stored row " + JSON.stringify(row));
  expect(n(`select count(*) from application_email_codes where code_hash like '%${code}%'`) === 0, "no plain code at rest");
  const exp = (new Date(row.expires_at) - Date.now()) / 60000;
  expect(exp > 10 && exp <= 15.1, "expires in ~15 min: " + exp);
  const w = await verify("gina@x.test", wrongCode(code));
  expect(w.status === 400 && w.json.code === "wrong_code" && w.json.attemptsLeft === 4, "wrong code " + show(w));
  const v = ok(await verify("gina@x.test", code), "right code");
  expect(typeof v.verificationToken === "string" && v.verificationToken.length >= 40, "ticket " + show({ status: 200, json: v }));
  expect(n(`select count(*) from application_email_codes where email='gina@x.test' and verified_at is not null and ticket_hash is not null and length(ticket_hash)=64`) === 1, "ticket stored hashed");
  expect(n(`select count(*) from application_email_codes where ticket_hash='${v.verificationToken}'`) === 0, "ticket not stored in clear");
  const again = await verify("gina@x.test", code);
  expect(again.status === 400 && again.json.code === "no_code", "a used code can't be verified again " + show(again));
  expect(authUsers("gina@x.test") === 0, "no auth user created by the code flow");
});

await check("codes: an expired code is refused", async () => {
  ok(await sendCode("exp@x.test"), "send");
  const code = lastCode("exp@x.test");
  sql(`update application_email_codes set expires_at = now() - interval '1 second' where email='exp@x.test'`);
  const r = await verify("exp@x.test", code);
  expect(r.status === 400 && r.json.code === "code_expired", "expired " + show(r));
});

await check("codes: at most 5 tries per code (then even the right code is refused), incl. parallel guesses", async () => {
  ok(await sendCode("try@x.test"), "send");
  const code = lastCode("try@x.test");
  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await verify("try@x.test", wrongCode(code))).status);
  expect(statuses.join() === "400,400,400,400,429", "five wrong tries " + statuses);
  const r = await verify("try@x.test", code);
  expect(r.status === 429 && r.json.code === "too_many_attempts", "locked " + show(r));
  // A fresh code (after the cooldown) gets fresh tries; parallel wrong guesses can't exceed the limit.
  sql(`update application_email_codes set created_at = created_at - interval '2 minutes' where email='try@x.test'`);
  ok(await sendCode("try@x.test"), "new code");
  const code2 = lastCode("try@x.test");
  const par = await Promise.all(Array.from({ length: 12 }, () => verify("try@x.test", wrongCode(code2))));
  const att = n(`select attempts from application_email_codes where email='try@x.test' order by created_at desc limit 1`);
  const counted = par.filter((x) => x.json?.code === "wrong_code" || x.json?.code === "too_many_attempts").length;
  expect(att <= 5, "attempts capped at 5, got " + att);
  expect(par.every((x) => [400, 409, 429].includes(x.status)), "parallel answers " + par.map((x) => x.status));
  expect(par.filter((x) => x.json?.code === "wrong_code").length <= 4, "at most 4 'wrong code, tries left' answers: " + counted);
});

await check("codes: resend cooldown (60 s) and at most 5 codes per email per hour", async () => {
  ok(await sendCode("rate@x.test"), "first");
  const r = await sendCode("rate@x.test");
  expect(r.status === 429 && r.json.code === "code_cooldown" && r.json.retryAfterSeconds > 0 && r.headers.get("retry-after"), "cooldown " + show(r));
  for (let i = 0; i < 4; i++) {
    sql(`update application_email_codes set created_at = created_at - interval '61 seconds' where email='rate@x.test'`);
    ok(await sendCode("rate@x.test"), `resend ${i + 2}`);
  }
  sql(`update application_email_codes set created_at = created_at - interval '61 seconds' where email='rate@x.test'`);
  const six = await sendCode("rate@x.test");
  expect(six.status === 429 && six.json.code === "too_many_codes", "6th in the hour " + show(six));
  expect(codeMails("rate@x.test").length === 5, "5 code emails sent");
  // Only the newest code counts.
  const codes = codeMails("rate@x.test").map((m) => m.subject.match(/\d{6}/)[0]);
  const old = await verify("rate@x.test", codes[0]);
  expect(codes[0] === codes[4] || old.status === 400, "an older code doesn't verify " + show(old));
});

await check("codes: per-IP limit on sending (different emails, same IP)", async () => {
  const st = [];
  for (let i = 0; i < 11; i++) st.push((await sendCode(`ip${i}@x.test`)).status);
  expect(st.slice(0, 10).every((x) => x === 200) && st[10] === 429, "10 then 429: " + st);
});

await check("codes: closed school -> 409 'ask for an invitation'; unknown school 404; bad email 400", async () => {
  const c = await sendCode("c@x.test", "sB");
  expect(c.status === 409 && c.json.code === "applications_closed" && /waiting list/i.test(c.json.error) && !/invitation/i.test(c.json.error), "closed " + show(c));
  const nf = await sendCode("c@x.test", "00000000-0000-4000-8000-00000000abcd");
  expect(nf.status === 404, "unknown school " + show(nf));
  const bad = await sendCode("not-an-email");
  expect(bad.status === 400 && bad.json.code === "invalid_email", "bad email " + show(bad));
  expect(codeMails("c@x.test").length === 0 && n(`select count(*) from application_email_codes`) === 0, "nothing sent / stored");
});

// ── 2. Guest submission ────────────────────────────────────────────────────
await check("guest submit is refused without a verified email (no token, forged token, unverified code)", async () => {
  const none = await call("POST", "/guest-applications", null, guestBody(undefined));
  expect(none.status === 401 && none.json.code === "email_not_verified", "no token " + show(none));
  const forged = await call("POST", "/guest-applications", null, guestBody("x".repeat(43)));
  expect(forged.status === 401, "forged token " + show(forged));
  ok(await sendCode("nover@x.test"), "send (not verified)");
  const unverified = await call("POST", "/guest-applications", null, guestBody(lastCode("nover@x.test") + "y".repeat(40)));
  expect(unverified.status === 401, "code is not a ticket " + show(unverified));
  // POST /applications without an account is still 401
  const anon = await call("POST", "/applications", null, { schoolId: "sA", programId: "prog1" });
  expect(anon.status === 401, "account route without a token " + show(anon));
  expect(n(`select count(*) from student_applications`) === 0, "no application stored");
});

await check("a question the school requires is required by the server too, and a refused or failed application leaves nothing behind", async () => {
  const mine = () => n(`select count(*) from student_applications where applicant_id='${u("sB1")}'`);
  const send = (formResponses) => call("POST", "/applications", "sB1", { schoolId: "sA", programId: "prog1", formResponses });
  for (const a of [undefined, [], [{ fieldId: "fPrev", value: "   " }]]) {
    const r = await send(a);
    expect(r.status === 400 && r.json.code === "answer_required" && r.json.question === "Previous school", "without the answer: " + show(r));
  }
  const token = await verifiedTicket("noanswer@x.test");
  const g = await call("POST", "/guest-applications", null, guestBody(token, { formResponses: [] }));
  expect(g.status === 400 && g.json.code === "answer_required", "a guest: " + show(g));
  expect(n(`select count(*) from student_applications`) === 0, "something was stored");
  // The answers can't be stored: the application isn't kept without them, and sending it again makes one.
  ctx.allow500();
  gw.failRest = (m, p) => m === "POST" && p.startsWith("/application_form_responses");
  try { expect((await send([{ fieldId: "fPrev", value: "Beta" }])).status === 500, "answers not stored"); } finally { gw.failRest = null; }
  expect(mine() === 0, "an application without its answers stayed");
  ok(await send([{ fieldId: "fPrev", value: "Beta" }]), "again", 201);
  expect(mine() === 1 && n(`select count(*) from application_form_responses`) === 1, "applications: " + mine());
});

await check("codes: asked for many times at the same moment, one email goes out", async () => {
  const r = await Promise.all(Array.from({ length: 8 }, () => sendCode("burst@x.test")));
  expect(codeMails("burst@x.test").length === 1, "emails: " + codeMails("burst@x.test").length + ", answers: " + r.map((x) => x.status).join(" "));
  expect(r.filter((x) => x.status === 200).length === 1 && r.every((x) => [200, 429].includes(x.status)), "answers: " + r.map((x) => x.status).join(" "));
  expect((await call("POST", "/guest-applications/verify-code", null, { email: "burst@x.test", code: codeMails("burst@x.test")[0].subject.match(/\d{6}/)[0] })).status === 200, "the one that arrived works");
});

await check("guest submit: answers, program/courses and message kept; ticket single-use; admin sees name + verified email; emails go out", async () => {
  const token = await verifiedTicket("gina@x.test");
  const r = await call("POST", "/guest-applications", null, guestBody(token, { courseIds: ["cP1", "cP2"] }));
  expect(r.status === 201 && r.json.applicantId === null && r.json.status === "submitted" && r.json.requiresPayment === false, "created " + show(r));
  expect(typeof r.json.statusToken === "string" && r.json.statusToken.length === 43 && /^[0-9A-F]{8}$/.test(r.json.reference), "status token + reference");
  const again = await call("POST", "/guest-applications", null, guestBody(token));
  expect(again.status === 401, "ticket is single-use " + show(again));
  const row = appRow(r.json.id);
  expect(row.applicant_id === null && row.applicant_email === "gina@x.test" && row.applicant_first_name === "Gina" && row.email_verified_at && row.program_id === "prog1" && row.applicant_message === "Hello admissions", "row " + JSON.stringify(row).slice(0, 300));
  expect(row.status_token_hash?.length === 64 && row.status_token_hash !== r.json.statusToken, "status token stored hashed");
  expect(n(`select count(*) from application_course_selections where application_id='${u(r.json.id)}'`) === 2, "course picks");
  expect(one(`select value from application_form_responses where application_id='${u(r.json.id)}'`) === "Harbor High", "answer");
  const list = ok(await call("GET", "/applications", "adminA"), "admin list");
  const mine = list.find((a) => a.id === r.json.id);
  expect(mine && mine.applicantName === "Gina Guest" && mine.applicantEmail === "gina@x.test" && mine.guestApplicant === true && mine.emailVerifiedAt, "admin row " + JSON.stringify(mine).slice(0, 300));
  expect(!("status_token_hash" in mine) && !JSON.stringify(list).includes(row.status_token_hash), "token hash not exposed");
  // GET /applications/:id was removed (unused): the list above is what the web app reads.
  expect((await call("GET", `/applications/${r.json.id}`, "adminA")).status === 404, "the unused detail route is gone");
  await settle(300);
  const received = emails.find((m) => m.to === "gina@x.test" && /received/i.test(m.subject));
  expect(received && received.html.includes(`/applications/status#${r.json.statusToken}`), "received email carries the status link");
  expect(emails.some((m) => m.to === "adminA@x.test" || m.to === "admina@x.test"), "admin emailed: " + emails.map((m) => m.to).join());
  expect(n(`select count(*) from notifications where user_id='${u("adminA")}'`) >= 1, "admin notified in-app");
  expect(authUsers("gina@x.test") === 0, "still no account");
});

await check("guest submit: ticket for another school or to a closed school refused; bad input keeps the ticket usable", async () => {
  const token = await verifiedTicket("mix@x.test");
  const other = await call("POST", "/guest-applications", null, guestBody(token, { schoolId: "sB" }));
  expect(other.status === 400 || other.status === 409, "other school " + show(other));
  const bad = await call("POST", "/guest-applications", null, guestBody(token, { programId: "00000000-0000-4000-8000-00000000beef" }));
  expect(bad.status === 400, "bad program " + show(bad));
  const fine = await call("POST", "/guest-applications", null, guestBody(token));
  expect(fine.status === 201, "fixed and resubmitted with the same ticket " + show(fine));
  sql(`update schools set applications_open = false where id='${u("sA")}'`);
  const t2 = await call("POST", "/guest-applications/send-code", null, { email: "late@x.test", schoolId: "sA" });
  expect(t2.status === 409, "closed now " + show(t2));
});

// ── 3. Status link ─────────────────────────────────────────────────────────
await check("status link: works with the emailed token; wrong / malformed token fails the same way", async () => {
  const app = await guestApply();
  const s = ok(await status(app.statusToken), "status");
  expect(s.status === "submitted" && s.schoolName === "Alpha" && s.programName === "Diploma" && s.fee.status === "not_required" && s.payment === null, "status body " + JSON.stringify(s).slice(0, 300));
  expect(s.applicant.email === "gina@x.test" && s.applicant.emailVerified === true && s.accountReady === false && s.reference === app.reference, "applicant block");
  const wrong = await status(app.statusToken.slice(0, -2) + (app.statusToken.endsWith("AA") ? "BB" : "AA"));
  const junk = await status("../etc");
  expect(wrong.status === 404 && junk.status === 404 && wrong.json.code === "not_found", "wrong " + show(wrong) + " junk " + show(junk));
  ok(await call("PATCH", `/applications/${app.id}/status`, "adminA", { status: "under_review" }), "under review");
  expect(ok(await status(app.statusToken), "status 2").status === "under_review", "status follows");
  await settle(300);
  const upd = emails.find((m) => m.to === "gina@x.test" && /updated/i.test(m.subject));
  expect(upd && upd.html.includes(`/applications/status#${app.statusToken}`), "status email repeats the same private link");
});

await check("status link: fee due -> amount + Zelle and school instructions; card unavailable without Stripe (503, handled)", async () => {
  sql(`update school_admission_settings set application_fee_enabled = true, application_fee_cents = 2500 where school_id='${u("sA")}'`);
  sql(`update schools set payment_instructions = 'Pay at the front office' where id='${u("sA")}'`);
  sql(`insert into school_payment_methods (school_id, zelle_enabled, zelle_recipient_name, zelle_handle, zelle_handle_type) values ('${u("sA")}', true, 'Alpha Academy', 'pay@alpha.test', 'email') on conflict (school_id) do update set zelle_enabled = true, zelle_recipient_name = excluded.zelle_recipient_name, zelle_handle = excluded.zelle_handle, zelle_handle_type = excluded.zelle_handle_type`);
  const app = await guestApply();
  expect(app.requiresPayment === true && app.feeStatus === "awaiting_payment" && app.feeAmountCents === 2500, "fee fixed at submit " + JSON.stringify(app).slice(0, 200));
  const s = ok(await status(app.statusToken), "status");
  expect(s.fee.status === "awaiting_payment" && s.fee.amountCents === 2500 && s.paymentOptions.card === false && s.paymentOptions.zelle === true, "fee + options " + JSON.stringify(s.fee) + JSON.stringify(s.paymentOptions));
  expect(s.payment?.zelle?.handle === "pay@alpha.test" && s.payment.instructions === "Pay at the front office", "payment block " + JSON.stringify(s.payment));
  const co = await call("POST", "/guest-applications/fee-checkout", null, { token: app.statusToken });
  expect(co.status === 503 && co.json.code === "card_unavailable", "no Stripe: clear 503 " + show(co));
  const cf = ok(await call("POST", "/guest-applications/fee-checkout/confirm", null, { token: app.statusToken }), "confirm");
  expect(cf.feeStatus === "awaiting_payment", "confirm without a session");
  await settle(300);
  expect(emails.some((m) => m.to === "gina@x.test" && /received/i.test(m.subject) && /25\.00/.test(m.html)), "received email mentions the fee");
  // Unpaid fee blocks approval: no account made
  const blocked = await approve("adminA", app.id);
  expect(blocked.status === 409 && blocked.json.code === "fee_unpaid" && authUsers("gina@x.test") === 0, "fee gate first " + show(blocked));
  // The school confirms the Zelle payment it received
  const paid = ok(await call("POST", `/applications/${app.id}/fee-received`, "adminA", { reference: app.reference }), "mark received");
  expect(paid.fee.status === "paid", "paid " + JSON.stringify(paid.fee));
  expect(one(`select fee_payment_method || ':' || fee_payment_reference from student_applications where id='${u(app.id)}'`) === `zelle:${app.reference}`, "recorded as Zelle with the reference");
  expect((await call("POST", `/applications/${app.id}/fee-received`, "adminB", {})).status === 403, "other school's admin can't");
  ok(await approve("adminA", app.id), "approve after paying");
  expect(authUsers("gina@x.test") === 1, "account made on approval");
});

// ── 4. Approval / rejection ────────────────────────────────────────────────
await check("approve guest: exactly one unconfirmed account (no password) + student profile + membership + enrolment + tuition + set-up link", async () => {
  const app = await guestApply("gina@x.test", { courseIds: ["cP1"] });
  gw.generatedLinks.length = 0;
  const r = ok(await approve("adminA", app.id), "approve");
  const au = rowOf(`select row_to_json(x) from (select id, email, email_confirmed_at, encrypted_password, raw_user_meta_data from auth.users where email='gina@x.test') x`);
  expect(authUsers("gina@x.test") === 1 && au.email_confirmed_at === null && au.encrypted_password === null, "auth user " + JSON.stringify(au));
  const row = appRow(app.id);
  expect(row.status === "approved" && row.applicant_id === au.id, "application attached to the new account");
  const prof = rowOf(`select row_to_json(p) from profiles p where id='${au.id}'`);
  expect(prof.role === "student" && prof.school_id === "sA" && prof.first_name === "Gina" && prof.last_name === "Guest" && prof.email === "gina@x.test", "profile " + JSON.stringify(prof).slice(0, 300));
  expect(n(`select count(*) from school_memberships where user_id='${au.id}' and school_id='${u("sA")}' and role='student'`) === 1, "membership");
  expect(n(`select count(*) from course_enrollments where student_id='${au.id}' and status='active'`) === 2, "enrolled in the program's courses");
  expect(n(`select count(*) from tuition_payments where student_id='${au.id}'`) === 1, "one tuition record");
  expect(r.congratsEmail?.status === "sent" && r.congratsEmail.accountKind === "set_up" && r.congratsEmail.to === "gina@x.test", "set-up email " + JSON.stringify(r.congratsEmail));
  expect(gw.generatedLinks.filter((l) => l.type === "recovery" && l.email === "gina@x.test").length === 1, "one recovery (set-password) link " + JSON.stringify(gw.generatedLinks));
  const mail = congrats("gina@x.test");
  expect(mail.length === 1 && /\/auth\/v1\/verify\?token=/.test(mail[0].html), "congratulations email carries the one-time link");
  expect(r.admission?.student?.email === "gina@x.test" && r.profile?.action === "make_student", "admission summary");
  const s = ok(await status(app.statusToken), "status");
  expect(s.status === "approved" && s.accountReady === true, "status page: approved");
  // Re-approve: nothing again
  const again = ok(await approve("adminA", app.id), "re-approve");
  expect(again.alreadyApproved === true && authUsers("gina@x.test") === 1 && congrats("gina@x.test").length === 1 && n(`select count(*) from tuition_payments where student_id='${au.id}'`) === 1, "idempotent re-approve");
  // The new student can use the app
  const me = ok(await call("GET", "/auth/me", au.id), "auth/me as the new student");
  expect((me.role ?? me.user?.role) === "student", "role student " + JSON.stringify(me).slice(0, 200));
});

await check("approve guest whose email already has an account: attached to it, no second account, sign-in email", async () => {
  const app = await guestApply("loner@x.test");
  const r = ok(await approve("adminA", app.id), "approve");
  expect(authUsers("loner@x.test") === 1, "still one account");
  expect(appRow(app.id).applicant_id === "loner", "attached to the existing account");
  expect(r.congratsEmail?.accountKind === "sign_in" && r.congratsEmail.to === "loner@x.test", "sign-in email " + JSON.stringify(r.congratsEmail));
  expect(n(`select count(*) from school_memberships where user_id='${u("loner")}' and school_id='${u("sA")}' and role='student'`) === 1, "membership added");
  expect(one(`select role from profiles where id='${u("loner")}'`) === "student", "now a student");
});

await check("approve guest whose address was taken by an unconfirmed sign-up: the stranger's password stops working, the applicant gets the set-up link", async () => {
  // Anyone can sign up with someone else's address; the account waits unconfirmed with THEIR password.
  const squat = "11111111-2222-4333-8444-555555555555";
  const pw = (id) => one(`select encrypted_password from auth.users where id='${id}'`);
  sql(`insert into auth.users (id, email, encrypted_password, email_confirmed_at) values ('${squat}', 'vera@x.test', encode(sha256('strangers-password'::bytea), 'hex'), null);
       insert into profiles (id, email, first_name) values ('${squat}', 'vera@x.test', 'Not Vera') on conflict (id) do update set email = excluded.email`);
  const before = pw(squat);
  const app = await guestApply("vera@x.test");
  const r = ok(await approve("adminA", app.id), "approve");
  expect(authUsers("vera@x.test") === 1 && one(`select applicant_id from student_applications where id='${app.id}'`) === squat, "the one account with that address");
  expect(pw(squat) !== before && pw(squat).length > 0, "the stranger's password was replaced");
  expect(r.congratsEmail?.accountKind === "set_up" && r.congratsEmail.to === "vera@x.test", "set-up link to the applicant " + JSON.stringify(r.congratsEmail));
  // A confirmed account keeps its password (the sign-in e-mail above: "loner").
  const lonerBefore = pw(u("loner"));
  const app2 = await guestApply("loner@x.test");
  ok(await approve("adminA", app2.id), "approve the confirmed one");
  expect(pw(u("loner")) === lonerBefore, "a confirmed account's password is untouched");
});

await check("approve guest whose email is a student of another school: confirm transfer, then both memberships (multi-school)", async () => {
  const app = await guestApply("sb1@x.test", { firstName: "Bo", lastName: "Beta" });
  const first = await approve("adminA", app.id);
  expect(first.status === 409 && first.json.code === "applicant_in_other_school", "asks to confirm " + show(first));
  expect(appRow(app.id).status === "submitted" && appRow(app.id).applicant_id === null, "nothing changed yet");
  const r = ok(await approve("adminA", app.id, { transferStudent: true }), "approve with transfer");
  expect(r.congratsEmail?.accountKind === "sign_in", "sign in " + JSON.stringify(r.congratsEmail));
  const ms = sql(`select string_agg(s.slug || ':' || m.role, ',' order by s.slug) from school_memberships m join schools s on s.id = m.school_id where m.user_id='${u("sB1")}'`).trim();
  expect(ms === "alpha:student,beta:student", "memberships " + ms);
  expect(authUsers("sb1@x.test") === 1, "no new account");
});

await check("approve guest whose address has an underscore, when dozens of others look like it: attached to their own account; names with $ signs arrive as written in the letter", async () => {
  sql(`insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) select gen_random_uuid(), 'gi' || chr(97 + g % 26) || chr(97 + g / 26) || 'a@x.test', now(), '{}' from generate_series(0, 59) g where not (chr(97 + g % 26) = 'n' and g / 26 = 0)`);
  sql(`insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values (gen_random_uuid(), 'gi__a@x.test', now(), '{}'); update programs set name = 'Cash $$ and $& Co' where id = '${u("prog1")}'`);
  const mine = one(`select id from auth.users where email = 'gi__a@x.test'`);
  sql(`update profiles set first_name = 'Gi$$na' where id = '${mine}'`);
  const g = await guestApply("gi__a@x.test", { firstName: "Gi$$na" });
  ok(await approve("adminA", g.id), "approve");
  expect(one(`select applicant_id from student_applications where id='${u(g.id)}'`) === mine, "attached to " + one(`select applicant_id from student_applications where id='${u(g.id)}'`));
  await settle();
  const html = emails.filter((m) => m.to === "gi__a@x.test").at(-1).html;
  expect(html.includes("Congratulations, Gi$$na") && html.includes("Welcome to Cash $$ and $&amp; Co!"), "letter: " + html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").slice(0, 600));
});

await check("reject guest: no account; rejection email with the status link; status page shows it", async () => {
  const app = await guestApply();
  ok(await call("PATCH", `/applications/${app.id}/status`, "adminA", { status: "rejected", rejectionReason: "Class is full" }), "reject");
  expect(authUsers("gina@x.test") === 0 && appRow(app.id).applicant_id === null, "no account");
  await settle(300);
  const m = emails.find((x) => x.to === "gina@x.test" && /updated/i.test(x.subject));
  expect(m && /Class is full/.test(m.html) && m.html.includes(app.statusToken), "rejection email");
  expect(ok(await status(app.statusToken), "status").status === "rejected", "status page");
  // A rejected application is re-opened before it can be approved (the owner's decision, 2026-12-21); then admitted once.
  const direct = await approve("adminA", app.id);
  expect(direct.status === 409 && direct.json.code === "application_rejected", "approved straight from rejected " + show(direct));
  expect(authUsers("gina@x.test") === 0, "an account made for a rejected application");
  ok(await call("PATCH", `/applications/${app.id}/status`, "adminA", { status: "under_review" }), "re-open");
  ok(await approve("adminA", app.id), "approve after re-opening");
  expect(authUsers("gina@x.test") === 1, "one account");
});

await check("Reject pressed twice, by two admins at once, or Under review twice: the applicant hears once (guest, signed-in, sponsor's page left alone)", async () => {
  const mailsTo = (to) => emails.filter((m) => m.to === to).length;
  const a = await guestApply("twice@x.test");
  await settle();
  for (const status of ["under_review", "rejected"]) {
    const before = mailsTo("twice@x.test");
    const rs = await Promise.all(["adminA", "adminA2", "adminA", "adminA2"].map((w) => call("PATCH", `/applications/${a.id}/status`, w, { status, rejectionReason: "No places left" })));
    expect(rs.every((r) => r.status === 200 && r.json.status === status), rs.map(show).join(" | "));
    await settle();
    expect(mailsTo("twice@x.test") - before === 1, `${status}: guest e-mails ${mailsTo("twice@x.test") - before}`);
    // The second press that arrives once the first has been answered.
    ok(await call("PATCH", `/applications/${a.id}/status`, "adminA2", { status, rejectionReason: "No places left" }), "pressed again");
    await settle();
    expect(mailsTo("twice@x.test") - before === 1, `${status}, pressed again after: guest e-mails ${mailsTo("twice@x.test") - before}`);
  }
  const mine = ok(await call("POST", "/applications", "loner", { schoolId: "sA", programId: "prog1", formResponses: [{ fieldId: "fPrev", value: "Harbor High" }] }), "signed-in", 201);
  await settle();
  const before = mailsTo("loner@x.test");
  const rs = await Promise.all(["adminA", "adminA2", "adminA"].map((w) => call("PATCH", `/applications/${mine.id}/status`, w, { status: "rejected" })));
  expect(rs.every((r) => r.status === 200), rs.map(show).join(" | "));
  await settle();
  expect(mailsTo("loner@x.test") - before === 1, "signed-in e-mails: " + (mailsTo("loner@x.test") - before));
  // Both reject, each with a reason of their own: one is kept, the other is told it was not.
  const w = await guestApply("two-reasons@x.test");
  const why = await Promise.all([["adminA", "No places left"], ["adminA2", "Papers missing"]].map(([a, rejectionReason]) => call("PATCH", `/applications/${w.id}/status`, a, { status: "rejected", rejectionReason })));
  const kept = one(`select rejection_reason from student_applications where id = '${u(w.id)}'`);
  expect(why.filter((r) => r.status === 200).length === 1 && why.find((r) => r.status === 200).json.rejectionReason === kept && why.some((r) => r.status === 409), `kept "${kept}": ` + why.map(show).join(" | "));
  // Two different decisions at once: one stands, the other is told.
  const c = await guestApply("two-minds@x.test");
  const two = await Promise.all([call("PATCH", `/applications/${c.id}/status`, "adminA", { status: "rejected" }), call("PATCH", `/applications/${c.id}/status`, "adminA2", { status: "under_review" })]);
  const said = two.filter((r) => r.status === 200).map((r) => r.json.status);
  expect(said.includes(appRow(c.id).status) && two.every((r) => [200, 409].includes(r.status)), two.map(show).join(" | "));
});

await check("concurrent double approve (two admins at once): one account, one membership, one charge, one email", async () => {
  const app = await guestApply();
  const [r1, r2] = await Promise.all([approve("adminA", app.id), approve("adminA2", app.id)]);
  expect(r1.status === 200 && r2.status === 200, `both 200: ${show(r1)} / ${show(r2)}`);
  expect([r1.json, r2.json].filter((j) => j.alreadyApproved).length === 1, "exactly one did the approval");
  await settle(500);
  const id = appRow(app.id).applicant_id;
  expect(authUsers("gina@x.test") === 1 && id, "one account");
  expect(n(`select count(*) from school_memberships where user_id='${id}'`) === 1 && n(`select count(*) from tuition_payments where student_id='${id}'`) === 1, "one membership, one charge");
  expect(congrats("gina@x.test").length === 1, "one congratulations email, got " + congrats("gina@x.test").length);
});

await check("two guest applications with the same email approved at once (different programs): one account", async () => {
  const a1 = await guestApply("twin@x.test", { programId: "prog1" });
  sql(`update application_email_codes set created_at = created_at - interval '2 minutes' where email='twin@x.test'`);
  const a2 = await guestApply("twin@x.test", { programId: "prog2", formResponses: [{ fieldId: "fPrev", value: "Again" }] });
  const [r1, r2] = await Promise.all([approve("adminA", a1.id), approve("adminA2", a2.id)]);
  expect(r1.status === 200 && r2.status === 200, `both approved: ${show(r1)} / ${show(r2)}`);
  expect(authUsers("twin@x.test") === 1, "one account for the email, got " + authUsers("twin@x.test"));
  const ids = new Set([appRow(a1.id).applicant_id, appRow(a2.id).applicant_id]);
  expect(ids.size === 1 && !ids.has(null), "both attached to it");
  const id = [...ids][0];
  expect(n(`select count(*) from school_memberships where user_id='${id}'`) === 1, "one membership");
  expect(n(`select count(*) from tuition_payments where student_id='${id}'`) === 1, "only the priced program is charged, once");
});

await check("bulk approve guest applications: each gets one account; running it again changes nothing", async () => {
  const a1 = await guestApply("b1@x.test");
  const a2 = await guestApply("b2@x.test");
  const r = ok(await call("POST", "/bulk/applications/status", "adminA", { ids: [a1.id, a2.id], status: "approved" }), "bulk approve");
  expect(authUsers("b1@x.test") === 1 && authUsers("b2@x.test") === 1, "accounts " + JSON.stringify(r).slice(0, 300));
  const again = ok(await call("POST", "/bulk/applications/status", "adminA", { ids: [a1.id, a2.id], status: "approved" }), "bulk again");
  expect(authUsers("b1@x.test") === 1 && authUsers("b2@x.test") === 1 && congrats("b1@x.test").length === 1 && congrats("b2@x.test").length === 1, "idempotent " + JSON.stringify(again).slice(0, 300));
});

await check("approval rolls back when the account can't be created (Auth down): nothing approved, retry works", async () => {
  const app = await guestApply();
  gw.createUserFails = true;
  try {
    const r = await approve("adminA", app.id);
    expect(r.status === 502 && r.json.code === "account_create_failed", "502 " + show(r));
  } finally { gw.createUserFails = false; }
  const row = appRow(app.id);
  expect(row.status === "submitted" && row.applicant_id === null && row.reviewed_by === null, "rolled back " + JSON.stringify({ s: row.status, a: row.applicant_id }));
  expect(authUsers("gina@x.test") === 0 && congrats("gina@x.test").length === 0, "no account, no email");
  ok(await approve("adminA", app.id), "retry");
  expect(authUsers("gina@x.test") === 1, "retry admits");
});

await check("tenant + role checks on guest approval (other school's admin, teacher, student)", async () => {
  const app = await guestApply();
  for (const who of ["adminB", "tA", "s1"]) {
    const r = await approve(who, app.id);
    expect(r.status === 403, `${who}: ${show(r)}`);
  }
  expect(authUsers("gina@x.test") === 0, "no account");
});

// ── 5. The old hole, open sign-up, invitations, signed-in apply ────────────
await check("join-school no longer grants membership (410, profile unchanged)", async () => {
  const r = await call("PUT", "/users/me/join-school", "loner", { schoolId: "sA" });
  expect(r.status === 410 && r.json.code === "join_school_retired", "retired " + show(r));
  const p = rowOf(`select row_to_json(x) from (select role, school_id from profiles where id='${u("loner")}') x`);
  expect(p.role === null && p.school_id === null, "profile unchanged " + JSON.stringify(p));
  expect(n(`select count(*) from school_memberships where user_id='${u("loner")}'`) === 0, "no membership");
});

await check("open sign-up without an invitation grants nothing: no school, no membership, join refused; only a pending application", async () => {
  const base = ctx.base.replace(/\/api$/, "");
  const su = await fetch(`${process.env.SUPABASE_URL}/auth/v1/signup`, { method: "POST", headers: { apikey: ANON_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ email: "walkin@x.test", password: "pw-123456", data: { first_name: "Walk", last_name: "In" } }) });
  const sj = await su.json();
  expect(su.status === 200 && sj.user?.id, "signup " + su.status);
  const id = sj.user.id;
  const me = ok(await call("GET", "/auth/me", id), "auth/me");
  expect(!me.schoolId && !me.role, "no school / role " + JSON.stringify(me).slice(0, 200));
  expect((await call("PUT", "/users/me/join-school", id, { schoolId: "sA" })).status === 410, "join refused");
  const app = await call("POST", "/applications", id, { schoolId: "sA", programId: "prog1", formResponses: [{ fieldId: "fPrev", value: "X" }] });
  expect(app.status === 201 && app.json.status === "submitted", "can apply " + show(app));
  expect(n(`select count(*) from school_memberships where user_id='${id}'`) === 0 && one(`select coalesce(school_id::text,'') from profiles where id='${id}'`) === "", "still no school " + base);
});

await check("invitation flow unchanged: invite -> preview -> sign up -> accept -> student of the school", async () => {
  ok(await call("POST", "/invitations", "adminA", { email: "invitee@x.test", role: "student", programId: "prog1" }), "invite", 201);
  const token = one(`select token from invitations where lower(email)='invitee@x.test'`);
  expect(token, "token");
  const pv = ok(await call("GET", `/invitations/accept/${token}`, null), "preview");
  expect(pv.role === "student", "preview " + JSON.stringify(pv).slice(0, 200));
  const su = await fetch(`${process.env.SUPABASE_URL}/auth/v1/signup`, { method: "POST", headers: { apikey: ANON_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ email: "invitee@x.test", password: "pw-123456", data: { first_name: "In", last_name: "Vitee" } }) });
  const id = (await su.json()).user?.id;
  expect(id, "signed up");
  const acc = ok(await call("POST", `/invitations/accept/${token}`, id, {}), "accept");
  expect(acc.role === "student" || acc.success, "accepted " + JSON.stringify(acc).slice(0, 200));
  expect(one(`select role || ':' || school_id from profiles where id='${id}'`) === `student:${u("sA")}`, "student of Alpha");
  expect(n(`select count(*) from school_memberships where user_id='${id}' and school_id='${u("sA")}' and role='student'`) === 1, "membership");
});

await check("signed-in multi-school apply: a student of Beta applies to Alpha as themselves; approval adds Alpha, keeps Beta; sign-in email", async () => {
  const r = await call("POST", "/applications", "sB1", { schoolId: "sA", programId: "prog1", formResponses: [{ fieldId: "fPrev", value: "Beta" }] });
  expect(r.status === 201 && r.json.applicantId === "sB1", "applied " + show(r));
  const first = await approve("adminA", r.json.id);
  expect(first.status === 409 && first.json.code === "applicant_in_other_school", "confirm first " + show(first));
  const a = ok(await approve("adminA", r.json.id, { transferStudent: true }), "approve");
  expect(a.congratsEmail?.accountKind === "sign_in" && a.congratsEmail.to === "sb1@x.test", "sign-in email " + JSON.stringify(a.congratsEmail));
  const ms = sql(`select string_agg(s.slug || ':' || m.role, ',' order by s.slug) from school_memberships m join schools s on s.id = m.school_id where m.user_id='${u("sB1")}'`).trim();
  expect(ms === "alpha:student,beta:student", "memberships " + ms);
  expect(n(`select count(*) from auth.users where lower(email)='sb1@x.test'`) === 1, "same account");
});

// ── School requests: the requester confirms their sign-in email with a code (school-request-email-codes.sql) ──
const at = (ip) => (ip ? { "X-Forwarded-For": ip } : {});
const schoolCode = (who, ip) => call("POST", "/school-requests/send-code", who, { suggestedSchoolName: "Lou Academy" }, at(ip));
const requestSchool = (who, emailCode, ip, extra = {}) => call("POST", "/school-requests", who, { name: "Lou Loner", suggestedSchoolName: "Lou Academy", ...(emailCode === undefined ? {} : { emailCode }), ...extra }, at(ip));
const ageCodes = (email) => sql(`update application_email_codes set created_at = created_at - interval '61 seconds' where email='${email}'`);
const requests = () => n(`select count(*) from school_creation_requests`);

await check("school request: refused without a code; the code goes to the sign-in email; the request records the verified email; a code works once", async () => {
  for (const code of [undefined, "", "12345", "abcdef"]) {
    const r = await requestSchool("loner", code);
    expect(r.status === 400 && r.json.code === "email_code_required", `no code (${code}): ${show(r)}`);
  }
  expect(requests() === 0, "a request was stored without a code");
  const sent = ok(await schoolCode("loner"), "send code");
  expect(sent.email === "loner@x.test" && sent.expiresInMinutes === 15, "sent " + JSON.stringify(sent));
  const mail = codeMails("loner@x.test").at(-1);
  expect(mail && /Lou Academy/.test(mail.subject + mail.html), "code email names the school");
  const code = lastCode("loner@x.test");
  const r = await requestSchool("loner", code);
  expect(r.status === 201 && r.json.emailVerifiedAt && r.json.requesterEmail === "loner@x.test", "request " + show(r));
  expect(n(`select count(*) from school_creation_requests where email_verified_at is not null`) === 1, "verified on the row");
  // Once only: with the request gone, the same code no longer works.
  sql(`delete from school_creation_requests`);
  const again = await requestSchool("loner", code);
  expect(again.status === 400 && again.json.code === "no_code", "code re-used " + show(again));
  expect(requests() === 0, "stored with a used code");
});

await check("school request: the time zone on the form becomes the new school's; one nobody knows, or a database without the column yet, never stops the request", async () => {
  const ask = async (extra) => {
    sql(`delete from school_creation_requests; delete from application_email_codes`);
    ok(await schoolCode("loner"), "send code");
    return ok(await requestSchool("loner", lastCode("loner@x.test"), undefined, extra), "request", 201);
  };
  for (const bad of ["Mars/Olympus", 5, { a: 1 }, null]) {
    await ask({ timeZone: bad });
    expect(one(`select coalesce(time_zone, '-') from school_creation_requests`) === "-", "kept " + JSON.stringify(bad));
  }
  sql(`alter table school_creation_requests rename column time_zone to time_zone_off; notify pgrst, 'reload schema'`);
  try { await ctx.settle(1500); await ask({ timeZone: "America/Los_Angeles" }); } finally { sql(`alter table school_creation_requests rename column time_zone_off to time_zone; notify pgrst, 'reload schema'`); await ctx.settle(1500); }
  const r = await ask({ timeZone: "America/Los_Angeles" });
  expect(one(`select time_zone from school_creation_requests`) === "America/Los_Angeles", "not on the request");
  ok(await call("POST", `/school-requests/${r.id}/approve`, "boss", {}), "approve");
  expect(one(`select coalesce(time_zone, '-') from schools where name = 'Lou Academy'`) === "America/Los_Angeles", "not on the school");
});

await check("school request: twenty submits with one code at once make one request", async () => {
  ok(await schoolCode("loner"), "send code");
  const code = lastCode("loner@x.test");
  const rs = await Promise.all(Array.from({ length: 20 }, () => requestSchool("loner", code)));
  expect(rs.filter((x) => x.status === 201).length === 1, "created " + rs.map((x) => x.status).join());
  expect(rs.every((x) => x.status === 201 || x.status === 409 || x.status === 400), "answers " + rs.map((x) => `${x.status}:${x.json?.code ?? ""}`).join());
  expect(requests() === 1, "requests " + requests());
});

await check("school request: a wrong code is refused and the try limit holds (also twelve guesses at once); an expired code is refused", async () => {
  ok(await schoolCode("loner"), "send code");
  const code = lastCode("loner@x.test");
  const st = [];
  for (let i = 0; i < 5; i++) { const x = await requestSchool("loner", wrongCode(code)); st.push(`${x.status}:${x.json?.attemptsLeft ?? x.json?.code}`); }
  expect(st.join() === "400:4,400:3,400:2,400:1,429:too_many_attempts", "tries " + st.join());
  const right = await requestSchool("loner", code);
  expect(right.status === 429 && right.json.code === "too_many_attempts", "the right code after five wrong " + show(right));
  // A new code, twelve wrong guesses at once: still at most five counted (twelve keeps
  // this account under the 20-an-hour submission limit, which would answer 429 itself).
  ageCodes("loner@x.test");
  ok(await schoolCode("loner"), "new code");
  const code2 = lastCode("loner@x.test");
  await Promise.all(Array.from({ length: 12 }, () => requestSchool("loner", wrongCode(code2))));
  const counted = n(`select attempts from application_email_codes where email='loner@x.test' order by created_at desc limit 1`);
  expect(counted <= 5, "attempts over the limit: " + counted);
  const after = await requestSchool("loner", code2);
  // Five counted: locked. Fewer (parallel tries that collided are refused, not counted): the right code still works.
  expect(counted === 5 ? after.status === 429 : after.status === 201, `the right code after twelve wrong at once (${counted} counted): ` + show(after));
  sql(`delete from school_creation_requests`);
  // Expired.
  ageCodes("loner@x.test");
  ok(await schoolCode("loner"), "third code");
  sql(`update application_email_codes set expires_at = now() - interval '1 minute' where email='loner@x.test'`);
  const old = await requestSchool("loner", lastCode("loner@x.test"));
  expect(old.status === 400 && old.json.code === "code_expired", "expired " + show(old));
  expect(requests() === 0, "a request was stored");
});

await check("school request: a code for one account can't be used by another, and a guest code can't stand in for it", async () => {
  ok(await schoolCode("loner"), "loner's code");
  const lonerCode = lastCode("loner@x.test");
  const other = await requestSchool("s2", lonerCode, undefined, { suggestedSchoolName: "Sue School" });
  expect(other.status === 400 && other.json.code === "no_code", "another account with loner's code " + show(other));
  ok(await schoolCode("s2"), "s2's own code goes to s2");
  expect(codeMails("s2@x.test").length === 1, "s2's code to s2's address");
  const wrongUser = await requestSchool("s2", lonerCode, undefined, { suggestedSchoolName: "Sue School" });
  expect(wrongUser.status === 400 && wrongUser.json.code === "wrong_code", "loner's code for s2 " + show(wrongUser));
  // A guest-application code for the same address is not a school-request code (and vice versa).
  ageCodes("loner@x.test");
  ok(await sendCode("loner@x.test", "sA", {}), "guest code for loner's address");
  const guestCode = lastCode("loner@x.test");
  const viaGuest = await requestSchool("loner", guestCode);
  expect(viaGuest.status === 400 && viaGuest.json.code === "wrong_code" || guestCode === lonerCode, "guest code accepted for a school request " + show(viaGuest));
  ok(await requestSchool("loner", lonerCode), "loner's own code still works", 201);
});

await check("school request: resending is limited (cooldown, five an hour per address and network, fifteen per address); platform accounts get no code", async () => {
  ok(await schoolCode("loner"), "first");
  const cool = await schoolCode("loner");
  expect(cool.status === 429 && cool.json.code === "code_cooldown" && cool.json.email === "loner@x.test", "cooldown " + show(cool));
  for (let i = 0; i < 4; i++) { ageCodes("loner@x.test"); ok(await schoolCode("loner"), `resend ${i + 2}`); }
  ageCodes("loner@x.test");
  const six = await schoolCode("loner");
  expect(six.status === 429 && six.json.code === "too_many_codes", "6th " + show(six));
  expect(codeMails("loner@x.test").length === 5, "codes emailed " + codeMails("loner@x.test").length);
  const sup = await call("POST", "/school-requests/send-code", "superP", {});
  expect(sup.status === 400 || sup.status === 403, "platform account " + show(sup));
});

await check("school request: a stranger can't lock someone out of their own code (guest codes and guesses at their address)", async () => {
  const STRANGER = "10.203.0.1", OWNER = "10.203.0.2";
  for (let i = 0; i < 5; i++) { ageCodes("loner@x.test"); await call("POST", "/guest-applications/send-code", null, { email: "loner@x.test", schoolId: "sA" }, at(STRANGER)); }
  for (let i = 0; i < 6; i++) await call("POST", "/guest-applications/verify-code", null, { email: "loner@x.test", code: "000000" }, at(STRANGER));
  ageCodes("loner@x.test");
  ok(await schoolCode("loner", OWNER), "the owner of the address still gets a code");
  const r = await requestSchool("loner", lastCode("loner@x.test"), OWNER);
  expect(r.status === 201, "request with their own code " + show(r));
});

// ── Confirming the email of requesters, owners and admins who came before codes (lib/accountEmail.ts) ──
const verifyMe = (who, code, ip) => call("POST", "/me/email-verification/verify", who, { code }, at(ip));
const myStatus = async (who) => ok(await call("GET", "/me/email-verification", who), "status " + who);
const mailsTo = (addr) => emails.filter((m) => String(m.to).toLowerCase() === addr.toLowerCase());
const oldRequest = () => one(`insert into school_creation_requests (requester_id, requester_name, requester_email, suggested_school_name, status) values ('${u("loner")}', 'Lou Loner', 'loner@x.test', 'Old Academy', 'pending') returning id`).split("\n")[0];

await check("old request: a pending request sent before codes can't be approved until the requester confirms; the console's Send code emails a link; codes are single-use and the account's own", async () => {
  const id = oldRequest();
  const early = await call("POST", `/school-requests/${id}/approve`, "boss", {});
  expect(early.status === 409 && early.json.code === "email_not_verified", "approved unverified " + show(early));
  expect(n(`select count(*) from schools where name='Old Academy'`) === 0, "school created");
  // Only reviewers may send the code.
  for (const who of ["superP", "adminA", "loner"]) {
    const x = await call("POST", `/school-requests/${id}/send-code`, who, {});
    expect(x.status === 403, `${who} sent a request code: ${show(x)}`);
  }
  const st = await myStatus("loner");
  expect(st.required === true && st.verified === false && st.email === "loner@x.test", "requester's status " + JSON.stringify(st));
  const sent = ok(await call("POST", `/school-requests/${id}/send-code`, "boss", {}), "send code");
  const again = await call("POST", `/school-requests/${id}/send-code`, "boss", {});
  expect(sent.sent === true && (again.status === 429 || again.json?.sent === false), "double click " + show(again));
  const mails = mailsTo("loner@x.test").filter((m) => /\b\d{6}\b/.test(m.subject ?? ""));
  expect(mails.length === 1 && /\/verify-email/.test(mails[0].html), "one code email with the link: " + mails.length);
  const code = lastCode("loner@x.test");
  // Another account can't use it.
  const other = await verifyMe("s2", code);
  expect(other.status === 400 && other.json.code === "no_code", "s2 used loner's code " + show(other));
  ok(await verifyMe("loner", code), "loner confirms");
  const twice = await verifyMe("loner", code);
  expect(twice.status === 400 && twice.json.code === "no_code", "code used twice " + show(twice));
  expect(n(`select count(*) from school_creation_requests where id='${id}' and email_verified_at is not null`) === 1, "request marked verified");
  expect((await myStatus("loner")).verified === true, "account verified");
  ok(await call("POST", `/school-requests/${id}/approve`, "boss", {}), "approve after confirming");
});

await check("old request: the requester can ask for the code from their request page themselves", async () => {
  const id = oldRequest();
  ok(await call("POST", "/me/email-verification/send-code", "loner", {}), "loner asks");
  ok(await verifyMe("loner", lastCode("loner@x.test")), "loner confirms");
  ok(await call("POST", `/school-requests/${id}/approve`, "boss", {}), "approve");
});

await check("owners: an unverified owner gets exactly one automatic code on sign-in (twenty at once), the banner goes after confirming; nobody is locked out", async () => {
  sql(`update schools set owner_id='${u("adminA")}' where id='${u("sA")}'`);
  const st = await myStatus("adminA");
  expect(st.required === true && st.verified === false, "owner status " + JSON.stringify(st));
  const rs = await Promise.all(Array.from({ length: 20 }, () => call("POST", "/me/email-verification/send-code", "adminA", { auto: true })));
  // Beyond ten a minute from one network the per-IP code limit answers 429 (nothing sent).
  expect(rs.every((r) => r.status === 200 || r.status === 429) && rs.some((r) => r.status === 200), "auto answers " + rs.map((r) => r.status).join());
  expect(mailsTo("admina@x.test").filter((m) => /\b\d{6}\b/.test(m.subject ?? "")).length === 1, "automatic codes: " + mailsTo("admina@x.test").length);
  // Next sign-in (codes aged past the cooldown): no second automatic email.
  ageCodes("admina@x.test");
  ok(await call("POST", "/me/email-verification/send-code", "adminA", { auto: true }, at("10.204.0.1")), "auto again");
  expect(mailsTo("admina@x.test").length === 1, "a second automatic email");
  // The school still works for them meanwhile.
  ok(await call("GET", "/applications", "adminA"), "admin works while unverified");
  ok(await verifyMe("adminA", lastCode("admina@x.test"), "10.204.0.1"), "confirm");
  const after = await myStatus("adminA");
  expect(after.verified === true && after.required === false, "banner still required " + JSON.stringify(after));
});

await check("owners: the console's bulk send reaches only unverified owners and admins of live schools, once each; super admin only", async () => {
  // Alpha: owner adminA (also owner of Beta), admin adminA2; Beta's adminB confirmed; Gamma owned by s1 (a student at Alpha);
  // an archived school owned by loner (left out).
  const sC = one(`insert into schools (name, slug, is_active) values ('Gamma', 'gamma', true) returning id`).split("\n")[0];
  const sD = one(`insert into schools (name, slug, is_active, deleted_at) values ('Delta', 'delta', false, now()) returning id`).split("\n")[0];
  sql(`update schools set owner_id='${u("adminA")}' where id in ('${u("sA")}', '${u("sB")}');
       update schools set owner_id='${u("s1")}' where id='${sC}';
       update schools set owner_id='${u("loner")}' where id='${sD}';
       update profiles set email_verified_at=now(), email_verified_address='adminb@x.test' where id='${u("adminB")}'`);
  for (const who of ["adminA", "superP", "s1", "loner"]) {
    const x = await call("POST", "/super-admin/email-verification/send-owner-codes", who, {});
    expect(x.status === 403, `${who} ran the bulk send: ${show(x)}`);
  }
  sql(`insert into platform_supervisor_permissions (user_id, permissions) values ('${u("superP")}', array['school_requests.review','users.view','schools.view']) on conflict (user_id) do update set permissions = excluded.permissions`);
  expect((await call("POST", "/super-admin/email-verification/send-owner-codes", "superP", {})).status === 403, "a supervisor with other permissions ran it");
  expect(emails.filter((m) => /\b\d{6}\b/.test(m.subject ?? "")).length === 0, "codes sent by a refused call");
  const r = ok(await call("POST", "/super-admin/email-verification/send-owner-codes", "boss", {}), "bulk");
  expect(r.sent === 3 && r.alreadyVerified >= 1, "bulk result " + JSON.stringify(r));
  const coded = (addr) => mailsTo(addr).filter((m) => /\b\d{6}\b/.test(m.subject ?? "")).length;
  expect(coded("admina@x.test") === 1 && coded("admina2@x.test") === 1 && coded("s1@x.test") === 1, `once each: ${coded("admina@x.test")}/${coded("admina2@x.test")}/${coded("s1@x.test")}`);
  expect(coded("adminb@x.test") === 0 && coded("loner@x.test") === 0 && coded("ta@x.test") === 0, "verified, archived-school or non-owner emailed");
  // Double click: nothing new.
  const r2 = ok(await call("POST", "/super-admin/email-verification/send-owner-codes", "boss", {}), "bulk again");
  expect(r2.sent === 0 && r2.skipped === 3, "second run " + JSON.stringify(r2));
  expect(coded("admina@x.test") === 1, "sent twice");
  // The console's school list shows each owner's status.
  const list = ok(await call("GET", "/super-admin/schools", "boss"), "schools");
  const byName = Object.fromEntries(list.map((x) => [x.name, x.ownerEmailVerified]));
  expect(byName.Alpha === false && byName.Gamma === false, "owner status " + JSON.stringify(byName));
  // The owner who is a student elsewhere confirms like anyone; a no-school account is never asked.
  const s1 = await myStatus("s1");
  expect(s1.required === true, "s1 (owner of Gamma, student at Alpha) " + JSON.stringify(s1));
  ok(await verifyMe("s1", lastCode("s1@x.test")), "s1 confirms");
  const lo = await myStatus("loner");
  expect(lo.required === false, "owner of an archived school only, asked: " + JSON.stringify(lo));
  const auto = ok(await call("POST", "/me/email-verification/send-code", "loner", { auto: true }), "loner auto");
  expect(auto.sent === false && coded("loner@x.test") === 0, "a no-school account got an automatic code");
});

if (!hasGuest) console.log("NOTE: apply-first-join.sql not applied on this DB");
process.exit(ctx.finish() ? 1 : 0);
