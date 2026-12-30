// A time zone per school (school-time-zone.sql, lib/schoolDay.ts): whatever a
// calendar day decides follows the day at the school. Both sides of midnight
// for Los Angeles, UTC and Tokyo and a change of the clocks, a school that
// hasn't chosen (exactly the UTC day, as before), the setting itself, and
// nothing told or charged twice when a school changes its zone.
//   node suites/school-day/run.mjs [filter]
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { makeCtx } from "../../realctx.mjs";
import { REPO } from "../../config.mjs";
import { gw } from "../../gateway.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const LA = "America/Los_Angeles", TOKYO = "Asia/Tokyo";
function seedObject() {
  const S = coreSeed();
  S.profiles.push(
    { id: "mm", role: "admin", school_id: "sB", first_name: "Max", last_name: "Multi", email: "mm@x.test" },
    { id: "pX", role: "parent", school_id: "sB", first_name: "Paz", last_name: "Elsewhere", email: "px@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Super", email: "super@x.test" },
    { id: "orph", role: "admin", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
  );
  S.school_memberships = S.profiles.filter((p) => p.school_id).map((p) => ({ user_id: p.id, school_id: p.school_id, role: p.role }));
  S.school_memberships.push({ user_id: "mm", school_id: "sA", role: "teacher" });
  S.programs = [{ id: "pA", school_id: "sA", name: "Nursing" }, { id: "pB", school_id: "sB", name: "Beta Program" }];
  return S;
}
const ctx = await makeCtx({
  name: "school-day", seedObject,
  afterSeed: () => ctx.sql(`delete from notifications; delete from notification_events; delete from tuition_reminders;
    update schools set time_zone = null, owner_id = null; update programs set start_date = null, end_date = null, closed_at = null, is_active = true, deleted_at = null`),
});
const { call, check, expect, ok, show, sql, A, emails, settle, allow500 } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
/** The overview is for people who run two schools. */
const runsBoth = () => sql(`insert into school_memberships (user_id, school_id, role) values ('${u("adminA")}', '${u("sB")}', 'admin') on conflict do nothing`);
const n = (q) => Number(one(q));
const zone = (z, school = "sA") => sql(`update schools set time_zone = ${z ? `'${z}'` : "null"} where id = '${u(school)}'`);
const zoneOf = (school) => one(`select coalesce(time_zone, '-') from schools where id = '${u(school)}'`);
const { invalidateSchoolCaches } = await import(process.env.APP_OUT || pathToFileURL(path.join(REPO, "tests/realstack/out/app.mjs")).href);
/** The server's clock says `iso` while fn runs. */
async function at(iso, fn) {
  const Real = Date, t = Real.parse(iso);
  if (!Number.isFinite(t)) throw new Error("bad time " + iso);
  invalidateSchoolCaches(); // balances are kept for a minute
  globalThis.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(t); } static now() { return t; } };
  try { return await fn(); } finally { globalThis.Date = Real; }
}
let seq = 0;
/** One charge of $100 due on a day. */
const owes = (due, student = "s1", school = "sA") => {
  const id = `55555555-5555-4555-8555-${String(++seq).padStart(12, "0")}`;
  sql(`insert into tuition_payments (id, school_id, student_id, amount_cents, currency, status, payment_method, installment_count, created_at) values ('${id}', '${u(school)}', '${u(student)}', 10000, 'usd', 'pending', 'installments', 1, '2027-01-01T12:00:00Z');
       insert into tuition_installments (payment_id, installment_number, amount_cents, status, due_date) values ('${id}', 1, 10000, 'pending', '${due}')`);
  return id;
};
const rowOf = async (who = "adminA", student = "s1") => {
  const r = ok(await call("GET", "/accounting/balances", who), "balances");
  return (r.rows ?? r.students ?? r.balances ?? []).find((x) => (x.studentId ?? x.id) === student || JSON.stringify(x).includes(`"${student}"`));
};
const overdue = async (iso, who = "adminA", student = "s1") => at(iso, async () => (await rowOf(who, student)).status === "overdue");
const cron = () => call("POST", "/internal/run-scheduled", null, {}, { "X-Cron-Secret": process.env.CRON_SECRET });
const told = (user, type) => n(`select count(*) from notifications where user_id = '${u(user)}' and type = '${type}'`);

// Due day, the last moment that is still that day, the first of the next.
const MIDNIGHTS = [
  [LA, "2027-03-05", "2027-03-06T07:59:00Z", "2027-03-06T08:00:00Z"],
  [LA, "2027-03-14", "2027-03-15T06:59:00Z", "2027-03-15T07:00:00Z"], // the clocks went forward that morning
  [LA, "2027-11-07", "2027-11-08T07:59:00Z", "2027-11-08T08:00:00Z"], // and back
  ["UTC", "2027-03-05", "2027-03-05T23:59:00Z", "2027-03-06T00:00:00Z"],
  [null, "2027-03-05", "2027-03-05T23:59:00Z", "2027-03-06T00:00:00Z"],
  [TOKYO, "2027-03-05", "2027-03-05T14:59:00Z", "2027-03-05T15:00:00Z"],
];

await check("overdue: a payment is overdue from the first minute of the next day at the school, not before, on both sides of midnight and across a change of the clocks", async () => {
  for (const [z, due, last, next] of MIDNIGHTS) {
    sql(`delete from tuition_installments; delete from tuition_payments`);
    zone(z); owes(due);
    expect((await overdue(last)) === false, `${z} due ${due}: overdue at ${last}`);
    expect((await overdue(next)) === true, `${z} due ${due}: not overdue at ${next}`);
  }
});

await check("overdue: each school by its own day, in the same minute; the statement, the student, the parent, the list of plans, the export and the platform's figures all agree", async () => {
  zone(LA); zone(TOKYO, "sB");
  owes("2027-03-05"); owes("2027-03-05", "sB1", "sB");
  for (const [iso, a, b] of [["2027-03-05T14:00:00Z", false, false], ["2027-03-05T20:00:00Z", false, true], ["2027-03-06T07:00:00Z", false, true], ["2027-03-06T09:00:00Z", true, true]]) {
    expect((await overdue(iso)) === a, `Alpha at ${iso}`);
    expect((await overdue(iso, "adminB", "sB1")) === b, `Beta at ${iso}`);
    await at(iso, async () => {
      for (const [who, p] of [["adminA", "/accounting/students/s1/statement"], ["s1", "/tuition/me/statement"], ["p1", "/tuition/students/s1/statement"]]) {
        const st = ok(await call("GET", p, who), p).statement;
        expect((st.totals[0].overdueCents > 0) === a, `${who} ${p} at ${iso}: ${st.totals[0].overdueCents}`);
      }
      const csv = (await call("GET", "/accounting/export/balances", "adminA")).text;
      expect(/Overdue/.test(csv.split("\n").slice(1).join("\n")) === a, `export at ${iso}`);
      const plat = ok(await call("GET", "/super-admin/analytics/schools", "super"), "platform figures").perSchool;
      const late = (name) => plat.find((x) => x.name === name).tuition.some((t) => t.overdueCents > 0);
      expect(late("Alpha") === a && late("Beta") === b, `platform at ${iso}: ${late("Alpha")} / ${late("Beta")}`);
    });
  }
  expect((await call("GET", "/tuition/students/s1/statement", "pX")).status >= 400, "a parent without a child here read the statement");
});

await check("reminders of what is owed: 'overdue' only once the day is over at the school; a changed zone doesn't send a second one", async () => {
  zone(LA); owes("2027-03-05");
  const send = () => call("POST", "/accounting/reminders/send", "adminA", { studentIds: ["s1"], notifyParents: true });
  await at("2027-03-06T02:00:00Z", async () => { ok(await send(), "send"); await settle(400); });
  const before = one(`select overdue_cents from tuition_reminders limit 1`);
  expect(before === "0", "reminded as overdue in the evening of the day itself: " + before);
  const first = told("s1", "tuition_reminder") + n(`select count(*) from tuition_reminders`);
  zone(TOKYO);
  await at("2027-03-06T03:00:00Z", async () => { await send(); await settle(400); });
  expect(told("s1", "tuition_reminder") + n(`select count(*) from tuition_reminders`) === first, "a second reminder after the zone changed");
});

await check("payments: dated the day at the school unless said otherwise; no later day is taken; without a time zone as before", async () => {
  owes("2027-03-05");
  const pay = (extra = {}) => call("POST", "/accounting/students/s1/ledger", "adminA", { kind: "payment", amountCents: 100, method: "cash", ...extra });
  const last = () => one(`select paid_on from tuition_ledger_entries order by recorded_at desc, id desc limit 1`);
  for (const [z, iso, day] of [[LA, "2027-03-06T07:59:00Z", "2027-03-05"], [LA, "2027-03-06T08:00:00Z", "2027-03-06"], [TOKYO, "2027-03-05T15:00:00Z", "2027-03-06"], [null, "2027-03-06T00:00:00Z", "2027-03-06"]]) {
    zone(z); sql(`delete from tuition_ledger_entries`);
    ok(await at(iso, () => pay()), `${z} ${iso}`);
    expect(last() === day, `${z} at ${iso}: dated ${last()}`);
  }
  zone(LA);
  const r = await at("2027-03-06T07:59:00Z", () => pay({ paidOn: "2027-03-06" }));
  expect(r.status === 400, "tomorrow at the school: " + show(r));
  zone(null);
  ok(await at("2027-03-05T13:00:00Z", () => pay({ paidOn: "2027-03-06" })), "no zone: today in Auckland");
});

await check("income and expenses: a period runs from the school's first midnight to its last, also when the clocks change; an expense without a date is today's at the school; 'this month' too", async () => {
  // The night the clocks go forward: LA's 14 March is 23 hours, 08:00Z to 07:00Z.
  const fee = (iso) => sql(`insert into student_applications (school_id, applicant_first_name, applicant_last_name, applicant_email, email_verified_at, status, fee_status, fee_amount_cents, fee_currency, fee_paid_at) values ('${u("sA")}', 'Fee', 'Payer', 'fee${++seq}@x.test', now(), 'submitted', 'paid', 100, 'usd', '${iso}')`);
  for (const iso of ["2027-03-14T07:59:00Z", "2027-03-14T08:00:00Z", "2027-03-15T06:59:00Z", "2027-03-15T07:00:00Z"]) fee(iso);
  const fees = async () => ok(await call("GET", "/accounting/summary?from=2027-03-14&to=2027-03-14", "adminA"), "summary").currencies.find((c) => c.currency === "usd")?.applicationFeesCents ?? 0;
  zone(null); expect((await fees()) === 200, "UTC day " + (await fees()));
  zone(LA); expect((await fees()) === 200, "LA day " + (await fees()));
  sql(`delete from student_applications where fee_paid_at in ('2027-03-14T08:00:00Z', '2027-03-15T06:59:00Z')`);
  expect((await fees()) === 0, "the minutes outside the LA day were counted");
  zone(null); expect((await fees()) === 100, "UTC again " + (await fees()));
  zone(LA);
  ok(await at("2027-04-01T05:00:00Z", () => call("POST", "/accounting/expenses", "adminA", { category: "other", description: "Pens", amountCents: 500 })), "expense");
  expect(one(`select expense_date from expenses order by created_at desc limit 1`) === "2027-03-31", "expense dated " + one(`select expense_date from expenses order by created_at desc limit 1`));
  sql(`update course_enrollments set enrolled_at = '2027-01-01T00:00:00Z'; update course_enrollments set enrolled_at = '2027-04-01T05:00:00Z' where course_id = '${u("cA")}' and student_id = '${u("s2")}'`);
  runsBoth();
  const mine = async (iso) => at(iso, async () => ok(await call("GET", "/me/schools/overview", "adminA"), "overview").schools.find((s) => s.schoolId === "sA" || s.name === "Alpha").newEnrolmentsThisMonth);
  expect((await mine("2027-04-01T06:00:00Z")) === 1, "still March in LA: that enrolment is this month's");
  expect((await mine("2027-04-02T06:00:00Z")) === 0, "April in LA: it was March's");
});

await check("an application fee confirmed as received on a day counts on that day, also where noon in UTC is already tomorrow (Auckland)", async () => {
  for (const z of ["Pacific/Auckland", LA, null]) {
    zone(z); sql(`delete from manual_payment_reports; delete from student_applications`);
    const app = one(`insert into student_applications (school_id, applicant_id, status, kind, fee_status, fee_amount_cents, fee_currency) values ('${u("sA")}', '${u("s3")}', 'submitted', 'application', 'awaiting_payment', 2500, 'usd') returning id`).split("\n")[0];
    const rep = one(`insert into manual_payment_reports (school_id, payer_id, student_id, purpose, application_id, amount_cents, currency, status, memo_code, created_at) values ('${u("sA")}', '${u("s3")}', '${u("s3")}', 'application_fee', '${app}', 2500, 'usd', 'pending', 'SQ-DAY${++seq}', '2027-01-05T03:00:00Z') returning id`).split("\n")[0];
    ok(await at("2027-01-06T03:00:00Z", () => call("POST", `/accounting/zelle/reports/${rep}/confirm`, "adminA", { receivedOn: "2027-01-05" })), `${z}: confirm`);
    const day = (d) => call("GET", `/accounting/summary?from=${d}&to=${d}`, "adminA").then((r) => ok(r, "summary").currencies.find((c) => c.currency === "usd")?.applicationFeesCents ?? 0);
    expect((await day("2027-01-05")) === 2500 && (await day("2027-01-06")) === 0, `${z}: kept as ${one(`select fee_paid_at from student_applications`)}`);
  }
});

await check("a finished program: admins are told once the day is over at the school, not before; once, also when the zone changes; without a zone from noon UTC the day after", async () => {
  const end = (d) => sql(`delete from notifications; delete from notification_events; update programs set start_date = '2027-01-01', end_date = '${d}' where id = '${u("pA")}'`);
  const run = (iso) => at(iso, async () => { ok(await cron(), "run"); await settle(300); });
  // Other days each time: the server remembers what it has sent.
  for (const [z, day, last, next] of [[LA, "2027-03-05", "2027-03-06T07:59:00Z", "2027-03-06T08:01:00Z"], [TOKYO, "2027-03-08", "2027-03-08T14:59:00Z", "2027-03-08T15:01:00Z"], [null, "2027-03-11", "2027-03-12T11:59:00Z", "2027-03-12T12:01:00Z"]]) {
    zone(z); end(day);
    await run(last); expect(told("adminA", "program_finished") === 0, `${z}: told at ${last}`);
    await run(next); expect(told("adminA", "program_finished") === 1, `${z}: told ${told("adminA", "program_finished")} times at ${next}`);
    for (const other of [TOKYO, LA, null]) { zone(other); await run(new Date(Date.parse(next) + 60_000).toISOString()); }
    expect(told("adminA", "program_finished") === 1, `${z}: told again after the zone changed`);
  }
});

await check("the hourly database check counts a finished program by the same day as the server", async () => {
  // The database's clock can't be set: of these two zones one always has another day than UTC.
  const due = () => n(`select public.scheduled_work_due()`);
  const pick = (i) => { const id = `66666666-6666-4666-8666-00000000000${i}`; sql(`update programs set start_date = null, end_date = null; insert into programs (id, school_id, name) values ('${id}', '${u("sA")}', 'Program ${i}') on conflict (id) do nothing`); return id; };
  for (const [i, z] of ["Pacific/Kiritimati", "Etc/GMT+12", LA, TOKYO].entries()) {
    const id = pick(i);
    const today = one(`select (now() at time zone '${z}')::date`);
    zone(z);
    sql(`update programs set start_date = '2026-01-01', end_date = '${today}' where id = '${id}'`);
    expect(due() === 0, `${z}: due on its last day`);
    sql(`update programs set end_date = '${today}'::date - 1 where id = '${id}'`);
    expect(due() === 1, `${z}: not due the day after`);
    ok(await cron(), "run"); await settle(300);
    expect(told("adminA", "program_finished") === 1 && due() === 0, `${z}: told ${told("adminA", "program_finished")}, still due ${due()}`);
    sql(`delete from notifications; delete from notification_events`);
  }
  zone("Mars/Olympus"); expect(due() >= 0, "a name the database doesn't know broke the hourly check");
});

await check("the books kept for a deleted school carry the day at the school", async () => {
  sql(`insert into student_applications (school_id, applicant_first_name, applicant_last_name, applicant_email, email_verified_at, status, fee_status, fee_amount_cents, fee_currency, fee_paid_at) values ('${u("sA")}', 'Fee', 'Payer', 'fee@x.test', now(), 'submitted', 'paid', 100, 'usd', '2027-03-06T05:00:00Z')`);
  const books = () => one(`select string_agg(b."row"::text, ' ') from public.sq_school_books('${u("sA")}') b`);
  zone(null); const utc = books(); expect(utc.includes("2027-03-06"), "UTC: " + utc.slice(0, 300));
  zone(LA); const la = books(); expect(la.includes("2027-03-05") && !la.includes("2027-03-06"), "LA: " + la.slice(0, 300));
});

await check("a course without a time zone of its own uses the school's; one with its own keeps it", async () => {
  const tz = async () => ok(await call("GET", "/courses/cA/attendance/summary", "tA"), "roll").course.timezone;
  sql(`update courses set meeting_timezone = null`);
  expect((await tz()) === "UTC", "no zone at all: " + (await tz()));
  zone(LA); expect((await tz()) === LA, "the school's: " + (await tz()));
  sql(`update courses set meeting_timezone = 'Europe/Paris' where id = '${u("cA")}'`);
  expect((await tz()) === "Europe/Paris", "its own: " + (await tz()));
});

await check("the setting: the school's admin saves a zone from the list; nonsense is refused; empty goes back to UTC days; the profile carries it to every page", async () => {
  const save = (timeZone, who = "adminA", school = "sA") => call("PATCH", `/schools/${school}`, who, { timeZone });
  const r = ok(await save("america/los_angeles"), "save");
  expect(r.timeZone === LA && zoneOf("sA") === LA && zoneOf("sB") === "-", `saved ${r.timeZone} / ${zoneOf("sA")} / ${zoneOf("sB")}`);
  for (const who of ["adminA", "s1", "p1"]) { const me = ok(await call("GET", "/auth/me", who), "me"); expect(me.schoolTimeZone === LA, `${who}: ${me.schoolTimeZone}`); }
  expect((ok(await call("GET", "/auth/me", "adminB"), "me").schoolTimeZone ?? null) === null, "the other school's");
  for (const bad of ["Mars/Olympus", "+05:00", "'; drop table schools; --", "x".repeat(5000), 5, 0, false, true, {}, [LA], ["x"]]) {
    const x = await save(bad);
    expect(x.status === 400 && x.json.code === "time_zone_unknown" && zoneOf("sA") === LA, `${JSON.stringify(bad)?.slice(0, 40)}: ${show(x)}`);
  }
  ok(await call("PATCH", "/schools/sA", "adminA", { name: "Alpha" }), "another field"); expect(zoneOf("sA") === LA, "lost when another field was saved");
  for (const empty of ["", null]) { zone(LA); ok(await save(empty), "clear"); expect(zoneOf("sA") === "-", "not cleared by " + JSON.stringify(empty)); }
});

await check("the setting: teachers, students, parents, another school's admin, an admin elsewhere who teaches here, a supervisor and an account without a school can't change it", async () => {
  for (const who of ["tA", "s1", "p1", "adminB", "mm", "pX", "sup", "orph", null]) {
    const r = await call("PATCH", "/schools/sA", who, { timeZone: TOKYO });
    expect([401, 403, 404].includes(r.status) && zoneOf("sA") === "-", `${who}: ${show(r)}`);
  }
  ok(await call("PATCH", "/schools/sB", "mm", { timeZone: TOKYO }), "mm at Beta");
  expect(zoneOf("sB") === TOKYO && zoneOf("sA") === "-", "the wrong school");
});

await check("before school-time-zone.sql is run everything works as it did, and the setting says why it can't be saved", async () => {
  owes("2027-03-05"); runsBoth();
  sql(`alter table schools rename column time_zone to time_zone_off; notify pgrst, 'reload schema'`);
  try {
    await settle(1500);
    expect(!(await overdue("2027-03-05T23:59:00Z")) && (await overdue("2027-03-06T00:00:00Z")), "overdue by the UTC day");
    const me = ok(await call("GET", "/auth/me", "adminA"), "me"); expect((me.schoolTimeZone ?? null) === null, "me");
    const s = ok(await call("GET", "/schools/my", "adminA"), "school"); expect(!("timeZone" in s), "offered before it can be saved");
    for (const p of ["/accounting/summary?from=2027-03-01&to=2027-03-31", "/me/schools/overview", "/courses/cA/attendance/summary", "/parent-digest/settings"]) ok(await call("GET", p, "adminA"), p);
    const r = await call("PATCH", "/schools/sA", "adminA", { timeZone: LA });
    expect(r.status === 503 && r.json.code === "migration_missing", show(r));
    ok(await call("PATCH", "/schools/sA", "adminA", { country: "Ghana" }), "another field");
    ok(await cron(), "scheduled work"); expect(n(`select public.scheduled_work_due()`) >= 0, "hourly check");
  } finally { sql(`alter table schools rename column time_zone_off to time_zone; notify pgrst, 'reload schema'`); await settle(1500); }
});

await check("the database can't say which zone: nothing is written, nobody is told, and no day is guessed", async () => {
  allow500();
  zone(LA); owes("2027-03-05");
  sql(`update programs set start_date = '2027-01-01', end_date = '2027-03-05' where id = '${u("pA")}'`);
  gw.failRest = (m, p) => /\/schools\?/.test(p) && /time_zone/.test(p);
  try {
    await at("2027-03-06T02:00:00Z", async () => {
      expect((await call("GET", "/accounting/balances", "adminA")).status >= 500, "balances with a guessed day");
      expect((await call("POST", "/accounting/students/s1/ledger", "adminA", { kind: "payment", amountCents: 100, method: "cash" })).status >= 500, "payment with a guessed day");
      await call("POST", "/accounting/reminders/send", "adminA", { studentIds: ["s1"] });
      await cron(); await settle(300);
    });
  } finally { gw.failRest = null; }
  expect(n(`select count(*) from tuition_ledger_entries`) === 0, "a payment was written");
  expect(told("adminA", "program_finished") === 0 && n(`select count(*) from tuition_reminders`) === 0, "somebody was told");
  await at("2027-03-06T08:30:00Z", async () => { ok(await cron(), "run"); await settle(300); });
  expect(told("adminA", "program_finished") === 1, "once it answers: " + told("adminA", "program_finished"));
});

await check("the web app's day (src/lib/schoolDay.ts) is the server's", async () => {
  const root = path.join(REPO, "artifacts/api-server");
  const { build } = createRequire(path.join(root, "package.json"))("esbuild");
  const out = path.join(REPO, "tests/realstack/out/web-schoolDay.mjs");
  await build({ entryPoints: [path.join(REPO, "artifacts/solomonquest/src/lib/schoolDay.ts")], bundle: true, format: "esm", outfile: out, logLevel: "warning",
    plugins: [{ name: "i18n", setup(b) { b.onResolve({ filter: /^@\/i18n$/ }, () => ({ path: "i18n", namespace: "s" })); b.onLoad({ filter: /.*/, namespace: "s" }, () => ({ contents: `export const bcp47 = () => "en"` })); } }] });
  const web = await import(pathToFileURL(out).href);
  for (const [z, due, last, next] of MIDNIGHTS.filter((m) => m[0])) {
    web.setSchoolZone(z);
    expect(web.schoolToday(new Date(last)) === due && web.schoolToday(new Date(next)) > due, `${z}: ${web.schoolToday(new Date(last))} / ${web.schoolToday(new Date(next))}`);
  }
  web.setSchoolZone(null);
  const d = new Date(2027, 2, 5, 23, 30);
  expect(web.schoolToday(d) === "2027-03-05", "no zone: the device's day " + web.schoolToday(d));
  expect(web.monthStart("2027-03-31", 11) === "2026-04-01" && web.allTimeZones("Mars/X")[0] === "Mars/X", "helpers");
  // Nothing on the web works "today" out for itself again.
  const files = fs.readdirSync(path.join(REPO, "artifacts/solomonquest/src"), { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !/schoolDay\.ts$|AdminActivity\.tsx$/.test(f)); // activity is written down per UTC day
  const own = files.filter((f) => /new Date\(\)\.toISOString\(\)\.slice\(0, ?10\)|todayLocal/.test(fs.readFileSync(path.join(REPO, "artifacts/solomonquest/src", f), "utf8")));
  expect(own.length === 0, "work out today by themselves: " + own.join(", "));
});

await check("the same function has the same text in every SQL file that defines it", async () => {
  const text = (file, name) => { const s = fs.readFileSync(path.join(REPO, file), "utf8"), i = s.indexOf(`create or replace function public.${name}(`); expect(i >= 0, `${name} not in ${file}`); return s.slice(i, s.indexOf("$$;", i)); };
  for (const [name, files] of [["sq_school_zone", ["scheduled-work.sql", "assignment-start-dates.sql", "school-money-records.sql"]], ["scheduled_work_due", ["scheduled-work.sql", "assignment-start-dates.sql"]], ["sq_school_books", ["school-money-records.sql"]]])
    for (const f of files) expect(text(f, name) === text("school-time-zone.sql", name), `${name} differs in ${f}`);
});

process.exit(ctx.finish() ? 1 : 0);
