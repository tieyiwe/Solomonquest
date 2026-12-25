// User delete: the real cause of a failed purge reaches the admin (missing
// function, foreign key, Auth failure).   node suites/delete/errors.mjs [filter]
import path from "node:path";
import { makeCtx } from "../../realctx.mjs";
import { REPO } from "../../config.mjs";
const prod = process.env.NODE_ENV === "production";
const ctx = await makeCtx({ name: "delete-errors", seedObject: () => ({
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
const { call, check, allow500, db, results, storageLog } = ctx;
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

const { sql } = ctx;
// A copy of purge_user to put back after each check.
import { readFileSync } from "node:fs";
const restore = () => { sql(readFileSync(path.join(REPO, "purge-tools.sql"), "utf8")); };
await check("missing purge_user: says to run purge-tools.sql (503, setup_missing)", async () => {
  addPeople();
  sql("drop function public.purge_user(uuid); notify pgrst, 'reload schema';");
  await new Promise((r) => setTimeout(r, 1500));
  try {
    const r = await call("DELETE", `/users/${U(1)}`, "adminA");
    expect(r.status === 503 && r.json?.code === "setup_missing" && /purge-tools\.sql/.test(r.json?.error), `got ${r.status} ${JSON.stringify(r.json)}`);
    const s = await call("DELETE", `/super-admin/users/${U(2)}`, "super");
    expect(s.status === 503 && /purge-tools\.sql/.test(s.json?.error ?? ""), `super got ${s.status} ${JSON.stringify(s.json)}`);
  } finally { restore(); sql("notify pgrst, 'reload schema';"); await new Promise((r) => setTimeout(r, 1500)); }
});
await check("any other database error: shows the database's reason, doesn't blame purge-tools.sql, doesn't leak the DB text (500)", async () => {
  allow500();
  addPeople();
  sql(`create or replace function public.zz_broken() returns trigger language plpgsql as $f$ begin perform 1 from public.table_that_is_missing; return old; end $f$;
       drop trigger if exists zz_broken on public.course_enrollments;
       create trigger zz_broken before delete on public.course_enrollments for each row execute function public.zz_broken();`);
  db.course_enrollments.push({ course_id: "cA", student_id: U(1), status: "active" });
  try {
    const r = await call("DELETE", `/users/${U(1)}`, "adminA");
    expect(r.status === 500 && r.json?.code === "blocked_by_database", `got ${r.status} ${JSON.stringify(r.json)}`);
    expect(!/purge-tools/.test(r.json?.error ?? ""), `still blames purge-tools: ${r.json?.error}`);
    expect(/server logs/.test(r.json?.error ?? ""), `message doesn't point to the logs: ${r.json?.error}`);
    expect(!JSON.stringify(r.json).includes("table_that_is_missing"), `database text leaked to the browser: ${JSON.stringify(r.json)}`);
    const still = sql(`select count(*) from public.profiles where id='${U(1)}'`).trim();
    expect(still === "1", `user was deleted anyway (${still})`);
  } finally { sql("drop trigger if exists zz_broken on public.course_enrollments; drop function if exists public.zz_broken();"); }
});
await check("after the fix-up, the same delete works", async () => {
  addPeople();
  const r = await call("DELETE", `/users/${U(1)}`, "adminA");
  expect(r.status === 200, `got ${r.status} ${JSON.stringify(r.json)}`);
});
process.exit(ctx.finish() ? 1 : 0);
