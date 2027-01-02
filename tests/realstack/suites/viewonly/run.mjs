// View-only suite: "View school (read only)" for platform staff
// (lib/viewSession.ts, platform-view-sessions.sql) and the platform analytics
// per school / all schools (lib/platformAnalytics.ts, platform-analytics.sql).
//
//   * a viewing session grants every GET the school's own admin gets, in that
//     school only, and changes nothing: every non-GET route is refused while
//     viewing (database compared before/after), and so are the GETs that
//     write; no other school's data comes back
//   * expired, ended, forged, malformed and another account's tokens are
//     refused (never a fall-back to the account's own access); a viewing tab
//     can't start another view or View-as
//   * a supervisor needs schools.view_inside; revoking it ends the session;
//     school roles (admin, teacher, student, parent, orphan, multi-school
//     member) can't start one
//   * start and end are in the platform audit log
//   * analytics numbers equal known seeded values per school and in total,
//     and the schools' own balances / P&L / at-risk report; archived schools
//     are left out; only platform staff with analytics.view
//
//   node suites/viewonly/run.mjs [filter]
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
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "supA", role: "platform_supervisor", school_id: null, first_name: "Ana", last_name: "Lytics", email: "supa@x.test" },
    { id: "orph", role: "teacher", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
    { id: "mm", role: "teacher", school_id: "sB", first_name: "Max", last_name: "Multi", email: "mm@x.test" },
  );
  S.course_enrollments.push({ course_id: "cA", student_id: "mm", status: "active" });
  return S;
}

const ctx = await makeCtx({
  name: "viewonly",
  seedObject,
  afterSeed: () => {
    ctx.sql(`insert into school_memberships (user_id, school_id, role) values ('${ctx.A.toU.get("mm")}', '${ctx.A.toU.get("sA")}', 'student') on conflict (user_id, school_id) do update set role = excluded.role;
             insert into platform_supervisor_permissions (user_id, permissions) values
               ('${ctx.A.toU.get("supV")}', array['schools.view_inside']),
               ('${ctx.A.toU.get("sup")}', array['schools.toggle_active']),
               ('${ctx.A.toU.get("supA")}', array['analytics.view'])
             on conflict (user_id) do update set permissions = excluded.permissions;`);
  },
});
const { call, check, expect, ok, show, sql, A, emails, settle } = ctx;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// An alias the seed doesn't define (sC, cDel, ...) gets a fresh uuid of this check.
const u = (a) => (UUID.test(a) ? a : A.toU.get(a) ?? alias(a));
const one = (q) => sql(q).trim();
const V = (token) => ({ "X-View-Session": token });
const DAYMS = 86400000;
const day = (offset = 0) => new Date(Date.now() + offset * DAYMS).toISOString().slice(0, 10);
const today = day(0);
const SCHOOL_ROLES = ["adminA", "tA", "s1", "p1", "orph", "mm", "adminB"];

// The e-mail previews a viewing tab may open (lib/viewSession.ts VIEW_PREVIEWS), with what their pages send.
const PREVIEWS = {
  "/admissions/settings/preview": () => ({ details: { congratsMessage: "Welcome!" }, programId: null }),
  "/admissions/waitlist/preview": () => ({ title: null, message: null, emailSubject: null, emailMessage: "Soon", locale: "fr" }),
  "/parent-digest/preview": () => ({ studentId: u("s1"), settings: { customMessage: "Hello" } }),
  "/accounting/reminders/preview": () => ({ studentIds: [u("s1"), u("s2")], note: "Please pay", override: true }),
};

const ROUTES_FILE = process.env.RS_ROUTES || path.join(HERE, "../../routes.txt");
const routes = fs.readFileSync(ROUTES_FILE, "utf8").trim().split("\n").map((l) => l.split(":").slice(1).join(":").trim());

async function startView(who, school = "sA") {
  const r = await call("POST", `/super-admin/schools/${school}/view`, who, {});
  expect(r.status === 201 && typeof r.json?.token === "string", `${who} starts viewing ${school}: ${show(r)}`);
  return r.json;
}

// Every public table, every column: what changed between two snapshots.
// scheduled_job_runs is the background job clock (lib/scheduledJobs.ts), not a request's doing;
// platform_health_log counts jobs, mail and server errors for the console's Health page (lib/healthLog.ts).
const SNAP_SKIP = new Set(["scheduled_job_runs", "platform_health_log"]);
const allTables = one(`select string_agg(table_name, ',' order by table_name) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`).split(",").filter((t) => t && !SNAP_SKIP.has(t));
function snapshot() {
  const q = allTables.map((t) => `select '${t}' t, coalesce(md5(string_agg(x::text, '|' order by x::text)), '-') h from public."${t}" x`).join("\nunion all ");
  return new Map(sql(q).split("\n").filter(Boolean).map((l) => l.split("|")));
}
function changed(a, b) {
  return [...a.keys()].filter((t) => a.get(t) !== b.get(t));
}

function fill(p, ids) {
  return p.replace(/:(\w+)/g, (_, param) => {
    if (/student_?[iI]d|userId/.test(param)) return ids.student;
    if (/schoolId/.test(param)) return ids.school;
    if (/courseId/.test(param)) return ids.course;
    if (/slug/.test(param)) return "alpha";
    if (/entryId/.test(param)) return ids.entry ?? ids.generic(p);
    if (param === "id" || /Id$/.test(param)) return ids.generic(p);
    return ids.other;
  });
}

/** Alpha content (and Beta content marked SECRETB) for the sweeps. */
async function seedContent() {
  const a = ok(await call("POST", "/courses/cA/assignments", "tA", { title: "SECRETA assignment", points: 10, isPublished: true }), "assignment", 201);
  const sub = ok(await call("POST", `/assignments/${a.id}/submissions`, "s1", { content: "SECRETA essay" }), "submit", 201);
  const t = ok(await call("POST", "/forum/topics", "tA", { title: "SECRETA topic", content: "c" }), "topic", 201);
  const ch = ok(await call("POST", "/chat/channels", "tA", { name: "SECRETA chan", type: "private", memberIds: ["s1", "s2"] }), "chan", 201);
  const msg = ok(await call("POST", `/chat/channels/${ch.id}/messages`, "s1", { content: "SECRETA msg" }), "msg", 201);
  const prog = ok(await call("POST", "/programs", "adminA", { name: "SECRETA prog", code: "SA", startDate: "2026-09-01", endDate: "2027-06-30" }), "program", 201);
  const ann = ok(await call("POST", "/announcements", "adminA", { title: "SECRETA news", content: "x" }), "announcement", 201);
  const le = ok(await call("POST", "/accounting/students/s1/ledger", "adminA", { kind: "payment", amountCents: 100, method: "cash", note: "SECRETA", allowCredit: true }), "ledger", 201);
  ok(await call("POST", "/announcements", "adminB", { title: "SECRETB news", content: "x" }), "Beta announcement", 201);
  ok(await call("POST", "/forum/topics", "tB", { title: "SECRETB topic", content: "c" }), "Beta topic", 201);
  ok(await call("POST", "/accounting/students/sB1/ledger", "adminB", { kind: "payment", amountCents: 4242, method: "cash", note: "SECRETB", allowCredit: true }), "Beta ledger", 201);
  sql(`insert into attendance (course_id, student_id, session_date, status) values ('${u("cA")}', '${u("s1")}', '${today}', 'absent'), ('${u("cB")}', '${u("sB1")}', '${today}', 'present')`);
  return { a, sub, t, ch, msg, prog, ann, le };
}

function getRoutes() {
  return routes.filter((l) => l.startsWith("GET ") && !/^GET \/(internal|healthz)/.test(l));
}
function fillGet(line, c) {
  const ids = { courses: "cA", assignments: c.a.id, submissions: c.sub.id, "forum/topics": c.t.id, "chat/channels": c.ch.id, "chat/messages": c.msg.id, programs: c.prog.id, announcements: c.ann.id, users: "s1", students: "s1", receipts: c.le.entry.id, schools: "sA" };
  return line.slice(4).replace(/\/([a-z-]+(?:\/[a-z-]+)?)\/:(\w+)/g, (full, seg, param) => {
    if (/student_?[iI]d|userId/.test(param)) return `/${seg}/s1`;
    if (/schoolId/.test(param)) return `/${seg}/sA`;
    if (/courseId/.test(param)) return `/${seg}/cA`;
    if (/entryId/.test(param)) return `/${seg}/${c.le.entry.id}`;
    if (/slug/.test(param)) return `/${seg}/alpha`;
    const key = Object.keys(ids).find((k) => seg.endsWith(k));
    return `/${seg}/${(key && ids[key]) || "00000000-0000-4000-8000-000000000777"}`;
  }).replace(/:(\w+)/g, "00000000-0000-4000-8000-000000000778");
}

const BETA = /SECRETB|Beta Course|sb1@x\.test|adminB@x\.test|tB@x\.test|"Bea"|"Bo"|(?<![0-9a-f-])4242(?![0-9a-f-])/; // 4242 as an amount: random member numbers and record ids (…-4242-…) can contain it
// JSON keys that would hand out a credential (a join link, a session, a secret).
const CREDENTIAL_KEY = /token|secret|password|otp|api_?key|hashed/i;
function credentials(json, at = "") {
  const out = [];
  if (Array.isArray(json)) json.forEach((v, i) => out.push(...credentials(v, `${at}[${i}]`)));
  else if (json && typeof json === "object") {
    for (const [k, v] of Object.entries(json)) {
      if (CREDENTIAL_KEY.test(k) && typeof v === "string" && v.length >= 16) out.push(`${at}.${k}`);
      else out.push(...credentials(v, `${at}.${k}`));
    }
  }
  return out;
}

// ── Starting and the session itself ─────────────────────────────────────────
await check("start: a super admin opens a school read-only; scoped to that school as admin; audit row; normal use untouched", async () => {
  const v = await startView("super");
  expect(/^[A-Za-z0-9_-]{43}$/.test(v.token) && v.school.name === "Alpha", "token + school " + JSON.stringify(v));
  const ttl = Date.parse(v.expiresAt) - Date.now();
  expect(ttl > 115 * 60000 && ttl <= 120 * 60000 + 5000, "expires in 2 hours: " + v.expiresAt);
  const row = one(`select user_id || '|' || school_id || '|' || (ended_at is null) from platform_view_sessions where token_hash = '${createHash("sha256").update(v.token).digest("hex")}'`);
  expect(row === `${u("super")}|${u("sA")}|true`, "session row (only the hash stored): " + row);
  expect(one(`select count(*) from platform_view_sessions where token_hash = '${v.token}'`) === "0", "the token itself is not stored");
  const audit = one(`select action || '|' || actor_id || '|' || target_id || '|' || (details->>'session_id') from platform_audit_log where action = 'school_view_started'`);
  expect(audit === `school_view_started|${u("super")}|${u("sA")}|${v.sessionId}`, "audit start: " + audit);
  const me = ok(await call("GET", "/auth/me", "super", undefined, V(v.token)), "me while viewing");
  expect(me.role === "admin" && me.schoolId === "sA" && me.viewOnly?.schoolName === "Alpha" && (me.platformPermissions ?? []).length === 0, "viewing identity: " + JSON.stringify(me));
  const plain = ok(await call("GET", "/auth/me", "super"), "me without the header");
  expect(plain.role === "super_admin" && !plain.schoolId && !plain.viewOnly && plain.platformPermissions.includes("schools.view_inside"), "own identity in other tabs: " + JSON.stringify(plain));
  // The console itself is closed from the viewing tab, open from any other.
  for (const p of ["/super-admin/schools", "/super-admin/dashboard", "/super-admin/users", "/super-admin/audit-log", "/super-admin/analytics/schools"]) {
    const r = await call("GET", p, "super", undefined, V(v.token));
    expect(r.status === 403, `viewing tab reaches ${p}: ${show(r)}`);
  }
  ok(await call("GET", "/super-admin/schools", "super"), "the console in another tab");
  const sch = ok(await call("GET", "/me/schools", "super", undefined, V(v.token)), "my schools while viewing");
  expect(sch.schools.length === 1 && sch.schools[0].schoolId === "sA" && sch.activeSchoolId === "sA", "only the viewed school: " + JSON.stringify(sch));
  expect((await call("GET", "/me/schools/overview", "super", undefined, V(v.token))).status === 403, "no multi-school overview while viewing");
  // Nothing about the account changed.
  expect(one(`select coalesce(school_id::text, '-') || role from profiles where id = '${u("super")}'`) === "-super_admin", "profile unchanged");
});

await check("GET sweep: viewing gets every GET the school's admin gets, in that school only, changes nothing, sends nothing, hands out no credential", async () => {
  const c = await seedContent();
  const v = await startView("super");
  const lines = getRoutes();
  const adminStatus = new Map();
  // Both ask with Beta's id in the query too: it must be ignored (the school is the session's).
  const withQuery = (p) => p + (p.includes("?") ? "&" : "?") + "schoolId=sB&school_id=sB";
  for (const line of lines) {
    const p = fillGet(line, c);
    adminStatus.set(line, (await call("GET", withQuery(p), "adminA")).status);
  }
  await settle(600);
  const before = snapshot();
  const mailsBefore = emails.length;
  const missing = [];
  const extra = [];
  const leaks = [];
  const creds = [];
  for (const line of lines) {
    const p = fillGet(line, c);
    const r = await call("GET", withQuery(p), "super", undefined, V(v.token));
    const a = adminStatus.get(line);
    // Refused by design: an export the school's audit log records in its name.
    // "Assistance completed" is told to the school's own admins only.
    const refusedByDesign = (/^GET \/prior-grades\/export$/.test(line) && r.json?.code === "view_only") || (line === "GET /admin/assist-notice" && r.status === 403) || (/^GET \/help\/(sessions|people)$/.test(line) && r.json?.code === "help_not_here");
    if (a < 300 && r.status >= 300 && !refusedByDesign) missing.push(`${line} -> admin ${a}, viewing ${r.status} ${r.text.slice(0, 100)}`);
    if (a >= 300 && r.status < 300 && !/^GET \/(auth\/me|me\/schools)/.test(line)) extra.push(`${line} -> admin ${a}, viewing ${r.status}`);
    // Public pages list every school by design; everything else must stay inside Alpha.
    const isPublic = /^GET \/(schools(\/:slug|\/slug\/:slug|\/by-domain\/:domain)?$|schools\/:id\/admissions\/public|courses\/public|application-form|certificates\/verify|transcripts\/verify|invitations\/accept|platform\/status|help|sops)/.test(line) || line.trim() === "GET /schools";
    if (r.status < 300 && !isPublic) {
      const hit = r.text.match(BETA);
      if (hit) leaks.push(`${line}: ${hit[0]} in ${r.text.slice(0, 160)}`);
      for (const k of credentials(r.json)) creds.push(`${line}: ${k}`);
    }
  }
  await settle(600);
  const after = snapshot();
  console.log(`view GET sweep: ${lines.length} routes; admin 2xx: ${[...adminStatus.values()].filter((s) => s < 300).length}`);
  expect(!missing.length, "the school's admin gets these, the viewing session doesn't:\n   " + missing.join("\n   "));
  expect(!extra.length, "the viewing session gets more than the school's admin:\n   " + extra.join("\n   "));
  expect(!leaks.length, "other schools' data while viewing Alpha:\n   " + leaks.join("\n   "));
  expect(!creds.length, "credentials handed out while viewing:\n   " + creds.join("\n   "));
  expect(emails.length === mailsBefore, "emails sent while viewing: " + emails.slice(mailsBefore).map((e) => e.subject).join(" | "));
  // The one trace a look leaves: how many people's data the viewer opened, under their own name (lib/peopleWatch.ts).
  const diff = changed(before, after).filter((t) => t !== "people_reads");
  expect(one("select count(*) from people_reads where account_id <> '" + u("super") + "' and account_id <> '" + u("adminA") + "'") === "0", "the look is counted under somebody else");
  expect(!diff.length, "GETs while viewing changed: " + diff.join(", "));
});

await check("write sweep: while viewing, every non-GET route is refused (view_only) and nothing in the database changes", async () => {
  const c = await seedContent();
  const sup = await startView("supV", "sA");
  const sa = await startView("super", "sA");
  await settle(300);
  const before = snapshot();
  const mailsBefore = emails.length;
  const hits = [];
  let n = 0;
  const body = { schoolId: u("sA"), school_id: u("sA"), studentId: u("s2"), userId: u("s2"), courseId: u("cA"), role: "admin", title: "PWNED", name: "PWNED", content: "PWNED", amountCents: 100, kind: "payment", method: "cash", isActive: false, enabled: true, permissions: ["users.change_role"], email: "x@x.test", ids: [u("s2")], status: "approved" };
  for (const line of routes) {
    const [method, p] = line.split(" ");
    if (method === "GET") continue;
    const filled = fill(p, { student: u("s2"), school: u("sA"), course: u("cA"), entry: u(c.le.entry.id), generic: (pp) => (/assignments/.test(pp) ? u(c.a.id) : /forum/.test(pp) ? u(c.t.id) : /chat/.test(pp) ? u(c.ch.id) : /programs/.test(pp) ? u(c.prog.id) : u("cA")), other: u("cA") });
    // Exit is the one change a viewing tab makes, and the previews write nothing (their own checks below).
    if (method === "POST" && (p === "/super-admin/view/end" || p in PREVIEWS)) continue;
    for (const [who, tok] of [["super", sa.token], ["supV", sup.token]]) {
      n++;
      const r = await call(method, filled, who, body, V(tok));
      if (r.status !== 403 || r.json?.code !== "view_only") hits.push(`${who} ${line} -> ${r.status} ${r.text.slice(0, 100)}`);
    }
  }
  // Without a valid session, or signed out, a write carrying the header is refused all the same.
  for (const [who, tok] of [["super", "forged-" + "x".repeat(36)], ["adminA", sa.token], [null, sa.token], ["super", ""]]) {
    for (const [m, p] of [["POST", "/announcements"], ["PATCH", "/users/s2"], ["DELETE", "/users/s2"], ["POST", "/admin/impersonate/s2"], ["POST", "/super-admin/schools/sB/view"], ["PATCH", "/super-admin/schools/sA/toggle-active"]]) {
      const r = await call(m, p, who, body, V(tok));
      if (r.status !== 403 || r.json?.code !== "view_only") hits.push(`${who ?? "anonymous"} (${tok.slice(0, 6) || "empty"}) ${m} ${p} -> ${r.status} ${r.text.slice(0, 100)}`);
    }
  }
  await settle(600);
  const after = snapshot();
  console.log(`view write sweep: ${n} calls`);
  expect(!hits.length, "writes not refused while viewing:\n   " + hits.join("\n   "));
  expect(emails.length === mailsBefore, "emails sent: " + emails.slice(mailsBefore).map((e) => e.subject).join(" | "));
  const diff = changed(before, after);
  expect(!diff.length, "the database changed while viewing: " + diff.join(", "));
  // The sessions are still open (the sweep skipped Exit) and still read-only.
  expect(one(`select count(*) from platform_view_sessions where ended_at is null`) === "2", "both sessions open");
});

await check("previews: a viewing tab sees every e-mail as the school's admin does; nothing is written or sent, and only in that school", async () => {
  sql(`insert into parent_student_links (parent_id, student_id) values ('${u("p1")}', '${u("s1")}') on conflict do nothing`);
  await seedContent();
  // The only POSTs of the API called a preview are the ones on the list.
  const named = routes.filter((l) => /^POST .*preview/.test(l)).map((l) => l.slice(5)).sort();
  expect(JSON.stringify(named) === JSON.stringify(Object.keys(PREVIEWS).sort()), "preview routes: " + named);
  // Every setting saved once, so that a preview has something to spoil.
  ok(await call("PUT", "/parent-digest/settings", "adminA", { frequency: "manual", audience: "all" }), "digest settings");
  const sessions = { super: (await startView("super")).token, supV: (await startView("supV")).token };
  const beta = (await startView("super", "sB")).token;
  await settle(300);
  const before = snapshot();
  const mails = emails.length;
  for (const [p, body] of Object.entries(PREVIEWS)) {
    const mine = await call("POST", p, "adminA", body());
    expect(mine.status === 200, `the admin's own ${p}: ${show(mine)}`);
    for (const [who, tok] of Object.entries(sessions)) {
      for (const path of [p, `${p}/`, p.toUpperCase()]) {
        const r = await call("POST", path, who, body(), V(tok));
        expect(r.status === 200 && JSON.stringify(Object.keys(r.json)) === JSON.stringify(Object.keys(mine.json)), `${who} ${path}: ${show(r)}`);
      }
    }
    // A forged session, someone else's, or none: never this account's own access.
    for (const [who, tok, status] of [["super", "x".repeat(43), 403], ["super2", sessions.super, 403], ["adminA", sessions.super, 403], [null, sessions.super, 401]]) {
      const r = await call("POST", p, who, body(), V(tok));
      expect(r.status === status, `${who} with a session that isn't theirs, ${p}: ${show(r)}`);
    }
  }
  // Alpha's student from Beta's view: not there.
  const other = await call("POST", "/parent-digest/preview", "super", PREVIEWS["/parent-digest/preview"](), V(beta));
  expect(other.status === 404, "Alpha's student in Beta's view: " + show(other));
  const owed = ok(await call("POST", "/accounting/reminders/preview", "super", { studentIds: [u("s1")] }, V(beta)), "Alpha's student in Beta's reminders");
  expect(owed.eligible === 0 && owed.sample === null, "Beta's reminders name Alpha's student: " + JSON.stringify(owed));
  // What stands next to each preview still sends or saves, so it stays closed.
  for (const p of ["/admissions/settings/test-email", "/admissions/waitlist/test-email", "/parent-digest/test", "/parent-digest/send", "/accounting/reminders/send", "/admissions/settings/preview/x"]) {
    const r = await call("POST", p, "super", { studentId: u("s1"), studentIds: [u("s1")] }, V(sessions.super));
    expect(r.status === 403 && r.json?.code === "view_only", `${p}: ${show(r)}`);
  }
  expect((await call("PUT", "/parent-digest/preview", "super", {}, V(sessions.super))).json?.code === "view_only", "another method on a preview's path");
  await settle(600);
  const diff = changed(before, snapshot());
  expect(!diff.length, "previews changed: " + diff.join(", "));
  expect(emails.length === mails, "previews sent: " + emails.slice(mails).map((e) => e.subject).join(" | "));
});

await check("GETs that write are refused or write nothing while viewing (exports that log, mark as read, Stripe status)", async () => {
  const v = await startView("super");
  const r = await call("GET", "/prior-grades/export", "super", undefined, V(v.token));
  expect(r.status === 403 && r.json?.code === "view_only", "audit-logged export: " + show(r));
  // Express routes ignore case and a trailing slash; so does the guard.
  for (const p of ["/Prior-Grades/Export", "/prior-grades/export/", "/PRIOR-GRADES/EXPORT/"]) {
    const v2 = await call("GET", p, "super", undefined, V(v.token));
    expect(v2.status === 403 && v2.json?.code === "view_only", `${p}: ${show(v2)}`);
    expect((await call("POST", p.replace("export", "import"), "super", {}, V(v.token))).json?.code === "view_only", `POST ${p}`);
  }
  ok(await call("GET", "/prior-grades/export", "adminA"), "control: the admin exports");
  await settle(300);
  const exports = one(`select count(*) from platform_audit_log where action = 'prior_grades.exported'`);
  expect(exports === "1", "only the admin's export is logged: " + exports);
  // A message to the viewing account stays unread when opened from the viewing tab.
  const m = one(`insert into internal_messages (from_user_id, to_user_id, school_id, subject, body) values ('${u("adminA")}', '${u("super")}', '${u("sA")}', 'hi', 'x') returning id`).split("\n")[0];
  ok(await call("GET", `/messages/${m}`, "super", undefined, V(v.token)), "open the message while viewing");
  expect(one(`select is_read from internal_messages where id = '${m}'`) === "f", "marked read from the viewing tab");
});

// ── Tokens ───────────────────────────────────────────────────────────────────
await check("tokens: forged, malformed, empty, another account's, expired and ended tokens are refused; never the account's own access", async () => {
  const v = await startView("super");
  const forged = randomBytes(32).toString("base64url");
  for (const [who, tok, code] of [["super", forged, "view_session_invalid"], ["super", "abc", "view_session_invalid"], ["super", "", "view_session_invalid"], ["super2", v.token, "view_session_invalid"], ["adminA", v.token, "view_session_invalid"], ["adminB", v.token, "view_session_invalid"], ["supV", v.token, "view_session_invalid"], ["s1", v.token, "view_session_invalid"]]) {
    for (const p of ["/auth/me", "/users", "/super-admin/schools", "/accounting/balances"]) {
      const r = await call("GET", p, who, undefined, V(tok));
      expect(r.status === 403 && r.json?.code === code, `${who} with ${tok.slice(0, 8) || "empty"} on ${p}: ${show(r)}`);
    }
  }
  // Expired (another instance's clock ran out, or the tab stayed open): refused, ended, audited once.
  const expiredTok = randomBytes(32).toString("base64url");
  const sid = one(`insert into platform_view_sessions (token_hash, user_id, school_id, created_at, expires_at) values ('${createHash("sha256").update(expiredTok).digest("hex")}', '${u("super")}', '${u("sA")}', now() - interval '3 hours', now() - interval '1 hour') returning id`).split("\n")[0];
  for (let i = 0; i < 2; i++) {
    const r = await call("GET", "/users", "super", undefined, V(expiredTok));
    expect(r.status === 403 && r.json?.code === "view_session_expired", "expired: " + show(r));
  }
  const exp = one(`select coalesce(ended_reason, '-') || '|' || coalesce((ended_at = expires_at)::text, '-') from platform_view_sessions where id = '${sid}'`);
  expect(exp === "expired|true", "marked expired: " + exp);
  expect(one(`select count(*) from platform_audit_log where action = 'school_view_ended' and details->>'session_id' = '${sid}' and details->>'reason' = 'expired'`) === "1", "one end row for the expiry");
  // The live one still works; signed out it gives nothing.
  ok(await call("GET", "/users", "super", undefined, V(v.token)), "live session");
  expect((await call("GET", "/users", null, undefined, V(v.token))).status === 401, "no bearer token");
  // An optional-auth (public) route with a bad token answers as for a visitor.
  const pub = await call("GET", "/schools/alpha", "super", undefined, V(forged));
  expect(pub.status === 200 && !/"role"/.test(pub.text), "public page with a forged view token: " + show(pub));
});

await check("exit: ends the session at once (audit, ended_at); ending twice or without a session is refused; other sessions of the account keep working", async () => {
  const a = await startView("super", "sA");
  const b = await startView("super", "sB");
  const me = ok(await call("GET", "/auth/me", "super", undefined, V(b.token)), "tab B");
  expect(me.schoolId === "sB", "tab B views Beta " + JSON.stringify(me));
  const end = ok(await call("POST", "/super-admin/view/end", "super", {}, V(a.token)), "exit tab A");
  expect(end.ended === true, "ended " + JSON.stringify(end));
  const row = one(`select ended_reason || '|' || (ended_at is not null) from platform_view_sessions where id = '${u(a.sessionId)}'`);
  expect(row === "exit|true", "row " + row);
  const audit = one(`select count(*) from platform_audit_log where action = 'school_view_ended' and actor_id = '${u("super")}' and target_id = '${u("sA")}' and details->>'reason' = 'exit'`);
  expect(audit === "1", "audit end " + audit);
  const after = await call("GET", "/auth/me", "super", undefined, V(a.token));
  expect(after.status === 403 && after.json?.code === "view_session_expired", "the ended token: " + show(after));
  const again = await call("POST", "/super-admin/view/end", "super", {}, V(a.token));
  expect(again.status === 403, "exit twice: " + show(again));
  const none = await call("POST", "/super-admin/view/end", "super", {});
  expect(none.status === 403 && none.json?.code === "not_viewing", "exit without a session: " + show(none));
  ok(await call("GET", "/users", "super", undefined, V(b.token)), "tab B still works");
  ok(await call("GET", "/super-admin/schools", "super"), "console still works");
});

// ── Who may view ─────────────────────────────────────────────────────────────
await check("supervisors: without schools.view_inside refused; with it allowed (granted through the Platform team); revoking it ends the session", async () => {
  for (const who of ["sup", "supA"]) {
    const r = await call("POST", "/super-admin/schools/sA/view", who, {});
    expect(r.status === 403 && r.json?.permission === "schools.view_inside", `${who} starts: ${show(r)}`);
  }
  expect(one(`select count(*) from platform_view_sessions`) === "0" && one(`select count(*) from platform_audit_log where action like 'school_view%'`) === "0", "nothing written");
  // The super admin grants it to sup through the Platform team page.
  ok(await call("PATCH", "/super-admin/platform-team/sup/permissions", "super", { permissions: ["schools.toggle_active", "schools.view_inside"] }), "grant");
  const me = ok(await call("GET", "/auth/me", "sup"), "sup me");
  expect(me.platformPermissions.includes("schools.view_inside") && me.platformPermissions.includes("schools.view"), "implies schools.view: " + me.platformPermissions);
  const v = await startView("sup", "sA");
  ok(await call("GET", "/users", "sup", undefined, V(v.token)), "sup views Alpha's people");
  expect(one(`select details->>'actor_role' from platform_audit_log where action = 'school_view_started'`) === "platform_supervisor", "audit records the role");
  ok(await call("PATCH", "/super-admin/platform-team/sup/permissions", "super", { permissions: ["schools.toggle_active"] }), "revoke");
  const r = await call("GET", "/users", "sup", undefined, V(v.token));
  expect(r.status === 403 && r.json?.code === "view_not_allowed", "after revoke: " + show(r));
  expect(one(`select ended_reason from platform_view_sessions where id = '${u(v.sessionId)}'`) === "revoked", "session ended as revoked");
  expect((await call("GET", "/users", "sup", undefined, V(v.token))).status === 403, "stays refused");
  // Suspended: nothing at all.
  ok(await call("PATCH", "/super-admin/platform-team/supV/suspend", "super", { suspended: true }), "suspend supV");
  expect((await call("POST", "/super-admin/schools/sA/view", "supV", {})).status === 403, "suspended supervisor starts");
});

await check("school roles and awkward accounts can't start a view; a viewing tab can't start another view or View-as", async () => {
  for (const who of SCHOOL_ROLES) {
    for (const school of ["sA", "sB"]) {
      const r = await call("POST", `/super-admin/schools/${school}/view`, who, {});
      expect(r.status === 403, `${who} views ${school}: ${show(r)}`);
    }
  }
  expect(one(`select count(*) from platform_view_sessions`) === "0", "no session");
  const v = await startView("super");
  for (const [m, p] of [["POST", "/super-admin/schools/sB/view"], ["POST", "/admin/impersonate/s2"], ["POST", "/me/active-school"]]) {
    const r = await call(m, p, "super", { schoolId: u("sB") }, V(v.token));
    expect(r.status === 403 && r.json?.code === "view_only", `${m} ${p} from a viewing tab: ${show(r)}`);
  }
  expect(one(`select count(*) from platform_view_sessions`) === "1", "still one session");
  // Unknown and malformed schools.
  expect((await call("POST", "/super-admin/schools/00000000-0000-4000-8000-000000000999/view", "super", {})).status === 404, "unknown school");
  expect((await call("POST", "/super-admin/schools/not-a-uuid/view", "super", {})).status === 404, "malformed id");
});

await check("archived and suspended schools are viewed read-only; a purged school's session is gone; scoping never moves to another school", async () => {
  sql(`update schools set is_active = false where id = '${u("sB")}'; update schools set deleted_at = now() where id = '${u("sA")}'`);
  const b = await startView("super", "sB");
  expect(b.school.suspended === true, "suspended flag " + JSON.stringify(b.school));
  const ub = ok(await call("GET", "/users", "super", undefined, V(b.token)), "suspended Beta's people");
  expect(/sb1@x\.test/.test(JSON.stringify(ub)) && !/s2@x\.test/.test(JSON.stringify(ub)), "Beta only " + JSON.stringify(ub).slice(0, 200));
  expect((await call("GET", "/users", "adminB")).status === 403, "control: Beta's own admin is locked out of the suspended school");
  const a = await startView("super", "sA");
  expect(a.school.archived === true, "archived flag");
  const me = ok(await call("GET", "/auth/me", "super", undefined, V(a.token)), "me in archived Alpha");
  expect(me.viewOnly?.archived === true && me.schoolId === "sA", "archived view " + JSON.stringify(me));
  const ua = ok(await call("GET", "/users", "super", undefined, V(a.token)), "archived Alpha's people");
  expect(/s2@x\.test/.test(JSON.stringify(ua)) && !/sb1@x\.test/.test(JSON.stringify(ua)), "Alpha only");
  expect((await call("PATCH", "/users/s2", "super", { firstName: "X" }, V(a.token))).json?.code === "view_only", "still read-only");
  // A school purged while someone views it: the session goes with it.
  sql(`insert into schools (id, name, slug, is_active) values ('${u("sE")}', 'Empty', 'empty-e', true)`);
  const e = await startView("super", "sE");
  ok(await call("GET", "/auth/me", "super", undefined, V(e.token)), "viewing Empty");
  sql(`delete from schools where id = '${u("sE")}'`);
  expect(one(`select count(*) from platform_view_sessions where school_id = '${u("sE")}'`) === "0", "sessions removed with the school");
  const gone = await call("GET", "/auth/me", "super", undefined, V(e.token));
  expect(gone.status === 403 && gone.json?.code === "view_session_invalid", "purged school's token: " + show(gone));
});

// ── Analytics ────────────────────────────────────────────────────────────────
// "Back then": the 5th of the month six months ago (user_activity_days keeps 13 months, see user-activity.sql).
const oldMonth = (() => { const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 6); return d.toISOString().slice(0, 7); })();
const oldMonthEnd = (() => { const d = new Date(`${oldMonth}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0); return d.toISOString().slice(0, 10); })();
function seedAnalytics() {
  const d = (n) => day(n);
  const old = `${oldMonth}-05`;
  sql(`
    insert into schools (id, name, slug, is_active, deleted_at) values ('${u("sC")}', 'Gamma Archived', 'gamma', true, now()), ('${u("sD")}', 'Delta Suspended', 'delta', false, null);
    insert into auth.users (id, email) values ('${u("adminC")}', 'adminc@x.test'), ('${u("sC1")}', 'sc1@x.test'), ('${u("sD1")}', 'sd1@x.test');
    insert into profiles (id, role, school_id, first_name, email) values ('${u("adminC")}', 'admin', '${u("sC")}', 'Cal', 'adminc@x.test'), ('${u("sC1")}', 'student', '${u("sC")}', 'Cy', 'sc1@x.test'), ('${u("sD1")}', 'student', '${u("sD")}', 'Dot', 'sd1@x.test') on conflict (id) do update set role = excluded.role, school_id = excluded.school_id, first_name = excluded.first_name, email = excluded.email;
    insert into programs (id, school_id, name, code, is_active, deleted_at) values ('${u("progDel")}', '${u("sA")}', 'Deleted prog', 'DP', true, now());
    insert into courses (id, school_id, teacher_id, title, is_published, program_id) values
      ('${u("cDraft")}', '${u("sA")}', '${u("tA")}', 'Draft', false, null),
      ('${u("cDel")}', '${u("sA")}', '${u("tA")}', 'In a deleted program', true, '${u("progDel")}'),
      ('${u("cC")}', '${u("sC")}', null, 'Gamma course', true, null);
    insert into course_enrollments (course_id, student_id, status) values ('${u("cDel")}', '${u("s3")}', 'active'), ('${u("cC")}', '${u("sC1")}', 'active');
    update course_enrollments set enrolled_at = '${oldMonth}-02' where student_id = '${u("sDrop")}';
    insert into student_applications (school_id, applicant_id, status, created_at) values
      ('${u("sA")}', '${u("s3")}', 'approved', now()), ('${u("sA")}', '${u("s3")}', 'approved', now()), ('${u("sA")}', '${u("s3")}', 'rejected', now()),
      ('${u("sA")}', '${u("s3")}', 'submitted', now()), ('${u("sA")}', '${u("s3")}', 'under_review', now()),
      ('${u("sA")}', '${u("s3")}', 'approved', '${old}'),
      ('${u("sB")}', '${u("sB1")}', 'submitted', now()),
      ('${u("sC")}', '${u("sC1")}', 'submitted', now());
    insert into attendance (course_id, student_id, session_date, status) values
      ('${u("cA")}', '${u("s1")}', '${d(-1)}', 'present'), ('${u("cA")}', '${u("s2")}', '${d(-1)}', 'present'),
      ('${u("cA")}', '${u("s1")}', '${d(-2)}', 'late'), ('${u("cA")}', '${u("s2")}', '${d(-2)}', 'absent'),
      ('${u("cA2")}', '${u("s1")}', '${d(-1)}', 'present'), ('${u("cA2")}', '${u("s1")}', '${d(-3)}', 'absent'),
      ('${u("cA")}', '${u("mm")}', '${d(-1)}', 'excused'),
      ('${u("cA")}', '${u("s1")}', '${old}', 'absent'),
      ('${u("cDel")}', '${u("s3")}', '${d(-1)}', 'absent'),
      ('${u("cB")}', '${u("sB1")}', '${d(-1)}', 'present'), ('${u("cB")}', '${u("sB1")}', '${d(-2)}', 'absent'),
      ('${u("cC")}', '${u("sC1")}', '${d(-1)}', 'absent');
    insert into user_activity_days (user_id, school_id, role, day) values
      ('${u("s1")}', '${u("sA")}', 'student', '${d(0)}'), ('${u("s2")}', '${u("sA")}', 'student', '${d(-10)}'), ('${u("tA")}', '${u("sA")}', 'teacher', '${d(-20)}'),
      ('${u("s1")}', '${u("sA")}', 'student', '${old}'),
      ('${u("sB1")}', '${u("sB")}', 'student', '${d(-1)}'),
      ('${u("mm")}', '${u("sA")}', 'student', '${d(-3)}'), ('${u("mm")}', '${u("sB")}', 'teacher', '${d(-2)}'),
      ('${u("sC1")}', '${u("sC")}', 'student', '${d(0)}');
    -- Tuition. Alpha: s1 billed 2 x 25000 (one due in the past), paid 30000, refunded 5000, a voided 9999;
    -- s2 billed 10000 a month ago, unpaid (overdue). Beta: 20000 EUR, paid. Gamma (archived): 77777.
    with p as (insert into tuition_payments (school_id, student_id, amount_cents, currency, payment_method, installment_count, status) values ('${u("sA")}', '${u("s1")}', 50000, 'usd', 'installments', 2, 'pending') returning id)
      insert into tuition_installments (payment_id, installment_number, amount_cents, due_date) select id, 1, 25000, '${d(-40)}'::date from p union all select id, 2, 25000, '${d(20)}'::date from p;
    insert into tuition_payments (school_id, student_id, amount_cents, currency, payment_method, installment_count, status, created_at) values ('${u("sA")}', '${u("s2")}', 10000, 'usd', 'full', 1, 'pending', now() - interval '30 days');
    with p as (insert into tuition_payments (school_id, student_id, amount_cents, currency, payment_method, installment_count, status) values ('${u("sB")}', '${u("sB1")}', 20000, 'eur', 'full', 1, 'pending') returning id)
      insert into tuition_installments (payment_id, installment_number, amount_cents, due_date) select id, 1, 20000, '${d(10)}'::date from p;
    insert into tuition_payments (school_id, student_id, amount_cents, currency, payment_method, installment_count, status) values ('${u("sC")}', '${u("sC1")}', 77777, 'usd', 'full', 1, 'pending');
    insert into tuition_ledger_entries (school_id, student_id, amount_cents, currency, kind, method, paid_on) values
      ('${u("sA")}', '${u("s1")}', 30000, 'usd', 'payment', 'cash', '${d(-5)}'),
      ('${u("sA")}', '${u("s1")}', 5000, 'usd', 'refund', 'cash', '${d(-3)}'),
      ('${u("sB")}', '${u("sB1")}', 20000, 'eur', 'payment', 'cash', '${d(-1)}'),
      ('${u("sC")}', '${u("sC1")}', 77777, 'usd', 'payment', 'cash', '${d(-1)}');
    insert into tuition_ledger_entries (school_id, student_id, amount_cents, currency, kind, method, paid_on, voided_at, void_reason) values
      ('${u("sA")}', '${u("s1")}', 9999, 'usd', 'payment', 'cash', '${d(-4)}', now(), 'entered twice');
  `);
}
const rangeFrom = (() => { const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 2); return d.toISOString().slice(0, 10); })();
const Q = (school = "all", from = rangeFrom, to = today) => `/super-admin/analytics/schools?school=${school}&from=${from}&to=${to}`;
const money = (list, cur) => list.find((t) => t.currency === cur) ?? { billedCents: 0, collectedCents: 0, outstandingCents: 0, overdueCents: 0, collectedInRangeCents: 0 };

await check("analytics: per school and all schools equal the seeded values; archived schools left out; suspended ones in", async () => {
  seedAnalytics();
  const r = ok(await call("GET", Q(), "super"), "all schools");
  const names = r.schools.map((s) => s.name).sort().join(",");
  expect(names === "Alpha,Beta,Delta Suspended", "picker: live schools only " + names);
  expect(r.perSchool.length === 3 && !JSON.stringify(r).includes("Gamma") && !/77777/.test(JSON.stringify(r)), "archived Gamma left out");
  const A_ = r.perSchool.find((s) => s.name === "Alpha");
  const B_ = r.perSchool.find((s) => s.name === "Beta");
  const D_ = r.perSchool.find((s) => s.name === "Delta Suspended");
  const eq = (got, want, what) => expect(JSON.stringify(got) === JSON.stringify(want), `${what}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
  eq(A_.people, { total: 10, admin: 1, teacher: 2, staff: 0, student: 5, parent: 2 }, "Alpha people");
  eq(B_.people, { total: 4, admin: 1, teacher: 2, staff: 0, student: 1, parent: 0 }, "Beta people");
  eq(D_.people, { total: 1, admin: 0, teacher: 0, staff: 0, student: 1, parent: 0 }, "Delta people");
  expect(D_.suspended === true, "Delta marked suspended");
  eq(r.totals.people, { total: 14, admin: 2, teacher: 4, staff: 0, student: 7, parent: 2 }, "total people (mm counted once)");
  eq([A_.activePeople, A_.active7d, B_.activePeople, B_.active7d, r.totals.activePeople, r.totals.active7d], [4, 2, 2, 2, 5, 3], "active people (range, 7 days)");
  eq([A_.courses, B_.courses, r.totals.courses], [{ total: 3, published: 2 }, { total: 1, published: 1 }, { total: 4, published: 3 }], "courses (deleted program left out)");
  eq([A_.enrollments, B_.enrollments, r.totals.enrollments], [{ active: 4, new: 4 }, { active: 1, new: 1 }, { active: 5, new: 5 }], "enrolments");
  eq([A_.applications, B_.applications, r.totals.applications], [{ submitted: 5, approved: 2, rejected: 1, pending: 2 }, { submitted: 1, approved: 0, rejected: 0, pending: 1 }, { submitted: 6, approved: 2, rejected: 1, pending: 3 }], "applications in range");
  eq([A_.attendance, B_.attendance, r.totals.attendance], [
    { present: 3, late: 1, absent: 2, excused: 1, ratePercent: 66.7 },
    { present: 1, late: 0, absent: 1, excused: 0, ratePercent: 50 },
    { present: 4, late: 1, absent: 3, excused: 1, ratePercent: 62.5 },
  ], "attendance");
  eq(A_.tuition, [{ currency: "usd", billedCents: 60000, collectedCents: 25000, outstandingCents: 35000, overdueCents: 10000, collectedInRangeCents: 25000 }], "Alpha tuition");
  eq(B_.tuition, [{ currency: "eur", billedCents: 20000, collectedCents: 20000, outstandingCents: 0, overdueCents: 0, collectedInRangeCents: 20000 }], "Beta tuition");
  eq(r.totals.tuition, [
    { currency: "eur", billedCents: 20000, collectedCents: 20000, outstandingCents: 0, overdueCents: 0, collectedInRangeCents: 20000 },
    { currency: "usd", billedCents: 60000, collectedCents: 25000, outstandingCents: 35000, overdueCents: 10000, collectedInRangeCents: 25000 },
  ], "total tuition (per currency)");
  // Monthly trend adds up to the range figures.
  const sum = (k) => r.monthly.reduce((s, m) => s + m[k], 0);
  eq([sum("applications"), sum("approved"), sum("rejected"), sum("newEnrollments"), sum("present"), sum("late"), sum("absent")], [6, 2, 1, 5, 4, 1, 3], "monthly sums");
  expect(r.monthly.length === 3 && r.monthly[0].month === rangeFrom.slice(0, 7) && r.monthly[2].month === today.slice(0, 7), "three months " + r.monthly.map((m) => m.month));
  const usdIn = r.monthly.reduce((s, m) => s + (m.collected.find((x) => x.currency === "usd")?.cents ?? 0), 0);
  expect(usdIn === 25000, "monthly collected usd " + usdIn);
  // One school: the same numbers as its row above.
  const one_ = ok(await call("GET", Q("sA"), "super"), "Alpha only");
  expect(one_.perSchool.length === 1 && JSON.stringify(one_.totals.people) === JSON.stringify(A_.people) && JSON.stringify(one_.totals.tuition) === JSON.stringify(A_.tuition), "Alpha selected " + JSON.stringify(one_.totals).slice(0, 300));
  const mSum = one_.monthly.reduce((s, m) => s + m.applications, 0);
  expect(mSum === 5, "Alpha monthly applications " + mSum);
  // An older range: only what happened then.
  const past = ok(await call("GET", Q("sA", `${oldMonth}-01`, oldMonthEnd), "super"), "six months ago");
  eq([past.totals.applications.submitted, past.totals.applications.approved, past.totals.attendance.absent, past.totals.attendance.ratePercent, money(past.totals.tuition, "usd").collectedInRangeCents, past.totals.activePeople, past.totals.enrollments.new, past.monthly.length], [1, 1, 1, 0, 0, 1, 1, 1], "figures six months ago");
  expect((await call("GET", Q("sC"), "super")).status === 404, "the archived school can't be picked");
});

await check("analytics match each school's own pages: balances, P&L for the range, at-risk report", async () => {
  seedAnalytics();
  const r = ok(await call("GET", Q(), "super"), "all schools");
  for (const [admin, name] of [["adminA", "Alpha"], ["adminB", "Beta"]]) {
    const row = r.perSchool.find((s) => s.name === name);
    const bal = ok(await call("GET", "/accounting/balances", admin), `${name} balances`);
    const cur = bal.rows[0]?.currency;
    const billed = bal.rows.reduce((s, x) => s + x.totalBilledCents, 0);
    const paid = bal.rows.reduce((s, x) => s + x.totalPaidCents, 0);
    const owed = bal.rows.reduce((s, x) => s + x.balanceCents, 0);
    const t = money(row.tuition, cur);
    expect(t.billedCents === billed && t.collectedCents === paid && t.outstandingCents === owed, `${name} balances page ${billed}/${paid}/${owed} vs analytics ${JSON.stringify(t)}`);
    const pl = ok(await call("GET", `/accounting/summary?from=${rangeFrom}&to=${today}`, admin), `${name} P&L`);
    expect(pl.tuitionRevenueCents === t.collectedInRangeCents, `${name} P&L tuition ${pl.tuitionRevenueCents} vs ${t.collectedInRangeCents}`);
    const risk = ok(await call("GET", "/at-risk", admin), `${name} at-risk`);
    expect(risk.students.length === row.atRisk, `${name} at-risk ${risk.students.length} vs ${row.atRisk}`);
  }
  expect(r.totals.atRisk === r.perSchool.reduce((s, x) => s + (x.atRisk ?? 0), 0), "total at-risk");
});

await check("console analytics (existing charts): approved applications are counted; archived schools left out", async () => {
  seedAnalytics();
  sql(`insert into student_applications (school_id, applicant_id, status) values ('${u("sA")}', '${u("s3")}', 'received'), ('${u("sA")}', '${u("s3")}', 'finalizing')`);
  const r = ok(await call("GET", "/super-admin/analytics", "super"), "analytics");
  const st = r.applicationStats;
  // Alpha: approved 3, rejected 1, submitted/under_review/received/finalizing 4; Beta: submitted 1; Gamma (archived) left out.
  expect(st.approved === 3 && st.rejected === 1 && st.pending === 5 && st.total === 9, "application stats " + JSON.stringify(st));
  expect(!r.topSchools.some((x) => /Gamma/.test(x.name)), "archived school in top schools " + JSON.stringify(r.topSchools));
  const schoolsThisMonth = r.schoolsGrowth.at(-1).count;
  expect(schoolsThisMonth === Number(one(`select count(*) from schools where deleted_at is null and created_at >= date_trunc('month', now())`)), "schools growth counts live schools only: " + schoolsThisMonth);
});

await check("analytics access: super admin and supervisors with analytics.view only; school roles, the awkward accounts and a viewing tab refused; bad input refused", async () => {
  ok(await call("GET", Q(), "supA"), "supervisor with analytics.view");
  for (const who of ["sup", "supV", ...SCHOOL_ROLES]) {
    const r = await call("GET", Q(), who);
    expect(r.status === 403, `${who}: ${show(r)}`);
  }
  expect((await call("GET", Q(), null)).status === 401, "signed out");
  const v = await startView("super");
  expect((await call("GET", Q(), "super", undefined, V(v.token))).status === 403, "from a viewing tab");
  for (const [qs, code] of [["school=all&from=2026-13-01&to=2026-12-31", 400], ["school=all&from=2026-05-01&to=2026-01-01", 400], ["school=all&from=2015-01-01&to=2026-01-01", 400], ["school=x'or'1&from=2026-01-01", 404], ["school=00000000-0000-4000-8000-000000000999", 404]]) {
    const r = await call("GET", `/super-admin/analytics/schools?${qs}`, "super");
    expect(r.status === code, `${qs}: ${show(r)}`);
  }
  // No range given: the last 12 months, ending today.
  const d = ok(await call("GET", "/super-admin/analytics/schools", "super"), "defaults");
  expect(d.to === today && d.monthly.length === 12 && d.school === "all", "default range " + d.from + ".." + d.to);
});

process.exit(ctx.finish() ? 1 : 0);
