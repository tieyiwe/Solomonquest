// After the super admin's school is deleted (archived), they have no school:
// /auth/me says so, and school pages show nothing (not the archived school's
// data, and never every school's data).
//   node suites/schools/no-school.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
const ctx = await makeCtx({ name: "no-school", seedObject: () => ({
  schools: [
    { id: "sH", name: "HSMM Test", is_active: true },
    { id: "sOther", name: "Other School", is_active: true },
  ],
  profiles: [
    { id: "super", role: "super_admin", school_id: "sH" },
    { id: "adminH", role: "admin", school_id: "sH" },
    { id: "stuH", role: "student", school_id: "sH" },
    { id: "adminO", role: "admin", school_id: "sOther" },
  ],
  courses: [
    { id: "cH", school_id: "sH", teacher_id: null, title: "HSMM course" },
    { id: "cO", school_id: "sOther", teacher_id: null, title: "Other course" },
  ],
}) });
const { call, check } = ctx;
const expect = (c, m) => { if (!c) throw new Error(m); };
const leaks = (r) => JSON.stringify(r.json ?? "").match(/HSMM course|Other course|stuH|adminO/g) ?? [];

await check("super admin with a live school still has it (regular dashboard works)", async () => {
  const me = await call("GET", "/auth/me", "super");
  expect(me.status === 200 && me.json.schoolId, `me ${me.status} ${JSON.stringify(me.json).slice(0, 200)}`);
  const c = await call("GET", "/courses", "super");
  expect(c.status === 200 && (c.json ?? []).some((x) => x.title === "HSMM course"), `courses ${c.status}`);
});
await check("after the school is deleted: /auth/me has no school, school pages show nothing", async () => {
  const del = await call("POST", "/super-admin/schools/sH/delete", "super", { reason: "test" });
  expect(del.status === 200, `archive ${del.status} ${JSON.stringify(del.json)}`);
  const me = await call("GET", "/auth/me", "super");
  expect(me.status === 200 && me.json.role === "super_admin" && !me.json.schoolId, `me still has a school: ${JSON.stringify(me.json).slice(0, 200)}`);
  for (const path of ["/courses", "/users", "/dashboard/admin", "/programs", "/admin/stats", "/accounting/balances", "/applications"]) {
    const r = await call("GET", path, "super");
    expect(r.status < 500, `${path}: ${r.status}`);
    expect(leaks(r).length === 0, `${path} (${r.status}) shows school data: ${leaks(r).join(",")}`);
  }
  // the platform console still works
  const l = await call("GET", "/super-admin/schools?status=archived", "super");
  expect(l.status === 200 && JSON.stringify(l.json).includes("HSMM Test"), `console ${l.status}`);
  // school members stay locked out
  expect((await call("GET", "/courses", "stuH")).status === 403, "archived school's student got in");
});
await check("restoring the school gives the super admin their school back", async () => {
  ctx.sql(`update public.schools set deleted_at = now(), is_active = false where id='${ctx.A.toU.get("sH")}'`);
  ctx.sql(`insert into public.school_archive (school_id, school_data, stats_snapshot, deleted_by) select id, to_jsonb(s), '{}'::jsonb, '${ctx.A.toU.get("super")}' from public.schools s where id='${ctx.A.toU.get("sH")}'`);
  const id = ctx.sql(`select id from public.school_archive where school_id='${ctx.A.toU.get("sH")}' order by created_at desc limit 1`).trim();
  const r = await call("POST", `/super-admin/archive/${id}/restore`, "super", {});
  expect(r.status === 200, `restore ${r.status} ${JSON.stringify(r.json)}`);
  const me = await call("GET", "/auth/me", "super");
  expect(me.json.schoolId, "school not back after restore");
});
process.exit(ctx.finish() ? 1 : 0);
