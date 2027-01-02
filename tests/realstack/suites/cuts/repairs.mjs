// The hourly repairs themselves: what they must not do (act twice, act against what was agreed or
// what an admin decided since, forget somebody). What they must do is in run.mjs.
//   node suites/cuts/repairs.mjs [filter]
process.env.DIGEST_EMAIL_DELAY_MS = "0";
const { ctx, u, one, lab, another, still, anHour, stripe } = await import("./lab.mjs");
const { ALL } = await import("./actions.mjs");
const { gw } = await import("../../gateway.mjs");
const { check, expect, sql, emails, ok, show } = ctx;
const n = (q) => Number(one(q));
const begin = async (name) => { ctx.seed(); const given = await ALL[name].setup(lab()); await still(); emails.length = 0; return given; };
const jobs = async (s = lab()) => { ok(await s.jobs(), "the hourly work"); await still(); };
const back = () => [...stripe.refunds.values()].flat().map((r) => r.amount);

// A registration fee the payer agreed isn't given back, on an application declined two hours ago.
const declinedWithTerms = (paid) => sql(`update student_applications set status = 'rejected', updated_at = now() - interval '2 hours';
  update admission_payments set registration_refundable = false, terms_accepted_at = now() - interval '3 hours', paid_at = now() - interval '${paid}', updated_at = now() - interval '${paid}'`);
await check("declined: paid after the school had declined, all of it goes back, the registration fee too", async () => {
  await begin("declined, paid by card");
  declinedWithTerms("30 minutes");
  await jobs();
  expect(back().join() === "12500", `given back: ${back()}, ${one("select status || ' ' || refund_cents from admission_payments")}`);
});
await check("declined: paid before, the school keeps the fee the payer agreed to", async () => {
  await begin("declined, paid by card");
  declinedWithTerms("150 minutes");
  await jobs();
  expect(back().join() === "10000", `given back: ${back()}`);
});
await check("declined: a payment that came in a minute ago is left to Stripe's own message", async () => {
  await begin("declined, paid by card");
  declinedWithTerms("1 minute");
  await jobs();
  expect(back().length === 0, `given back: ${back()}`);
});
await check("declined: a refund that was cut off is sent, and told, once by two servers", async () => {
  const [a, b] = [await another(), await another()];
  await begin("declined, paid by card");
  sql(`update student_applications set status = 'rejected', updated_at = now() - interval '1 hour'; update admission_payments set status = 'refunding', refund_cents = 12500, updated_at = now() - interval '1 hour'`);
  // Both have read it before either writes.
  let seen = 0, go;
  const both = new Promise((r) => { go = r; setTimeout(r, 4000); });
  gw.fault = (s, m, p) => (m === "GET" && /admission_payments\?.*refunding/.test(p) && !/applied_at=is.null.*id=eq/.test(p) ? (++seen === 2 && setTimeout(go, 20), { hold: both }) : null);
  await Promise.all([jobs(a), jobs(b)]);
  gw.fault = null;
  const told = emails.filter((m) => m.to === "gil@x.test").length;
  expect(seen === 2 && back().join() === "12500" && told === 1, `read ${seen}, given back ${back()}, told ${told} times`);
});

await check("import: a parent the school has removed, or whose invitation it cancelled, since is not invited again", async () => {
  ctx.seed();
  sql(`insert into invitations (email, role, school_id, status, token, expires_at, invited_by, accepted_at, parent_emails) values ('s1@x.test', 'student', '${u("sA")}', 'accepted', 'tok-9', now() + interval '3 days', '${u("adminA")}', now() - interval '1 day', '["p1@x.test", "gone@x.test"]')`);
  ok(await lab().call("DELETE", "/users/p1", "adminA", { confirmPayments: true }), "removed");
  emails.length = 0;
  await jobs();
  expect(n(`select count(*) from invitations where role = 'parent'`) === 0, one(`select string_agg(email, ', ') from invitations where role = 'parent'`) + " invited");
});

await check("statuses: the last of 2,500 payments of a busy day is caught up too", async () => {
  ctx.seed();
  ok(await lab().call("POST", "/courses/cP1/enroll", "adminA", { studentId: "s3" }), "enrol");
  await still();
  const [p, i, amount] = one(`select p.id || ' ' || i.id || ' ' || i.amount_cents from tuition_payments p join tuition_installments i on i.payment_id = p.id where p.student_id = '${u("s3")}' and p.charge_kind = 'tuition'`).split(" ");
  sql(`insert into tuition_ledger_entries (school_id, student_id, amount_cents, currency, kind, method, paid_on, source, recorded_at)
      select '${u("sA")}', '${u("s2")}', 1, 'usd', 'payment', 'cash', current_date, 'manual', now() - interval '3 hours' from generate_series(1, 2500);
    insert into tuition_ledger_entries (school_id, student_id, payment_id, installment_id, amount_cents, currency, kind, method, paid_on, source, recorded_at) values ('${u("sA")}', '${u("s3")}', '${p}', '${i}', ${amount}, 'usd', 'payment', 'cash', current_date, 'manual', now() - interval '1 hour')`);
  await jobs(await another());
  expect(one(`select status from tuition_installments where id = '${i}'`) === "paid", `still "${one(`select status from tuition_installments where id = '${i}'`)}"`);
});

await check("zelle: a paid course the database didn't let through is tried again the next hour", async () => {
  const s = await another();
  await begin("zelle course confirmed");
  sql(`update student_applications set fee_status = 'paid', fee_payment_method = 'zelle', fee_paid_at = now() - interval '1 hour', updated_at = now() - interval '1 hour'`);
  gw.fault = (_s, m, p) => (m === "POST" && p.startsWith("/course_enrollments") ? "fail" : null);
  await jobs(s);
  gw.fault = null;
  expect(n(`select count(*) from course_enrollments e join profiles p on p.id = e.student_id where p.email = 'gil@x.test'`) === 0, "not refused");
  anHour();
  const clock = Date.now;
  Date.now = () => clock() + 45 * 60_000;
  try { await jobs(s); } finally { Date.now = clock; }
  expect(n(`select count(*) from course_enrollments e join profiles p on p.id = e.student_id where p.email = 'gil@x.test'`) === 1, "paid, and still not in the course");
});

await check("approvals: nobody is let into a school that was closed since", async () => {
  await begin("declined, paid by card");
  sql(`update student_applications set status = 'approved', reviewed_at = now() - interval '1 hour', reviewed_by = '${u("adminA")}', congrats_email_status = null; update schools set is_active = false where id = '${u("sA")}'`);
  await jobs(await another());
  expect(n(`select count(*) from profiles where email = 'gil@x.test'`) === 0 && !emails.some((m) => m.to === "gil@x.test"), "enrolled and written to by a closed school");
});

await check("a gift: a mail server that doesn't answer never keeps Stripe waiting, and the donor is thanked once", async () => {
  await begin("card donation");
  let free;
  globalThis.__mailHold = new Promise((r) => (free = r));
  const first = await Promise.race([ALL["card donation"].act(lab()), new Promise((r) => setTimeout(() => r(null), 12_000))]);
  const again = first && (await Promise.race([ALL["card donation"].act(lab()), new Promise((r) => setTimeout(() => r(null), 12_000))]));
  globalThis.__mailHold = null; free();
  await ctx.settle(300);
  await still();
  const thanks = emails.filter((m) => m.to === "dana@x.test").length;
  expect(first?.status === 200 && again?.status === 200 && thanks === 1, `answered ${first?.status ?? "never"}, again ${again?.status ?? "never"}, thanked ${thanks} times`);
});

await check("the digest: moved on to next week with the answer lost, it still goes out", async () => {
  ctx.seed();
  sql(`insert into school_digest_settings (school_id, enabled, frequency, next_run_at) values ('${u("sA")}', true, 'weekly', now() - interval '5 minutes')`);
  gw.fault = (_s, m, p) => (m === "PATCH" && p.startsWith("/school_digest_settings") ? "lose" : null);
  await jobs(await another());
  gw.fault = null;
  const early = n(`select count(*) from notifications where type = 'digest'`);
  anHour();
  await jobs();
  expect(n(`select count(*) from notifications where type = 'digest' and user_id = '${u("p1")}'`) === 1, `none this week (${early} at first), next: ${one("select next_run_at > now() from school_digest_settings")}, runs: ${one("select coalesce(string_agg(status, ','), 'none') from digest_runs")}`);
});

await check("the digest: a long send that is still going after half an hour writes to nobody twice", async () => {
  ctx.seed();
  sql(`insert into school_digest_settings (school_id, enabled, frequency) values ('${u("sA")}', true, 'manual');
    insert into parent_student_links (parent_id, student_id) values ('${u("p2")}', '${u("s1")}') on conflict do nothing;
    insert into school_memberships (user_id, school_id, role) values ('${u("p2")}', '${u("sA")}', 'parent') on conflict do nothing`);
  emails.length = 0;
  let free;
  globalThis.__mailHold = new Promise((r) => (free = r));
  ok(await lab().call("POST", "/parent-digest/send-now", "adminA", {}), "send now");
  await ctx.settle(500);
  anHour();
  const other = lab().jobs();
  await ctx.settle(1500);
  globalThis.__mailHold = null; free();
  ok(await other, "the hourly work");
  await still();
  const got = ["p1", "p2"].map((p) => `${emails.filter((m) => m.to.toLowerCase() === `${p}@x.test`).length}/${n(`select count(*) from notifications where type = 'digest' and user_id = '${u(p)}'`)}`).join(" ");
  expect(got === "1/1 1/1" && one("select status from digest_runs") === "completed", `${got}, ${one("select status || ' ' || emails_sent from digest_runs")}`);
});
await check("a role change that is refused takes nothing: the owner keeps their courses", async () => {
  ctx.seed();
  sql(`update courses set teacher_id = '${u("adminA")}' where id = '${u("cP1")}'`);
  const r = await lab().call("PATCH", "/super-admin/users/adminA/role", "super", { role: "student" });
  expect(r.status >= 400 && one(`select teacher_id from courses where id = '${u("cP1")}'`) === u("adminA"), show(r));
});

// ── receipts and refund letters sent later ──────────────────────────────────
const letters = (to) => emails.filter((m) => m.to.toLowerCase() === `${to}@x.test` && /payment received|received your payment|About your payment/.test(m.subject)).length;
const cash = (mark, ago, more = "") => sql(`insert into tuition_ledger_entries (school_id, student_id, amount_cents, currency, kind, method, paid_on, source, receipt_number, receipt_mail, recorded_at${more ? ", voided_at, void_reason" : ""}) values ('${u("sA")}', '${u("s3")}', 5000, 'usd', 'payment', 'cash', current_date, 'manual', 'R-20260101-' || upper(substr(md5(random()::text), 1, 8)), ${mark ? `'${mark}'` : "null"}, now() - interval '${ago}'${more ? `, ${more}` : ""})`);
await check("letters: only what is due and recent: nothing from before the first deploy, older than three days, a minute old, taken by somebody, or voided", async () => {
  ctx.seed();
  for (const [mark, ago, more] of [[null, "1 hour"], [null, "2 days"], [null, "60 days"], ["due", "4 days"], ["due", "1 minute"], ["sent:x", "1 hour"], ["none", "1 hour"], ["due", "1 hour", "now(), 'a mistake'"]]) cash(mark, ago, more);
  emails.length = 0;
  await jobs(await another());
  expect(!emails.length, emails.map((m) => `${m.to} ${m.subject}`).join(", "));
  cash("due", "1 hour");
  await jobs(); await jobs();
  expect(letters("s3") === 1 && emails.length === 1 && n(`select count(*) from notifications where type = 'tuition_payment_received'`) === 1, `${letters("s3")} letters, ${emails.length} in all, ${n(`select count(*) from notifications where type = 'tuition_payment_received'`)} in the app`);
});
await check("letters: two servers at the same moment send one; one whose answer is lost is sent once, now or the next hour", async () => {
  const [a, b] = [await another(), await another()], wrong = [];
  ctx.seed(); cash("due", "1 hour"); emails.length = 0;
  let seen = 0, go; const both = new Promise((r) => { go = r; setTimeout(r, 4000); });
  gw.fault = (s, m, p) => (m === "GET" && /tuition_ledger_entries\?.*receipt_mail=eq.due/.test(p) ? (++seen === 2 && setTimeout(go, 20), { hold: both }) : null);
  await Promise.all([jobs(a), jobs(b)]); gw.fault = null;
  if (seen !== 2 || letters("s3") !== 1) wrong.push(`two servers: read ${seen}, sent ${letters("s3")}`);
  for (const dark of [false, true]) {
    ctx.seed(); cash("due", "1 hour"); emails.length = 0;
    let lost = false;
    gw.fault = (_s, m, p) => (m === "PATCH" && /tuition_ledger_entries\?.*receipt_mail/.test(p) ? ((lost = true), "lose") : dark && lost && m === "GET" && /tuition_ledger_entries/.test(p) ? "fail" : null);
    await jobs(a); gw.fault = null;
    const first = letters("s3");
    await jobs(a);
    if (!lost || first !== (dark ? 0 : 1) || letters("s3") !== 1) wrong.push(`answer lost${dark ? ", nothing readable after" : ""}: ${first} at first, ${letters("s3")} after an hour, ${one("select receipt_mail from tuition_ledger_entries")}`);
  }
  // Nothing can be read about them: not taken for "nobody to write to".
  for (const table of ["schools", "profiles", "tuition_payments", "tuition_ledger_entries"]) {
    ctx.seed(); cash("due", "1 hour"); emails.length = 0; let asked = 0;
    gw.fault = (_s, m, p) => (m === "GET" && p.startsWith(`/${table}?`) && !/receipt_mail=eq.due/.test(p) ? (asked++, "fail") : null);
    await lab().jobs(); await still(); gw.fault = null;
    await jobs(await another());
    if (letters("s3") !== 1) wrong.push(`${table} not readable (${asked}): ${letters("s3")} letters, ${one("select receipt_mail from tuition_ledger_entries")}`);
  }
  expect(!wrong.length, wrong.join("\n    "));
});
await check("letters: a deposit's say what is so now: none for a refund called off, none thanked whose money goes back, a sponsor's own", async () => {
  const wrong = [], set = (q) => sql(`update admission_payments set updated_at = now() - interval '1 hour', paid_at = now() - interval '1 hour', ${q}`);
  const run = async (what, name, prepare, to, want) => { await begin(name); prepare(); emails.length = 0; await jobs(await another()); await jobs(); if (letters(to) !== want) wrong.push(`${what}: ${letters(to)}, not ${want} (${emails.map((m) => `${m.to} ${m.subject}`).join(", ")})`); };
  const rejected = "update student_applications set status = 'rejected', updated_at = now() - interval '1 hour'";
  await run("reopened since", "declined, paid by hand", () => set("status = 'paid', returned_mail = 'due'"), "gil", 0);
  await run("declined, by hand", "declined, paid by hand", () => { sql(rejected); set("status = 'refund_owed', refund_cents = 12500, returned_mail = 'due', received_mail = 'due'"); }, "gil", 1);
  await run("declined, and asked for at Stripe", "declined, paid by card", () => { sql(rejected); set("status = 'refunding', refund_cents = 12500, returned_mail = 'due'"); stripe.refunds.set("pi_1", [{ id: "re_9", object: "refund", amount: 12500, currency: "usd", status: "succeeded", payment_intent: "pi_1" }]); }, "gil", 1);
  await run("from before: no mark", "declined, paid by hand", () => { sql(rejected); set("status = 'refund_owed', refund_cents = 12500"); }, "gil", 0);
  // Accepted, and Stripe hasn't told us again yet: the admission and its receipt say it all. Not for ever.
  await run("paid, about to be admitted", "card admission payment", () => set("status = 'paid', received_mail = 'due'"), "gil", 0);
  await run("paid, never admitted", "card admission payment", () => { set("status = 'paid', received_mail = 'due'"); sql("update admission_payments set paid_at = now() - interval '25 hours'"); }, "gil", 1);
  await run("paid, waiting", "declined, paid by hand", () => set("received_mail = 'due'"), "gil", 1);
  expect(!wrong.length, wrong.join("\n    "));
});
await check("letters: before receipt-emails.sql has run, payments, receipts and refunds go as they always did", async () => {
  const cols = [["tuition_ledger_entries", "receipt_mail"], ["admission_payments", "received_mail"], ["admission_payments", "returned_mail"]];
  const reload = async () => { sql("notify pgrst, 'reload schema'"); await ctx.settle(1500); };
  const wrong = [];
  try {
    sql(cols.map(([t, c]) => `alter table ${t} rename column ${c} to old_${c}`).join(";")); await reload();
    for (const [name, to] of [["paid in cash", "s3"], ["zelle tuition confirmed", "s3"], ["card admission payment, not accepted yet", "gil"], ["declined, paid by hand", "gil"], ["declined, paid by card", "gil"]]) {
      const g = await begin(name);
      const r = await ALL[name].act(lab(), g); await still();
      const sent = letters(to); anHour(); await jobs(await another());
      if (r.status >= 300 || sent !== 1 || letters(to) !== 1) wrong.push(`${name}: ${show(r).slice(0, 200)}, ${sent} letters, ${letters(to)} an hour later`);
    }
  } finally { sql(cols.map(([t, c]) => `alter table ${t} rename column old_${c} to ${c}`).join(";")); await reload(); }
  expect(!wrong.length, wrong.join("\n    "));
});

process.exit(ctx.finish() ? 1 : 0);
