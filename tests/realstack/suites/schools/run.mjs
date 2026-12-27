// Super admin deletes schools; the list AND the dashboard stats agree afterwards.
//   node suites/schools/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { gw } from "../../gateway.mjs";
const ctx = await makeCtx({ name: "schools", seedObject: () => ({
  schools: [
    { id: "sEmpty", name: "Empty School", is_active: true },
    { id: "sFull", name: "Full School", is_active: true },
    { id: "sKeep", name: "Keep School", is_active: true },
  ],
  profiles: [
    { id: "super", role: "super_admin", school_id: null },
    { id: "adminF", role: "admin", school_id: "sFull" },
    { id: "stuF", role: "student", school_id: "sFull" },
    { id: "adminK", role: "admin", school_id: "sKeep" },
    { id: "stuK", role: "student", school_id: "sKeep" },
  ],
  courses: [{ id: "cF", school_id: "sFull", teacher_id: null, title: "CF" }],
}) });
const { call, check, sql } = ctx;
const expect = (c, m) => { if (!c) throw new Error(m); };
const names = (r) => (r.json?.schools ?? r.json ?? []).map((s) => s.name);
const stats = async () => {
  const r = await call("GET", "/super-admin/dashboard", "super");
  expect(r.status === 200, `dashboard ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
};

await check("before: list and stats both show 3 schools, 2 active", async () => {
  const l = await call("GET", "/super-admin/schools", "super");
  for (const n of ["Empty School", "Full School", "Keep School"]) expect(names(l).includes(n), `${n} missing: ${names(l)}`);
  const s = await stats();
  expect(s.totalSchools === 3, `totalSchools ${s.totalSchools}`);
  expect(s.activeSchools === 2, `activeSchools ${s.activeSchools}`);
  expect(s.archivedSchools === 0, `archivedSchools ${s.archivedSchools}`);
});
await check("cover: a built-in design or a web address saves and shows on the home page list; taking it off clears it; other paths refused", async () => {
  const slide = (image_url) => ({ banner_slides: [{ id: "a", image_url, title: "T", subtitle: "", cta_text: "", cta_url: "", overlay_color: "#000000", overlay_opacity: 40 }] });
  const save = (u) => call("PUT", "/schools/sKeep/branding", "adminK", slide(u));
  const shown = async () => (await call("GET", "/schools", null)).json.find((x) => x.name === "Keep School").bannerUrl;
  sql(`update schools set banner_url = 'https://old.example/x.jpg' where name = 'Keep School'`);
  expect((await shown()) === "https://old.example/x.jpg", "from before Branding");
  for (const u of ["/covers/dawn-mountains.webp", "https://pics.example/c.jpg"]) {
    const r = await save(u);
    expect(r.status === 200, `${u}: ${r.status} ${JSON.stringify(r.json)}`);
    expect((await shown()) === u, `home page shows ${await shown()} for ${u}`);
  }
  for (const u of ["/covers/../secret.webp", "/covers/a.svg", "/etc/passwd", "//evil.example/x.webp", "javascript:alert(1)", "/covers/x.webp?y=1", "covers/x.webp"]) {
    expect((await save(u)).status === 400, `${u} accepted`);
  }
  expect((await shown()) === "https://pics.example/c.jpg", "a refused one changed nothing");
  expect((await save("")).status === 200, "taking it off");
  expect((await shown()) === null, "still shown after taking it off");
  sql(`update schools set banner_url = null, branding = '{}'::jsonb where name = 'Keep School'`);
});
await check("quick delete of an EMPTY school: gone for good, from the list and from the stats", async () => {
  const r = await call("DELETE", "/super-admin/schools/sEmpty/quick-delete", "super");
  expect(r.status === 200, `quick-delete ${r.status} ${JSON.stringify(r.json)}`);
  expect(!names(await call("GET", "/super-admin/schools", "super")).includes("Empty School"), "still listed");
  expect(sql(`select count(*) from public.schools where name='Empty School'`).trim() === "0", "row still in database");
  const s = await stats();
  expect(s.totalSchools === 2, `totalSchools after quick delete: ${s.totalSchools}`);
});
await check("quick delete refuses a school with people (nothing changed)", async () => {
  const r = await call("DELETE", "/super-admin/schools/sFull/quick-delete", "super");
  expect(r.status >= 400 && r.status < 500, `got ${r.status} ${JSON.stringify(r.json)}`);
  expect(names(await call("GET", "/super-admin/schools", "super")).includes("Full School"), "Full School vanished");
});
await check("Delete & archive a school WITH people: archived list only, and the stats agree", async () => {
  const r = await call("POST", "/super-admin/schools/sFull/delete", "super", { reason: "test" });
  expect(r.status === 200, `archive ${r.status} ${JSON.stringify(r.json)}`);
  expect(!names(await call("GET", "/super-admin/schools", "super")).includes("Full School"), "still in main list");
  expect(names(await call("GET", "/super-admin/schools?status=archived", "super")).includes("Full School"), "not in archived list");
  expect(!names(await call("GET", "/super-admin/schools?status=inactive", "super")).includes("Full School"), "shows as inactive");
  // Each check starts from the seed (3 schools), so Empty + Keep remain.
  const s = await stats();
  expect(s.totalSchools === 2, `totalSchools after archive: ${s.totalSchools} (archived school still counted)`);
  expect(s.activeSchools === 1, `activeSchools after archive: ${s.activeSchools}`);
  expect(s.archivedSchools === 1, `archivedSchools ${s.archivedSchools}`);
  const sub = await call("GET", "/super-admin/subscriptions", "super");
  expect(sub.status === 200, `subscriptions ${sub.status}`);
  expect(sub.json.summary.total_schools === 2 && !sub.json.schools.some((x) => x.name === "Full School"), `billing still lists the archived school: ${JSON.stringify(sub.json.summary)}`);
});
await check("the other school is untouched; school admins can't use these routes", async () => {
  expect(names(await call("GET", "/super-admin/schools", "super")).includes("Keep School"), "Keep School gone");
  expect((await call("DELETE", "/super-admin/schools/sKeep/quick-delete", "adminK")).status === 403, "admin reached quick-delete");
  expect((await call("GET", "/super-admin/dashboard", "adminK")).status === 403, "admin reached stats");
});
const askDeletion = (school) => sql(`insert into school_deletion_requests (school_id, school_name, requested_by, reason) select id, name, '${ctx.A.toU.get("adminK")}', 'closing' from schools where id = '${ctx.A.toU.get(school)}' returning id`).trim().split("\n")[0];
const reqState = (id) => sql(`select status || ':' || (select count(*) from school_archive a where a.deletion_request_id = r.id) from school_deletion_requests r where id = '${id}'`).trim();
await check("a deletion request is decided once: two approvals at the same time, or an approval and a rejection, never both count", async () => {
  for (let i = 0; i < 4; i++) {
    const id = askDeletion("sKeep");
    const rs = await Promise.all(["approve", "approve", "reject"].map((d) => call("POST", `/super-admin/deletion-requests/${id}/${d}`, "super", { review_notes: "n" })));
    const won = rs.map((r) => r.status === 200);
    expect(won.filter(Boolean).length === 1, `round ${i}: answers ${rs.map((r) => r.status)}; ${reqState(id)}`);
    expect(reqState(id) === (won[2] ? "rejected:0" : "approved:1"), `round ${i}: answers ${rs.map((r) => r.status)} but stored ${reqState(id)}`);
    sql(`delete from school_archive where deletion_request_id = '${id}'; delete from school_deletion_requests where id = '${id}'`);
  }
});
await check("a deletion request is not approved when the school's archive can't be written; approving again works", async () => {
  ctx.allow500();
  const id = askDeletion("sKeep");
  gw.failRest = (m, p) => m === "POST" && /^\/school_archive/.test(p.replace("/rest/v1", ""));
  let r;
  try { r = await call("POST", `/super-admin/deletion-requests/${id}/approve`, "super", {}); } finally { gw.failRest = null; }
  expect(r.status === 500 && reqState(id) === "pending:0", `answered ${r.status}, stored ${reqState(id)}: approved with no way back`);
  expect((await call("POST", `/super-admin/deletion-requests/${id}/approve`, "super", {})).status === 200 && reqState(id) === "approved:1", `again: ${reqState(id)}`);
});
await check("platform usage: each school's money per currency, refunds taken off, voided entries left out, as in its own books", async () => {
  const day = new Date().toISOString().slice(0, 10);
  const K = ctx.A.toU.get("sKeep"), st = ctx.A.toU.get("stuK");
  const entry = (kind, cents, cur, voided = "null") => sql(`insert into tuition_ledger_entries (school_id, student_id, amount_cents, currency, kind, method, paid_on, voided_at, void_reason) values ('${K}', '${st}', ${cents}, '${cur}', '${kind}', 'cash', '${day}', ${voided}, 'typo')`);
  entry("payment", 50000, "usd"); entry("refund", 20000, "usd"); entry("payment", 9000, "usd", "now()"); entry("payment", 700000, "ghs"); entry("discount", 5000, "usd");
  sql(`insert into expenses (school_id, description, amount_cents, currency, expense_date) values ('${K}', 'Paper', 10000, 'usd', '${day}'), ('${K}', 'Rent', 300000, 'ghs', '${day}')`);
  const r = await call("GET", "/super-admin/usage?days=30", "super");
  expect(r.status === 200, `usage ${r.status}`);
  const row = r.json.schools.find((s) => s.schoolName === "Keep School");
  const by = Object.fromEntries((row?.money ?? []).map((m) => [m.currency, [m.tuitionRevenueCents, m.expensesCents, m.netCents].join()]));
  expect(by.usd === "30000,10000,20000" && by.ghs === "700000,300000,400000", `usage: ${JSON.stringify(row)}`);
});

await check("platform usage: what the AI cost is added up before it is rounded (each message is a fraction of a cent), per school and per person", async () => {
  const K = ctx.A.toU.get("sKeep"), a = ctx.A.toU.get("adminK");
  sql(`insert into usage_events (school_id, user_id, event_type, ai_model, input_tokens, output_tokens) select '${K}', '${a}', 'ai_chat', 'claude-haiku-4-5-20251001', 1000, 100 from generate_series(1, 200)`);
  const school = (await call("GET", "/super-admin/usage?days=7", "super")).json.schools.find((x) => x.schoolName === "Keep School");
  expect(school.aiMessages === 200 && school.estimatedCostCents === 30, `200 messages of 0.15 cents: ${JSON.stringify(school)}`);
  const person = (await call("GET", "/super-admin/usage/schools/sKeep/users?days=7", "super")).json.users.find((x) => x.aiMessages === 200);
  expect(person?.estimatedCostCents === 30, `per person: ${JSON.stringify(person)}`);
});

await check("the console's overview leaves out the courses, enrolments and applications of archived schools, as it does the schools (and as Analytics does)", async () => {
  sql("update schools set deleted_at = null");
  const K = ctx.A.toU.get("sKeep"), st = ctx.A.toU.get("stuK"), c = "00000000-0000-4000-8000-00000000c0de";
  const before = await stats();
  sql(`insert into courses (id, school_id, title) values ('${c}', '${K}', 'Archived with its school'); insert into course_enrollments (course_id, student_id) values ('${c}', '${st}'); insert into student_applications (school_id, applicant_id, status) values ('${K}', '${st}', 'submitted')`);
  const counted = await stats();
  for (const k of ["activeCourses", "totalEnrollments", "totalApplications"]) expect(counted[k] === before[k] + 1, `${k}: ${before[k]} then ${counted[k]}`);
  sql(`update schools set deleted_at = now() where id = '${K}'`);
  const after = await stats();
  sql(`update schools set deleted_at = null where id = '${K}'`);
  for (const k of ["activeCourses", "totalEnrollments", "totalApplications"]) expect(after[k] === before[k], `${k} with the school archived: ${after[k]}, expected ${before[k]}`);
});

process.exit(ctx.finish() ? 1 : 0);
