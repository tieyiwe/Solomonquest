// The doors of a school: suspended, deleted, restored, its web address, its
// invitations, its closed and opening programs, and who may touch them.
//   node suites/schools/doors.mjs [filter]
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { makeCtx } from "../../realctx.mjs";
import { gw } from "../../gateway.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

function seedObject() {
  const S = coreSeed();
  S.profiles.push(
    { id: "super", role: "super_admin", school_id: null, first_name: "Sol", last_name: "Super", email: "super@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "adminA2", role: "admin", school_id: "sA", first_name: "Ann", last_name: "Second", email: "adminA2@x.test" },
    { id: "newbie", role: "student", school_id: null, first_name: "Nia", last_name: "New", email: "newbie@x.test" },
    { id: "ownC", role: "admin", school_id: "sC", first_name: "Olu", last_name: "Owner", email: "ownC@x.test" },
  );
  S.schools.push({ id: "sC", name: "Gamma", slug: "gamma", is_active: true });
  S.school_memberships = S.profiles.filter((p) => p.school_id).map((p) => ({ user_id: p.id, school_id: p.school_id, role: p.role }));
  S.programs = [
    { id: "pOpen", school_id: "sA", name: "Nursing" }, { id: "pShut", school_id: "sA", name: "Bible School", is_active: false },
    { id: "pB", school_id: "sB", name: "Beta Program", is_active: false },
  ];
  return S;
}
const ctx = await makeCtx({
  name: "schools-doors", seedObject,
  afterSeed: () => ctx.sql(`delete from school_archive; delete from school_deletion_requests; delete from application_waitlist; delete from invitations; delete from notifications; delete from notification_events;
    update schools set applications_open_at = null, deleted_at = null, is_active = true, custom_domain = null, custom_domain_status = 'unset', custom_domain_token = null; update programs set opens_at = null;
    update schools set owner_id = '${ctx.A.toU.get("adminA")}' where id = '${ctx.A.toU.get("sA")}'; update schools set owner_id = '${ctx.A.toU.get("ownC")}' where id = '${ctx.A.toU.get("sC")}';`),
});
const { call, check, expect, ok, show, sql, A, emails, quiet, allow500 } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const one = (q) => sql(q).trim();
const n = (q) => Number(one(q));
const failing = async (method, re, fn) => { gw.failRest = (m, p) => m === method && re.test(p.replace("/rest/v1", "")); try { return await fn(); } finally { gw.failRest = null; } };
const entry = (s) => one(`select id from school_archive where school_id = '${u(s)}' and restored_at is null order by created_at desc limit 1`);
const state = (s) => one(`select is_active || '|' || (deleted_at is not null) from schools where id = '${u(s)}'`);
const suspend = async (s, isActive = false) => ok(await call("PATCH", `/super-admin/schools/${s}/toggle-active`, "super", { isActive }), "suspend");
const TERM = { startDate: "2030-01-10", endDate: "2030-06-10" };
const REQ = "88888888-8888-4888-8888-888888888888";
const request = (status) => sql(`insert into school_deletion_requests (id, school_id, school_name, requested_by, status, reviewed_at) values ('${REQ}', '${u("sC")}', 'Gamma', '${u("ownC")}', '${status}', ${status === "pending" ? "null" : "now()"})`);
const maintenance = () => sql("select purge_expired_school_archives()");

// ─── Suspended, deleted, restored ───────────────────────────────────────────
await check("restore: a school that was suspended before it was deleted comes back suspended; one that was open comes back open", async () => {
  await suspend("sB");
  ok(await call("POST", "/super-admin/schools/sB/delete", "super", {}), "delete");
  const r = ok(await call("POST", `/super-admin/archive/${entry("sB")}/restore`, "super", {}), "restore");
  expect(state("sB") === "false|false", `restored as ${state("sB")}: the suspension was lifted`);
  expect(r.isActive === false, `the answer doesn't say it is suspended: ${JSON.stringify(r)}`);
  expect((await call("GET", "/courses", "adminB")).status === 403, "its people are in");
  await suspend("sB", true);
  ok(await call("POST", "/super-admin/schools/sB/delete", "super", {}), "delete again");
  const again = ok(await call("POST", `/super-admin/archive/${entry("sB")}/restore`, "super", {}), "restore again");
  expect(state("sB") === "true|false" && again.isActive === true, `open school restored as ${state("sB")}`);
});
await check("restore: suspended between the approval of its deletion and the deletion itself: it comes back suspended", async () => {
  request("pending");
  ok(await call("POST", `/super-admin/deletion-requests/${REQ}/approve`, "super", {}), "approve");
  await suspend("sC");
  ok(await call("POST", "/super-admin/schools/sC/execute-deletion", "super", {}), "execute");
  ok(await call("POST", `/super-admin/archive/${entry("sC")}/restore`, "super", {}), "restore");
  expect(state("sC") === "false|false", `restored as ${state("sC")}`);
});
await check("a deleted school can't be switched on (or off) again from an old list: only a restore brings it back", async () => {
  ok(await call("POST", "/super-admin/schools/sB/delete", "super", {}), "delete");
  const t = await call("PATCH", "/super-admin/schools/sB/toggle-active", "super", { isActive: true });
  const p = await call("PATCH", "/schools/sB", "super", { isActive: true });
  expect(state("sB") === "false|true", `after 'activate' on a deleted school: ${state("sB")}`);
  expect((await call("GET", "/courses", "adminB")).status === 403, "the deleted school's admin is in");
  expect(t.status === 409 && t.json.code === "school_deleted" && p.status === 409, `${show(t)} / ${show(p)}`);
});
await check("suspending a school through PATCH /schools/:id locks its people out at once, and is written down", async () => {
  ok(await call("GET", "/courses", "adminB"), "before");
  ok(await call("PATCH", "/schools/sB", "super", { isActive: false }), "suspend");
  expect((await call("GET", "/courses", "adminB")).status === 403, "still in (remembered for 30 seconds)");
  ok(await call("PATCH", "/schools/sB", "super", { isActive: true }), "lift");
  expect((await call("GET", "/courses", "adminB")).status === 200, "still out");
});
await check("the 30 days count from the deletion, not from the day its request was approved", async () => {
  request("pending");
  ok(await call("POST", `/super-admin/deletion-requests/${REQ}/approve`, "super", {}), "approve");
  sql(`update school_archive set created_at = now() - interval '40 days', restore_deadline = now() - interval '10 days'; update school_deletion_requests set reviewed_at = now() - interval '40 days'`);
  const r = ok(await call("POST", "/super-admin/schools/sC/execute-deletion", "super", {}), "execute");
  maintenance();
  expect(n(`select count(*) from schools where id = '${u("sC")}'`) === 1, "deleted for good within the hour, with 30 days promised");
  const days = Math.round((new Date(one(`select restore_deadline from school_archive where school_id = '${u("sC")}'`)) - Date.now()) / 86400000);
  expect(days === 30 && Math.abs(new Date(r.restore_deadline) - new Date(one("select restore_deadline from school_archive"))) < 2000, `deadline in ${days} days, answered ${r.restore_deadline}`);
  const list = ok(await call("GET", "/super-admin/archive", "super"), "list");
  expect(list.length === 1 && !list[0].expired && Date.now() - new Date(list[0].deletedAt) < 60000, JSON.stringify(list));
  ok(await call("POST", `/super-admin/archive/${entry("sC")}/restore`, "super", {}), "restore");
});
await check("deleted directly while an old approval was never carried out: one entry, 30 days, nothing left to approve or carry out", async () => {
  request("pending");
  ok(await call("POST", `/super-admin/deletion-requests/${REQ}/approve`, "super", {}), "approve");
  sql(`update school_archive set restore_deadline = now() - interval '10 days'`);
  ok(await call("POST", "/super-admin/schools/sC/delete", "super", {}), "delete");
  maintenance();
  expect(n(`select count(*) from schools where id = '${u("sC")}'`) === 1, "deleted for good within the hour");
  expect(n("select count(*) from school_archive where restored_at is null") === 1, `entries: ${n("select count(*) from school_archive")}`);
  expect(one("select status from school_deletion_requests") === "completed", one("select status from school_deletion_requests"));
  ok(await call("POST", `/super-admin/archive/${entry("sC")}/restore`, "super", {}), "restore");
  expect((await call("POST", "/super-admin/schools/sC/execute-deletion", "super", {})).status === 400, "the old approval can still delete it");
});
await check("deleted directly while a request waits: the request is closed with it, and can't make a second entry", async () => {
  request("pending");
  ok(await call("POST", "/super-admin/schools/sC/delete", "super", {}), "delete");
  const ap = await call("POST", `/super-admin/deletion-requests/${REQ}/approve`, "super", {});
  expect(ap.status === 400, `approved afterwards: ${show(ap)}`);
  expect(n("select count(*) from school_archive") === 1, `${n("select count(*) from school_archive")} entries for one deleted school`);
  expect(ok(await call("GET", "/super-admin/dashboard", "super"), "dashboard").pendingDeletions === 0, "still counted as waiting");
  ok(await call("POST", `/super-admin/archive/${entry("sC")}/restore`, "super", {}), "restore");
  sql("delete from courses where school_id = '" + u("sC") + "'");
  expect((await call("POST", "/schools/sC/request-deletion", "ownC", {})).status === 201, "the restored school can't ask again");
});

await check("deleted by two people at the same moment: one entry, and the school comes back from it", async () => {
  const two = await Promise.all([call("POST", "/super-admin/schools/sB/delete", "super", {}), call("POST", "/super-admin/schools/sB/delete", "super", {})]);
  expect(two.some((r) => r.status === 200) && two.every((r) => [200, 400].includes(r.status)), two.map(show).join(" / "));
  expect(n("select count(*) from school_archive where restored_at is null") === 1, `${n("select count(*) from school_archive")} entries for one deleted school`);
  ok(await call("POST", `/super-admin/archive/${entry("sB")}/restore`, "super", {}), "restore");
});

// ─── Invitations ────────────────────────────────────────────────────────────
const TOK = (i) => `aaaaaaaa-0000-4000-8000-00000000000${i}`;
const invite = (i, over = {}) => { const v = { school: "sB", email: "newbie@x.test", role: "teacher", expires: "now() + interval '3 days'", student: null, parents: null, ...over };
  sql(`insert into invitations (token, email, role, school_id, invited_by, status, expires_at, student_id, parent_emails) values ('${TOK(i)}', '${v.email}', '${v.role}', '${u(v.school)}', '${u("adminB")}', 'pending', ${v.expires}, ${v.student ? `'${u(v.student)}'` : "null"}, ${v.parents ? `'${JSON.stringify(v.parents)}'` : "null"})`); };
await check("invitations: to a deleted or suspended school, an old one, or one closed by a removal: not accepted, nothing changes; after the restore a valid one works", async () => {
  invite(1); invite(2, { expires: "now() - interval '1 minute'" });
  const untouched = () => expect(one(`select coalesce(school_id::text, 'none') from profiles where id = '${u("newbie")}'`) === "none" && n(`select count(*) from school_memberships where user_id = '${u("newbie")}'`) === 0, "let in");
  const refused = async (i, what) => { for (const m of ["GET", "POST"]) { const r = await call(m, `/invitations/accept/${TOK(i)}`, "newbie", m === "POST" ? {} : undefined); expect(r.status === 410, `${what} ${m}: ${show(r)}`); } untouched(); };
  await refused(2, "expired");
  await suspend("sB"); await refused(1, "suspended"); await suspend("sB", true);
  ok(await call("POST", "/super-admin/schools/sB/delete", "super", {}), "delete"); await refused(1, "deleted");
  ok(await call("POST", `/super-admin/archive/${entry("sB")}/restore`, "super", {}), "restore");
  ok(await call("POST", `/invitations/accept/${TOK(1)}`, "newbie", {}), "after the restore");
});
await check("invitations: a school that couldn't be looked up is 'try again', not 'this school takes nobody'", async () => {
  allow500(); invite(1);
  for (const m of ["GET", "POST"]) {
    const r = await failing("GET", /^\/schools\?select=is_active/, () => call(m, `/invitations/accept/${TOK(1)}`, "newbie", m === "POST" ? {} : undefined));
    expect(r.status >= 500, `${m}: ${show(r)}`);
  }
});
await check("a parent named in the students import is invited once, and an existing parent linked, also when a look-up fails", async () => {
  for (const [what, re] of [["the open invitations", /^\/invitations\?select=id&school_id/], ["the account", /^\/profiles\?select=id%2Crole%2Cschool_id&email/]]) {
    ctx.seed(); allow500();
    invite(1, { role: "student", parents: ["mum@home.test", "tB@x.test"] });
    sql(`insert into invitations (token, email, role, school_id, invited_by, status, expires_at, student_id) values ('${TOK(5)}', 'mum@home.test', 'parent', '${u("sB")}', '${u("adminB")}', 'pending', now() + interval '3 days', '${u("newbie")}')`);
    let hits = 0;
    gw.failRest = (m, p) => m === "GET" && re.test(p.replace("/rest/v1", "")) && ++hits > 0;
    const r = await call("POST", `/invitations/accept/${TOK(1)}`, "newbie", {});
    await quiet(); gw.failRest = null;
    expect(hits > 0, `${what}: nothing was made to fail (${show(r)})`);
    const got = n(`select count(*) from invitations where role = 'parent' and email = 'mum@home.test'`);
    expect(got === 1 && emails.filter((m) => m.to === "mum@home.test").length === 0, `${what}: ${got} invitations, ${emails.filter((m) => m.to === "mum@home.test").length} e-mails`);
    expect(n(`select count(*) from invitations where role = 'parent' and email = 'tb@x.test'`) === 0, `${what}: a member of the school was invited as a parent`);
  }
});
await check("a parent whose invitation ran out is invited again; one that is still open isn't", async () => {
  invite(1, { role: "student", parents: ["mum@home.test", "dad@home.test"] });
  for (const [i, who, until] of [[5, "mum", "- interval '1 day'"], [6, "dad", "+ interval '3 days'"]])
    sql(`insert into invitations (token, email, role, school_id, invited_by, status, expires_at, student_id) values ('${TOK(i)}', '${who}@home.test', 'parent', '${u("sB")}', '${u("adminB")}', 'pending', now() ${until}, '${u("newbie")}')`);
  ok(await call("POST", `/invitations/accept/${TOK(1)}`, "newbie", {}), "accept");
  await quiet();
  const open = (who) => n(`select count(*) from invitations where role = 'parent' and email = '${who}@home.test' and status = 'pending' and expires_at > now()`);
  expect(open("mum") === 1, `the mother has ${open("mum")} invitations that still work`);
  expect(open("dad") === 1, `the father has ${open("dad")} invitations that still work`);
});
await check("an invitation accepted twice at once: each parent is invited once", async () => {
  invite(1, { role: "student", parents: ["mum@home.test"] });
  // Both are as far as marking it accepted before either is.
  let go; const both = new Promise((r) => { go = r; }); let at = 0;
  gw.holdRest = { match: /\/profiles\?.*select=email%2Crole%2Cschool_id/, caught: () => { if (++at === 2) go(); }, until: Promise.race([both, new Promise((r) => setTimeout(r, 3000))]) };
  const two = await Promise.all([1, 2].map(() => call("POST", `/invitations/accept/${TOK(1)}`, "newbie", {})));
  gw.holdRest = null; await quiet(400);
  expect(at === 2 && two.every((r) => r.status === 200 || r.status === 410), `${at} held; ${two.map(show).join(" ")}`);
  const got = n("select count(*) from invitations where role = 'parent' and email = 'mum@home.test'");
  expect(got === 1 && emails.filter((m) => m.to === "mum@home.test").length === 1, `${got} invitations, ${emails.filter((m) => m.to === "mum@home.test").length} e-mails`);
});
await check("an invitation the admin deletes while it is being accepted lets nobody in", async () => {
  const cancelDuring = async (who) => {
    let done = false;
    gw.failRest = (m, p) => { if (!done && m === "PATCH" && /\/invitations\?.*status=neq\.accepted/.test(p)) { done = true; sql("delete from invitations"); } return null; };
    const r = await call("POST", `/invitations/accept/${TOK(1)}`, who, {});
    gw.failRest = null; await quiet();
    expect(done, "nothing was deleted: " + show(r));
    return r;
  };
  invite(1);
  const r = await cancelDuring("newbie");
  expect(r.status === 410 && n(`select count(*) from school_memberships where user_id = '${u("newbie")}'`) === 0 && one(`select coalesce(school_id::text, 'none') from profiles where id = '${u("newbie")}'`) === "none", `someone new: ${show(r)}`);
  // Working in another school: back there. Already in this one: the role they had.
  ctx.seed(); invite(1, { email: "tA@x.test".toLowerCase(), role: "teacher" });
  const r2 = await cancelDuring("tA");
  expect(r2.status === 410 && one(`select school_id || role from profiles where id = '${u("tA")}'`) === `${u("sA")}teacher` && n(`select count(*) from school_memberships where user_id = '${u("tA")}' and school_id = '${u("sB")}'`) === 0, `someone from another school: ${show(r2)}`);
  ctx.seed(); invite(1, { email: "sb1@x.test", role: "teacher" });
  const r3 = await cancelDuring("sB1");
  expect(r3.status === 410 && one(`select role from profiles where id = '${u("sB1")}'`) === "student" && one(`select role from school_memberships where user_id = '${u("sB1")}' and school_id = '${u("sB")}'`) === "student", `a student offered a teacher's place: ${show(r3)}`);
});

// ─── The web address ────────────────────────────────────────────────────────
await check("own domain: another address put in while the first one's record is looked up is not 'verified'; a write that failed isn't either", async () => {
  const real = dns.resolveTxt;
  const put = () => sql(`update schools set custom_domain = 'mine.example', custom_domain_status = 'approved', custom_domain_token = 'tok' where id = '${u("sA")}'`);
  put();
  try {
    dns.resolveTxt = async () => { sql(`update schools set custom_domain = 'victim.example', custom_domain_status = 'requested', custom_domain_token = null where id = '${u("sA")}'`); return [["tok"]]; };
    syncBuiltinESMExports();
    const r = await call("POST", "/schools/sA/custom-domain/verify", "adminA", {});
    const now = one(`select custom_domain || '|' || custom_domain_status from schools where id = '${u("sA")}'`);
    expect(now === "victim.example|requested", `${now} (${show(r)}): verified without approval or proof`);
    expect((await call("GET", "/schools/by-domain/victim.example", null)).status === 404, "the address serves this school");
    expect(r.status === 409, show(r));
    put(); dns.resolveTxt = async () => [["tok"]]; syncBuiltinESMExports(); allow500();
    const f = await failing("PATCH", /^\/schools\?/, () => call("POST", "/schools/sA/custom-domain/verify", "adminA", {}));
    expect(f.status >= 500, `the write failed: ${show(f)}`);
    ok(await call("POST", "/schools/sA/custom-domain/verify", "adminA", {}), "the honest way");
    expect(ok(await call("GET", "/schools/by-domain/mine.example", null), "by domain").slug === "alpha", "not served");
  } finally { dns.resolveTxt = real; syncBuiltinESMExports(); }
});

// ─── Programs ───────────────────────────────────────────────────────────────
await check("a program with nobody in it but people waiting to hear when it opens isn't deleted for good with their names: it goes to Deleted programs, and the box says so", async () => {
  sql(`insert into application_waitlist (school_id, program_id, name, email) values ('${u("sA")}', '${u("pShut")}', 'Wanda', 'wanda@wait.test')`);
  sql(`update auth.users set encrypted_password = encode(sha256('Correct-horse-1'), 'hex') where id = '${u("adminA")}'`);
  const p = ok(await call("GET", "/programs/pShut/delete-preview", "adminA"), "preview");
  expect(p.mode === "soft_delete" && p.impact.waiting === 1, JSON.stringify(p));
  ok(await call("DELETE", "/programs/pShut", "adminA", { password: "Correct-horse-1" }), "delete");
  expect(n("select count(*) from application_waitlist") === 1, "the people waiting were deleted without a word");
  ok(await call("POST", "/programs/pShut/restore", "adminA", {}), "restore");
});
await check("programs: made and edited closed, wherever they are listed or offered; the opening date is only shown while closed", async () => {
  const at = new Date(Date.now() + 86400000 * 5).toISOString();
  for (const name of ["   ", { a: 1 }, 7, []]) { const r = await call("POST", "/programs", "adminA", { name, ...TERM }); expect(r.status === 400, `name ${JSON.stringify(name)}: ${show(r)}`); }
  for (const isActive of ["false", 0, null, {}]) expect((await call("POST", "/programs", "adminA", { name: "X", isActive, ...TERM })).status === 400, `isActive ${JSON.stringify(isActive)} made`);
  const plain = ok(await call("POST", "/programs", "adminA", { startDate: "2020-01-10", endDate: "2020-06-10", name: "Closed quietly", isActive: false }), "closed");
  const soon = ok(await call("POST", "/programs", "adminA", { ...TERM, name: "Closed for now", isActive: false, opensAt: at }), "opens later");
  expect(plain.isActive === false && plain.opensAt === null && soon.opensAt && ok(await call("POST", "/programs", "adminA", { ...TERM, name: "Open" }), "open").isActive === true, JSON.stringify([plain, soon]));
  ok(await call("PATCH", "/schools/sA", "adminA", { applicationsOpen: true }), "open the school");
  const pub = ok(await call("GET", "/schools/sA/admissions/public", null), "public");
  const names = (l) => l.map((p) => p.name).join();
  expect(!/Closed|Bible/.test(names(pub.programs)) && names(pub.opening) === "Closed for now", `offered: ${names(pub.programs)}; opening: ${names(pub.opening)}`);
  for (const p of [plain, soon]) {
    const c = ok(await call("POST", "/courses", "adminA", { title: `In ${p.name}`, programId: p.id, isPublished: true }), "course");
    expect(!ok(await call("GET", `/courses/public?school_id=${u("sA")}`, null), "courses").some((x) => x.id === c.id), "its course is offered");
    for (const [m, url, body, codes] of [
      ["POST", `/programs/${p.id}/enroll-student`, { studentId: "s3" }, [409]],
      ["POST", "/invitations", { email: "new1@x.test", role: "student", programId: p.id }, [409]],
      ["POST", "/applications", { schoolId: "sA", programId: p.id, fullName: "Sid", documents: [] }, [400, 409]],
      ["POST", `/courses/${c.id}/enroll`, { studentId: "s3" }, [409]],
    ]) { const r = await call(m, url, m === "POST" && url === "/applications" ? "s3" : "adminA", body); expect(codes.includes(r.status), `${m} ${url} into a closed program: ${show(r)}`); }
    expect(n(`select count(*) from course_enrollments where course_id = '${u(c.id)}'`) === 0, "somebody was enrolled");
  }
  for (const who of ["s1", "p1", "tA"]) ok(await call("GET", "/programs", who), who);
  for (const [who, code] of [["adminB", 404], ["tA", 403], ["s1", 403], ["p1", 403], ["sup", 403], ["newbie", 403], [null, 401]]) {
    const r = await call("PATCH", `/programs/${soon.id}`, who, { isActive: true }); expect(r.status === code, `${who}: ${show(r)}`);
  }
  expect((await call("GET", `/programs/${soon.id}`, "adminB")).status === 404, "another school's program");
});
await check("programs: a date chosen while a colleague opens the program doesn't stay behind to open it again after it is closed", async () => {
  const at = new Date(Date.now() + 86400000 * 5).toISOString();
  let go, caught; const until = new Promise((r) => { go = r; }), seen = new Promise((r) => { caught = r; });
  let once = false;
  gw.holdRest = { match: { test: (p) => !once && /^\/programs\?select=\*&id=eq/.test(p.replace("/rest/v1", "")) && (once = true) }, caught, until };
  const mine = call("PATCH", "/programs/pShut", "adminA", { opensAt: at });
  await seen; gw.holdRest = null;
  ok(await call("PATCH", "/programs/pShut", "adminA2", { isActive: true }), "a colleague opens it"); go();
  const r = await mine;
  expect(r.status === 409, `the date was taken: ${show(r)}`);
  ok(await call("PATCH", "/programs/pShut", "adminA2", { isActive: false }), "closed again");
  expect(one(`select coalesce(opens_at::text, 'none') from programs where id = '${u("pShut")}'`) === "none", "it will open by itself, and nobody planned that");
});
await check("school: a date chosen while a colleague opens applications is refused as 'already open', not as 'school not found'", async () => {
  sql(`update schools set applications_open = false where id = '${u("sA")}'`);
  let go, caught; const until = new Promise((r) => { go = r; }), seen = new Promise((r) => { caught = r; });
  let once = false;
  gw.holdRest = { match: { test: (p) => !once && /^\/schools\?select=\*&id=eq/.test(p.replace("/rest/v1", "")) && (once = true) }, caught, until };
  const mine = call("PATCH", "/schools/sA", "adminA", { applicationsOpenAt: new Date(Date.now() + 86400000).toISOString() });
  await seen; gw.holdRest = null;
  sql(`update schools set applications_open = true where id = '${u("sA")}'`); go();
  const r = await mine;
  expect(r.status === 409 && r.json.code === "opening_while_open", show(r));
});
await check("programs: one of a suspended or deleted school doesn't open by itself, and nobody is told so; it opens when the school is back", async () => {
  const run = () => fetch(`${ctx.base}/internal/run-scheduled`, { method: "POST", headers: { "x-cron-secret": process.env.CRON_SECRET } });
  for (const what of ["suspended", "deleted"]) {
    ctx.seed();
    sql(`update programs set opens_at = now() - interval '1 minute' where id = '${u("pB")}'; update schools set ${what === "suspended" ? "is_active = false" : "is_active = false, deleted_at = now()"} where id = '${u("sB")}'`);
    await run(); await quiet();
    expect(one(`select is_active from programs where id = '${u("pB")}'`) === "f", `opened in a ${what} school`);
    expect(n(`select count(*) from notifications where type = 'applications_opened'`) === 0, `the admins of a ${what} school were told applications opened`);
    sql(`update schools set is_active = true, deleted_at = null where id = '${u("sB")}'`);
    await run(); await quiet();
    expect(one(`select is_active from programs where id = '${u("pB")}'`) === "t", `not opened when the ${what} school came back`);
  }
});
await check("programs: a roster of more than a thousand places is whole", async () => {
  sql(`insert into auth.users (id, email) select ('5ca1e000-0000-4000-a000-' || lpad(to_hex(i), 12, '0'))::uuid, 'many' || i || '@x.test' from generate_series(1, 400) i on conflict do nothing;
    insert into profiles (id, school_id, role, first_name, last_name, email) select ('5ca1e000-0000-4000-a000-' || lpad(to_hex(i), 12, '0'))::uuid, '${u("sA")}', 'student', 'Many' || i, 'S', 'many' || i || '@x.test' from generate_series(1, 400) i on conflict (id) do update set school_id = excluded.school_id, role = 'student';
    insert into courses (id, school_id, program_id, title) select ('5ca1e000-0000-4000-b000-' || lpad(to_hex(c), 12, '0'))::uuid, '${u("sA")}', '${u("pOpen")}', 'C' || c from generate_series(1, 4) c;
    insert into course_enrollments (course_id, student_id, status) select ('5ca1e000-0000-4000-b000-' || lpad(to_hex(c), 12, '0'))::uuid, ('5ca1e000-0000-4000-a000-' || lpad(to_hex(i), 12, '0'))::uuid, 'active' from generate_series(1, 4) c, generate_series(1, 400) i`);
  const r = ok(await call("GET", "/programs/pOpen/students", "adminA"), "roster");
  const short = r.filter((s) => s.courses.length !== 4).length;
  sql(`delete from course_enrollments where student_id::text like '5ca1e000%'; delete from courses where id::text like '5ca1e000%'; delete from auth.users where id::text like '5ca1e000%'; delete from profiles where id::text like '5ca1e000%'`);
  expect(r.length === 400 && short === 0, `${r.length} of 400 students, ${short} with courses missing`);
});
await check("programs and admissions: a look-up that fails is said, never shown as 'nobody', 'free' or 'saved'", async () => {
  allow500();
  sql(`insert into courses (id, school_id, program_id, title) values ('5ca1e000-0000-4000-b000-000000000009', '${u("sA")}', '${u("pOpen")}', 'C'); insert into course_enrollments (course_id, student_id, status) values ('5ca1e000-0000-4000-b000-000000000009', '${u("s1")}', 'active')`);
  const said = [];
  for (const [url, who, reads] of [
    ["/programs/pOpen/students", "adminA", [/^\/courses\?/, /^\/profiles\?select=(\*|id%2Cfirst_name%2Clast_name%2Cavatar_url)&id=in/]],
    ["/programs/deleted", "adminA", [/^\/courses\?/, /^\/course_enrollments\?/]],
    ["/schools/sA/admissions/public", null, [/^\/programs\?/, /^\/tuition_plans\?/, /^\/program_admission_settings\?/]],
    ["/admissions/settings", "adminA", [/^\/programs\?/, /^\/tuition_plans\?/, /^\/program_admission_settings\?/]],
  ]) for (const re of reads) {
    if (url === "/programs/deleted") sql(`update programs set deleted_at = now(), purge_after = now() + interval '9 days' where id = '${u("pOpen")}'`);
    globalThis.__resetDeletedPrograms();
    if (url !== "/programs/deleted") ok(await call("GET", url, who), url);
    let hits = 0; gw.failRest = (m, p) => m === "GET" && re.test(p.replace("/rest/v1", "")) && ++hits > 0;
    const r = await call("GET", url, who); gw.failRest = null;
    if (!hits) said.push(`${url} ${re}: never asked`); else if (r.status < 500) said.push(`${url} without ${re}: ${r.status}`);
    sql("update programs set deleted_at = null, purge_after = null");
  }
  sql(`insert into program_admission_settings (program_id, school_id, application_fee_cents) values ('${u("pOpen")}', '${u("sA")}', 5000) on conflict (program_id) do update set application_fee_cents = 5000`);
  globalThis.__resetDeletedPrograms();
  const d = await failing("DELETE", /^\/program_admission_settings/, () => call("PUT", "/admissions/programs/pOpen", "adminA", { applicationFeeCents: null }));
  if (d.status < 500) said.push(`taking a program's own fee off failed and answered ${d.status}`);
  sql("delete from program_admission_settings; delete from course_enrollments where course_id = '5ca1e000-0000-4000-b000-000000000009'; delete from courses where id = '5ca1e000-0000-4000-b000-000000000009'");
  expect(!said.length, "\n   " + said.join("\n   "));
});
await check("admissions: preview and test e-mail take any nonsense without crashing, go only to the admin, and stay in their school", async () => {
  for (const body of [{ programId: "pOpen", programOverride: { congratsMessage: 5 } }, { programId: "pOpen", programOverride: { congratsMessage: "x", nextSteps: [null, 5, { title: {} }] } }, { programId: "pOpen", programOverride: "x" }, { details: 5 }, { details: [] }, { details: { nextSteps: [null] } }, { programId: { a: 1 } }, { programId: "nope" }]) {
    for (const p of ["preview", "test-email"]) { const r = await call("POST", `/admissions/settings/${p}`, "adminA", body); expect(r.status < 500, `${p} ${JSON.stringify(body)}: ${show(r)}`); }
  }
  expect(emails.length > 0 && emails.every((m) => String(m.to).toLowerCase() === "admina@x.test"), `to ${[...new Set(emails.map((m) => m.to))]}`);
  const other = await call("POST", "/admissions/settings/preview", "adminA", { programId: "pB" });
  expect(!other.text.includes("Beta Program"), "another school's program in the preview");
  for (const who of ["tA", "s1", "p1", "sup", "newbie", null]) for (const p of ["preview", "test-email"]) expect([401, 403].includes((await call("POST", `/admissions/settings/${p}`, who, {})).status), `${who} ${p}`);
});

// ─── Test Mode ──────────────────────────────────────────────────────────────
await check("Test Mode: a tester looking around as an admin can't make themselves an admin, nor widen or keep their own Test Mode", async () => {
  sql(`update profiles set test_mode_enabled = true, test_mode_admin_access = true where id = '${u("s2")}'`);
  const token = ok(await call("POST", "/admin/impersonate/adminA2", "s2", {}), "view").session.access_token;
  const as = async (method, p, body) => { const r = await fetch(ctx.base + p, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Forwarded-For": "10.7.7.7" }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => null) }; };
  const role = await as("PATCH", `/users/${u("s2")}/role`, { role: "admin" });
  expect(one(`select role from profiles where id = '${u("s2")}'`) === "student", `the tester is now an admin for good (${role.status})`);
  expect(role.status === 403, show(role));
  await as("POST", "/bulk/users/role", { ids: [u("s2")], role: "teacher" });
  expect(one(`select role from profiles where id = '${u("s2")}'`) === "student", "through the bulk action");
  const mode = await as("PATCH", `/users/${u("s2")}/test-mode`, { enabled: true, adminAccess: true });
  expect(mode.status === 403, `their own Test Mode: ${show(mode)}`);
});
await check("Test Mode: a tester viewing as an admin looks and tries things, but changes nobody's role, deletes nothing and touches no money; a platform admin viewing as the same admin still can", async () => {
  sql(`update profiles set test_mode_enabled = true, test_mode_admin_access = true where id = '${u("s2")}'`);
  const who = (token) => async (method, p, body) => { const r = await fetch(ctx.base + p, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Forwarded-For": "10.7.7.8" }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => null) }; };
  const as = who(ok(await call("POST", "/admin/impersonate/adminA2", "s2", {}), "view").session.access_token);
  const course = one(`select id from courses where school_id = '${u("sA")}' limit 1`), x = "00000000-0000-4000-a000-0000000000ff";
  const world = () => one(`select concat_ws('|', (select string_agg(id::text || role, ',' order by id) from profiles), (select count(*) from courses), (select count(*) from programs), (select count(*) from invitations), (select count(*) from tuition_plans), (select count(*) from tuition_payments))`);
  const was = world(), slipped = [];
  for (const [m, p, b] of [
    ["PATCH", `/users/${u("s3")}/role`, { role: "teacher" }], ["PATCH", `/Users/${u("s3")}/Role/`, { role: "teacher" }], ["PATCH", `/users/${u("s3")}/test-mode`, { enabled: true }],
    ["POST", "/bulk/users/role", { ids: [u("s3")], role: "teacher" }], ["POST", "/invitations", { email: "x@x.test", role: "admin" }], ["POST", "/invitations/bulk", { emails: ["y@x.test"], role: "admin" }],
    ["POST", "/bulk/invitations/send", { ids: [x] }], ["POST", "/bulk-import/students/commit", { rows: [] }], ["PUT", "/permissions", {}],
    // A link that signs in as an admitted student (it makes the account's first password).
    ["POST", `/applications/${x}/account-link`, {}],
    ["DELETE", `/users/${u("s3")}`], ["DELETE", `/courses/${course}`], ["DELETE", `/programs/${u("pOpen")}`], ["POST", "/bulk/users/delete", { ids: [u("s3")], confirmCount: 1 }], ["POST", "/bulk/invitations/delete", { ids: [x] }],
    ["DELETE", `/announcements/${x}`], ["POST", `/schools/${u("sA")}/request-deletion`, {}],
    ["POST", "/tuition-plans", { programId: u("pOpen"), amountCents: 100 }], ["PUT", "/tuition/registration-fee", {}], ["PUT", "/admissions/settings/fee", {}], ["PUT", `/admissions/programs/${u("pOpen")}`, {}], ["PUT", "/admissions/payment-settings", {}],
    ["POST", `/admissions/refunds/${x}/sent`, {}], ["POST", `/applications/${x}/fee-received`, {}], ["POST", `/applications/${x}/waive-fee`, {}], ["POST", `/applications/${x}/admission-payment/waive`, {}],
    ["PATCH", `/applications/${x}/status`, { status: "approved", waiveFee: true }], ["PATCH", `/applications/${x}/status`, { status: "approved", waivePayment: true }], ["POST", "/accounting/expenses", { amountCents: 5 }],
    ["POST", `/accounting/students/${u("s1")}/ledger`, {}], ["PUT", "/accounting/zelle/settings", {}], ["PUT", "/giving/settings", {}], ["POST", `/schools/${u("sA")}/stripe/connect`, {}], ["POST", `/users/${u("s1")}/lift-suspension`, {}],
  ]) { const r = await as(m, p, b); if (r.status !== 403 || r.json?.code !== "tester_limit") slipped.push(`${m} ${p} ${r.status} ${r.json?.code}`); }
  expect(!slipped.length && world() === was, `went through: ${slipped.join("; ")}${world() === was ? "" : " (something changed)"}`);
  // Looking, and the rest of an admin's work.
  for (const p of ["/users", "/tuition-plans", "/invitations", "/admissions/settings"]) expect((await as("GET", p)).status === 200, "looking at " + p);
  ok(await as("PATCH", `/programs/${u("pOpen")}`, { name: "Nursing II" }), "renaming a program");
  expect((await as("PATCH", `/applications/${x}/status`, { status: "approved", waiveFee: false })).status === 404, "deciding an application");
  // Viewing a teacher is as before; a platform admin's view isn't a tester's.
  const boss = who(ok(await call("POST", "/admin/impersonate/adminA2", "super", {}), "platform view").session.access_token);
  expect((await boss("PATCH", `/users/${u("s3")}/role`, { role: "teacher" })).status === 200, "a platform admin's view");
  expect((await call("PATCH", `/users/${u("s3")}/role`, "adminA2", { role: "student" })).status === 200, "the admin themself");
});
process.exit(ctx.finish() ? 1 : 0);
