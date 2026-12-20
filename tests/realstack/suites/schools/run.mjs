// Super admin deletes schools; the list AND the dashboard stats agree afterwards.
//   node suites/schools/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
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
process.exit(ctx.finish() ? 1 : 0);
