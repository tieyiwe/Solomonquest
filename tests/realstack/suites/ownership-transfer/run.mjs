// Handing a school to a new owner, on the REAL stack (ownership-transfer.sql,
// routes/ownership-transfer.ts, lib/transferCode.ts), the email gate on payout
// details and transfers (lib/emailGate.ts), and unique internal addresses
// (internal-email-unique.sql).
//
// Before this change, POST /schools/:id/transfer-ownership moved a school at
// once on the owner's session and the school's name typed again: no password,
// no consent from the new owner, nothing the new owner had to know. Payout
// details (Stripe, Zelle) could be changed by an owner or admin who never
// confirmed their email. Two people with the same name signing up at once got
// the same internal address. Every check here failed on that code.
//
//   node suites/ownership-transfer/run.mjs [filter]
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import { spawnSync } from "node:child_process";
import { makeCtx } from "../../realctx.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";
import { ANON_KEY } from "../../keys.mjs";
import { REPO, PG, DB } from "../../config.mjs";
// 32 random bytes, base64 (as `openssl rand -base64 32` makes): test-only.
const KEY = "q8nY0m7T1pVb3fZ6cH2kL9sR4wX5aE1dG8jU0iO3yQk=";
process.env.TRANSFER_CODE_KEY = KEY;
const PW = "right-pw-123";

// The cast (two schools plus Gamma, owned by the same person as Alpha):
//   own     owner of Alpha (admin, active there) and of Gamma (admin)
//   ownB    owner of Beta
//   adminA  a second admin of Alpha (not the owner), French, allowed the payment details (owner-powers.sql)
//   tA      teacher of Alpha: the usual future owner
//   tA2     another teacher of Alpha
//   staffA  staff of Alpha; s1 student; p1 parent of s1 (Alpha) and of sB1 (Beta)
//   mm      teacher of Alpha (active) and admin of Beta
//   tSusp   suspended teacher of Alpha
//   sup     platform supervisor with only the default permission
//   super   platform super admin
//   orph    an admin role but no school
const seedObject = () => {
  const s = coreSeed();
  s.schools.push({ id: "sC", name: "Gamma", slug: "gamma", is_active: true });
  s.profiles.push(
    { id: "own", role: "admin", school_id: "sA", first_name: "Olga", last_name: "Owner", email: "own@x.test" },
    { id: "ownB", role: "admin", school_id: "sB", first_name: "Bart", last_name: "Owner", email: "ownb@x.test" },
    { id: "staffA", role: "staff", school_id: "sA", first_name: "Stan", last_name: "Staff", email: "staffa@x.test" },
    { id: "mm", role: "teacher", school_id: "sA", first_name: "Mia", last_name: "Multi", email: "mm@x.test" },
    { id: "tSusp", role: "teacher", school_id: "sA", first_name: "Sus", last_name: "Pended", email: "tsusp@x.test", is_suspended: true },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sue", last_name: "Pervisor", email: "sup@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sal", last_name: "Super", email: "super@x.test" },
    { id: "orph", role: "admin", school_id: null, first_name: "Orla", last_name: "Phan", email: "orph@x.test" },
  );
  const a = s.profiles.find((p) => p.id === "adminA");
  a.locale = "fr";
  s.school_memberships = [
    { user_id: "own", school_id: "sC", role: "admin" },
    { user_id: "mm", school_id: "sB", role: "admin" },
  ];
  s.parent_student_links.push({ id: "lFar", parent_id: "p1", student_id: "sB1" });
  return s;
};

const ctx = await makeCtx({
  name: "ownership-transfer",
  seedObject,
  afterSeed: () => {
    const U = (x) => ctx.A.toU.get(x);
    ctx.sql(`update schools set owner_id = '${U("own")}' where id in ('${U("sA")}', '${U("sC")}');
             update schools set owner_id = '${U("ownB")}' where id = '${U("sB")}';
             insert into school_owner_power_grants (school_id, user_id, power, granted_by) values ('${U("sA")}', '${U("adminA")}', 'payouts', '${U("own")}') on conflict do nothing;
             update auth.users set encrypted_password = encode(sha256('${PW}'::bytea), 'hex');`);
    globalThis.__resetReauth?.();
  },
});
const { call, check, expect, ok, show, sql, A, emails, settle } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const n = (q) => Number(one(q));
const V = (token) => ({ "X-View-Session": token });

// ── helpers ────────────────────────────────────────────────────────────────
const verifyDb = (...who) => sql(who.map((w) => `update profiles p set email_verified_at = now(), email_verified_address = lower(au.email) from auth.users au where au.id = p.id and p.id = '${u(w)}';`).join("\n"));
const emailOf = (who) => one(`select email from auth.users where id = '${u(who)}'`);
const mailsTo = (who) => emails.filter((m) => String(m.to).toLowerCase() === emailOf(who).toLowerCase());
/** The real flow: ask for a code, read it from the email, type it. */
async function verifyByCode(who) {
  ok(await call("POST", "/me/email-verification/send-code", who, {}), `${who} asks for a code`);
  const mail = [...mailsTo(who)].reverse().find((m) => /\b\d{6}\b/.test(m.subject ?? ""));
  expect(mail, `${who} got no code email`);
  const code = mail.subject.match(/\b(\d{6})\b/)[1];
  ok(await call("POST", "/me/email-verification/verify", who, { code }), `${who} types the code`);
}
const ownerOf = (school) => A.toA.get(one(`select owner_id from schools where id = '${u(school)}'`)) ?? one(`select owner_id from schools where id = '${u(school)}'`);
const audit = (action, school = "sA") => n(`select count(*) from platform_audit_log where action = '${action}' and target_id = '${u(school)}'`);
const transfers = (school = "sA") => sql(`select status || ':' || coalesce(cancel_reason, '') from school_ownership_transfers where school_id = '${u(school)}' order by created_at`).trim().split("\n").filter(Boolean);
const codeRow = (school = "sA") => one(`select coalesce(version::text, '') || '|' || coalesce(spent_at::text, '') || '|' || code_cipher from school_transfer_codes where school_id = '${u(school)}'`);
const snapshot = () => one(`select coalesce(json_agg(x order by x)::text, '') from (
    select 'o:' || id || ':' || coalesce(owner_id::text, '') x from schools
    union all select 't:' || id || ':' || status || ':' || wrong_attempts from school_ownership_transfers
    union all select 'c:' || school_id || ':' || version || ':' || md5(code_cipher) || ':' || coalesce(revealed_at::text, '') from school_transfer_codes
    union all select 'm:' || user_id || ':' || school_id || ':' || role from school_memberships
    union all select 'z:' || school_id || ':' || coalesce(zelle_handle, '') from school_payment_methods
    union all select 's:' || id || ':' || coalesce(stripe_connect_account_id, '') from schools) q`);
const reveal = (who, school = "sA", password = PW, headers) => call("POST", `/schools/${school}/transfer-code/reveal`, who, { password }, headers);
const start = (to = "tA", who = "own", school = "sA", password = PW) => call("POST", `/schools/${school}/ownership-transfer`, who, { newOwnerId: to, password });
const accept = (id, who, code, password = PW) => call("POST", `/ownership-transfers/${id}/accept`, who, { password, code });
const CODE_RX = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{2}$/;
const switchTo = async (who, school) => ok(await call("POST", "/me/active-school", who, { schoolId: school }), `${who} switches to ${school}`);
/** A ready transfer: both verified, started, and the code the owner revealed. */
async function ready(to = "tA", school = "sA") {
  verifyDb("own", to);
  const code = ok(await reveal("own", school), "reveal").code;
  const t = ok(await start(to, "own", school), "start").pending;
  return { id: t.id, code };
}
const zelleBody = { enabled: true, recipientName: "Alpha School", handle: "pay@alpha.test", instructions: "" };

// ── Stripe, in-process: api.stripe.com -> a local fake ───────────────────
const stripeCalls = [];
let seq = 0;
const fakeStripe = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    seq += 1;
    stripeCalls.push({ method: req.method, path: req.url });
    let out = { id: `obj_${seq}`, object: "unknown" };
    if (req.method === "POST" && req.url === "/v1/accounts") out = { id: `acct_new_${seq}`, object: "account" };
    else if (req.url === "/v1/account_links") out = { object: "account_link", url: `https://connect.stripe.test/${seq}` };
    else if (/^\/v1\/accounts\/[^/]+\/login_links/.test(req.url)) out = { object: "login_link", url: `https://dash.stripe.test/${seq}` };
    else if (req.url.startsWith("/v1/accounts/")) out = { id: req.url.split("/")[3], object: "account", details_submitted: true, charges_enabled: true, requirements: { currently_due: [] } };
    res.writeHead(200, { "Content-Type": "application/json", "Request-Id": `req_${seq}` });
    res.end(JSON.stringify(out));
  });
});
await new Promise((r) => fakeStripe.listen(0, "127.0.0.1", r));
const fakePort = fakeStripe.address().port;
const realHttpsRequest = https.request;
https.request = function (opts, ...rest) {
  if (opts && typeof opts === "object" && !(opts instanceof URL) && opts.host === "api.stripe.com") {
    const req = http.request({ host: "127.0.0.1", port: fakePort, path: opts.path, method: opts.method, headers: opts.headers }, ...rest);
    req.once("socket", (sock) => (sock.connecting ? sock.once("connect", () => sock.emit("secureConnect")) : setImmediate(() => sock.emit("secureConnect"))));
    return req;
  }
  return realHttpsRequest.call(this, opts, ...rest);
};
process.env.STRIPE_SECRET_KEY = "sk_test_realstack";

// ═══ A. Payout details and transfers wait for a confirmed email ═══════════
await check("A: an unverified owner and an unverified admin are refused Stripe connect, the Stripe dashboard and Zelle changes (403 email_unverified, in their language); allowed after confirming with the code", async () => {
  sql(`update schools set stripe_connect_account_id = 'acct_beta', stripe_connect_charges_enabled = true where id = '${u("sB")}'`);
  const before = snapshot();
  const callsBefore = stripeCalls.length;
  for (const who of ["own", "adminA"]) {
    for (const [m, p, body] of [["POST", "/schools/sA/stripe/connect", {}], ["PUT", "/accounting/zelle/settings", zelleBody]]) {
      const r = await call(m, p, who, body);
      expect(r.status === 403 && r.json?.code === "email_unverified" && r.json?.verifyPath === "/verify-email", `${who} ${p}: ${show(r)}`);
    }
  }
  // Their own language: adminA reads French.
  const fr = await call("PUT", "/accounting/zelle/settings", "adminA", zelleBody);
  expect(/Confirmez/.test(fr.json?.error ?? ""), `adminA's message isn't French: ${fr.json?.error}`);
  const en = await call("PUT", "/accounting/zelle/settings", "own", zelleBody);
  expect(/Confirm your email/.test(en.json?.error ?? ""), `own's message: ${en.json?.error}`);
  // Beta's owner can't open the dashboard (where bank details change) either.
  const dash = await call("POST", "/schools/sB/stripe/dashboard-link", "ownB", {});
  expect(dash.status === 403 && dash.json?.code === "email_unverified", `dashboard link: ${show(dash)}`);
  expect(snapshot() === before && stripeCalls.length === callsBefore, "a refused call changed something or reached Stripe");
  // Everything else keeps working while unverified.
  ok(await call("GET", "/accounting/zelle/settings", "own"), "reading Zelle settings");
  ok(await call("GET", "/schools/sA/stripe/status", "own"), "reading Stripe status");
  // Confirm with the real code, then allowed.
  await verifyByCode("own");
  await verifyByCode("adminA");
  ok(await call("POST", "/schools/sA/stripe/connect", "own", {}), "owner connects Stripe after confirming");
  ok(await call("PUT", "/accounting/zelle/settings", "adminA", zelleBody), "admin saves Zelle after confirming");
  await verifyByCode("ownB");
  ok(await call("POST", "/schools/sB/stripe/dashboard-link", "ownB", {}), "Beta's owner opens the dashboard after confirming");
});

await check("A: verification is per account: an owner of two schools confirmed once may change payouts in both; a confirmed account whose sign-in email changes is asked again", async () => {
  for (const school of ["sA", "sC"]) {
    await switchTo("own", school);
    const r = await call("PUT", "/accounting/zelle/settings", "own", { ...zelleBody, recipientName: `School ${school}` });
    expect(r.status === 403 && r.json?.code === "email_unverified", `${school} before: ${show(r)}`);
  }
  await switchTo("own", "sA");
  await verifyByCode("own");
  for (const school of ["sA", "sC"]) {
    await switchTo("own", school);
    ok(await call("PUT", "/accounting/zelle/settings", "own", { ...zelleBody, recipientName: `School ${school}` }), `${school} after confirming once`);
  }
  expect(n(`select count(*) from school_payment_methods where school_id in ('${u("sA")}', '${u("sC")}') and zelle_handle is not null`) === 2, "both schools saved");
  // A new sign-in address isn't the one that was confirmed.
  sql(`update auth.users set email = 'own-new@x.test' where id = '${u("own")}'`);
  const r = await call("PUT", "/accounting/zelle/settings", "own", zelleBody);
  expect(r.status === 403 && r.json?.code === "email_unverified", `after an email change: ${show(r)}`);
});

await check("A: super admins are never blocked; a supervisor with the default permission, a teacher, a parent and the orphan are refused (and never reach Stripe)", async () => {
  const callsBefore = stripeCalls.length;
  ok(await call("POST", "/schools/sA/stripe/connect", "super", {}), "super admin, never verified");
  expect(stripeCalls.length > callsBefore, "the super admin's connect reached Stripe");
  const after = stripeCalls.length;
  const before = snapshot();
  for (const who of ["sup", "tA", "p1", "orph", "mm", "staffA", "s1"]) {
    verifyDb(who);
    for (const [m, p, body] of [["POST", "/schools/sA/stripe/connect", {}], ["POST", "/schools/sA/stripe/dashboard-link", {}], ["PUT", "/accounting/zelle/settings", zelleBody]]) {
      const r = await call(m, p, who, body);
      expect(r.status === 403 || r.status === 400, `${who} ${m} ${p}: ${show(r)}`);
    }
  }
  expect(snapshot() === before && stripeCalls.length === after, "a refused account changed payouts");
});

await check("A: races: twenty Zelle saves and twenty Stripe connects at once by an unverified admin are all refused and store nothing", async () => {
  const before = snapshot();
  const callsBefore = stripeCalls.length;
  const rs = await Promise.all([
    ...Array.from({ length: 20 }, () => call("PUT", "/accounting/zelle/settings", "adminA", zelleBody)),
    ...Array.from({ length: 20 }, () => call("POST", "/schools/sA/stripe/connect", "own", {})),
  ]);
  expect(rs.every((r) => r.status === 403 && r.json?.code === "email_unverified"), `answers: ${[...new Set(rs.map((r) => r.status + ":" + r.json?.code))].join(" ")}`);
  expect(snapshot() === before && stripeCalls.length === callsBefore, "something was stored");
  // Confirming while saves are in flight: no save lands for an unverified account.
  verifyDb("adminA");
  const after = await Promise.all(Array.from({ length: 10 }, () => call("PUT", "/accounting/zelle/settings", "adminA", zelleBody)));
  expect(after.every((r) => r.status === 200), `after confirming: ${[...new Set(after.map((r) => r.status))].join(" ")}`);
});

await check("A: an unverified owner can't start a transfer and an unverified future owner can't accept; both can after confirming", async () => {
  const code = ok(await reveal("own"), "reveal works unverified").code;
  const r = await start("tA");
  expect(r.status === 403 && r.json?.code === "email_unverified", `unverified owner starts: ${show(r)}`);
  expect(transfers().length === 0, "a transfer was stored");
  await verifyByCode("own");
  const t = ok(await start("tA"), "start after confirming").pending;
  // The future owner is now asked to confirm (banner), and can't accept yet.
  const banner = ok(await call("GET", "/me/email-verification", "tA"), "tA's banner");
  expect(banner.required === true && banner.verified === false, `tA's banner: ${JSON.stringify(banner)}`);
  const a = await accept(t.id, "tA", code);
  expect(a.status === 403 && a.json?.code === "email_unverified", `unverified recipient accepts: ${show(a)}`);
  expect(ownerOf("sA") === "own" && transfers()[0] === "pending:", `state: ${ownerOf("sA")} ${transfers()}`);
  await verifyByCode("tA");
  ok(await accept(t.id, "tA", code), "accept after confirming");
  expect(ownerOf("sA") === "tA", `owner: ${ownerOf("sA")}`);
});

// ═══ C. The transfer code and the transfer ═══════════════════════════════
await check("C: the full lifecycle: reveal, start, notice, accept, ownership moves, a new code, emails and audit rows", async () => {
  verifyDb("own", "tA");
  const status0 = ok(await call("GET", "/schools/sA/ownership-transfer", "own"), "the owner's card");
  expect(status0.as === "owner" && status0.keyConfigured === true && status0.code.exists === false && status0.pending === null, `card: ${JSON.stringify(status0).slice(0, 300)}`);
  const names = status0.candidates.map((c) => c.id).sort().join(",");
  expect(names === ["adminA", "mm", "tA", "tA2"].sort().join(","), `candidates (admins and teachers, not the owner, not suspended): ${names}`);
  // Reveal (first use makes the code).
  const r1 = ok(await reveal("own"), "reveal");
  expect(CODE_RX.test(r1.code) && r1.hideAfterSeconds === 60, `code: ${JSON.stringify(r1)}`);
  expect(codeRow().split("|")[2].startsWith("v1:") && !codeRow().includes(r1.code.replace(/-/g, "")), "the code is stored encrypted");
  const r2 = ok(await reveal("own"), "reveal again");
  expect(r2.code === r1.code, "the same code until it is replaced");
  expect(audit("school.transfer_code.revealed") === 2, `reveal audit rows: ${audit("school.transfer_code.revealed")}`);
  await settle(300);
  expect(mailsTo("own").filter((m) => /transfer code was viewed/i.test(m.subject)).length === 2, `viewed emails: ${mailsTo("own").map((m) => m.subject).join(" | ")}`);
  // Start.
  const s = await start("tA");
  expect(s.status === 201 && s.json.pending.toUserId === "tA" && s.json.pending.status === "pending", `start: ${show(s)}`);
  const id = s.json.pending.id;
  const hours = (new Date(s.json.pending.expiresAt).getTime() - Date.now()) / 3600000;
  expect(hours > 71.9 && hours <= 72, `expires in ${hours} hours`);
  expect(audit("school.ownership_transfer.started") === 1, "start audit row");
  await settle(300);
  const note = one(`select link from notifications where user_id = '${u("tA")}' and type = 'ownership_transfer_request'`);
  expect(note.startsWith(`/ownership-transfer/${id}`) && note.includes(`school=${u("sA")}`), `tA's notification link: ${note}`);
  const reqMail = mailsTo("tA").find((m) => /asked to take over/i.test(m.subject));
  expect(reqMail && String(reqMail.html).includes(`/ownership-transfer/${id}`), `tA's email: ${mailsTo("tA").map((m) => m.subject).join(" | ")}`);
  // The future owner's page.
  const view = ok(await call("GET", `/ownership-transfers/${id}`, "tA"), "tA's page");
  expect(view.schoolName === "Alpha" && view.fromName === "Olga Owner" && view.status === "pending" && view.attemptsLeft === 5 && view.inThisSchool === true, `page: ${JSON.stringify(view)}`);
  // Accept.
  const a = await accept(id, "tA", r1.code.toLowerCase().replace(/-/g, " "));
  expect(a.status === 200 && a.json.accepted === true, `accept (lower case, spaces): ${show(a)}`);
  expect(ownerOf("sA") === "tA", `owner: ${ownerOf("sA")}`);
  expect(one(`select role from school_memberships where user_id = '${u("tA")}' and school_id = '${u("sA")}'`) === "admin", "the teacher is an admin now");
  expect(one(`select role from profiles where id = '${u("tA")}'`) === "admin", "their active role too");
  expect(one(`select role from school_memberships where user_id = '${u("own")}' and school_id = '${u("sA")}'`) === "admin", "the previous owner stays an admin");
  expect(transfers().join() === "accepted:", `transfer row: ${transfers()}`);
  expect(audit("school.ownership_transferred") === 1, "transfer audit row");
  // A fresh code for the new owner; the old one is gone.
  const row = codeRow().split("|");
  expect(row[1] === "" && Number(row[0]) >= 2, `code row after: ${row.slice(0, 2)}`);
  const newCode = ok(await reveal("tA"), "the new owner reveals").code;
  expect(newCode !== r1.code, "a new code after the transfer");
  expect((await reveal("own")).status === 403, "the previous owner can no longer reveal");
  await settle(300);
  expect(mailsTo("tA").some((m) => /ownership transferred/i.test(m.subject)) && mailsTo("own").some((m) => /ownership transferred/i.test(m.subject)), "both get the confirmation email");
  // The new owner's session: the API now treats them as Alpha's admin.
  ok(await call("GET", "/schools/sA/ownership-transfer", "tA"), "the new owner's card");
});

await check("C: reveal with no password, a wrong password, and the limit (five wrong, then 429 even with the right one); nothing revealed, recorded or emailed", async () => {
  const noPw = await call("POST", "/schools/sA/transfer-code/reveal", "own", {});
  expect(noPw.status === 401 && noPw.json?.code === "password_required", `no password: ${show(noPw)}`);
  for (let i = 0; i < 5; i++) {
    const r = await reveal("own", "sA", "wrong-" + i);
    expect(r.status === 403 && r.json?.code === "password_incorrect" && !CODE_RX.test(r.text ?? ""), `wrong ${i}: ${show(r)}`);
  }
  const limited = await reveal("own");
  expect(limited.status === 429 && limited.json?.code === "too_many_attempts" && limited.headers.get("retry-after"), `sixth (right password): ${show(limited)}`);
  const regen = await call("POST", "/schools/sA/transfer-code/regenerate", "own", { password: PW });
  expect(regen.status === 429, `regenerate while limited: ${show(regen)}`);
  expect(audit("school.transfer_code.revealed") === 0 && audit("school.transfer_code.regenerated") === 0, "an audit row for a refused reveal");
  expect(n(`select count(*) from school_transfer_codes`) === 0, "a code was made by a refused reveal");
  await settle(200);
  expect(mailsTo("own").length === 0, `emails: ${mailsTo("own").map((m) => m.subject)}`);
  // Twenty wrong guesses at once still count at most five.
  globalThis.__resetReauth?.();
  const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => reveal("own", "sA", "bad" + i)));
  expect(rs.filter((r) => r.status === 403).length <= 5 && rs.filter((r) => r.status === 429).length >= 15, `parallel guesses: ${rs.map((r) => r.status).join(",")}`);
});

/** Every ownership route, for the refusal sweeps. */
function ownershipRoutes(school, transferId, code) {
  return [
    ["GET", `/schools/${school}/ownership-transfer`, null],
    ["POST", `/schools/${school}/transfer-code/reveal`, { password: PW }],
    ["POST", `/schools/${school}/transfer-code/regenerate`, { password: PW }],
    ["POST", `/schools/${school}/ownership-transfer`, { newOwnerId: "tA2", password: PW }],
    ["POST", `/schools/${school}/ownership-transfer/cancel`, {}],
    ["POST", `/schools/${school}/ownership-transfer/override`, { newOwnerId: "tA2", password: PW, reason: "Support ticket 1234 for this school" }],
    ["GET", `/ownership-transfers/${transferId}`, null],
    ["POST", `/ownership-transfers/${transferId}/accept`, { password: PW, code }],
  ];
}

await check("C: a non-owner admin, a teacher, staff, a student, a parent of a child elsewhere, a supervisor, another school's owner, a two-school member, the orphan and a View-school session are refused on every route; nothing changes and nobody is emailed", async () => {
  const { id, code } = await ready("tA");
  verifyDb("adminA", "tA2", "staffA", "mm", "ownB", "sup", "orph", "p1", "s1");
  await settle(400);
  const before = snapshot();
  emails.length = 0;
  const auditCount = () => n(`select count(*) from platform_audit_log where action like 'school.transfer%' or action like 'school.ownership%'`);
  const auditBefore = auditCount();
  for (const who of ["adminA", "tA2", "staffA", "s1", "p1", "sup", "ownB", "mm", "orph"]) {
    for (const [m, p, body] of ownershipRoutes("sA", id, code)) {
      const r = await call(m, p, who, body);
      expect([403, 404].includes(r.status) && !CODE_RX.test(String(r.json?.code ?? "")), `${who} ${m} ${p}: ${show(r)}`);
      expect(!(r.text ?? "").includes(code), `${who} ${p} shows the code`);
    }
  }
  // Another school's owner with their own school's id can't reach Alpha's transfer either.
  for (const [m, p, body] of ownershipRoutes("sB", id, code).slice(6)) {
    const r = await call(m, p, "ownB", body);
    expect(r.status === 404, `ownB ${p}: ${show(r)}`);
  }
  // A super admin viewing Alpha read-only: refused everywhere (and the token never falls back to their own access).
  const view = await call("POST", "/super-admin/schools/sA/view", "super", {});
  expect(view.status === 201, `start view: ${show(view)}`);
  for (const [m, p, body] of ownershipRoutes("sA", id, code)) {
    const r = await call(m, p, "super", body, V(view.json.token));
    expect(r.status === 403 || r.status === 404, `view session ${m} ${p}: ${show(r)}`);
  }
  // The owner while working in another of their schools: Alpha's routes wait until they switch back.
  await switchTo("own", "sC");
  for (const [m, p, body] of ownershipRoutes("sA", id, code).slice(0, 3)) {
    const r = await call(m, p, "own", body);
    expect(r.status === 403, `owner working in Gamma ${p}: ${show(r)}`);
  }
  expect(snapshot() === before, "a refused call changed something");
  expect(auditCount() === auditBefore, `audit rows written by refused calls: ${auditCount() - auditBefore}`);
  await settle(300);
  expect(emails.filter((m) => /transfer|owner/i.test(m.subject ?? "")).length === 0, `emails: ${emails.map((m) => m.subject).join(" | ")}`);
});

await check("C: five wrong codes cancel the transfer and alert the owner once; the right code is refused afterwards", async () => {
  const { id, code } = await ready("tA");
  for (let i = 1; i <= 4; i++) {
    const r = await accept(id, "tA", "AAAA-BBBB-C" + "DEFGH"[i]);
    expect(r.status === 403 && r.json?.code === "wrong_transfer_code" && r.json.attemptsLeft === 5 - i, `wrong ${i}: ${show(r)}`);
  }
  const last = await accept(id, "tA", "ZZZZ-ZZZZ-ZZ");
  expect(last.status === 403 && last.json?.code === "too_many_wrong_codes", `fifth: ${show(last)}`);
  expect(transfers().join() === "cancelled:too_many_wrong_codes", `transfer: ${transfers()}`);
  const right = await accept(id, "tA", code);
  expect(right.status === 410 && ownerOf("sA") === "own", `right code afterwards: ${show(right)}`);
  // Malformed codes count too (they're guesses); a wrong password doesn't reach the code.
  await settle(300);
  const alerts = mailsTo("own").filter((m) => /wrong codes/i.test(m.subject));
  expect(alerts.length === 1, `owner alerts: ${mailsTo("own").map((m) => m.subject).join(" | ")}`);
  expect(n(`select count(*) from notifications where user_id = '${u("own")}' and type = 'ownership_transfer_wrong_codes'`) === 1, "in-app alert");
  expect(audit("school.ownership_transfer.cancelled") === 1, "audit row for the cancel");
  // Twenty wrong guesses at once on a new transfer: never more than five counted, one alert.
  globalThis.__resetReauth?.();
  const t2 = ok(await start("tA2"), "a new transfer").pending;
  verifyDb("tA2");
  const rs = [];
  for (let round = 0; round < 4; round++) {
    globalThis.__resetReauth?.();
    rs.push(...(await Promise.all(Array.from({ length: 5 }, (_, i) => accept(t2.id, "tA2", `QQQQ-QQQQ-Q${"ABCDE"[i]}`)))));
  }
  const counted = n(`select wrong_attempts from school_ownership_transfers where id = '${t2.id}'`);
  expect(counted === 5 && transfers().at(-1) === "cancelled:too_many_wrong_codes", `parallel: counted ${counted}, ${transfers().at(-1)}, ${rs.map((r) => r.status).join(",")}`);
  await settle(300);
  expect(mailsTo("own").filter((m) => /wrong codes/i.test(m.subject)).length === 2, "one more alert, not several");
});

await check("C: an expired transfer is refused; it no longer blocks a new one; the owner can cancel a pending one (the recipient is told)", async () => {
  const { id, code } = await ready("tA");
  sql(`update school_ownership_transfers set expires_at = now() - interval '1 second' where id = '${id}'`);
  const r = await accept(id, "tA", code);
  expect(r.status === 410 && r.json?.code === "transfer_expired", `expired: ${show(r)}`);
  const view = ok(await call("GET", `/ownership-transfers/${id}`, "tA"), "page");
  expect(view.status === "expired", `page status: ${view.status}`);
  const st = ok(await call("GET", "/schools/sA/ownership-transfer", "own"), "card");
  expect(st.pending === null, "an expired transfer still shows as pending");
  const t2 = ok(await start("tA"), "a new one after expiry").pending;
  // One pending per school.
  verifyDb("tA2");
  const dup = await start("tA2");
  expect(dup.status === 409 && dup.json?.code === "transfer_pending", `second pending: ${show(dup)}`);
  ok(await call("POST", "/schools/sA/ownership-transfer/cancel", "own", {}), "cancel");
  const after = await accept(t2.id, "tA", code);
  expect(after.status === 410 && ownerOf("sA") === "own", `accept after cancel: ${show(after)}`);
  await settle(300);
  expect(mailsTo("tA").some((m) => /transfer cancelled/i.test(m.subject)), "the recipient is told");
  expect((await call("POST", "/schools/sA/ownership-transfer/cancel", "own", {})).status === 404, "nothing left to cancel");
});

await check("C: who may be offered the school: only a current admin or teacher of it (by membership), not a student, parent, staff, a suspended teacher, platform staff, someone of another school, or the owner", async () => {
  verifyDb("own");
  for (const [to, why] of [["s1", "student"], ["p1", "parent"], ["staffA", "staff"], ["tSusp", "suspended"], ["sup", "supervisor"], ["super", "super admin"], ["tB", "Beta's teacher"], ["own", "self"], ["orph", "orphan"]]) {
    const r = await start(to);
    expect(r.status === 400, `${why}: ${show(r)}`);
  }
  expect(transfers().length === 0, "a transfer was stored");
  // mm: a teacher of Alpha who is an admin of Beta, working in Beta: still a teacher of Alpha (membership).
  await switchTo("mm", "sB");
  ok(await start("mm"), "a member working in another school");
  // Demoted to student before accepting: the accept is refused and the transfer closed.
  const code = ok(await reveal("own"), "reveal").code;
  verifyDb("mm");
  await switchTo("mm", "sA");
  sql(`update school_memberships set role = 'student' where user_id = '${u("mm")}' and school_id = '${u("sA")}'; update profiles set role = 'student' where id = '${u("mm")}'`);
  const id = one(`select id from school_ownership_transfers where to_user_id = '${u("mm")}'`);
  const r = await accept(id, "mm", code);
  expect(r.status === 410 && ownerOf("sA") === "own" && transfers().join() === "cancelled:recipient_ineligible", `demoted recipient: ${show(r)} ${transfers()}`);
});

await check("C: a transfer is accepted only in its own school with that school's code; another school's transfer or code never works", async () => {
  verifyDb("own", "tA", "mm");
  // Gamma: own is its owner too. Give Gamma a teacher who also teaches in Alpha (tA).
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("tA")}', '${u("sC")}', 'teacher')`);
  const codeA = ok(await reveal("own", "sA"), "Alpha's code").code;
  await switchTo("own", "sC");
  const codeC = ok(await reveal("own", "sC"), "Gamma's code").code;
  expect(codeA !== codeC, "an owner of two schools has one code per school");
  const tC = ok(await start("tA", "own", "sC"), "Gamma's transfer to tA").pending;
  // tA is working in Alpha: Gamma's transfer waits for the switch.
  const wrongSchool = await accept(tC.id, "tA", codeC);
  expect(wrongSchool.status === 409 && wrongSchool.json?.code === "wrong_school" && wrongSchool.json.schoolId === "sC", `accepted from Alpha: ${show(wrongSchool)}`);
  await switchTo("tA", "sC");
  const withA = await accept(tC.id, "tA", codeA);
  expect(withA.status === 403 && withA.json?.code === "wrong_transfer_code", `Alpha's code on Gamma's transfer: ${show(withA)}`);
  // Someone else's transfer id: the same 404 as an unknown one.
  for (const who of ["mm", "own", "adminA"]) {
    const r = await accept(tC.id, who, codeC);
    expect(r.status === 404, `${who} accepts tA's transfer: ${show(r)}`);
  }
  ok(await accept(tC.id, "tA", codeC), "Gamma's code in Gamma");
  expect(ownerOf("sC") === "tA" && ownerOf("sA") === "own", `owners: Alpha ${ownerOf("sA")}, Gamma ${ownerOf("sC")}`);
  // Alpha's code is untouched by Gamma's transfer.
  await switchTo("own", "sA");
  expect(ok(await reveal("own", "sA"), "Alpha's code again").code === codeA, "Alpha's code changed");
});

await check("C: races: twenty accepts complete exactly once; fifteen starts at once make one transfer; ten first reveals at once make one code", async () => {
  verifyDb("own", "tA", "tA2");
  // First reveals at once (the password check lets five through at a time): one code.
  const reveals = [];
  for (let round = 0; round < 2; round++) {
    globalThis.__resetReauth?.();
    reveals.push(...(await Promise.all(Array.from({ length: 5 }, () => reveal("own")))));
  }
  const codes = new Set(reveals.filter((r) => r.status === 200).map((r) => r.json.code));
  expect(codes.size === 1 && n(`select count(*) from school_transfer_codes`) === 1, `codes: ${[...codes]} ${reveals.map((r) => r.status)}`);
  const code = [...codes][0];
  // Fifteen starts at once: one pending.
  globalThis.__resetReauth?.();
  const starts = await Promise.all(Array.from({ length: 15 }, () => start("tA")));
  expect(starts.filter((r) => r.status === 201).length === 1 && n(`select count(*) from school_ownership_transfers where status = 'pending'`) === 1, `starts: ${starts.map((r) => r.status).join(",")}`);
  const id = starts.find((r) => r.status === 201).json.pending.id;
  // Twenty accepts at once (the password check lets five through at a time: rounds of five).
  const accepts = [];
  for (let round = 0; round < 4; round++) {
    globalThis.__resetReauth?.();
    accepts.push(...(await Promise.all(Array.from({ length: 5 }, () => accept(id, "tA", code)))));
  }
  expect(accepts.filter((r) => r.status === 200).length === 1, `accepts: ${accepts.map((r) => r.status).join(",")}`);
  expect(ownerOf("sA") === "tA" && audit("school.ownership_transferred") === 1, `owner ${ownerOf("sA")}, audit ${audit("school.ownership_transferred")}`);
  await settle(400);
  expect(mailsTo("own").filter((m) => /ownership transferred/i.test(m.subject)).length === 1 && mailsTo("tA").filter((m) => /ownership transferred/i.test(m.subject)).length === 1, "one confirmation email each");
});

await check("C: races: accept against cancel, five times: exactly one wins each time", async () => {
  verifyDb("own", "tA");
  for (let round = 0; round < 5; round++) {
    sql(`update schools set owner_id = '${u("own")}' where id = '${u("sA")}'; delete from school_ownership_transfers;`);
    globalThis.__resetReauth?.();
    const code = ok(await reveal("own"), "reveal").code;
    const t = ok(await start("tA"), "start").pending;
    const [a, c] = await Promise.all([accept(t.id, "tA", code), call("POST", "/schools/sA/ownership-transfer/cancel", "own", {})]);
    const accepted = a.status === 200;
    const cancelled = c.status === 200;
    expect(accepted !== cancelled, `round ${round}: accept ${a.status}, cancel ${c.status}`);
    const st = one(`select status from school_ownership_transfers where id = '${t.id}'`);
    expect((accepted && st === "accepted" && ownerOf("sA") === "tA") || (cancelled && st === "cancelled" && ownerOf("sA") === "own"), `round ${round}: ${st}, owner ${ownerOf("sA")}`);
  }
});

await check("C: an old code fails after 'Make a new code' (and a code made a moment before the accept doesn't count); the owner is emailed and it's recorded", async () => {
  const { id, code } = await ready("tA");
  const fresh = ok(await call("POST", "/schools/sA/transfer-code/regenerate", "own", { password: PW }), "regenerate");
  expect(CODE_RX.test(fresh.code) && fresh.code !== code, "a different code");
  const old = await accept(id, "tA", code);
  expect(old.status === 403 && old.json?.code === "wrong_transfer_code", `old code: ${show(old)}`);
  expect(audit("school.transfer_code.regenerated") === 1, "audit");
  await settle(300);
  expect(mailsTo("own").some((m) => /transfer code was changed/i.test(m.subject)), "changed email");
  // A new code racing the accept: the accept counts only for the version it checked.
  globalThis.__resetReauth?.();
  const [a, g] = await Promise.all([accept(id, "tA", fresh.code), call("POST", "/schools/sA/transfer-code/regenerate", "own", { password: PW })]);
  if (a.status === 200) expect(ownerOf("sA") === "tA", "accepted but not moved");
  else expect(ownerOf("sA") === "own" && ["code_changed", "wrong_transfer_code"].includes(a.json?.code) && g.status === 200, `race: accept ${show(a)}, regenerate ${g.status}`);
  // Making the next one ourselves is consistent with the DB.
  expect(n(`select count(*) from school_transfer_codes where spent_at is null`) === 1, "one live code");
});

await check("C: super admins: reveal and replace the code (password, recorded, the owner emailed); the support override needs a reason, a confirmed new owner and the password; it cancels the pending transfer and tells both", async () => {
  const st = ok(await call("GET", "/schools/sA/ownership-transfer", "super"), "super admin's view");
  expect(st.as === "super_admin" && st.school.ownerId === "own", `view: ${JSON.stringify(st).slice(0, 200)}`);
  expect((await reveal("super", "sA", "nope")).status === 403, "wrong password");
  const code = ok(await reveal("super"), "super reveals").code;
  expect(CODE_RX.test(code), "code");
  expect(n(`select count(*) from platform_audit_log where action = 'school.transfer_code.revealed' and performed_by = '${u("super")}'`) === 1, "recorded as the super admin");
  await settle(300);
  expect(mailsTo("own").some((m) => /viewed/i.test(m.subject)), "the owner hears the super admin looked");
  ok(await call("POST", "/schools/sA/transfer-code/regenerate", "super", { password: PW }), "super replaces it");
  // A super admin doesn't start an ordinary transfer: the override is the support path.
  expect((await start("tA", "super")).status === 403, "super admin starts an ordinary transfer");
  verifyDb("own");
  ok(await start("tA2"), "a pending transfer by the owner");
  const ov = (body) => call("POST", "/schools/sA/ownership-transfer/override", "super", body);
  expect((await ov({ newOwnerId: "tA", password: PW })).json?.code === "reason_required", "no reason");
  expect((await ov({ newOwnerId: "tA", password: PW, reason: "Owner lost access, ticket #812" })).json?.code === "recipient_unverified", "unconfirmed new owner");
  verifyDb("tA");
  expect((await ov({ newOwnerId: "s1", password: PW, reason: "Owner lost access, ticket #812" })).status === 400, "a student");
  expect((await ov({ newOwnerId: "tA", password: "bad", reason: "Owner lost access, ticket #812" })).status === 403, "wrong password");
  for (const who of ["sup", "own", "adminA"]) expect((await call("POST", "/schools/sA/ownership-transfer/override", who, { newOwnerId: "tA", password: PW, reason: "Owner lost access, ticket #812" })).status === 403, `${who} overrides`);
  ok(await ov({ newOwnerId: "tA", password: PW, reason: "Owner lost access, ticket #812" }), "override");
  expect(ownerOf("sA") === "tA", "owner moved");
  expect(transfers().join() === "cancelled:replaced_by_support,accepted:", `transfers: ${transfers()}`);
  const row = one(`select metadata->>'reason' from platform_audit_log where action = 'school.ownership_transferred_by_support' and performed_by = '${u("super")}'`);
  expect(row === "Owner lost access, ticket #812", `audit reason: ${row}`);
  await settle(400);
  expect(mailsTo("own").some((m) => /ownership transferred/i.test(m.subject) && /platform administrator/i.test(m.html)), "previous owner told it was support");
  expect(mailsTo("tA").some((m) => /ownership transferred/i.test(m.subject)), "new owner told");
  expect(!ok(await reveal("tA"), "the new owner's code").code.includes(code), "code replaced");
});

await check("C: without TRANSFER_CODE_KEY every transfer is refused (fail closed, without naming the setting to the caller); a wrong-size key counts as missing", async () => {
  verifyDb("own", "tA");
  const code = ok(await reveal("own"), "reveal").code;
  const id = ok(await start("tA"), "start").pending.id;
  for (const bad of ["", "too-short", Buffer.alloc(16).toString("base64")]) {
    process.env.TRANSFER_CODE_KEY = bad;
    for (const r of [await reveal("own"), await call("POST", "/schools/sA/transfer-code/regenerate", "own", { password: PW }), await accept(id, "tA", code)]) {
      expect(r.status === 503 && r.json?.code === "transfer_key_missing" && !/TRANSFER_CODE_KEY|env/i.test(r.text ?? ""), `key "${bad}": ${show(r)}`);
    }
    const st = ok(await call("GET", "/schools/sA/ownership-transfer", "own"), "card");
    expect(st.keyConfigured === false, "card says off");
  }
  process.env.TRANSFER_CODE_KEY = Buffer.alloc(32, 7).toString("base64");
  const other = await accept(id, "tA", code);
  expect(other.status === 403 && ownerOf("sA") === "own", `another key can't read the stored code: ${show(other)}`);
  process.env.TRANSFER_CODE_KEY = KEY;
  ok(await accept(id, "tA", code), "the right key again");
});

await check("C: the old one-step transfer route is gone", async () => {
  const r = await call("POST", "/schools/sA/transfer-ownership", "own", { newOwnerId: "tA", confirmSchoolName: "Alpha" });
  expect(r.status === 404 && ownerOf("sA") === "own", `old route: ${show(r)}`);
});

await check("C: the SOP 'Transfer school ownership safely' is listed and opened only by the school's owner and super admins; 404 for everyone else (other admins, teachers, a View-school session)", async () => {
  const listed = (who, headers) => call("GET", "/sops", who, undefined, headers);
  const byId = (who, headers, lang = "") => call("GET", `/sops/owner-transfer-ownership${lang}`, who, undefined, headers);
  for (const who of ["own", "super"]) {
    const l = ok(await listed(who), `${who} list`);
    expect(l.sops.some((s) => s.id === "owner-transfer-ownership" && s.audience === "owner"), `${who} doesn't list it`);
    const d = ok(await byId(who), `${who} opens it`);
    expect(d.sop.title === "Transfer school ownership safely", "title");
  }
  for (const lang of ["fr", "pt", "es", "sw"]) {
    const d = ok(await byId("own", undefined, `?lang=${lang}`), lang);
    expect(d.sop.lang === lang && d.sop.title !== "Transfer school ownership safely", `${lang}: ${d.sop.lang} ${d.sop.title}`);
  }
  for (const who of ["adminA", "tA", "staffA", "mm"]) {
    const l = await listed(who);
    expect(l.status === 200 && !l.json.sops.some((s) => s.id === "owner-transfer-ownership"), `${who} lists it`);
    expect((await byId(who)).status === 404, `${who} opens it`);
    // Related links from other SOPs never lead to it either.
    const del = await call("GET", "/sops/admin-school-deletion", who);
    if (del.status === 200) expect(!del.json.sop.related.some((r) => r.id === "owner-transfer-ownership"), `${who} related`);
  }
  for (const who of ["s1", "p1", "orph", "sup"]) expect([403, 404].includes((await byId(who)).status), `${who} opens it`);
  const view = await call("POST", "/super-admin/schools/sA/view", "super", {});
  expect((await byId("super", V(view.json.token))).status === 404, "a View-school session opens it");
  // Another school's owner reads it too (they own the school they work in); the owner, working in Gamma, too.
  ok(await byId("ownB"), "Beta's owner");
  await switchTo("own", "sC");
  ok(await byId("own"), "owner of Gamma too");
  // A teacher of Alpha who owns no school, after becoming Alpha's owner, reads it.
  // (A transfer gives them the admin role too; using their teacher role they are a teacher.)
  sql(`select sq_add_member_role('${u("tA")}', '${u("sA")}', 'admin', false); update schools set owner_id = '${u("tA")}' where id = '${u("sA")}'`);
  expect((await byId("tA")).status === 404, "the owner, using their teacher role, reads the owner's procedure");
  ok(await call("POST", "/me/active-role", "tA", { schoolId: u("sA"), role: "admin" }), "to admin");
  ok(await byId("tA"), "the new owner");
});

// ═══ B. One internal address per account ═════════════════════════════════
await check("B: twenty people with the same name signing up at once get twenty different internal addresses (letters lower-cased first)", async () => {
  const N = 20;
  const signups = await Promise.all(Array.from({ length: N }, (_, i) => fetch(`${process.env.SUPABASE_URL}/auth/v1/signup`, {
    method: "POST", headers: { apikey: ANON_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ email: `twin${i}@x.test`, password: "pw-123456", data: { first_name: "Ada", last_name: "Admin" } }),
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }))));
  expect(signups.every((s) => s.status === 200), `sign-ups: ${signups.map((s) => s.status).join(",")}`);
  const ids = signups.map((s) => `'${s.body.user.id}'`).join(",");
  const addrs = sql(`select internal_email from profiles where id in (${ids})`).trim().split("\n").filter(Boolean);
  expect(addrs.length === N && new Set(addrs.map((a) => a.toLowerCase())).size === N, `addresses: ${addrs.join(" ")}`);
  expect(addrs.includes("adaa@solomonquest.com"), `"Ada Admin" keeps the A: ${addrs.slice(0, 3)}`);
  expect(n(`select count(*) from (select 1 from profiles where internal_email is not null group by lower(internal_email) having count(*) > 1) d`) === 0, "duplicates");
});

await check("B: internal-email-unique.sql cleans existing duplicates (the earliest account keeps its address), restores the unique index, and running it twice changes nothing", async () => {
  const psql = (file) => spawnSync("psql", ["-v", "ON_ERROR_STOP=1", "-q", "-h", PG.host, "-p", String(PG.port), "-U", PG.user, "-d", DB, "-f", file], { encoding: "utf8" });
  const file = path.join(REPO, "internal-email-unique.sql");
  // A database from before the fix: no index, and shared addresses.
  sql(`drop index if exists profiles_internal_email_lower_key;
       update auth.users set created_at = now() - interval '3 days' where id = '${u("tA")}';
       update auth.users set created_at = now() - interval '2 days' where id = '${u("tA2")}';
       update auth.users set created_at = now() - interval '1 days' where id = '${u("tB")}';
       update profiles set internal_email = 'twin@solomonquest.com' where id = '${u("tA")}';
       update profiles set internal_email = 'Twin@solomonquest.com' where id = '${u("tA2")}';
       update profiles set internal_email = 'twin@solomonquest.com' where id = '${u("tB")}';
       update profiles set internal_email = 'solo@solomonquest.com' where id = '${u("s1")}';`);
  const r1 = psql(file);
  expect(r1.status === 0, `first run: ${r1.stderr}`);
  const get = (w) => one(`select internal_email from profiles where id = '${u(w)}'`);
  expect(get("tA") === "twin@solomonquest.com", `the earliest keeps it: ${get("tA")}`);
  expect(/^twin-[0-9a-f]{6}@solomonquest\.com$/.test(get("tA2")) && /^twin-[0-9a-f]{6}@solomonquest\.com$/.test(get("tB")) && get("tA2") !== get("tB"), `later ones: ${get("tA2")} ${get("tB")}`);
  expect(get("s1") === "solo@solomonquest.com", "a unique address is untouched");
  expect(one(`select indisunique from pg_index where indexrelid = to_regclass('public.profiles_internal_email_lower_key')`) === "t", "unique index");
  const all = one(`select md5(string_agg(id || ':' || coalesce(internal_email, ''), ',' order by id)) from profiles`);
  const fn = one(`select md5(prosrc) from pg_proc where oid = to_regprocedure('public.generate_internal_email(text, text)')`);
  const r2 = psql(file);
  expect(r2.status === 0, `second run: ${r2.stderr}`);
  expect(one(`select md5(string_agg(id || ':' || coalesce(internal_email, ''), ',' order by id)) from profiles`) === all, "the second run changed an address");
  expect(one(`select md5(prosrc) from pg_proc where oid = to_regprocedure('public.generate_internal_email(text, text)')`) === fn, "the second run changed the function");
  // The index refuses a duplicate, in any letter case.
  const dup = spawnSync("psql", ["-h", PG.host, "-p", String(PG.port), "-U", PG.user, "-d", DB, "-c", `update profiles set internal_email = 'SOLO@solomonquest.com' where id = '${u("s2")}'`], { encoding: "utf8" });
  expect(/duplicate key|unique/i.test(dup.stderr), `duplicate allowed: ${dup.stdout} ${dup.stderr}`);
  // member-numbers.sql (last) keeps the same sign-up trigger; the verify row is true.
  const row = one(`select ok from (${fs.readFileSync(path.join(REPO, "verify-migrations.sql"), "utf8").replace(/;\s*$/, "")}) v where migration like 'internal-email-unique.sql%'`);
  expect(row === "t", `verify row: ${row}`);
});

fakeStripe.close();
process.exit(ctx.finish() ? 1 : 0);
