// Grades suite: one student, one course, one figure. Every page, letter,
// export and kept copy that shows a course grade is asked for the same student
// and compared, for ordinary and for awkward courses; then what they say when
// the database can't be read, when there is more than one page of rows, and
// when there is more to tell than fits.
//
//   node suites/grades/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { gw } from "../../gateway.mjs";
import { alias } from "../../harness.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

function seedObject() {
  const S = coreSeed();
  S.profiles.push({ id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" });
  return S;
}
process.env.DIGEST_RETRY_MS = "20"; process.env.DIGEST_EMAIL_DELAY_MS = "0";
const ctx = await makeCtx({ name: "grades", seedObject });
const { call, check, expect, ok, show, sql, A, emails, settle } = ctx;
const u = (a) => A.toU.get(a) ?? alias(a);
const one = (q) => sql(q).trim();
const id = (n) => `00000000-0000-4000-b000-${String(n).padStart(12, "0")}`;
let ip = 0;
const nextIp = () => ({ "X-Forwarded-For": `10.77.${Math.floor(ip / 250)}.${ip++ % 250}` });

// ── a course with everything in it, from a seed ─────────────────────────────
const random = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
function course(seed) {
  const r = random(seed), pick = (xs) => xs[Math.floor(r() * xs.length)], out = [];
  out.push(`update courses set attendance_weight_percent = ${pick([0, 0, 10, 25, 33, 100])} where id = '${u("cA")}'`);
  for (let i = 1; i <= 4; i++) {
    const points = pick([10, 20, 100, 0, 7]), soon = r() > 0.7;
    out.push(`insert into assignments (id, course_id, title, is_published, points_possible, due_date, available_from) values ('${id(i)}', '${u("cA")}', 'Work ${i}', ${r() > 0.2}, ${points}, now() ${soon ? "+" : "-"} interval '${i + 2} days', ${soon ? "now() + interval '2 days'" : "null"})`);
    if (r() > 0.25) {
      const g = r() > 0.2 ? Math.round(r() * points * 100) / 100 : null;
      out.push(`insert into submissions (id, assignment_id, student_id, status, grade, submitted_at, graded_at) values ('${id(100 + i)}', '${id(i)}', '${u("s1")}', '${g === null ? "submitted" : "graded"}', ${g}, now() - interval '3 days', ${g === null ? "null" : "now()"})`);
      if (g !== null) out.push(`insert into transcripts (student_id, school_id, course_id, assignment_id, submission_id, grade, graded_at) values ('${u("s1")}', '${u("sA")}', '${u("cA")}', '${id(i)}', '${id(100 + i)}', '${g}', now())`);
    }
  }
  for (let i = 1; i <= 3; i++) {
    out.push(`insert into quizzes (id, course_id, title, is_published, release_scores_immediately) values ('${id(200 + i)}', '${u("cA")}', 'Quiz ${i}', ${r() > 0.2}, true)`);
    for (let k = 0; k < Math.floor(r() * 3); k++) {
      const total = pick([10, 3, 0, 50]), got = Math.round(r() * total);
      out.push(`insert into quiz_attempts (quiz_id, student_id, status, score, earned_points, total_points, submitted_at) values ('${id(200 + i)}', '${u("s1")}', 'graded', ${total ? (got / total) * 100 : 0}, ${got}, ${total}, now() - interval '${k + 1} hours')`);
    }
    out.push(`insert into quiz_attempts (quiz_id, student_id, status, submitted_at) values ('${id(200 + i)}', '${u("s1")}', 'in_progress', null)`);
  }
  for (let d = 1; d <= Math.floor(r() * 8); d++) out.push(`insert into attendance (course_id, student_id, session_date, status) values ('${u("cA")}', '${u("s1")}', current_date - ${d}, '${pick(["present", "present", "late", "absent", "excused"])}')`);
  sql(out.join(";\n"));
}
const letterOf = (p) => (p === null ? null : p >= 90 ? "A" : p >= 80 ? "B" : p >= 70 ? "C" : p >= 60 ? "D" : "F");
/** The grade of s1 in cA, everywhere it is shown: [percent, letter or undefined when no letter is shown]. */
async function shown() {
  const out = {};
  out.gradebook = [ok(await call("GET", "/gradebook?course_id=cA", "tA"), "gradebook").students.find((x) => x.student_id === "s1").course_average];
  for (const who of ["s1", "adminA"]) { const c = ok(await call("GET", "/transcript/s1", who), "transcript").courses.find((x) => x.id === "cA"); out[`transcript for ${who}`] = c ? [c.courseAverage, c.letterGrade] : [null]; }
  for (const who of ["s1", "p1", "tA", "adminA"]) { const c = ok(await call("GET", "/students/s1/progress-report", who), "report").courses.find((x) => x.courseId === "cA"); out[`progress report for ${who}`] = [c.gradePercent, c.letterGrade]; }
  const s = ok(await call("POST", "/transcripts/shares", "adminA", { studentId: "s1", expiresInDays: 1 }), "share", 201);
  const v = ok(await call("POST", "/transcripts/verify", null, { code: s.code }, nextIp()), "verify").courses.find((c) => c.title === "Biology");
  out["shared transcript"] = v ? [v.finalPercent, v.letterGrade] : [null];
  const dig = ok(await call("POST", "/parent-digest/preview", "adminA", { studentId: "s1" }), "digest");
  const line = (dig.digest?.children ?? dig.children ?? []).flatMap((c) => c.courses ?? []).find((c) => c.courseId === "cA");
  if (line) out.digest = [line.gradePercent, line.letterGrade];
  const now = JSON.parse(one(`select sq_course_grades_now('${u("cA")}', '${u("s1")}')`));
  out["copy for the teacher when they leave"] = [now.average];
  one(`begin; select archive_course_grades(array['${u("cA")}']::uuid[], 'course_delete'); commit`);
  const kept = one(`select json_build_array(final_percent, letter_grade) from archived_course_grades where student_id = '${u("s1")}' and course_id_snapshot = '${u("cA")}'`);
  out["copy kept when the course is deleted"] = kept ? JSON.parse(kept) : [null];
  return out;
}
const differ = (got) => {
  const [want] = got.gradebook;
  return Object.entries(got).filter(([, [p, l]]) => p !== want || (l !== undefined && l !== letterOf(want))).map(([k, v]) => `${k}: ${v.join(" ")}`);
};

await check("one figure: twenty-four different courses, the same percent and letter on every page, letter and kept copy", async () => {
  const wrong = [];
  for (let seed = 1; seed <= 24; seed++) {
    ctx.seed(); course(seed);
    const got = await shown(), d = differ(got);
    if (d.length) wrong.push(`course ${seed}, gradebook ${got.gradebook[0]}: ${d.join("; ")}`);
  }
  expect(!wrong.length, `${wrong.length} differ:\n    ${wrong.join("\n    ")}`);
});

await check("one figure: a grade that rounds up to 90, 80, 70 or 60 has that letter everywhere", async () => {
  for (const [g, percent, letter] of [[89.96, 90, "A"], [79.95, 80, "B"], [69.96, 70, "C"], [59.97, 60, "D"], [89.94, 89.9, "B"]]) {
    ctx.seed();
    sql(`insert into assignments (id, course_id, title, is_published, points_possible) values ('${id(1)}', '${u("cA")}', 'Exam', true, 100);
         insert into submissions (id, assignment_id, student_id, status, grade, submitted_at, graded_at) values ('${id(101)}', '${id(1)}', '${u("s1")}', 'graded', ${g}, now(), now());
         insert into transcripts (student_id, school_id, course_id, assignment_id, submission_id, grade, graded_at) values ('${u("s1")}', '${u("sA")}', '${u("cA")}', '${id(1)}', '${id(101)}', '${g}', now())`);
    const got = await shown();
    expect(got.gradebook[0] === percent && letterOf(percent) === letter && !differ(got).length, `${g}: gradebook ${got.gradebook[0]}; ${differ(got).join("; ")}`);
  }
});

// ── what is said when the database doesn't answer ───────────────────────────
const work = (n, { due = "now() - interval '3 days'", points = 100, extra = "" } = {}) => sql(`insert into assignments (id, course_id, title, is_published, points_possible, due_date${extra ? ", late_penalty_per_day, late_penalty_max" : ""}) values ('${id(n)}', '${u("cA")}', 'Work ${n}', true, ${points}, ${due}${extra})`);
const handed = (n, who = "s1", grade = null, at = "now() - interval '4 days'") => sql(`insert into submissions (id, assignment_id, student_id, status, grade, submitted_at, graded_at) values ('${id(100 + n)}', '${id(n)}', '${u(who)}', '${grade === null ? "submitted" : "graded"}', ${grade}, ${at}, ${grade === null ? "null" : "now()"})`);
const until = async (fn, what, ms = 8000) => { for (let t = 0; t < ms; t += 50) { if (fn()) return; await settle(50); } throw new Error(`timed out: ${what}`); };
async function digest() {
  sql(`delete from digest_runs; update school_digest_settings set last_manual_send_at = null; delete from notifications where type = 'digest'`);
  emails.length = 0;
  ok(await call("POST", "/parent-digest/send-now", "adminA", {}), "send now", 202);
  await until(() => one("select count(*) from digest_runs where status in ('completed', 'failed')") === "1", "the run ends");
  await settle(150);
  return { status: one("select status from digest_runs"), mail: emails.filter((m) => m.to === "p1@x.test").map((m) => m.html ?? m.text ?? ""), bell: one(`select coalesce(string_agg(body, ' '), '') from notifications where type = 'digest' and user_id = '${u("p1")}'`) };
}
const digestOn = async () => { sql(`update profiles set locale = 'en' where id = '${u("p1")}'`); ok(await call("PUT", "/parent-digest/settings", "adminA", { enabled: false, frequency: "manual", audience: "all" }), "settings"); };

await check("digest: a read that fails for good sends nobody anything; one that fails once is read again, and the digest says what it would have", async () => {
  await digestOn();
  work(1); work(2); handed(1, "s1", 90); handed(2, "s1", 80);
  sql(`insert into attendance (course_id, student_id, session_date, status) values ('${u("cA")}', '${u("s1")}', current_date - 1, 'present')`);
  const good = await digest();
  expect(good.status === "completed" && good.mail.length === 1 && good.bell.includes("85") && good.bell.includes("0 missing"), JSON.stringify([good.status, good.mail.length, good.bell]));
  const wrong = [];
  for (const table of ["submissions", "assignments", "quizzes", "attendance", "course_enrollments", "courses", "assignment_extensions", "announcements", "schools", "school_risk_settings"]) {
    for (const once of [false, true]) {
      let n = 0;
      gw.failRest = (m, p) => m === "GET" && new RegExp(`/${table}\\?`).test(p) && one("select count(*) from digest_runs") === "1" && (once ? n++ === 0 : ++n > 0);
      const d = await digest().finally(() => { gw.failRest = null; });
      if (!n) wrong.push(`${table}: never read`);
      else if (once ? d.status !== "completed" || d.bell !== good.bell : d.status !== "failed" || d.mail.length || d.bell) wrong.push(`${table} failing ${once ? "once" : "for good"}: ${d.status}, ${d.mail.length} e-mail(s), "${d.bell}"`);
    }
  }
  expect(!wrong.length, wrong.join("\n    "));
});

await check("digest settings: a page saved while the settings couldn't be read doesn't put them back to the start", async () => {
  await digestOn();
  ok(await call("PUT", "/parent-digest/settings", "adminA", { message: "See you on Friday" }), "a message");
  ctx.allow500();
  gw.failRest = (m, p) => m === "GET" && /school_digest_settings/.test(p);
  const r = await call("PUT", "/parent-digest/settings", "adminA", { weekday: 2 }).finally(() => { gw.failRest = null; });
  expect(r.status >= 500 && one(`select message from school_digest_settings`) === "See you on Friday", `${show(r)}; message now "${one("select message from school_digest_settings")}"`);
});

await check("digest: twelve missing, eight late and seven to come are said as twelve, eight and seven, not five each", async () => {
  await digestOn();
  for (let n = 1; n <= 12; n++) work(n);
  for (let n = 21; n <= 28; n++) { work(n); handed(n, "s1", null, "now() - interval '1 day'"); }
  for (let n = 41; n <= 47; n++) work(n, { due: "now() + interval '3 days'" });
  const d = await digest();
  expect(/\b12 missing/.test(d.bell) && /\b7 due/.test(d.bell), `the bell: ${d.bell}`);
  expect(d.mail[0].includes("Missing (12)") && d.mail[0].includes("Handed in late (8)"), `the e-mail: ${d.mail[0].match(/(Missing|Handed in late) \(\d+\)/g)}`);
});

await check("extension: marking, handing in and the teacher's list never take an extension that can't be read for none", async () => {
  work(1, { extra: ", 10, 50" });
  handed(1, "s1", null, "now() - interval '1 day'");
  sql(`insert into assignment_extensions (assignment_id, student_id, extended_due_at, waive_penalty) values ('${id(1)}', '${u("s1")}', now() + interval '1 day', false)`);
  sql(`insert into assignments (id, course_id, title, is_published, points_possible, due_date, allow_late_submissions) values ('${id(2)}', '${u("cA")}', 'Strict', true, 10, now() - interval '1 day', false);
       insert into assignment_extensions (assignment_id, student_id, extended_due_at) values ('${id(2)}', '${u("s1")}', now() + interval '1 day')`);
  ctx.allow500();
  const mark = () => call("PATCH", `/submissions/${id(101)}/grade`, "tA", { grade: 80 });
  const handIn = () => call("POST", `/assignments/${id(2)}/submissions`, "s1", { content: "Here it is" });
  gw.failRest = (m, p) => /assignment_extensions/.test(p);
  const [a, b] = [await mark(), await handIn()];
  gw.failRest = null;
  expect(a.status >= 500 && one(`select coalesce(grade::text, 'none') from submissions where id='${id(101)}'`) === "none", `marked down: ${show(a)}`);
  expect(b.status >= 500, `handing in: ${show(b)}`);
  ok(await mark(), "mark"); ok(await handIn(), "hand in");
  expect(Number(one(`select grade from submissions where id='${id(101)}'`)) === 80, "80 with the extension");
});

await check("extension: when the mark can't follow it, that is said, and doing it again puts it right on the transcript too", async () => {
  work(1, { extra: ", 10, 50" });
  handed(1, "s1", null, "now() - interval '1 day'");
  ok(await call("PATCH", `/submissions/${id(101)}/grade`, "tA", { grade: 100 }), "mark");
  const now = () => one(`select s.grade || '/' || t.grade from submissions s join transcripts t on t.submission_id = s.id where s.id='${id(101)}'`);
  expect(now() === "70/70", now());
  ctx.allow500();
  const put = () => call("PUT", `/assignments/${id(1)}/extensions/${u("s1")}`, "tA", { extendedDueAt: new Date(Date.now() + 86400000).toISOString() });
  for (const [what, fails] of [["the work", (m, p) => m === "GET" && /submissions\?/.test(p)], ["its mark", (m, p) => m === "PATCH" && /submissions\?/.test(p)], ["the transcript", (m, p) => m === "PATCH" && /transcripts/.test(p)]]) {
    gw.failRest = fails;
    const r = await put().finally(() => { gw.failRest = null; });
    expect(r.status === 500, `${what}: answered ${show(r)}, mark ${now()}`);
  }
  ok(await put(), "again");
  expect(Number(now().split("/")[0]) === 100 && Number(now().split("/")[1]) === 100, now());
});

// ── written answers ─────────────────────────────────────────────────────────
await check("quiz with written answers: parents aren't told a score before the teacher has marked them; an empty box isn't a mark of 0", async () => {
  sql(`insert into quizzes (id, course_id, title, is_published, release_scores_immediately) values ('${id(300)}', '${u("cA")}', 'Essays', true, true);
       insert into quiz_questions (id, quiz_id, question_text, question_type, points) values ('${id(301)}', '${id(300)}', 'Why?', 'essay', 10);
       update profiles set locale = 'en' where id = '${u("p1")}'`);
  const start = ok(await call("POST", `/quizzes/${id(300)}/attempts`, "s1", {}), "start", 201), aid = start.id ?? start.attempt?.id;
  ok(await call("PUT", `/quizzes/${id(300)}/attempts/${aid}`, "s1", { answers: { [id(301)]: "Because" }, submit: true }), "hand in");
  const told = () => one(`select coalesce(string_agg(body, ' | '), '') from notifications where user_id = '${u("p1")}'`);
  await until(() => told() !== "", "the parent is told");
  expect(!/0 ?%|0 \/ 10/.test(told()), `the parent is told: ${told()}`);
  for (const empty of ["", " ", null, true, [], false]) {
    const r = await call("PATCH", `/quizzes/${id(300)}/attempts/${aid}/grade`, "tA", { scores: { [id(301)]: empty } });
    expect(r.status === 400 && one(`select status from quiz_attempts where id='${aid}'`) === "submitted", `${JSON.stringify(empty)}: ${show(r)}`);
  }
  ok(await call("PATCH", `/quizzes/${id(300)}/attempts/${aid}/grade`, "tA", { scores: { [id(301)]: "7" } }), "7");
  expect(Number(one(`select earned_points from quiz_attempts where id='${aid}'`)) === 7, "7 points");
});

// ── more than one page of rows ──────────────────────────────────────────────
await check("long lists: three thousand rows made at the same moment are each read once, on every page of the read", async () => {
  sql(`insert into tuition_payments (school_id, student_id, amount_cents, payment_method, created_at) select '${u("sA")}', '${u("s1")}', g, 'full', now() - (g % 3) * interval '1 day' from generate_series(1, 3000) g;
       insert into announcements (school_id, title, created_at) select '${u("sA")}', 'News ' || g, now() - (g % 2) * interval '1 day' from generate_series(1, 2500) g`);
  for (const [path, who, want] of [["/tuition-payments", "adminA", 3000], ["/tuition-payments/me", "s1", 3000], ["/announcements", "tA", 2500]]) {
    const rows = ok(await call("GET", path, who), path), ids = new Set(rows.map((r) => r.id));
    expect(rows.length === want && ids.size === want, `${path}: ${rows.length} rows, ${ids.size} different ones of ${want}`);
    const at = rows.map((r) => String(r.createdAt ?? r.created_at));
    expect(at.every((x, i) => !i || at[i - 1] >= x), `${path}: no longer newest first`);
  }
});

process.exit(ctx.finish() ? 1 : 0);
