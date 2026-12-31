// A server that stops half-way (a new version, a machine that goes to sleep), after every single
// write of an action. An hour later, after the hourly work, nobody may be left with half of it:
// see lab.mjs. actions.mjs says how each action is done; what is checked of it is here.
//   node suites/cuts/run.mjs [filter]      EXPLORE="<action>" node suites/cuts/run.mjs: looks only
process.env.DIGEST_EMAIL_DELAY_MS = "0";
const { ctx, everyCut, stoppedTaking, u, one, lab } = await import("./lab.mjs");
const { ALL } = await import("./actions.mjs");
const { check, expect, sql } = ctx;
const n = (q) => Number(one(q));

// For a new action: what is left different after each write, compared with the same thing undisturbed.
if (process.env.EXPLORE) {
  const f = process.env.EXPLORE;
  for (const [name, def] of Object.entries(ALL)) {
    if (!new RegExp(f).test(name)) continue;
    const t = Date.now();
    try {
      const { wrong, cuts } = await everyCut({ ...def, verbose: !!process.env.V });
      console.log(`\n### ${name}: ${cuts} cuts, ${wrong.length} different, ${Math.round((Date.now() - t) / 1000)}s`);
      // The same difference at several places, once.
      const by = new Map();
      for (const w of wrong) { const key = w.diff.join("\n      "); (by.get(key) ?? by.set(key, []).get(key)).push(w); }
      for (const [d, ws] of by) console.log(`  after ${ws.map((w) => `${w.k} (${w.at.replace("POST /", "+").replace("PATCH /", "~")})`).join(", ")}\n    again: ${ws[0].again}\n      ${d.split("\n").map((l) => l.trim().replace(/^(. notifications:).*( type=\S+).*/, "$1$2").slice(0, 260)).join("\n      ")}`);
    } catch (e) { console.log(`\n### ${name}: FAILED ${e.stack.slice(0, 600)}`); }
  }
  process.exit(0);
}

/** Done as `name`, cut everywhere, and in every case left whole. */
const whole = async (name, opts) => {
  const { wrong, cuts } = await everyCut({ mail: false, ...ALL[name], ...opts });
  expect(cuts >= (opts.atLeast ?? 3), `${name}: only ${cuts} writes seen`);
  expect(!wrong.length, `${name}: ${wrong.length} of ${cuts}: ` + wrong.slice(0, 4).map((w) => `after ${w.k} (${w.at}): ${w.diff.join("; ").slice(0, 300)}`).join(" | "));
};
// Notices of something that did happen, and the receipt number, may be missing: the money and the access may not.
const NOTICES = /^(notifications|notification_events|chat_channel_members|chat_channels|health|platform_)/;

// ── who can do what ─────────────────────────────────────────────────────────
const taught = () => n(`select count(*) from courses where teacher_id = '${u("tA2")}'`);
const halfTeacher = () => {
  const roles = one(`select p.role || ' ' || m.role from profiles p join school_memberships m on m.user_id = p.id and m.school_id = '${u("sA")}' where p.id = '${u("tA2")}'`);
  const mode = one(`select test_mode_enabled::text || test_mode_admin_access::text from profiles where id = '${u("tA2")}'`);
  return roles.includes("student") && [taught() > 0 && `${roles}, and still the teacher of ${taught()} courses`, mode.includes("true") && `${roles}, and still in Test Mode`];
};
for (const name of ["teacher made a student", "teacher made a student by the platform"]) {
  await check(`access: ${name} never stays the teacher of a course, or in Test Mode, though nobody does it again`, () => whole(name, { again: null, check: halfTeacher }));
}
await check("access: a teacher who accepts a student's invitation is a student altogether, once accepted again", () => whole("teacher becomes student", { ignore: NOTICES, atLeast: 10 }));
await check("access: somebody deleted can't come back with an older invitation, though nobody deletes them again", async () => {
  for (const name of ["person deleted", "person deleted by the platform"]) {
    await whole(name, { again: null, atLeast: 4, check: () => n(`select count(*) from profiles where id = '${u("s1")}'`) === 0 && n(`select count(*) from invitations where email = 's1@x.test' and status = 'pending' and expires_at > now()`) > 0 && "gone, with an invitation that still opens" });
  }
});
await check("access: staff who accept a teacher's invitation have both roles and the classes, and everyone hears it once, once accepted again", () => whole("staff accepts a teacher's courses", {
  ignore: /^(notification_events|chat_channel_members|chat_channels|health|platform_|notifications)/, atLeast: 6,
  check: () => [
    one(`select string_agg(role, ',' order by role) from school_member_roles where user_id = '${u("staffA")}' and school_id = '${u("sA")}'`) !== "staff,teacher" && "not both roles",
    n(`select count(*) from courses where teacher_id = '${u("staffA")}'`) !== 2 && "not both classes",
    n(`select count(*) from notifications where user_id = '${u("staffA")}' and type = 'role_changed'`) > 1 && "told twice",
  ],
}));
await check("access: roles chosen for somebody are all of it or nothing, though nobody chooses them again", () => whole("roles chosen", {
  again: null, atLeast: 1,
  check: () => {
    const roles = one(`select string_agg(role, ',' order by role) from school_member_roles where user_id = '${u("tA2")}' and school_id = '${u("sA")}'`);
    const left = one(`select concat_ws(',', (select 'courses' from courses where teacher_id = '${u("tA2")}' limit 1), (select 'child' from parent_student_links where parent_id = '${u("tA2")}'), (select 'invitation' from invitations where email = 'ta2@x.test' and expires_at > now()), (select 'no choice' where not exists (select 1 from school_member_privileges where user_id = '${u("tA2")}')))`);
    return roles === "staff,student" ? left && `the roles are new, and still: ${left}` : roles !== "parent,teacher" && `half: ${roles}`;
  },
}));
await check("import: the parents named for a student are linked or invited, however the student's joining was cut off", () => whole("accept student", {
  from: 14,
  check: () => [
    n(`select count(*) from parent_student_links where parent_id = '${u("p1")}' and student_id = '${u("neu")}'`) !== 1 && "the school's own parent isn't linked",
    n(`select count(*) from invitations where email = 'mum@x.test' and role = 'parent'`) !== 1 && `the other one has ${n(`select count(*) from invitations where email = 'mum@x.test'`)} invitations`,
  ],
}));
await check("sponsor: who applied for a new student and paid follows them, however the approval was cut off", () => whole("card admission payment, by a sponsor", {
  step: 3, atLeast: 20,
  check: () => [
    n(`select count(*) from parent_student_links l join profiles p on p.id = l.parent_id join profiles s on s.id = l.student_id where p.email = 'grace@x.test' and s.email = 'gil@x.test'`) !== 1 && "no access to the student",
    one(`select coalesce(access_note, '') from application_sponsors`) && `noted as ${one(`select access_note from application_sponsors`)}`,
  ],
}));

// ── money ───────────────────────────────────────────────────────────────────
await check("card: tuition is in the books once, and the charge says so to the student and the parents", () => whole("card tuition", { ignore: NOTICES }));
await check("card: a deposit is in the books once, on the student's charges, and says so", () => whole("card admission payment", { ignore: /^(notifications|notification_events|student_applications|profiles)/, step: 2, atLeast: 20 }));
await check("card: a gift is thanked for, and the school told, when Stripe sends it again", () => whole("card donation", {
  check: () => [
    n(`select count(*) from notifications where type = 'donation_received'`) > 1 && "told twice",
    !one(`select thanked_at from donations`) && "never thanked",
  ],
}));
await check("a gift's notice says who gave and how much", async () => {
  ctx.seed();
  const g = await ALL["card donation"].setup(lab());
  await ALL["card donation"].act(lab(), g);
  await ctx.settle(300);
  const titles = one(`select string_agg(title, ' | ') from notifications where type = 'donation_received'`);
  expect(/Dana/.test(titles) && /50/.test(titles) && !/\{\{/.test(titles), titles);
});
await check("declined: a deposit paid by card goes back, though nobody declines them again", () => whole("declined, paid by card", {
  again: null,
  check: () => one(`select status from student_applications`) === "rejected" && one(`select status from admission_payments`) !== "refunded" && `declined, and the deposit is "${one(`select status from admission_payments`)}"`,
}));
await check("declined: a deposit paid by hand is on the list to give back, though nobody declines them again", () => whole("declined, paid by hand", {
  again: null,
  check: () => one(`select status from student_applications`) === "rejected" && one(`select status from admission_payments`) !== "refund_owed" && `declined, and the deposit is "${one(`select status from admission_payments`)}"`,
}));
await check("zelle: a course that was paid for is enrolled in and in the books once, though nobody confirms it again", () => whole("zelle course confirmed", {
  again: null, step: 2, atLeast: 15,
  check: () => one(`select status from manual_payment_reports`) === "confirmed" && [
    n(`select count(*) from course_enrollments e join profiles p on p.id = e.student_id where p.email = 'gil@x.test' and e.status = 'active'`) !== 1 && "paid and not in the course",
    n(`select count(*) from tuition_ledger_entries where kind = 'payment' and voided_at is null`) !== 1 && `${n(`select count(*) from tuition_ledger_entries`)} payments in the books`,
  ],
}));

// ── receipts and refund letters (owner's decision, 2026-12-30) ──────────────
// Money that is written down is written about, once, though nobody does it again. A letter may be
// missing only when the server stopped at the very write that takes it, on its way to the mail
// server. (Each cut is a run of its own and writes go side by side: that write isn't always the same one in line.)
const LETTERS = {
  "paid in cash": ["tuition_ledger_entries", "receipt_mail", "s3"],
  "card tuition": ["tuition_ledger_entries", "receipt_mail", "s3"],
  "zelle tuition confirmed": ["tuition_ledger_entries", "receipt_mail", "s3"],
  "zelle course confirmed": ["tuition_ledger_entries", "receipt_mail", "gil"],
  "card admission payment": ["tuition_ledger_entries", "receipt_mail", "gil"],
  "card admission payment, by a sponsor": ["admission_payments", "received_mail", "grace"],
  "card admission payment, not accepted yet": ["admission_payments", "received_mail", "gil"],
  "declined, paid by card": ["admission_payments", "returned_mail", "gil"],
  "declined, paid by hand": ["admission_payments", "returned_mail", "gil"],
};
// Accepted and not admitted yet, with Stripe not telling us again here: it waits for the admission (suite repairs).
const about = { receipt_mail: /payment received/, received_mail: /received your payment/, returned_mail: /About your payment/ };
for (const [name, [table, column, who]] of Object.entries(LETTERS)) {
  await check(`letters: ${name}: the ${column === "returned_mail" ? "refund letter" : "receipt"} goes out once, however it was cut off`, async () => {
    const got = () => ctx.emails.filter((m) => m.to.toLowerCase() === `${who}@x.test` && about[column].test(m.subject)).length;
    await whole(name, {
      again: null, atLeast: 2,
      check: () => {
        const row = JSON.parse(one(`select coalesce((select to_jsonb(x) from ${table} x ${table === "admission_payments" ? "" : "where kind = 'payment'"} limit 1), 'null')`));
        const happened = row && (column === "receipt_mail" || (column === "received_mail" ? row.status === "paid" && !(row.accepted_at && !row.applied_at) : ["refunded", "refund_owed", "kept"].includes(row.status)));
        if (!happened) return got() > 0 && "a letter about money that isn't in the books";
        if (got() === 0 && String(row[column] ?? "").startsWith("sent:") && stoppedTaking(table, column)) return null;
        return got() !== 1 && `${got()} letters (${row[column]}): ${ctx.emails.map((m) => `${m.to} ${m.subject}`).join(", ")}`;
      },
    });
  });
}

// ── the hourly work itself ──────────────────────────────────────────────────
const digestSetup = (due) => async () => {
  sql(`insert into school_digest_settings (school_id, enabled, frequency, next_run_at) values ('${u("sA")}', true, 'weekly', ${due});
    insert into parent_student_links (parent_id, student_id) values ('${u("p2")}', '${u("s1")}') on conflict do nothing;
    insert into school_memberships (user_id, school_id, role) values ('${u("p2")}', '${u("sA")}', 'parent') on conflict do nothing;
    update profiles set role = 'parent', school_id = '${u("sA")}' where id = '${u("p2")}'`);
};
const digestLeft = () => {
  const got = (who) => n(`select count(*) from notifications where type = 'digest' and user_id = '${u(who)}'`);
  const mails = (who) => ctx.emails.filter((m) => m.to.toLowerCase() === `${who}@x.test` && !/role|removed/i.test(m.subject)).length;
  const status = one(`select string_agg(status, ',') from digest_runs`);
  // One e-mail at most may be missing: the one being sent when the server stopped.
  return status && [status !== "completed" && `the run is "${status}"`, (got("p1") !== 1 || got("p2") !== 1) && `in the app: ${got("p1")} and ${got("p2")}`,
    (mails("p1") > 1 || mails("p2") > 1 || mails("p1") + mails("p2") < 1) && `e-mails: ${mails("p1")} and ${mails("p2")}`];
};
const digest = (o) => { ALL["the digest"] = o; return whole("the digest", o); };
await check("the parents' digest: a send stopped half-way is finished, and nobody gets it twice", async () => {
  await digest({ setup: digestSetup("null"), act: (s) => s.call("POST", "/parent-digest/send-now", "adminA", {}), again: null, check: digestLeft });
  // Due only now: due during the set-up, the other server's own work could send it before the cut.
  const due = () => sql(`update school_digest_settings set next_run_at = now() - interval '5 minutes' where school_id = '${u("sA")}'`);
  await digest({ setup: digestSetup("null"), act: (s) => { due(); return s.jobs(); }, again: null, ownServer: true, check: () => digestLeft() || "no digest at all this week" });
});

process.exit(ctx.finish() ? 1 : 0);
