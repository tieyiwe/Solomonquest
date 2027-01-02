// Classwork suite (second round of the deep sweep of 2026-12-28): what a
// student's work goes through around the mark. Work locked by a prerequisite
// gives nothing away; "due soon" and planned reminders reach who they are
// about; lists cut to a few rows are cut after leaving out who isn't in them;
// two people marking at once; the parent overview; withdrawing a share code;
// finding old work; messages; work without a maximum.
//
// Cast (plus seed-core's people): s2s studies at Alpha and Beta; pTwo is the
// parent of a child who left Alpha; root a super admin.
//
//   node suites/classwork/run.mjs [filter]
import { readFileSync } from "node:fs";
import http from "node:http";
import { makeCtx } from "../../realctx.mjs";
import { gw } from "../../gateway.mjs";
import { alias } from "../../harness.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const PAST = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
function seedObject() {
  const S = coreSeed();
  S.profiles.push(
    { id: "root", role: "super_admin", school_id: null, first_name: "Ro", last_name: "Ot", email: "root@x.test" },
    { id: "s2s", role: "student", school_id: "sA", first_name: "Two", last_name: "Schools", email: "s2s@x.test" },
    { id: "sLeft", role: "student", school_id: "sB", first_name: "Lea", last_name: "Left", email: "left@x.test" },
    { id: "pTwo", role: "parent", school_id: "sA", first_name: "Pol", last_name: "Parent", email: "ptwo@x.test" },
  );
  S.course_enrollments.push({ course_id: "cA", student_id: "s2s", status: "active" });
  S.parent_student_links.push({ id: "l2", parent_id: "pTwo", student_id: "sLeft" });
  const a = (id, extra = {}) => ({ id, course_id: "cA", title: `Work ${id}`, points_possible: 10, is_published: true, created_at: PAST(5), ...extra });
  S.assignments.push(
    a("aFree", { instructions: "FREE_TEXT" }),
    a("aLock", { title: "Locked essay", description: "SECRET_DESC", instructions: "SECRET_TEXT", file_url: "https://files.test/SECRET_FILE.pdf", video_url: "https://www.youtube.com/watch?v=SECRETVID00" }),
    a("aVid", { assignment_type: "video", video_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }),
    a("aVidDraft", { assignment_type: "video", video_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", is_published: false }),
    a("aVidLock", { assignment_type: "video", video_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }),
  );
  S.quizzes.push(
    { id: "qLock", course_id: "cA", title: "Locked quiz", description: "SECRET_QUIZ", is_published: true },
    { id: "qMark", course_id: "cA", title: "Essays", is_published: true },
  );
  const essay = (id, i) => ({ id, quiz_id: "qMark", type: "essay", question_type: "essay", question: `Essay ${id}`, question_text: `Essay ${id}`, points: 5, order_index: i, sort_order: i, created_at: PAST(5) });
  S.quiz_questions.push(essay("e1", 0), essay("e2", 1));
  S.course_modules = [{ id: "mod", course_id: "cA", title: "Unit", position: 0, is_published: true }];
  S.course_lessons = [{ id: "les", course_id: "cA", module_id: "mod", title: "Read first", is_published: true }];
  const item = (id, type, col, target, position, seq) => ({ id, course_id: "cA", module_id: "mod", item_type: type, [col]: target, position, is_sequential: seq });
  S.course_module_items = [
    item("it1", "lesson", "lesson_id", "les", 0, false),
    item("it2", "assignment", "assignment_id", "aLock", 1, true),
    item("it3", "quiz", "quiz_id", "qLock", 2, true),
    item("it4", "assignment", "assignment_id", "aVidLock", 3, true),
  ];
  S.lesson_completions = [];
  return S;
}

const ctx = await makeCtx({ name: "classwork", seedObject });
const { call, check, expect, ok, sql, A, quiet } = ctx;
const u = (a) => (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(a) ? a : A.toU.get(a) ?? alias(a));
const one = (q) => sql(q).trim();
const count = (q) => Number(one(q));
const cron = async () => { ok(await call("POST", "/internal/run-scheduled", null, {}, { "X-Cron-Secret": process.env.CRON_SECRET }), "scheduled run"); await quiet(); };
const told = (who, type) => JSON.parse(one(`select coalesce(json_agg(json_build_object('title', title, 'body', body) order by created_at), '[]') from notifications where user_id = '${u(who)}' and type = '${type}'`) || "[]");
const hand = (id, assignment, student, extra = "now()") => sql(`insert into submissions (id, assignment_id, student_id, status, content, submitted_at) values ('${u(id)}', '${u(assignment)}', '${u(student)}', 'submitted', 'x', ${extra})`);

// ── locked by a prerequisite ────────────────────────────────────────────────

await check("locked work: its text, file and video don't leave the server before what comes first is done; the title and the reason do", async () => {
  for (const p of ["/courses/cA/assignments", "/assignments/pending", "/assignments/aLock", "/quizzes?course_id=cA", "/quizzes/qLock"]) {
    const r = await call("GET", p, "s1");
    expect(r.status === 200 || r.status === 403, `${p}: ${r.status}`);
    expect(!/SECRET/.test(r.text), `${p} gives away locked work: ${r.text.match(/.{0,30}SECRET\w+/)?.[0]}`);
  }
  const list = ok(await call("GET", "/courses/cA/assignments", "s1"), "list");
  const locked = list.find((x) => x.id === "aLock");
  expect(locked?.locked === true && locked.lockTitle === "Read first" && locked.title === "Locked essay", `the list says it is locked and by what: ${JSON.stringify(locked)}`);
  const free = list.find((x) => x.id === "aFree");
  expect(free.locked === false && free.instructions === "FREE_TEXT", "work outside the modules stays readable");
  // The quiz's start says so by code.
  const s = await call("POST", "/quizzes/qLock/attempts", "s1");
  expect(s.status === 403 && s.json?.code === "locked", `starting it: ${s.status} ${s.text}`);
  // Teachers and admins see everything.
  for (const who of ["tA", "adminA"]) expect(/SECRET_TEXT/.test((await call("GET", "/courses/cA/assignments", who)).text), `${who} reads the instructions`);
  // The lesson read: open.
  ok(await call("POST", "/lessons/les/complete", "s1", {}), "lesson done");
  const open = ok(await call("GET", "/assignments/aLock", "s1"), "opened");
  expect(open.instructions === "SECRET_TEXT" && open.locked === false, `after the lesson: ${JSON.stringify(open).slice(0, 200)}`);
  // Handed in and the lesson undone: one's own work stays readable.
  hand("subL", "aLock", "s1");
  sql(`delete from lesson_completions`);
  expect(/SECRET_TEXT/.test((await call("GET", "/assignments/aLock", "s1")).text), "work already handed in stays readable");
});

await check("watch progress: not for a draft, a locked video, or a course one isn't in", async () => {
  const body = { watchedSeconds: 5, durationSeconds: 60 };
  ok(await call("POST", "/assignments/aVid/watch-progress", "s1", body), "an open video");
  for (const m of ["GET", "POST"]) {
    const draft = await call(m, "/assignments/aVidDraft/watch-progress", "s1", m === "POST" ? body : undefined);
    expect(draft.status === 404, `${m} on a draft: ${draft.status}`);
    const out = await call(m, "/assignments/aVid/watch-progress", "s3", m === "POST" ? body : undefined);
    expect(out.status === 403 || out.status === 404, `${m} by someone outside the course: ${out.status}`);
  }
  const locked = await call("POST", "/assignments/aVidLock/watch-progress", "s1", body);
  expect(locked.status === 403 && locked.json?.code === "locked", `a locked video: ${locked.status} ${locked.text}`);
  expect(count(`select count(*) from video_watch_progress where assignment_id <> '${u("aVid")}'`) === 0, "progress was recorded for a video nobody may watch");
});

// ── reminders ───────────────────────────────────────────────────────────────

await check("due soon: someone with more time is reminded before their own date, with that date, once", async () => {
  sql(`update assignments set due_date = now() - interval '2 days' where id = '${u("aFree")}';
       update assignments set due_date = now() + interval '5 hours' where id = '${u("aVid")}';
       insert into assignment_extensions (assignment_id, student_id, extended_due_at) values
         ('${u("aFree")}', '${u("s1")}', now() + interval '10 hours'),
         ('${u("aFree")}', '${u("sDrop")}', now() + interval '10 hours'),
         ('${u("aVid")}', '${u("s2")}', now() + interval '3 days')`);
  await cron(); await cron();
  const s1 = told("s1", "assignment_due_soon");
  expect(s1.filter((n) => /Work aFree/.test(n.title + n.body)).length === 1, `s1 is told once of the date they were given: ${JSON.stringify(s1)}`);
  expect(told("s2", "assignment_due_soon").length === 0, `s2 has three more days: ${JSON.stringify(told("s2", "assignment_due_soon"))}`);
  expect(told("sDrop", "assignment_due_soon").length === 0, "somebody who dropped the course was reminded");
  // ... and three days later it is s2's turn.
  sql(`update assignment_extensions set extended_due_at = now() + interval '20 hours' where student_id = '${u("s2")}'`);
  await cron(); await cron();
  expect(told("s2", "assignment_due_soon").length === 1, `s2 the day before their own date: ${JSON.stringify(told("s2", "assignment_due_soon"))}`);
  expect(told("s1", "assignment_due_soon").filter((n) => /Work aVid/.test(n.title + n.body)).length === 1, "the others were told again");
});

const dueIn = (title, course, hours) => sql(`insert into assignments (course_id, title, is_published, points_possible, due_date) values ('${u(course)}', '${title}', true, 10, now() + interval '${hours} hours')`);
/** How often each person was told of it. */
const toldOf = (title) => one(`select string_agg(user_id::text, ',' order by user_id::text) from notifications where type = 'assignment_due_soon' and (title || body) like '%${title}%'`).split(",").filter(Boolean).map((x) => A.toA.get(x) ?? x).sort().join();

await check("due soon: a school whose notices can't be saved gets them at the next run; the others got theirs, once", async () => {
  dueIn("Alpha essay", "cA", 5); dueIn("Beta essay", "cB", 6);
  let saved = 0;
  gw.failRest = (m, p) => m === "POST" && p.startsWith("/notifications") && ++saved > 1;
  try { await cron(); } finally { gw.failRest = null; }
  expect(saved > 1, `only ${saved} notices were saved`);
  await cron(); await cron();
  expect(toldOf("Alpha essay") === "s1,s2,s2s" && toldOf("Beta essay") === "sB1", `Alpha: ${toldOf("Alpha essay")}; Beta: ${toldOf("Beta essay")}`);
});

await check("due soon: a server that stops while telling one school doesn't lose the next ones' day, and nobody gets it twice", async () => {
  dueIn("Alpha essay", "cA", 5); dueIn("Beta essay", "cB", 6);
  // Stopped at the first notice: whatever it wrote down before is there, and nothing after. (The school being told may lose this one:
  // whether its notices left can't be known, and twice is worse.)
  let stopped = false;
  gw.failRest = (m, p) => (stopped ||= m === "POST" && p.startsWith("/notifications"));
  try { await cron(); } catch { /* it is gone */ } finally { gw.failRest = null; }
  expect(stopped, "nothing was sent");
  await cron(); await cron();
  const whole = [[toldOf("Alpha essay"), "s1,s2,s2s"], [toldOf("Beta essay"), "sB1"]];
  expect(whole.every(([got, all]) => got === all || got === "") && whole.some(([got]) => got), `told: ${JSON.stringify(whole)}`);
});

await check("a program that is over: a server that stops while telling one school doesn't lose the next ones' reminder", async () => {
  sql(`delete from programs where end_date is not null; insert into programs (school_id, name, is_active, start_date, end_date) values ('${u("sA")}', 'Ended A', true, current_date - 90, current_date - 3), ('${u("sB")}', 'Ended B', true, current_date - 90, current_date - 3)`);
  let stopped = false;
  gw.failRest = (m, p) => (stopped ||= m === "POST" && p.startsWith("/notifications"));
  try { await cron(); } catch { /* it is gone */ } finally { gw.failRest = null; }
  expect(stopped, "nothing was sent");
  await cron(); await cron();
  const each = ["sA", "sB"].map((s) => count(`select coalesce(max(n), 0) from (select count(*) n from notifications where type = 'program_finished' and school_id = '${u(s)}' group by user_id) x`));
  expect(each.includes(1) && each.every((n) => n <= 1), `told: ${JSON.stringify(each)}`);
});

await check("due soon: handed in, or a later date for the whole class, ends the reminder for more time", async () => {
  sql(`update assignments set due_date = now() - interval '2 days' where id = '${u("aFree")}';
       update assignments set due_date = now() + interval '5 days' where id = '${u("aVid")}';
       insert into assignment_extensions (assignment_id, student_id, extended_due_at) values
         ('${u("aFree")}', '${u("s1")}', now() + interval '10 hours'), ('${u("aVid")}', '${u("s2")}', now() + interval '10 hours')`);
  hand("subF", "aFree", "s1");
  await cron();
  expect(told("s1", "assignment_due_soon").length === 0, "handed in already");
  expect(told("s2", "assignment_due_soon").length === 0, "the class has longer than the extension: not due tomorrow");
});

await check("due soon: a date of one's own on work the class has no deadline for is reminded, once, and not to who switched it off, handed it in, left, or has no date", async () => {
  dueIn("Open essay", "cA", 1); dueIn("Beta open essay", "cB", 1); dueIn("Draft open essay", "cA", 1);
  sql(`update assignments set due_date = null where title like '%pen essay'; update assignments set is_published = false where title = 'Draft open essay';
       update profiles set notification_prefs = '{"assignments": false}' where id = '${u("s2")}';
       insert into assignment_extensions (assignment_id, student_id, extended_due_at)
         select a.id, p.id, now() + interval '10 hours' from assignments a, profiles p where (a.title in ('Open essay', 'Draft open essay') and p.id in ('${u("s1")}', '${u("s2")}', '${u("sDrop")}')) or (a.title = 'Beta open essay' and p.id = '${u("sB1")}')`);
  // The dates can't be read: nobody is told, and the next run tells them.
  gw.failRest = (m, p) => p.startsWith("/assignment_extensions");
  try { await cron(); } finally { gw.failRest = null; }
  expect(toldOf("pen essay") === "", `told without the dates: ${toldOf("pen essay")}`);
  await cron(); await cron();
  expect(toldOf("Open essay") === "s1", `told of the open essay: ${toldOf("Open essay")}`);
  expect(toldOf("Beta open essay") === "sB1" && toldOf("Draft open essay") === "", `Beta: ${toldOf("Beta open essay")}; the draft: ${toldOf("Draft open essay")}`);
  // Two more days for it: told again when that date comes, not before; handed in: not at all.
  sql(`update assignment_extensions set extended_due_at = now() + interval '50 hours' where student_id = '${u("s1")}'`);
  await cron();
  expect(toldOf("Open essay") === "s1", `the new date is far off: ${toldOf("Open essay")}`);
  sql(`update assignment_extensions set extended_due_at = now() + interval '11 hours' where student_id = '${u("s1")}';
       insert into submissions (assignment_id, student_id, status, content, submitted_at) select id, '${u("s1")}', 'submitted', 'x', now() from assignments where title = 'Open essay'`);
  await cron();
  expect(toldOf("Open essay") === "s1", `handed in already: ${toldOf("Open essay")}`);
});

await check("a teacher's planned reminder: not to someone who dropped the course, and not once the teacher no longer teaches it", async () => {
  const plan = async (who, body) => ok(await call("POST", "/reminders", who, { send_at: new Date(Date.now() + 60_000).toISOString(), ...body }), "planned");
  await plan("tA", { target_role: "student", target_user_id: u("s1"), course_id: u("cA"), message: "One stays" });
  await plan("tA", { target_role: "student", target_user_id: u("s2"), course_id: u("cA"), message: "One dropped" });
  sql(`update course_enrollments set status = 'dropped' where student_id = '${u("s2")}'; update reminders set send_at = now() - interval '1 minute'`);
  await cron();
  expect(told("s1", "reminder").length === 1, `s1 still gets theirs: ${JSON.stringify(told("s1", "reminder"))}`);
  expect(told("s2", "reminder").length === 0, "the student who dropped the course got the reminder");
  await plan("tA", { target_role: "student", course_id: u("cA"), message: "From the old teacher" });
  sql(`update courses set teacher_id = '${u("tA2")}' where id = '${u("cA")}'; update reminders set send_at = now() - interval '1 minute' where sent = false`);
  await cron();
  expect(told("s1", "reminder").length === 1, "a reminder went out in the name of a teacher who no longer teaches the course");
});

// ── lists cut to a few rows ─────────────────────────────────────────────────

await check("a teacher's short lists (to grade, latest work, latest activity) are cut after leaving out who left, and work without a time comes last", async () => {
  sql(`insert into submissions (assignment_id, student_id, status, content, submitted_at) select id, '${u("sDrop")}', 'submitted', 'x', now() from assignments where course_id = '${u("cA")}'`);
  sql(`insert into assignments (course_id, title, points_possible, is_published) select '${u("cA")}', 'Extra ' || g, 10, true from generate_series(1, 120) g;
       insert into submissions (assignment_id, student_id, status, content, submitted_at) select id, '${u("sDrop")}', 'submitted', 'x', now() from assignments where title like 'Extra %'`);
  hand("subOld", "aFree", "s1", "now() - interval '3 days'");
  hand("subNone", "aVid", "s1", "null");
  const g = ok(await call("GET", "/submissions?course_id=cA&ungraded=1&limit=5", "tA"), "to grade");
  expect(g.submissions.length === 2 && g.submissions[0].id === "subOld", `to grade: ${JSON.stringify(g.submissions.map((s) => s.id))}`);
  const d = ok(await call("GET", "/dashboard/teacher/stats", "tA"), "teacher stats");
  expect(d.recentActivity.length === 2 && d.recentActivity[0].id === "subOld", `latest activity: ${JSON.stringify(d.recentActivity)}`);
  const an = ok(await call("GET", "/analytics/teacher", "tA"), "teacher analytics");
  expect(an.recent_submissions.length === 2 && an.recent_submissions[0].assignment_title === "Work aFree", `latest work: ${JSON.stringify(an.recent_submissions)}`);
  const s = ok(await call("GET", "/dashboard/student/stats", "s1"), "student stats");
  expect(s.recentActivity[0].id === "subOld", `the student's latest: ${JSON.stringify(s.recentActivity)}`);
});

// ── two people marking ──────────────────────────────────────────────────────

const attempt = () => sql(`insert into quiz_attempts (id, quiz_id, student_id, status, started_at, submitted_at, answers, graded_answers, earned_points, total_points, score) values
  ('${u("att")}', '${u("qMark")}', '${u("s1")}', 'submitted', now() - interval '1 hour', now(), '{"${u("e1")}":"one","${u("e2")}":"two"}',
   '[{"question_id":"${u("e1")}","manual":true,"score":null,"max_score":5},{"question_id":"${u("e2")}","manual":true,"score":null,"max_score":5}]', 0, 10, 0)`);
const markOf = (q) => one(`select x->>'score' from quiz_attempts a, jsonb_array_elements(to_jsonb(a.graded_answers)) x where a.id = '${u("att")}' and x->>'question_id' = '${u(q)}'`);

await check("two people marking one quiz attempt at the same moment: both marks stay, whoever is last", async () => {
  for (let i = 0; i < 6; i++) {
    sql(`delete from quiz_attempts`);
    attempt();
    const r = await Promise.all([
      call("PATCH", "/quizzes/qMark/attempts/att/grade", "tA", { scores: { [u("e1")]: 3 } }),
      call("PATCH", "/quizzes/qMark/attempts/att/grade", "adminA", { scores: { [u("e2")]: 4 } }),
    ]);
    expect(r.every((x) => x.status === 200), `round ${i}: ${r.map((x) => `${x.status} ${x.text.slice(0, 80)}`)}`);
    expect(markOf("e1") === "3" && markOf("e2") === "4", `round ${i}: a mark was lost: e1=${markOf("e1")} e2=${markOf("e2")}`);
    expect(one(`select status || earned_points::numeric::int from quiz_attempts where id = '${u("att")}'`) === "graded7", `round ${i}: status and points don't follow`);
  }
});

await check("a mark someone else gave since the page was opened isn't replaced unseen: quiz answers and assignments", async () => {
  attempt();
  ok(await call("PATCH", "/quizzes/qMark/attempts/att/grade", "tA", { scores: { [u("e1")]: 3 }, seen: { [u("e1")]: null } }), "first marker");
  const second = await call("PATCH", "/quizzes/qMark/attempts/att/grade", "adminA", { scores: { [u("e1")]: 1 }, seen: { [u("e1")]: null } });
  expect(second.status === 409 && second.json?.code === "marked_meanwhile" && markOf("e1") === "3", `second marker, old page: ${second.status} ${second.text} e1=${markOf("e1")}`);
  ok(await call("PATCH", "/quizzes/qMark/attempts/att/grade", "adminA", { scores: { [u("e1")]: 1 }, seen: { [u("e1")]: 3 } }), "changing a mark one has seen");
  hand("subM", "aFree", "s1");
  ok(await call("PATCH", "/submissions/subM/grade", "tA", { grade: 9, feedback: "Good", seenGradedAt: null }), "first marker");
  const late = await call("PATCH", "/submissions/subM/grade", "adminA", { grade: 2, seenGradedAt: null });
  expect(late.status === 409 && late.json?.code === "marked_meanwhile" && late.json.mine === false, `second marker, old page: ${late.status} ${late.text}`);
  // The same teacher, whose last save went through while its answer got lost: said to be their own.
  const own = await call("PATCH", "/submissions/subM/grade", "tA", { grade: 3, seenGradedAt: null });
  expect(own.status === 409 && own.json?.mine === true && own.json.grade === 9, `the same marker, old page: ${own.status} ${own.text}`);
  expect(one(`select grade from submissions where id = '${u("subM")}'`) === "9", "the first mark was replaced");
  const seen = ok(await call("GET", "/assignments/aFree/submissions", "tA"), "reload")[0].gradedAt;
  ok(await call("PATCH", "/submissions/subM/grade", "tA", { grade: 8, seenGradedAt: seen }), "after reloading");
  // A new score without a word about the feedback keeps it, on the transcript too.
  expect(one(`select feedback from transcripts where submission_id = '${u("subM")}'`) === "Good", "the feedback left the transcript");
});

await check("two people grading one submission at the same moment: one is told, never both 'saved'", async () => {
  hand("subR", "aFree", "s1");
  const r = await Promise.all([1, 2, 3, 4].map((g) => call("PATCH", "/submissions/subR/grade", g % 2 ? "tA" : "adminA", { grade: g, seenGradedAt: null })));
  expect(r.filter((x) => x.status === 200).length === 1 && r.filter((x) => x.json?.code === "marked_meanwhile").length === 3, `answers: ${r.map((x) => `${x.status} ${x.json?.code ?? ""}`)}`);
});

await check("plain points over work marked with a rubric: refused with a code from every door until confirmed; the same points, or the rubric again, keep the scores", async () => {
  sql(`update assignments set rubric = '[{"id":"c1","name":"Ideas","maxPoints":6},{"id":"c2","name":"Style","maxPoints":4}]' where id = '${u("aFree")}'`);
  hand("subX", "aFree", "s1"); hand("subY", "aFree", "s2"); hand("subZ", "aFree", "s2s");
  const grade = (sub, body, who = "tA") => call("PATCH", `/submissions/${sub}/grade`, who, body);
  const kept = (sub = "subX") => one(`select coalesce(rubric_scores::text, 'none') || ' ' || grade::float from submissions where id = '${u(sub)}'`);
  const RUBRIC = '{"c1": {"score": 5}, "c2": {"score": 2}} 7';
  for (const s of ["subX", "subY"]) ok(await grade(s, { rubricScores: { c1: 5, c2: 2 } }), "with the rubric");
  for (const [who, body] of [["tA", { grade: 9 }], ["adminA", { grade: 0 }], ["tA", { grade: 9, eraseRubricScores: "yes" }]]) {
    const r = await grade("subX", body, who);
    expect(r.status === 409 && r.json?.code === "rubric_scores_erased" && kept() === RUBRIC, `${who} ${JSON.stringify(body)}: ${r.status} ${r.text} ${kept()}`);
  }
  const old = await grade("subX", { grade: 9, seenGradedAt: null });
  expect(old.json?.code === "marked_meanwhile", `an old page hears of the mark first: ${old.text}`);
  // New feedback with the same points.
  ok(await grade("subX", { grade: 7, feedback: "Clear" }), "same points");
  expect(kept() === RUBRIC && one(`select feedback from submissions where id = '${u("subX")}'`) === "Clear", `same points: ${kept()}`);
  // Several at once: the ones marked with a rubric are left and named, the other is graded.
  const ids = ["subX", "subY", "subZ"].map(u);
  const some = ok(await call("POST", "/bulk/submissions/grade", "tA", { ids, grade: 10 }), "bulk");
  expect(some.succeeded === 1 && some.results.filter((x) => x.outcome === "skipped" && x.code === "rubric_scores_erased").length === 2, `bulk: ${JSON.stringify(some)}`);
  expect(kept() === RUBRIC && kept("subY") === RUBRIC && kept("subZ") === "none 10", `after bulk: ${kept()} | ${kept("subY")} | ${kept("subZ")}`);
  // Somebody uses the rubric in the moment between the look and the write.
  hand("subW", "aFree", "sDrop");
  let slipped = false;
  gw.failRest = (m, p) => { if (!slipped && m === "PATCH" && p.startsWith("/submissions")) { slipped = true; sql(`update submissions set rubric_scores = '{"c1": {"score": 1}}', grade = 1, status = 'graded' where id = '${u("subW")}'`); } return false; };
  let r; try { r = await grade("subW", { grade: 9 }, "adminA"); } finally { gw.failRest = null; }
  expect(slipped && r.json?.code === "rubric_scores_erased" && kept("subW") === '{"c1": {"score": 1}} 1', `in between: ${r.status} ${r.text} ${kept("subW")}`);
  // Confirmed.
  ok(await grade("subX", { grade: 9, eraseRubricScores: true }), "confirmed");
  ok(await call("POST", "/bulk/submissions/grade", "tA", { ids: [u("subY")], grade: 3, eraseRubricScores: true }), "bulk, confirmed");
  expect(kept() === "none 9" && kept("subY") === "none 3", `confirmed: ${kept()} | ${kept("subY")}`);
  ok(await grade("subX", { grade: 8 }), "no scores left to ask about");
  // Confirming opens no other door.
  for (const who of ["tB", "adminB", "s1", "p1"]) expect((await grade("subZ", { grade: 1, eraseRubricScores: true }, who)).status >= 403, `${who} graded it`);
});

// ── parents, shares, search, messages ───────────────────────────────────────

await check("parent overview: closed once the child is no longer a student of the school", async () => {
  sql(`insert into school_memberships (user_id, school_id, role) values ('${u("sLeft")}', '${u("sB")}', 'student') on conflict do nothing;
       insert into tuition_payments (student_id, school_id, amount_cents, currency, status, payment_method) values ('${u("sLeft")}', '${u("sA")}', 12345, 'usd', 'paid', 'full')`);
  const r = await call("GET", "/parents/children/sLeft/overview", "pTwo");
  expect(r.status === 403 || r.status === 404, `${r.status} ${r.text.slice(0, 200)}`);
  ok(await call("GET", "/parents/children/s1/overview", "p1"), "a child still at the school");
  // Somebody else's child stays refused.
  expect((await call("GET", "/parents/children/s2/overview", "p1")).status === 403, "another family's child");
});

await check("share codes of someone who is no longer a student: the super admin and the school that made it can see and withdraw them, nobody else, and no new ones are made", async () => {
  const add = (id) => sql(`insert into transcript_shares (id, student_id, school_id, code_hash) values ('${u(id)}', '${u("sLeft")}', '${u("sA")}', '${id}')`);
  add("sh1"); add("sh2");
  sql(`update profiles set role = 'teacher' where id = '${u("sLeft")}'`);
  expect(ok(await call("GET", "/transcripts/shares?studentId=sLeft", "root"), "the super admin's list").shares.length === 2, "both are listed");
  for (const who of ["adminB", "tA", "s2"]) expect((await call("DELETE", "/transcripts/shares/sh1", who)).status === 404, `${who} withdrew it`);
  ok(await call("DELETE", "/transcripts/shares/sh1", "root"), "the super admin withdraws it");
  ok(await call("DELETE", "/transcripts/shares/sh2", "adminA"), "the school that made it withdraws it");
  expect(count(`select count(*) from transcript_shares where revoked_at is null`) === 0, "still live");
  expect((await call("POST", "/transcripts/shares", "root", { studentId: u("sLeft") })).status >= 400, "a new code for someone who isn't a student");
});

await check("search finds a student's work however much came after it, by title and by name", async () => {
  sql(`update assignments set title = 'Photosynthesis essay' where id = '${u("aFree")}'`);
  hand("subPh", "aFree", "s2", "now() - interval '90 days'");
  sql(`insert into assignments (course_id, title, points_possible, is_published) select '${u("cA")}', 'Extra ' || g, 10, true from generate_series(1, 230) g;
       insert into submissions (assignment_id, student_id, status, content, submitted_at) select a.id, p.id, 'submitted', 'x', now() from assignments a, profiles p where a.title like 'Extra %' and p.id in ('${u("s1")}', '${u("s2")}', '${u("s2s")}')`);
  for (const who of ["tA", "adminA", "s2"]) for (const q of ["photosynth"]) {
    const r = ok(await call("GET", `/search?q=${encodeURIComponent(q)}`, who), "search");
    expect(r.submissions.some((s) => s.id === "subPh"), `${who} searching "${q}": ${JSON.stringify(r.submissions.map((s) => s.title))}`);
  }
  sql(`delete from submissions where student_id = '${u("s2")}' and id <> '${u("subPh")}'`);
  for (const who of ["tA", "adminA"]) for (const q of ["Sue Two", "sue", "e  tw"]) {
    const r = ok(await call("GET", `/search?q=${encodeURIComponent(q)}`, who), "search by name");
    expect(r.submissions.length === 1 && r.submissions[0].id === "subPh", `${who} searching "${q}": ${JSON.stringify(r.submissions.map((s) => s.subtitle))}`);
  }
  for (const who of ["tB", "adminB", "p1", "s1"]) expect(!ok(await call("GET", "/search?q=photosynth", who), who).submissions.length, `${who} found it`);
});

await check("messages: both people deleting at once both keep it deleted; a reply is read once its conversation is opened", async () => {
  for (let i = 0; i < 8; i++) {
    const m = ok(await call("POST", "/messages", "tA", { to_user_id: u("s1"), subject: "Hi", body: `n${i}` }), "sent");
    const r = await Promise.all(["tA", "s1"].map((who) => call("DELETE", `/messages/${m.id}`, who)));
    expect(r.every((x) => x.status === 200), `deleting: ${r.map((x) => x.status)}`);
    expect(count(`select jsonb_array_length(deleted_by) from internal_messages where id = '${u(m.id)}'`) === 2, `round ${i}: it came back for one of them`);
  }
  const m = ok(await call("POST", "/messages", "tA", { to_user_id: u("s1"), subject: "Topic", body: "one" }), "sent");
  ok(await call("POST", "/messages", "s1", { to_user_id: u("tA"), subject: "Re: Topic", body: "two", parent_id: u(m.id) }), "answered");
  expect(ok(await call("GET", "/messages/unread-count", "tA"), "count").count === 1, "the answer is unread");
  expect(ok(await call("GET", `/messages/${m.id}`, "tA"), "opened").thread.length === 1, "the answer is shown");
  expect(ok(await call("GET", "/messages/unread-count", "tA"), "count").count === 0, "the answer was read and still counts as unread");
  // Reading one's own conversation doesn't read the other's copy.
  ok(await call("POST", "/messages", "tA", { to_user_id: u("s1"), subject: "Re: Topic", body: "three", parent_id: u(m.id) }), "again");
  ok(await call("GET", `/messages/${m.id}`, "tA"), "opened by its writer");
  expect(one(`select is_read from internal_messages where body = 'three'`) === "f", "the writer's look counted as the reader's");
});

await check("messages: an answer to somebody who has left the school is refused, not sent to someone who can't open it", async () => {
  const m = ok(await call("POST", "/messages", "s2", { to_user_id: u("tA"), subject: "Marks", body: "one" }), "sent");
  ok(await call("POST", "/messages", "tA", { to_user_id: u("s2"), subject: "Re: Marks", body: "two", parent_id: u(m.id) }), "answered while they are here");
  await quiet(); // that answer's own notice is in before the notices are emptied
  sql(`delete from school_memberships where user_id = '${u("s2")}'; insert into school_memberships (user_id, school_id, role) values ('${u("s2")}', '${u("sB")}', 'student'); update profiles set school_id = '${u("sB")}' where id = '${u("s2")}'; delete from notifications`);
  const r = await call("POST", "/messages", "tA", { to_user_id: u("s2"), subject: "Re: Marks", body: "SECRET_AFTER", parent_id: u(m.id) });
  await quiet();
  expect(count(`select count(*) from notifications where user_id = '${u("s2")}'`) === 0, "they are told of a message they can't open");
  expect(r.status === 400 && count(`select count(*) from internal_messages where body = 'SECRET_AFTER'`) === 0, `answered: ${r.status} ${JSON.stringify(r.json).slice(0, 150)}`);
});

await check("an emptied number box is refused, not saved as 0: the certificate pass mark, the at-risk limits, a school's price", async () => {
  const cert = { enabled: true, title: "Certificate", bodyTemplate: "For {{student}}", accentColor: "#c9a054", issueMode: "approval", signatories: [] };
  ok(await call("PUT", "/certificates/settings", "adminA", { ...cert, passPercent: 60 }), "a pass mark");
  for (const empty of ["", null, " "]) {
    expect((await call("PUT", "/certificates/settings", "adminA", { ...cert, passPercent: empty })).status === 400, `pass mark ${JSON.stringify(empty)}`);
    expect((await call("PUT", "/at-risk/settings", "adminA", { minGradePercent: empty })).status === 400, `lowest grade ${JSON.stringify(empty)}`);
    expect((await call("PATCH", "/super-admin/schools/sA/subscription", "root", { billing_amount_cents: empty })).status === 400, `price ${JSON.stringify(empty)}`);
  }
  ok(await call("PUT", "/at-risk/settings", "adminA", { minGradePercent: 0 }), "a typed 0 is a 0");
  const bank = ok(await call("POST", "/question-banks", "adminA", { name: "Boxes" }), "a bank");
  const q = { type: "short_answer", question: "Why?" };
  expect((await call("POST", `/question-banks/${bank.id}/questions`, "adminA", { ...q, points: "" })).status === 400, "a bank question's points");
  expect(ok(await call("POST", `/question-banks/${bank.id}/questions`, "adminA", { ...q, points: 0 }), "0 points").points === 0, "a typed 0 is a 0");
});

await check("parents' digests: a history that can't be read is not 'nothing sent yet' (that asks for a second send)", async () => {
  ctx.allow500();
  sql(`revoke select on digest_runs from service_role`);
  try {
    const r = await call("GET", "/parent-digest/runs", "adminA");
    expect(r.status === 500, `${r.status} ${r.text.slice(0, 100)}`);
  } finally { sql(`grant select on digest_runs to service_role`); }
  ok(await call("GET", "/parent-digest/runs", "adminA"), "readable again");
});

await check("work without a maximum has no percentage and counts in no average, in every place that shows a mark", async () => {
  sql(`update assignments set points_possible = null, title = 'No maximum' where id = '${u("aVid")}';
       delete from submissions where student_id = '${u("s2s")}';
       insert into submissions (assignment_id, student_id, status, content, submitted_at, grade, graded_at) values
         ('${u("aVid")}', '${u("s2s")}', 'graded', 'x', now(), 18, now()), ('${u("aFree")}', '${u("s2s")}', 'graded', 'x', now(), 9, now())`);
  const recent = ok(await call("GET", "/grades/recent", "s2s"), "recent grades").find((g) => g.assignmentTitle === "No maximum");
  expect(recent?.score === 18 && recent.maxScore === null, `recent grades: ${JSON.stringify(recent)}`);
  const text = JSON.stringify(ok(await call("GET", "/students/s2s/progress-report", "adminA"), "progress report"));
  expect(/90/.test(text), `the average is the 9/10 alone: ${text.slice(0, 300)}`);
});

await check("school figures: 'active this week' counts students, not hand-ins, and nobody who left; a course's attendance rate is of the students in it", async () => {
  const activity = async () => ok(await call("GET", "/analytics/admin", "adminA"), "analytics").student_activity;
  sql(`delete from submissions`);
  for (const [i, a] of ["aFree", "aLock", "aVidLock"].entries()) hand(`subW${i}`, a, "s1");
  hand("subWleft", "aFree", "sLeft");
  const now = await activity();
  expect(now.active_this_week === 1, `one student handed in three pieces, one who left handed in one: ${now.active_this_week} active`);
  const students = count(`select count(*) from school_memberships where school_id = '${u("sA")}' and role = 'student'`);
  expect(now.avg_assignments_submitted === Math.round((3 / students) * 10) / 10, `3 pieces by ${students} students: ${now.avg_assignments_submitted}`);
  sql(`delete from attendance; insert into attendance (course_id, student_id, session_date, status) values ('${u("cA")}', '${u("s1")}', current_date, 'present'), ('${u("cA")}', '${u("sLeft")}', current_date, 'absent')`);
  const course = ok(await call("GET", "/analytics/teacher", "tA"), "teacher").courses.find((c) => c.course_id === "cA" || c.course_id === u("cA"));
  expect(course?.attendance_rate === 100, `the one student in the course was there: ${course?.attendance_rate}%`);
});

// ── the AI assistant's actions (a local stand-in for the model) ─────────────

const asked = [];
/** What the "model" answers: given what it was sent. */
let answer = () => ({ type: "text", text: "Noted." });
const model = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const sent = JSON.parse(raw);
    asked.push(sent);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: "stub", content: [answer(sent)], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
process.env.ANTHROPIC_API_KEY = "test-key";
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${model.address().port}`;
const use = (name, input) => ({ type: "tool_use", id: "tu_1", name, input });

await check("the assistant: a teacher's reminder can name a course of theirs, at the time in their own zone, in all five languages; it opens pages they can open", async () => {
  // All the model knows of a course is what it is sent.
  answer = (sent) => use("create_reminder", { message: "Bring your book", target_role: "student", send_at: "2099-01-05T17:00:00", course_id: /Biology[^,\n]*?([0-9a-f]{8}-[0-9a-f-]{27})/.exec(sent.system)?.[1] ?? "biology" });
  for (const [lang, message] of Object.entries({ en: "Remind my biology class tomorrow at five", pt: "Mande um lembrete para a turma de biologia", fr: "Envoie un rappel à la classe de biologie", es: "Envía un recordatorio a la clase de biología", sw: "Tuma kikumbusho kwa darasa la biolojia" })) {
    const r = ok(await call("POST", "/agent/chat", "tA", { message, timeZone: "America/New_York" }), lang);
    expect(asked.at(-1).tools?.some((x) => x.name === "create_reminder"), `${lang}: the model was not given the reminder tool`);
    expect(r.type === "tool_use" && r.tool.courseTitle === "Biology", `${lang}: ${JSON.stringify(r)}`);
    expect(r.tool.input.send_at === "2099-01-05T22:00:00.000Z", `${lang}: five in New York is 22:00 UTC, not ${r.tool.input.send_at}`);
    if (lang === "en") ok(await call("POST", "/agent/execute-action", "tA", { tool: r.tool.name, input: r.tool.input }), "confirmed");
  }
  expect(!/History/.test(asked.at(-1).system), "another school's course in the prompt");
  answer = () => use("open_report", { page: "reminders" });
  const path = {};
  for (const who of ["tA", "adminA"]) path[who] = ok(await call("POST", "/agent/chat", who, { message: "open the reminders" }), who).path;
  expect(path.tA === "/dashboard/teacher/reminders" && path.adminA === "/dashboard/admin/reminders", JSON.stringify(path));
});

await check("the assistant: an announcement it posts is told to its people, once; odd input is refused in words, never a crash; another school's course is refused", async () => {
  const run = (who, tool, input) => call("POST", "/agent/execute-action", who, { tool, input });
  sql(`delete from notifications where type = 'announcement'`);
  ok(await run("tA", "create_announcement", { title: "Trip on Friday", content: "Bring lunch", course_id: u("cA") }), "posted");
  await quiet();
  expect(told("s1", "announcement").length === 1, `a student of the course was told ${told("s1", "announcement").length} times`);
  expect(told("sLeft", "announcement").length === 0, "someone who isn't in the course was told");
  for (const [tool, input] of [
    ["create_announcement", { title: 5 }], ["create_announcement", { title: "x", course_id: { a: 1 } }], ["create_announcement", { title: "x", course_id: u("cB") }], ["create_announcement", { title: "x" }],
    ["post_forum_note", { title: 5, content: ["x"] }], ["post_forum_note", { title: "x" }],
    ["create_reminder", { message: " ", target_role: "student", send_at: "2099-01-01", course_id: u("cA") }], ["create_reminder", { message: "x", target_role: "student", send_at: "2099-01-01", course_id: u("cB") }],
    ["create_reminder", { message: "x", target_role: "student", send_at: {}, course_id: u("cA") }], ["create_reminder", { message: "x", target_role: "teacher", send_at: "2099-01-01" }],
    ["send_broadcast", { target_role: "student", method: "email", subject: "x", message: "x" }], ["drop_tables", {}],
  ]) {
    const r = await run("tA", tool, input);
    expect(r.status >= 400 && r.status < 500, `${tool} ${JSON.stringify(input)}: ${r.status} ${r.text.slice(0, 120)}`);
  }
});
model.close();

// ── a video that must be watched to the end ─────────────────────────────────

const YT = "https://www.youtube.com/watch?v=dQw4w9WgXcQ", YT2 = "https://www.youtube.com/watch?v=aqz-KE-bpKQ", DRIVE = "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view";
await check("a must-watch video needs its length: not newly saved without one, as an assignment or a lesson, by a teacher or an admin; one from before goes on, is flagged, and can still be edited", async () => {
  sql(`insert into course_modules (id, course_id, title, position, is_published) values ('${u("modB")}', '${u("cB")}', 'QX', 0, true)`);
  for (const [who, course, mod] of [["tA", "cA", "mod"], ["adminA", "cA", "mod"], ["tB", "cB", "modB"]]) {
    const kinds = [
      { name: "assignment", table: "assignments", must: "require_full_watch", make: `/courses/${course}/assignments`, at: (id) => `/assignments/${id}`, base: { title: "QX film", assignment_type: "video", video_url: YT }, on: { require_full_watch: true }, off: { require_full_watch: false }, link: (v) => ({ video_url: v }) },
      { name: "lesson", table: "course_lessons", must: "require_video_watch", make: `/modules/${mod}/lessons`, at: (id) => `/lessons/${id}`, base: { title: "QX film", videoUrl: YT }, on: { requireVideoWatch: true }, off: { requireVideoWatch: false }, link: (v) => ({ videoUrl: v }) },
    ];
    for (const k of kinds) {
      const row = (id) => JSON.parse(one(`select row_to_json(x) from (select ${k.must} as must, video_url, video_duration_seconds as secs, title from ${k.table} where id = '${u(id)}') x`));
      const no = async (m, p, body, what) => { const before = one(`select md5(string_agg(x::text, '' order by id)) from ${k.table} x`); const r = await call(m, p, who, body); expect(r.status === 400 && r.json.code === "video_length_required" && one(`select md5(string_agg(x::text, '' order by id)) from ${k.table} x`) === before, `${who}, ${k.name}, ${what}: ${r.status} ${r.text.slice(0, 160)}`); };
      await no("POST", k.make, { ...k.base, ...k.on }, "new without");
      await no("POST", k.make, { ...k.base, ...k.on, ...k.link(DRIVE), videoDurationSeconds: null }, "new, Drive, emptied");
      for (const bad of [0, -5, "abc", 43201]) expect((await call("POST", k.make, who, { ...k.base, ...k.on, videoDurationSeconds: bad })).status === 400, `${k.name}: length ${bad} taken`);
      const made = ok(await call("POST", k.make, who, { ...k.base, ...k.on, videoDurationSeconds: 754.4 }), `${k.name} with a length`, 201);
      expect(Number(row(made.id).secs) === 754.4 && row(made.id).must === true && made.videoDurationSeconds === 754.4 && made.videoLengthMissing === false, `kept: ${JSON.stringify(row(made.id))}`);
      await no("PATCH", k.at(made.id), { videoDurationSeconds: null }, "length taken away");
      await no("PATCH", k.at(made.id), k.link(YT2), "another video without its length");
      ok(await call("PATCH", k.at(made.id), who, { ...k.link(YT2), videoDurationSeconds: 60 }), "another video with its length");
      ok(await call("PATCH", k.at(made.id), who, { ...k.off, videoDurationSeconds: null }), "not required: no length needed");
      await no("PATCH", k.at(made.id), k.on, "turned on without");
      // Saved before a length was asked for.
      sql(`update ${k.table} set ${k.must} = true, video_duration_seconds = null, is_published = true where id = '${u(made.id)}'`);
      const kept = ok(await call("PATCH", k.at(made.id), who, { ...k.base, ...k.on, ...k.link(YT2), title: "QX renamed", videoDurationSeconds: null, isPublished: true }), "the whole form of an old one, still without");
      expect(kept.videoLengthMissing === true && row(made.id).must === true && row(made.id).title === "QX renamed", `an old one: ${JSON.stringify(row(made.id))}`);
      ok(await call("PATCH", k.at(made.id), who, { isPublished: false }), "taken back"); ok(await call("PATCH", k.at(made.id), who, { isPublished: true }), "published again");
      if (k.name === "lesson") {
        const outline = async () => ok(await call("GET", `/courses/${course}/modules`, who), "outline").modules.flatMap((m) => m.items).find((i) => i.targetId === made.id);
        expect((await outline()).videoLengthMissing === true, "the outline doesn't say so");
        const student = course === "cA" ? "s1" : "sB1";
        ok(await call("POST", `/lessons/${made.id}/complete`, student, { source: "video" }), "a student can still finish an old one");
        expect(ok(await call("PATCH", k.at(made.id), who, { videoDurationSeconds: 90 }), "length added").videoLengthMissing === false && (await outline()).videoLengthMissing === false && ok(await call("GET", k.at(made.id), student), "the student's page").videoDurationSeconds === 90, "still flagged with a length");
      } else expect(ok(await call("GET", `/courses/${course}/assignments`, who), "list").find((x) => x.id === made.id).videoLengthMissing === true, "the list doesn't say so");
    }
  }
});

await check("the length of a lesson's video, before its SQL file has run: lessons save, open and list as they did", async () => {
  sql("alter table course_lessons drop column video_duration_seconds; notify pgrst, 'reload schema'");
  try {
    await new Promise((r) => setTimeout(r, 1500));
    for (const extra of [{}, { videoDurationSeconds: 60 }]) {
      const made = ok(await call("POST", "/modules/mod/lessons", "tA", { title: "QX early", videoUrl: YT, requireVideoWatch: true, isPublished: true, ...extra }), "new", 201);
      expect(made.requireVideoWatch === true && made.videoLengthMissing === false, JSON.stringify(made).slice(0, 200));
      ok(await call("PATCH", `/lessons/${made.id}`, "tA", { title: "QX early 2", videoUrl: YT2, requireVideoWatch: true, ...extra }), "edit");
      ok(await call("GET", `/lessons/${made.id}`, "s1"), "the student's page");
    }
    for (const who of ["tA", "s1"]) expect(ok(await call("GET", "/courses/cA/modules", who), "outline").modules[0].items.length === (who === "tA" ? 6 : 6), "items missing");
  } finally {
    sql(readFileSync(new URL("../../../../waiting-quizzes-and-video-length.sql", import.meta.url), "utf8")); sql("notify pgrst, 'reload schema'");
    await new Promise((r) => setTimeout(r, 1500));
  }
});

process.exit(ctx.finish() ? 1 : 0);
