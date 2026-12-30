// What everybody who built this takes for granted, each one broken on purpose:
//
//   * one e-mail address is one child (a mother applies for two with hers)
//   * a parent is somebody other than the child
//   * a school's web address was never anybody else's
//   * money has two decimals (yen and CFA francs have none)
//   * the server is never stopped half-way through an approval
//   * a payment is always due "today" in every country
//   * someone's e-mail address never changes
//   * a school always has an admin
//   * a course keeps its teacher
//   * names are short, unique and in Latin letters
//
//   node suites/assumptions/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { gw } from "../../gateway.mjs";
import { tokenFor } from "../../harness.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

function seedObject() {
  const S = coreSeed();
  S.schools[0].applications_open = true;
  S.schools[1].applications_open = true;
  S.programs = [{ id: "prog1", school_id: "sA", name: "Diploma", is_active: true }, { id: "prog2", school_id: "sA", name: "Certificate", is_active: true }];
  S.courses.push(
    { id: "cP1", school_id: "sA", teacher_id: "tA", title: "Algebra", is_published: true, program_id: "prog1" },
    { id: "cQ1", school_id: "sA", teacher_id: "tA", title: "Writing", is_published: true, program_id: "prog2" },
  );
  S.tuition_plans = [
    { id: "tp1", school_id: "sA", program_id: "prog1", course_id: null, amount_cents: 120000, currency: "usd", allow_full_payment: true, allow_installments: false, installment_count: 1 },
  ];
  S.profiles.push({ id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" });
  return S;
}

const ctx = await makeCtx({
  name: "assumptions",
  seedObject,
  afterSeed: () => {
    gw.fault = null;
    ctx.sql(`update schools set owner_id = '${ctx.A.toU.get("adminA")}' where id = '${ctx.A.toU.get("sA")}'; update schools set owner_id = '${ctx.A.toU.get("adminB")}' where id = '${ctx.A.toU.get("sB")}';
      update profiles p set email_verified_at = now(), email_verified_address = lower(u.email) from auth.users u where u.id = p.id and p.role = 'admin'`);
  },
});
const { call, check, allow500, expect, ok, show, sql, A, emails, settle } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const n = (q) => Number(one(q));

// ── helpers ────────────────────────────────────────────────────────────────
// Each family on its own connection: the code e-mails are limited per address.
let family = 0;
const home = () => ({ "X-Forwarded-For": `10.77.${Math.floor(++family / 250)}.${family % 250}` });
async function proveAddress(email) {
  const at = home();
  sql(`update application_email_codes set created_at = created_at - interval '2 minutes'`);
  ok(await call("POST", "/guest-applications/send-code", null, { email, schoolId: "sA" }, at), "send code");
  const code = emails.filter((m) => m.to === email && /\b\d{6}\b/.test(m.subject ?? "")).at(-1).subject.match(/\b\d{6}\b/)[0];
  const t = ok(await call("POST", "/guest-applications/verify-code", null, { email, code }, at), "verify").verificationToken;
  return { verificationToken: t, at };
}
async function guestApply(email, first, last, extra = {}) {
  const { verificationToken, at } = await proveAddress(email);
  return ok(await call("POST", "/guest-applications", null, { verificationToken, firstName: first, lastName: last, schoolId: "sA", programId: "prog1", locale: "en", ...extra }, at), `apply for ${first}`, 201);
}
const approve = (id, extra = {}, who = "adminA") => call("PATCH", `/applications/${id}/status`, who, { status: "approved", ...extra });
const accountOf = (email) => one(`select id from profiles where lower(email) = lower('${email}')`);

// ── one address, one child ─────────────────────────────────────────────────
await check("siblings: a second child applied for with the same address isn't put in the first child's account unasked", async () => {
  const a = await guestApply("mum@x.test", "Ana", "Silva");
  const b = await guestApply("mum@x.test", "Bruno", "Silva", { programId: "prog2" });
  ok(await approve(a.id), "Ana is let in");
  const ana = accountOf("mum@x.test");
  const r = await approve(b.id);
  expect(r.status === 409 && r.json?.code === "account_other_name" && r.json.accountName === "Ana Silva", "Bruno's approval said nothing: " + show(r));
  expect(n(`select count(*) from course_enrollments e where student_id = '${ana}' and course_id = '${u("cQ1")}'`) === 0, "Bruno's course is in Ana's account");
  expect(one(`select status from student_applications where id = '${u(b.id)}'`) === "submitted", "the application moved on");
  // The school knows it is one person after all (a new surname, a nickname): it says so.
  ok(await approve(b.id, { existingAccountConfirmed: true }), "confirmed");
  expect(n(`select count(*) from course_enrollments where student_id = '${ana}' and course_id = '${u("cQ1")}'`) === 1, "confirmed, and not enrolled");
});

await check("siblings: the same person under a slightly different name is let in without a question", async () => {
  for (const [i, [f, l]] of [["SAM", "one"], ["Sam", "Óne"], ["Sam Peter", "One"], ["One", "Sam"]].entries()) {
    const app = await guestApply("s1@x.test", f, l, { programId: i % 2 ? "prog1" : "prog2" });
    ok(await approve(app.id), `${f} ${l} is Sam One`);
  }
});

await check("siblings: an import says when a row's address is another student's, or another child's open invitation", async () => {
  const rows = [
    { name: "Zoe One", email: "s1@x.test", courses: "Writing" },
    { name: "Sam One", email: "s1@x.test", courses: "Writing" },
  ];
  const v = ok(await call("POST", "/bulk-import/students/validate", "adminA", { rows: [rows[0]] }), "validate");
  expect(v.rows[0].warningCodes.some((w) => w.code === "other_name" && w.params?.name === "Sam One"), "Zoe goes into Sam's account without a word: " + JSON.stringify(v.rows[0].warningCodes));
  const same = ok(await call("POST", "/bulk-import/students/validate", "adminA", { rows: [rows[1]] }), "validate");
  expect(!same.rows[0].warningCodes.some((w) => w.code === "other_name"), "Sam himself is questioned");
  ok(await call("POST", "/bulk-import/students/commit", "adminA", { rows: [{ name: "Ana Silva", email: "mum@x.test", program: "Diploma" }], sendEmail: false }), "Ana invited");
  const b = ok(await call("POST", "/bulk-import/students/validate", "adminA", { rows: [{ name: "Bruno Silva", email: "mum@x.test", program: "Certificate" }] }), "validate");
  expect(b.rows[0].warningCodes.some((w) => w.code === "other_name" && w.params?.name === "Ana Silva"), "Bruno replaces Ana's invitation without a word: " + JSON.stringify(b.rows[0].warningCodes));
});

await check("parents: an import that names the parent says when the address is somebody else's account, before anything is linked", async () => {
  // Pat One is a parent here; Bo Beta belongs to Beta only.
  sql(`update profiles set first_name = 'Pat', last_name = 'Óne' where id = '${u("p1")}'; update profiles set first_name = 'Bo', last_name = 'Beta' where id = '${u("sB1")}'`);
  const asked = async (rows, who = "adminA") => ok(await call("POST", "/bulk-import/students/validate", who, { rows: rows.map((r, i) => ({ name: `Kid ${i}`, email: `kid${i}@x.test`, courses: "Writing", ...r })) }), "validate").rows;
  const said = (r) => r.warningCodes.filter((w) => w.code.startsWith("parent_")).map((w) => `${w.code}:${w.params.file}/${w.params.email}/${w.params.name ?? ""}`).join();
  const p1 = one(`select email from profiles where id = '${u("p1")}'`), b1 = one(`select email from profiles where id = '${u("sB1")}'`);
  const rows = await asked([
    { parentEmails: p1, parentNames: "Zoe Brown" },                       // somebody else
    { parentEmails: p1.toUpperCase(), parentNames: "ONE, pat Maria" },    // herself: order, case, accents, a middle name
    { parentEmails: p1 },                                                 // no name: as before
    { parentEmails: `new@x.test; ${p1}`, parentNames: "Zoe Brown; Pat One" }, // each address its own name
    { parentEmails: `${p1}; new@x.test`, parentNames: "Zoe Brown; Pat One" }, // the other order: still these two
    { parentEmails: `new@x.test; ${p1}`, parentNames: "; Zoe Brown" },    // only the second one named
    { parentEmails: `new@x.test, ${p1}`, parentNames: "Al Green, Zoe Brown" },
    { parentEmails: b1, parentNames: "Zoe Brown" },                       // another school's: said, not named
    { parentEmails: "new@x.test", parentNames: "Zoe Brown" },             // no account yet
    { email: "s1@x.test", name: "Sam One", parentEmails: p1, parentNames: "Zoe Brown" }, // a student of the school: linked at once
  ]);
  const other = `parent_other_name:Zoe Brown/${p1}/Pat Óne`;
  const want = [other, "", "", "", "", other, other, `parent_other_account:Zoe Brown/${b1}/`, "", other];
  rows.forEach((r, i) => expect(said(r) === want[i] && r.errors.length === 0, `row ${i}: ${said(r)} (wanted ${want[i]}) ${JSON.stringify(r.errors)}`));
  expect(!JSON.stringify(rows[7]).includes("Beta"), "the name of another school's member is read out: " + JSON.stringify(rows[7]));
  // From Beta, Pat is the one who isn't named.
  const beta = await asked([{ courses: "", parentEmails: p1, parentNames: "Zoe Brown" }], "adminB");
  expect(said(beta[0]) === `parent_other_account:Zoe Brown/${p1}/`, "Beta is told " + said(beta[0]));
  // A warning, not a stop: the school may know better.
  ok(await call("POST", "/bulk-import/students/commit", "adminA", { rows: [{ name: "Kid", email: "s2@x.test", parentEmails: p1, parentNames: "Zoe Brown" }], sendInvitations: false }), "commit");
  expect(n(`select count(*) from parent_student_links where parent_id = '${u("p1")}' and student_id = '${u("s2")}'`) === 1, "linked after the warning");
});

await check("siblings: past grades whose file names somebody else than the address says so", async () => {
  const grade = { course: "Algebra", term: "Fall", percent: "90" };
  const rows = [
    { ...grade, studentEmail: "s1@x.test", nameInFile: "Zoe One" },
    { ...grade, studentEmail: "s1@x.test", nameInFile: "one, SAM", term: "Spring" },
    { ...grade, studentEmail: "s1@x.test", term: "Summer" },
  ];
  const v = ok(await call("POST", "/bulk-import/prior-grades/validate", "adminA", { rows }), "validate");
  const said = v.rows.map((r) => r.warningCodes.filter((w) => w.code === "grade_other_name").map((w) => `${w.params.file}/${w.params.name}`).join());
  expect(said.join("|") === "Zoe One/Sam One||", "Zoe's grades go on Sam's transcript without a word: " + JSON.stringify(v.rows.map((r) => r.warningCodes)));
});

await check("siblings: a second child can't be enrolled (or charged) into the first child's account from the school page", async () => {
  const a = await guestApply("mum@x.test", "Ana", "Silva");
  ok(await approve(a.id), "Ana is let in");
  const enrol = async (firstName, lastName) => {
    const { verificationToken, at } = await proveAddress("mum@x.test");
    return call("POST", "/guest-enrollments", null, { verificationToken, firstName, lastName, courseId: "cA2", locale: "en" }, at);
  };
  const b = await enrol("Bruno", "Silva");
  expect(b.status === 409 && b.json?.code === "account_other_name", "Bruno's course went to Ana: " + show(b));
  expect(n(`select count(*) from course_enrollments where student_id = '${accountOf("mum@x.test")}' and course_id = '${u("cA2")}'`) === 0, "Ana is in Bruno's course");
  ok(await enrol("ana", "SILVA"), "Ana herself");
  // An account somebody else opened with this address, in no school, stops nobody.
  sql(`insert into auth.users (id, email) values ('9109d001-0000-4000-a000-000000000001', 'taken@x.test'); update profiles set first_name = 'Not', last_name = 'Me', email = 'taken@x.test' where id = '9109d001-0000-4000-a000-000000000001'`);
  const { verificationToken, at } = await proveAddress("taken@x.test");
  ok(await call("POST", "/guest-enrollments", null, { verificationToken, firstName: "Real", lastName: "Owner", courseId: "cA2", locale: "en" }, at), "the address's owner");
});

// ── a parent is someone else ───────────────────────────────────────────────
await check("own parent: an address the child signs in with isn't made its own parent (the child would lose the student account)", async () => {
  const r = await call("POST", "/invitations", "adminA", { email: "S1@x.test", role: "parent", studentId: "s1" });
  expect(r.status >= 400 && r.status < 500, "s1 is invited as the parent of s1: " + show(r));
  // One sent before the child took that address.
  sql(`insert into invitations (email, role, school_id, status, student_id, token, expires_at) values ('s1@x.test', 'parent', '${u("sA")}', 'pending', '${u("s1")}', 'own-parent-token', now() + interval '1 day')`);
  const token = one(`select token from invitations where student_id = '${u("s1")}' limit 1`);
  const acc = await call("POST", `/invitations/accept/${token}`, "s1");
  expect(acc.status === 409, "accepted: " + show(acc));
  expect(one(`select role from school_memberships where user_id = '${u("s1")}' and school_id = '${u("sA")}'`) === "student", "the student account is gone");
  expect(n(`select count(*) from parent_student_links where parent_id = student_id`) === 0, "a child is its own parent");
});

// ── a web address was never anybody else's ─────────────────────────────────
await check("web address: one a school used to have (its links are printed) isn't given to another school", async () => {
  ok(await call("PUT", "/schools/sA/branding", "adminA", { slug: "alpha-new" }), "Alpha moves");
  await settle(200);
  const free = ok(await call("GET", "/schools/slug-check?slug=alpha&exclude=sB", "adminB"), "check");
  expect(free.available === false, "offered to Beta");
  const r = await call("PUT", "/schools/sB/branding", "adminB", { slug: "alpha" });
  expect(r.status === 409, "Alpha's printed links open Beta: " + show(r));
  const c = await call("POST", "/schools/create", "super", { name: "Third", slug: "alpha" });
  expect(c.status === 409, "a new school took it: " + show(c));
  ok(await call("GET", "/schools/slug-check?slug=alpha&exclude=sA", "adminA"), "check").available === true || expect(false, "Alpha can't have its own back");
  ok(await call("PUT", "/schools/sA/branding", "adminA", { slug: "alpha" }), "Alpha goes back");
});

// ── money has two decimals ─────────────────────────────────────────────────
await check("money: a currency without cents (yen, CFA francs) is refused at every door, never taken as hundredths", async () => {
  const bad = [];
  const doors = (currency) => [
    ["POST", "/tuition-plans", { programId: "prog2", amountCents: 50000, currency, allowFullPayment: true }],
    ["PUT", "/tuition/registration-fee", { scope: "program", id: "prog2", amountCents: 1300, currency }],
    ["PUT", "/admissions/settings/fee", { enabled: false, amountCents: 5000, currency }],
    ["POST", "/accounting/students/s1/ledger", { kind: "payment", amountCents: 5000, currency, method: "cash", allowCredit: true }],
    ["POST", "/accounting/expenses", { category: "Rent", description: "x", amountCents: 5000, currency, expenseDate: "2026-01-01" }],
    ["PUT", "/giving/settings", { sponsorshipEnabled: false, donationsEnabled: false, minPercent: 25, sponsorshipMessage: "", donationMessage: "", donationInstructions: "", amounts: [1000], programMinimums: [], currency }],
  ];
  // Each door works in dollars, so a refusal is about the currency.
  for (const [m, p, b] of doors("usd")) { const r = await call(m, p, "adminA", b); expect(r.status < 300, `${m} ${p} in dollars: ${show(r)}`); }
  for (const currency of ["jpy", "XOF", "xaf", "krw", "kwd"]) for (const [m, p, b] of doors(currency)) {
    const r = await call(m, p, "adminA", b);
    if (r.status !== 400) bad.push(`${m} ${p} ${currency}: ${show(r).slice(0, 160)}`);
  }
  const stored = one(`select string_agg(t || ':' || c, ',') from (
    select 'plan' t, currency c from tuition_plans union all select 'ledger', currency from tuition_ledger_entries union all select 'expense', currency from expenses
    union all select 'fee', application_fee_currency from school_admission_settings) x where c not in ('usd','eur','gbp','cad','aud')`);
  expect(stored === "" && !bad.length, `stored ${stored}; accepted: ${bad.join(" | ")}`);
});

// ── the day is the same everywhere ─────────────────────────────────────────
await check("day: tuition due today is not overdue, due yesterday is (the day in UTC: known, the owner's to decide)", async () => {
  const bill = (due, id) => sql(`insert into tuition_payments (id, school_id, student_id, tuition_plan_id, amount_cents, currency, status, payment_method, installment_count) values ('${id}', '${u("sA")}', '${u("s2")}', '${u("tp1")}', 1000, 'usd', 'pending', 'installments', 1);
    insert into tuition_installments (payment_id, amount_cents, due_date, installment_number, status) values ('${id}', 1000, ${due}, 1, 'pending')`);
  bill("(now() at time zone 'utc')::date", "9109e001-0000-4000-a000-000000000001");
  const overdue = async () => JSON.stringify(ok(await call("GET", "/tuition/students/s2/statement", "adminA"), "account")).match(/"overdueCents":(\d+)/)?.[1];
  expect((await overdue()) === "0", "due today counts as overdue: " + (await overdue()));
  sql(`update tuition_installments set due_date = due_date - 1 where payment_id = '9109e001-0000-4000-a000-000000000001'`);
  expect((await overdue()) === "1000", "due yesterday isn't overdue: " + (await overdue()));
});

// ── an address stays with its person ───────────────────────────────────────
await check("address: after someone changes it, the old address (now anybody's) opens nothing of theirs", async () => {
  sql(`insert into invitations (email, role, school_id, status, token, expires_at) values ('s2@x.test', 'teacher', '${u("sA")}', 'pending', 'old-address-token', now() + interval '1 day')`);
  sql(`update auth.users set email = 'sue.new@x.test' where id = '${u("s2")}'`);
  expect(one(`select email from profiles where id = '${u("s2")}'`) === "sue.new@x.test", "the profile kept the old address");
  const acc = await call("POST", "/invitations/accept/old-address-token", "s2");
  expect(acc.status >= 400 && acc.status < 500, "an invitation to the old address was taken with the new one: " + show(acc));
  // The old address goes to somebody else, who applies.
  const app = await guestApply("s2@x.test", "Sue", "Two", { programId: "prog2" });
  ok(await approve(app.id), "let in");
  const id = accountOf("s2@x.test");
  expect(id && id !== u("s2"), "the newcomer got Sue's account");
  expect(n(`select count(*) from course_enrollments where student_id = '${u("s2")}' and course_id = '${u("cQ1")}'`) === 0, "Sue is in the newcomer's course");
});

// ── a school always has an admin ───────────────────────────────────────────
await check("admin: the owner, a school's last admin, can't step down or be deleted", async () => {
  const refused = (r, what) => expect(r.status >= 400 && r.status < 500 && !!r.json?.error, `${what}: ${show(r)}`);
  refused(await call("PATCH", "/users/adminA/role", "adminA", { role: "teacher" }), "steps down");
  refused(await call("DELETE", "/users/adminA", "adminA", {}), "deletes themselves");
  refused(await call("DELETE", "/users/adminA", "super", { confirmName: "Ada Admin" }), "the platform deletes the owner");
  // The platform's own hand: the owner is protected there too.
  const r = await call("PATCH", "/users/adminA/role", "super", { role: "teacher" });
  refused(r, "the platform left the school without its owner");
  expect(one(`select role from school_memberships where user_id = '${u("adminA")}' and school_id = '${u("sA")}'`) === "admin", "Alpha has no admin");
});

// ── a course keeps its teacher ─────────────────────────────────────────────
await check("teacher: replaced in the middle of the year, the old one sees and marks nothing more, the new one everything", async () => {
  const asg = "9109f001-0000-4000-a000-000000000001", sub = "9109f002-0000-4000-a000-000000000001";
  sql(`insert into assignments (id, course_id, title, points_possible, is_published) values ('${asg}', '${u("cA")}', 'Essay', 100, true);
    insert into submissions (id, assignment_id, student_id, content, status) values ('${sub}', '${asg}', '${u("s1")}', 'mine', 'submitted')`);
  ok(await call("PATCH", `/submissions/${sub}/grade`, "tA", { grade: 70 }), "the first teacher marks");
  ok(await call("PATCH", "/courses/cA", "adminA", { teacherId: "tA2" }), "replaced");
  for (const [m, p, b] of [["GET", `/assignments/${asg}/submissions`], ["PATCH", `/submissions/${sub}/grade`, { grade: 1 }], ["GET", "/courses/cA/students"], ["DELETE", `/assignments/${asg}`]]) {
    const r = await call(m, p, "tA", b);
    expect(r.status >= 400 && r.status < 500 && !!r.json?.error, `the old teacher: ${m} ${p}: ${show(r)}`);
  }
  expect(ok(await call("GET", `/assignments/${asg}/submissions`, "tA2"), "the new one's list").length === 1, "nothing handed over");
  ok(await call("PATCH", `/submissions/${sub}/grade`, "tA2", { grade: 80 }), "the new one marks");
  expect(one(`select grade from submissions where id = '${sub}'`).startsWith("80"), "the mark");
});

// ── names in one spelling ──────────────────────────────────────────────────
await check("names: an accent typed on a Mac and one from a file are the same (import finds the program and course; deleting takes the title)", async () => {
  const nfd = "Educação".normalize("NFD"), nfc = "Educação".normalize("NFC");
  sql(`update programs set name = '${nfc}' where id = '${u("prog2")}'; update courses set title = '${nfd}' where id = '${u("cQ1")}'`);
  const row = (await call("POST", "/bulk-import/students/validate", "adminA", { rows: [{ email: "zoe@x.test", firstName: "Zoë", lastName: "Ünal", program: nfd, courses: nfc }] })).json?.rows?.[0];
  expect(row && !row.errors.length, "the program or course isn't found: " + JSON.stringify(row?.errors));
  // Signed in with Google: the title instead of a password.
  sql(`update auth.users set encrypted_password = null where id = '${u("adminA")}'`);
  const del = await call("DELETE", "/courses/cQ1", "adminA", { confirmName: nfc });
  expect(del.json?.code !== "confirm_name_mismatch", "the title typed right is refused: " + show(del));
});

// ── the server is never stopped half-way ───────────────────────────────────
/** Runs `act` on a server that is gone after its k-th write; true when it was over before that. */
async function cutAfter(k, act) {
  let writes = 0, dead = false;
  const never = { hold: new Promise(() => {}) };
  gw.fault = (_s, m, p) => {
    if (dead) return never;
    if (!["POST", "PATCH", "DELETE", "PUT"].includes(m) || /platform_audit|user_activity|usage_|health/.test(p)) return null;
    if (++writes !== k) return null;
    dead = true;
    return never;
  };
  // Until it answered, or a moment after it was stopped (a slow machine isn't a stopped server).
  const r = await Promise.race([act(), (async () => { for (let i = 0; i < 200 && !dead; i++) await new Promise((res) => setTimeout(res, 100)); await new Promise((res) => setTimeout(res, 800)); return null; })()]);
  gw.fault = null;
  return !!r && !dead;
}
// The next server: the same program started again, with nothing of the first one's memory (its locks).
const next = (await import(process.env.APP_OUT ? `${process.env.APP_OUT}?next` : `${new URL("../../out/app.mjs", import.meta.url).href}?next`)).app.listen(0);
async function onNext(method, path, who, body, headers = {}) {
  const r = await fetch(`http://127.0.0.1:${next.address().port}/api${path}`, { method, headers: { "content-type": "application/json", ...home(), ...(who ? { authorization: `Bearer ${tokenFor(who)}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const json = await r.json().catch(() => null);
  await settle(30);
  return { status: r.status, json };
}
/** An hour later, on the next server. */
async function hourLater(appId) {
  sql(`update student_applications set reviewed_at = reviewed_at - interval '1 hour' where id = '${u(appId)}';
    update admission_payments set applied_at = applied_at - interval '1 hour' where application_id = '${u(appId)}'`);
  const job = await onNext("POST", "/internal/run-scheduled", null, {}, { "x-cron-secret": process.env.CRON_SECRET });
  expect(job.status === 200, "the hourly work: " + show(job));
}

await check("restart: a course paid by Zelle is enrolled and its money booked once, wherever the server stopped", async () => {
  allow500();
  sql(`insert into courses (id, school_id, teacher_id, title, is_published) values ('${A.toU.get("cA").replace(/^.{8}/, "9109c001")}', '${u("sA")}', '${u("tA")}', 'Pottery', true);
    insert into tuition_plans (school_id, course_id, amount_cents, currency, allow_full_payment, allow_installments, installment_count) values ('${u("sA")}', '${A.toU.get("cA").replace(/^.{8}/, "9109c001")}', 5000, 'usd', true, false, 1)`);
  const course = A.toU.get("cA").replace(/^.{8}/, "9109c001");
  const stuck = [];
  let over = false;
  for (let k = 1; k <= 30 && !over; k++) {
    const email = `pot${k}@x.test`;
    const { verificationToken, at } = await proveAddress(email);
    ok(await call("POST", "/guest-enrollments", null, { verificationToken, firstName: "Pot", lastName: `Number${k}`, courseId: course, locale: "en" }, at), "enrol");
    const id = one(`select id from student_applications where applicant_email = '${email}'`);
    over = await cutAfter(k, () => call("POST", `/applications/${id}/fee-received`, "adminA", { reference: `Z${k}` }));
    await hourLater(id);
    // Not started yet: the admin sees "paid" and enrols them.
    if (one(`select status from student_applications where id = '${id}'`) !== "approved") ok(await onNext("GET", `/applications/${id}/summary`, "adminA"), "seen").fee.status === "awaiting_payment"
      ? ok(await onNext("POST", `/applications/${id}/fee-received`, "adminA", { reference: `Z${k}` }), "received again")
      : ok(await onNext("PATCH", `/applications/${id}/status`, "adminA", { status: "approved" }), `approved again after write ${k} (${one(`select fee_status || ' ' || status || ' ' || coalesce(fee_paid_at::text,'-') from student_applications where id = '${id}'`)})`);
    const s = accountOf(email);
    const got = [
      s && n(`select count(*) from course_enrollments where student_id = '${s}' and status = 'active'`),
      s && n(`select coalesce(sum(amount_cents), 0) from tuition_payments where student_id = '${s}'`),
      s && n(`select coalesce(sum(amount_cents), 0) from tuition_ledger_entries where student_id = '${s}' and kind = 'payment' and voided_at is null`),
    ].join("/");
    if (got !== "1/5000/5000") stuck.push(`after write ${k}: ${got}`);
  }
  expect(over, "it was never let finish");
  expect(!stuck.length, `enrolled/billed/booked: ${stuck.join("; ")}`);
});

await check("restart: an approval the server was stopped in the middle of is finished, once, wherever it stopped", async () => {
  allow500();
  const stuck = [];
  let over = false;
  for (let k = 1; k <= 40 && !over; k++) {
    const email = `cut${k}@x.test`;
    const app = await guestApply(email, "Cut", `Number${k}`);
    // 100.00 of it paid in hand with the application.
    sql(`insert into admission_payments (school_id, application_id, payer_kind, payer_name, payer_email, student_name, tuition_cents, currency, due_when, status, method, paid_at)
      values ('${u("sA")}', '${u(app.id)}', 'applicant', 'Cut', '${email}', 'Cut', 10000, 'usd', 'application', 'paid', 'zelle', now())`);
    over = await cutAfter(k, () => approve(app.id));
    await hourLater(app.id);
    if (one(`select status from student_applications where id = '${u(app.id)}'`) !== "approved") ok(await onNext("PATCH", `/applications/${u(app.id)}/status`, "adminA", { status: "approved" }), "approved again");
    const id = accountOf(email);
    const got = [
      id && one(`select role from school_memberships where user_id = '${id}'`),
      id && n(`select count(*) from course_enrollments where student_id = '${id}' and status = 'active'`),
      id && n(`select coalesce(sum(amount_cents), 0) from tuition_payments where student_id = '${id}'`),
      id && n(`select coalesce(sum(amount_cents), 0) from tuition_ledger_entries where student_id = '${id}' and kind = 'payment' and voided_at is null`),
      emails.filter((m) => m.to === email && /admitted|congrat|welcome to/i.test(m.subject)).length > 0,
    ].join("/");
    if (got !== "student/1/120000/10000/true") stuck.push(`after write ${k}: ${got}`);
  }
  expect(over, "it was never let finish");
  expect(!stuck.length, `role/courses/billed/booked/letter: ${stuck.join("; ")}`);
});

await check("restart: when the letter can't be noted, the family isn't sent it again every hour", async () => {
  allow500();
  const email = "noted@x.test";
  const app = await guestApply(email, "Not", "Noted");
  ok(await approve(app.id), "approve");
  sql(`update student_applications set congrats_email_status = null where id = '${u(app.id)}'`);
  const letters = () => emails.filter((m) => m.to === email && /admitted|congrat|welcome to/i.test(m.subject)).length;
  const before = letters();
  sql(`create function public.no_note() returns trigger language plpgsql as 'begin if new.congrats_email_status is not null then raise exception ''no''; end if; return new; end';
    create trigger no_note before update on student_applications for each row execute function public.no_note()`);
  for (let h = 0; h < 4; h++) await hourLater(app.id);
  sql(`drop trigger no_note on student_applications; drop function public.no_note()`);
  expect(letters() - before <= 1, `${letters() - before} more letters in four hours`);
  expect(one(`select status from student_applications where id = '${u(app.id)}'`) === "approved", "no longer approved");
});

next.close();
process.exit(ctx.finish() ? 1 : 0);
