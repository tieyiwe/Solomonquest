// Deleting courses: a removed teacher's or student's leftovers never block it;
// a course with real records says what's in it and can be deleted by an admin
// with their password (grades kept for transcripts, payments kept);
// removing someone from a school ends their enrollments there.
//   node suites/course-delete/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { sql as hsql } from "../../harness.mjs";
const ctx = await makeCtx({ name: "course-delete", seedObject: () => ({
  schools: [{ id: "sA", name: "Alpha", is_active: true }, { id: "sB", name: "Beta", is_active: true }],
  profiles: [
    { id: "adminA", role: "admin", school_id: "sA" },
    { id: "adminB", role: "admin", school_id: "sB" },
    { id: "teachSteph", role: "teacher", school_id: "sA", first_name: "Stephanie", last_name: "Paraiso" },
    { id: "stuKeep", role: "student", school_id: "sA", first_name: "Kim", last_name: "Keep" },
    { id: "stuGone", role: "student", school_id: "sA", first_name: "Gail", last_name: "Gone" },
  ],
  courses: [
    { id: "cEmpty", school_id: "sA", teacher_id: "teachSteph", title: "Empty Test" },
    { id: "cLeft", school_id: "sA", teacher_id: "teachSteph", title: "Leftovers Only" },
    { id: "cReal", school_id: "sA", teacher_id: "teachSteph", title: "Real Course" },
    { id: "cB", school_id: "sB", teacher_id: null, title: "Beta Course" },
    { id: "cTmp", school_id: "sA", teacher_id: null, title: "Tmp" },
  ],
  course_enrollments: [
    { course_id: "cLeft", student_id: "stuGone", status: "dropped" },
    { course_id: "cReal", student_id: "stuKeep", status: "active" },
  ],
  assignments: [{ id: "aReal", course_id: "cReal", title: "Essay", is_published: true, points_possible: 100 }],
  submissions: [{ id: "subReal", assignment_id: "aReal", student_id: "stuKeep", status: "graded", grade: 88 }],
}), afterSeed: () => hsql(`update auth.users set encrypted_password = encode(sha256('admin-pw'::bytea), 'hex')`) });
const { call, check, allow500, sql, A } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const expect = (c, m) => { if (!c) throw new Error(m); };
const one = (q) => sql(q).trim();
const exists = (c) => one(`select count(*) from public.courses where id='${u(c)}'`) === "1";

const ok403 = (r, what) => expect(r.status === 403 && !r.json?.impact, `${what}: ${r.status} ${JSON.stringify(r.json)}`);
await check("an empty course asks for the password too: without it, with a wrong one or another person's, nothing is deleted; the right one deletes it", async () => {
  sql(`update auth.users set encrypted_password = encode(sha256('steph-pw'::bytea), 'hex') where id = '${u("teachSteph")}'`);
  ok403(await call("DELETE", "/courses/cEmpty", "teachSteph"), "its teacher"); // creating and deleting courses is the admins'
  for (const who of ["adminA"]) for (let i = 0; i < 6; i++) {
    const n = await call("DELETE", "/courses/cEmpty", who, i % 2 ? {} : undefined);
    expect(n.status === 409 && n.json.code === "confirm_required" && n.json.canForce === true && n.json.confirmWith === "password" && n.json.impact.students === 0, `${who}, nothing typed: ${n.status} ${JSON.stringify(n.json)}`);
  }
  const e = await call("DELETE", "/courses/cEmpty", "adminA", { password: "" });
  expect(e.status === 401 && e.json.code === "password_required", `empty box: ${e.status} ${JSON.stringify(e.json)}`);
  for (const [who, body] of [["adminA", { password: "wrong" }], ["adminA", { password: "steph-pw" }], ["teachSteph", { password: "admin-pw" }], ["adminA", { confirmName: "Empty Test" }]]) {
    const w = await call("DELETE", "/courses/cEmpty", who, body);
    expect(w.status === 401 || w.status === 403, `${who} ${JSON.stringify(body)}: ${w.status} ${JSON.stringify(w.json)}`);
  }
  expect((await call("DELETE", "/courses/cEmpty", "adminB", { password: "admin-pw" })).status >= 400 && (await call("DELETE", "/courses/cEmpty", "stuKeep", { password: "admin-pw" })).status >= 400, "an outsider or student deleted it");
  expect(exists("cEmpty"), "deleted without the right password");
  const r = await call("DELETE", "/courses/cEmpty", "adminA", { password: "admin-pw" });
  expect(r.status === 204, `delete ${r.status} ${JSON.stringify(r.json)}`);
  expect(!exists("cEmpty"), "still there");
});
await check("leftovers (dropped enrollment of a removed student) don't block the delete", async () => {
  const r = await call("DELETE", "/courses/cLeft", "adminA", { password: "admin-pw" });
  expect(r.status === 204, `delete ${r.status} ${JSON.stringify(r.json)}`);
  expect(!exists("cLeft"), "still there");
});
await check("removing a student from the school ends their enrollment, so they stop blocking the course", async () => {
  // stuGone is enrolled (active) in cReal's sibling: give them an active enrollment in a fresh course
  sql(`insert into public.course_enrollments (course_id, student_id, status) values ('${u("cTmp")}', '${u("stuGone")}', 'active')`);
  sql(`insert into public.school_memberships (user_id, school_id, role) values ('${u("stuGone")}', '${u("sB")}', 'student') on conflict do nothing`);
  const rm = await call("DELETE", "/users/stuGone", "adminA");
  expect(rm.status === 200 && rm.json.removedFromSchoolOnly, `remove ${rm.status} ${JSON.stringify(rm.json)}`);
  expect(one(`select status from public.course_enrollments where course_id='${u("cTmp")}' and student_id='${u("stuGone")}'`) === "dropped", "enrollment still active");
  const r = await call("DELETE", "/courses/cTmp", "adminA", { password: "admin-pw" });
  expect(r.status === 204, `course with only a removed student: ${r.status} ${JSON.stringify(r.json)}`);
});
await check("a course with real records says exactly what's in it (and who)", async () => {
  const r = await call("DELETE", "/courses/cReal", "adminA");
  expect(r.status === 409 && r.json.code === "course_has_records", `got ${r.status} ${JSON.stringify(r.json)}`);
  const i = r.json.impact;
  expect(i.students === 1 && i.assignments === 1 && i.studentNames.includes("Kim Keep"), `impact ${JSON.stringify(i)}`);
  expect(r.json.canForce === true && r.json.confirmWith === "password", `force ${JSON.stringify(r.json)}`);
  expect(exists("cReal"), "deleted without confirmation");
});
await check("when what's in a course can't be counted, it is not taken for empty: nothing is deleted", async () => {
  allow500();
  const broken = "00000000-0000-4000-b000-000000000200";
  const there = () => one(`select count(*) from public.courses where id='${broken}'`) === "1";
  for (const table of ["attendance", "course_enrollments", "assignments", "school_memberships"]) {
    sql(`insert into public.courses (id, school_id, title) values ('${broken}', '${u("sA")}', 'Broken') on conflict do nothing`);
    sql(`insert into public.course_enrollments (course_id, student_id, status) values ('${broken}', '${u("stuKeep")}', 'active') on conflict do nothing`);
    if (table === "attendance") sql(`delete from public.course_enrollments where course_id = '${broken}'`);
    // Memberships: refused rather than missing (a missing table is an old, allowed state).
    const refuse = table === "school_memberships";
    sql(refuse ? `revoke select on public.${table} from service_role` : `alter table public.${table} rename to ${table}_gone`);
    let r;
    try { r = await call("DELETE", `/courses/${broken}`, "adminA", { password: "admin-pw", sawEmpty: true }); } finally { sql(refuse ? `grant select on public.${table} to service_role` : `alter table public.${table}_gone rename to ${table}`); }
    expect(r.status >= 400 && there(), `${table} unreadable: ${r.status} ${JSON.stringify(r.json)}, course there: ${there()}`);
  }
});
await check("the course's teacher can't force it; a wrong password changes nothing", async () => {
  const t = await call("DELETE", "/courses/cReal", "teachSteph", { password: "admin-pw" });
  ok403(t, "teacher");
  const w = await call("DELETE", "/courses/cReal", "adminA", { password: "wrong" });
  expect(w.status === 403 && w.json.code === "password_incorrect", `wrong pw: ${w.status} ${JSON.stringify(w.json)}`);
  expect(exists("cReal"), "deleted");
});
await check("admin + password deletes it; the student's grade stays on their transcript", async () => {
  // Told "nobody is in it", then someone enrolled: shown first, not deleted.
  const s = await call("DELETE", "/courses/cReal", "adminA", { password: "admin-pw", sawEmpty: true });
  expect(s.status === 409 && s.json.code === "course_has_records" && s.json.impact.students === 1 && exists("cReal"), `told it was empty: ${s.status} ${JSON.stringify(s.json)}`);
  const r = await call("DELETE", "/courses/cReal", "adminA", { password: "admin-pw" });
  expect(r.status === 204, `delete ${r.status} ${JSON.stringify(r.json)}`);
  expect(!exists("cReal"), "still there");
  expect(one(`select count(*) from public.assignments where course_id='${u("cReal")}'`) === "0", "assignments left");
  expect(Number(one(`select count(*) from public.archived_course_grades where student_id='${u("stuKeep")}'`)) >= 1, "grade not kept for the transcript");
});
await check("another school's admin can't delete or even see what's in it", async () => {
  const r = await call("DELETE", "/courses/cB", "adminA", { password: "admin-pw" });
  expect(r.status === 403 || r.status === 404, `cross-school: ${r.status} ${JSON.stringify(r.json)}`);
  expect(!JSON.stringify(r.json).includes("impact"), "impact leaked");
  expect(exists("cB"), "other school's course deleted");
});
await check("re-adding a removed student re-activates their enrollment", async () => {
  sql(`insert into public.course_enrollments (course_id, student_id, status) values ('${u("cB")}', '${u("stuKeep")}', 'dropped') on conflict (course_id, student_id) do update set status='dropped'`);
  sql(`insert into public.school_memberships (user_id, school_id, role) values ('${u("stuKeep")}', '${u("sB")}', 'student') on conflict do nothing`);
  const r = await call("POST", "/courses/cB/enroll", "adminB", { studentId: "stuKeep" });
  expect(r.status < 300, `enroll ${r.status} ${JSON.stringify(r.json)}`);
  expect(one(`select status from public.course_enrollments where course_id='${u("cB")}' and student_id='${u("stuKeep")}'`) === "active", "still dropped");
});
process.exit(ctx.finish() ? 1 : 0);
