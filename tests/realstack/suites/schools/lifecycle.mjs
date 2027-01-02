// A deleted school keeps its programs and courses while it can be restored,
// comes back with all of them, and once the 30 days are over is deleted for
// good WITH its programs and courses (other schools untouched).
//   node suites/schools/lifecycle.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
const ctx = await makeCtx({ name: "school-lifecycle", seedObject: () => ({
  schools: [
    { id: "sDel", name: "Delete Me Academy", is_active: true },
    { id: "sKeep", name: "Keep School", is_active: true },
  ],
  profiles: [
    { id: "super", role: "super_admin", school_id: null },
    { id: "adminD", role: "admin", school_id: "sDel" },
    { id: "teachD", role: "teacher", school_id: "sDel" },
    { id: "stuD", role: "student", school_id: "sDel" },
    { id: "adminK", role: "admin", school_id: "sKeep" },
  ],
  programs: [{ id: "pD", school_id: "sDel", name: "Diploma D" }, { id: "pK", school_id: "sKeep", name: "Diploma K" }],
  courses: [
    { id: "cProg", school_id: "sDel", program_id: "pD", teacher_id: "teachD", title: "Program course" },
    { id: "cSolo", school_id: "sDel", program_id: null, teacher_id: "teachD", title: "Standalone course" },
    { id: "cKeep", school_id: "sKeep", program_id: "pK", teacher_id: null, title: "Keep course" },
  ],
  course_enrollments: [{ course_id: "cProg", student_id: "stuD", status: "active" }, { course_id: "cSolo", student_id: "stuD", status: "active" }],
}) });
const { call, check, sql, A } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const expect = (c, m) => { if (!c) throw new Error(m); };
const n = (q) => Number(sql(q).trim());
const content = (s) => ({
  programs: n(`select count(*) from public.programs where school_id='${u(s)}'`),
  courses: n(`select count(*) from public.courses where school_id='${u(s)}'`),
  enrollments: n(`select count(*) from public.course_enrollments e join public.courses c on c.id=e.course_id where c.school_id='${u(s)}'`),
});
const archiveIdOf = (s) => sql(`select id from public.school_archive where school_id='${u(s)}' and restored_at is null and permanently_deleted_at is null order by created_at desc limit 1`).trim();

await check("delete a school with users and content: it's archived, programs and courses are kept", async () => {
  const before = content("sDel");
  expect(before.programs === 1 && before.courses === 2 && before.enrollments === 2, `seed ${JSON.stringify(before)}`);
  const r = await call("POST", "/super-admin/schools/sDel/delete", "super", { reason: "test" });
  expect(r.status === 200, `archive ${r.status} ${JSON.stringify(r.json)}`);
  expect(JSON.stringify(content("sDel")) === JSON.stringify(before), `content changed while archived: ${JSON.stringify(content("sDel"))}`);
  const l = await call("GET", "/super-admin/schools", "super");
  expect(!(l.json?.schools ?? l.json ?? []).some((x) => x.name === "Delete Me Academy"), "still in the schools list");
  expect((await call("GET", "/courses", "stuD")).status >= 400, "the archived school's student can still use it");
});
await check("restore within 30 days: the school comes back WITH its programs, courses and enrollments", async () => {
  ok(await call("POST", "/super-admin/schools/sDel/delete", "super", { reason: "test" }));
  const id = archiveIdOf("sDel");
  expect(id, "no archive entry");
  const r = await call("POST", `/super-admin/archive/${id}/restore`, "super", {});
  expect(r.status === 200, `restore ${r.status} ${JSON.stringify(r.json)}`);
  const c = content("sDel");
  expect(c.programs === 1 && c.courses === 2 && c.enrollments === 2, `after restore ${JSON.stringify(c)}`);
  const mine = await call("GET", "/courses", "adminD");
  const titles = (mine.json ?? []).map((x) => x.title);
  expect(mine.status === 200 && titles.includes("Program course") && titles.includes("Standalone course"), `admin sees ${mine.status} ${titles}`);
  const stu = await call("GET", "/courses", "stuD");
  expect(stu.status === 200, `student back in: ${stu.status}`);
});
await check("after the 30 days: the school is deleted for good WITH its programs and courses; other schools untouched", async () => {
  ok(await call("POST", "/super-admin/schools/sDel/delete", "super", { reason: "test" }));
  const id = archiveIdOf("sDel");
  sql(`update public.school_archive set restore_deadline = now() - interval '1 minute' where id='${id}'`);
  const tooLate = await call("POST", `/super-admin/archive/${id}/restore`, "super", {});
  expect(tooLate.status === 400, `restore after the deadline answered ${tooLate.status}`);
  sql(`select public.purge_expired_school_archives()`);
  expect(n(`select count(*) from public.schools where id='${u("sDel")}'`) === 0, "school row still there");
  const c = content("sDel");
  expect(c.programs === 0 && c.courses === 0 && c.enrollments === 0, `left behind: ${JSON.stringify(c)}`);
  expect(sql(`select permanently_deleted_at is not null from public.school_archive where id='${id}'`).trim() === "t", "archive entry not marked deleted");
  const k = content("sKeep");
  expect(k.programs === 1 && k.courses === 1, `other school touched: ${JSON.stringify(k)}`);
  expect(n(`select count(*) from public.profiles where id='${u("adminK")}'`) === 1, "other school's admin gone");
});
function ok(r) { if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.json)}`); return r.json; }
process.exit(ctx.finish() ? 1 : 0);
