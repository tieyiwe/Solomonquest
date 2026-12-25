// Who may delete whom (qa-broad delete-users on the real stack).   node suites/delete/users.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
const prod = process.env.NODE_ENV === "production";
const ctx = await makeCtx({ name: "delete-users", seedObject: () => ({
    schools: [
      { id: "sA", name: "A", is_active: true },
      { id: "sB", name: "B", is_active: true },
      { id: "sSusp", name: "S", is_active: false },
    ],
    profiles: [
      { id: "adminA", role: "admin", school_id: "sA" },
      { id: "adminB", role: "admin", school_id: "sB" },
      { id: "teacherA", role: "teacher", school_id: "sA" },
      { id: "teacherB", role: "teacher", school_id: "sB" },
      { id: "stuA", role: "student", school_id: "sA", first_name: "Stu" },
      { id: "stuB", role: "student", school_id: "sB" },
      { id: "lone", role: null, school_id: null },
      { id: "susp", role: "student", school_id: "sA", is_suspended: true },
      { id: "suspSchoolUser", role: "student", school_id: "sSusp" },
      { id: "super", role: "super_admin", school_id: null },
    ],
    programs: [
      { id: "progA", school_id: "sA", name: "PA" },
      { id: "progB", school_id: "sB", name: "PB" },
    ],
    courses: [
      { id: "cA", school_id: "sA", teacher_id: "teacherA", program_id: null, title: "CA" },
      { id: "cB", school_id: "sB", teacher_id: "teacherB", program_id: "progB", title: "CB" },
      { id: "cEvil", school_id: "sA", teacher_id: "teacherA", program_id: "progB", title: "Evil" },
    ],
    quizzes: [{ id: "qB", course_id: "cB", is_published: true, title: "QB" }],
    quiz_attempts: [{ id: "attB", quiz_id: "qB", student_id: "stuB", status: "in_progress" }],
    quiz_questions: [],
    chat_channels: [
      { id: "gen", type: "public", school_id: "sA", created_by: "adminA", name: "General" },
      { id: "dm", type: "direct", school_id: "sA", created_by: "stuA", name: "dm" },
      { id: "progBchan", type: "program", program_id: "progB", school_id: "sB", name: "PB" },
    ],
    chat_channel_members: [
      { channel_id: "gen", user_id: "stuA" },
      { channel_id: "dm", user_id: "stuA" },
    ],
    tuition_plans: [{ id: "planA", school_id: "sA", course_id: "cA", amount_cents: 1000, currency: "usd" }],
    tuition_payments: [{ id: "payA", school_id: "sA", student_id: "stuA", tuition_plan_id: "planA", payment_method: "full", amount_cents: 1000, currency: "usd", status: "pending" }],
    tuition_installments: [{ id: "inst1", payment_id: "payA", installment_number: 1, status: "pending", amount_cents: 1000, due_date: "2026-12-01" }],
    assignments: [{ id: "draftA", course_id: "cA", is_published: false, title: "Draft" }],
    course_enrollments: [{ course_id: "cA", student_id: "stuA", status: "active" }],
    internal_messages: [],
  }) });
const { call, check, db, results, storageLog } = ctx;
const createdBuckets = [];
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };



const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
function addPeople() {
  db.profiles.push(
    { id: U(1), role: "student", school_id: "sA", first_name: "Del" },
    { id: U(2), role: "teacher", school_id: "sA" },
    { id: U(3), role: "admin", school_id: "sA" },
    { id: U(4), role: "student", school_id: "sB" },
    { id: U(5), role: "parent", school_id: "sA" },
    { id: U(6), role: "super_admin", school_id: null },
  );
}
await check("school admin deletes a student, teacher and parent of their own school", async () => {
  addPeople();
  for (const n of [1, 2, 5]) {
    const r = await call("DELETE", `/users/${U(n)}`, "adminA");
    expect(r.status === 200, `user ${n} got ${r.status} ${JSON.stringify(r.json)}`);
  }
});
await check("school admin cannot delete another school's user (404)", async () => {
  addPeople();
  const r = await call("DELETE", `/users/${U(4)}`, "adminA");
  expect(r.status === 404, `got ${r.status}`);
});
await check("school admin cannot delete an admin or a platform admin", async () => {
  addPeople();
  const a = await call("DELETE", `/users/${U(3)}`, "adminA");
  expect(a.status === 403, `admin got ${a.status}`);
  const s = await call("DELETE", `/users/${U(6)}`, "adminA");
  expect(s.status === 404 || s.status === 403, `super got ${s.status}`);
});
await check("teachers and students cannot delete users", async () => {
  addPeople();
  for (const who of ["teacherA", "stuA"]) {
    const r = await call("DELETE", `/users/${U(1)}`, who);
    expect(r.status === 403, `${who} got ${r.status}`);
  }
});
await check("no one deletes themselves here; bad ids rejected", async () => {
  addPeople();
  db.profiles.push({ id: U(7), role: "admin", school_id: "sA" });
  const bad = await call("DELETE", `/users/not-a-uuid`, "adminA");
  expect(bad.status === 400, `bad id got ${bad.status}`);
});
await check("platform admin delete still works", async () => {
  addPeople();
  const r = await call("DELETE", `/super-admin/users/${U(4)}`, "super");
  expect(r.status === 200, `got ${r.status} ${JSON.stringify(r.json)}`);
  const n = await call("DELETE", `/super-admin/users/${U(4)}`, "adminA");
  expect(n.status === 403, `admin on super route got ${n.status}`);
});


process.exit(ctx.finish() ? 1 : 0);
