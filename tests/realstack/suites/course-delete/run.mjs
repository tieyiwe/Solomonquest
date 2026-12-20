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
const { call, check, sql, A } = ctx;
const u = (a) => A.toU.get(a) ?? a;
const expect = (c, m) => { if (!c) throw new Error(m); };
const one = (q) => sql(q).trim();
const exists = (c) => one(`select count(*) from public.courses where id='${u(c)}'`) === "1";

await check("an empty course deletes straight away", async () => {
  const r = await call("DELETE", "/courses/cEmpty", "adminA");
  expect(r.status === 204, `delete ${r.status} ${JSON.stringify(r.json)}`);
  expect(!exists("cEmpty"), "still there");
});
await check("leftovers (dropped enrollment of a removed student) don't block the delete", async () => {
  const r = await call("DELETE", "/courses/cLeft", "adminA");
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
  const r = await call("DELETE", "/courses/cTmp", "adminA");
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
await check("the course's teacher can't force it; a wrong password changes nothing", async () => {
  const t = await call("DELETE", "/courses/cReal", "teachSteph", { password: "admin-pw" });
  expect(t.status === 409 && t.json.canForce === false, `teacher: ${t.status} ${JSON.stringify(t.json)}`);
  const w = await call("DELETE", "/courses/cReal", "adminA", { password: "wrong" });
  expect(w.status === 403 && w.json.code === "password_incorrect", `wrong pw: ${w.status} ${JSON.stringify(w.json)}`);
  expect(exists("cReal"), "deleted");
});
await check("admin + password deletes it; the student's grade stays on their transcript", async () => {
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
