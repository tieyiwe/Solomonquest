// Grades suite: one student, one course, one figure. Every page, letter,
// export and kept copy that shows a course grade is asked for the same student
// and compared, for ordinary and for awkward courses; then what they say when
// the database can't be read, when there is more than one page of rows, and
// when there is more to tell than fits.
//
//   node suites/grades/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { gw } from "../../gateway.mjs";
import { alias, tokenFor } from "../../harness.mjs";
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

/** A handed-in attempt stored as "submitted": with an essay nobody has marked (waiting), or from before 2026-12-13, when all were stored so. */
const attemptSql = (quiz, who, earned, total, { waiting = true, at = "now()" } = {}) =>
  `insert into quiz_attempts (quiz_id, student_id, status, score, earned_points, total_points, submitted_at, graded_answers) values ('${quiz}', '${u(who)}', 'submitted', ${(earned / total) * 100}, ${earned}, ${total}, ${at}, '${JSON.stringify([{ question_id: "a", score: earned, is_correct: true, ...(waiting ? { manual: false } : {}) }, ...(waiting ? [{ question_id: "b", score: null, is_correct: null, manual: true }] : [])])}')`;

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
    // Sometimes the newest one waits for a teacher's mark (in no average); one stored before that was told apart doesn't.
    if (r() > 0.6) out.push(attemptSql(id(200 + i), "s1", 2, 10, { waiting: r() > 0.3, at: "now() - interval '10 minutes'" }));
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
  one(`begin; delete from archived_course_grades; select archive_course_grades(array['${u("cA")}']::uuid[], 'course_delete'); commit`);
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
const handed = (n, who = "s1", grade = null, at = "now() - interval '4 days'") => sql(`insert into submissions (id, assignment_id, student_id, status, grade, submitted_at, graded_at) values ('${id(100 + n)}', '${id(n)}', '${u(who)}', '${grade === null ? "submitted" : "graded"}', ${grade}, ${at}, ${grade === null ? "null" : "now()"});
  update submissions s set submitted_late = s.submitted_at > a.due_date, minutes_late = ceil(extract(epoch from s.submitted_at - a.due_date) / 60) from assignments a where a.id = s.assignment_id and s.id = '${id(100 + n)}' and s.submitted_at > a.due_date`); // as handing in writes it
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

await check("extension: more time for the whole class is more time for the one with an extension too, everywhere", async () => {
  // Sam was given two more days; then the teacher moves the whole class's deadline a week later.
  const start = Date.now(), at = (d) => new Date(Math.floor((start + d * 86400000) / 60000) * 60000).toISOString(), same = (a, b) => Date.parse(a) === Date.parse(b);
  work(1, { due: "now() + interval '1 day'", extra: ", 10, 50" });
  ok(await call("PUT", `/assignments/${id(1)}/extensions/${u("s1")}`, "tA", { extendedDueAt: at(2) }), "extension");
  ok(await call("PATCH", `/assignments/${id(1)}`, "tA", { due_date: at(7) }), "the class's new deadline");
  const mine = async () => ok(await call("GET", "/courses/cA/assignments", "s1"), "list").find((a) => a.id === id(1));
  expect(same((await mine()).dueDate, at(7)), `Sam's page says due ${(await mine()).dueDate}, the class has until ${at(7)}`);
  const cal = ok(await call("GET", `/calendar?start=${at(0)}&end=${at(30)}`, "s1"), "calendar");
  const days = (cal.events ?? cal).filter((e) => e.id === id(1) && e.type === "assignment_due").map((e) => e.date);
  expect(days.length === 1 && same(days[0], at(7)), `Sam's calendar: ${days}`);
  // His own two days are over, the class's week isn't: he is neither refused, late nor marked down.
  sql(`update assignment_extensions set extended_due_at = now() - interval '1 day'; update assignments set allow_late_submissions = false where id = '${id(1)}'`);
  const sent = await call("POST", `/assignments/${id(1)}/submissions`, "s1", { content: "my work" });
  expect(sent.status < 300, `Sam is refused while the class may still hand in: ${show(sent)}`);
  const row = one(`select id || '|' || submitted_late from submissions where assignment_id = '${id(1)}'`).split("|");
  expect(row[1] === "false", "his work is marked late");
  ok(await call("PATCH", `/submissions/${row[0]}/grade`, "tA", { grade: 100 }), "mark");
  expect(Number(one(`select grade from submissions where id = '${row[0]}'`)) === 100, `marked down to ${one(`select grade from submissions where id = '${row[0]}'`)}`);
  // An extension later than the class's deadline still counts.
  ok(await call("PUT", `/assignments/${id(1)}/extensions/${u("s1")}`, "tA", { extendedDueAt: at(9) }), "a longer one");
  expect(same((await mine()).dueDate, at(9)), "the longer extension is lost");
});

await check("extension: no deadline for the class is no deadline to have missed for the one who was given more time", async () => {
  // Sam got two more days; then the teacher took the deadline off for everybody (or there never was one).
  work(1, { due: "null", extra: ", 10, 50" });
  sql(`update assignments set allow_late_submissions = false where id = '${id(1)}';
       insert into assignment_extensions (assignment_id, student_id, extended_due_at) values ('${id(1)}', '${u("s1")}', now() + interval '1 day')`);
  const mine = async () => ok(await call("GET", "/courses/cA/assignments", "s1"), "list").find((a) => a.id === id(1));
  expect((await mine()).dueDate, "the date he was given is not shown while it is ahead");
  sql(`update assignment_extensions set extended_due_at = now() - interval '3 days' where assignment_id = '${id(1)}'`);
  const got = [];
  if ((await mine()).dueDate) got.push(`his page says it was due ${(await mine()).dueDate}`);
  await digestOn();
  const d = await digest();
  if (!/\b0 missing/.test(d.bell)) got.push(`his parent is told: ${d.bell}`);
  const sent = await call("POST", `/assignments/${id(1)}/submissions`, "s1", { content: "my work" });
  if (sent.status >= 300) got.push(`refused: ${show(sent)}`);
  sql(`update assignments set allow_late_submissions = true where id = '${id(1)}'`);
  if (sent.status >= 300) ok(await call("POST", `/assignments/${id(1)}/submissions`, "s1", { content: "my work" }), "hand in");
  const sub = one(`select id from submissions where assignment_id = '${id(1)}'`);
  ok(await call("PATCH", `/submissions/${sub}/grade`, "tA", { grade: 100 }), "mark");
  const row = one(`select grade || '|' || submitted_late from submissions where id = '${sub}'`).split("|");
  if (Number(row[0]) !== 100 || row[1] !== "false") got.push(`marked down to ${row[0]}, late: ${row[1]}`);
  expect(!got.length, got.join(" | "));
});

await check("digest: what is coming up says each child's own deadline, extensions included", async () => {
  await digestOn();
  work(1, { due: "now() + interval '2 days'" }); work(2, { due: "now() - interval '1 day'" }); work(3, { due: "now() + interval '3 days'" });
  // Work 1 is due next month for Sam, Work 2 (over for the class) in four days.
  sql(`insert into assignment_extensions (assignment_id, student_id, extended_due_at) values ('${id(1)}', '${u("s1")}', now() + interval '30 days'), ('${id(2)}', '${u("s1")}', now() + interval '4 days')`);
  const d = await digest();
  const part = d.mail[0].slice(d.mail[0].lastIndexOf("Coming up") >= 0 ? d.mail[0].lastIndexOf("Coming up") : 0);
  expect(/\b2 due/.test(d.bell) && /\b0 missing/.test(d.bell), `the bell: ${d.bell}`);
  expect(!d.mail[0].includes("Work 1") && d.mail[0].includes("Work 2") && d.mail[0].includes("Work 3"), `the e-mail lists: ${part.match(/Work \d/g)}`);
});

await check("points: an assignment can't become worth less than a mark already given on it; one with a rubric stays worth its rubric", async () => {
  work(1); handed(1);
  ok(await call("PATCH", `/submissions/${id(101)}/grade`, "tA", { grade: 90 }), "mark");
  const change = (b, n = 1) => call("PATCH", `/assignments/${id(n)}`, "tA", b);
  const average = async () => ok(await call("GET", "/gradebook?course_id=cA", "tA"), "gradebook").students.find((x) => x.student_id === "s1").course_average;
  const low = await change({ points: 50 });
  expect(low.status === 409 && low.json.code === "points_below_grades" && low.json.error.includes("90"), `90 marked, now out of 50: ${show(low)}; the average is ${await average()}`);
  const rub = await change({ rubric: [{ id: "a", name: "Ideas", maxPoints: 40 }] });
  expect(rub.status === 409, `a smaller rubric: ${show(rub)}`);
  expect((await average()) === 90, `average ${await average()}`);
  ok(await change({ points: 90 }), "exactly the mark"); ok(await change({ points: 200 }), "more"); ok(await change({ points: 0 }), "not counted any more"); ok(await change({ points: 100, title: "Work one" }), "back");
  // A rubric: 5 + 5. A page that sends points alone doesn't change what it is worth.
  work(2); ok(await change({ rubric: [{ id: "a", name: "Ideas", maxPoints: 5 }, { id: "b", name: "Style", maxPoints: 5 }] }, 2), "rubric");
  ok(await change({ points: 100 }, 2), "points alone");
  expect(one(`select points_possible from assignments where id = '${id(2)}'`) === "10", `worth ${one(`select points_possible from assignments where id = '${id(2)}'`)}, its rubric 10`);
  ok(await change({ rubric: [{ id: "a", name: "Ideas", maxPoints: 2.5 }, { id: "b", name: "Style", maxPoints: 2.5 }] }, 2), "halves that make a whole");
  for (const maxPoints of [2.25, 20000]) { const r = await change({ rubric: [{ id: "a", name: "Ideas", maxPoints }] }, 2); expect(r.status === 400 && /^Points must be a whole number/.test(r.json.error), `a rubric of ${maxPoints}: ${show(r)}`); }
});

await check("video: a hundred reports in a row are not a video watched; real minutes are", async () => {
  sql(`insert into assignments (id, course_id, title, is_published, points_possible, assignment_type, video_url, require_full_watch, video_duration_seconds) values ('${id(1)}', '${u("cA")}', 'Film', true, 100, 'video', 'https://youtu.be/x', true, 300)`);
  const report = (s) => call("POST", `/assignments/${id(1)}/watch-progress`, "s1", { watchedSeconds: s, durationSeconds: 300 });
  const t0 = Date.now(); let last;
  for (let i = 0; i < 80; i++) { last = await report(300); if (last.status !== 200) break; }
  const real = (Date.now() - t0) / 1000, seen = Number(one(`select max_watched_seconds from video_watch_progress`));
  expect(seen <= 15 + real * 1.7 + 1, `${Math.round(seen)} s of video "watched" in ${Math.round(real)} s: ${show(last)}`);
  expect(one(`select count(*) from submissions`) === "0", "and it was handed in and marked by itself");
  // The honest player: a report every 12 seconds, a little ahead of the clock.
  sql(`update video_watch_progress set max_watched_seconds = 100, updated_at = now() - interval '12 seconds'`);
  ok(await report(118), "an honest report");
  expect(Number(one(`select max_watched_seconds from video_watch_progress`)) === 118, "an honest report was cut");
});

await check("waiting for marking: such a quiz is in no average, wherever one is worked out, and is said to be waiting; marked, it counts", async () => {
  await digestOn();
  work(1); handed(1, "s1", 90);
  sql(`insert into transcripts (student_id, school_id, course_id, assignment_id, submission_id, grade, graded_at) values ('${u("s1")}', '${u("sA")}', '${u("cA")}', '${id(1)}', '${id(101)}', '90', now());
       insert into quizzes (id, course_id, title, is_published, release_scores_immediately) values ('${id(320)}', '${u("cA")}', 'Essay quiz', true, true), ('${id(321)}', '${u("cB")}', 'Only quiz', true, true);
       insert into quiz_questions (id, quiz_id, question_text, question_type, points, correct_answer) values ('${id(322)}', '${id(320)}', 'Is it?', 'true_false', 50, '"true"'), ('${id(323)}', '${id(320)}', 'Why?', 'essay', 50, null);
       insert into quiz_attempts (quiz_id, student_id, status, score, earned_points, total_points, submitted_at) values ('${id(320)}', '${u("s1")}', 'graded', 100, 100, 100, now() - interval '1 day');
       ${attemptSql(id(321), "sB1", 3, 10)}`);
  const report = async (who) => ok(await call("GET", "/students/s1/progress-report", who), "report").courses.find((x) => x.courseId === "cA").quizzesWaiting;
  const waits = async () => {
    const book = ok(await call("GET", "/gradebook?course_id=cA", "tA"), "gradebook").students;
    const s = ok(await call("POST", "/transcripts/shares", "adminA", { studentId: "s1", expiresInDays: 1 }), "share", 201);
    return {
      gradebook: book.find((x) => x.student_id === "s1").quizzes_waiting, "somebody else": 1 - book.find((x) => x.student_id === "s2").quizzes_waiting,
      "own transcript": ok(await call("GET", "/transcript/s1", "s1"), "transcript").courses.find((x) => x.id === "cA").quizzesWaiting,
      "shared transcript": ok(await call("POST", "/transcripts/verify", null, { code: s.code }, nextIp()), "verify").courses.find((c) => c.title === "Biology").quizzesWaiting,
      "own report": await report("s1"), "the parent's report": await report("p1"), "own overview": ok(await call("GET", "/dashboard/student/stats", "s1"), "overview").quizzesWaiting,
      "the quiz list": Number(ok(await call("GET", "/quizzes?course_id=cA", "s1"), "list").find((x) => x.id === id(320)).waiting_for_marks),
    };
  };
  expect((await shown()).gradebook[0] === 95, "90 of 100 and 100 of 100");
  // Taken again, half of it essays: the older attempt doesn't stand in for it.
  const start = ok(await call("POST", `/quizzes/${id(320)}/attempts`, "s1", {}), "start", 201), aid = start.id ?? start.attempt?.id;
  ok(await call("PUT", `/quizzes/${id(320)}/attempts/${aid}`, "s1", { answers: { [id(322)]: "true", [id(323)]: "Because" } }), "hand in");
  const got = await shown(), w = await waits();
  expect(got.gradebook[0] === 90 && !differ(got).length, `gradebook ${got.gradebook[0]}; ${differ(got).join("; ")}`);
  expect(Object.values(w).every((n) => n === 1), `said to be waiting: ${JSON.stringify(w)}`);
  expect(ok(await call("GET", "/dashboard/student/stats", "s1"), "overview").averageGrade === 90, "the student's own overview");
  const a = ok(await call("GET", `/quizzes/${id(320)}/analytics`, "tA"), "analytics");
  expect(a.attempt_count === 2 && a.waiting_for_marks === 1 && Number(a.average_score) === 100, `the quiz's own average: ${JSON.stringify([a.attempt_count, a.waiting_for_marks, a.average_score])}`);
  const d = await digest();
  expect(/90/.test(d.bell) && /1 quiz waiting for marking/.test(d.bell) && /1 quiz waiting for marking/.test(d.mail[0]), `the digest: ${d.bell}`);
  const copy = JSON.parse(one(`select sq_course_grades_now('${u("cA")}', '${u("s1")}')`)).quizzes[0];
  expect(copy.waiting === true && copy.grade === null, `the copy when they leave: ${JSON.stringify(copy)}`);
  // A course with nothing else: on the transcripts, without a grade; in the other school too.
  const b = ok(await call("GET", "/transcript/sB1", "sB1"), "Beta's transcript");
  expect(b.courses.length === 1 && b.courses[0].courseAverage === null && b.courses[0].quizzesWaiting === 1 && b.gpa === null, `only a waiting quiz: ${JSON.stringify(b.courses)} GPA ${b.gpa}`);
  // It can't be read which ones wait: no average is made up from what could be.
  ctx.allow500();
  gw.failRest = (m, p) => /quiz_attempts.*graded_answers=cs/.test(decodeURIComponent(p));
  const blind = []; for (const [p, who] of [["/gradebook?course_id=cA", "tA"], ["/transcript/s1", "s1"], ["/students/s1/progress-report", "p1"]]) blind.push((await call("GET", p, who)).status);
  gw.failRest = null;
  expect(blind.every((x) => x >= 500), `not known which wait: ${blind}`);
  // Marked: it counts, everywhere, and nothing waits.
  ok(await call("PATCH", `/quizzes/${id(320)}/attempts/${aid}/grade`, "tA", { scores: { [id(323)]: 20 } }), "mark");
  const after = await shown(), none = await waits();
  expect(after.gradebook[0] === 80 && !differ(after).length, `marked 70 of 100: gradebook ${after.gradebook[0]}; ${differ(after).join("; ")}`);
  delete none["somebody else"];
  expect(Object.values(none).every((n) => n === 0), `still waiting: ${JSON.stringify(none)}`);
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

await check("quiz with written answers: marked out of the questions that were handed in, whatever was added or taken out since", async () => {
  sql(`insert into quizzes (id, course_id, title, is_published, release_scores_immediately) values ('${id(310)}', '${u("cA")}', 'Mixed', true, true);
       insert into quiz_questions (id, quiz_id, question_text, question_type, points, correct_answer) values ('${id(311)}', '${id(310)}', 'Is it?', 'true_false', 6, '"true"'), ('${id(312)}', '${id(310)}', 'Why?', 'essay', 4, null)`);
  const handIn = async (who) => { const s = ok(await call("POST", `/quizzes/${id(310)}/attempts`, who, {}), "start", 201), a = s.id ?? s.attempt?.id; ok(await call("PUT", `/quizzes/${id(310)}/attempts/${a}`, who, { answers: { [id(311)]: "true", [id(312)]: "Because" }, submit: true }), "hand in"); return a; };
  const one1 = await handIn("s1"), two = await handIn("s2");
  const mark = async (a, n) => { const r = await call("PATCH", `/quizzes/${id(310)}/attempts/${a}/grade`, "tA", { scores: { [id(312)]: n } }); return `${r.status} ${r.json?.earned_points}/${r.json?.total_points} ${r.json?.score} ${r.json?.status}`; };
  sql(`insert into quiz_questions (id, quiz_id, question_text, question_type, points, correct_answer) values ('${id(313)}', '${id(310)}', 'New?', 'true_false', 10, '"true"')`);
  expect((await mark(one1, 4)) === "200 10/10 100 graded", `a question added since: ${await mark(one1, 4)}`);
  ok(await call("DELETE", `/quizzes/${id(310)}/questions/${id(311)}`, "tA"), "taken out", 204);
  expect((await mark(two, 2)) === "200 8/10 80 graded", `a question taken out since: ${await mark(two, 2)}`);
  ok(await call("DELETE", `/quizzes/${id(310)}/questions/${id(312)}`, "tA"), "the written one taken out", 204);
  expect((await mark(two, 3)) === "200 9/10 90 graded", `the written question itself taken out: ${await mark(two, 3)}`);
});

await check("downloads: every file opens in Excel with its accents (the mark at the start is there)", async () => {
  sql(`update profiles set first_name = 'Zoé', last_name = 'Núñez' where id = '${u("s1")}'`);
  const bytes = async (path) => { const r = await fetch(`${ctx.base}${path}`, { headers: { authorization: `Bearer ${tokenFor("adminA")}` } }); return [r.status, Buffer.from(await r.arrayBuffer())]; };
  const wrong = [];
  for (const path of ["/accounting/export/payments", "/accounting/export/balances", "/accounting/export/expenses", "/accounting/export/zelle", "/prior-grades/export", "/courses/cA/attendance/export.csv"]) {
    const [status, b] = await bytes(path.replace("cA", u("cA")));
    if (status !== 200 || b.subarray(0, 3).toString("hex") !== "efbbbf") wrong.push(`${path}: ${status} ${b.subarray(0, 12)}`);
  }
  expect(!wrong.length, wrong.join("\n    "));
});

// ── more than one page of rows ──────────────────────────────────────────────
await check("long lists: three thousand rows made at the same moment are each read once, on every page of the read", async () => {
  sql(`insert into tuition_payments (school_id, student_id, amount_cents, payment_method, created_at) select '${u("sA")}', '${u("s1")}', g, 'full', now() - (g % 3) * interval '1 day' from generate_series(1, 3000) g;
       insert into announcements (school_id, title, created_at) select '${u("sA")}', 'News ' || g, now() - (g % 2) * interval '1 day' from generate_series(1, 2500) g`);
  // An import writes its rows in one go; the export puts them back in a file, all of them.
  sql(`insert into prior_course_grades (school_id, student_id, student_key, course_title, term_name, final_percent, source) select '${u("sA")}', '${u("s1")}', '${u("s1")}', 'Old course ' || g, 'Fall', 80, 'import' from generate_series(1, 2500) g; update prior_course_grades set note = 'x' where course_title like '%7'`);
  const lines = (await call("GET", "/prior-grades/export", "adminA")).text.trim().split("\r\n").slice(1);
  expect(lines.length === 2500 && new Set(lines).size === 2500, `the export of past grades: ${lines.length} rows, ${new Set(lines).size} different ones of 2500`);
  for (const [path, who, want] of [["/tuition-payments", "adminA", 3000], ["/tuition-payments/me", "s1", 3000], ["/announcements", "tA", 2500]]) {
    const rows = ok(await call("GET", path, who), path), ids = new Set(rows.map((r) => r.id));
    expect(rows.length === want && ids.size === want, `${path}: ${rows.length} rows, ${ids.size} different ones of ${want}`);
    const at = rows.map((r) => String(r.createdAt ?? r.created_at));
    expect(at.every((x, i) => !i || at[i - 1] >= x), `${path}: no longer newest first`);
  }
});

// ── a page kept for a minute ────────────────────────────────────────────────
await check("kept figures: a list worked out while a read failed isn't shown to the next one who opens the page", async () => {
  sql(`insert into certificate_settings (school_id, enabled, configured_at, issue_mode, pass_percent) values ('${u("sA")}', true, now(), 'approval', 60);
       insert into platform_audit_log (action, performed_by, created_at) select 'login', id, now() from profiles`);
  work(1); handed(1, "s1", 90); ctx.allow500();
  const pages = { "/certificates/pending": (j) => j.pending.length, "/at-risk": (j) => `${j.totalStudents} students, ${j.students.map((x) => [x.name, x.averageGrade, x.flags.length]).join("; ")}` };
  const wrong = [];
  for (const [path, figure] of Object.entries(pages)) {
    const clear = async () => ok(await call("PUT", "/certificates/settings", "adminA", { enabled: true, issueMode: "approval", passPercent: 60, title: "Certificate", bodyTemplate: "Well done", accentColor: "#112233", signatories: [] }), "a write clears what is kept");
    await clear();
    const first = await call("GET", path, "adminA");
    if (first.status !== 200) { wrong.push(`${path}: ${show(first)}`); continue; }
    const right = figure(first.json);
    for (const table of ["courses", "submissions", "profiles", "quiz_attempts", "course_enrollments", "certificate_settings"]) {
      await clear();
      gw.failRest = (m, p) => m === "GET" && new RegExp(`/${table}\\?`).test(p) && (table !== "profiles" || /first_name/.test(p));
      const [a, b] = await Promise.all([call("GET", path, "adminA"), call("GET", path, "adminA")]).finally(() => { gw.failRest = null; });
      const c = await call("GET", path, "adminA");
      for (const [who, r] of [["one of two at once", a], ["the other", b], ["the next", c]]) if (r.status === 200 && figure(r.json) !== right) wrong.push(`${path}, ${table} unreadable: ${who} is shown ${String(figure(r.json)).slice(0, 80)}, not ${String(right).slice(0, 80)}`);
      if (c.status !== 200) wrong.push(`${path} after ${table}: ${show(c)}`);
    }
  }
  expect(!wrong.length, wrong.join("\n    "));
});

await check("transcript: the overall grade and GPA are those of the courses it lists, not of one in Deleted programs; restored, it counts again", async () => {
  sql(`insert into programs (id, school_id, name, is_active) values ('${id(600)}', '${u("sA")}', 'Nursing', true);
       insert into courses (id, school_id, teacher_id, title, is_published, program_id) values ('${id(601)}', '${u("sA")}', '${u("tA")}', 'Anatomy', true, '${id(600)}'), ('${id(602)}', '${u("sA")}', '${u("tA")}', 'Hygiene', true, '${id(600)}');
       insert into course_enrollments (course_id, student_id, status) values ('${id(601)}', '${u("s1")}', 'active'), ('${id(602)}', '${u("s1")}', 'active');
       insert into quizzes (id, course_id, title, is_published, release_scores_immediately) values ('${id(603)}', '${id(602)}', 'Q', true, true);
       insert into quiz_attempts (quiz_id, student_id, status, score, earned_points, total_points, submitted_at) values ('${id(603)}', '${u("s1")}', 'graded', 40, 4, 10, now())`);
  work(1); handed(1);
  sql(`insert into assignments (id, course_id, title, is_published, points_possible) values ('${id(2)}', '${id(601)}', 'Bones', true, 100)`); handed(2);
  ok(await call("PATCH", `/submissions/${id(101)}/grade`, "tA", { grade: 90 }), "90"); ok(await call("PATCH", `/submissions/${id(102)}/grade`, "tA", { grade: 50 }), "50");
  const seen = async (who) => { const t = ok(await call("GET", "/transcript/s1", who), "transcript"); return `${t.courses.length} course(s), ${t.overallPercent}, GPA ${t.gpa}`; };
  expect((await seen("s1")) === "3 course(s), 60, GPA 1.33", await seen("s1"));
  sql(`update auth.users set encrypted_password = encode(sha256(('pw-' || email)::bytea), 'hex')`);
  const gone = await call("DELETE", `/programs/${id(600)}`, "adminA", { confirmName: "Nursing", password: `pw-${one(`select email from auth.users where id = '${u("adminA")}'`)}` });
  expect(gone.status < 300, show(gone));
  for (const who of ["s1", "adminA"]) expect((await seen(who)) === "1 course(s), 90, GPA 4", `${who}: ${await seen(who)}`);
  const shown = ok(await call("GET", "/parents/children/s1/overview", "p1"), "the parent's page").recentGrades.map((g) => g.courseTitle).join();
  expect(shown === "Biology", `the parent's recent grades: ${shown}`);
  ok(await call("POST", `/programs/${id(600)}/restore`, "adminA", {}), "restore");
  expect((await seen("s1")) === "3 course(s), 60, GPA 1.33", `restored: ${await seen("s1")}`);
});

await check("certificate: none is issued by itself while the course's lessons, assignments or quizzes can't be read; it is once they are done", async () => {
  sql(`insert into certificate_settings (school_id, enabled, configured_at, issue_mode, pass_percent) values ('${u("sA")}', true, now(), 'auto', 60);
       insert into course_modules (id, course_id, title, position, is_published) values ('${id(500)}', '${u("cA")}', 'One', 1, true);
       insert into course_lessons (id, course_id, module_id, title, is_published) values ('${id(501)}', '${u("cA")}', '${id(500)}', 'Read this', true);
       insert into quizzes (id, course_id, title, is_published, release_scores_immediately) values ('${id(502)}', '${u("cA")}', 'Last quiz', true, true);
       insert into course_module_items (course_id, module_id, item_type, lesson_id, quiz_id, position) values ('${u("cA")}', '${id(500)}', 'lesson', '${id(501)}', null, 1), ('${u("cA")}', '${id(500)}', 'quiz', null, '${id(502)}', 2)`);
  work(1); handed(1);
  const certs = () => one(`select count(*) from certificates where student_id = '${u("s1")}'`);
  let mark = 80;
  const grade = async () => { ok(await call("PATCH", `/submissions/${id(101)}/grade`, "tA", { grade: ++mark }), "mark"); await settle(400); };
  // One thing left to do at a time, and that very thing can't be read.
  for (const [table, done] of [["course_lessons", `insert into quiz_attempts (quiz_id, student_id, status, score, earned_points, total_points, submitted_at) values ('${id(502)}', '${u("s1")}', 'graded', 100, 10, 10, now())`],
    ["quizzes", `delete from quiz_attempts; insert into lesson_completions (course_id, lesson_id, student_id) values ('${u("cA")}', '${id(501)}', '${u("s1")}')`]]) {
    sql(done);
    await grade(); expect(certs() === "0", `issued with something left to do (${table})`);
    gw.failRest = (m, p) => m === "GET" && new RegExp(`/${table}\\?.*id=in`).test(p);
    await grade().finally(() => { gw.failRest = null; });
    expect(certs() === "0", `issued while ${table} couldn't be read`);
  }
  sql(`insert into quiz_attempts (quiz_id, student_id, status, score, earned_points, total_points, submitted_at) values ('${id(502)}', '${u("s1")}', 'graded', 100, 10, 10, now())`);
  await grade(); expect(certs() === "1", "none once everything is done");
});

await check("certificate: not issued while a written answer waits for its mark: it would keep a percent that isn't the student's", async () => {
  sql(`insert into certificate_settings (school_id, enabled, configured_at, issue_mode, pass_percent) values ('${u("sA")}', true, now(), 'auto', 60);
       insert into quizzes (id, course_id, title, is_published, release_scores_immediately) values ('${id(300)}', '${u("cA")}', 'Final', true, true);
       insert into quiz_questions (id, quiz_id, question, question_text, type, question_type, points, correct_answer, order_index, created_at) values ('${id(301)}', '${id(300)}', 'True?', 'True?', 'true_false', 'true_false', 50, '"True"', 0, now() - interval '1 day'), ('${id(302)}', '${id(300)}', 'Why?', 'Why?', 'essay', 'essay', 50, null, 1, now() - interval '1 day')`);
  const certs = () => one(`select coalesce(string_agg(final_percent::text, ','), 'none') from certificates where student_id = '${u("s1")}'`);
  const a = ok(await call("POST", `/quizzes/${id(300)}/attempts`, "s1"), "start", 201);
  ok(await call("PUT", `/quizzes/${id(300)}/attempts/${a.id}`, "s1", { answers: { [id(301)]: "True", [id(302)]: "Because" } }), "hand in"); await settle(300);
  work(1); handed(1);
  ok(await call("PATCH", `/submissions/${id(101)}/grade`, "tA", { grade: 100 }), "the last assignment marked"); await settle(400);
  expect(certs() === "none", `issued at ${certs()} % with the essay unread`);
  ok(await call("PATCH", `/quizzes/${id(300)}/attempts/${a.id}/grade`, "tA", { scores: { [id(302)]: 50 } }), "the essay marked"); await settle(400);
  expect(Number(certs()) === 100, `once everything is marked: ${certs()}`);
});

await check("certificate: the admin's approval list leaves out a student whose written answer waits for its mark", async () => {
  sql(`insert into certificate_settings (school_id, enabled, configured_at, issue_mode, pass_percent) values ('${u("sA")}', true, now(), 'approval', 60);
       insert into quizzes (id, course_id, title, is_published, release_scores_immediately) values ('${id(300)}', '${u("cA")}', 'Final', true, true);
       insert into quiz_questions (id, quiz_id, question, question_text, type, question_type, points, correct_answer, order_index, created_at) values ('${id(301)}', '${id(300)}', 'True?', 'True?', 'true_false', 'true_false', 50, '"True"', 0, now() - interval '1 day'), ('${id(302)}', '${id(300)}', 'Why?', 'Why?', 'essay', 'essay', 50, null, 1, now() - interval '1 day')`);
  const a = ok(await call("POST", `/quizzes/${id(300)}/attempts`, "s1"), "start", 201);
  ok(await call("PUT", `/quizzes/${id(300)}/attempts/${a.id}`, "s1", { answers: { [id(301)]: "True", [id(302)]: "Because" } }), "hand in"); await settle(300);
  work(1); handed(1, "s1", 100);
  const listed = async () => {
    ok(await call("PUT", "/certificates/settings", "adminA", { enabled: true, title: "Certificate", bodyTemplate: "For {{studentName}}", issueMode: "approval", passPercent: 60 }), "settings (empties the kept list)");
    return ok(await call("GET", "/certificates/pending", "adminA"), "the approval list").pending.map((p) => `${p.studentId}:${p.finalPercent}`).join();
  };
  const before = await listed();
  expect(before === "", `offered with the essay unread: ${before}`);
  ok(await call("PATCH", `/quizzes/${id(300)}/attempts/${a.id}/grade`, "tA", { scores: { [id(302)]: 50 } }), "the essay marked"); await settle(400);
  const after = await listed();
  expect(after === "s1:100", `once everything is marked: ${after || "nobody"}`);
});

// ── a late penalty after the date or the rule was changed ───────────────────
/** Sam 2 days late, Sue 5 days late, Sid on time: marked 80 under "10% a day, 60% at most", each with his transcript. */
async function late() {
  work(1, { due: "now() - interval '10 days'", extra: ", 10, 60" });
  sql(`insert into course_enrollments (course_id, student_id, status) values ('${u("cA")}', '${u("s2")}', 'active'), ('${u("cA")}', '${u("s3")}', 'active') on conflict do nothing;
    insert into submissions (id, assignment_id, student_id, status, submitted_at, submitted_late, minutes_late) values
      ('${id(101)}', '${id(1)}', '${u("s1")}', 'submitted', now() - interval '8 days 1 hour', true, 2820),
      ('${id(102)}', '${id(1)}', '${u("s2")}', 'submitted', now() - interval '5 days 1 hour', true, 7140),
      ('${id(103)}', '${id(1)}', '${u("s3")}', 'submitted', now() - interval '11 days', false, 0)`);
  for (const n of [101, 102, 103]) ok(await call("PATCH", `/submissions/${id(n)}/grade`, "tA", { grade: 80 }), "mark");
  await settle(150);
}
const penalties = () => one(`select string_agg(concat_ws('/', s.grade::numeric::float, s.late_penalty_percent::float, s.raw_grade::float, t.grade::numeric::float), ' ' order by s.id) from submissions s left join transcripts t on t.submission_id = s.id where s.assignment_id = '${id(1)}'`);
const days = (n) => new Date(Date.now() + n * 86400000).toISOString();
const change = (b, who = "tA", n = 1) => call("PATCH", `/assignments/${id(n)}`, who, b);

await check("late penalty: a later date or a milder rule lowers it, on the mark and the transcript; a stricter one raises nothing; and it is logged", async () => {
  await late();
  const start = "64/20/80/64 40/50/80/40 80/0/80/80";
  expect(penalties() === start, `to start with: ${penalties()}`);
  const wrong = [];
  const step = async (what, body, want, who) => { ok(await change(body, who), what); if (penalties() !== want) wrong.push(`${what}: ${penalties()}, not ${want}`); };
  await step("an earlier date", { due_date: days(-20) }, start);
  await step("20% a day", { due_date: days(-10), late_penalty_per_day: 20, late_penalty_max: 100 }, start);
  await step("a new title", { title: "Essay" }, start);
  await step("two days more (10% a day)", { due_date: days(-8), late_penalty_per_day: 10, late_penalty_max: 60 }, "80/0/80/80 56/30/80/56 80/0/80/80");
  // Late work isn't accepted any more: that forgives nobody who was late, whatever else the form sends.
  const now = penalties();
  await step("no late work from now on", { allow_late_submissions: false, late_penalty_per_day: 0 }, now);
  await step("the page saved again", { allow_late_submissions: false, late_penalty_per_day: 0, due_date: days(-8) }, now);
  await step("at most 15%, by an admin", { allow_late_submissions: true, late_penalty_per_day: 10, late_penalty_max: 15 }, "80/0/80/80 68/15/80/68 80/0/80/80", "adminA");
  await step("no deadline at all", { due_date: null }, "80/0/80/80 80/0/80/80 80/0/80/80");
  expect(!wrong.length, wrong.join("\n    "));
  await settle(200);
  const log = JSON.parse(one(`select coalesce(json_agg(json_build_object('by', performed_by, 'm', metadata) order by created_at), '[]') from platform_audit_log where action = 'late_penalties_lowered'`));
  expect(log.length === 3 && log[0].by === u("tA") && log[1].by === u("adminA") && log.every((l) => l.m.marks?.length >= 1 && l.m.marks.every((m) => m.to < m.from)), `the log: ${JSON.stringify(log)}`);
});

await check("late penalty: marking again, more time for one, and work not marked yet are never the way a stricter rule gets in", async () => {
  await late();
  ok(await change({ due_date: days(-30), late_penalty_per_day: 20, late_penalty_max: 100 }), "stricter");
  ok(await call("PATCH", `/submissions/${id(101)}/grade`, "tA", { grade: 90 }), "marked again");
  ok(await call("PATCH", `/submissions/${id(103)}/grade`, "tA", { grade: 90 }), "marked again");
  const got = [];
  const row = (n) => one(`select grade::float || '/' || late_penalty_percent::float from submissions where id = '${id(n)}'`);
  if (row(101) !== "72/20") got.push(`Sam, marked again: ${row(101)}`);
  if (row(103) !== "90/0") got.push(`Sid, on time, marked again: ${row(103)}`);
  // A day more for Sue can't cost her anything.
  ok(await call("PUT", `/assignments/${id(1)}/extensions/${u("s2")}`, "tA", { extendedDueAt: days(-9) }), "more time");
  if (row(102) !== "40/50") got.push(`Sue, given more time: ${row(102)}`);
  // Handed in on time, not marked when the date was moved back.
  sql(`update submissions set status = 'submitted', grade = null, raw_grade = null, late_penalty_percent = 0, graded_at = null, submitted_late = false, minutes_late = 0 where id = '${id(103)}'`);
  ok(await change({ due_date: days(-31) }), "earlier still");
  ok(await call("PATCH", `/submissions/${id(103)}/grade`, "tA", { grade: 100 }), "marked for the first time");
  if (row(103) !== "100/0") got.push(`Sid, on time, marked after the date was moved back: ${row(103)}`);
  expect(!got.length, got.join(" | "));
});

await check("late penalty: 1,200 students are all done; a mark given in that moment is kept; and a database that doesn't answer is said, and put right by saving again", async () => {
  await late();
  sql(`insert into auth.users (id, email) select ('00000000-0000-4000-c000-' || lpad(n::text, 12, '0'))::uuid, 'many' || n || '@x.test' from generate_series(1, 1200) n on conflict do nothing;
    insert into profiles (id, role, school_id, first_name, email) select ('00000000-0000-4000-c000-' || lpad(n::text, 12, '0'))::uuid, 'student', '${u("sA")}', 'Many', 'many' || n || '@x.test' from generate_series(1, 1200) n on conflict (id) do update set role = 'student';
    insert into submissions (assignment_id, student_id, status, submitted_at, submitted_late, minutes_late, raw_grade, grade, late_penalty_percent, graded_at)
      select '${id(1)}', ('00000000-0000-4000-c000-' || lpad(n::text, 12, '0'))::uuid, 'graded', now() - interval '9 days', true, 1440, 50, 45, 10, now() from generate_series(1, 1200) n`);
  ok(await change({ due_date: days(-1) }), "everybody has more time");
  const left = one(`select count(*) from submissions where assignment_id = '${id(1)}' and (late_penalty_percent > 0 or grade <> raw_grade)`);
  expect(left === "0", `${left} still pay the old penalty`);

  const wrong = [];
  for (const [what, m, table] of [["the submissions can't be read", "GET", "submissions"], ["the extensions can't be read", "GET", "assignment_extensions"], ["the marks can't be written", "PATCH", "submissions"], ["the transcript can't be written", "PATCH", "transcripts"]]) {
    ctx.seed(); await late(); ctx.allow500();
    gw.failRest = (method, p) => method === m && new RegExp(`/${table}\\?`).test(p) && !/raw_grade.*not/.test(p);
    const r = await change({ due_date: days(-1) }).finally(() => { gw.failRest = null; });
    if (r.status !== 500 || r.json?.code !== "marks_not_updated") wrong.push(`${what}: ${show(r)}`);
    ok(await change({ due_date: days(-1) }), "saved again");
    if (penalties() !== "80/0/80/80 80/0/80/80 80/0/80/80") wrong.push(`${what}, saved again: ${penalties()}`);
  }
  // Marked by somebody else between the read and the write: theirs stays.
  ctx.seed(); await late();
  let once = false;
  gw.failRest = (method, p) => { if (method === "PATCH" && /\/submissions\?/.test(p) && p.includes(id(102)) && !once) { once = true; sql(`update submissions set raw_grade = 100, grade = 50, graded_at = now() where id = '${id(102)}'`); } return false; };
  ok(await change({ due_date: days(-1) }).finally(() => { gw.failRest = null; }), "at the same moment");
  const sue = one(`select grade::float || '/' || raw_grade::float from submissions where id = '${id(102)}'`);
  if (!once || sue !== "100/100") wrong.push(`marked at the same moment: ${sue}`);
  expect(!wrong.length, wrong.join("\n    "));
});

process.exit(ctx.finish() ? 1 : 0);
