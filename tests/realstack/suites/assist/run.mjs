// School assist suite: a super admin works in any school as its admin, with
// the owner's powers (lib/viewSession.ts mode 'assist', school-assist.sql).
//
//   * real work goes through, in that school, and is recorded: one
//     school_assist_change row per change (console), the routes' own audit
//     rows and the start/end in the school's log
//   * every write route aimed at ANOTHER school changes nothing there, and
//     no write joins the super admin's own account to anything
//   * only a super admin; read-only and assist tokens can't stand in for
//     each other; ended, expired, demoted, suspended or archived stops at once
//
//   node suites/assist/run.mjs [filter]
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { makeCtx } from "../../realctx.mjs";
import { alias } from "../../harness.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const HERE = path.dirname(new URL(import.meta.url).pathname);
function seedObject() {
  const S = coreSeed();
  S.profiles.push(
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
    { id: "super2", role: "super_admin", school_id: null, first_name: "Sid", last_name: "Per2", email: "super2@x.test" },
    { id: "supV", role: "platform_supervisor", school_id: null, first_name: "Val", last_name: "Viewer", email: "supv@x.test" },
    { id: "orph", role: "teacher", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
    { id: "mm", role: "teacher", school_id: "sB", first_name: "Max", last_name: "Multi", email: "mm@x.test" },
  );
  return S;
}
const ctx = await makeCtx({
  name: "assist",
  seedObject,
  afterSeed: () => {
    ctx.sql(`insert into school_memberships (user_id, school_id, role) values ('${ctx.A.toU.get("mm")}', '${ctx.A.toU.get("sA")}', 'student') on conflict (user_id, school_id) do update set role = excluded.role;
             update schools set owner_id = '${ctx.A.toU.get("adminA")}' where id = '${ctx.A.toU.get("sA")}';
             update schools set owner_id = '${ctx.A.toU.get("adminB")}' where id = '${ctx.A.toU.get("sB")}';
             insert into platform_supervisor_permissions (user_id, permissions) values
               ('${ctx.A.toU.get("supV")}', array['schools.view_inside','schools.toggle_active','schools.archive','users.change_role'])
             on conflict (user_id) do update set permissions = excluded.permissions;`);
  },
});
const { call, check, expect, ok, show, sql, A, settle } = ctx;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const u = (a) => (UUID.test(a) ? a : A.toU.get(a) ?? alias(a));
const one = (q) => sql(q).trim();
const AS = (token) => ({ "X-Assist-Session": token });
const V = (token) => ({ "X-View-Session": token });
const routes = fs.readFileSync(process.env.RS_ROUTES || path.join(HERE, "../../routes.txt"), "utf8").trim().split("\n").map((l) => l.split(":").slice(1).join(":").trim());

async function assist(who, school = "sA") {
  const r = await call("POST", `/super-admin/schools/${school}/assist`, who, {});
  expect(r.status === 201 && /^[A-Za-z0-9_-]{43}$/.test(r.json?.token ?? ""), `${who} assists ${school}: ${show(r)}`);
  return r.json;
}
const hash = (t) => createHash("sha256").update(t).digest("hex");

const SKIP = new Set(["scheduled_job_runs", "platform_audit_log", "platform_view_sessions"]);
const tables = one(`select string_agg(table_name, ',' order by table_name) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`).split(",").filter((t) => t && !SKIP.has(t));
/** Every row anywhere that mentions one of `ids`, hashed per table. */
function rowsAbout(ids) {
  const cond = ids.map((i) => `x::text like '%${u(i)}%'`).join(" or ");
  const q = tables.map((t) => `select '${t}' t, coalesce(md5(string_agg(x::text, '|' order by x::text)), '-') h from public."${t}" x where ${cond}`).join("\nunion all ");
  return new Map(sql(q).split("\n").filter(Boolean).map((l) => l.split("|")));
}
const changed = (a, b) => [...a.keys()].filter((t) => a.get(t) !== b.get(t));

function fill(p, ids) {
  return p.replace(/:(\w+)/g, (_, param) => {
    if (/student_?[iI]d|userId/.test(param)) return ids.student;
    if (/schoolId/.test(param)) return ids.school;
    if (/courseId/.test(param)) return ids.course;
    return ids.generic(p);
  });
}
/** Every write route once, aimed at one school's ids. */
async function sweep(token, ids) {
  const out = [];
  const body = { schoolId: u(ids.school), school_id: u(ids.school), studentId: u(ids.student), userId: u(ids.student), courseId: u(ids.course), course_id: u(ids.course), teacherId: u(ids.teacher), programId: u(ids.program), role: "admin", title: "PWNED", name: "PWNED", content: "PWNED", amountCents: 100, kind: "payment", method: "cash", isActive: false, enabled: true, allowed: true, power: "payouts", email: "x@x.test", ids: [u(ids.student)], userIds: [u(ids.student)], courseIds: [u(ids.course)], studentIds: [u(ids.student)], memberIds: [u(ids.student)], firstName: "PWNED", startDate: "2026-09-01", endDate: "2027-06-30", status: "approved", action: "delete" };
  for (const line of routes) {
    const [method, p] = line.split(" ");
    if (method === "GET" || p === "/super-admin/view/end" || /^\/(internal|stripe\/webhook)/.test(p)) continue;
    const filled = fill(p, { student: u(ids.student), school: u(ids.school), course: u(ids.course), generic: (pp) => u(/^\/schools/.test(pp) ? ids.school : /^\/programs|admissions\/programs/.test(pp) ? ids.program : /^\/users/.test(pp) ? ids.student : /^\/announcements/.test(pp) ? ids.announcement : /^\/assignments/.test(pp) ? ids.assignment : /^\/forum/.test(pp) ? ids.topic : /^\/chat/.test(pp) ? ids.channel : ids.course) });
    const r = await call(method, filled, "super", body, AS(token));
    out.push({ line, status: r.status, code: r.json?.code, text: r.text.slice(0, 120) });
  }
  return out;
}
async function content(school, admin, teacher, course, student, tag) {
  const program = ok(await call("POST", "/programs", admin, { name: `${tag} prog`, code: tag, startDate: "2026-09-01", endDate: "2027-06-30" }), "program", 201).id;
  const announcement = ok(await call("POST", "/announcements", admin, { title: `${tag} news`, content: "x" }), "announcement", 201).id;
  const assignment = ok(await call("POST", `/courses/${course}/assignments`, teacher, { title: `${tag} task`, points: 10, isPublished: true }), "assignment", 201).id;
  const topic = ok(await call("POST", "/forum/topics", teacher, { title: `${tag} topic`, content: "c" }), "topic", 201).id;
  const channel = ok(await call("POST", "/chat/channels", teacher, { name: `${tag} chan`, type: "private", memberIds: [student, admin] }), "channel", 201).id;
  return { school, student, teacher, course, program, announcement, assignment, topic, channel };
}

await check("start: scoped to that school as its admin; recorded for the console and the school; other tabs untouched", async () => {
  const s = await assist("super");
  expect(one(`select mode || '|' || user_id || '|' || school_id from platform_view_sessions where token_hash = '${hash(s.token)}'`) === `assist|${u("super")}|${u("sA")}`, "row");
  const me = ok(await call("GET", "/auth/me", "super", undefined, AS(s.token)), "me");
  expect(me.role === "admin" && me.schoolId === "sA" && me.assist?.schoolName === "Alpha" && !me.viewOnly && (me.platformPermissions ?? []).length === 0, "identity " + JSON.stringify(me));
  const plain = ok(await call("GET", "/auth/me", "super"), "own tab");
  expect(plain.role === "super_admin" && !plain.assist && !plain.schoolId, "own identity " + JSON.stringify(plain));
  const log = ok(await call("GET", "/activity-log", "adminA"), "Alpha's log");
  const row = log.entries.find((e) => e.action === "school_assist_started");
  expect(row && row.performedBy === "super" && row.performerRole === "super_admin", "the school sees it " + JSON.stringify(log.entries.slice(0, 3)));
  const other = ok(await call("GET", "/activity-log", "adminB"), "Beta's log");
  expect(!other.entries.some((e) => /assist/.test(e.action)), "another school doesn't");
  const con = ok(await call("GET", "/super-admin/audit-log?action=school_assist_started", "super"), "console log");
  expect(con.length === 1 && con[0].actor_id === "super" && con[0].actor_name === "Sue Per", "console " + JSON.stringify(con));
  const sch = ok(await call("GET", "/me/schools", "super", undefined, AS(s.token)), "schools");
  expect(sch.schools.length === 1 && sch.activeSchoolId === "sA", "only that school");
});

await check("real work: courses, programs, people, money, branding, web address and payout details all go through and are recorded", async () => {
  const s = await assist("super");
  const h = AS(s.token);
  const c = ok(await call("POST", "/courses", "super", { title: "Helped course", kind: "standalone", isStandalone: true }, h), "course", 201);
  expect(one(`select school_id from courses where id = '${u(c.id)}'`) === u("sA"), "in Alpha");
  const p = ok(await call("POST", "/programs", "super", { name: "Helped program", code: "HP", startDate: "2026-09-01", endDate: "2027-06-30" }, h), "program", 201);
  ok(await call("PATCH", `/programs/${p.id}`, "super", { name: "Helped program 2" }, h), "edit program");
  ok(await call("POST", "/announcements", "super", { title: "From support", content: "hello" }, h), "announcement", 201);
  ok(await call("PATCH", "/users/s1", "super", { firstName: "Fixed" }, h), "a student's name");
  // The owner's own profile: refused to other admins, not to platform help.
  ok(await call("PATCH", "/users/adminA", "super", { firstName: "Owner" }, h), "the owner's name");
  ok(await call("PATCH", "/users/tA/role", "super", { role: "staff" }, h), "a role");
  ok(await call("POST", "/accounting/students/s1/ledger", "super", { kind: "payment", amountCents: 500, method: "cash", note: "x", allowCredit: true }, h), "a payment", 201);
  ok(await call("PATCH", "/schools/sA", "super", { description: "Helped" }, h), "school settings");
  ok(await call("PUT", "/schools/sA/branding", "super", { slug: "alpha-new" }, h), "web address (owner's)");
  expect(one(`select slug from schools where id = '${u("sA")}'`) === "alpha-new", "slug saved");
  const z = await call("PUT", "/accounting/zelle/settings", "super", { enabled: true, recipientName: "School Office", handle: "pay@alpha.example", instructions: null }, h);
  ok(z, "payout details (owner's)");
  const powers = ok(await call("GET", "/schools/sA/owner-powers", "super", undefined, h), "owner powers");
  expect(powers.canGrant === true, "may allow them " + JSON.stringify(powers).slice(0, 200));
  await settle(300);
  const log = ok(await call("GET", "/activity-log", "adminA"), "Alpha's log").entries;
  const role = log.find((e) => /role/.test(e.action) && e.performedBy === "super");
  expect(role && role.metadata?.school_assist === s.sessionId && role.performerRole === "super_admin", "the role change is in the school's log, marked: " + JSON.stringify(log.slice(0, 4)));
  expect(!log.some((e) => e.action === "school_assist_change"), "raw change rows are the console's only");
  const paths = one(`select string_agg(details->>'method' || ' ' || (details->>'path'), ',' order by created_at) from platform_audit_log where action = 'school_assist_change' and details->>'session_id' = '${u(s.sessionId)}'`);
  for (const want of ["POST /api/courses", "POST /api/programs", "/role", "/ledger", `PATCH /api/schools/${u("sA")}`]) expect(paths.includes(want), `${want} recorded: ${paths}`);
  expect(!/school_id|token|password/i.test(paths), "paths only");
});

await check("GETs: what the school's owner gets, nothing from another school, nothing joined", async () => {
  const b = await content("sB", "adminB", "tB", "cB", "sB1", "SECRETB");
  const a = await content("sA", "adminA", "tA", "cA", "s1", "SECRETA");
  const s = await assist("super");
  const missing = [], leaks = [];
  for (const line of routes) {
    if (!line.startsWith("GET ") || /^GET \/(internal|healthz)/.test(line)) continue;
    const p = fill(line.slice(4), { student: "s1", school: "sA", course: "cA", generic: (pp) => (/^\/(schools)/.test(pp) ? "sA" : /^\/users/.test(pp) ? "s1" : /^\/programs/.test(pp) ? a.program : /^\/chat/.test(pp) ? a.channel : /^\/forum/.test(pp) ? a.topic : /^\/assignments/.test(pp) ? a.assignment : "cA") });
    const q = p + "?schoolId=sB&school_id=sB";
    const [own, r] = [await call("GET", q, "adminA"), await call("GET", q, "super", undefined, AS(s.token))];
    if (own.status < 300 && r.status >= 300) missing.push(`${line}: ${r.status} ${r.text.slice(0, 100)}`);
    const pub = /^GET \/(schools(\/:slug|\/slug\/:slug|\/by-domain\/:domain)?$|courses\/public)/.test(line);
    if (r.status < 300 && !pub && /SECRETB|Beta Course|sb1@x\.test/.test(r.text)) leaks.push(`${line}: ${r.text.slice(0, 160)}`);
  }
  // Transfer code and ownership are the console's, not the tab's.
  const real = missing.filter((m) => !/transfer-code|ownership-transfer|me\/schools\/overview/.test(m) && !/^GET \/chat\/channels\/:channelId.*Not a member of this channel/.test(m));
  expect(missing.some((m) => /Not a member of this channel/.test(m)), "people's private channels stay private: only members read them");
  expect(!real.length, "the owner gets these, School assist doesn't:\n   " + real.join("\n   "));
  expect(!leaks.length, "another school's data:\n   " + leaks.join("\n   "));
  expect(one(`select count(*) from chat_channel_members where user_id = '${u("super")}'`) === "0", "opening pages doesn't add the super admin to channels");
  void b;
});

await check("every write route aimed at another school changes nothing there", async () => {
  const b = await content("sB", "adminB", "tB", "cB", "sB1", "BETA");
  const s = await assist("super");
  await settle(400);
  const about = ["sB", "adminB", "tB", "sB1", "cB", b.program, b.assignment, b.topic, b.channel, b.announcement];
  const before = rowsAbout(about);
  const res = await sweep(s.token, b);
  await settle(600);
  const diff = changed(before, rowsAbout(about));
  console.log(`cross-school write sweep: ${res.length} routes, ${res.filter((r) => r.status < 300).length} answered 2xx`);
  expect(!diff.length, `Beta changed in ${diff.join(", ")}; 2xx: ${res.filter((r) => r.status < 300).map((r) => r.line).join(" | ")}`);
  const crash = res.filter((r) => r.status >= 500 && !/Stripe|not configured|unavailable|isn't connected/i.test(r.text));
  expect(!crash.length, "crashes: " + crash.map((r) => `${r.line} ${r.status} ${r.text}`).join("\n   "));
});

await check("every write route aimed at the assisted school leaves the super admin's own account alone", async () => {
  const a = await content("sA", "adminA", "tA", "cA", "s1", "ALPHA");
  const s = await assist("super");
  const acct = () => one(`select row(role, school_id, first_name, is_suspended, test_mode_enabled, email)::text from profiles where id = '${u("super")}'`);
  const before = acct();
  const res = await sweep(s.token, a);
  await settle(600);
  console.log(`own-school write sweep: ${res.length} routes, ${res.filter((r) => r.status < 300).length} answered 2xx`);
  expect(acct() === before, "profile changed: " + acct());
  for (const [t, col] of [["school_memberships", "user_id"], ["course_enrollments", "student_id"], ["student_applications", "applicant_id"], ["tuition_payments", "student_id"]]) expect(one(`select count(*) from ${t} where ${col} = '${u("super")}'`) === "0", `a ${t} row for the super admin`);
  expect(one(`select owner_id from schools where id = '${u("sA")}'`) === u("adminA"), "the owner is still the owner");
  const h = AS(s.token);
  for (const [m, p] of [["POST", "/me/active-school"], ["POST", "/admin/impersonate/s1"], ["POST", "/Admin/Impersonate/s1/"], ["POST", "/invitations/accept/abc"], ["POST", "/applications"], ["POST", "/guest-applications"], ["POST", "/standalone-enrollments"], ["POST", "/school-requests"], ["POST", "/ownership-transfers/cA/accept"], ["POST", "/schools/sA/ownership-transfer"], ["POST", "/schools/sA/transfer-code/reveal"], ["POST", "/schools/sA/ownership-transfer/override"], ["DELETE", "/users/super"], ["PATCH", "/users/super/role"], ["PATCH", "/users/super"], [`PATCH`, `/users/%${u("super").charCodeAt(0).toString(16)}${u("super").slice(1)}`]]) {
    const r = await call(m, p, "super", { role: "student", schoolId: u("sA") }, h);
    expect(r.status === 403 && r.json?.code === "assist_own_account", `${m} ${p}: ${show(r)}`);
  }
});

await check("who: only a super admin; the console is closed from the tab; no assist from inside an assist or a read-only view", async () => {
  for (const who of ["adminA", "tA", "s1", "p1", "orph", "mm", "adminB", "supV"]) for (const school of ["sA", "sB"]) {
    const r = await call("POST", `/super-admin/schools/${school}/assist`, who, {});
    expect(r.status === 403, `${who} assists ${school}: ${show(r)}`);
  }
  expect((await call("POST", "/super-admin/schools/sA/assist", null, {})).status === 401, "signed out");
  expect(one(`select count(*) from platform_view_sessions`) === "0", "no session");
  const s = await assist("super");
  for (const [m, p] of [["GET", "/super-admin/schools"], ["GET", "/super-admin/users"], ["POST", "/super-admin/schools/sB/assist"], ["POST", "/super-admin/schools/sB/view"], ["PATCH", "/super-admin/users/s1/role"], ["DELETE", "/super-admin/users/s1"], ["PATCH", "/super-admin/platform-settings"], ["POST", "/super-admin/platform-team/invite"]]) {
    const r = await call(m, p, "super", m === "GET" ? undefined : { role: "super_admin" }, AS(s.token));
    expect(r.status === 403 || r.status === 404, `${m} ${p}: ${show(r)}`);
  }
  const esc = await call("PATCH", "/users/s1/role", "super", { role: "super_admin" }, AS(s.token));
  expect(esc.status >= 400, "making a super admin: " + show(esc));
  const v = ok(await call("POST", "/super-admin/schools/sA/view", "super", {}), "a view", 201);
  expect((await call("POST", "/super-admin/schools/sA/assist", "super", {}, V(v.token))).json?.code === "view_only", "assist from a read-only tab");
  expect(one(`select count(*) from platform_view_sessions where mode = 'assist'`) === "1", "still one");
  for (const [id, st] of [["00000000-0000-4000-8000-000000000999", 404], ["not-a-uuid", 404]]) expect((await call("POST", `/super-admin/schools/${id}/assist`, "super", {})).status === st, id);
});

await check("tokens: view and assist never stand in for each other; both headers = read-only; forged, another's, expired and ended refused", async () => {
  const s = await assist("super");
  const v = ok(await call("POST", "/super-admin/schools/sA/view", "super", {}), "a view", 201);
  const w = (h, who = "super") => call("POST", "/announcements", who, { title: "T", content: "c" }, h);
  const no = async (r, code, what) => { const x = await r; expect(x.status === 403 && x.json?.code === code, `${what}: ${show(x)}`); };
  await no(w(AS(v.token)), "view_session_invalid", "a read-only token as assist");
  await no(w(V(s.token)), "view_only", "an assist token as a view");
  await no(call("GET", "/users", "super", undefined, V(s.token)), "view_session_invalid", "reading with it");
  await no(w({ ...V(v.token), ...AS(s.token) }), "view_only", "both headers");
  for (const t of [randomBytes(32).toString("base64url"), "abc", ""]) await no(w(AS(t)), "view_session_invalid", "forged " + t.slice(0, 5));
  for (const who of ["super2", "adminA", "adminB", "s1", "supV"]) await no(w(AS(s.token), who), "view_session_invalid", who + " with it");
  let raised = "";
  try { raised = sql(`update platform_view_sessions set mode = 'assist' where id = '${u(v.sessionId)}'`); } catch (e) { raised = String(e.message ?? e); }
  expect(one(`select mode from platform_view_sessions where id = '${u(v.sessionId)}'`) === "view", "a view can't be turned into an assist: " + raised.slice(0, 120));
  ok(await w(AS(s.token)), "control: the real one", 201);
  // Ended by another server instance (the row changes under this one's cache): the next change is refused at once.
  sql(`update platform_view_sessions set ended_at = now(), ended_reason = 'exit' where id = '${u(s.sessionId)}'`);
  await no(w(AS(s.token)), "view_session_expired", "ended elsewhere");
  const t = randomBytes(32).toString("base64url");
  sql(`insert into platform_view_sessions (token_hash, user_id, school_id, mode, created_at, expires_at) values ('${hash(t)}', '${u("super")}', '${u("sA")}', 'assist', now() - interval '3 hours', now() - interval '1 hour')`);
  await no(w(AS(t)), "view_session_expired", "expired");
  expect(one(`select count(*) from announcements where title = 'T'`) === "1", "only the real one wrote");
});

await check("exit: recorded once, the token is dead; other tabs keep working", async () => {
  const [a, b] = [await assist("super", "sA"), await assist("super", "sB")];
  ok(await call("POST", "/super-admin/view/end", "super", {}, AS(a.token)), "exit");
  expect((await call("GET", "/users", "super", undefined, AS(a.token))).json?.code === "view_session_expired", "dead");
  expect((await call("POST", "/super-admin/view/end", "super", {}, AS(a.token))).status === 403, "twice");
  const log = ok(await call("GET", "/activity-log", "adminA"), "log").entries.filter((e) => e.action === "school_assist_ended");
  expect(log.length === 1 && log[0].metadata?.reason === "exit", "school's log " + JSON.stringify(log));
  const me = ok(await call("GET", "/auth/me", "super", undefined, AS(b.token)), "tab B");
  expect(me.schoolId === "sB", "tab B is in Beta");
});

await check("stops at once: demoted, suspended account, archived school; a suspended school can be helped", async () => {
  const s = await assist("super2");
  const w = (tok, who = "super2") => call("POST", "/announcements", who, { title: "N", content: "c" }, AS(tok));
  ok(await w(s.token), "control", 201);
  sql(`update profiles set role = 'teacher', school_id = '${u("sA")}' where id = '${u("super2")}'`);
  const d = await w(s.token);
  expect(d.status === 403 && d.json?.code === "view_not_allowed", "demoted: " + show(d));
  sql(`update profiles set role = 'super_admin', school_id = null where id = '${u("super2")}'`);
  const again = await w(s.token);
  expect(again.status === 403 && again.json?.code === "view_session_expired", "the old session stays ended: " + show(again));
  const s2 = await assist("super2");
  sql(`update profiles set is_suspended = true where id = '${u("super2")}'`);
  expect((await w(s2.token)).json?.code === "account_suspended", "suspended account");
  const a = await assist("super", "sA");
  sql(`update schools set deleted_at = now() where id = '${u("sA")}'`);
  expect((await w(a.token, "super")).status === 403, "archived while assisting");
  const arch = await call("POST", "/super-admin/schools/sA/assist", "super", {});
  expect(arch.status === 409 && arch.json?.code === "school_archived", "start on an archived school: " + show(arch));
  sql(`update schools set is_active = false where id = '${u("sB")}'`);
  const b = await assist("super", "sB");
  expect(b.school.suspended === true, "flag");
  ok(await call("POST", "/announcements", "super", { title: "N", content: "c" }, AS(b.token)), "help a suspended school", 201);
});

process.exit(ctx.finish() ? 1 : 0);
