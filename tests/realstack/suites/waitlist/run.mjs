// "Tell me when applications open" and opening them at a time chosen ahead
// (application-waitlist.sql, lib/applicationWaitlist.ts, lib/scheduledOpenings.ts):
// who may join, what they are told, each person written to exactly once
// whichever way applications open, two servers, a mail server that is away,
// the school's own words, who may read the list, and the awkward accounts.
//   node suites/waitlist/run.mjs [filter]
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeCtx } from "../../realctx.mjs";
import { gw } from "../../gateway.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
function seedObject() {
  const S = coreSeed();
  S.schools[0].applications_open = false; S.schools[1].applications_open = false;
  S.profiles.push(
    { id: "mm", role: "admin", school_id: "sB", first_name: "Max", last_name: "Multi", email: "mm@x.test" },
    { id: "pX", role: "parent", school_id: "sB", first_name: "Paz", last_name: "Elsewhere", email: "px@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Super", email: "super@x.test" },
    { id: "orph", role: "admin", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
  );
  S.school_memberships = S.profiles.filter((p) => p.school_id).map((p) => ({ user_id: p.id, school_id: p.school_id, role: p.role }));
  S.school_memberships.push({ user_id: "mm", school_id: "sA", role: "teacher" });
  S.programs = [
    { id: "pOpen", school_id: "sA", name: "Nursing" }, { id: "pShut", school_id: "sA", name: "Bible School", is_active: false },
    { id: "pOld", school_id: "sA", name: "Retired Program", is_active: false }, { id: "pB", school_id: "sB", name: "Beta Program", is_active: false },
  ];
  return S;
}
const ctx = await makeCtx({
  name: "waitlist", seedObject,
  afterSeed: () => ctx.sql(`delete from application_waitlist; delete from notifications; delete from notification_events; delete from school_admission_settings;
    update schools set applications_open_at = null; update programs set opens_at = null, start_date = null, end_date = null;
    update programs set start_date = current_date + 60, end_date = current_date + 200 where id = '${ctx.A.toU.get("pShut")}';
    update programs set start_date = current_date - 400, end_date = current_date - 100 where id = '${ctx.A.toU.get("pOld")}'`),
});
const { call, check, expect, ok, show, sql, A, emails, settle, base } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const n = (q) => Number(one(q));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const join = (over = {}, who = null, school = "sA") => call("POST", `/schools/${school}/waitlist`, who, { name: "Wanda Waiting", email: "wanda@wait.test", locale: "en", ...over });
const openSchool = (open, who = "adminA", school = "sA") => call("PATCH", `/schools/${school}`, who, { applicationsOpen: open });
const run = () => fetch(`${base}/internal/run-scheduled`, { method: "POST", headers: { "x-cron-secret": process.env.CRON_SECRET } }).then((r) => r.json());
const mails = (to) => emails.filter((m) => to ? m.to === to : /@wait\.test$/.test(String(m.to)));
/** Everything sent in the background has gone. */
const quiet = async () => { await settle?.(); for (let i = 0, last = -1; i < 40; i++) { await sleep(100); if (emails.length === last && i > 4) return; last = emails.length; } };
const waiting = () => n(`select count(*) from application_waitlist where notified_at is null`);

await check("joining: while closed anyone can; the same answer a second time, one row; name and address cleaned", async () => {
  const r = ok(await join({ name: "  Wanda   Waiting ", email: " Wanda@Wait.TEST " }), "join", 201);
  expect(JSON.stringify(r) === '{"joined":true}', JSON.stringify(r));
  const again = ok(await join({ name: "Somebody Else" }), "again", 201);
  expect(JSON.stringify(again) === JSON.stringify(r), "a second answer tells who is on the list");
  expect(one(`select name || '|' || email || '|' || (requester_hash is not null) from application_waitlist`) === "Wanda Waiting|wanda@wait.test|true", one(`select row_to_json(w) from application_waitlist w`));
  ok(await join({ programId: "pShut" }), "and a program", 201);
  ok(await join({ programId: "pOpen" }), "an open program of a closed school", 201);
  expect(waiting() === 3 && mails().length === 0, "rows " + waiting());
  const many = await Promise.all(Array.from({ length: 12 }, () => join({ email: "twelve@wait.test" })));
  expect(many.every((x) => x.status === 201) && n(`select count(*) from application_waitlist where email = 'twelve@wait.test'`) === 1, "twelve clicks: " + many.map((x) => x.status));
});

await check("joining: nonsense, another school's or a deleted program, a suspended or archived school, and one that is open are refused", async () => {
  for (const [over, code] of [[{ name: "" }, "name_required"], [{ name: 7 }, "name_required"], [{ name: "x".repeat(101) }, "name_required"], [{ name: "Win at https://evil.test" }, "name_required"], [{ name: "www.evil.test" }, "name_required"], [{ email: "nope" }, "email_invalid"], [{ email: ["a@b.c"] }, "email_invalid"], [{ email: "a@b.c\r\nBcc: x@y.z" }, "email_invalid"]]) {
    const r = await join(over); expect(r.status === 400 && r.json.code === code, `${JSON.stringify(over)}: ${show(r)}`);
  }
  for (const programId of ["pB", "11111111-1111-4111-8111-111111111111", "x", {}, 5]) { const r = await join({ programId }); expect(r.status === 404, `${JSON.stringify(programId)}: ${show(r)}`); }
  sql(`update programs set deleted_at = now() where id = '${u("pShut")}'`);
  expect((await join({ programId: "pShut" })).status === 404, "a deleted program");
  for (const id of ["nope", "11111111-1111-4111-8111-111111111111"]) expect((await join({}, null, id)).status === 404, "school " + id);
  sql(`update schools set applications_open = true where id = '${u("sA")}'`);
  const open = await join(); expect(open.status === 409 && open.json.code === "applications_are_open", show(open));
  expect((await join({ programId: "pOpen" })).status === 409, "open program, open school");
  ok(await join({ programId: "pOld" }), "a closed program of an open school", 201);
  sql(`update schools set is_active = false where id = '${u("sA")}'`);
  expect((await join({ programId: "pOld", email: "b@wait.test" })).status === 403, "suspended");
  sql(`update schools set is_active = true, deleted_at = now() where id = '${u("sA")}'`);
  expect((await join({ programId: "pOld", email: "b@wait.test" })).status === 404, "archived");
  sql(`update schools set deleted_at = null where id = '${u("sA")}'`);
  expect(waiting() === 1, "rows " + waiting());
});

await check("joining: one connection can add 60 people a day, not more", async () => {
  ok(await join(), "first", 201);
  sql(`insert into application_waitlist (school_id, name, email, requester_hash) select '${u("sB")}', 'Bot', 'bot' || g || '@wait.test', (select requester_hash from application_waitlist limit 1) from generate_series(1, 59) g`);
  const r = await join({ email: "late@wait.test" });
  expect(r.status === 429 && r.json.code === "too_many", show(r));
  sql(`update application_waitlist set created_at = now() - interval '25 hours'`);
  ok(await join({ email: "late@wait.test" }), "the next day", 201);
});

await check("opening the school by hand: each person gets one e-mail, with the right link, and never again", async () => {
  await join(); await join({ email: "nora@wait.test", name: "Nora <b>Nurse</b>", programId: "pOpen", locale: "fr" });
  await join({ email: "both@wait.test", name: "Bo", programId: "pOpen" }); await join({ email: "both@wait.test", name: "Bo" });
  await join({ email: "bible@wait.test", name: "Bee", programId: "pShut" });
  await join({ email: "beta@wait.test" }, null, "sB");
  ok(await openSchool(true), "open"); await quiet();
  expect(mails().length === 3, "e-mails: " + mails().map((m) => m.to));
  const w = mails("wanda@wait.test")[0], f = mails("nora@wait.test")[0];
  expect(/now open at Alpha/i.test(w.subject) && w.html.includes('/alpha/apply"') && w.text.includes("/alpha/apply") && w.html.includes("Wanda Waiting"), w.subject + w.text);
  expect(f.subject === "Les candidatures sont ouvertes : Nursing" && f.html.includes(`/alpha/apply?program=${u("pOpen")}`), f.subject);
  expect(f.html.includes("&lt;b&gt;Nurse") && !f.html.includes("<b>Nurse"), "a name is text, not HTML");
  expect(mails("both@wait.test").length === 1, "someone on two lists");
  expect(waiting() === 2, "Bible School (closed) and Beta keep waiting: " + waiting());
  expect(one(`select notified_at > created_at from application_waitlist where email = 'wanda@wait.test'`) === "t", "when they were told");
  // Closed and opened again, and the scheduled run: nobody twice.
  ok(await openSchool(false), "close"); ok(await openSchool(true), "again"); await run(); await quiet();
  expect(mails().length === 3, "again: " + mails().length);
  // The program they waited for opens: now they hear.
  ok(await call("PATCH", "/programs/pShut", "adminA", { isActive: true }), "program"); await quiet();
  expect(mails("bible@wait.test").length === 1 && mails("bible@wait.test")[0].html.includes(`program=${u("pShut")}`), "Bible School");
  // Closed again, they may ask again, and are told again.
  ok(await openSchool(false), "close"); ok(await join(), "ask again", 201); ok(await openSchool(true), "open"); await quiet();
  expect(mails("wanda@wait.test").length === 2 && mails("beta@wait.test").length === 0, "a second request is a second message");
});

await check("a program opens while the school is closed: nobody is told until they can apply", async () => {
  await join({ programId: "pShut" });
  ok(await call("PATCH", "/programs/pShut", "adminA", { isActive: true }), "program"); await run(); await quiet();
  expect(mails().length === 0 && waiting() === 1, "told too early");
  ok(await openSchool(true), "school"); await quiet();
  expect(mails().length === 1, "told");
});

await check("suspended, archived and deleted: nobody is told of what they can't apply to; back again, they are", async () => {
  await join(); await join({ programId: "pShut", email: "bible@wait.test" });
  sql(`update schools set applications_open = true, is_active = false where id = '${u("sA")}'; update programs set is_active = true, deleted_at = now() where id = '${u("pShut")}'`);
  await run(); await quiet(); expect(mails().length === 0, "suspended");
  sql(`update schools set is_active = true, deleted_at = now() where id = '${u("sA")}'`);
  await run(); await quiet(); expect(mails().length === 0, "archived");
  sql(`update schools set deleted_at = null where id = '${u("sA")}'`);
  const r = await run(); await quiet();
  expect(r.waitlistTold === 1 && mails("wanda@wait.test").length === 1 && mails("bible@wait.test").length === 0, JSON.stringify(r));
  ok(await call("POST", "/programs/pShut/restore", "adminA"), "restore"); await quiet();
  expect(mails("bible@wait.test").length === 1, "a restored program");
});

await check("two servers, many openings at once: 60 people, 60 e-mails", async () => {
  sql(`insert into application_waitlist (school_id, name, email) select '${u("sA")}', 'P' || g, 'p' || g || '@wait.test' from generate_series(1, 60) g; insert into application_waitlist (school_id, program_id, name, email) select '${u("sA")}', '${u("pOpen")}', 'P' || g, 'p' || g || '@wait.test' from generate_series(1, 60) g`);
  const mod2 = await import(pathToFileURL(process.env.APP_OUT || path.join(HERE, "../../out/app.mjs")).href + "?instance=waitlist2");
  const s2 = mod2.app.listen(0);
  try {
    const cron = (b) => fetch(`${b}/internal/run-scheduled`, { method: "POST", headers: { "x-cron-secret": process.env.CRON_SECRET } });
    await Promise.all([openSchool(true), openSchool(true), cron(base), cron(`http://127.0.0.1:${s2.address().port}/api`)]);
    await run(); await quiet();
  } finally { s2.close(); }
  const to = mails().map((m) => m.to);
  expect(to.length === 60 && new Set(to).size === 60, `${to.length} e-mails to ${new Set(to).size} people`);
  expect(waiting() === 0, "waiting " + waiting());
});

await check("before opening, the school is told how many people will be mailed: not those waiting for a program that stays closed or is deleted, nor those given up on", async () => {
  const add = (email, program = null, attempts = 0) => sql(`insert into application_waitlist (school_id, program_id, name, email, attempts) values ('${u("sA")}', ${program ? `'${u(program)}'` : "null"}, 'P', '${email}', ${attempts})`);
  sql(`update programs set deleted_at = now() where id = '${u("pOld")}'; update programs set is_active = true where id = '${u("pOld")}'`);
  add("bible@wait.test", "pShut"); add("old@wait.test", "pOld"); add("lost@wait.test", null, 12);
  const list = async () => ok(await call("GET", "/admissions/waitlist", "adminA"), "list");
  let l = await list(); expect(l.waiting === 4 - 1 && l.toTell === 0, `nobody: ${l.waiting} ${l.toTell}`);
  add("a@wait.test"); add("a@wait.test", "pOpen"); add("b@wait.test", "pOpen"); add("bible@wait.test", "pOpen");
  l = await list(); expect(l.toTell === 3, "said " + l.toTell);
  ok(await openSchool(true), "open"); await quiet();
  expect(mails().length === l.toTell, `${mails().length} e-mails, ${l.toTell} announced`);
});

await check("the mail server is away: nothing is lost or counted, and it goes out later; an address that is refused is tried again, then shown", async () => {
  await join(); globalThis.__mailDown = true;
  try { ok(await openSchool(true), "open"); await quiet(); } finally { globalThis.__mailDown = false; }
  expect(mails().length === 0 && one(`select attempts || '|' || (next_try_at > now()) || '|' || (notified_at is null) from application_waitlist`) === "0|true|true", one(`select row_to_json(w) from application_waitlist w`));
  await run(); await quiet(); expect(mails().length === 0, "not before its time");
  sql(`update application_waitlist set next_try_at = now() - interval '1 second'`);
  await run(); await quiet(); expect(mails().length === 1 && waiting() === 0, "later");
  sql(`update application_waitlist set notified_at = null, attempts = 12`);
  await run(); await quiet(); expect(mails().length === 1, "given up after twelve tries");
  const p = ok(await call("GET", "/admissions/waitlist", "adminA")).people[0];
  expect(p.failed === true && p.informedAt === null, JSON.stringify(p));
});

const inMs = (ms) => new Date(Date.now() + ms).toISOString();
await check("a chosen time, the school: saved, public, changed, cancelled; nonsense, the past and an open school are refused", async () => {
  const at = inMs(86_400_000);
  const set = (v, who = "adminA") => call("PATCH", "/schools/sA", who, { applicationsOpenAt: v });
  const saved = ok(await set(at), "save"); expect(Date.parse(saved.applicationsOpenAt) === Date.parse(at) && saved.applicationsOpen === false, JSON.stringify(saved.applicationsOpenAt));
  expect(Date.parse(ok(await call("GET", "/schools/slug/alpha", null)).applicationsOpenAt) === Date.parse(at), "visitors see it");
  for (const [v, code] of [["tomorrow", "opening_time_invalid"], [5, "opening_time_invalid"], [{}, "opening_time_invalid"], ["2027-02-30T09:00:00Z", "opening_time_invalid"], ["2027-02-10T09:00", "opening_time_invalid"], [inMs(-60_000), "opening_time_past"], [inMs(3 * 365 * 86_400_000), "opening_time_far"]]) {
    const r = await set(v); expect(r.status === 400 && r.json.code === code, `${JSON.stringify(v)}: ${show(r)}`);
  }
  for (const who of ["tA", "s1", "p1", "adminB", "mm", "pX", "sup", "orph", null]) expect((await set(inMs(3_600_000), who)).status >= 401, `${who} set it`);
  expect(Date.parse(one(`select to_char(applications_open_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from schools where id = '${u("sA")}'`)) === Date.parse(at), "unchanged by them");
  ok(await openSchool(true), "opened earlier by hand");
  expect(one(`select applications_open_at is null from schools where id = '${u("sA")}'`) === "t", "the date is over");
  const busy = await set(at); expect(busy.status === 409 && busy.json.code === "opening_while_open", show(busy));
  const both = ok(await call("PATCH", "/schools/sA", "adminA", { applicationsOpen: false, applicationsOpenAt: at }), "close now, open then"); expect(!both.applicationsOpen && both.applicationsOpenAt, "both");
  expect(ok(await set(null), "cancel").applicationsOpenAt === null, "cancelled");
});

await check("the time comes: the first visitor finds it open (nobody has to press anything), the list and the admins are told once", async () => {
  await join(); await join({ programId: "pShut", email: "bible@wait.test" });
  ok(await call("PATCH", "/schools/sA", "adminA", { applicationsOpenAt: inMs(1500) }), "school");
  ok(await call("PATCH", "/programs/pShut", "adminA", { opensAt: inMs(1500) }), "program");
  expect(ok(await call("GET", "/schools/slug/alpha", null)).applicationsOpen === false, "not yet");
  await sleep(1700);
  const seen = await Promise.all(Array.from({ length: 8 }, () => call("GET", "/schools/slug/alpha", null)));
  expect(ok(seen[7]).applicationsOpen === true && seen[7].json.applicationsOpenAt === null, "the visitor on the minute: " + show(seen[7]).slice(0, 200));
  expect(ok(await call("GET", "/schools/sA/admissions/public", null)).programs.some((p) => p.name === "Bible School"), "the program");
  await run(); await run(); await quiet();
  expect(mails("wanda@wait.test").length === 1 && mails("bible@wait.test").length === 1, "told: " + mails().map((m) => m.to));
  const notes = n(`select count(*) from notifications where type = 'applications_opened' and user_id = '${u("adminA")}'`);
  expect(notes === 2 && n(`select count(*) from notifications where type = 'applications_opened' and school_id <> '${u("sA")}'`) === 0, "admin notices " + notes);
});

await check("the time comes and nobody visits: the scheduled run opens it; a suspended school waits until it is back", async () => {
  sql(`update schools set applications_open_at = now() - interval '1 minute', is_active = false where id = '${u("sA")}'; update schools set applications_open_at = now() - interval '1 minute' where id = '${u("sB")}'`);
  const r = await run();
  expect(r.applicationsOpened === 1 && one(`select string_agg(slug || applications_open, ',' order by slug) from schools where id in ('${u("sA")}', '${u("sB")}')`) === "alphafalse,betatrue", JSON.stringify(r));
  sql(`update schools set is_active = true where id = '${u("sA")}'`);
  expect((await run()).applicationsOpened === 1, "back again");
});

await check("a chosen time, a program: made closed ahead of time, shown as opening soon, only by its own admins; opened by hand clears it", async () => {
  const dates = { startDate: "2027-09-01", endDate: "2028-06-10" }, at = inMs(7 * 86_400_000);
  const shut = ok(await call("POST", "/programs", "adminA", { name: "Theology", ...dates, isActive: false, opensAt: at }), "made", 201);
  expect(shut.isActive === false && Date.parse(shut.opensAt) === Date.parse(at), JSON.stringify(shut));
  expect((await call("POST", "/programs", "adminA", { name: "Open", ...dates, opensAt: at })).status === 409, "an open one with a time");
  expect((await call("POST", "/programs", "adminA", { name: "Odd", ...dates, isActive: "no" })).status === 400, "isActive as text");
  expect(ok(await call("POST", "/programs", "adminA", { name: "Plain", ...dates }), "as before", 201).isActive === true, "open unless said");
  const pub = ok(await call("GET", "/schools/sA/admissions/public", null));
  expect(pub.opening.map((p) => p.name).sort().join() === "Bible School,Theology", "opening soon: " + pub.opening.map((p) => p.name));
  expect(!pub.programs.some((p) => ["Theology", "Bible School", "Retired Program"].includes(p.name)), "closed ones aren't open");
  const linked = ok(await call("GET", `/schools/sA/admissions/public?program=${u("pOld")}`, null)).opening.map((p) => p.name);
  expect(linked.includes("Retired Program"), "someone with its link can ask for it");
  expect(!ok(await call("GET", `/schools/sA/admissions/public?program=${u("pB")}`, null)).opening.some((p) => p.name === "Beta Program"), "never another school's");
  for (const who of ["tA", "s1", "adminB", "mm", "sup", "orph", null]) expect((await call("PATCH", `/programs/${shut.id}`, who, { opensAt: null })).status >= 401, `${who} changed it`);
  ok(await call("PATCH", `/programs/${shut.id}`, "adminA", { name: "Theology I", isActive: false, opensAt: at }), "saved with the same time");
  const opened = ok(await call("PATCH", `/programs/${shut.id}`, "adminA", { isActive: true }), "by hand");
  expect(opened.isActive && opened.opensAt === null && one(`select opens_at is null from programs where id = '${shut.id}'`) === "t", "cleared");
});

await check("the list: the school's own admins only, with both times; removing one; never another school's", async () => {
  await join(); await join({ email: "bible@wait.test", programId: "pShut" }); await join({ email: "beta@wait.test", name: "Beta Secret" }, null, "sB");
  for (const who of ["tA", "s1", "p1", "mm", "pX", "sup", "orph", null]) for (const [m, p] of [["GET", "/admissions/waitlist"], ["GET", "/admissions/waitlist/text"], ["PUT", "/admissions/waitlist/text"], ["POST", "/admissions/waitlist/preview"], ["POST", "/admissions/waitlist/test-email"], ["DELETE", `/admissions/waitlist/${one(`select id from application_waitlist limit 1`)}`]]) {
    const r = await call(m, p, who, m === "GET" || m === "DELETE" ? undefined : {});
    if (who === "mm") { expect(!JSON.stringify(r.json).includes("wanda@wait.test"), `mm reads Alpha's list while in Beta: ${p}`); continue; }
    expect([400, 401, 403].includes(r.status), `${who} ${m} ${p}: ${show(r)}`);
  }
  expect(waiting() === 3, "nobody was removed by them: " + waiting());
  const l = ok(await call("GET", "/admissions/waitlist", "adminA"));
  expect(l.waiting === 2 && l.people.length === 2 && l.people.every((p) => p.joinedAt && p.informedAt === null) && l.people.find((p) => p.email === "bible@wait.test").programName === "Bible School", JSON.stringify(l));
  expect(!/Beta|requester|hash/i.test(JSON.stringify(l)), "too much in the answer");
  const mine = one(`select id from application_waitlist where email = 'wanda@wait.test'`), theirs = one(`select id from application_waitlist where email = 'beta@wait.test'`);
  expect((await call("DELETE", `/admissions/waitlist/${theirs}`, "adminA")).status === 404 && (await call("DELETE", "/admissions/waitlist/x", "adminA")).status === 404, "another school's");
  expect((await call("DELETE", `/admissions/waitlist/${mine}`, "adminA")).status === 204, "removed");
  ok(await openSchool(true), "open"); await quiet();
  expect(mails("wanda@wait.test").length === 0, "a removed person is not written to");
});

await check("the school's own words: on the page and in the e-mail; unchanged ones stay standard; HTML is text", async () => {
  const save = (b, who = "adminA") => call("PUT", "/admissions/waitlist/text", who, b);
  const std = ok(await call("GET", "/admissions/waitlist/text?locale=fr", "adminA"));
  expect(std.text.emailSubject === null && /candidatures/.test(std.standard.emailMessage), "standard in French");
  ok(await save({ emailSubject: std.standard.emailSubject, emailMessage: std.standard.emailMessage }), "saved unchanged");
  expect(n(`select count(*) from school_admission_settings where waitlist_email_subject is not null or waitlist_email_message is not null`) === 0, "the standard text was stored as the school's own");
  ok(await save({ title: "Come back soon", message: "Hello from {schoolName}", emailSubject: "Doors open, {name}!\nBcc: x", emailMessage: "Dear {name},\n<script>x</script> {programName} at {schoolName}" }), "own words");
  const pub = ok(await call("GET", "/schools/sA/admissions/public", null)).waitlist;
  expect(pub.title === "Come back soon" && pub.message === "Hello from {schoolName}" && Object.keys(pub).length === 2, JSON.stringify(pub));
  const pre = ok(await call("POST", "/admissions/waitlist/preview", "adminA", { emailMessage: "Only <i>here</i>" }));
  expect(pre.html.includes("Only &lt;i&gt;here") && !pre.html.includes("Doors open"), "preview shows what is typed");
  await join({ locale: "sw" }); ok(await openSchool(true), "open"); await quiet();
  const m = mails()[0];
  expect(m.subject === "Doors open, Wanda Waiting! Bcc: x" && m.html.includes("&lt;script&gt;") && !m.html.includes("<script>x") && m.html.includes("our programs") === false && m.html.includes("programu zetu at Alpha"), m.subject + m.text);
  for (const b of [{ title: "x".repeat(121) }, { emailMessage: "x".repeat(4001) }, { message: 5 }]) expect((await save(b)).status === 400, JSON.stringify(b).slice(0, 40));
  ok(await save({}), "cleared"); expect(ok(await call("GET", "/schools/sA/admissions/public", null)).waitlist.title === null, "standard again");
  emails.length = 0; ok(await call("POST", "/admissions/waitlist/test-email", "adminA", {}), "test"); expect(emails.length === 1 && emails[0].to === one(`select email from profiles where id = '${u("adminA")}'`), "to the admin only");
});

await check("privacy: an account deleted for good leaves the lists; old entries go; the browser's keys can't read or change it", async () => {
  const mail = one(`select email from profiles where id = '${u("s3")}'`);
  await join({ email: mail }); await join();
  sql(`begin; set local session_replication_role = origin; select public.purge_user('${u("s3")}'); commit;`);
  expect(n(`select count(*) from application_waitlist where email = lower('${mail}')`) === 0 && waiting() === 1, "still on the list");
  sql(`insert into application_waitlist (school_id, name, email, created_at, notified_at) values ('${u("sA")}', 'Old', 'old@wait.test', now() - interval '800 days', now() - interval '366 days'), ('${u("sA")}', 'Told', 'told@wait.test', now() - interval '800 days', now() - interval '300 days'), ('${u("sA")}', 'Tired', 'tired@wait.test', now() - interval '731 days', null); delete from scheduled_job_runs`);
  await run();
  expect(one(`select string_agg(email, ',' order by email) from application_waitlist`) === "told@wait.test,wanda@wait.test", one(`select string_agg(email, ',') from application_waitlist`));
  expect(one(`select has_table_privilege('anon', 'application_waitlist', 'select')::text || has_table_privilege('authenticated', 'application_waitlist', 'select')::text || has_function_privilege('authenticated', 'claim_application_waitlist(integer)', 'execute')::text`) === "falsefalsefalse", "open to the browser");
});

// ─── What a second pair of eyes found (2026-12-28) ─────────────────────────
const secondServer = async (tag, fn) => {
  const mod2 = await import(pathToFileURL(process.env.APP_OUT || path.join(HERE, "../../out/app.mjs")).href + "?instance=" + tag);
  const s2 = mod2.app.listen(0);
  try { await fn(`http://127.0.0.1:${s2.address().port}/api`); } finally { s2.close(); }
};
const alphaOpen = (b = base) => fetch(`${b}/schools/slug/alpha`).then((r) => r.json()).then((j) => j.applicationsOpen);

await check("a server that was asleep: the first visitor after the chosen time finds it open, though the date was chosen on another server", async () => {
  await secondServer("asleep", async (b2) => {
    expect((await alphaOpen(b2)) === false, "closed");
    ok(await call("PATCH", "/schools/sA", "adminA", { applicationsOpenAt: inMs(2500) }), "chosen on the first server");
    // A minute goes by. The minute's scheduled work ran just before the time, so it can't be what opens it.
    const now = Date.now; let later = 40_000;
    Date.now = () => now() + later;
    try {
      await fetch(`${b2}/internal/run-scheduled`, { method: "POST", headers: { "x-cron-secret": process.env.CRON_SECRET } });
      expect(one(`select applications_open from schools where id = '${u("sA")}'`) === "f", "opened before its time");
      await sleep(2700); later = 80_000;
      expect((await alphaOpen(b2)) === true, "the first visitor was told it is closed");
    } finally { Date.now = now; }
  });
});

await check("the first visitor opens it: the waiting list is told then, not at the next scheduled run", async () => {
  await run(); await join();
  ok(await call("PATCH", "/schools/sA", "adminA", { applicationsOpenAt: inMs(1000) }), "chosen");
  await sleep(1200);
  expect((await alphaOpen()) === true, "open"); await quiet();
  expect(mails("wanda@wait.test").length === 1, "nobody was told");
});

await check("a suspended or archived school comes back: its list is told at once, and a date that passed meanwhile opens it for the first visitor", async () => {
  const back = [
    ["reactivated in the console", `is_active = false`, () => call("PATCH", "/super-admin/schools/sA/toggle-active", "super", { isActive: true })],
    ["reactivated by an edit", `is_active = false`, () => call("PATCH", "/schools/sA", "super", { isActive: true })],
    ["restored from the archive", `is_active = false, deleted_at = now()`, async () => {
      sql(`delete from school_archive where school_id = '${u("sA")}'; insert into school_archive (school_id, school_data, restore_deadline) values ('${u("sA")}', '{"name":"Alpha"}', now() + interval '20 days')`);
      return call("POST", `/super-admin/archive/${one(`select id from school_archive where school_id = '${u("sA")}'`)}/restore`, "super");
    }],
  ];
  for (const [what, state, act] of back) {
    sql(`delete from application_waitlist; update schools set applications_open = true, ${state} where id = '${u("sA")}'; insert into application_waitlist (school_id, name, email) values ('${u("sA")}', 'Wanda', 'wanda@wait.test')`);
    emails.length = 0; await run(); ok(await act(), what); await quiet();
    expect(mails("wanda@wait.test").length === 1, `${what}: the list wasn't told`);
    sql(`update schools set applications_open = false, applications_open_at = now() - interval '1 hour', ${state} where id = '${u("sA")}'`);
    await fetch(`${base}/schools/slug/beta`); ok(await act(), what);
    expect((await alphaOpen()) === true, `${what}: the first visitor found it closed`);
  }
});

await check("an address we gave up on asks again: they are told next time", async () => {
  await join(); sql(`update application_waitlist set attempts = 12, last_error = 'send_failed', next_try_at = now() + interval '12 hours'`);
  expect(JSON.stringify(ok(await join(), "again", 201)) === '{"joined":true}', "the answer tells who is on the list");
  expect(n(`select count(*) from application_waitlist`) === 1, "one row");
  ok(await openSchool(true), "open"); await quiet();
  expect(mails("wanda@wait.test").length === 1, "promised, and never told");
});

await check("told, and the database can't write it down for a while: still one e-mail", async () => {
  await join(); let refused = 0;
  gw.failRest = (m, p) => (m === "PATCH" && p.includes("application_waitlist") ? (refused++, { status: 503, body: { message: "down" } }) : null);
  try { ok(await openSchool(true), "open"); await sleep(1500); await quiet(); } finally { gw.failRest = null; }
  expect(refused >= 2 && mails().length === 1, `sent ${mails().length}, refused ${refused}`);
  sql(`update application_waitlist set next_try_at = null`); await run(); await quiet();
  expect(mails().length === 1 && waiting() === 0, `e-mails ${mails().length}, waiting ${waiting()}`);
});

await check("one planned opening that can't be saved doesn't hold up the others; a database that failed once isn't remembered as 'nothing planned'", async () => {
  sql(`update schools set applications_open_at = now() - interval '2 minutes' where id = '${u("sA")}'; update schools set applications_open_at = now() - interval '1 minute' where id = '${u("sB")}'; update programs set opens_at = now() - interval '1 minute' where id = '${u("pShut")}'`);
  gw.failRest = (m, p) => (m === "PATCH" && p.includes("/schools") && p.includes(u("sA")) ? { status: 503, body: { message: "down" } } : null);
  try { await run(); } finally { gw.failRest = null; }
  expect(one(`select applications_open from schools where id = '${u("sB")}'`) === "t" && one(`select is_active from programs where id = '${u("pShut")}'`) === "t", "held up by the first");
  await secondServer("hiccup", async (b2) => {
    gw.failRest = (m, p) => (m === "GET" && p.includes("applications_open_at=not.is.null") ? { status: 503, body: { message: "down" } } : null);
    try { await alphaOpen(b2); } finally { gw.failRest = null; }
    expect((await alphaOpen(b2)) === true, "the next visitor still found it closed");
  });
});

await check("a date chosen in the moment someone else opens it, or left over from before: closing by hand stays closed", async () => {
  const at = inMs(86_400_000);
  const meanwhile = (table, q) => { let done = false; gw.failRest = (m, p) => { if (m === "PATCH" && p.includes(`/${table}`) && !done) { done = true; sql(q); } return null; }; };
  meanwhile("programs", `update programs set is_active = true where id = '${u("pShut")}'`);
  let r; try { r = await call("PATCH", "/programs/pShut", "adminA", { opensAt: at }); } finally { gw.failRest = null; }
  expect(r.status === 409 && r.json.code === "opening_while_open", "program: " + show(r));
  expect(one(`select opens_at is null from programs where id = '${u("pShut")}'`) === "t", "an open program with a date");
  meanwhile("schools", `update schools set applications_open = true where id = '${u("sA")}'`);
  try { r = await call("PATCH", "/schools/sA", "adminA", { applicationsOpenAt: at }); } finally { gw.failRest = null; }
  expect(r.status === 409 && r.json.code === "opening_while_open", "school: " + show(r));
  sql(`update programs set is_active = true, opens_at = now() + interval '1 day' where id = '${u("pShut")}'; update schools set applications_open = true, applications_open_at = now() + interval '1 day' where id = '${u("sA")}'`);
  expect(ok(await call("PATCH", "/programs/pShut", "adminA", { isActive: false }), "close").opensAt === null, "the program would open again by itself");
  expect(ok(await openSchool(false), "close").applicationsOpenAt === null, "the school would open again by itself");
});

await check("a name can't carry a link into the school's e-mail; names with a dot are fine", async () => {
  await join({ name: "Get rich at evil-shop.com today" }); await join({ name: "Ma.Theresa St.John Jr.", email: "ma@wait.test" }); await join({ name: "J.R. Smith", email: "jr@wait.test" });
  ok(await openSchool(true), "open"); await quiet();
  const m = mails("wanda@wait.test")[0];
  expect(!/evil-shop\.com/i.test(m.html + m.subject + m.text), "mail programs make this a link");
  expect(mails("ma@wait.test")[0].html.includes("Ma. Theresa St. John Jr.") && mails("jr@wait.test")[0].html.includes("J.R. Smith"), "a real name was damaged or refused");
});

await check("before application-waitlist.sql has run: opening, closing, programs and public pages work as before, the rest says what to run", async () => {
  sql(`begin; drop trigger if exists profiles_forget_waitlist on profiles; drop table application_waitlist cascade; alter table schools drop column applications_open_at; alter table programs drop column opens_at;
    alter table school_admission_settings drop column waitlist_title, drop column waitlist_message, drop column waitlist_email_subject, drop column waitlist_email_message; commit; notify pgrst, 'reload schema'`);
  await sleep(900);
  try {
    const setup = (r, what) => expect(r.status === 503 && r.json.code === "setup_missing", `${what}: ${show(r)}`);
    setup(await join(), "join"); setup(await call("PATCH", "/schools/sA", "adminA", { applicationsOpenAt: inMs(3_600_000) }), "a time for the school");
    setup(await call("PATCH", "/programs/pShut", "adminA", { opensAt: inMs(3_600_000) }), "a time for a program"); setup(await call("PUT", "/admissions/waitlist/text", "adminA", { title: "x" }), "words");
    expect(ok(await call("GET", "/admissions/waitlist", "adminA")).available === false, "the list");
    ok(await openSchool(true), "open"); ok(await call("GET", "/schools/slug/alpha", null), "public"); ok(await call("GET", "/schools/sA/admissions/public", null), "programs");
    const p = ok(await call("POST", "/programs", "adminA", { name: "Early", startDate: "2027-01-01", endDate: "2027-02-01", isActive: false }), "program", 201);
    ok(await call("PATCH", `/programs/${p.id}`, "adminA", { name: "Early 2", isActive: true, opensAt: null }), "edit"); ok(await openSchool(false), "close");
    const r = await run(); expect(r && r.waitlistTold === 0 && r.applicationsOpened === 0, "scheduled work: " + JSON.stringify(r));
  } finally {
    const { readFileSync } = await import("node:fs");
    sql(readFileSync(new URL("../../../../application-waitlist.sql", import.meta.url), "utf8")); await sleep(900);
  }
});

await check("1,150 people waiting, and the server that starts stops halfway: nobody is missed, nobody is written to twice", async () => {
  sql(`insert into application_waitlist (school_id, name, email) select '${u("sA")}', 'P' || g, 'many' || g || '@wait.test' from generate_series(1, 1150) g`);
  // Another server took the first people and stopped before writing to them.
  const taken = n(`select count(*) from (select (claim_application_waitlist(25)).email) x`);
  expect(taken === 0, "nobody is claimed while it is closed");
  sql(`update schools set applications_open = true where id = '${u("sA")}'`);
  expect(n(`select count(distinct email) from (select (claim_application_waitlist(25)).email) x`) === 25, "the first 25");
  for (let i = 0; i < 40 && waiting() > 25; i++) { await run(); await quiet(); }
  expect(waiting() === 25 && mails().length === 1125, `${waiting()} waiting, ${mails().length} e-mails`);
  // Ten minutes later their turn comes again.
  sql(`update application_waitlist set next_try_at = now() - interval '1 second' where notified_at is null`);
  await run(); await quiet(); await run(); await quiet();
  const to = mails().map((m) => m.to);
  expect(to.length === 1150 && new Set(to).size === 1150 && waiting() === 0, `${to.length} e-mails to ${new Set(to).size} people, ${waiting()} waiting`);
});

await check("two hundred planned openings that can't be saved don't keep the others shut", async () => {
  sql(`insert into programs (school_id, name, is_active, opens_at) select '${u("sA")}', 'Stuck ' || g, false, now() - interval '1 hour' from generate_series(1, 210) g;
    update programs set opens_at = now() - interval '1 minute' where id = '${u("pB")}'`);
  const stuck = new Set(sql(`select id from programs where name like 'Stuck %'`).trim().split("\n"));
  gw.failRest = (m, p) => (m === "PATCH" && p.includes("/programs") && [...stuck].some((id) => p.includes(id)) ? { status: 503, body: { message: "down" } } : null);
  try { await run(); } finally { gw.failRest = null; }
  expect(one(`select is_active from programs where id = '${u("pB")}'`) === "t", "Beta's program stayed shut");
});

await check("a deleted school's application questions are gone with it; a program's name is stored without the spaces around it", async () => {
  sql(`insert into application_form_fields (school_id, label, field_type, sort_order) values ('${u("sA")}', 'Why us?', 'text', 1)`);
  expect(ok(await call("GET", "/schools/sA/application-form", null), "form").length === 1, "the form");
  sql(`update schools set deleted_at = now() where id = '${u("sA")}'`);
  const gone = await call("GET", "/schools/sA/application-form", null);
  expect(gone.status === 404, `deleted: ${show(gone)}`);
  sql(`update schools set deleted_at = null where id = '${u("sA")}'`);
  const p = ok(await call("POST", "/programs", "adminA", { name: "  Theology  ", startDate: "2027-01-10", endDate: "2027-06-10" }), "create", 201);
  expect(p.name === "Theology", JSON.stringify(p.name));
  expect(ok(await call("PATCH", `/programs/${p.id}`, "adminA", { name: " Theology II " }), "rename").name === "Theology II", "renamed");
});

process.exit(ctx.finish() ? 1 : 0);
