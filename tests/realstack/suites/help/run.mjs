// Help sessions (help-sessions.sql, lib/helpSessions.ts, lib/helpAreas.ts,
// routes/help-sessions.ts): who may ask whom, the code, what a helper reaches,
// what waits for the person's permission, what is never allowed, and every
// way it ends.
//
//   node suites/help/run.mjs [filter]
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { makeCtx } from "../../realctx.mjs";
import { alias, tokenFor } from "../../harness.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROUTES = path.join(HERE, "../../../../artifacts/api-server/src/routes");

function seedObject() {
  const S = coreSeed();
  S.profiles.push(
    { id: "own", role: "admin", school_id: "sA", first_name: "Olu", last_name: "Owner", email: "own@x.test" },
    { id: "ad2", role: "admin", school_id: "sA", first_name: "Ada", last_name: "Second", email: "ad2@x.test" },
    { id: "tNo", role: "teacher", school_id: "sA", first_name: "Tom", last_name: "Elsewhere", email: "tno@x.test" },
    { id: "par", role: "parent", school_id: "sA", first_name: "Pat", last_name: "Parent", email: "par@x.test" },
    { id: "both", role: "admin", school_id: "sB", first_name: "Bo", last_name: "Both", email: "both@x.test" },
    { id: "orph", role: "teacher", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
  );
  return S;
}
const ctx = await makeCtx({
  name: "help",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    ctx.sql(`insert into school_memberships (user_id, school_id, role) values ('${q("both")}', '${q("sA")}', 'student') on conflict do nothing;
             insert into parent_student_links (parent_id, student_id) values ('${q("par")}', '${q("s1")}') on conflict do nothing;
             update schools set owner_id='${q("own")}' where id='${q("sA")}'; truncate help_settings`);
  },
});
const { call, check, expect, ok, show, sql, A } = ctx;
const u = (a) => (/^[0-9a-f]{8}-/.test(a) ? a : A.toU.get(a) ?? alias(a));
const one = (q) => sql(q).trim();
const H = (token) => ({ "X-Help-Session": token });
const as = (token, method, p, who, body, h = {}) => call(method, p, who, body, { ...H(token), ...h });
const fresh = () => globalThis.__clearHelpCache?.();
const ask = (who, person, kind = "request", topic = "Please help") => call("POST", "/help/sessions", who, { kind, personId: u(person), topic, category: "assignments" });
const refused = (r, code) => r.status === 403 && r.json?.code === code;

/** Parcels of the helper's screen, as rrweb sends them: a whole page, and what changed since. */
const pack = (events) => gzipSync(JSON.stringify(events)).toString("base64");
const PAGE = pack([{ type: 4, data: { href: "x", width: 100, height: 100 }, timestamp: 1 }, { type: 2, data: { node: { type: 0, childNodes: [], id: 1 }, initialOffset: { left: 0, top: 0 } }, timestamp: 2 }]);
const MOVE = pack([{ type: 3, data: { source: 0, adds: [{ parentId: 1, node: { type: 2, tagName: "p", attributes: {}, childNodes: [], id: 9 } }] }, timestamp: 3 }]);
const screen = (s, helper, b = { body: PAGE }) => call("POST", `/help/sessions/${s.id}/screen`, helper, b);
/** A running session: helper works in helped's account. */
async function start(helped, helper) {
  const r = ok(await ask(helped, helper), "ask", 201);
  ok(await call("POST", `/help/sessions/${r.id}/accept`, helper, {}), "accept");
  const c = ok(await call("POST", `/help/sessions/${r.id}/code`, helped, {}), "code");
  const e = ok(await call("POST", `/help/sessions/${r.id}/enter`, helper, { code: c.code }), "enter");
  // The helper's tab shows itself before it can do anything.
  ok(await screen(r, helper), "screen");
  return { id: r.id, token: e.token, code: c.code };
}
const permit = async (s, helper, helped, area, allow = true) => {
  ok(await call("POST", `/help/sessions/${s.id}/ask`, helper, { area }), "ask " + area);
  return ok(await call("POST", `/help/sessions/${s.id}/answer`, helped, { area, allow }), "answer " + area);
};

await check("whom one may ask: students their own teachers and the admins, staff and teachers the admins; nobody asks a student; offers are between admins", async () => {
  const ids = async (who, kind = "request") => ok(await call("GET", `/help/people?kind=${kind}`, who), who).map((p) => p.id);
  const has = (l, ...x) => x.every((i) => l.includes(i) || l.includes(u(i)));
  const s1 = await ids("s1"); expect(has(s1, "tA", "adminA", "own", "ad2") && !has(s1, "tNo") && !has(s1, "both"), "student: " + s1);
  const p = await ids("par"); expect(has(p, "tA", "adminA") && !has(p, "tNo"), "parent: " + p);
  const t = await ids("tA"); expect(has(t, "adminA", "own") && !has(t, "tNo") && !has(t, "s1"), "teacher: " + t);
  expect((await ids("s1", "offer")).length === 0 && (await ids("tA", "offer")).length === 0, "only admins offer");
  const o = await ids("own", "offer"); expect(has(o, "adminA", "ad2") && !has(o, "tA") && !has(o, "s1"), "offers: " + o);
  for (const [who, to, kind] of [["s1", "tNo"], ["s1", "tB"], ["s1", "adminB"], ["s1", "s1"], ["tA", "s1"], ["tA", "tNo"], ["tA", "s1", "offer"], ["s1", "tA", "offer"], ["own", "tA", "offer"], ["adminA", "adminB", "offer"], ["adminA", "both"]])
    expect(refused(await ask(who, to, kind), "help_not_allowed"), `${who} → ${to} (${kind ?? "request"})`);
  for (const who of ["orph", "super", "sup"]) expect((await ask(who, "adminA")).status === 403 && (await call("GET", "/help/sessions", who)).status === 403, who);
  expect(one("select count(*) from help_sessions") === "0", "something was made");
});

await check("a dropped course's teacher is no longer one of the student's: not offered, and can't be asked", async () => {
  const offered = async (who) => ok(await call("GET", "/help/people?kind=request", who), who).map((p) => p.id);
  const has = (l, x) => l.includes(x) || l.includes(u(x));
  // sDrop dropped tA's course and takes none; s1 (p1's child) drops tA2's and keeps tA's.
  sql(`update course_enrollments set status='dropped' where student_id='${u("s1")}' and course_id='${u("cA2")}'`);
  try {
    const drop = await offered("sDrop"), s1 = await offered("s1"), par = await offered("par");
    expect(!has(drop, "tA") && has(drop, "adminA"), "a student who dropped the course: " + drop);
    expect(has(s1, "tA") && !has(s1, "tA2") && has(par, "tA") && !has(par, "tA2"), `one course dropped, one kept: ${s1} / parent ${par}`);
    for (const [who, to] of [["sDrop", "tA"], ["s1", "tA2"], ["par", "tA2"]]) expect(refused(await ask(who, to), "help_not_allowed"), `${who} asked ${to}`);
  } finally {
    sql(`update course_enrollments set status='active' where student_id='${u("s1")}' and course_id='${u("cA2")}'`);
  }
});

await check("the way in: only the one asked accepts, only the person being helped sees the code, only the helper enters it, once", async () => {
  const r = ok(await ask("s1", "tA"), "ask", 201);
  expect((await ask("s1", "tA")).json.code === "already_open", "twice");
  expect((await call("POST", `/help/sessions/${r.id}/accept`, "s1", {})).status === 403, "accepted their own request");
  for (const who of ["adminA", "tNo", "adminB", "own"]) for (const [m, p] of [["POST", "accept"], ["POST", "code"], ["POST", "enter"], ["POST", "stop"], ["GET", "watch"], ["POST", "screen"], ["POST", "answer"], ["POST", "ask"]])
    expect((await call(m, `/help/sessions/${r.id}/${p}`, who, m === "GET" ? undefined : { code: "000000" })).status === 404, `${who} ${p}`);
  expect((await call("POST", `/help/sessions/${r.id}/code`, "s1", {})).status === 409, "a code before it was accepted");
  ok(await call("POST", `/help/sessions/${r.id}/accept`, "tA", {}), "accept");
  expect((await call("POST", `/help/sessions/${r.id}/code`, "tA", {})).status === 403, "the helper got the code");
  const seen = JSON.stringify((await call("GET", "/help/sessions", "tA")).json) + sql(`select title || body from notifications`) + sql("select metadata::text || coalesce(details::text,'') from platform_audit_log");
  const c = ok(await call("POST", `/help/sessions/${r.id}/code`, "s1", {}), "code"); expect(/^\d{6}$/.test(c.code) && !seen.includes(c.code), "code");
  expect(!sql("select row_to_json(h)::text from help_sessions h").includes(c.code), "the code is stored in clear");
  expect((await call("POST", `/help/sessions/${r.id}/enter`, "s1", { code: c.code })).status === 403, "entered their own");
  const c2 = ok(await call("POST", `/help/sessions/${r.id}/code`, "s1", {}), "new code");
  if (c2.code !== c.code) expect((await call("POST", `/help/sessions/${r.id}/enter`, "tA", { code: c.code })).json.code === "help_code_wrong", "the old code still works");
  const all = await Promise.all(Array.from({ length: 6 }, () => call("POST", `/help/sessions/${r.id}/enter`, "tA", { code: c2.code })));
  expect(all.filter((x) => x.status === 200).length === 1, "one code, " + all.filter((x) => x.status === 200).length + " tokens");
  const token = all.find((x) => x.status === 200).json.token;
  expect(!sql("select row_to_json(h)::text from help_sessions h").includes(token), "the token is stored in clear");
});

await check("guessing the code: five tries in all, sent together or with new codes in between, then it's closed", async () => {
  for (const mode of ["together", "new codes"]) {
    sql("delete from help_sessions"); fresh();
    const r = ok(await ask("s1", "tA"), "ask", 201); ok(await call("POST", `/help/sessions/${r.id}/accept`, "tA", {}), "accept");
    let c = ok(await call("POST", `/help/sessions/${r.id}/code`, "s1", {}), "code").code;
    const wrong = (i) => String((Number(c) + 1 + i) % 1_000_000).padStart(6, "0");
    if (mode === "together") await Promise.all(Array.from({ length: 30 }, (_, i) => call("POST", `/help/sessions/${r.id}/enter`, "tA", { code: wrong(i) })));
    else for (let i = 0; i < 5; i++) { await call("POST", `/help/sessions/${r.id}/enter`, "tA", { code: wrong(i) }); const n = await call("POST", `/help/sessions/${r.id}/code`, "s1", {}); if (n.status === 200) c = n.json.code; }
    expect(one(`select status || code_tries from help_sessions where id='${u(r.id)}'`) === "ended5", mode + ": " + one(`select status || code_tries from help_sessions where id='${u(r.id)}'`));
    expect((await call("POST", `/help/sessions/${r.id}/enter`, "tA", { code: c })).status === 409, mode + ": the right code after five wrong ones");
  }
});

await check("the helper's tab is that person, in this school, and only with the helper's own sign-in", async () => {
  const s = await start("s1", "tA");
  const me = ok(await as(s.token, "GET", "/auth/me", "tA"), "me"); expect(me.id === "s1" || me.id === u("s1"), "me: " + show({ status: 200, json: me })); expect(me.role === "student", "role");
  expect(ok(await call("GET", "/auth/me", "tA"), "own tab").role === "teacher", "the helper's other tabs changed");
  // The token alone, or in anyone else's hands, opens nothing.
  for (const who of ["s1", "adminA", "own", "tNo", "adminB", "super", "orph"]) expect(refused(await as(s.token, "GET", "/auth/me", who), "help_over"), `${who} used the token`);
  expect((await call("GET", "/auth/me", null, undefined, H(s.token))).status === 401, "no sign-in at all");
  for (const bad of ["", "x", "a".repeat(43), s.token.slice(0, 42) + (s.token.endsWith("A") ? "B" : "A")]) expect(refused(await as(bad, "GET", "/auth/me", "tA"), "help_over"), "a made-up token fell back to the helper's own account: " + bad);
  // Together with another kind of tab: nothing.
  expect((await as(s.token, "GET", "/auth/me", "tA", undefined, { "X-View-Session": "x" })).status === 403 && (await as(s.token, "GET", "/auth/me", "tA", undefined, { "X-Assist-Session": "x" })).status === 403, "mixed headers");
  // Nothing of the person's sign-in is handed over.
  const all = JSON.stringify(await call("GET", "/help/sessions", "tA")); expect(!/token|hash|password/i.test(all), "secrets in the list");
});

await check("sensitive areas wait for the person's yes; money, messages and deleting can't be opened by the school; a delete is allowed once", async () => {
  const s = await start("adminA", "ad2");
  ok(await as(s.token, "GET", "/courses", "ad2"), "courses are open");
  for (const [area, p] of [["people", "/users"], ["money", "/accounting/summary"], ["messages", "/chat/channels"], ["messages", "/notifications"], ["settings", "/permissions"], ["records", "/gradebook"], ["account", "/users/me/notification-prefs"]]) {
    for (const spelled of [p, p.toUpperCase(), p + "/"]) { const r = await as(s.token, "GET", spelled, "ad2"); expect(refused(r, "help_permission") && r.json.area === area, `${spelled}: ${show(r)}`); }
  }
  expect((await call("POST", `/help/sessions/${s.id}/answer`, "adminA", { area: "people", allow: true })).status === 404, "allowed before it was asked");
  expect((await call("POST", `/help/sessions/${s.id}/answer`, "ad2", { area: "people", allow: true })).status === 403, "the helper answered for them");
  ok(await call("POST", `/help/sessions/${s.id}/ask`, "ad2", { area: "people" }), "ask");
  expect(refused(await as(s.token, "GET", "/users", "ad2"), "help_permission"), "open while waiting");
  await permit(s, "ad2", "adminA", "people"); ok(await as(s.token, "GET", "/users", "ad2"), "people after yes");
  expect(refused(await as(s.token, "GET", "/accounting/summary", "ad2"), "help_permission"), "one yes opened another area");
  // Taken back.
  ok(await call("POST", `/help/sessions/${s.id}/answer`, "adminA", { area: "people", allow: false }), "take back"); expect(refused(await as(s.token, "GET", "/users", "ad2"), "help_permission"), "still open after it was taken back");
  // No is no: two more asks, then no more.
  for (let i = 0; i < 2; i++) await permit(s, "ad2", "adminA", "people", false);
  expect((await call("POST", `/help/sessions/${s.id}/ask`, "ad2", { area: "people" })).status === 429, "asked for ever");
  // Deleting: both the area and the delete, once.
  sql(`insert into terms (id, school_id, name, start_date, end_date) values (gen_random_uuid(), '${u("sA")}', 'T1', '2026-01-01', '2026-03-01'), (gen_random_uuid(), '${u("sA")}', 'T2', '2026-04-01', '2026-06-01')`);
  const [t1, t2] = one(`select string_agg(id::text, ',' order by name) from terms where school_id='${u("sA")}' and name in ('T1','T2')`).split(",");
  const d = await as(s.token, "DELETE", `/terms/${t1}`, "ad2"); expect(refused(d, "help_permission") && d.json.area === "delete", "delete: " + show(d));
  await permit(s, "ad2", "adminA", "delete");
  const both = await Promise.all([as(s.token, "DELETE", `/terms/${t1}`, "ad2"), as(s.token, "DELETE", `/terms/${t2}`, "ad2")]);
  expect(both.filter((r) => r.status < 300).length === 1 && one(`select count(*) from terms where id in ('${t1}','${t2}')`) === "1", "one yes, two deletes: " + both.map(show));
});

await check("what a helper can never do: sign-in, roles, owner's powers, paying, speaking or handing in work in their name, taking data out, another session", async () => {
  sql(`insert into help_settings (school_id, areas) values ('${u("sA")}', '{"learning":"open","records":"open","people":"open","settings":"open","account":"open","money":"open","messages":"open","delete":"open"}')`);
  const s = await start("own", "adminA");
  for (const [a, m, p] of [["money", "GET", "/accounting/summary"], ["messages", "GET", "/chat/channels"], ["delete", "DELETE", "/terms/x"]]) { const r = await as(s.token, m, p, "adminA"); expect(refused(r, "help_permission"), "a row that says open: " + show(r)); await permit(s, "adminA", "own", a); }
  const before = one("select md5(string_agg(t::text, '' order by id)) from profiles t") + one("select md5(string_agg(t::text, '' order by id)) from schools t");
  for (const [m, p, b] of [
    ["PATCH", "/users/s1/role", { role: "admin" }], ["POST", "/users/s1/reset-password", {}], ["PATCH", "/users/s1/test-mode", { enabled: true }], ["POST", "/admin/impersonate/s1", {}],
    ["POST", `/schools/${u("sA")}/ownership-transfer`, { email: "x@x.test" }], ["POST", `/schools/${u("sA")}/transfer-code/reveal`, {}], ["PUT", `/schools/${u("sA")}/owner-powers/${u("adminA")}`, { payouts: true }], ["POST", `/schools/${u("sA")}/request-deletion`, {}], ["POST", `/schools/${u("sA")}/stripe/connect`, {}],
    ["PUT", "/accounting/zelle/settings", {}], ["PUT", "/permissions", {}], ["POST", "/invitations", { email: "x@x.test", role: "admin" }], ["POST", "/invitations/bulk", {}], ["POST", "/bulk/users/role", {}], ["POST", "/me/active-school", { schoolId: u("sB") }],
    ["POST", "/chat/channels", { type: "direct", memberIds: [u("tA")] }], ["POST", "/messages", { to_user_id: u("tA"), subject: "x", body: "y" }], ["POST", "/forum/topics", { title: "x", content: "y" }], ["POST", "/announcements", { title: "x", content: "y" }],
    ["POST", "/agent/chat", {}], ["POST", "/agent/execute-action", {}], ["POST", "/zelle/reports", {}], ["POST", "/tuition-payments", {}], ["GET", "/accounting/export/payments"], ["GET", "/prior-grades/export"], ["GET", "/ACCOUNTING/Export/Payments/"], ["GET", "/me/schools/overview"],
    ["POST", "/help/sessions", { kind: "offer", personId: u("ad2") }], ["GET", "/help/sessions"], ["PUT", "/help/settings", { enabled: true }], ["POST", `/help/sessions/${s.id}/answer`, { area: "money", allow: true }],
    ["PATCH", "/programs/x", { name: "x", password: "secret" }],
  ]) { const r = await as(s.token, m, p, "adminA", b); expect(refused(r, "help_never"), `${m} ${p}: ${show(r)}`); }
  expect(before === one("select md5(string_agg(t::text, '' order by id)) from profiles t") + one("select md5(string_agg(t::text, '' order by id)) from schools t"), "something changed");
  // A student's work.
  ok(await call("POST", `/help/sessions/${s.id}/stop`, "own", {}), "stop"); fresh();
  const st = await start("s1", "tA");
  for (const p of ["/quizzes/q1/attempts", "/assignments/a1/submissions", "/lessons/l1/complete", "/attendance/checkin", "/applications"]) expect(refused(await as(st.token, "POST", p, "tA", {}), "help_never"), p);
  expect(refused(await as(st.token, "PUT", "/quizzes/q1/attempts/x", "tA", {}), "help_never") && refused(await as(st.token, "PATCH", "/quizzes/q1/attempts/x/answers", "tA", {}), "help_never"), "answers");
});

await check("a school can close an area; only its admins set the rules; money, messages and deleting can't be set open", async () => {
  for (const who of ["s1", "tA", "par", "orph", "super", "sup"]) expect((await call("GET", "/help/settings", who)).status === 403 && (await call("PUT", "/help/settings", who, { enabled: false })).status === 403, who);
  for (const a of ["money", "messages", "delete"]) expect((await call("PUT", "/help/settings", "adminA", { areas: { [a]: "open" } })).status === 400, a);
  for (const b of [{ areas: { nonsense: "open" } }, { areas: { people: "x" } }, { areas: [] }, { maxMinutes: 5 }, { maxMinutes: 500 }, { maxMinutes: "NaN" }]) expect((await call("PUT", "/help/settings", "adminA", b)).status === 400, JSON.stringify(b));
  const set = ok(await call("PUT", "/help/settings", "adminA", { areas: { people: "closed", records: "open" }, maxMinutes: 20 }), "save"); expect(set.areas.people === "closed" && set.areas.records === "open" && set.areas.money === "ask" && set.maxMinutes === 20, show({ json: set }));
  expect(ok(await call("GET", "/help/settings", "adminB"), "Beta").areas.people === "ask", "Beta's rules changed too");
  const s = await start("adminA", "own"); const r = await as(s.token, "GET", "/users", "own"); expect(refused(r, "help_closed"), show(r));
  expect(refused(await call("POST", `/help/sessions/${s.id}/ask`, "own", { area: "people" }), "help_closed"), "asked for a closed area");
  expect(Number(one(`select round(extract(epoch from expires_at - now()) / 60) from help_sessions where id='${u(s.id)}'`)) <= 20, "length");
  // Teachers off: no student can ask one, and a running one stops.
  ok(await call("POST", `/help/sessions/${s.id}/stop`, "own", {}), "stop"); const st = await start("s1", "tA");
  ok(await call("PUT", "/help/settings", "adminA", { teachersHelp: false }), "teachers off"); fresh();
  expect(refused(await as(st.token, "GET", "/courses", "tA"), "help_over") && refused(await ask("s1", "tA"), "help_not_allowed"), "teachers still help");
});

await check("it only runs while the person is there, and every way it ends takes effect on the next request", async () => {
  const works = (s, helper) => { fresh(); return as(s.token, "GET", "/courses", helper); };
  const s = await start("s1", "tA"); ok(await works(s, "tA"), "running");
  sql(`update help_sessions set helped_seen_at = now() - interval '45 seconds'`); expect(refused(await works(s, "tA"), "help_paused"), "nobody watching");
  ok(await call("GET", `/help/sessions/${s.id}/watch?frames=0`, "s1"), "back"); ok(await works(s, "tA"), "goes on");
  const ways = {
    "the person stops": () => call("POST", `/help/sessions/${s2.id}/stop`, "s1", {}),
    "the helper leaves": () => call("POST", `/help/sessions/${s2.id}/stop`, "tA", {}),
    "time is up": () => sql(`update help_sessions set expires_at = now() - interval '1 second' where status='active'`),
    "the helper is no longer a teacher": () => sql(`update school_memberships set role='staff' where user_id='${u("tA")}'; update profiles set role='staff' where id='${u("tA")}'`),
    "the helper left the school": () => sql(`delete from school_memberships where user_id='${u("tA")}'; update profiles set school_id=null, role=null where id='${u("tA")}'`),
    "the person is suspended here": () => sql(`insert into school_member_suspensions (user_id, school_id) values ('${u("s1")}', '${u("sA")}')`),
    "the person is suspended": () => sql(`update profiles set is_suspended=true where id='${u("s1")}'`),
    "the person works in another school now": () => sql(`insert into school_memberships (user_id, school_id, role) values ('${u("s1")}', '${u("sB")}', 'student'); update profiles set school_id='${u("sB")}' where id='${u("s1")}'`),
    "the school is suspended": () => sql(`update schools set is_active=false where id='${u("sA")}'`),
    "help is switched off": () => sql(`insert into help_settings (school_id, enabled) values ('${u("sA")}', false)`),
  };
  let s2 = s;
  for (const [what, end] of Object.entries(ways)) {
    ctx.seed(); fresh();
    s2 = await start("s1", "tA"); ok(await works(s2, "tA"), what + ": before");
    await end();
    const r = await as(s2.token, "PUT", "/users/me/locale", "tA", { locale: "fr" }); expect(r.status === 403 && ["help_over"].includes(r.json.code), `${what}: a change right after: ${show(r)}`);
    expect(one("select count(*) from help_sessions where status='active'") === "0" && one("select count(*) from help_sessions where token_hash is not null") === "0" && one("select count(*) from help_frames") === "0", what + ": left open");
  }
  // A helper suspended as a student or parent keeps their work here, helping included.
  ctx.seed(); fresh(); s2 = await start("s1", "tA");
  sql(`insert into school_member_suspensions (user_id, school_id) values ('${u("tA")}', '${u("sA")}')`); ok(await works(s2, "tA"), "suspended, and still a teacher");
});

await check("the live picture: only the helper sends it, only the person sees it, gone when it ends; changes are recorded with both names", async () => {
  const s = await start("adminA", "ad2"); const body = PAGE;
  expect((await call("POST", `/help/sessions/${s.id}/screen`, "adminA", { body })).status === 403 && (await call("GET", `/help/sessions/${s.id}/watch`, "ad2")).status === 403, "the wrong side");
  for (const bad of [{ body: "<b>" }, { body: 5 }, { body: "A".repeat(1_600_000) }, { body: Buffer.from("not a zip").toString("base64") }, { body: pack("text") }, { body: gzipSync("[{" + " ".repeat(60_000_000)).toString("base64") }]) expect((await call("POST", `/help/sessions/${s.id}/screen`, "ad2", bad)).status === 400, "accepted " + String(bad.body).slice(0, 9));
  ok(await call("POST", `/help/sessions/${s.id}/screen`, "ad2", { body }), "full"); ok(await call("POST", `/help/sessions/${s.id}/screen`, "ad2", { body: MOVE }), "next");
  const w = ok(await call("GET", `/help/sessions/${s.id}/watch`, "adminA"), "watch"); expect(w.frames.length === 2 && w.helperHere, show({ json: w }));
  expect(ok(await call("GET", `/help/sessions/${s.id}/watch?after=${w.frames[1].id}`, "adminA"), "watch on").frames.length === 0, "sent twice");
  // A change in their name.
  await permit(s, "ad2", "adminA", "settings");
  ok(await as(s.token, "POST", "/terms", "ad2", { name: "Autumn", startDate: "2027-01-01", endDate: "2027-03-01" }), "a term", 201);
  ok(await as(s.token, "POST", "/courses", "ad2", { title: "Hebrew", name: "Hebrew" }), "a course", 201);
  await new Promise((r) => setTimeout(r, 400));
  const acts = ok(await call("GET", `/help/sessions/${s.id}/watch`, "adminA"), "watch").actions; expect(acts.length === 2 && acts[1].area === "terms" && acts[1].verb === "added", JSON.stringify(acts));
  const log = sql(`select action || ' ' || coalesce(metadata::text, '') from platform_audit_log where school_id='${u("sA")}'`);
  for (const a of ["help_requested", "help_started", "help_area_allowed"]) expect(log.includes(a), a + " not in the school's log: " + log.slice(0, 400));
  const named = one(`select count(*) from platform_audit_log where school_id='${u("sA")}' and performed_by='${u("ad2")}' and action='help_change' and metadata->>'helped_id'='${u("adminA")}'`); expect(named === "2", "the helper isn't named on what was done: " + log.slice(0, 900));
  ok(await call("POST", `/help/sessions/${s.id}/stop`, "adminA", {}), "stop"); expect(one("select count(*) from help_frames") === "0", "the picture stayed");
  expect(ok(await call("GET", "/help/sessions", "ad2"), "list").sessions[0].endedReason === "stopped", "the helper isn't told why");
});

await check("one session at a time each; requests can't be sent without end; a request nobody answers closes itself", async () => {
  await start("s1", "tA");
  const r = ok(await ask("s1", "adminA"), "ask another", 201); expect((await call("POST", `/help/sessions/${r.id}/accept`, "adminA", {})).json.code === "help_busy", "two helpers at once");
  sql("delete from help_sessions"); fresh();
  for (let i = 0; i < 3; i++) { const x = ok(await ask("s1", "tA"), "ask " + i, 201); ok(await call("POST", `/help/sessions/${x.id}/stop`, "tA", {}), "decline"); }
  expect((await ask("s1", "tA")).status === 429, "a fourth in the same hour");
  sql("delete from help_sessions"); const x = ok(await ask("s1", "tA"), "ask", 201); sql("update help_sessions set expires_at = now() - interval '1 minute'"); fresh();
  expect((await call("POST", `/help/sessions/${x.id}/accept`, "tA", {})).status === 409, "accepted after it closed");
  expect((await call("POST", "/help/sessions", "s1", { kind: "request", personId: u("tA"), category: "other", topic: "x".repeat(301) })).status === 400, "a long note");
});

await check("every route of the API has a place in lib/helpAreas.ts (a new one is looked at before a helper can reach it)", async () => {
  const { classify } = await import("../../../../artifacts/api-server/src/lib/helpAreas.ts");
  const unknown = [], n = { count: 0 };
  for (const f of fs.readdirSync(ROUTES).filter((x) => x.endsWith(".ts"))) for (const m of fs.readFileSync(path.join(ROUTES, f), "utf8").matchAll(/\brouter\.(get|post|put|patch|delete)\(\s*(?:"([^"]+)"|\[([^\]]+)\])/g))
    for (const p of m[2] ? [m[2]] : [...m[3].matchAll(/"([^"]+)"/g)].map((x) => x[1])) { n.count++; const c = classify(m[1], p.replace(/:\w+/g, "x")); if (c.kind === "areas" && !c.known) unknown.push(`${m[1].toUpperCase()} ${p}`); }
  expect(n.count > 400 && unknown.length === 0, `${n.count} routes; not classified: ${unknown.join(", ")}`);
});

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
await check("a request says what it is about: a category and a few words, with up to three real pictures only the two people see, gone with a request that goes nowhere and after 7 days", async () => {
  const send = (extra, who = "s1") => call("POST", "/help/sessions", who, { kind: "request", personId: u("tA"), category: "grades", topic: "My grade is missing", ...extra });
  for (const [bad, code] of [[{ category: undefined }, "help_describe"], [{ category: "hacking" }, "help_describe"], [{ topic: "  " }, "help_describe"], [{ topic: undefined }, "help_describe"],
    [{ shots: "x" }, "help_shots"], [{ shots: [PNG, PNG, PNG, PNG] }, "help_shots"], [{ shots: [Buffer.from("<svg onload=alert(1)>").toString("base64")] }, "help_shots"], [{ shots: ["not base64!"] }, "help_shots"], [{ shots: [{ body: PNG }] }, "help_shots"], [{ shots: [PNG + "A".repeat(700000)] }, "help_shots"]]) {
    const r = await send(bad); expect(r.status === 400 && r.json?.code === code, `${JSON.stringify(bad).slice(0, 80)}: ${show(r)}`);
  }
  expect(one("select count(*) from help_sessions") === "0", "a refused request was kept");
  const r = ok(await send({ shots: [PNG, PNG] }), "send", 201); expect(r.category === "grades" && r.shots === 2, show({ status: 201, json: r }));
  for (const who of ["s1", "tA"]) {
    const got = ok(await call("GET", `/help/sessions/${r.id}/shots`, who), "shots"); expect(got.length === 2 && got[0].mime === "image/png" && got[0].body === PNG, `${who}: ${JSON.stringify(got).slice(0, 200)}`);
    const l = ok(await call("GET", "/help/sessions", who), "list").sessions[0]; expect(l.shots === 2 && l.category === "grades" && l.topic === "My grade is missing", JSON.stringify(l));
  }
  for (const who of ["ad2", "own", "adminB", "both", "par", "super", "sup", "orph"]) expect((await call("GET", `/help/sessions/${r.id}/shots`, who)).status >= 403, `${who} sees someone's screenshots`);
  sql("update help_shots set created_at = now() - interval '8 days'");
  expect(ok(await call("GET", `/help/sessions/${r.id}/shots`, "tA"), "old").length === 0, "an old picture is still shown");
  ok(await call("POST", `/help/sessions/${r.id}/stop`, "tA", {}), "decline"); expect(one("select count(*) from help_shots") === "0", "the pictures of a declined request stay");
  expect((await call("POST", "/help/sessions", "adminA", { kind: "offer", personId: u("ad2"), shots: [PNG] })).status === 400, "pictures on an offer");
  ok(await call("POST", "/help/sessions", "adminA", { kind: "offer", personId: u("ad2") }), "an offer needs no category", 201);
});

await check("solved or still open: only after a session, by the two people in it, and the one who was helped has the last word", async () => {
  const mark = (id, who, outcome) => call("POST", `/help/sessions/${id}/outcome`, who, { outcome });
  const w = ok(await ask("s1", "tA"), "ask", 201);
  expect((await mark(w.id, "s1", "solved")).status === 409, "marked before it started"); await call("POST", `/help/sessions/${w.id}/stop`, "s1", {});
  expect((await mark(w.id, "s1", "solved")).status === 409, "a request that never started is solved");
  const s = await start("s1", "tA");
  expect((await mark(s.id, "s1", "solved")).status === 409, "marked while it runs"); expect((await as(s.token, "POST", `/help/sessions/${s.id}/outcome`, "tA", { outcome: "solved" })).status === 403, "marked from inside the student's account");
  await call("POST", `/help/sessions/${s.id}/stop`, "tA", {});
  expect((await mark(s.id, "s1", "great")).status === 400, "any word"); for (const x of ["ad2", "adminB", "super"]) expect((await mark(s.id, x, "solved")).status >= 403, `${x} marks someone's session`);
  ok(await mark(s.id, "tA", "solved"), "the helper"); ok(await mark(s.id, "s1", "pending"), "the student");
  const late = await mark(s.id, "tA", "solved"); expect(late.status === 409 && late.json.code === "help_answered", "the helper overrules the student: " + show(late));
  const l = ok(await call("GET", "/help/sessions", "tA"), "list").sessions.find((x) => x.id === s.id); expect(l.outcome === "pending" && l.mayMark === false, JSON.stringify(l));
  ok(await mark(s.id, "s1", "solved"), "the student again"); expect(one(`select outcome from help_sessions where id='${s.id}'`) === "solved", "kept");
});

await check("the console's analytics count help sessions, gifts, admission payments and disputes per school and together, for the dates asked", async () => {
  const s = await start("s1", "tA"); await call("POST", `/help/sessions/${s.id}/stop`, "s1", {}); ok(await call("POST", `/help/sessions/${s.id}/outcome`, "s1", { outcome: "solved" }), "mark");
  ok(await call("POST", "/help/sessions", "adminA", { kind: "offer", personId: u("ad2") }), "offer", 201);
  sql(`insert into donations (school_id, donor_name, donor_email, amount_cents, currency, method, status, reference, refunded_cents, received_at) values
    ('${u("sA")}','D','d@x.test',5000,'usd','card','received','R1',0,now()), ('${u("sA")}','D','d@x.test',3000,'USD','card','refunded','R2',1000,now()), ('${u("sB")}','D','d@x.test',700,'eur','zelle','received','R3',0,now()),
    ('${u("sA")}','D','d@x.test',9900,'usd','card','pending','R4',0,null), ('${u("sA")}','D','d@x.test',8800,'usd','card','received','R5',0,now()-interval '3 days');
    insert into payment_disputes (school_id, stripe_dispute_id, stripe_payment_intent_id, kind, amount_cents, status, closed_at) values ('${u("sA")}','a1','p1','donation',100,'won',now()), ('${u("sA")}','a2','p2','donation',100,'needs_response',null)`);
  const day = new Date().toISOString().slice(0, 10), q = (x = "all", from = day) => `/super-admin/analytics/schools?school=${x}&from=${from}&to=${day}`;
  const r = ok(await call("GET", q(), "super"), "analytics"), a = r.perSchool.find((x) => x.schoolId === u("sA") || x.name === "Alpha").features, f = r.totals.features;
  expect(a && f.help.requests === 1 && f.help.offers === 1 && f.help.held === 1 && f.help.solved === 1 && f.helpCategories.assignments === 1, JSON.stringify(f));
  expect(JSON.stringify(a.donations) === JSON.stringify([{ currency: "usd", cents: 7000, count: 2 }]), "donations of today: " + JSON.stringify(a.donations));
  expect(f.donations.length === 2 && f.disputes.opened === 2 && f.disputes.open === 1, JSON.stringify(f));
  expect((await call("GET", q(), "adminA")).status === 403, "a school's admin reads the console's figures");
});

await check("the help log: a school's admins see who started each session, who helped whom and every change with its time; nobody else does; it outlives the accounts", async () => {
  const s = await start("adminA", "ad2"); await permit(s, "ad2", "adminA", "settings");
  ok(await as(s.token, "PATCH", `/schools/${u("sA")}`, "ad2", { description: "changed by a helper" }), "a change"); await new Promise((r) => setTimeout(r, 300));
  await call("POST", `/help/sessions/${s.id}/stop`, "ad2", {});
  const off = ok(await ask("adminA", "ad2", "offer"), "offer", 201), st = ok(await call("POST", "/help/sessions", "par", { kind: "request", personId: u("tA"), category: "grades", topic: "PRIVATE WORDS", shots: [PNG] }), "a student asks", 201);
  const log = ok(await call("GET", "/help/log", "own"), "the owner opens it"), text = JSON.stringify(log), by = (id) => log.sessions.find((x) => x.id === id);
  expect(log.sessions.length === 3 && by(s.id).kind === "request" && by(s.id).startedBy === by(s.id).helped && by(s.id).helper === "Ada Second", text);
  expect(by(s.id).actions.length === 1 && by(s.id).actions[0].verb === "changed" && !!by(s.id).actions[0].at, "what was done: " + text);
  expect(by(off.id).kind === "offer" && by(off.id).startedBy === by(off.id).helper, "who offered: " + text);
  expect(by(st.id).category === "grades" && !/PRIVATE WORDS|iVBOR/.test(text), "the log gives away the note or the picture");
  for (const w of ["s1", "tA", "par", "adminB", "both", "sup", "super", "orph"]) { const r = await call("GET", "/help/log", w); expect(r.status >= 400 || !r.json.sessions.length, `${w} reads Alpha's log: ${show(r)}`); }
  const s2 = await start("s1", "tA"); expect((await as(s2.token, "GET", "/help/log", "tA")).status === 403, "read through a student's account"); await call("POST", `/help/sessions/${s2.id}/stop`, "s1", {});
  for (const w of ["adminA", "ad2"]) expect(ok(await call("GET", `/help/sessions/${s.id}/actions`, w), "their own").length === 1, w);
  expect((await call("GET", `/help/sessions/${s.id}/actions`, "own")).status === 404, "another's session by id");
  expect(one(`select count(*) from platform_audit_log where school_id='${u("sA")}' and action in ('help_requested','help_offered','help_change') and performed_by is not null`) >= "4", "the audit log misses something");
  // The student's account goes while a request is open: it is closed, the words and picture go, who it was stays.
  const st2 = one(`select id from help_sessions where id='${st.id}'`); ok(await call("DELETE", `/super-admin/users/${u("par")}`, "super"), "the account is deleted");
  expect(one(`select status || ' ' || coalesce(topic, '-') || ' ' || (helped_id is null) || ' ' || (select count(*) from help_shots where session_id='${st2}') from help_sessions where id='${st2}'`) === "ended - true 0", "after the account is deleted: " + one(`select row_to_json(h) from help_sessions h where id='${st2}'`));
  const after = ok(await call("GET", "/help/log", "own"), "log after").sessions.find((x) => x.id === st.id); expect(after?.helped.length > 3 && after.startedBy === after.helped, "the name is gone: " + JSON.stringify(after));
});

/** A request as a program would send it: `p` exactly as written (fetch tidies an address), `drop` hangs up after so many ms. */
const raw = (method, p, who, body, h = {}, { drop = 0, absolute = false } = {}) => new Promise((resolve) => {
  const at = new URL(ctx.base), data = body ? JSON.stringify(body) : "";
  const q = http.request({ host: at.hostname, port: at.port, method, path: `${absolute ? `http://${at.host}` : ""}/api${p}`, agent: false, headers: { Authorization: `Bearer ${tokenFor(who)}`, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data), ...h } }, (r) => { let text = ""; r.on("data", (d) => (text += d)); r.on("end", () => resolve({ status: r.statusCode, text })); });
  q.on("error", () => resolve({ status: 0, text: "" }));
  q.end(data);
  if (drop) setTimeout(() => q.destroy(), drop);
});

await check("an address written oddly (#, a full address, a stray byte) doesn't get a helper, or anyone, past the rules", async () => {
  const s = await start("own", "adminA"); await permit(s, "adminA", "own", "people"); await permit(s, "adminA", "own", "settings");
  const role = () => one(`select role from profiles where id='${u("tA")}'`);
  for (const [what, tail, o] of [["#", "#", {}], ["# and more", "#/x", {}], ["a full address", "", { absolute: true }], ["a no-break space", "\u00a0", {}]]) {
    const r = await raw("PATCH", `/users/${u("tA")}/role${tail}`, "adminA", { role: "admin" }, H(s.token), o); expect(r.status >= 400 && role() === "teacher", `${what}: ${r.status}, the teacher is now ${role()}`);
    const m = await raw("GET", `/accounting/summary${tail}`, "adminA", null, H(s.token), o); expect(m.status >= 400, `${what}: money read with no permission: ${m.status}`);
  }
  // A feature the school switched off for students.
  sql(`insert into role_permissions (school_id, role, feature, is_enabled) values ('${u("sA")}', 'student', 'announcements', false) on conflict do nothing`);
  expect((await raw("GET", "/announcements#", "s1")).status >= 400, "a switched-off feature opened with #");
});

await check("a helper who hangs up before the answer is still in the log, and so is what they changed", async () => {
  const s = await start("adminA", "ad2");
  await raw("POST", "/courses", "ad2", { title: "Ghost", name: "Ghost" }, H(s.token), { drop: 5 });
  for (let i = 0; i < 40 && one("select count(*) from courses where title='Ghost'") === "0"; i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 600));
  expect(one("select count(*) from courses where title='Ghost'") === "1", "nothing was made: this check proves nothing");
  expect(one("select count(*) from help_actions") === "1" && one("select count(*) from platform_audit_log where action='help_change'") === "1" && one("select count(*) from school_change_log where path='/courses'") === "1", "changed without a trace");
});

await check("a thousand small changes don't push the one that matters out of the help log", async () => {
  const s = await start("adminA", "ad2");
  sql(`insert into help_actions (session_id, method, path, area, status) select '${u(s.id)}', 'PATCH', '/courses/x', 'learning', 200 from generate_series(1, 1200); insert into help_actions (session_id, method, path, area, status) values ('${u(s.id)}', 'DELETE', '/programs/x', 'delete', 200)`);
  const a = ok(await call("GET", "/help/log", "own"), "log").sessions[0].actions; expect(a.length === 1201 && a[1200].area === "programs" && a[1200].verb === "deleted", `${a.length} shown, the last: ${JSON.stringify(a.at(-1))}`);
});

await check("a platform supervisor viewing the school reads neither its help log nor its help rules; a super admin does", async () => {
  await start("adminA", "ad2");
  sql(`insert into platform_supervisor_permissions (user_id, permissions) values ('${u("sup")}', array['schools.view_inside']) on conflict (user_id) do update set permissions = excluded.permissions`);
  const inside = async (who) => ({ "X-View-Session": ok(await call("POST", `/super-admin/schools/${u("sA")}/view`, who, {}), "view", 201).token });
  const sup = await inside("sup"), boss = await inside("super");
  for (const p of ["/help/log", "/help/settings"]) { expect((await call("GET", p, "sup", undefined, sup)).status === 403, "supervisor " + p); ok(await call("GET", p, "super", undefined, boss), "super admin " + p); }
  const acts = async (who, h) => ok(await call("GET", "/activity-log", who, undefined, h), "activity").entries.filter((e) => e.action.startsWith("help_")).length;
  expect((await acts("sup", sup)) === 0 && (await acts("super", boss)) > 0 && (await acts("own")) > 0, "the activity log tells a supervisor who helped whom");
});

await check("a session left open in another school, or past its time, doesn't keep anyone from being helped", async () => {
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("own")}', '${u("sB")}', 'admin') on conflict do nothing`);
  for (const [what, leave] of [["moved to another school", `update profiles set school_id='${u("sB")}' where id='${u("own")}'`], ["time is up", `update help_sessions set expires_at = now() - interval '1 minute' where status='active'; update profiles set school_id='${u("sB")}' where id='${u("own")}'`]]) {
    sql(`delete from help_sessions; update profiles set school_id='${u("sA")}' where id='${u("own")}'`); fresh();
    await start("own", "adminA"); sql(leave); fresh();
    const r = ok(await ask("own", "adminB"), what + ": ask", 201); ok(await call("POST", `/help/sessions/${r.id}/accept`, "adminB", {}), what + ": accept");
  }
});

await check("no picture of the screen outlives the session: sent as it ends, or left behind when both closed their browsers", async () => {
  const noise = Array.from({ length: 40_000 }, () => Math.random().toString(36)).join("");
  const body = pack([{ type: 2, data: { node: { type: 0, childNodes: [], id: 1, noise } }, timestamp: 1 }]); let left = 0;
  for (let i = 0; i < 5; i++) {
    sql("delete from help_sessions"); fresh(); const s = await start("s1", "tA"); const send = () => call("POST", `/help/sessions/${s.id}/screen`, "tA", { body, full: true });
    await Promise.all([send(), send(), call("POST", `/help/sessions/${s.id}/stop`, "s1", {}), send(), send()]); left += Number(one("select count(*) from help_frames"));
  }
  expect(left === 0, left + " pictures left after the end");
  // Nobody comes back: the hourly run closes it and clears up; one still showing stays.
  const run = async () => ok(await call("POST", "/internal/run-scheduled", null, {}, { Authorization: "Bearer cron-secret-test", "X-Cron-Secret": "cron-secret-test" }), "run");
  sql("delete from help_sessions"); fresh(); const s = await start("s1", "tA");
  const old = `insert into help_frames (session_id, body, full_view, created_at) values ('${u(s.id)}', 'x', true, now() - interval '5 minutes')`;
  sql("delete from help_frames"); sql(old); await run(); expect(one("select count(*) from help_frames") === "1", "the picture of a helper who is there was taken away");
  sql("update help_sessions set helper_seen_at = now() - interval '5 minutes'"); await run(); expect(one("select count(*) from help_frames") === "0", "a picture stayed after the helper was gone");
  sql("update help_sessions set expires_at = now() - interval '10 minutes'"); await run(); expect(one("select status || ' ' || ended_reason || ' ' || (ended_at = expires_at) from help_sessions") === "ended expired true", "never closed");
});

await check("the owner's powers stay the owner's: a helper in their account can't use them, whatever was allowed", async () => {
  const s = await start("own", "adminA"); await permit(s, "adminA", "own", "settings"); await permit(s, "adminA", "own", "money");
  const a = await as(s.token, "PUT", `/schools/${u("sA")}/branding`, "adminA", { slug: "taken-over" }); expect(a.status === 403 && one(`select slug from schools where id='${u("sA")}'`) !== "taken-over", "web address: " + show(a));
  const b = await as(s.token, "PUT", "/admissions/payment-settings", "adminA", { enabled: true }); expect(b.status === 403, "admission payments: " + show(b));
});

await check("putting a student in a program and reading its list need the same yes as for a course", async () => {
  const s = await start("own", "adminA"); const x = "00000000-0000-4000-8000-0000000000aa";
  for (const [m, p, area] of [["GET", `/programs/${x}/students`, "people"], ["POST", `/programs/${x}/enroll-student`, "people"], ["POST", `/bulk/assignments/${x}/extensions`, "records"]]) { const r = await as(s.token, m, p, "adminA", m === "GET" ? undefined : {}); expect(refused(r, "help_permission") && r.json.area === area, `${m} ${p}: ${show(r)}`); }
  ok(await as(s.token, "GET", "/programs", "adminA"), "the programs themselves are open");
});

await check("no picture of the helper's screen, no help: nothing is opened or changed until it arrives, after a gap, or on a page too large to show; it goes on by itself", async () => {
  const r = ok(await ask("s1", "tA"), "ask", 201); ok(await call("POST", `/help/sessions/${r.id}/accept`, "tA", {}), "accept");
  const c = ok(await call("POST", `/help/sessions/${r.id}/code`, "s1", {}), "code"); const e = ok(await call("POST", `/help/sessions/${r.id}/enter`, "tA", { code: c.code }), "enter");
  const s = { id: r.id, token: e.token }; const opens = () => as(s.token, "GET", "/courses/my", "tA"); const changes = () => as(s.token, "PUT", "/users/me/locale", "tA", { locale: "fr" });
  const paused = async (what) => { for (const x of [await opens(), await changes()]) expect(refused(x, "help_no_screen"), `${what}: ${show(x)}`); const w = ok(await call("GET", `/help/sessions/${s.id}/watch?frames=0`, "s1"), "watch"); expect(w.status === "active" && w.picture === false, `${what}: the person isn't told: ${JSON.stringify(w)}`); };
  const goes = async (what) => { ok(await opens(), what); expect((await changes()).json?.code === "help_permission", what + ": a change"); expect(ok(await call("GET", `/help/sessions/${s.id}/watch?frames=0`, "s1"), "watch").picture === true, what + ": the person isn't told"); };
  await paused("before the first picture"); ok(await as(s.token, "GET", "/auth/me", "tA"), "who the tab belongs to (it can't start without)");
  ok(await screen(s, "tA", {}), "empty"); await paused("a tab that says it's there and sends nothing");
  ok(await screen(s, "tA", { body: MOVE }), "changes"); await paused("changes to a page that was never shown");
  expect(ok(await screen(s, "tA"), "page").picture === true, "the helper isn't told"); await goes("with a picture");
  sql("update help_sessions set helper_screen_at = now() - interval '20 seconds'"); fresh(); await goes("a slow phone: 20 seconds since the last one");
  sql("update help_sessions set helper_screen_at = now() - interval '31 seconds'"); fresh(); await paused("31 seconds without one");
  ok(await screen(s, "tA", { body: pack([{ type: 5, data: { tag: "still", payload: {} }, timestamp: 9 }]) }), "still"); await goes("nothing moved, and it says so");
  expect(ok(await screen(s, "tA", { tooLarge: true }), "too large").picture === false, "the helper isn't told"); fresh(); await paused("a page too large to show");
  ok(await screen(s, "tA"), "page"); await goes("another page"); expect((await screen(s, "tA", { body: gzipSync("[{" + " ".repeat(40_000_000)).toString("base64") })).status === 400, "a parcel the person's screen can't draw"); fresh(); await paused("a parcel that can't be drawn");
  // A yes for one deletion isn't used up by a try that was refused for the picture.
  ok(await screen(s, "tA"), "page"); await permit(s, "tA", "s1", "delete"); ok(await screen(s, "tA", { tooLarge: true }), "too large"); fresh();
  expect(refused(await as(s.token, "DELETE", "/terms/x", "tA"), "help_no_screen") && one("select status from help_grants where area='delete'") === "allowed", "the yes was used up");
});

await check("a session ends as soon as its reason is gone: the student or the parent's child left the teacher's course, another teacher took it, or either of the two has another role", async () => {
  const ways = [
    ["the student dropped the course", "s1", "tA", () => `update course_enrollments set status='dropped' where student_id='${u("s1")}' and course_id='${u("cA")}'`],
    ["the student was taken off the course", "s1", "tA", () => `delete from course_enrollments where student_id='${u("s1")}' and course_id='${u("cA")}'`],
    ["the parent's child dropped it", "par", "tA", () => `update course_enrollments set status='dropped' where student_id='${u("s1")}' and course_id='${u("cA")}'`],
    ["another teacher has the course", "s1", "tA", () => `update courses set teacher_id='${u("tA2")}' where id='${u("cA")}'`],
    ["the helper became an admin", "s1", "tA", () => `update school_memberships set role='admin' where user_id='${u("tA")}'; update profiles set role='admin' where id='${u("tA")}'`],
    ["the student became staff", "s1", "adminA", () => `update school_memberships set role='staff' where user_id='${u("s1")}'; update profiles set role='staff' where id='${u("s1")}'`],
    ["the helper left the school", "s1", "tA", () => `delete from school_memberships where user_id='${u("tA")}'; update profiles set school_id=null where id='${u("tA")}'`],
  ];
  const over = [];
  for (const [what, helped, helper, end] of ways) for (const step of ["request", "accept", "code", "enter", "use"]) {
    ctx.seed(); fresh(); globalThis.__clearProfileCache?.();
    if (step === "request") { sql(end()); fresh(); if (!/role|became|left the school/.test(what)) { const x = await ask(helped, helper); if (!refused(x, "help_not_allowed")) over.push(`${what}: asked anyway ${x.status}`); } continue; }
    let r; let token; let code;
    if (step === "use") { const s = await start(helped, helper); r = s; token = s.token; ok(await as(token, "GET", "/courses/my", helper), what + ": before"); }
    else { r = ok(await ask(helped, helper), "ask", 201); if (step !== "accept") ok(await call("POST", `/help/sessions/${r.id}/accept`, helper, {}), "accept"); if (step === "enter") code = ok(await call("POST", `/help/sessions/${r.id}/code`, helped, {}), "code").code; }
    sql(end()); fresh();
    const x = step === "use" ? await as(token, "PUT", "/users/me/locale", helper, { locale: "fr" }) : step === "code" ? await call("POST", `/help/sessions/${r.id}/code`, helped, {}) : await call("POST", `/help/sessions/${r.id}/${step}`, helper, step === "enter" ? { code } : {});
    if (x.status < 400) over.push(`${what}: ${step} ${x.status}`);
    if (one(`select status || ' ' || coalesce(ended_reason, '') from help_sessions where id='${u(r.id)}'`) !== "ended access" && !/left the school/.test(what)) over.push(`${what}: ${step} left it ${one(`select status || ' ' || coalesce(ended_reason, '') from help_sessions where id='${u(r.id)}'`)}`);
  }
  expect(!over.length, over.join(" | "));
});

await check("figures on open pages wait for the yes too: marks and feedback on a student's dashboard and assignments, work to grade on a teacher's, people and applications on an admin's", async () => {
  sql(`insert into assignments (id, course_id, title, is_published, points_possible, due_date) values (gen_random_uuid(), '${u("cA")}', 'Essay', true, 100, now() + interval '3 days');
       insert into submissions (assignment_id, student_id, status, grade, raw_grade, feedback, graded_at) select id, '${u("s1")}', 'graded', 77, 81, 'QX_FEEDBACK', now() from assignments where title='Essay';
       insert into submissions (assignment_id, student_id, status) select id, '${u("s2")}', 'submitted' from assignments where title='Essay';
       insert into student_applications (school_id, status, applicant_first_name, applicant_last_name, applicant_email, email_verified_at) values ('${u("sA")}', 'submitted', 'Ann', 'Applicant', 'ann@x.test', now())`);
  const id = one("select id from assignments where title='Essay'"); const marks = (j) => /QX_FEEDBACK|\b77\b|\b81\b|"graded"|Assignment graded/.test(JSON.stringify(j).replace(/"(id|dueDate|originalDueDate|submittedAt|createdAt)":"[^"]*"/g, "")); const leaks = [];
  const s = await start("s1", "tA"); const pages = ["/dashboard/student/stats", `/assignments/${id}`, `/courses/${u("cA")}/assignments`];
  for (const p of pages) { const j = ok(await as(s.token, "GET", p, "tA"), p); if (marks(j) || j.averageGrade || (Array.isArray(j) && j.some((a) => a.gradedAt || a.grade !== null)) || j.gradedAt) leaks.push(`student ${p}: ${JSON.stringify(j).slice(0, 300)}`); expect(marks(ok(await call("GET", p, "s1"), "own " + p)), `the student no longer sees their own marks: ${p}`); }
  await permit(s, "tA", "s1", "records"); for (const p of pages) expect(marks(ok(await as(s.token, "GET", p, "tA"), p)), "still hidden after the yes: " + p);
  ok(await call("POST", `/help/sessions/${s.id}/stop`, "tA", {}), "stop");
  const t2 = await start("tA", "adminA"); const t = ok(await as(t2.token, "GET", "/dashboard/teacher/stats", "adminA"), "teacher"); if (t.pendingGrading || t.recentActivity.length) leaks.push("teacher: " + JSON.stringify(t)); expect(t.totalCourses === 1, "courses are open");
  expect(ok(await call("GET", "/dashboard/teacher/stats", "tA"), "own").pendingGrading === 1, "the teacher no longer sees their own"); await permit(t2, "adminA", "tA", "records"); expect(ok(await as(t2.token, "GET", "/dashboard/teacher/stats", "adminA"), "teacher").pendingGrading === 1, "hidden after the yes");
  ok(await call("POST", `/help/sessions/${t2.id}/stop`, "adminA", {}), "stop");
  const a2 = await start("own", "adminA"); const a = ok(await as(a2.token, "GET", "/dashboard/admin/stats", "adminA"), "admin"); if (a.totalStudents || a.totalTeachers || a.pendingApplications || /application/.test(JSON.stringify(a.recentActivity))) leaks.push("admin: " + JSON.stringify(a)); expect(a.totalCourses === 2, "courses are open");
  for (const p of ["/programs/deleted", `/courses/${u("cA")}/audit-log`]) { const x = await as(a2.token, "GET", p, "adminA"); if (!refused(x, "help_permission")) leaks.push(p + " " + x.status); }
  await permit(a2, "adminA", "own", "people"); expect(ok(await as(a2.token, "GET", "/dashboard/admin/stats", "adminA"), "admin").totalStudents > 0, "hidden after the yes");
  expect(!leaks.length, leaks.join(" | "));
});

await check("a change that breaks off with a server error is in the log, marked as failed; one that was refused isn't there", async () => {
  sql(`insert into help_settings (school_id, areas) values ('${u("sA")}', '{"settings":"open"}')`); const s = await start("adminA", "ad2");
  sql(`insert into assignments (id, course_id, title, is_published) values (gen_random_uuid(), '${u("cA")}', 'Breaks', true)`);
  const id = one("select id from assignments where title='Breaks'"); await permit(s, "ad2", "adminA", "delete");
  // An assignment goes with everything in it or not at all (deleted-graded-work.sql).
  ctx.allow500(); sql(`create or replace function qx_break() returns trigger language plpgsql as $f$ begin raise exception 'broken for a test'; end $f$; create trigger qx_break before delete on assignments for each row execute function qx_break()`);
  let r; try { r = await as(s.token, "DELETE", `/assignments/${id}`, "ad2"); } finally { sql("drop trigger qx_break on assignments; drop function qx_break()"); }
  expect(r.status >= 500 && one(`select count(*) from assignments where id='${id}'`) === "1", "not a change that broke off: " + show(r)); expect((await as(s.token, "POST", "/terms", "ad2", {})).status === 400, "an empty term"); ok(await as(s.token, "POST", "/terms", "ad2", { name: "Fine", startDate: "2027-01-01", endDate: "2027-03-01" }), "fine", 201); await new Promise((z) => setTimeout(z, 300));
  const acts = ok(await call("GET", `/help/sessions/${s.id}/watch`, "adminA"), "watch").actions; expect(acts.length === 2 && acts[1].failed === true && acts[0].failed === false, "what the person sees: " + JSON.stringify(acts));
  const log = ok(await call("GET", "/help/log", "own"), "log").sessions[0].actions; expect(log.length === 2 && log[0].failed === true && log[1].failed === false, "the school's log: " + JSON.stringify(log));
  expect(one("select count(*) from platform_audit_log where action='help_change' and metadata->>'failed'='true'") === "1", "the activity log");
});

await check("the school's activity log and School assist name both: the helper, and whose account it was", async () => {
  sql(`insert into help_settings (school_id, areas) values ('${u("sA")}', '{"people":"open"}')`); const s = await start("own", "adminA");
  ok(await as(s.token, "PATCH", `/users/${u("s2")}`, "adminA", { firstName: "Suzy" }), "change"); ok(await as(s.token, "POST", "/courses", "adminA", { title: "Chemistry", name: "Chemistry" }), "course", 201); await new Promise((z) => setTimeout(z, 400));
  // A row a route wrote itself, in the name of the account (as deleting or archiving does).
  sql(`insert into platform_audit_log (action, performed_by, school_id, metadata) values ('course_deleted', '${u("own")}', '${u("sA")}', jsonb_build_object('help_session', '${u(s.id)}', 'helped_by', '${u("adminA")}')), ('course_archived', '${u("own")}', '${u("sA")}', null)`);
  const both = (e) => /Ada Admin/.test(e.help?.helper ?? "") && /Olu Owner/.test(e.help?.account ?? "");
  const log = ok(await call("GET", "/activity-log", "ad2"), "log").entries; const made = log.filter((e) => ["help_change", "course_deleted"].includes(e.action)); expect(made.length >= 3 && made.every(both), JSON.stringify(made.map((e) => [e.action, e.performerName, e.help])));
  expect(log.find((e) => e.action === "course_archived").help === null, "the owner's own work is put on a helper");
  sql(`update help_sessions set helper_id=null where id='${u(s.id)}'`); expect(ok(await call("GET", "/activity-log", "ad2"), "log").entries.filter((e) => e.action === "course_deleted").every(both), "the helper's name went with their account (what deleting it does to the session)");
  expect(one(`select count(*) from school_change_log where help_session='${u(s.id)}'`) >= "1", "School assist's list doesn't know it was a helper");
});

await check("View as: the server knows it (renewed too), and such a session can't ask, accept, show the code, enter, answer, watch, stop or read the log; the person themself still can, and View as works as before", async () => {
  const via = (t, m, p, body) => fetch(`${ctx.base}${p}`, { method: m, headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json" }, ...(m === "GET" ? {} : { body: JSON.stringify(body ?? {}) }) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
  const viewed = async (who, by) => { const r = ok(await via(tokenFor(u(by)), "POST", `/admin/impersonate/${u(who)}`), `view ${who}`); expect(!r.emailOtp, "the one-time link still goes to the browser, which could redeem it unseen"); expect(r.session?.access_token && r.session.refresh_token, "no session: " + JSON.stringify(r).slice(0, 200)); return r.session; };
  const v = await viewed("s1", "adminA"); const me = await via(v.access_token, "GET", "/auth/me"); const theirs = await via(v.access_token, "GET", "/courses/my"); expect(me.status === 200 && me.json.role === "student" && theirs.status === 200 && theirs.json.length > 0, `View as doesn't open the account: ${show(me)} ${show(theirs)}`);
  const gw = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL; const again = await (await fetch(`${gw}/auth/v1/token?grant_type=refresh_token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: v.refresh_token }) })).json(); expect(again.access_token && again.access_token !== v.access_token, "not renewed: " + JSON.stringify(again).slice(0, 200));
  for (const t of [v.access_token, again.access_token]) {
    sql("delete from help_sessions"); fresh(); const no = async (what, m, p, b) => { const r = await via(t, m, p, b); expect(refused(r, "help_view_as"), `${what}: ${show(r)}`); };
    await no("asked", "POST", "/help/sessions", { kind: "request", personId: u("adminA"), topic: "x", category: "grades" }); expect(one("select count(*) from help_sessions") === "0", "a request was made");
    const r = ok(await ask("s1", "adminA"), "the student asks", 201); ok(await call("POST", `/help/sessions/${r.id}/accept`, "adminA", {}), "accept"); await no("the code", "POST", `/help/sessions/${r.id}/code`);
    const c = ok(await call("POST", `/help/sessions/${r.id}/code`, "s1", {}), "code"); const e = ok(await call("POST", `/help/sessions/${r.id}/enter`, "adminA", { code: c.code }), "enter"); ok(await screen(r, "adminA"), "screen"); ok(await call("POST", `/help/sessions/${r.id}/ask`, "adminA", { area: "records" }), "ask");
    await no("answered for them", "POST", `/help/sessions/${r.id}/answer`, { area: "records", allow: true }); await no("watched for them", "GET", `/help/sessions/${r.id}/watch`); await no("stopped it", "POST", `/help/sessions/${r.id}/stop`); await no("their pictures", "GET", `/help/sessions/${r.id}/shots`);
    const l = await via(t, "GET", "/help/sessions"); expect(l.status === 200 && l.json.viewAs === "admin" && l.json.sessions.length === 0, "the list: " + show(l)); expect(refused(await as(e.token, "GET", "/accounting/summary", "adminA"), "help_permission"), "the helper still works");
  }
  // As the helper: accepting, entering, and a token that was already given.
  sql("delete from help_sessions"); fresh(); const t = await viewed("tA", "adminA"); const r = ok(await ask("s1", "tA"), "ask", 201); expect(refused(await via(t.access_token, "POST", `/help/sessions/${r.id}/accept`), "help_view_as"), "accepted for the teacher");
  ok(await call("POST", `/help/sessions/${r.id}/accept`, "tA", {}), "accept"); const c = ok(await call("POST", `/help/sessions/${r.id}/code`, "s1", {}), "code"); expect(refused(await via(t.access_token, "POST", `/help/sessions/${r.id}/enter`, { code: c.code }), "help_view_as"), "entered as the teacher");
  const e = ok(await call("POST", `/help/sessions/${r.id}/enter`, "tA", { code: c.code }), "enter"); ok(await screen(r, "tA"), "screen"); const x = await fetch(`${ctx.base}/courses/my`, { headers: { Authorization: `Bearer ${t.access_token}`, "X-Help-Session": e.token } }); expect(x.status === 403, "the teacher's token used from a View as: " + x.status);
  // A tester looking through an admin's account reads no log; a super admin may.
  sql(`update profiles set test_mode_enabled=true, test_mode_admin_access=true where id='${u("s2")}'`); const q = await viewed("ad2", "s2"); expect(refused(await via(q.access_token, "GET", "/help/log"), "help_view_as") && refused(await via(q.access_token, "GET", "/help/settings"), "help_view_as"), "a tester read the log");
  const z = await viewed("ad2", "super"); expect((await via(z.access_token, "GET", "/help/log")).status === 200, "a super admin can't read the log");
  expect(one("select count(*) from view_as_sessions") >= "4" && !(await call("GET", "/help/sessions", "s1")).json.viewAs, "the person's own session is taken for a view");
});

await check("whose name stands on what is opened during a help session (lib/peopleWatch.ts): the helper's, not the person's whose account it is", async () => {
  const s = await start("tA", "adminA");
  const looked = [];
  globalThis.__peopleWatched = (w) => looked.push(w);
  try {
    for (const p of ["/users?role=student", `/courses/${u("cA")}/students`]) {
      let r = await as(s.token, "GET", p, "adminA");
      if (r.json?.area) { await permit(s, "adminA", "tA", r.json.area); r = await as(s.token, "GET", p, "adminA"); }
      expect(r.status === 200, `${p}: ${show(r)}`);
    }
    ok(await call("GET", "/users?role=student", "tA"), "the teacher themself");
    await ctx.settle(100);
  } finally { globalThis.__peopleWatched = undefined; }
  expect(looked.length >= 2 && looked.at(-1).account === u("tA") && looked.slice(0, -1).every((w) => w.account === u("adminA")), JSON.stringify(looked));
});

await check("not for yourself, from someone else's screen: an admin helping another one can't confirm, refuse or put back their own Zelle payment (as the student or as the payer); somebody else's they can, and the owner their own", async () => {
  const rep = (payer, student) => one(`insert into manual_payment_reports (school_id, payer_id, student_id, purpose, amount_cents, currency, memo_code, status) values ('${u("sA")}', '${u(payer)}', '${u(student)}', 'tuition', 100, 'usd', 'SQ-' || substr(md5(random()::text), 1, 6), 'pending') returning id`).split("\n")[0];
  const s = await start("adminA", "ad2");
  await permit(s, "ad2", "adminA", "money");
  for (const [payer, student] of [["ad2", "s1"], ["ad2", "ad2"], ["s1", "ad2"]]) {
    const id = rep(payer, student);
    for (const [what, body] of [["confirm", {}], ["reject", { reason: "nothing arrived" }], ["reopen", { reason: "a mistake" }]]) {
      const r = await as(s.token, "POST", `/accounting/zelle/reports/${id}/${what}`, "ad2", body);
      expect(refused(r, "own_record"), `${what}, paid by ${payer} for ${student}: ${show(r)}`);
    }
    expect(one(`select status from manual_payment_reports where id = '${id}'`) === "pending", "it changed");
  }
  const other = await as(s.token, "POST", `/accounting/zelle/reports/${rep("s1", "s1")}/reject`, "ad2", { reason: "nothing arrived" });
  expect(other.status === 200, `somebody else's: ${show(other)}`);
  const own = await call("POST", `/accounting/zelle/reports/${rep("own", "own")}/reject`, "own", { reason: "nothing arrived" });
  expect(own.status === 200, `the owner's: ${show(own)}`);
});

process.exit(ctx.finish() ? 1 : 0);
