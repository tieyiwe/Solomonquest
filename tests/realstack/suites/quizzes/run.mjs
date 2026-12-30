// Quizzes suite: what happens to a student's work from "Start" to the mark.
// Starting (fixed questions plus bank draws), autosave, the time limit and its
// grace, late hand-ins, automatic and hand marking, the attempts limit,
// release of scores, resuming on another device, double starts and double
// hand-ins, what a student can read before starting, and who may touch an
// attempt. Time is moved by changing `started_at` in the database.
//
// Cast (plus seed-core's people): s2s studies at Alpha and Beta; stA staff at
// Alpha; sup platform supervisor; orph a student with no school; p1 parent of s1.
//
//   node suites/quizzes/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { alias } from "../../harness.mjs";
import { gw } from "../../gateway.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

const MC = (ok) => [{ id: "optA", text: "Alpha", is_correct: ok === "optA" }, { id: "optB", text: "Beta", is_correct: ok === "optB" }, { id: "optC", text: "Gamma", is_correct: ok === "optC" }];
function seedObject() {
  const S = coreSeed();
  S.profiles.push(
    { id: "s2s", role: "student", school_id: "sA", first_name: "Two", last_name: "Schools", email: "s2s@x.test" },
    { id: "stA", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "sta@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "orph", role: "student", school_id: null, first_name: "Orla", last_name: "Orphan", email: "orph@x.test" },
  );
  S.course_enrollments.push({ course_id: "cA", student_id: "s2s", status: "active" }, { course_id: "cB", student_id: "s2s", status: "active" });
  S.quizzes.push(
    // qz: timed (10 minutes), scores released at once, any number of attempts.
    { id: "qz", course_id: "cA", title: "QZ timed", is_published: true, time_limit_minutes: 10, release_scores_immediately: true, passing_score: 50 },
    // qh: untimed, scores held back, one attempt.
    { id: "qh", course_id: "cA", title: "QZ held", is_published: true, attempt_limit: 1, release_scores_immediately: false },
    // qb: two fixed questions plus two drawn from a bank of five.
    { id: "qb", course_id: "cA", title: "QZ bank", is_published: true, attempt_limit: 2, release_scores_immediately: true },
    { id: "qdraft", course_id: "cA", title: "QZ draft", is_published: false },
    { id: "qBeta", course_id: "cB", title: "QZ beta", is_published: true, release_scores_immediately: true },
  );
  const q = (id, quiz, type, question, extra, i) => ({ id, quiz_id: quiz, type, question_type: type, question, question_text: question, points: 1, order_index: i, sort_order: i, created_at: "2026-01-01T00:00:00Z", ...extra });
  S.quiz_questions.push(
    q("q1", "qz", "multiple_choice", "QX pick beta", { options: MC("optB"), correct_answer: "optB", points: 2 }, 0),
    q("q2", "qz", "true_false", "QX true?", { correct_answer: "True" }, 1),
    q("q3", "qz", "fill_blank", "QX capital", { correct_answer: "Paris" }, 2),
    q("q4", "qz", "essay", "QX essay", { points: 5 }, 3),
    q("q5", "qz", "short_answer", "QX short", { points: 2, correct_answer: "QX_secret_model_answer" }, 4),
    q("h1", "qh", "multiple_choice", "QX held mc", { options: MC("optA"), correct_answer: "optA" }, 0),
    q("h2", "qh", "true_false", "QX held tf", { correct_answer: "False" }, 1),
    q("b1", "qb", "true_false", "QX bank fixed 1", { correct_answer: "True" }, 0),
    q("b2", "qb", "true_false", "QX bank fixed 2", { correct_answer: "False" }, 1),
    q("d1", "qdraft", "true_false", "QX draft", { correct_answer: "True" }, 0),
    q("x1", "qBeta", "true_false", "QX beta", { correct_answer: "True" }, 0),
  );
  S.question_banks = [{ id: "bank", school_id: "sA", course_id: "cA", name: "QX bank" }];
  S.question_bank_questions = [1, 2, 3, 4, 5].map((n) => ({ id: `bq${n}`, bank_id: "bank", type: "multiple_choice", question: `QX drawn ${n}`, options: MC("optC"), correct_answer: "optC", points: 3, position: n }));
  S.quiz_bank_draws = [{ id: "draw", quiz_id: "qb", bank_id: "bank", draw_count: 2 }];
  // A module whose second item (quiz qlock) opens only after its lesson.
  S.quizzes.push({ id: "qlock", course_id: "cA", title: "QZ locked", is_published: true, release_scores_immediately: true });
  S.quiz_questions.push(q("l1", "qlock", "true_false", "QX locked question", { correct_answer: "True" }, 0));
  S.course_modules = [{ id: "mod", course_id: "cA", title: "QX module", position: 0, is_published: true }];
  S.course_lessons = [
    { id: "les", course_id: "cA", module_id: "mod", title: "QX lesson", is_published: true },
    { id: "lesV", course_id: "cA", module_id: "mod", title: "QX video lesson", is_published: true, video_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", require_video_watch: true },
  ];
  S.course_module_items = [
    { id: "it1", course_id: "cA", module_id: "mod", item_type: "lesson", lesson_id: "les", position: 0, is_sequential: true },
    { id: "it2", course_id: "cA", module_id: "mod", item_type: "quiz", quiz_id: "qlock", position: 1, is_sequential: true },
    { id: "it3", course_id: "cA", module_id: "mod", item_type: "lesson", lesson_id: "lesV", position: 2, is_sequential: false },
  ];
  S.lesson_completions = [];
  return S;
}

const ctx = await makeCtx({
  name: "quizzes",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    ctx.sql(`insert into school_memberships (user_id, school_id, role) values ('${q("s2s")}', '${q("sB")}', 'student')
             on conflict (user_id, school_id) do update set role = excluded.role;`);
  },
});
const { call, check, expect, ok, sql, A } = ctx;
const u = (a) => (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(a) ? a : A.toU.get(a) ?? alias(a));
const one = (q) => sql(q).trim();
const count = (q) => Number(one(q));
/** Moves an attempt's start into the past. */
const age = (attemptId, minutes, seconds = 0) => sql(`update quiz_attempts set started_at = now() - interval '${minutes} minutes ${seconds} seconds' where id = '${u(attemptId)}'`);
const start = async (who, quiz = "qz") => {
  const r = await call("POST", `/quizzes/${quiz}/attempts`, who);
  expect(r.status === 200 || r.status === 201, `start ${quiz} as ${who}: ${r.status} ${r.text.slice(0, 200)}`);
  return r.json;
};
const attemptRow = (id) => JSON.parse(one(`select row_to_json(a) from quiz_attempts a where id = '${u(id)}'`));
const RIGHT = { q1: "optB", q2: "True", q3: "  paris ", q4: "QX my essay", q5: "QX my short answer" };

// ── starting ────────────────────────────────────────────────────────────────

await check("start: the attempt carries its questions (fixed plus the bank's draw) with no answer key, the deadline and the server's clock", async () => {
  const a = await start("s1", "qb");
  expect(a.resumed === false && a.status === "in_progress", `first start: ${JSON.stringify({ r: a.resumed, s: a.status })}`);
  expect(a.questions.length === 4, `2 fixed + 2 drawn, got ${a.questions.length}`);
  const drawn = a.questions.filter((q) => /^bq/.test(q.id));
  expect(drawn.length === 2 && new Set(drawn.map((q) => q.id)).size === 2, `drawn: ${drawn.map((q) => q.id)}`);
  expect(!/correct_answer|is_correct|isCorrect/.test(JSON.stringify(a)), "the start answer holds an answer key");
  expect(!("drawn_question_ids" in a) && a.score === null, "the attempt view gives away internals or a score");
  expect(a.deadline === null, "an untimed quiz has no deadline");
  const stored = attemptRow(a.id).drawn_question_ids;
  expect(JSON.stringify(stored) === JSON.stringify(drawn.map((q) => u(q.id))), `drawn ids stored on the attempt: ${JSON.stringify(stored)}`);
  // Resume: the very same questions, in the same order.
  const again = await start("s1", "qb");
  expect(again.resumed === true && again.id === a.id, "a second start resumes the open attempt");
  expect(JSON.stringify(again.questions.map((q) => q.id)) === JSON.stringify(a.questions.map((q) => q.id)), "the resumed attempt has other questions");
  // Timed quiz: deadline = start + limit, and the server says what time it is
  // (a phone with a wrong clock would otherwise show the wrong time left).
  const t = await start("s1", "qz");
  const left = Date.parse(t.deadline) - Date.parse(t.server_time);
  expect(Number.isFinite(left) && left > 9.9 * 60000 && left <= 10 * 60000, `deadline ${t.deadline} vs server_time ${t.server_time}`);
  age(t.id, 4);
  const r = await start("s1", "qz");
  const left2 = Date.parse(r.deadline) - Date.parse(r.server_time);
  expect(r.resumed && left2 > 5.9 * 60000 && left2 <= 6 * 60000, `a reload doesn't restart the clock: ${left2}`);
});

await check("start: two bank draws differ between students but each attempt keeps its own; grading uses exactly the drawn questions", async () => {
  const a = await start("s1", "qb");
  const answers = Object.fromEntries(a.questions.map((q) => [q.id, q.type === "true_false" ? (q.id === "b1" ? "True" : "False") : "optC"]));
  // An answer to a bank question that was NOT drawn earns nothing.
  const notDrawn = ["bq1", "bq2", "bq3", "bq4", "bq5"].find((id) => !a.questions.some((q) => q.id === id));
  const r = ok(await call("PUT", `/quizzes/qb/attempts/${a.id}`, "s1", { answers: { ...answers, [notDrawn]: "optC" } }), "submit");
  expect(Number(r.earned_points) === 8 && Number(r.total_points) === 8 && r.status === "graded", `2 fixed (1 each) + 2 drawn (3 each) = 8: ${JSON.stringify({ e: r.earned_points, t: r.total_points, s: r.status })}`);
  const marked = attemptRow(a.id).graded_answers;
  expect(marked.length === 4 && !marked.some((x) => x.question_id === u(notDrawn)), "a question outside the draw was marked");
});

await check("start: only an enrolled student of the school they are working in; never a draft; parent, staff outside the course, supervisor, no-school account and the other school are refused", async () => {
  for (const who of ["s3", "sDrop", "p1", "stA", "sup", "orph", "sB1", "tB", "adminB"]) {
    const r = await call("POST", "/quizzes/qz/attempts", who);
    expect(r.status === 403 || r.status === 404 || r.status === 401, `${who} started the quiz: ${r.status} ${r.text.slice(0, 120)}`);
    const g = await call("GET", "/quizzes/qz", who);
    expect(g.status >= 400 && !/QX pick beta/.test(g.text), `${who} read the quiz: ${g.status}`);
  }
  expect(count(`select count(*) from quiz_attempts`) === 0, "an attempt was created for someone who may not take the quiz");
  const d = await call("POST", "/quizzes/qdraft/attempts", "s1");
  expect(d.status === 400 || d.status === 404, `a draft quiz was started: ${d.status}`);
  expect((await call("GET", "/quizzes/qdraft", "s1")).status === 404, "a student read a draft quiz");
  // s2s works in Alpha: Beta's quiz is taken from Beta.
  const x = await call("POST", "/quizzes/qBeta/attempts", "s2s");
  expect(x.status === 404, `Beta's quiz started from Alpha: ${x.status}`);
});

await check("before starting: a student reads the quiz's description, never its questions; a quiz locked behind a lesson gives nothing; teachers still get the key", async () => {
  const g = ok(await call("GET", "/quizzes/qz", "s1"), "quiz for the student");
  expect(Array.isArray(g.questions) && g.questions.length === 0, `questions before the attempt starts: ${JSON.stringify(g.questions).slice(0, 200)}`);
  expect(!/QX pick beta|QX essay|optB|QX_secret_model_answer|Paris/.test(JSON.stringify(g)), "the quiz answer holds question text or answers before the clock starts");
  expect(g.question_count === 5 && g.has_essay === true && g.random_question_count === 0, `counts for the start screen: ${JSON.stringify({ c: g.question_count, e: g.has_essay, r: g.random_question_count })}`);
  const b = ok(await call("GET", "/quizzes/qb", "s1"), "bank quiz");
  expect(b.question_count === 2 && b.random_question_count === 2 && b.questions.length === 0, `bank quiz counts: ${JSON.stringify({ c: b.question_count, r: b.random_question_count })}`);
  // Locked behind the lesson before it.
  const l = await call("GET", "/quizzes/qlock", "s1");
  expect(l.status === 403 && l.json?.code === "locked" && !/QX locked question/.test(l.text), `locked quiz: ${l.status} ${l.text.slice(0, 200)}`);
  expect((await call("POST", "/quizzes/qlock/attempts", "s1")).status === 403, "a locked quiz was started");
  ok(await call("POST", "/lessons/les/complete", "s1", {}), "complete the lesson");
  ok(await call("GET", "/quizzes/qlock", "s1"), "unlocked after the lesson");
  // While the attempt is open, and afterwards, the questions come from the attempt only.
  const a = await start("s1", "qz");
  expect(a.questions.length === 5 && a.questions[4].id === "q5", "the attempt has the questions");
  expect(ok(await call("GET", "/quizzes/qz", "s1"), "during").questions.length === 0, "GET /quizzes/:id hands out questions during the attempt");
  // Managers: everything, with the key.
  for (const who of ["tA", "adminA"]) {
    const t = ok(await call("GET", "/quizzes/qz", who), `quiz for ${who}`);
    expect(t.questions.length === 5 && t.questions[0].correct_answer === "optB", `${who} lost the questions or the key`);
  }
  expect((await call("GET", "/quizzes/qz", "tA2")).status === 403, "a teacher of another course read the key");
});

// ── autosave, resume ────────────────────────────────────────────────────────

await check("autosave: saved answers come back on another device; bad bodies are refused; someone else's attempt can't be saved or handed in", async () => {
  const a = await start("s1");
  ok(await call("PATCH", `/quizzes/qz/attempts/${a.id}/answers`, "s1", { answers: { q1: "optA", q4: "QX half an essay" } }), "autosave");
  const again = await start("s1");
  expect(again.resumed && again.answers.q1 === "optA" && again.answers.q4 === "QX half an essay", `resume: ${JSON.stringify(again.answers)}`);
  for (const bad of [{ answers: ["x"] }, { answers: "x" }, { answers: 7 }]) {
    const r = await call("PATCH", `/quizzes/qz/attempts/${a.id}/answers`, "s1", bad);
    expect(r.status === 400, `${JSON.stringify(bad)}: ${r.status}`);
  }
  expect(attemptRow(a.id).answers[u("q1")] === "optA", "a refused save changed the answers");
  // Long text is kept (cut at 20000), objects are dropped, numbers become text.
  ok(await call("PATCH", `/quizzes/qz/attempts/${a.id}/answers`, "s1", { answers: { q4: "x".repeat(30000), q3: 42, q2: { a: 1 } } }), "odd values");
  const row = attemptRow(a.id).answers;
  expect(row[u("q4")].length === 20000 && row[u("q3")] === "42" && !(u("q2") in row), `stored: ${JSON.stringify(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, String(v).length])))}`);
  for (const who of ["s2", "s2s", "p1", "tA2", "adminB", "sup", "orph", "stA"]) {
    const p = await call("PATCH", `/quizzes/qz/attempts/${a.id}/answers`, who, { answers: { q1: "optC" } });
    expect(p.status === 403 || p.status === 404, `${who} saved into s1's attempt: ${p.status}`);
    const s = await call("PUT", `/quizzes/qz/attempts/${a.id}`, who, { answers: { q1: "optC" } });
    expect(s.status === 403 || s.status === 404, `${who} handed in s1's attempt: ${s.status}`);
  }
  // Nobody hands in a student's attempt for them, not even their teacher
  // (no page does this; it let a teacher write the student's answers).
  for (const who of ["tA", "adminA"]) {
    const s = await call("PUT", `/quizzes/qz/attempts/${a.id}`, who, { answers: { q1: "optB" } });
    expect(s.status === 403, `${who} handed in the student's attempt with answers of their own: ${s.status}`);
  }
  expect(attemptRow(a.id).status === "in_progress" && attemptRow(a.id).answers[u("q3")] === "42", "the attempt was changed by someone else");
});

// ── time limit ──────────────────────────────────────────────────────────────

await check("time limit: saves and hand-ins count until the limit plus two minutes; after that only what was saved in time, and the answer says so", async () => {
  // Inside the grace (limit passed 90 s ago): the answers sent still count.
  const a = await start("s1");
  ok(await call("PATCH", `/quizzes/qz/attempts/${a.id}/answers`, "s1", { answers: { q1: "optA" } }), "save in time");
  age(a.id, 11, 30);
  ok(await call("PATCH", `/quizzes/qz/attempts/${a.id}/answers`, "s1", { answers: { q1: "optB" } }), "save inside the grace");
  const r = ok(await call("PUT", `/quizzes/qz/attempts/${a.id}`, "s1", { answers: RIGHT }), "hand in inside the grace");
  expect(r.submitted_late === false && Number(r.earned_points) === 4, `inside the grace: ${JSON.stringify({ l: r.submitted_late, e: r.earned_points })}`);
  // Past the grace: the save is refused with a code, the hand-in keeps the saved answers.
  const b = await start("s2");
  ok(await call("PATCH", `/quizzes/qz/attempts/${b.id}/answers`, "s2", { answers: { q1: "optB", q2: "False" } }), "save in time");
  age(b.id, 12, 5);
  const late = await call("PATCH", `/quizzes/qz/attempts/${b.id}/answers`, "s2", { answers: RIGHT });
  expect(late.status === 409 && late.json?.code === "time_up", `late save: ${late.status} ${late.text}`);
  const h = ok(await call("PUT", `/quizzes/qz/attempts/${b.id}`, "s2", { answers: RIGHT }), "late hand-in");
  expect(h.submitted_late === true, "the answer doesn't say the hand-in was late");
  expect(Number(h.earned_points) === 2 && Number(h.total_points) === 11, `only the answers saved in time count: ${h.earned_points}/${h.total_points}`);
  expect(attemptRow(b.id).answers[u("q2")] === "False" && !(u("q4") in attemptRow(b.id).answers), "late answers were stored");
});

await check("time limit: an attempt whose time ran out while the student was away is handed in from what was saved, for the teacher and the student, without waiting for the student to come back", async () => {
  const a = await start("s1");
  ok(await call("PATCH", `/quizzes/qz/attempts/${a.id}/answers`, "s1", { answers: { q1: "optB", q4: "QX essay saved before the phone died" } }), "save");
  age(a.id, 30);
  // Still open for a student inside the limit.
  const b = await start("s2");
  const list = ok(await call("GET", "/quizzes/qz/attempts", "tA"), "teacher's list");
  const mine = list.find((x) => x.id === a.id);
  expect(mine.status === "submitted" && mine.submitted_at, `the expired attempt is still "${mine.status}" for the teacher, who can't mark it`);
  expect(mine.needs_manual_grading === true && mine.answers_detail.find((d) => d.question_id === "q4")?.submitted_text === "QX essay saved before the phone died", "the saved essay isn't there to mark");
  expect(list.find((x) => x.id === b.id).status === "in_progress", "an attempt inside its time was handed in");
  ok(await call("PATCH", `/quizzes/qz/attempts/${a.id}/grade`, "tA", { scores: { q4: 4, q5: 0 } }), "mark it");
  const s = ok(await call("GET", "/quizzes/qz/attempts", "s1"), "student's list");
  expect(s.in_progress_attempt_id === null && s.attempts[0].status === "graded" && Number(s.attempts[0].earned_points) === 6, `student's view: ${JSON.stringify({ p: s.in_progress_attempt_id, s: s.attempts[0].status, e: s.attempts[0].earned_points })}`);
  // The student's own list does it too (nobody else looked first).
  const c = await start("s2s");
  age(c.id, 30);
  const own = ok(await call("GET", "/quizzes/qz/attempts", "s2s"), "own list");
  expect(own.in_progress_attempt_id === null && own.attempts[0].status !== "in_progress", `own expired attempt: ${own.attempts[0].status}`);
  // And starting again gives a new attempt, not the dead one.
  const n = await start("s2s");
  expect(n.resumed === false && n.id !== c.id && n.attempt_number === 2, `after the time ran out: ${JSON.stringify({ r: n.resumed, n: n.attempt_number })}`);
});

// ── marking ─────────────────────────────────────────────────────────────────

await check("marking: choices, true/false and fill-in are marked at once (case and spaces ignored), written answers wait for the teacher, blanks score 0", async () => {
  sql(`update quizzes set attempt_limit = 1 where id = '${u("qz")}'`); // the only attempt: the answers come with it
  const a = await start("s1");
  const r = ok(await call("PUT", `/quizzes/qz/attempts/${a.id}`, "s1", { answers: RIGHT }), "hand in");
  expect(r.status === "submitted" && r.needs_manual_grading === true, `written answers wait: ${r.status}`);
  expect(Number(r.earned_points) === 4 && Number(r.total_points) === 11 && Number(r.score) === 36.36, `auto marks 4/11: ${r.earned_points}/${r.total_points} ${r.score}`);
  const by = Object.fromEntries(r.question_results.map((x) => [x.question_id, x]));
  expect(by.q1.is_correct === true && by.q2.is_correct === true && by.q3.is_correct === true && by.q4.is_correct === null, `per question: ${JSON.stringify(by)}`);
  expect(by.q1.correct_answer === "optB" && by.q5.correct_answer === null, "the model answer of a hand-marked question was shown, or the key of a marked one is missing");
  expect(!/QX_secret_model_answer/.test(JSON.stringify(r)), "the teacher's model answer was returned to the student");
  // Wrong and blank answers.
  const b = await start("s2");
  const w = ok(await call("PUT", `/quizzes/qz/attempts/${b.id}`, "s2", { answers: { q1: "optA", q2: "", q3: "London", q4: "   " } }), "hand in");
  expect(Number(w.earned_points) === 0 && w.status === "graded", `all wrong or blank needs no teacher: ${w.earned_points} ${w.status}`);
  expect(w.passed !== true, "a 0 was marked as passed");
});

await check("a live quiz the teacher works on: a half-written question is neither asked nor marked, one added after a student started doesn't count against them", async () => {
  // The builder saves a blank question first and fills it in while the teacher types.
  const add = async (body, quiz = "qh") => { const r = await call("POST", `/quizzes/${quiz}/questions`, "tA", body); expect(r.status === 200 || r.status === 201, `add: ${r.status} ${r.text.slice(0, 200)}`); return r.json.id; };
  const sam = await start("s1", "qh");
  const n = await add({ type: "multiple_choice", question: "" });
  const all = { h1: "optA", h2: "False" };
  const sue = await start("s2", "qh");
  expect(sue.questions.length === 2, `Sue is asked ${sue.questions.length} questions, one of them blank`);
  ok(await call("PUT", `/quizzes/qh/attempts/${sue.id}`, "s2", { answers: all }), "Sue hands in");
  expect(Number(attemptRow(sue.id).score) === 100, `Sue answered everything right and has ${attemptRow(sue.id).score}`);
  // Now it is finished. Sam started before it was there: his page never showed it.
  sql(`update quiz_attempts set started_at = now() - interval '1 second' where id = '${u(sam.id)}'; update quiz_questions set created_at = now() where id = '${u(n)}'`);
  ok(await call("PUT", `/quizzes/qh/questions/${n}`, "tA", { question: "New one?", options: MC("optB"), correct_answer: "optB" }), "the teacher finishes it");
  ok(await call("PUT", `/quizzes/qh/attempts/${sam.id}`, "s1", { answers: all }), "Sam hands in");
  expect(Number(attemptRow(sam.id).score) === 100, `Sam answered everything he was asked and has ${attemptRow(sam.id).score}`);
  // Whoever starts from now on gets it.
  await new Promise((r) => setTimeout(r, 1100));
  const s2 = await start("s2s", "qh");
  expect(s2.questions.length === 3, `who starts later is asked ${s2.questions.length} of 3`);
});

await check("a question saved blank before a student started and finished while they are at it isn't counted against them; one being reworded as they hand in still counts; the start page counts what is asked", async () => {
  const n = ok(await call("POST", "/quizzes/qh/questions", "tA", { type: "multiple_choice", question: "" }), "blank", 201).id;
  expect(ok(await call("GET", "/quizzes/qh", "s1"), "start page").question_count === 2, "the start page counts the unwritten question");
  const sam = await start("s1", "qh");
  expect(sam.questions.length === 2, `asked ${sam.questions.length}`);
  ok(await call("PUT", `/quizzes/qh/questions/${n}`, "tA", { question: "New one?", options: MC("optB"), correct_answer: "optB" }), "finished meanwhile");
  const again = await start("s1", "qh");
  expect(again.resumed && again.questions.length === 2, `after a reload: ${again.questions.length} questions`);
  // The teacher has emptied a question's text to write it anew when Sam hands in.
  ok(await call("PUT", "/quizzes/qh/questions/h1", "tA", { question: "" }), "reworded");
  const list = ok(await call("GET", "/quizzes/qh/attempts", "tA"), "teacher's list").find((x) => x.id === sam.id);
  expect(list.answers_detail.length === 0 && !list.graded_answers, "an open attempt shows marks");
  const r = ok(await call("PUT", `/quizzes/qh/attempts/${sam.id}`, "s1", { answers: { h1: "optA", h2: "False" } }), "hand in");
  const row = attemptRow(sam.id);
  expect(Number(row.score) === 100 && row.graded_answers.length === 2, `everything he was asked is right: ${row.score}, ${row.graded_answers.length} marked, ${r.status}`);
});

await check("a bank with unfinished questions: they are never drawn; a quiz with nothing finished in it can't be started", async () => {
  sql(`update question_bank_questions set correct_answer = null, options = null where id in ('${u("bq1")}', '${u("bq2")}'); update question_bank_questions set question = ' ' where id = '${u("bq3")}'`);
  for (const who of ["s1", "s2", "s2s"]) {
    const a = await start(who, "qb"), drawn = a.questions.filter((q) => /^bq/.test(q.id)).map((q) => q.id).sort();
    expect(drawn.join() === "bq4,bq5", `${who} drew ${drawn}`);
  }
  sql(`update quiz_questions set question = '', question_text = '' where quiz_id = '${u("qh")}'`);
  const r = await call("POST", "/quizzes/qh/attempts", "s1");
  expect(r.status === 409 && r.json.code === "no_questions" && count(`select count(*) from quiz_attempts where quiz_id = '${u("qh")}'`) === 0, `a quiz of blank questions: ${r.status}`);
});

await check("marking by hand: only the course's teacher or the school's admin, within the question's points, never an auto-marked question, and the total follows", async () => {
  const a = await start("s1");
  ok(await call("PUT", `/quizzes/qz/attempts/${a.id}`, "s1", { answers: RIGHT }), "hand in");
  const g = (who, scores) => call("PATCH", `/quizzes/qz/attempts/${a.id}/grade`, who, { scores });
  for (const who of ["s1", "s2", "p1", "tA2", "tB", "adminB", "stA", "sup", "orph"]) {
    const r = await g(who, { q4: 5 });
    expect(r.status === 403 || r.status === 404, `${who} marked the attempt: ${r.status}`);
  }
  for (const [scores, why] of [[{ q4: 6 }, "over the points"], [{ q4: -1 }, "negative"], [{ q4: "abc" }, "not a number"], [{ q1: 2 }, "an auto-marked question"], [{ bq1: 1 }, "a question of another quiz"]]) {
    const r = await g("tA", scores);
    expect(r.status === 400, `${why}: ${r.status}`);
  }
  expect(attemptRow(a.id).status === "submitted" && Number(attemptRow(a.id).earned_points) === 4, "a refused mark changed the attempt");
  const half = ok(await g("tA", { q4: 3.5 }), "first mark");
  expect(half.status === "submitted" && half.needs_manual_grading === true && Number(half.earned_points) === 7.5, `one of two marked: ${half.status} ${half.earned_points}`);
  const full = ok(await g("adminA", { q5: 2 }), "second mark");
  expect(full.status === "graded" && Number(full.earned_points) === 9.5 && Number(full.score) === 86.36, `both marked: ${full.status} ${full.earned_points} ${full.score}`);
  // Changing a mark afterwards keeps the other one.
  const changed = ok(await g("tA", { q4: 5 }), "change a mark");
  expect(Number(changed.earned_points) === 11 && changed.status === "graded", `changed: ${changed.earned_points}`);
  // An attempt still being taken can't be marked.
  const b = await start("s2");
  expect((await call("PATCH", `/quizzes/qz/attempts/${b.id}/grade`, "tA", { scores: { q4: 1 } })).status === 409, "an open attempt was marked");
});

// ── release of scores ───────────────────────────────────────────────────────

await check("held scores: the student sees neither score nor key at hand-in or in their list; the teacher does; releasing shows them", async () => {
  const a = await start("s1", "qh");
  const r = ok(await call("PUT", `/quizzes/qh/attempts/${a.id}`, "s1", { answers: { h1: "optA", h2: "True" } }), "hand in");
  expect(r.score === null && r.earned_points === null && r.total_points === null && r.passed === null && r.max_score === null && r.percentage === null, `held score shown: ${JSON.stringify(r).slice(0, 300)}`);
  expect(r.question_results.length === 0 && !("graded_answers" in r) && !/optA"?,?"is_correct|correct_answer":"/.test(JSON.stringify(r)), "the key or per-question marks were shown");
  const list = ok(await call("GET", "/quizzes/qh/attempts", "s1"), "own list");
  expect(list.scores_released === false && list.attempts[0].score === null && !("graded_answers" in list.attempts[0]), "the list shows a held score");
  const t = ok(await call("GET", "/quizzes/qh/attempts", "tA"), "teacher's list");
  expect(Number(t[0].earned_points) === 1 && t[0].student_name === "Sam One", `teacher's view: ${t[0].earned_points} ${t[0].student_name}`);
  ok(await call("PUT", "/quizzes/qh", "tA", { release_scores_immediately: true }), "release");
  const after = ok(await call("GET", "/quizzes/qh/attempts", "s1"), "own list after release");
  expect(after.scores_released === true && Number(after.attempts[0].earned_points) === 1 && Number(after.attempts[0].total_points) === 2, `after release: ${JSON.stringify(after.attempts[0]).slice(0, 200)}`);
});

/** Anything that tells a student which answer is right, or which of theirs was. */
const telling = (x) => /"correct_answer":"|"is_correct":(true|false)|isCorrect|QX_why|QX_secret/.test(JSON.stringify(x));

await check("correct answers: only after the last allowed attempt, wherever the student looks; the score and their own answers are there all along", async () => {
  sql(`update quiz_questions set explanation = 'QX_why it is so' where quiz_id in ('${u("qb")}', '${u("qz")}', '${u("qBeta")}')`);
  const wrong = (a) => Object.fromEntries(a.questions.map((q) => [q.id, q.type === "true_false" ? (q.id === "b1" ? "False" : "True") : "optA"]));
  // First of two: nothing tells, not at the start, the hand-in, the list, the quiz or the quiz list.
  const a = await start("s1", "qb");
  const r = ok(await call("PUT", `/quizzes/qb/attempts/${a.id}`, "s1", { answers: wrong(a) }), "hand in 1");
  const everywhere = async () => [ok(await call("GET", "/quizzes/qb/attempts", "s1"), "list"), ok(await call("GET", "/quizzes/qb", "s1"), "quiz"), ok(await call("GET", "/quizzes?course_id=cA", "s1"), "quizzes")];
  const looks = [a, r, ...(await everywhere())];
  expect(!looks.some(telling), `told before the last attempt: ${looks.map(telling)}`);
  const list = looks[2];
  expect(r.answers_available === false && list.answers_available === false && list.review === null && r.question_results.length === 0, "said to be there already");
  expect(Number(list.attempts[0].total_points) === 8 && Number(r.earned_points) === 0 && Object.keys(list.attempts[0].answers).length === 4 && list.attempts[0].graded_answers.every((g) => !("score" in g)), `score and own answers: ${JSON.stringify(list.attempts[0]).slice(0, 300)}`);
  // While the last one is open: still nothing, also of the first.
  const b = await start("s1", "qb");
  expect(!telling(b) && !(await everywhere()).some(telling), "told while the last attempt was open");
  const last = ok(await call("PUT", `/quizzes/qb/attempts/${b.id}`, "s1", { answers: wrong(b) }), "hand in 2");
  expect(last.answers_available === true && last.question_results.length === 4 && last.question_results.every((x) => x.is_correct === false && x.correct_answer) && last.question_results.some((x) => x.explanation === "QX_why it is so"), `after the last: ${JSON.stringify(last.question_results)}`);
  const after = ok(await call("GET", "/quizzes/qb/attempts", "s1"), "list");
  expect(after.review.questions.length === 4 && after.review.results.every((x) => x.correct_answer && x.submitted_answer) && !/correct/i.test(JSON.stringify(after.review.questions)), `the review later: ${JSON.stringify(after.review).slice(0, 400)}`);
  expect(JSON.stringify(after.review.questions.map((q) => q.id).sort()) === JSON.stringify(b.questions.map((q) => q.id).sort()), "the review is of the questions they were asked");
  // A classmate with attempts left, a second attempt granted, and the quiz taken back for a while: closed.
  const c = await start("s2", "qb"); ok(await call("PUT", `/quizzes/qb/attempts/${c.id}`, "s2", { answers: wrong(c) }), "hand in");
  expect(!telling(ok(await call("GET", "/quizzes/qb/attempts", "s2"), "a classmate's list")), "a classmate with an attempt left was told");
  sql(`update quizzes set is_published = false where id = '${u("qb")}'`);
  expect(!telling((await call("GET", "/quizzes/qb/attempts", "s2")).json), "taken back for a while: told");
  ok(await call("PUT", "/quizzes/qb", "tA", { is_published: true, attempt_limit: 3 }), "one more for all");
  expect(!telling(ok(await call("GET", "/quizzes/qb/attempts", "s1"), "list")), "told with an attempt left again");
  // The teacher always sees the key; a parent and someone from the other school see nothing at all.
  expect(telling(ok(await call("GET", "/quizzes/qb/attempts", "tA"), "teacher's list")), "the teacher lost the marks");
  for (const who of ["p1", "sup", "orph", "sB1", "tB", "adminB"]) { const x = await call("GET", "/quizzes/qb/attempts", who); expect(x.status >= 400 && !telling(x.json), `${who}: ${x.status}`); }
});

await check("correct answers: never by themselves with unlimited attempts, nor while the score is held; the limit set later opens them; not known how many are used: closed", async () => {
  const a = await start("s1"); // qz: unlimited
  const r = ok(await call("PUT", `/quizzes/qz/attempts/${a.id}`, "s1", { answers: { q1: "optA", q2: "False", q3: "Rome", q4: "QX mine" } }), "hand in");
  sql(`update quizzes set due_date = now() - interval '1 day' where id = '${u("qz")}'`);
  const list = ok(await call("GET", "/quizzes/qz/attempts", "s1"), "list");
  expect(!telling(r) && !telling(list) && Number(r.earned_points) === 0 && list.attempts[0].waiting_for_mark === true, `unlimited: ${JSON.stringify(list).slice(0, 300)}`);
  ok(await call("PATCH", `/quizzes/qz/attempts/${a.id}/grade`, "tA", { scores: { q4: 3 } }), "mark it");
  const marked = ok(await call("GET", "/quizzes/qz/attempts", "s1"), "list").attempts[0];
  expect(!telling(marked) && Number(marked.graded_answers.find((g) => g.question_id === "q4").score) === 3 && marked.waiting_for_mark === false, "the teacher's own mark is theirs to see");
  ok(await call("PUT", "/quizzes/qz", "tA", { attempt_limit: 1 }), "a limit at last");
  const open = ok(await call("GET", "/quizzes/qz/attempts", "s1"), "list");
  expect(open.review.results.find((x) => x.question_id === "q1").correct_answer === "optB" && !/QX_secret_model_answer/.test(JSON.stringify(open)), "with a limit, used up");
  // Held: one attempt of one, but the score isn't out.
  const h = await start("s1", "qh");
  const held = ok(await call("PUT", `/quizzes/qh/attempts/${h.id}`, "s1", { answers: { h1: "optA", h2: "True" } }), "hand in");
  expect(!telling(held) && !telling(ok(await call("GET", "/quizzes/qh/attempts", "s1"), "list")), "a held quiz gave its answers");
  ok(await call("PUT", "/quizzes/qh", "tA", { release_scores_immediately: true }), "release");
  expect(ok(await call("GET", "/quizzes/qh/attempts", "s1"), "list").review.results.length === 2, "released: the review");
  // The other school's student, their own quiz there; and the count of attempts not to be had.
  sql(`update quizzes set attempt_limit = 1, release_scores_immediately = true where id = '${u("qBeta")}'`);
  const b = await start("sB1", "qBeta");
  ctx.allow500?.();
  gw.failRest = (m, p) => m === "GET" && /quiz_attempts\?select=id%2Cstatus|quiz_attempts\?select=id,status/.test(p);
  const blind = await call("PUT", `/quizzes/qBeta/attempts/${b.id}`, "sB1", { answers: {} });
  gw.failRest = null;
  expect(blind.status === 200 && blind.json.answers_available === false && !telling(blind.json), `not known: ${blind.status} ${blind.text.slice(0, 200)}`);
  expect(ok(await call("GET", "/quizzes/qBeta/attempts", "sB1"), "list").answers_available === true, "opened again: there");
});

// ── limits and races ────────────────────────────────────────────────────────

await check("attempts limit: counted one after another, and an open attempt can always be resumed", async () => {
  const a = await start("s1", "qb");
  ok(await call("PUT", `/quizzes/qb/attempts/${a.id}`, "s1", { answers: {} }), "hand in 1");
  const b = await start("s1", "qb");
  expect(b.attempt_number === 2 && b.resumed === false, `second attempt: ${b.attempt_number}`);
  const info = ok(await call("GET", "/quizzes/qb/attempts", "s1"), "list");
  expect(info.attempts_used === 2 && info.remaining_attempts === 0 && info.in_progress_attempt_id === b.id, `summary: ${JSON.stringify({ u: info.attempts_used, r: info.remaining_attempts })}`);
  expect((await start("s1", "qb")).id === b.id, "the open attempt can't be resumed once the limit is reached");
  ok(await call("PUT", `/quizzes/qb/attempts/${b.id}`, "s1", { answers: {} }), "hand in 2");
  const c = await call("POST", "/quizzes/qb/attempts", "s1");
  expect(c.status === 400 && /limit/i.test(c.json?.error ?? "") && c.json?.code === "attempt_limit", `third attempt: ${c.status} ${c.text}`);
  expect(count(`select count(*) from quiz_attempts where quiz_id = '${u("qb")}'`) === 2, "a third attempt exists");
});

await check("double start: ten starts at the same moment (two tabs, a double tap) make one attempt, and never more than the limit allows", async () => {
  const many = await Promise.all(Array.from({ length: 10 }, () => call("POST", "/quizzes/qh/attempts", "s1")));
  const ids = new Set(many.filter((r) => r.status < 300).map((r) => r.json.id));
  expect(many.every((r) => r.status === 200 || r.status === 201), `statuses: ${many.map((r) => r.status)}`);
  const rows = count(`select count(*) from quiz_attempts where quiz_id = '${u("qh")}' and student_id = '${u("s1")}'`);
  expect(rows === 1 && ids.size === 1, `${rows} attempts created (${ids.size} ids) for a quiz that allows 1`);
  expect(many.filter((r) => r.status === 201).length === 1, `"created" answered ${many.filter((r) => r.status === 201).length} times`);
  // Same on a quiz with bank draws and a limit of 2: one open attempt, one draw.
  const bank = await Promise.all(Array.from({ length: 8 }, () => call("POST", "/quizzes/qb/attempts", "s2")));
  expect(count(`select count(*) from quiz_attempts where quiz_id = '${u("qb")}' and student_id = '${u("s2")}'`) === 1, "several attempts (and several draws of questions) for one start");
  expect(new Set(bank.map((r) => JSON.stringify(r.json.questions.map((q) => q.id)))).size === 1, "the tabs got different questions");
  // After handing in the last allowed attempt, a burst of starts gets nothing.
  const [id] = [...ids];
  ok(await call("PUT", `/quizzes/qh/attempts/${id}`, "s1", { answers: {} }), "hand in");
  const burst = await Promise.all(Array.from({ length: 6 }, () => call("POST", "/quizzes/qh/attempts", "s1")));
  expect(burst.every((r) => r.status === 400), `starts past the limit: ${burst.map((r) => r.status)}`);
  expect(count(`select count(*) from quiz_attempts where quiz_id = '${u("qh")}' and student_id = '${u("s1")}'`) === 1, "an attempt past the limit");
});

await check("double hand-in: one counts; the rest are told it is already handed in (by code) and change nothing", async () => {
  const a = await start("s1");
  const many = await Promise.all([RIGHT, { q1: "optA" }, {}, RIGHT].map((answers) => call("PUT", `/quizzes/qz/attempts/${a.id}`, "s1", { answers })));
  const wins = many.filter((r) => r.status === 200);
  expect(wins.length === 1, `${wins.length} hand-ins accepted: ${many.map((r) => r.status)}`);
  expect(many.filter((r) => r.status === 409).every((r) => r.json?.code === "already_submitted"), `the refusals carry no code: ${many.map((r) => r.json?.code)}`);
  const before = attemptRow(a.id);
  const again = await call("PUT", `/quizzes/qz/attempts/${a.id}`, "s1", { answers: RIGHT });
  expect(again.status === 409 && again.json?.code === "already_submitted", `a later hand-in: ${again.status}`);
  const save = await call("PATCH", `/quizzes/qz/attempts/${a.id}/answers`, "s1", { answers: RIGHT });
  expect(save.status === 409 && save.json?.code === "already_submitted", `a save after hand-in: ${save.status} ${save.text}`);
  expect(JSON.stringify(attemptRow(a.id)) === JSON.stringify(before), "the handed-in attempt changed");
});

// ── lessons ─────────────────────────────────────────────────────────────────

await check("lesson with a video that must be watched: 'mark as done' without watching is refused; finishing the video completes it", async () => {
  ok(await call("POST", "/lessons/les/complete", "s1", {}), "a plain lesson is marked done by hand");
  for (const body of [{}, { source: "manual" }, { source: "x" }]) {
    const r = await call("POST", "/lessons/lesV/complete", "s1", body);
    expect(r.status === 403 && r.json?.code === "video_required", `${JSON.stringify(body)}: ${r.status} ${r.text.slice(0, 160)}`);
  }
  expect(count(`select count(*) from lesson_completions where lesson_id = '${u("lesV")}'`) === 0, "the lesson was completed without the video");
  const v = ok(await call("POST", "/lessons/lesV/complete", "s1", { source: "video" }), "after the video");
  expect(v.completed === true && one(`select source from lesson_completions where lesson_id = '${u("lesV")}'`) === "video", "the watched video didn't complete the lesson");
});

process.exit(ctx.finish() ? 1 : 0);
