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

process.exit(ctx.finish() ? 1 : 0);
