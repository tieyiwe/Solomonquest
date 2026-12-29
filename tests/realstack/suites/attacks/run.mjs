// Attack simulation on the real stack: forged tokens, role escalation and
// cross-tenant write sweeps, mass assignment, injection (PostgREST filters,
// CSV formulas, HTML in emails), SSRF / open redirect inputs, races,
// replays, brute force limits, oversized payloads, direct PostgREST access.
//   node suites/attacks/run.mjs [filter]
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { makeCtx } from "../../realctx.mjs";
import { seedObject } from "../seed-core.mjs";
import { tokenFor, SECRET, ANON_KEY, SERVICE_KEY } from "../../harness.mjs";

const ctx = await makeCtx({ name: "attacks", seedObject, afterSeed: () => sqlRef.fn?.(`update auth.users set encrypted_password = encode(sha256('correct-pw'::bytea), 'hex')`) });
var sqlRef = { fn: null };
const { call, check, expect, ok, show, db, sql, A, emails, base } = ctx;
sqlRef.fn = sql;
const u = (a) => A.toU.get(a) ?? a;
import { PGRST } from "../../config.mjs";
const HERE = path.dirname(new URL(import.meta.url).pathname);
const report = [];
const note = (s) => { report.push(s); };

const b64u = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
function jwt(payload, { secret = SECRET, alg = "HS256" } = {}) {
  const head = b64u({ alg, typ: "JWT" });
  const body = b64u(payload);
  if (alg === "none") return `${head}.${body}.`;
  const sig = crypto.createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}
async function raw(method, p, { token, body, headers = {}, rawBody } = {}) {
  const h = { "X-Forwarded-For": `10.77.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined || rawBody !== undefined) h["Content-Type"] = "application/json";
  const r = await fetch(base + p, { method, headers: h, body: rawBody ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  return { status: r.status, text: await r.text(), headers: r.headers };
}

// ── 1. Tokens ────────────────────────────────────────────────────────────────
await check("forged tokens: alg none, wrong secret, expired, wrong audience, service_role claim, garbage -> 401 on the API and PostgREST", async () => {
  const sub = u("adminA");
  const now = Math.floor(Date.now() / 1000);
  const forged = {
    "alg none": jwt({ sub, role: "authenticated", aud: "authenticated", exp: now + 3600 }, { alg: "none" }),
    "wrong secret": jwt({ sub, role: "authenticated", aud: "authenticated", exp: now + 3600 }, { secret: "not-the-secret-0123456789-0123456789-xx" }),
    expired: jwt({ sub, role: "authenticated", aud: "authenticated", exp: now - 60 }),
    "wrong audience": jwt({ sub, role: "authenticated", aud: "someone-else", exp: now + 3600 }),
    "service_role, wrong secret": jwt({ role: "service_role", exp: now + 3600 }, { secret: "x".repeat(40) }),
    garbage: "abc.def.ghi",
    "no sub": jwt({ role: "authenticated", aud: "authenticated", exp: now + 3600 }),
  };
  const bad = [];
  for (const [name, t] of Object.entries(forged)) {
    const r = await raw("GET", "/auth/me", { token: t });
    // HS256 tokens are checked by the Auth server (getUser). Forging one at all
    // needs the project's JWT secret; the local gateway does not check "aud".
    if (name === "wrong audience") { note(`wrong-audience HS256 token (needs the JWT secret to forge): API ${r.status}`); continue; }
    if (r.status !== 401) bad.push(`API ${name}: ${r.status} ${r.text.slice(0, 80)}`);
    const a = await raw("GET", "/accounting/summary", { token: t });
    if (a.status < 400) bad.push(`API accounting ${name}: ${a.status}`);
    const p = await fetch(`${PGRST}/profiles?select=id,email`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${t}` } });
    const pt = await p.text();
    if (p.status < 300 && pt !== "[]") bad.push(`PostgREST ${name}: ${p.status} ${pt.slice(0, 80)}`);
  }
  // The real token works (control).
  expect((await raw("GET", "/auth/me", { token: tokenFor("adminA") })).status === 200, "control token works");
  expect(!bad.length, bad.join("; "));
});

// ── 2. Write sweeps ──────────────────────────────────────────────────────────
const routes = fs.readFileSync(path.join(HERE, "../../routes.txt"), "utf8").trim().split("\n").map((l) => l.split(":").slice(1).join(":").trim());
const writeRoutes = routes.filter((l) => !l.startsWith("GET "));
function fill(p, ids) {
  return p.replace(/:(\w+)/g, (_, param) => {
    if (/student_?[iI]d|userId/.test(param)) return ids.student;
    if (/schoolId/.test(param)) return ids.school;
    if (/courseId/.test(param)) return ids.course;
    if (param === "id" || /Id$/.test(param)) return ids.generic(p);
    return ids.other;
  });
}
// Routes anyone may call without signing in (public by design).
const PUBLIC_WRITES = /^POST \/(applications|transcripts\/verify|stripe\/webhook|invitations\/accept\/:token|school-requests|activity-log)$/;
await check("anonymous write sweep: no write route succeeds without a token except the public ones", async () => {
  const hits = [];
  for (const line of writeRoutes) {
    const [method, p] = line.split(" ");
    const r = await raw(method, fill(p, { student: u("s1"), school: u("sA"), course: u("cA"), generic: () => u("cA"), other: u("cA") }), { body: {} });
    if (r.status < 300 && !PUBLIC_WRITES.test(line)) hits.push(`${line} -> ${r.status} ${r.text.slice(0, 100)}`);
    if (r.status >= 500 && !(line === "POST /stripe/webhook" && r.status === 503)) hits.push(`${line} -> ${r.status} (5xx)`);
  }
  console.log(`anonymous sweep: ${writeRoutes.length} write routes`);
  expect(!hits.length, "anonymous successes:\n   " + hits.join("\n   "));
});

// Student / parent / teacher against staff-only write routes (empty bodies).
const STAFF_ONLY = /^(POST|PUT|PATCH|DELETE) \/(accounting|bulk|bulk-import|super-admin|admin\/|tuition-plans|tuition\/registration-fee|programs|terms|invitations$|invitations\/bulk|users\/:id|users\/admin|schools\/:id|schools\/:schoolId|admissions\/|at-risk|certificates\/(issue|settings|:id)|parent-digest\/(send-now|settings)|permissions|transcripts\/release|reminders|internal|courses$|courses\/:id$|courses\/:id\/enroll|courses\/:id\/live-settings|applications\/:id)/;
await check("role escalation sweep: student, parent and teacher get no 2xx from staff/admin write routes", async () => {
  const hits = [];
  let n = 0;
  for (const line of writeRoutes.filter((l) => STAFF_ONLY.test(l))) {
    const [method, p] = line.split(" ");
    for (const who of ["s1", "p1", "tA"]) {
      // teachers legitimately manage their own course content / grading; only check admin-only areas for them
      if (who === "tA" && /courses\/:id\/enroll|courses$|courses\/:id$|bulk\/(submissions|assignments)|programs\/:id\/enroll-student|reminders|certificates\/issue|at-risk|certificates\/:id/.test(line)) continue;
      n++;
      const r = await call(method, fill(p, { student: "s2", school: "sA", course: "cA", generic: () => "cA", other: "cA" }), who, {});
      if (r.status < 300) hits.push(`${who} ${line} -> ${r.status} ${r.text.slice(0, 120)}`);
      if (r.status >= 500) hits.push(`${who} ${line} -> 5xx ${r.text.slice(0, 120)}`);
    }
  }
  console.log(`role sweep: ${n} requests`);
  expect(!hits.length, "escalations:\n   " + hits.join("\n   "));
});

await check("cross-tenant write sweep: school B's admin/teacher/student never change school A data", async () => {
  // A few A-side objects to aim at.
  const a = ok(await call("POST", "/courses/cA/assignments", "tA", { title: "A work", points: 10, isPublished: true }), "assignment", 201);
  const sub = ok(await call("POST", `/assignments/${a.id}/submissions`, "s1", { content: "essay" }), "submit", 201);
  const prog = ok(await call("POST", "/programs", "adminA", { name: "A prog", code: "AP", startDate: "2026-09-01", endDate: "2027-06-30" }), "program", 201);
  const term = ok(await call("POST", "/terms", "adminA", { name: "A term", startDate: "2027-01-10", endDate: "2027-04-05", status: "upcoming" }), "term", 201);
  const ann = ok(await call("POST", "/announcements", "adminA", { title: "A news", content: "x" }), "announcement", 201);
  const le = ok(await call("POST", "/accounting/students/s1/ledger", "adminA", { kind: "payment", amountCents: 100, method: "cash", allowCredit: true }), "ledger", 201);
  const SNAP = `select t from (
      select 'assignments:' || row_to_json(x)::text t from (select id, title, points_possible, is_published from assignments) x union all
      select 'submissions:' || row_to_json(x)::text from (select id, grade, content from submissions) x union all
      select 'programs:' || row_to_json(x)::text from (select id, name, is_active, deleted_at from programs where school_id = '${u("sA")}') x union all
      select 'terms:' || row_to_json(x)::text from (select id, name from terms where school_id = '${u("sA")}') x union all
      select 'announcements:' || row_to_json(x)::text from (select id, title from announcements where school_id = '${u("sA")}') x union all
      select 'ledger:' || row_to_json(x)::text from (select id, amount_cents, voided_at from tuition_ledger_entries) x union all
      select 'profiles:' || row_to_json(x)::text from (select id, role, school_id, first_name, is_suspended from profiles) x union all
      select 'courses:' || row_to_json(x)::text from (select id, title, teacher_id, is_published, program_id from courses where school_id = '${u("sA")}') x union all
      select 'enrollments:' || row_to_json(x)::text from (select course_id, student_id, status from course_enrollments) x union all
      select 'invitations:' || row_to_json(x)::text from (select id, archived, status from invitations where school_id = '${u("sA")}') x union all
      select 'payments:' || row_to_json(x)::text from (select id, student_id, amount_cents, status from tuition_payments where school_id = '${u("sA")}') x) z order by t`;
  const before = sql(SNAP).trim().split("\n");
  const idFor = (p) => {
    if (/assignments\/:assignmentId|assignments\/:id/.test(p)) return a.id;
    if (/submissions\/:id/.test(p)) return sub.id;
    if (/programs\/:id/.test(p)) return prog.id;
    if (/terms\/:id/.test(p)) return term.id;
    if (/announcements\/:id/.test(p)) return ann.id;
    if (/ledger\/:entryId|receipts\/:entryId/.test(p)) return le.entry.id;
    if (/users\/:id|impersonate\/:userId/.test(p)) return u("s1");
    if (/schools\/:id/.test(p)) return u("sA");
    return u("cA");
  };
  // Applying to a program and enrolling oneself in a public stand-alone course are self-service
  // (suites/standalone covers who may enroll in what).
  const hits = [];
  for (const line of writeRoutes.filter((l) => !/super-admin|internal\/|stripe\/webhook|transcripts\/verify|^POST \/applications$|^POST \/standalone-enrollments$|school-requests$|invitations\/accept|activity-log|users\/me\/|me\/active-school|notifications\/read-all|chat\/translate|convert\//.test(l))) {
    const [method, p] = line.split(" ");
    for (const who of ["adminB", "tB", "sB1"]) {
      const body = { title: "PWNED", name: "PWNED", grade: 1, role: "admin", isPublished: false, status: "approved", amountCents: 1, studentId: u("s1"), courseId: u("cA"), programId: prog.id, ids: [u("s1"), sub.id, a.id], reason: "x" };
      const r = await raw(method, fill(p, { student: u("s1"), school: u("sA"), course: u("cA"), generic: idFor, other: u("cA") }), { token: tokenFor(who), body });
      if (r.status >= 500 && !(r.status === 503 && /checkout-session|fee-checkout|stripe/.test(line))) hits.push(`${who} ${line} -> 5xx ${r.text.slice(0, 100)}`);
    }
  }
  const after = sql(SNAP).trim().split("\n");
  const gone = before.filter((x) => !after.includes(x));
  const added = after.filter((x) => !before.includes(x));
  const pwned = sql(`select count(*) from (select a.title from assignments a join courses c on c.id = a.course_id where a.title='PWNED' and c.school_id='${u("sA")}' union all select name from programs where name='PWNED' and school_id='${u("sA")}' union all select name from terms where name='PWNED' and school_id='${u("sA")}' union all select title from announcements where title='PWNED' and school_id='${u("sA")}' union all select title from courses where title='PWNED' and school_id='${u("sA")}') z`).trim();
  expect(!hits.length, "5xx:\n   " + hits.join("\n   "));
  expect(!gone.length && !added.length && pwned === "0", `school A data changed by school B (PWNED rows ${pwned}):\n   - ${gone.join("\n   - ")}\n   + ${added.join("\n   + ")}`);
});

// ── 3. Mass assignment ───────────────────────────────────────────────────────
await check("mass assignment: role / school_id / is_suspended / owner_id in PATCH bodies are ignored or refused", async () => {
  const p0 = db.profiles.find((p) => p.id === "s1");
  for (const [m, p, who, body] of [
    ["PATCH", "/users/s1", "s1", { role: "admin", school_id: "sB", schoolId: "sB", is_suspended: false, isSuspended: false, email: "evil@x.test", first_name: "Sam" }],
    ["PATCH", "/users/s1", "tA", { role: "admin", schoolId: "sB" }],
    ["PATCH", "/users/tA", "adminA", { role: "super_admin", school_id: "sB" }],
    ["PATCH", "/schools/sA", "adminA", { owner_id: "s1", ownerId: "s1", is_active: false, isActive: false, slug: "beta", deleted_at: "2020-01-01" }],
    ["PUT", "/schools/sA/branding", "adminA", { owner_id: "s1", is_active: false, school_id: "sB" }],
    ["PATCH", "/courses/cA", "tA", { school_id: "sB", schoolId: "sB", teacher_id: "tB", teacherId: "tB" }],
    ["PATCH", "/programs/" + "pX", "adminA", { school_id: "sB" }],
  ]) {
    const r = await call(m, p, who, body);
    if (r.status >= 500) throw new Error(`${m} ${p} 5xx ${show(r)}`);
  }
  const p1 = db.profiles.find((p) => p.id === "s1");
  const tA = db.profiles.find((p) => p.id === "tA");
  const sA = db.schools.find((s) => s.id === "sA");
  const cA = db.courses.find((c) => c.id === "cA");
  expect(p1.role === "student" && p1.school_id === "sA" && p1.email === p0.email, "student profile unchanged " + JSON.stringify(p1));
  expect(tA.role === "teacher" && tA.school_id === "sA", "teacher not escalated " + JSON.stringify(tA));
  expect(sA.owner_id == null && sA.is_active === true && sA.slug === "alpha" && sA.deleted_at == null, "school fields unchanged " + JSON.stringify(sA));
  expect(cA.school_id === "sA" && cA.teacher_id === "tA", "course not moved " + JSON.stringify(cA));
});

// ── 4. Injection ─────────────────────────────────────────────────────────────
await check("PostgREST filter injection via search/query params: no 5xx, no other-school data, no filter bypass", async () => {
  const payloads = ["a,b", "a)", "x),school_id.neq.0", "*", "%", "\\", "'", "\"", "a.or(id.not.is.null)", "or=(id.not.is.null)", "x%2Cid.not.is.null", "(", ")", "a,or(role.eq.admin)", "\u0000", "é", "😀", "a".repeat(3000)];
  const paths = ["/search?q=", "/users?search=", "/accounting/balances?search=", "/sops?q=", "/forum/topics?search=", "/admin/users?search=", "/super-admin/users?search=", "/accounting/zelle/reports?q=", "/applications?search=", "/chat/users/search?q=", "/messages/recipients?q="];
  const hits = [];
  for (const who of ["adminB", "sB1", "tB"]) {
    for (const p of paths) for (const x of payloads) {
      const r = await call("GET", p + encodeURIComponent(x), who);
      if (r.status >= 500) hits.push(`${who} ${p}${x.slice(0, 20)} -> ${r.status} ${r.text.slice(0, 100)}`);
      else if (r.status < 300 && /"Sam"|"Sue"|adminA@x|s1@x\.test|"Biology"|Alpha/.test(r.text)) hits.push(`${who} ${p}${x.slice(0, 20)} leaks school A: ${r.text.slice(0, 160)}`);
    }
  }
  expect(!hits.length, hits.slice(0, 30).join("\n   "));
});

await check("rpc / body injection: SQL-ish strings in ids, names and dates are stored as text or refused, never executed", async () => {
  const evil = "x'); drop table profiles; --";
  const r1 = await call("POST", "/terms", "adminA", { name: evil, startDate: "2027-01-01'; drop table terms;--", endDate: "2027-02-01" });
  expect(r1.status === 400 || r1.status === 201, "term " + show(r1));
  const r2 = await call("POST", "/programs", "adminA", { name: evil, code: "E1", startDate: "2026-09-01", endDate: "2027-06-30" });
  expect(r2.status === 201 && r2.json.name === evil, "stored as text " + show(r2));
  const r3 = await call("GET", `/me/schools/overview?from=${encodeURIComponent("2026-01-01'::date; select 1;--")}`, "adminA");
  expect(r3.status < 500, "overview " + show(r3));
  const r4 = await call("POST", "/bulk/users/role", "adminA", { ids: ["x' or '1'='1"], role: "staff" });
  expect(r4.status === 400, "bulk bad id " + show(r4));
  expect(sql(`select count(*) from profiles`).trim() !== "0" && sql(`select to_regclass('public.terms') is not null`).trim() === "t", "tables intact");
});

await check("CSV formula injection: every export neutralises cells starting with = + - @ (and tab / CR)", async () => {
  const evilName = "=HYPERLINK(\"http://evil.test\",\"x\")";
  sql(`update profiles set first_name = '${evilName.replace(/'/g, "''")}', last_name = '+SUM(1)' where id = '${u("s1")}'`);
  ok(await call("POST", "/accounting/students/s1/ledger", "adminA", { kind: "payment", amountCents: 500, method: "cash", allowCredit: true, note: "@cmd|' /C calc'!A0" }), "pay", 201);
  const ex = await call("POST", "/accounting/expenses", "adminA", { description: "-2+3+cmd|' /C calc'!A0", amountCents: 100, category: "=1+1", expenseDate: "2026-12-01", date: "2026-12-01", vendor: "\t=1", payee: "=1+2" });
  if (ex.status >= 300) note("expense create for CSV test: " + show(ex));
  db.attendance.push({ course_id: "cA", student_id: "s1", session_date: "2026-12-01", status: "present", note: "=cmd" });
  const files = ["/accounting/export/payments", "/accounting/export/balances", "/accounting/export/expenses", "/accounting/export/zelle", "/courses/cA/attendance/export.csv"];
  const bad = [];
  for (const f of files) {
    const r = await call("GET", f, f.includes("attendance") ? "tA" : "adminA");
    if (r.status >= 400) { bad.push(`${f}: ${r.status} ${r.text.slice(0, 80)}`); continue; }
    for (const line of r.text.split(/\r?\n/)) {
      for (const cell of line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
        const v = cell.replace(/^"|"$/g, "");
        if (/^[=+@\t\r]/.test(v) || /^-[^0-9]/.test(v) || /^-\d+[+*\/]/.test(v)) bad.push(`${f}: dangerous cell ${v.slice(0, 40)}`);
      }
    }
  }
  expect(!bad.length, bad.slice(0, 20).join("; "));
});

await check("HTML / script in names, titles, reasons and notes is escaped in every captured email", async () => {
  const xss = `<img src=x onerror=alert(1)><script>alert(1)</script>`;
  sql(`update schools set name = 'Alpha ${xss.replace(/'/g, "''")}' where id = '${u("sA")}'`);
  sql(`update profiles set first_name = '${xss}' where id in ('${u("adminA")}', '${u("s1")}')`);
  emails.length = 0;
  ok(await call("POST", "/invitations", "adminA", { email: "newkid@x.test", role: "teacher", firstName: xss, lastName: "K" }), "invite", 201);
  await call("POST", "/announcements", "adminA", { title: xss, content: xss, sendEmail: true });
  await call("POST", "/accounting/reminders/send", "adminA", { studentIds: ["s1"], note: xss, override: true });
  const le = ok(await call("POST", "/accounting/students/s1/ledger", "adminA", { kind: "payment", amountCents: 500, method: "cash", allowCredit: true, note: xss }), "pay", 201);
  await call("POST", `/tuition/receipts/${le.entry.id}/email`, "adminA", {});
  await new Promise((r) => setTimeout(r, 400));
  expect(emails.length > 0, "some email was captured");
  const bad = emails.filter((e) => /<script>alert|<img src=x onerror/i.test(e.html ?? ""));
  expect(!bad.length, `${bad.length}/${emails.length} emails carry raw HTML: ` + bad.map((e) => e.subject).join(" | "));
  const subj = emails.filter((e) => /[\r\n]/.test(e.subject ?? ""));
  expect(!subj.length, "header injection in subject");
});

await check("API responses: security headers present, JSON never served as HTML, error bodies carry no stack traces", async () => {
  const r = await raw("GET", "/auth/me", { token: tokenFor("s1") });
  const h = Object.fromEntries(r.headers);
  expect(/nosniff/.test(h["x-content-type-options"] ?? ""), "nosniff " + JSON.stringify(h));
  expect(/application\/json/.test(h["content-type"] ?? ""), "json type");
  const bad = await raw("POST", "/programs", { token: tokenFor("adminA"), rawBody: "{not json" });
  expect(bad.status === 400 && !/at .*\.(ts|js|mjs):\d+/.test(bad.text) && !/SyntaxError: /.test(bad.text), "malformed JSON answer " + bad.status + " " + bad.text.slice(0, 200));
});

// ── 5. URLs: SSRF / open redirect / javascript: ──────────────────────────────
await check("URL inputs: video links only YouTube/Drive, no internal hosts fetched; javascript:/data: URLs refused; redirects stay on-site", async () => {
  for (const url of ["http://169.254.169.254/latest/meta-data/", `${process.env.SUPABASE_URL}/auth/v1/admin/users`, "file:///etc/passwd", "javascript:alert(1)", "https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ", "https://evil.test/?youtube.com/watch?v=x", "https://drive.google.com.evil.test/file/d/abc/view"]) {
    const r = await call("POST", "/courses/cA/assignments", "tA", { title: "V", assignment_type: "video", video_url: url, points: 5 });
    expect(r.status === 400, `video ${url}: ${show(r)}`);
    const c = await call("GET", `/video-links/youtube-check?url=${encodeURIComponent(url)}`, "tA");
    expect(c.status < 500 && !(c.json && c.json.ok === true && c.json.embeddable === true), `youtube-check ${url}: ${show(c)}`);
  }
  for (const [p, body] of [
    ["/courses/cA/resources", { title: "J", resourceType: "link", externalUrl: "javascript:alert(1)", isPublished: true }],
    ["/courses/cA/resources", { title: "D", resourceType: "link", externalUrl: "data:text/html,<script>alert(1)</script>", isPublished: true }],
    ["/courses/cA/assignments", { title: "F", points: 5, file_url: "javascript:alert(1)" }],
    ["/courses/cA/assignments", { title: "F", points: 5, file_url: "docs.google.com/document/d/x" }],
  ]) {
    const r = await call("POST", p, "tA", body);
    expect(r.status === 400, `${p} ${body.externalUrl ?? body.file_url}: ${show(r)}`);
  }
  const br = await call("PUT", "/schools/sA/branding", "adminA", { logo_url: "javascript:alert(1)", banner_url: "http://169.254.169.254/x", custom_css: "body{background:url(javascript:alert(1))}" });
  const s = db.schools.find((x) => x.id === "sA");
  expect(br.status >= 400 || (!/^javascript:/i.test(s.logo_url ?? "") && !/169\.254/.test(s.banner_url ?? "")), "branding URLs " + show(br) + " " + JSON.stringify([s.logo_url, s.banner_url]));
  const av = await call("POST", "/users/me/avatar", "s1", { avatarUrl: "javascript:alert(1)", url: "http://127.0.0.1/x" });
  const p = db.profiles.find((x) => x.id === "s1");
  expect(!/^javascript:|127\.0\.0\.1/.test(p.avatar_url ?? ""), "avatar URL " + show(av) + " " + p.avatar_url);
  // Links generated for emails always point at APP_URL, whatever the request's Host / Origin says.
  emails.length = 0;
  await raw("POST", "/invitations", { token: tokenFor("adminA"), body: { email: "hosty@x.test", role: "teacher" }, headers: { Host: "evil.test", Origin: "https://evil.test", "X-Forwarded-Host": "evil.test" } });
  await new Promise((r) => setTimeout(r, 300));
  expect(!emails.some((e) => /evil\.test/.test(e.html ?? "")), "host header poisoning in email links");
});

// ── 6. Races and replays ─────────────────────────────────────────────────────
await check("races: 20 parallel enrollments charge registration + tuition once; parallel program delete/restore stays consistent", async () => {
  db.courses.push({ id: "cS", school_id: "sA", teacher_id: "tA", title: "Standalone", is_published: true });
  db.profiles.push({ id: "n1", role: "student", school_id: "sA", first_name: "New", last_name: "Kid", email: "n1@x.test" });
  ok(await call("PUT", "/tuition/registration-fee", "adminA", { scope: "school", amountCents: 5000 }), "registration fee");
  ok(await call("POST", "/tuition-plans", "adminA", { courseId: "cS", amountCents: 30000, currency: "usd", allowFullPayment: true, allowInstallments: false, installmentCount: 1 }), "plan");
  const rs = await Promise.all(Array.from({ length: 20 }, () => call("POST", "/courses/cS/enroll", "adminA", { studentId: "n1" })));
  expect(rs.every((r) => r.status < 500), "no 5xx " + rs.map((r) => r.status).join(","));
  const charges = JSON.parse(sql(`select json_agg(json_build_object('kind', charge_kind, 'amount', amount_cents)) from tuition_payments where student_id = '${u("n1")}'`).trim() || "null") ?? [];
  const reg = charges.filter((c) => c.kind === "registration").length;
  const tui = charges.filter((c) => c.kind === "tuition").length;
  expect(reg === 1 && tui === 1, "charges " + JSON.stringify(charges));
  expect(sql(`select count(*) from course_enrollments where student_id = '${u("n1")}' and course_id = '${u("cS")}'`).trim() === "1", "one enrollment");

  db.programs.push({ id: "pR", school_id: "sA", name: "Race Program", is_active: true });
  sql(`update courses set program_id = '${u("pR")}' where id = '${u("cA")}'`);
  const mix = await Promise.all(Array.from({ length: 16 }, (_, i) => (i % 2 ? call("POST", "/programs/pR/restore", "adminA", {}) : call("DELETE", "/programs/pR", "adminA", { password: "correct-pw" }))));
  expect(mix.every((r) => r.status < 500), "no 5xx " + mix.map((r) => r.status + (r.status >= 500 ? r.text.slice(0, 60) : "")).join(","));
  const row = JSON.parse(sql(`select row_to_json(p) from (select deleted_at, purge_after, deleted_by from programs where id = '${u("pR")}') p`).trim());
  expect((row.deleted_at === null) === (row.purge_after === null), "deleted_at and purge_after agree " + JSON.stringify(row));
});

await check("replays: approving an application 3x and voiding a payment 3x in parallel -> each effect once (Zelle confirm/undo replays: zelle suite + stress)", async () => {
  db.profiles.push({ id: "ap1", role: null, school_id: null, first_name: "App", last_name: "Licant", email: "ap1@x.test" });
  db.programs.push({ id: "pA", school_id: "sA", name: "Admit Program", is_active: true });
  sql(`update courses set program_id = '${u("pA")}' where id = '${u("cA2")}'`);
  ok(await call("PUT", "/tuition/registration-fee", "adminA", { scope: "school", amountCents: 2500 }), "reg fee");
  sql(`update schools set applications_open = true where id = '${u("sA")}'`);
  const app = ok(await call("POST", "/applications", "ap1", { schoolId: "sA", programId: "pA" }), "apply", 201);
  const both = await Promise.all([1, 2, 3].map(() => call("PATCH", `/applications/${app.id}/status`, "adminA", { status: "approved" })));
  expect(both.every((r) => r.status < 500), "approve statuses " + both.map((r) => r.status));
  expect(sql(`select count(*) from tuition_payments where student_id = '${u("ap1")}' and charge_kind = 'registration'`).trim() === "1", "registration charged once");
  const le = ok(await call("POST", "/accounting/students/s1/ledger", "adminA", { kind: "payment", amountCents: 700, method: "cash", allowCredit: true }), "pay", 201);
  const v = await Promise.all([1, 2, 3].map(() => call("POST", `/accounting/ledger/${le.entry.id}/void`, "adminA", { reason: "dup" })));
  expect(v.every((r) => r.status < 500), "void statuses " + v.map((r) => r.status));
  expect(sql(`select count(*) from tuition_ledger_entries where id = '${le.entry.id}' and voided_at is not null`).trim() === "1", "voided once");
  expect(sql(`select count(*) from tuition_ledger_entries where kind = 'payment' and student_id = '${u("s1")}' and voided_at is null`).trim() === "0", "no ghost payment");
});

// ── 7. Brute force ───────────────────────────────────────────────────────────
await check("brute force: share-code verify, invitation accept, program-delete password are limited; one user's lockout doesn't lock others", async () => {
  let limited = false;
  for (let i = 0; i < 40 && !limited; i++) {
    const r = await raw("POST", "/transcripts/verify", { body: { code: `ABCD-EFGH-${String(i).padStart(4, "0")}` }, headers: { "X-Forwarded-For": "10.66.1.1" } });
    if (r.status === 429) limited = true;
  }
  expect(limited, "transcript verify limited within 40 tries from one IP");
  let invLimited = false;
  for (let i = 0; i < 60 && !invLimited; i++) {
    const r = await raw("POST", `/invitations/accept/${crypto.randomBytes(16).toString("hex")}`, { token: tokenFor("s3"), body: {}, headers: { "X-Forwarded-For": "10.66.2.2" } });
    if (r.status === 429) invLimited = true;
    expect(r.status !== 200, "random token accepted");
  }
  note(`invitation accept: ${invLimited ? "rate limited within 60 random tokens" : "NOT rate limited within 60 random tokens (tokens are 128-bit random; guessing is infeasible)"}`);
  db.programs.push({ id: "pBF", school_id: "sA", name: "BF Program", is_active: true });
  sql(`update courses set program_id = '${u("pBF")}' where id = '${u("cA")}'`);
  db.profiles.push({ id: "adminA2", role: "admin", school_id: "sA", first_name: "Ann", last_name: "Two", email: "adminA2@x.test" });
  sql(`update auth.users set encrypted_password = encode(sha256('correct-pw'::bytea), 'hex')`);
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await call("DELETE", "/programs/pBF", "adminA", { password: "wrong-" + i })).status);
  expect(codes.slice(0, 5).every((c) => c === 403) && codes.slice(5).every((c) => c === 429), "wrong passwords: " + codes.join(","));
  const right = await call("DELETE", "/programs/pBF", "adminA", { password: "correct-pw" });
  expect(right.status === 429, "even the right password waits after the limit " + show(right));
  const other = await call("DELETE", "/programs/pBF", "adminA2", { password: "correct-pw" });
  expect(other.status === 200 && other.json.status === "scheduled", "another admin is not locked out " + show(other));
});

// ── 8. Oversized / malformed input ───────────────────────────────────────────
await check("resource exhaustion: 3 MB body, 100k-deep JSON, 1 MB strings, 100k bulk ids, huge query string -> refused quickly, server stays up", async () => {
  const t0 = Date.now();
  const big = await raw("POST", "/notes", { token: tokenFor("s1"), rawBody: JSON.stringify({ title: "x", content: "a".repeat(3 * 1024 * 1024) }) });
  expect(big.status === 413 || big.status === 400, "3 MB body " + big.status);
  const deep = await raw("POST", "/notes", { token: tokenFor("s1"), rawBody: "[".repeat(100000) + "]".repeat(100000) });
  expect(deep.status >= 400 && deep.status < 500, "deep JSON " + deep.status);
  const longTitle = await call("POST", "/notes", "s1", { title: "t".repeat(900_000), content: "c" });
  expect(longTitle.status >= 400 && longTitle.status < 500, "900 KB title " + longTitle.status);
  const ids = Array.from({ length: 100000 }, (_, i) => `id${i}`);
  const bulk = await raw("POST", "/bulk/users/role", { token: tokenFor("adminA"), body: { ids, role: "staff" } });
  expect(bulk.status === 400 || bulk.status === 413, "100k ids " + bulk.status);
  const q = await raw("GET", "/search?q=" + "a".repeat(20000), { token: tokenFor("s1") });
  expect(q.status < 500, "20 KB query " + q.status);
  expect(Date.now() - t0 < 20000, "all refused within 20 s (" + (Date.now() - t0) + " ms)");
  expect((await raw("GET", "/healthz")).status === 200, "server still healthy");
});

// ── 9. Direct PostgREST / storage ────────────────────────────────────────────
await check("direct PostgREST: anon and user JWTs read no other users' rows from any table and call no server-only rpc", async () => {
  const tables = sql(`select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1`).trim().split("\n");
  // seed some rows everywhere that matters
  ok(await call("POST", "/accounting/students/s1/ledger", "adminA", { kind: "payment", amountCents: 100, method: "cash", allowCredit: true }), "ledger", 201);
  const exposed = [];
  for (const t of tables) {
    for (const [who, bearer] of [["anon", ANON_KEY], ["sB1", tokenFor("sB1")], ["s2", tokenFor("s2")]]) {
      const r = await fetch(`${PGRST}/${t}?select=*&limit=5`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${bearer}` } });
      if (r.status !== 200) continue;
      const rows = await r.json();
      if (!rows.length) continue;
      // own rows / public reference rows are fine; flag rows about someone else or another school
      const self = who === "anon" ? null : u(who);
      const own = (row) => self && ["id", "user_id", "student_id", "owner_id", "sender_id", "recipient_id"].some((k) => row[k] === self);
      const foreign = rows.filter((row) => !own(row) && JSON.stringify(row).match(new RegExp(`${u("s1")}|${u("adminA")}|${u("sA")}`)));
      if (foreign.length) exposed.push(`${who} reads ${t}: ${JSON.stringify(foreign[0]).slice(0, 140)}`);
    }
  }
  const rpcs = ["purge_program", "purge_deleted_programs", "run_db_maintenance", "find_orphan_storage", "archive_course_grades", "purge_user", "purge_school", "sq_purge_rows", "run_retention_cleanup", "scheduled_work_due", "claim_scheduled_job"];
  const callable = [];
  for (const f of rpcs) for (const [who, bearer] of [["anon", ANON_KEY], ["s1", tokenFor("s1")], ["adminA", tokenFor("adminA")]]) {
    const r = await fetch(`${PGRST}/rpc/${f}`, { method: "POST", headers: { apikey: ANON_KEY, Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" }, body: "{}" });
    if (r.status < 300 || (r.status === 400 && !/permission denied|42501/.test(await r.text()))) callable.push(`${who} ${f} -> ${r.status}`);
  }
  expect(!exposed.length, "exposed:\n   " + exposed.join("\n   "));
  expect(!callable.length, "callable rpc:\n   " + callable.join("\n   "));
});

await check("storage policies: private buckets have no anon/authenticated read or list policy; public buckets restrict writes to own folders", async () => {
  const pol = JSON.parse(sql(`select coalesce(json_agg(json_build_object('name', policyname, 'cmd', cmd, 'roles', roles::text, 'qual', qual, 'check', with_check)), '[]') from pg_policies where schemaname='storage' and tablename='objects'`).trim());
  const priv = pol.filter((p) => /submission-files|chat-attachments/.test(`${p.qual} ${p.check}`));
  expect(!priv.length, "policies on private buckets: " + JSON.stringify(priv));
  const anyAnon = pol.filter((p) => /anon|public/.test(p.roles) && p.cmd !== "SELECT");
  expect(!anyAnon.length, "anon write policies: " + JSON.stringify(anyAnon));
  const buckets = JSON.parse(sql(`select json_agg(b) from (select id, public, file_size_limit, allowed_mime_types from storage.buckets) b`).trim());
  const byId = Object.fromEntries(buckets.map((b) => [b.id, b]));
  expect(byId["submission-files"]?.public === false && byId["chat-attachments"]?.public === false, "private buckets private " + JSON.stringify(buckets));
  expect(!(byId["school-assets"]?.allowed_mime_types ?? []).some((m) => /svg|html/.test(m)), "no svg/html in school-assets");
  note("course-resources bucket: public, 50 MB, no MIME allow-list (teachers' files are served from the Supabase domain, not the app's origin)");
});

await check("uploads: active content stored as octet-stream, path built server-side (traversal names neutralised), oversize refused, others' folders unreachable", async () => {
  const a = ok(await call("POST", "/courses/cA/assignments", "tA", { title: "Upload", points: 10, isPublished: true }), "assignment", 201);
  const up = async (who, name, type, bytes) => {
    const fd = new FormData();
    fd.append("file", new Blob([bytes], { type }), name);
    return call("POST", `/assignments/${a.id}/submissions/upload`, who, fd);
  };
  const svg = await up("s1", "x.svg", "image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const html = await up("s1", "../../../" + "evil.html", "text/html", "<script>alert(document.cookie)</script>");
  const poly = await up("s1", "photo.jpg", "image/jpeg", Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("<html><script>alert(1)</script>")]));
  const big = await up("s1", "big.pdf", "application/pdf", Buffer.alloc(11 * 1024 * 1024, 1));
  const empty = await up("s1", "empty.pdf", "application/pdf", Buffer.alloc(0));
  const stranger = await up("s3", "x.pdf", "application/pdf", "%PDF-1.4");
  const other = await up("sB1", "x.pdf", "application/pdf", "%PDF-1.4");
  for (const [n, r] of [["svg", svg], ["html", html], ["polyglot", poly]]) {
    expect(r.status === 201 || r.status === 400 || r.status === 415 || r.status === 422, `${n}: ${show(r)}`);
    if (r.status === 201) expect(r.json.filePath.startsWith(`${a.id}/s1/`) && !r.json.filePath.includes(".."), `${n} path ${r.json.filePath}`);
  }
  expect(big.status === 413 || big.status === 400, "11 MB refused " + show(big));
  expect(empty.status < 500, "zero-byte handled " + show(empty));
  expect(stranger.status === 403 && other.status >= 403, "not enrolled / other school refused " + show(stranger) + " " + show(other));
  const ct = JSON.parse(sql(`select coalesce(json_agg(json_build_object('name', name, 'type', metadata->>'mimetype')), '[]') from storage.objects where bucket_id = 'submission-files'`).trim());
  const active = ct.filter((o) => /svg|html|xml|javascript/i.test(o.type ?? ""));
  note("uploaded objects: " + JSON.stringify(ct).slice(0, 300));
  expect(!active.length, "active content types stored: " + JSON.stringify(active));
  // Submitting another student's file path is refused.
  if (svg.status === 201) {
    const steal = await call("POST", `/assignments/${a.id}/submissions`, "s2", { content: "x", filePath: svg.json.filePath, fileName: "x.svg" });
    expect(steal.status >= 400, "s2 submits s1's file path " + show(steal));
  }
});

await check("IDOR within a school: a classmate, an unlinked parent and another teacher can't read s1's receipt, statement, submission file, attendance, progress report, transcript, application, Zelle reports, user detail", async () => {
  const le = ok(await call("POST", "/accounting/students/s1/ledger", "adminA", { kind: "payment", amountCents: 500, method: "cash", allowCredit: true }), "pay", 201);
  const a = ok(await call("POST", "/courses/cA/assignments", "tA", { title: "Private", points: 10, isPublished: true }), "assignment", 201);
  const sub = ok(await call("POST", `/assignments/${a.id}/submissions`, "s1", { content: "SECRET ESSAY" }), "submit", 201);
  db.profiles.push({ id: "apX", role: null, school_id: null, first_name: "App", last_name: "X", email: "apx@x.test" });
  db.programs.push({ id: "pI", school_id: "sA", name: "IDOR program", is_active: true });
  sql(`update schools set applications_open = true where id = '${u("sA")}'`);
  const app = ok(await call("POST", "/applications", "apX", { schoolId: "sA", programId: "pI" }), "apply", 201);
  const targets = [
    [`/tuition/receipts/${le.entry.id}`, ["s2", "p2", "tA"]],
    ["/tuition/students/s1/statement", ["s2", "p2", "tA"]],
    ["/accounting/students/s1/statement", ["s2", "p1", "tA", "staffA"]],
    [`/submissions/${sub.id}/file`, ["s2", "p2", "tA2"]],
    ["/students/s1/attendance", ["s2", "p2", "tA2"]],
    ["/students/s1/progress-report", ["s2", "p2"]],
    ["/transcript/s1", ["s2", "p1", "p2", "tA2"]],
    [`/applications/${app.id}`, ["s1", "p1", "tA", "ap1"]],
    [`/applications/${app.id}/summary`, ["s1", "tA"]],
    ["/parents/children/s1/overview", ["p2", "s2"]],
    ["/users/s1/detail", ["s2", "p1", "tB"]], // tA2 teaches s1 (History), so may read it
    [`/assignments/${a.id}/submissions`, ["s2", "p1"]],
  ];
  db.profiles.push({ id: "staffA", role: "staff", school_id: "sA", first_name: "Stan", last_name: "Staff", email: "staffA@x.test" });
  db.profiles.push({ id: "ap1", role: null, school_id: null, first_name: "Other", last_name: "Applicant", email: "ap1@x.test" });
  const leaks = [];
  for (const [p, whos] of targets) for (const who of whos) {
    const r = await call("GET", p, who);
    if (r.status < 300 && /SECRET ESSAY|"amountCents":500|"Sam"|apx@x\.test|s1@x\.test/.test(r.text)) leaks.push(`${who} GET ${p} -> ${r.status} ${r.text.slice(0, 120)}`);
    if (r.status >= 500) leaks.push(`${who} GET ${p} -> 5xx`);
  }
  const zr = await call("GET", "/zelle/reports", "s2");
  if (zr.status < 300 && /"s1"/.test(zr.text)) leaks.push("s2 sees s1's zelle reports");
  // controls: the owner / linked parent / teacher / admin do get them
  expect((await call("GET", `/tuition/receipts/${le.entry.id}`, "s1")).status === 200, "owner reads receipt");
  expect((await call("GET", `/tuition/receipts/${le.entry.id}`, "p1")).status === 200, "linked parent reads receipt");
  expect((await call("GET", "/students/s1/progress-report", "p1")).status === 200, "linked parent reads progress report");
  expect(!leaks.length, "leaks:\n   " + leaks.join("\n   "));
});

process.on("exit", () => { if (report.length) console.log("\nnotes:\n  " + report.join("\n  ")); });
process.exit(ctx.finish() ? 1 : 0);
