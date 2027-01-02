import { learnerIdOf } from "../lib/assistContext";
import { noteFamilyMark, refuseOwnRecord } from "../lib/ownRecords";
import { hiddenAnswers, hiddenAnswersOr503, type HiddenAnswers, QUIZ_TO_TAKE, refuseQuizToTake, TIME_LIMIT_GRACE_MS, withoutAnswers } from "../lib/quizAnswers";
import { waitingQuizzesOf, waitsForMark } from "../lib/quizMarks";
import { deleteWork } from "../lib/deletedWork";
import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { again, must } from "../lib/must";
import { resultsNotCounted } from "../lib/gradingEngine";
import { STUDENT_LEFT, studentsNow, teacherOfFormerStudent } from "../lib/courseLeavers";
import { courseHere } from "../lib/courseAccess";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { lockedItemError, lockedItems } from "../lib/courseProgress";
import { MARKED_MEANWHILE } from "../lib/gradingEngine";
import { invalidatePendingCertificates, maybeIssueCertificate } from "../lib/certificates";
import { dispatchNotifications, studentAndParentRecipients, parentsToTell, parentLinkForChild } from "../lib/notifyAudience";
import { formatNumberL, formatPercentL, msg, t } from "../i18n";
import { logger } from "../lib/logger";
import { callerMayUse, featureOffBody } from "../lib/roleFeatures";
import { logPlatformAction } from "../lib/auditLog";

/**
 * Scores on a quiz that held them back (release_scores_immediately=false)
 * were just released: notify every student with a submitted attempt, plus
 * their linked parents. Runs in the background.
 */
async function notifyQuizScoresReleased(quizId: string, quizTitle: string, actorId: string | undefined): Promise<void> {
  const attempts = await again(async () =>
    must(await supabaseAdmin.from("quiz_attempts").select("student_id").eq("quiz_id", quizId).in("status", ["submitted", "graded"])));
  const studentIds = Array.from(new Set((attempts ?? []).map((a) => a.student_id as string).filter(Boolean)));
  if (studentIds.length === 0) return;
  const recipients = await studentAndParentRecipients(studentIds, () => "/dashboard/student/quizzes");
  dispatchNotifications({
    recipients,
    type: "quiz_scores_released",
    category: "grades",
    title: msg("notifications.quiz_scores_released.title", { title: quizTitle }),
    body: msg("notifications.quiz_scores_released.body"),
    excludeUserId: actorId ?? null,
    metadata: { quizId },
    courseId: await quizCourseId(quizId),
    membersOnly: true,
    // Release pressed twice (or two tabs): one notice.
    dedupeKey: `quiz_released:${quizId}`,
    dedupeWindowSeconds: 600,
  });
}

async function quizCourseId(quizId: string): Promise<string | null> {
  const data = await again(async () => must(await supabaseAdmin.from("quizzes").select("course_id").eq("id", quizId).maybeSingle()));
  return (data?.course_id as string | null | undefined) ?? null;
}
import { AUTO_GRADE_TYPES, drawQuestionsForQuiz, drawnIdsOf, loadBankQuestionsAsQuizRows, questionProblem } from "../lib/questionBanks";
import {
  isNotOpenYet,
  notOpenRefusal,
  parseAvailableFromInput,
  parseDueDateInput,
  scheduleError,
  resetOpenNoticeIfNeeded,
  announceIfOpen,
  lockQuizRow,
  lockedQuizRow,
} from "../lib/availability";

/** Columns added by assignment-start-dates.sql (quizzes had no due date). */
const QUIZ_SCHEDULE_COLUMNS = ["available_from", "due_date", "open_notified_at"];

/**
 * Writes a quiz row. Before assignment-start-dates.sql the schedule columns
 * don't exist: the write is retried without them when they are empty, and
 * refused (instead of silently dropping a start or due date) when not.
 */
async function writeQuiz(
  op: (row: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }>,
  row: Record<string, unknown>
): Promise<{ data: any; error: { message: string } | null; code?: string }> {
  const result = await op(row);
  if (result.error && /available_from|open_notified_at|due_date/.test(result.error.message)) {
    if (row.available_from || row.due_date) {
      return { data: null, error: { message: "Start and due dates need the assignment-start-dates.sql migration; ask your administrator to run it" }, code: "start_dates_unavailable" };
    }
    const rest = Object.fromEntries(Object.entries(row).filter(([k]) => !QUIZ_SCHEDULE_COLUMNS.includes(k)));
    if (Object.keys(rest).length === 0) return { data: null, error: null };
    return op(rest);
  }
  return result;
}

/** Start / due dates from a quiz create or update body. */
function parseQuizSchedule(body: Record<string, unknown>): { row: Record<string, unknown>; error?: string } {
  const row: Record<string, unknown> = {};
  const start = parseAvailableFromInput(body);
  if (start.error) return { row, error: start.error };
  if (start.value !== undefined) row.available_from = start.value;
  const due = parseDueDateInput(body);
  if (due.error) return { row, error: due.error };
  if (due.value !== undefined) row.due_date = due.value;
  return { row };
}

const router: IRouter = Router();

function isTeacherOrAdmin(role?: string): boolean {
  return role === "teacher" || role === "admin" || role === "super_admin";
}

/**
 * Confirms the caller may manage the quiz's course: a teacher must own it,
 * an admin must be in the same school, super_admin always passes. Every
 * mutation route in this file previously checked only the caller's ROLE
 * ("is this a teacher or admin?"), never that the quiz's course actually
 * belonged to them — any teacher/admin account in any school could edit
 * questions (including correct_answer), delete, or publish/unpublish any
 * OTHER school's quiz just by knowing/guessing its id.
 */
export async function assertCanManageQuiz(
  quizIdParam: string | string[],
  userId: string | undefined,
  role: string | undefined,
  activeSchoolId: string | null | undefined,
): Promise<{ ok: true; courseId: string } | { ok: false; status: number; error: string }> {
  const quizId = Array.isArray(quizIdParam) ? quizIdParam[0] : quizIdParam;
  const { data: quiz } = await supabaseAdmin
    .from("quizzes")
    .select("course_id")
    .eq("id", quizId)
    .single();
  if (!quiz) return { ok: false, status: 404, error: "Quiz not found" };

  const { data: course } = await supabaseAdmin
    .from("courses")
    .select("teacher_id, school_id")
    .eq("id", quiz.course_id as string)
    .single();
  if (!course) return { ok: false, status: 404, error: "Course not found" };

  if (role === "super_admin") return { ok: true, courseId: quiz.course_id as string };
  if (role === "admin") {
    // The school the request acts in (req.schoolId), never re-read from the profile row.
    return !!activeSchoolId && activeSchoolId === course.school_id
      ? { ok: true, courseId: quiz.course_id as string }
      : { ok: false, status: 403, error: "Forbidden" };
  }
  if (role !== "teacher" || course.teacher_id !== userId) return { ok: false, status: 403, error: "You do not teach this course" };
  // Their course in another of their schools: managed from that school.
  return activeSchoolId && course.school_id === activeSchoolId
    ? { ok: true, courseId: quiz.course_id as string }
    : { ok: false, status: 404, error: "Quiz not found" };
}

/**
 * Course-level access check for the two GET routes below (list quizzes for
 * a course, fetch a single quiz to take/edit) — neither previously checked
 * that the caller has any relationship to the course at all, so any
 * authenticated user in any school could list or fetch any other school's
 * quizzes, including the raw correct_answer on every question, just by
 * supplying/guessing a course_id or quiz id.
 */
async function assertCourseAccess(
  courseId: string,
  userId: string | undefined,
  role: string | undefined,
  activeSchoolId: string | null | undefined,
): Promise<{ ok: true; isManager: boolean } | { ok: false; status: number; error: string }> {
  const { data: course } = await supabaseAdmin
    .from("courses")
    .select("teacher_id, school_id")
    .eq("id", courseId)
    .single();
  if (!course) return { ok: false, status: 404, error: "Course not found" };

  if (role === "super_admin") return { ok: true, isManager: true };
  // Only from the course's own school (see course-modules.ts).
  if (!activeSchoolId || course.school_id !== activeSchoolId) return { ok: false, status: 403, error: "Forbidden" };

  if (role === "admin") {
    if (activeSchoolId && activeSchoolId === course.school_id) return { ok: true, isManager: true };
    return { ok: false, status: 403, error: "Forbidden" };
  }

  if (role === "teacher") {
    if (course.teacher_id === userId) return { ok: true, isManager: true };
    return { ok: false, status: 403, error: "You do not teach this course" };
  }

  // Student/staff: must be actively enrolled in the course.
  const { data: enrollment } = await supabaseAdmin
    .from("course_enrollments")
    .select("course_id")
    .eq("course_id", courseId)
    .eq("student_id", learnerIdOf(userId))
    .eq("status", "active")
    .maybeSingle();

  if (!enrollment) return { ok: false, status: 403, error: "You are not enrolled in this course" };
  return { ok: true, isManager: false };
}

/** Strips answer keys from questions for non-managers (students taking the quiz). */
export function sanitizeQuestionsForStudent(questions: Record<string, unknown>[]): Record<string, unknown>[] {
  return questions.map(withoutAnswers);
}

const QUIZ_QUESTION_TYPES = new Set(["multiple_choice", "true_false", "short_answer", "essay", "fill_blank"]);

/** Positive whole number up to `max`, or null for "none"; undefined when absent. */
function optionalLimit(v: unknown, max: number): { value?: number | null; error?: boolean } {
  if (v === undefined) return {};
  if (v === null || v === "" || v === 0) return { value: null };
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isInteger(n) || n < 1 || n > max) return { error: true };
  return { value: n };
}

/** Validates a question body; returns the columns to write or an error. */
function parseQuestionInput(body: Record<string, unknown>, mode: "create" | "update"): { row: Record<string, unknown>; error?: string } {
  const row: Record<string, unknown> = {};
  const { type, question, options, correct_answer, points, order_index } = body;
  if (type !== undefined || mode === "create") {
    if (typeof type !== "string" || !QUIZ_QUESTION_TYPES.has(type)) return { row, error: "type must be one of multiple_choice, true_false, short_answer, essay, fill_blank" };
    row.type = type;
  }
  // The builder saves a blank question first and fills it in as the teacher
  // types, so text and answer may be empty here; publishing checks them.
  if (question !== undefined || mode === "create") {
    if (question !== undefined && question !== null && typeof question !== "string") return { row, error: "question must be text" };
    row.question = typeof question === "string" ? question.slice(0, 5000) : "";
  }
  if (options !== undefined) {
    if (options !== null && !Array.isArray(options)) return { row, error: "options must be a list" };
    row.options = options ?? null;
  }
  if (correct_answer !== undefined) row.correct_answer = correct_answer ?? null;
  if (points !== undefined || mode === "create") {
    const n = points === undefined || points === null || points === "" ? 1 : Number(points);
    if (!Number.isInteger(n) || n < 0 || n > 1000) return { row, error: "points must be a whole number between 0 and 1000" };
    row.points = n;
  }
  // No order_index on create: the route puts the question last.
  if (order_index !== undefined && order_index !== null) {
    const n = Number(order_index);
    if (!Number.isInteger(n)) return { row, error: "order_index must be a whole number" };
    row.order_index = n;
  }
  return { row };
}

/**
 * Why this quiz can't be published yet, or null. Publishing used to accept a
 * quiz with no questions, blank questions, or auto-graded questions with no
 * correct answer marked (every student then scored 0 on them).
 */
async function publishProblem(quizId: string): Promise<{ code: string; error: string } | null> {
  const questions = must(await supabaseAdmin.from("quiz_questions").select("*").eq("quiz_id", quizId));
  const { data: draws, error: drawsError } = await supabaseAdmin.from("quiz_bank_draws").select("id").eq("quiz_id", quizId);
  const hasDraws = !drawsError && (draws ?? []).length > 0;
  if ((questions ?? []).length === 0 && !hasDraws) return { code: "no_questions", error: "Add at least one question before publishing" };
  for (const q of questions ?? []) {
    const text = String(q.question ?? q.question_text ?? "").trim();
    const code = questionProblem(q);
    if (code === "blank_question") return { code, error: "Every question needs text before publishing" };
    if (code === "missing_answer") return { code, error: `Mark the correct answer for "${text.slice(0, 60)}" before publishing` };
    if (code === "missing_options") return { code, error: `"${text.slice(0, 60)}" needs at least two answer choices` };
  }
  return null;
}

/**
 * Whether students may see their scores on this quiz yet. Only
 * release_scores_immediately counts: the legacy show_results_immediately
 * column (supabase-schema-extended.sql, default true, never written by the
 * app) is missing on most databases and would otherwise release held scores.
 */
function scoresReleased(quiz: Record<string, unknown> | null | undefined): boolean {
  return quiz?.release_scores_immediately === true;
}

/**
 * Whether a student may see the correct answers (owner's decision,
 * 2026-12-30): after their last allowed attempt, once the scores are out.
 * Without an attempt limit there is always another attempt, so never by
 * itself. A due date doesn't end it (late attempts are taken), and neither
 * does taking the quiz back for a while. `attempts` are all of theirs.
 */
function answersOpen(quiz: Record<string, unknown> | null | undefined, attempts: Record<string, unknown>[]): boolean {
  const limit = Number(quiz?.attempt_limit ?? 0);
  return scoresReleased(quiz) && limit > 0 && attempts.length >= limit && !attempts.some((a) => a.status === "in_progress");
}

/**
 * A student's view of their own attempt: scores only once released, and which
 * answers were right only once they may see the correct ones (a wrong "True"
 * says it is "False", and a choice left out is one less to try next time).
 */
function studentAttemptView(attempt: Record<string, unknown>, released: boolean, answers = false): Record<string, unknown> {
  const { graded_answers, score, earned_points, total_points, passed, drawn_question_ids, ...rest } = attempt;
  void drawn_question_ids;
  const marks = attempt.status === "in_progress" || !Array.isArray(graded_answers) ? null : (graded_answers as Record<string, unknown>[]);
  return released
    ? {
        ...rest,
        graded_answers: answers ? marks : marks?.map((g) => (g.manual === true ? g : { question_id: g.question_id, submitted_answer: g.submitted_answer ?? null, max_score: g.max_score ?? null })) ?? null,
        score, earned_points, total_points, passed, scores_released: true, waiting_for_mark: waitsForMark(attempt),
      }
    : { ...rest, score: null, earned_points: null, total_points: null, passed: null, scores_released: false };
}

/**
 * The questions of one attempt (fixed + bank-drawn), with answer keys. Throws
 * when they can't be read: an attempt handed in at that moment was marked
 * against no questions, 0 out of 0 and finished, and couldn't be sent again.
 */
async function attemptQuestions(quizId: string, attempt: Record<string, unknown>): Promise<Record<string, unknown>[]> {
  const fixed = must(await supabaseAdmin
    .from("quiz_questions")
    .select("*")
    .eq("quiz_id", quizId)
    .order("order_index", { ascending: true })
    .order("created_at", { ascending: true })
    .order("id", { ascending: true }));
  // Not a question still being written, nor one added after the student
  // started: their page never showed it, and it was marked as left blank.
  const started = Date.parse(String(attempt.started_at ?? ""));
  const shown = askedIds(attempt);
  const asked = (fixed ?? []).filter((q) => {
    const problem = questionProblem(q);
    // Being rewritten at this moment: it was asked, and its answer counts.
    if (shown) return shown.has(q.id as string) && (!problem || problem === "blank_question");
    return !problem && !(Date.parse(String(q.created_at ?? "")) > started);
  });
  return [...asked, ...(await loadBankQuestionsAsQuizRows(drawnIdsOf(attempt), quizId))];
}

/**
 * The quiz's own questions an open attempt was started with, or null when that
 * wasn't noted (rememberAsked). When they were made doesn't say it: one saved
 * blank before a student started and finished after wasn't on their page, and
 * was marked as left blank.
 */
function askedIds(attempt: Record<string, unknown>): Set<string> | null {
  if (attempt.status !== "in_progress" || !Array.isArray(attempt.graded_answers)) return null;
  return new Set((attempt.graded_answers as Record<string, unknown>[]).map((g) => String(g?.question_id)));
}

/** A finished attempt with the correct answers, for the student who may see them (answersOpen). */
async function quizReview(quizId: string, attempt: Record<string, unknown>): Promise<{ questions: Record<string, unknown>[]; results: Record<string, unknown>[] }> {
  const marks = (Array.isArray(attempt.graded_answers) ? attempt.graded_answers : []) as Record<string, unknown>[];
  const fixed = must(await supabaseAdmin.from("quiz_questions").select("*").eq("quiz_id", quizId));
  const byId = new Map([...(fixed ?? []), ...(await loadBankQuestionsAsQuizRows(drawnIdsOf(attempt), quizId))].map((q) => [q.id as string, q as Record<string, unknown>]));
  const asked = marks.filter((g) => byId.has(g.question_id as string));
  return { questions: sanitizeQuestionsForStudent(asked.map((g) => byId.get(g.question_id as string)!)), results: asked.map((g) => questionResult(g, byId.get(g.question_id as string))) };
}

/** One question of a review. The model answer of a hand-marked one is the teacher's own note and isn't given. */
function questionResult(g: Record<string, unknown>, q: Record<string, unknown> | undefined): Record<string, unknown> {
  return {
    question_id: g.question_id,
    submitted_answer: g.submitted_answer ?? null,
    is_correct: g.is_correct,
    correct_answer: g.manual ? null : q?.correct_answer ?? null,
    explanation: g.manual ? null : q?.explanation ?? null,
  };
}

/** A marked answer someone may not see: that it was given, not what it was or how it did. */
const hiddenMark = (g: Record<string, unknown>): Record<string, unknown> => ({
  question_id: g.question_id, submitted_answer: null, submitted_text: null, is_correct: null, score: null, max_score: g.max_score ?? null, manual: g.manual === true, answer_hidden: true,
});

/** A student's attempt without what tells the answers this person may not see yet (lib/quizAnswers.ts). */
function withoutHiddenWork(a: Record<string, unknown>, hidden: HiddenAnswers, qById: Map<string, Record<string, unknown>>): Record<string, unknown> {
  const closed = (qid: string) => hidden.any([{ quiz_id: a.quiz_id }, qById.get(qid)]);
  const answers = (a.answers ?? {}) as Record<string, unknown>;
  const marks = a.graded_answers as Record<string, unknown>[] | null;
  if (![...Object.keys(answers), ...(marks ?? []).map((g) => String(g.question_id))].some(closed)) return a;
  return {
    ...a,
    answers: Object.fromEntries(Object.entries(answers).filter(([qid]) => !closed(qid))),
    graded_answers: marks?.map((g) => (closed(String(g.question_id)) ? hiddenMark(g) : g)) ?? null,
  };
}

/** Notes, on an attempt just started, which questions it was given. Kept where their marks will be once it is handed in. */
async function rememberAsked(attemptId: string, questions: Record<string, unknown>[]): Promise<void> {
  const { error } = await supabaseAdmin
    .from("quiz_attempts")
    .update({ graded_answers: questions.filter((q) => q.from_bank !== true).map((q) => ({ question_id: q.id })) })
    .eq("id", attemptId)
    .eq("status", "in_progress")
    .is("graded_answers", null);
  if (error) {
    // Not started without it: pressing Start again goes on with this attempt and notes them.
    logger.warn({ err: error.message, attemptId }, "[quizzes] the questions of an attempt were not noted");
    throw new Error("Service temporarily unavailable. Please try again.");
  }
}

/** Deadline of a timed attempt (ms), or null when the quiz has no time limit. */
function attemptDeadline(quiz: Record<string, unknown>, attempt: Record<string, unknown>): number | null {
  const mins = Number(quiz.time_limit_minutes);
  const started = Date.parse(String(attempt.started_at ?? ""));
  if (!Number.isFinite(mins) || mins <= 0 || !Number.isFinite(started)) return null;
  return started + mins * 60 * 1000;
}

/**
 * Grades answers against the attempt's questions. Objective questions are
 * marked automatically; essay / short-answer keep any score a teacher has
 * already given (`manual`), else stay ungraded (score null).
 */
function gradeAnswers(
  questions: Record<string, unknown>[],
  answers: Record<string, unknown>,
  manual: Map<string, number> = new Map()
): { gradedAnswers: Record<string, unknown>[]; earned: number; total: number; pendingManual: number } {
  let total = 0;
  let earned = 0;
  let pendingManual = 0;
  const gradedAnswers: Record<string, unknown>[] = [];
  for (const q of questions) {
    const qid = q.id as string;
    const qPoints = Number(q.points ?? 1) || 0;
    const qType = String(q.type ?? q.question_type ?? "");
    const submitted = answers[qid];
    total += qPoints;
    let score: number | null = null;
    let is_correct: boolean | null = null;
    if (AUTO_GRADE_TYPES.has(qType)) {
      if (submitted !== undefined && submitted !== null && submitted !== "") {
        const correct = q.correct_answer;
        is_correct =
          qType === "fill_blank"
            ? String(submitted).trim().toLowerCase() === String(correct ?? "").trim().toLowerCase()
            : String(submitted) === String(correct);
      } else {
        is_correct = false;
      }
      score = is_correct ? qPoints : 0;
      earned += score;
    } else if (manual.has(qid)) {
      score = manual.get(qid)!;
      earned += score;
    } else if (submitted === undefined || submitted === null || String(submitted).trim() === "") {
      // Left blank: nothing to read, so it scores 0 without waiting for a teacher.
      score = 0;
    } else {
      pendingManual += 1;
    }
    gradedAnswers.push({
      question_id: qid,
      submitted_answer: submitted ?? null,
      is_correct,
      score,
      max_score: qPoints,
      manual: !AUTO_GRADE_TYPES.has(qType),
    });
  }
  return { gradedAnswers, earned, total, pendingManual };
}

/** Finalises an in-progress attempt (submit, or auto-submit at the deadline). */
async function finalizeAttempt(
  quizId: string,
  attempt: Record<string, unknown>,
  answers: Record<string, unknown>
): Promise<{ attempt: Record<string, unknown> | null; error?: string; questions: Record<string, unknown>[]; earned: number; total: number; percent: number }> {
  const questions = await attemptQuestions(quizId, attempt);
  const { gradedAnswers, earned, total, pendingManual } = gradeAnswers(questions, answers);
  const percent = total > 0 ? (earned / total) * 100 : 0;
  const { data, error } = await supabaseAdmin
    .from("quiz_attempts")
    .update({
      submitted_at: new Date().toISOString(),
      answers,
      graded_answers: gradedAnswers,
      score: Math.round(percent * 100) / 100,
      earned_points: earned,
      total_points: total,
      // "submitted" = waiting for a teacher to mark essay / short answers;
      // "graded" = every question has a mark.
      status: pendingManual > 0 ? "submitted" : "graded",
    })
    .eq("id", attempt.id as string)
    // Guards the race between two concurrent submits of the same
    // attempt — only the first one to flip in_progress wins.
    .eq("status", "in_progress")
    .select()
    .maybeSingle();
  if (data) checkCertificateAfterQuiz(quizId, data.student_id as string);
  return { attempt: data ?? null, error: error?.message, questions, earned, total, percent };
}

/**
 * Hands in every timed attempt of this quiz whose time (plus the grace) is
 * over, from the answers saved in time. An attempt used to stay "in progress"
 * until the student came back and pressed Start again: a student whose phone
 * died never did, so the teacher could not mark what they had written.
 * Returns the ids it handed in.
 */
async function finalizeExpiredAttempts(quiz: Record<string, unknown>, attempts: Record<string, unknown>[]): Promise<Set<string>> {
  const done = new Set<string>();
  for (const a of attempts) {
    if (a.status !== "in_progress") continue;
    const deadline = attemptDeadline(quiz, a);
    if (deadline === null || Date.now() <= deadline + TIME_LIMIT_GRACE_MS) continue;
    const out = await finalizeAttempt(quiz.id as string, a, (a.answers as Record<string, unknown> | null) ?? {});
    if (out.attempt) done.add(a.id as string);
  }
  return done;
}

/** A quiz result can complete a course (module items, course grade):
 *  give "issue automatically" certificates a chance, in the background. */
function checkCertificateAfterQuiz(quizId: string, studentId: string | null | undefined): void {
  if (!studentId) return;
  (async () => {
    const { data: quiz } = await supabaseAdmin.from("quizzes").select("course_id").eq("id", quizId).maybeSingle();
    if (quiz?.course_id) await maybeIssueCertificate(studentId, quiz.course_id as string);
  })().catch((err) => logger.warn({ err }, "certificate check after quiz failed"));
}

// ---------------------------------------------------------------------------
// GET /quizzes?course_id=X - list quizzes for a course
// ---------------------------------------------------------------------------
router.get("/quizzes", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const { course_id } = req.query;

  if (!course_id) {
    res.status(400).json({ error: "course_id query parameter is required" });
    return;
  }

  try {
    const access = await assertCourseAccess(course_id as string, req.userId, req.userRole, req.schoolId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    let query = supabaseAdmin
      .from("quizzes")
      .select("*")
      .eq("course_id", course_id as string)
      .order("created_at", { ascending: true });

    // Students/staff only ever see published quizzes in the list.
    if (!access.isManager) query = query.eq("is_published", true);

    const { data, error } = await query;

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    // Students see a quiz that hasn't opened yet, or that waits for an earlier item, by title and dates only.
    if (access.isManager) {
      res.json(data ?? []);
      return;
    }
    const ids = (data ?? []).map((q) => q.id as string);
    const [locks, waiting] = await Promise.all([lockedItems(req.userId ?? "", "quiz", ids), waitingQuizzesOf(req.userId ?? "", ids)]);
    res.json((data ?? []).map((q) => {
      const lock = locks.get(q.id as string);
      const row = isNotOpenYet(q) ? lockQuizRow(q) : lock ? lockedQuizRow(q, lock) : q;
      // Handed in, and a teacher still has to mark it: it is in no average yet, and the list says why.
      return { ...row, waiting_for_marks: waiting.has(q.id as string) };
    }));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// POST /quizzes - create quiz (teacher/admin only)
// ---------------------------------------------------------------------------
router.post("/quizzes", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!isTeacherOrAdmin(req.userRole)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const {
    course_id,
    title,
    description,
    time_limit_minutes,
    attempt_limit,
    release_scores_immediately,
  } = req.body;

  if (!course_id || typeof title !== "string" || !title.trim()) {
    res.status(400).json({ error: "course_id and title are required" });
    return;
  }
  const timeLimit = optionalLimit(time_limit_minutes, 600);
  const attemptLimit = optionalLimit(attempt_limit, 100);
  if (timeLimit.error || attemptLimit.error) {
    res.status(400).json({ error: "Time limit (minutes, up to 600) and attempts (up to 100) must be whole numbers" });
    return;
  }
  const schedule = parseQuizSchedule(req.body ?? {});
  if (schedule.error) {
    res.status(400).json({ error: schedule.error });
    return;
  }
  const badSchedule = scheduleError(schedule.row, null);
  if (badSchedule) {
    res.status(400).json(badSchedule);
    return;
  }

  // Every other write route here checks the caller manages the quiz's
  // course; creation only checked the caller's role, so a teacher/admin
  // in any school could plant a quiz on any other school's course_id.
  const access = await assertCourseAccess(String(course_id), req.userId, req.userRole, req.schoolId);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }
  if (!access.isManager) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  try {
    const { data, error, code } = await writeQuiz((row) => supabaseAdmin
      .from("quizzes")
      .insert(row)
      .select()
      .single(), {
        course_id,
        title: title.trim(),
        description: description ?? null,
        time_limit_minutes: timeLimit.value ?? null,
        attempt_limit: attemptLimit.value ?? null,
        release_scores_immediately: release_scores_immediately !== false,
        is_published: false,
        created_by: req.userId,
        ...schedule.row,
      });

    if (error) {
      res.status(code ? 409 : 500).json({ error: error.message, ...(code ? { code } : {}) });
      return;
    }

    res.status(201).json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// GET /quizzes/:id - get quiz with questions
// ---------------------------------------------------------------------------
router.get("/quizzes/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const { id } = req.params;

  try {
    const { data: quiz, error: quizError } = await supabaseAdmin
      .from("quizzes")
      .select("*")
      .eq("id", id)
      .single();

    if (quizError || !quiz) {
      res.status(404).json({ error: "Quiz not found" });
      return;
    }

    const access = await assertCourseAccess(quiz.course_id as string, req.userId, req.userRole, req.schoolId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    // A student/staff caller may only ever fetch a published quiz — an
    // unpublished one isn't meant to be visible to them at all, let alone
    // its questions.
    if (!access.isManager && quiz.is_published !== true) {
      res.status(404).json({ error: "Quiz not found" });
      return;
    }

    // Before its start date a student gets the opening time, not the questions.
    if (!access.isManager && isNotOpenYet(quiz)) {
      const refusal = notOpenRefusal(quiz);
      res.status(refusal.status).json({ error: refusal.error, code: refusal.code, opensAt: refusal.opensAt, title: quiz.title, due_date: quiz.due_date ?? null });
      return;
    }

    const { data: questions, error: qError } = await supabaseAdmin
      .from("quiz_questions")
      .select("*")
      .eq("quiz_id", id)
      .order("order_index", { ascending: true })
      .order("created_at", { ascending: true })
      .order("id", { ascending: true });

    if (qError) {
      res.status(500).json({ error: qError.message });
      return;
    }

    // A student never gets the questions here: they come with the attempt
    // (POST /quizzes/:id/attempts), which is what starts the clock, counts
    // against the attempt limit and checks module prerequisites. This route
    // used to hand an enrolled student every fixed question before any of
    // that. The start screen only needs to know how many there are.
    if (!access.isManager) {
      const { count: attempts } = await supabaseAdmin
        .from("quiz_attempts")
        .select("id", { count: "exact", head: true })
        .eq("quiz_id", id)
        .eq("student_id", learnerIdOf(req.userId));
      // Locked behind a module prerequisite (unless they already took it:
      // their last score stays readable).
      if (!attempts) {
        const lockError = await lockedItemError(quiz.course_id as string, req.userId ?? "", { type: "quiz", id: String(id) });
        if (lockError) {
          res.status(403).json({ error: lockError, code: "locked", title: quiz.title });
          return;
        }
      }
    }
    // Not the answers of a quiz they still have to take as a student (lib/quizAnswers.ts).
    const hidden = access.isManager ? await hiddenAnswersOr503(req, res) : null;
    if (access.isManager && !hidden) return;
    const safeQuestions = hidden ? (questions ?? []).map((q) => hidden.show(q)) : [];
    // A student is told of the questions they will be asked, not of one still being written.
    const counted = access.isManager ? questions ?? [] : (questions ?? []).filter((q) => !questionProblem(q));
    const questionCount = counted.length;
    const hasEssay = counted.some((q) => String(q.type ?? q.question_type ?? "") === "essay");

    // Random-draw rules (question banks): students get their drawn questions
    // when they start an attempt; here they only learn how many to expect.
    let randomQuestionCount = 0;
    const { data: draws, error: drawsError } = await supabaseAdmin
      .from("quiz_bank_draws")
      .select("draw_count")
      .eq("quiz_id", id);
    if (!drawsError) {
      randomQuestionCount = (draws ?? []).reduce((sum, d) => sum + (Number(d.draw_count) || 0), 0);
    }

    res.json({ ...quiz, questions: safeQuestions, question_count: questionCount, has_essay: hasEssay, random_question_count: randomQuestionCount, ...(hidden?.quiz(id) ? { answers_hidden: true } : {}) });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// PUT /quizzes/:id - update quiz metadata
// ---------------------------------------------------------------------------
router.put("/quizzes/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!isTeacherOrAdmin(req.userRole)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const { id } = req.params;

  const access = await assertCanManageQuiz(id, req.userId, req.userRole, req.schoolId);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }

  const {
    title,
    description,
    time_limit_minutes,
    attempt_limit,
    release_scores_immediately,
    is_published,
  } = req.body ?? {};

  const before = must(await supabaseAdmin
    .from("quizzes")
    .select("*")
    .eq("id", id)
    .maybeSingle());

  // Start / due dates (assignment-start-dates.sql added quizzes.due_date).
  const schedule = parseQuizSchedule(req.body ?? {});
  if (schedule.error) {
    res.status(400).json({ error: schedule.error });
    return;
  }
  const updates: Record<string, unknown> = { ...schedule.row };
  const badSchedule = scheduleError(updates, before ?? null);
  if (badSchedule) {
    res.status(400).json(badSchedule);
    return;
  }
  if (title !== undefined) {
    if (typeof title !== "string" || !title.trim()) {
      res.status(400).json({ error: "title is required" });
      return;
    }
    updates.title = title.trim();
  }
  if (description !== undefined) updates.description = description;
  const timeLimit = optionalLimit(time_limit_minutes, 600);
  const attemptLimit = optionalLimit(attempt_limit, 100);
  if (timeLimit.error || attemptLimit.error) {
    res.status(400).json({ error: "Time limit (minutes, up to 600) and attempts (up to 100) must be whole numbers" });
    return;
  }
  if (timeLimit.value !== undefined) updates.time_limit_minutes = timeLimit.value;
  if (attemptLimit.value !== undefined) updates.attempt_limit = attemptLimit.value;
  // Fewer tries or less time would end their own tries, and open the answers to them.
  const limitsChange = (["time_limit_minutes", "attempt_limit"] as const).some((k) => updates[k] !== undefined && updates[k] !== (before?.[k] ?? null));
  if (limitsChange && (await refuseQuizToTake(req, res, (h) => h.quiz(id)))) return;
  if (release_scores_immediately !== undefined)
    updates.release_scores_immediately = release_scores_immediately === true;
  if (is_published !== undefined) updates.is_published = is_published === true;
  // Its results stop counting in every grade: the teacher is told how many
  // before it happens (confirmUnpublish), never after.
  if (updates.is_published === false && before?.is_published === true && req.body?.confirmUnpublish !== true) {
    const [counted] = await resultsNotCounted(before.course_id as string, String(id));
    if (counted) {
      res.status(409).json({
        code: "quiz_has_results",
        students: counted.students,
        error: `${counted.students} student result(s) on this quiz will stop counting in grades. Publishing it again brings them back.`,
      });
      return;
    }
  }
  if (updates.is_published === true) {
    const problem = await publishProblem(String(id));
    if (problem) {
      res.status(400).json(problem);
      return;
    }
  }
  if (Object.keys(updates).length === 0) {
    res.status(400).json({ error: "Nothing to update" });
    return;
  }
  if (before) resetOpenNoticeIfNeeded(updates, before);

  try {
    const { data, error, code } = await writeQuiz((row) => supabaseAdmin
      .from("quizzes")
      .update(row)
      .eq("id", id)
      .select()
      .single(), updates);

    if (error) {
      res.status(code ? 409 : 500).json({ error: error.message, ...(code ? { code } : {}) });
      return;
    }

    if (!data) {
      res.status(404).json({ error: "Quiz not found" });
      return;
    }

    // Grades change with it, and so does who is ready for a certificate.
    if (req.schoolId && (data.is_published === true) !== (before?.is_published === true)) invalidatePendingCertificates(req.schoolId);

    // Students hear about it once it is published and open (now, or when
    // its start date passes — the scheduled job sends that one).
    await announceIfOpen("quiz", data, { justPublished: data.is_published === true && before?.is_published !== true });

    if (release_scores_immediately === true && before && before.release_scores_immediately !== true) {
      notifyQuizScoresReleased(String(id), String(data.title ?? "Quiz"), req.userId).catch((err) =>
        logger.error({ err }, "quiz release notification failed")
      );
    }

    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// DELETE /quizzes/:id - delete quiz
// ---------------------------------------------------------------------------
router.delete("/quizzes/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!isTeacherOrAdmin(req.userRole)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const { id } = req.params;

  const access = await assertCanManageQuiz(id, req.userId, req.userRole, req.schoolId);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }

  try {
    const { data: quizRow, error: readErr } = await supabaseAdmin.from("quizzes").select("title, course_id").eq("id", id).maybeSingle();
    if (readErr) throw readErr;
    // Asks for the password when students have work on it, and keeps a copy
    // for the school's admins (lib/deletedWork.ts).
    const done = await deleteWork(req, res, "quiz", String(id), String(quizRow?.title ?? ""));
    if (!done) return;

    // Admin > Audit log: deleting a quiz deletes every attempt and score on it.
    void logPlatformAction({
      action: "quiz.deleted",
      performedBy: req.userId,
      targetType: "quiz",
      targetId: String(id),
      targetName: (quizRow?.title as string | undefined) ?? undefined,
      metadata: { courseId: quizRow?.course_id ?? null, students: done.students, copyKept: done.copied },
    });
    res.sendStatus(204);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// POST /quizzes/:id/questions - add question (teacher/admin only)
// ---------------------------------------------------------------------------
router.post(
  "/quizzes/:id/questions",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    if (!isTeacherOrAdmin(req.userRole)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const { id } = req.params;

    const access = await assertCanManageQuiz(id, req.userId, req.userRole, req.schoolId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    if (await refuseQuizToTake(req, res, (h) => h.quiz(id))) return;
    const parsed = parseQuestionInput(req.body ?? {}, "create");
    if (parsed.error) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      // A new question goes last. Every question used to be saved at
      // order_index 0, so one added after questions copied from a bank
      // (numbered 1, 2, ...) jumped above them.
      if (parsed.row.order_index === undefined) {
        const last = must(await supabaseAdmin
          .from("quiz_questions")
          .select("order_index")
          .eq("quiz_id", id)
          .order("order_index", { ascending: false })
          .limit(1)
          .maybeSingle());
        parsed.row.order_index = last ? Number(last.order_index ?? 0) + 1 : 0;
      }
      const { data, error } = await supabaseAdmin
        .from("quiz_questions")
        .insert({
          options: null,
          correct_answer: null,
          ...parsed.row,
          quiz_id: id,
        })
        .select()
        .single();

      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      res.status(201).json(data);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }
);

// ---------------------------------------------------------------------------
// PUT /quizzes/:id/questions/order - save the builder's up/down arrows
// body: { questionIds: [...] }, every question of the quiz exactly once.
// (Registered before /questions/:qid, which would take "order" as an id.)
// ---------------------------------------------------------------------------
router.put(
  "/quizzes/:id/questions/order",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    if (!isTeacherOrAdmin(req.userRole)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const { id } = req.params;
    const access = await assertCanManageQuiz(id, req.userId, req.userRole, req.schoolId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }
    const ids = (req.body ?? {}).questionIds;
    if (!Array.isArray(ids) || ids.some((x) => typeof x !== "string")) {
      res.status(400).json({ error: "questionIds must be a list of question ids" });
      return;
    }
    const { data: rows, error: loadErr } = await supabaseAdmin.from("quiz_questions").select("id").eq("quiz_id", id);
    if (loadErr) {
      res.status(500).json({ error: loadErr.message });
      return;
    }
    const own = new Set((rows ?? []).map((r) => r.id as string));
    if (ids.length !== own.size || new Set(ids).size !== ids.length || ids.some((qid: string) => !own.has(qid))) {
      res.status(400).json({ error: "questionIds must list every question of this quiz exactly once" });
      return;
    }
    const results = await Promise.all(
      (ids as string[]).map((qid, idx) =>
        supabaseAdmin.from("quiz_questions").update({ order_index: idx }).eq("id", qid).eq("quiz_id", id)
      )
    );
    const failed = results.find((r) => r.error);
    if (failed?.error) {
      res.status(500).json({ error: failed.error.message });
      return;
    }
    res.json({ ok: true, questionIds: ids });
  }
);

// ---------------------------------------------------------------------------
// PUT /quizzes/:id/questions/:qid - update question
// ---------------------------------------------------------------------------
router.put(
  "/quizzes/:id/questions/:qid",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    if (!isTeacherOrAdmin(req.userRole)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const { id, qid } = req.params;

    const access = await assertCanManageQuiz(id, req.userId, req.userRole, req.schoolId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const parsed = parseQuestionInput(req.body ?? {}, "update");
    if (parsed.error) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const updates = parsed.row;
    if (!updates || Object.keys(updates).length === 0) {
      res.status(400).json({ error: "Nothing to update" });
      return;
    }

    try {
      // Sent back without the answers they weren't shown, it would wipe them.
      const now = must(await supabaseAdmin.from("quiz_questions").select("*").eq("id", qid).eq("quiz_id", id).maybeSingle());
      if (await refuseQuizToTake(req, res, (h) => h.quiz(id) || h.question(now))) return;
      const { data, error } = await supabaseAdmin
        .from("quiz_questions")
        .update(updates)
        .eq("id", qid)
        .eq("quiz_id", id)
        .select()
        .single();

      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      if (!data) {
        res.status(404).json({ error: "Question not found" });
        return;
      }

      res.json(data);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }
);

// ---------------------------------------------------------------------------
// DELETE /quizzes/:id/questions/:qid - delete question
// ---------------------------------------------------------------------------
router.delete(
  "/quizzes/:id/questions/:qid",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    if (!isTeacherOrAdmin(req.userRole)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const { id, qid } = req.params;

    const access = await assertCanManageQuiz(id, req.userId, req.userRole, req.schoolId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    if (await refuseQuizToTake(req, res, (h) => h.quiz(id))) return;
    try {
      const { error } = await supabaseAdmin
        .from("quiz_questions")
        .delete()
        .eq("id", qid)
        .eq("quiz_id", id);

      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      res.sendStatus(204);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }
);

// ---------------------------------------------------------------------------
// POST /quizzes/:id/publish - set is_published=true
// ---------------------------------------------------------------------------
router.post(
  "/quizzes/:id/publish",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    if (!isTeacherOrAdmin(req.userRole)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const { id } = req.params;

    const access = await assertCanManageQuiz(id, req.userId, req.userRole, req.schoolId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const problem = await publishProblem(String(id));
    if (problem) {
      res.status(400).json(problem);
      return;
    }

    try {
      const before = must(await supabaseAdmin.from("quizzes").select("*").eq("id", id).maybeSingle());
      const updates: Record<string, unknown> = { is_published: true };
      if (before) resetOpenNoticeIfNeeded(updates, before);
      const { data, error } = await supabaseAdmin
        .from("quizzes")
        .update(updates)
        .eq("id", id)
        .select()
        .single();

      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      if (!data) {
        res.status(404).json({ error: "Quiz not found" });
        return;
      }

      if (req.schoolId && before?.is_published !== true) invalidatePendingCertificates(req.schoolId);
      await announceIfOpen("quiz", data, { justPublished: before?.is_published !== true });
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }
);

// ---------------------------------------------------------------------------
// POST /quizzes/:id/attempts - start (or resume) an attempt (student)
//
// An attempt that is still in progress is RESUMED (same questions, the
// answers saved so far, the original start time so the timer keeps
// running), instead of starting a new one: a reload or a dropped
// connection used to burn one of the student's attempts each time, so a
// one-attempt quiz was lost for good. A timed attempt whose time is up is
// submitted with its saved answers first.
// ---------------------------------------------------------------------------
router.post(
  "/quizzes/:id/attempts",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const id = String(req.params.id);
    const userId = req.userId!;

    try {
      const { data: quiz, error: quizError } = await supabaseAdmin
        .from("quizzes")
        .select("*")
        .eq("id", id)
        .single();

      // A quiz of a course in another of the student's schools is taken from that school.
      if (quizError || !quiz || !(await courseHere(quiz.course_id as string, req))) {
        res.status(404).json({ error: "Quiz not found" });
        return;
      }

      if (!quiz.is_published) {
        res.status(400).json({ error: "Quiz is not published" });
        return;
      }

      // Security: only a student actively enrolled in the quiz's course
      // (a dropped student could still start attempts).
      const { data: enrollment, error: enrollmentError } = await supabaseAdmin
        .from("course_enrollments")
        .select("student_id")
        .eq("course_id", quiz.course_id)
        .eq("student_id", learnerIdOf(userId))
        .eq("status", "active")
        .maybeSingle();

      if (enrollmentError) {
        res.status(500).json({ error: enrollmentError.message });
        return;
      }

      if (!enrollment) {
        res.status(403).json({ error: "You are not enrolled in this course" });
        return;
      }

      // Start date (assignment-start-dates.sql): no attempt before it opens.
      if (isNotOpenYet(quiz)) {
        const refusal = notOpenRefusal(quiz);
        res.status(refusal.status).json({ error: refusal.error, code: refusal.code, opensAt: refusal.opensAt });
        return;
      }

      // Module prerequisites / sequential items (course-modules.sql).
      const lockError = await lockedItemError(quiz.course_id as string, userId, { type: "quiz", id });
      if (lockError) {
        res.status(403).json({ error: lockError, code: "locked" });
        return;
      }

      const { data: existing, error: existingError } = await supabaseAdmin
        .from("quiz_attempts")
        .select("*")
        .eq("quiz_id", id)
        .eq("student_id", learnerIdOf(userId))
        .order("started_at", { ascending: false });
      if (existingError) {
        res.status(500).json({ error: existingError.message });
        return;
      }

      const open = (existing ?? []).find((a) => a.status === "in_progress");
      if (open) {
        const deadline = attemptDeadline(quiz, open);
        if (deadline === null || Date.now() <= deadline + TIME_LIMIT_GRACE_MS) {
          const shown = await attemptQuestions(id, open);
          // The note of what was asked didn't arrive at the start (or its answer
          // was lost), and nothing is answered yet: these are what is asked.
          if (!open.graded_answers && Object.keys((open.answers as Record<string, unknown> | null) ?? {}).length === 0) await rememberAsked(open.id as string, shown);
          const questions = sanitizeQuestionsForStudent(shown);
          res.status(200).json({
            ...studentAttemptView(open, false),
            answers: (open.answers as Record<string, unknown> | null) ?? {},
            questions,
            resumed: true,
            deadline: deadline !== null ? new Date(deadline).toISOString() : null,
            // The page counts down from the server's clock, not the phone's.
            server_time: new Date().toISOString(),
          });
          return;
        }
        // Time ran out while away: hand in what was saved.
        await finalizeAttempt(id, open, (open.answers as Record<string, unknown> | null) ?? {});
      }

      // Role Permissions "Take quizzes": no new attempt; the one under way (above) can be finished.
      if (!(await callerMayUse(req, "quizzes_take"))) {
        res.status(403).json(featureOffBody("quizzes_take"));
        return;
      }

      // Attempt limit (every attempt counts, including an expired one).
      const limit = quiz.attempt_limit !== null && quiz.attempt_limit !== undefined ? Number(quiz.attempt_limit) : null;
      if (limit !== null && (existing ?? []).length >= limit) {
        res.status(400).json({ error: "Attempt limit reached", code: "attempt_limit" });
        return;
      }

      // Random draws from question banks are resolved HERE, server-side, and
      // stored on the attempt so grading uses exactly these questions.
      const drawnIds = await drawQuestionsForQuiz(id);

      // Nothing to answer: publishing checks for questions, but a quiz whose
      // questions all came from a bank that was deleted afterwards had none
      // left, and students started (and used up attempts on) an empty quiz.
      if (drawnIds.length === 0) {
        if ((await attemptQuestions(id, {})).length === 0) {
          res.status(409).json({ code: "no_questions", error: "This quiz has no questions yet" });
          return;
        }
      }

      // The limit check and the insert happen together under a lock
      // (quiz-attempt-start.sql): two starts at the same moment (two tabs, a
      // double tap) used to pass the check above together and create several
      // attempts, past the limit and each with its own draw of questions.
      let data: Record<string, unknown> | null = null;
      let created = true;
      const locked = await supabaseAdmin.rpc("sq_start_quiz_attempt", {
        p_quiz: id,
        p_student: userId,
        p_limit: limit,
        p_drawn: drawnIds.length > 0 ? drawnIds : null,
      });
      if (!locked.error) {
        const out = (locked.data ?? {}) as { created?: boolean; limit_reached?: boolean; attempt?: Record<string, unknown> };
        if (out.limit_reached || !out.attempt) {
          res.status(400).json({ error: "Attempt limit reached", code: "attempt_limit" });
          return;
        }
        data = out.attempt;
        created = out.created === true;
      } else if (/PGRST202|42883|schema cache|does not exist/i.test(`${locked.error.code ?? ""} ${locked.error.message ?? ""}`)) {
        // quiz-attempt-start.sql not run yet: the old way.
        const inserted = await supabaseAdmin
          .from("quiz_attempts")
          .insert({
            quiz_id: id,
            student_id: userId,
            started_at: new Date().toISOString(),
            status: "in_progress",
            attempt_number: (existing ?? []).length + 1,
            answers: {},
            ...(drawnIds.length > 0 ? { drawn_question_ids: drawnIds } : {}),
          })
          .select()
          .single();
        if (inserted.error) {
          res.status(500).json({ error: inserted.error.message });
          return;
        }
        data = inserted.data;
      } else {
        res.status(500).json({ error: locked.error.message });
        return;
      }
      if (!data) {
        res.status(500).json({ error: "Failed to start the attempt" });
        return;
      }

      // The attempt's full question set (fixed + drawn), answer keys stripped.
      const given = await attemptQuestions(id, data);
      if (created || !data.graded_answers) await rememberAsked(data.id as string, given);
      const attemptQs = sanitizeQuestionsForStudent(given);
      const deadline = attemptDeadline(quiz, data);

      res.status(created ? 201 : 200).json({
        ...studentAttemptView(data, false),
        answers: created ? {} : ((data.answers as Record<string, unknown> | null) ?? {}),
        questions: attemptQs,
        resumed: !created,
        deadline: deadline !== null ? new Date(deadline).toISOString() : null,
        server_time: new Date().toISOString(),
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }
);

/** Loads an attempt and checks it is the caller's own, still in progress. */
async function loadOwnOpenAttempt(
  quizId: string,
  attemptId: string,
  userId: string,
  req: AuthenticatedRequest,
): Promise<{ ok: true; attempt: Record<string, unknown>; quiz: Record<string, unknown> } | { ok: false; status: number; error: string; code?: string }> {
  const { data: attempt } = await supabaseAdmin
    .from("quiz_attempts")
    .select("*")
    .eq("id", attemptId)
    .eq("quiz_id", quizId)
    .maybeSingle();
  if (!attempt || attempt.student_id !== userId) return { ok: false, status: 404, error: "Attempt not found" };
  const { data: quiz } = await supabaseAdmin.from("quizzes").select("*").eq("id", quizId).maybeSingle();
  // Their own attempt, in the school they are working in: a quiz is taken
  // from inside its school (someone who studies in two could save answers to
  // the other school's quiz from here).
  if (!quiz || !(await courseHere(quiz.course_id as string, req))) return { ok: false, status: 404, error: "Attempt not found" };
  if (attempt.status !== "in_progress") return { ok: false, status: 409, error: "This attempt has already been submitted", code: "already_submitted" };
  return { ok: true, attempt, quiz };
}

function answersFromBody(body: unknown): Record<string, unknown> | null {
  const answers = (body as { answers?: unknown } | null)?.answers;
  if (answers === undefined || answers === null) return {};
  if (typeof answers !== "object" || Array.isArray(answers)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(answers as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v.slice(0, 20000);
    else if (typeof v === "number" || typeof v === "boolean") out[k] = String(v);
  }
  return out;
}

// ---------------------------------------------------------------------------
// PATCH /quizzes/:id/attempts/:aid/answers - autosave (student, in progress)
// ---------------------------------------------------------------------------
router.patch(
  "/quizzes/:id/attempts/:aid/answers",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const quizId = String(req.params.id);
    const loaded = await loadOwnOpenAttempt(quizId, String(req.params.aid), req.userId ?? "", req);
    if (!loaded.ok) {
      res.status(loaded.status).json({ error: loaded.error, ...(loaded.code ? { code: loaded.code } : {}) });
      return;
    }
    const answers = answersFromBody(req.body);
    if (!answers) {
      res.status(400).json({ error: "answers must be an object of question id to answer" });
      return;
    }
    const deadline = attemptDeadline(loaded.quiz, loaded.attempt);
    if (deadline !== null && Date.now() > deadline + TIME_LIMIT_GRACE_MS) {
      res.status(409).json({ error: "Time is up for this attempt", code: "time_up" });
      return;
    }
    const { error } = await supabaseAdmin
      .from("quiz_attempts")
      .update({ answers })
      .eq("id", loaded.attempt.id as string)
      .eq("status", "in_progress");
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ saved: true, savedAt: new Date().toISOString() });
  }
);

// ---------------------------------------------------------------------------
// PUT /quizzes/:id/attempts/:aid - submit attempt with auto-grading
// ---------------------------------------------------------------------------
router.put(
  "/quizzes/:id/attempts/:aid",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const id = String(req.params.id);
    const aid = String(req.params.aid);
    const userId = req.userId!;

    try {
      const { data: attempt, error: attemptError } = await supabaseAdmin
        .from("quiz_attempts")
        .select("*")
        .eq("id", aid)
        .eq("quiz_id", id)
        .single();

      if (attemptError || !attempt) {
        res.status(404).json({ error: "Attempt not found" });
        return;
      }

      // Someone other than the student may only submit an attempt for a
      // quiz they manage (its course's teacher, an admin of its school,
      // super_admin). This used to accept any teacher/admin on the
      // platform, who could then finalize another school's in-progress
      // attempt with whatever answers they sent.
      // Only the student hands in their attempt. A teacher or admin of the
      // quiz used to be able to, with whatever answers they sent: no page
      // does that, and it wrote a student's answers for them.
      if (attempt.student_id !== userId) {
        res.status(403).json({ error: "Forbidden" });
        return;
      } else {
        // The student's own attempt: handed in from inside the quiz's school.
        const { data: ownQuiz } = await supabaseAdmin.from("quizzes").select("course_id").eq("id", id).maybeSingle();
        if (!ownQuiz || !(await courseHere(ownQuiz.course_id as string, req))) {
          res.status(404).json({ error: "Attempt not found" });
          return;
        }
      }

      // An attempt can only be submitted once. Without this a student could
      // re-PUT the same attempt id with new answers indefinitely — the
      // auto-grader re-ran every time and overwrote the score, which made
      // attempt_limit meaningless (one "attempt" = unlimited retries).
      if (attempt.status !== "in_progress") {
        res.status(409).json({ error: "This attempt has already been submitted", code: "already_submitted" });
        return;
      }

      const sent = answersFromBody(req.body);
      if (!sent) {
        res.status(400).json({ error: "answers must be an object of question id to answer" });
        return;
      }

      // Read for sure: the time limit is in it.
      const quizSettings = must(await supabaseAdmin
        .from("quizzes")
        .select("*")
        .eq("id", id)
        .maybeSingle());

      // The time limit used to be a browser countdown only: answers sent
      // after it ran out were accepted. Past the deadline (plus a short
      // grace) only the answers autosaved in time count.
      const deadline = quizSettings ? attemptDeadline(quizSettings, attempt) : null;
      const late = deadline !== null && Date.now() > deadline + TIME_LIMIT_GRACE_MS;
      const answers = late ? ((attempt.answers as Record<string, unknown> | null) ?? {}) : sent;

      const done = await finalizeAttempt(id, attempt, answers);
      if (done.error) {
        res.status(500).json({ error: done.error });
        return;
      }
      if (!done.attempt) {
        res.status(409).json({ error: "This attempt has already been submitted", code: "already_submitted" });
        return;
      }
      const updatedAttempt = done.attempt;
      const earnedPoints = done.earned;
      const totalPoints = done.total;
      const scorePercent = done.percent;
      const questions = done.questions;

      // The take-quiz page renders the result from this response: it needs
      // the quiz's release settings and a per-question breakdown. Scores and
      // correct answers are only included once the quiz releases them.
      const releaseNow = scoresReleased(quizSettings);
      const questionById = new Map((questions ?? []).map((q) => [q.id as string, q]));
      // Their last attempt? Not known: the answers wait until the page is opened again.
      const { data: theirs } = await supabaseAdmin.from("quiz_attempts").select("id, status").eq("quiz_id", id).eq("student_id", learnerIdOf(userId));
      const answersShown = answersOpen(quizSettings, theirs ?? []) && !(await hiddenAnswers(req, { asLearner: true })).any(questions ?? []);

      if (releaseNow && attempt.student_id) {
        const studentId = attempt.student_id as string;
        (async () => {
          const links = await parentsToTell([studentId]);
          if (links.length === 0) return;
          dispatchNotifications({
            recipients: links.map((l) => ({ userId: l.parentId, link: parentLinkForChild(studentId) })),
            type: "quiz_scores_released",
            category: "grades",
            title: quizSettings?.title
              ? msg("notifications.quiz_completed.title", { title: quizSettings.title as string })
              : msg("notifications.quiz_completed.title_untitled"),
            // Written answers still to be marked count 0 for now: "Score: 0 / 10
            // (0%)" told parents of a result that isn't one. The score follows
            // with the notice that goes out once everything is marked.
            body: (l) =>
              updatedAttempt.status === "submitted" ? t(l, "notifications.quiz_completed.body_waiting") : t(l, "notifications.quiz_completed.body", {
                earned: formatNumberL(earnedPoints, l),
                total: formatNumberL(totalPoints, l),
                percent: formatPercentL(Math.round(scorePercent), l),
              }),
            about: [studentId],
            metadata: { quizId: id, attemptId: aid, studentId },
            courseId: await quizCourseId(id),
            membersOnly: true,
            dedupeKey: `quiz_completed:${aid}`,
          });
        })().catch((err) => logger.error({ err }, "quiz attempt parent notification failed"));
      }

      res.json({
        ...studentAttemptView(updatedAttempt, releaseNow, answersShown),
        submitted_late: late,
        needs_manual_grading: updatedAttempt.status === "submitted",
        max_score: releaseNow ? totalPoints : null,
        percentage: releaseNow ? Math.round(scorePercent) : null,
        passing_score: quizSettings?.passing_score ?? null,
        release_scores_immediately: quizSettings?.release_scores_immediately === true,
        show_results_immediately: quizSettings?.release_scores_immediately === true,
        attempt_limit: quizSettings?.attempt_limit ?? null,
        answers_available: answersShown,
        question_results: answersShown
          ? ((updatedAttempt.graded_answers as Record<string, unknown>[]) ?? []).map((g) => questionResult(g, questionById.get(g.question_id as string)))
          : [],
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }
);

// ---------------------------------------------------------------------------
// GET /quizzes/:id/attempts - list attempts
// Security: students only see their own attempts; teachers see all for their course.
// ---------------------------------------------------------------------------
router.get(
  "/quizzes/:id/attempts",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const id = String(req.params.id);
    const userId = req.userId!;

    try {
      if (isTeacherOrAdmin(req.userRole)) {
        // Teacher of the quiz's course, an admin of its school, or
        // super_admin. Admins used to skip this check and could read every
        // student's answers and scores on any school's quiz.
        const access = await assertCanManageQuiz(id, userId, req.userRole, req.schoolId);
        if (!access.ok) {
          res.status(access.status).json({ error: access.error });
          return;
        }

        const readAll = () =>
          supabaseAdmin.from("quiz_attempts").select("*").eq("quiz_id", id).order("started_at", { ascending: false });
        let { data, error } = await readAll();

        if (error) {
          res.status(500).json({ error: error.message });
          return;
        }

        // Attempts whose time ran out are handed in from what was saved.
        if ((data ?? []).some((a) => a.status === "in_progress")) {
          const { data: timed } = await supabaseAdmin.from("quizzes").select("*").eq("id", id).maybeSingle();
          if (timed && (await finalizeExpiredAttempts(timed, data ?? [])).size > 0) ({ data, error } = await readAll());
        }

        // A teacher's list is about the students who take the course now.
        if (req.userRole === "teacher" && (data ?? []).length > 0) {
          const courseId = await quizCourseId(id);
          const now = await studentsNow(req.userRole, courseId ? [courseId] : []);
          data = (data ?? []).filter((a) => now(courseId, a.student_id));
        }

        // Names for the grading screen.
        const studentIds = Array.from(new Set((data ?? []).map((a) => a.student_id as string)));
        const { data: profiles } = studentIds.length
          ? await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", studentIds)
          : { data: [] as Record<string, unknown>[] };
        const nameById = new Map((profiles ?? []).map((p) => [p.id as string, [p.first_name, p.last_name].filter(Boolean).join(" ") || null]));

        // Question text for the grading screen (fixed questions plus any
        // drawn from a bank for each attempt).
        const { data: fixed } = await supabaseAdmin.from("quiz_questions").select("*").eq("quiz_id", id);
        const drawnIds = Array.from(new Set((data ?? []).flatMap((a) => drawnIdsOf(a))));
        const qById = new Map<string, Record<string, unknown>>();
        for (const q of [...(fixed ?? []), ...(await loadBankQuestionsAsQuizRows(drawnIds, id))]) qById.set(q.id as string, q);

        const hidden = await hiddenAnswersOr503(req, res);
        if (!hidden) return;

        res.json(
          (data ?? []).map((a) => ({
            ...withoutHiddenWork(a, hidden, qById),
            // Until it is handed in there are no marks, only the note of what was asked.
            ...(a.status === "in_progress" ? { graded_answers: null } : {}),
            answers_detail: (a.status === "in_progress" ? [] : (a.graded_answers as Record<string, unknown>[] | null) ?? []).map((g) => {
              const q = qById.get(g.question_id as string);
              // A multiple-choice answer is stored as the option id; show its text.
              const opt = Array.isArray(q?.options)
                ? (q!.options as Record<string, unknown>[]).find((o) => o && String(o.id) === String(g.submitted_answer))
                : undefined;
              return {
                ...(hidden.any([{ quiz_id: id }, q]) ? hiddenMark(g) : { ...g, submitted_text: opt ? String(opt.text ?? "") : g.submitted_answer ?? null }),
                question: q ? String(q.question ?? q.question_text ?? "") : "",
                type: q ? String(q.type ?? q.question_type ?? "") : "",
                max_score: g.max_score ?? (q ? Number(q.points ?? 1) : null),
              };
            }),
            student_name: nameById.get(a.student_id as string) ?? null,
            needs_manual_grading:
              a.status === "submitted" &&
              ((a.graded_answers as Record<string, unknown>[] | null) ?? []).some((g) => g.manual === true && g.score === null),
          }))
        );
      } else {
        // Students: an attempt summary (used/limit/remaining) plus their own
        // attempts. Scores stay hidden until the quiz releases them. Only
        // for a quiz of the school they are working in.
        const { data: own } = await supabaseAdmin.from("quizzes").select("course_id").eq("id", id).maybeSingle();
        if (!own || !(await courseHere(own.course_id as string, req))) {
          res.status(404).json({ error: "Quiz not found" });
          return;
        }
        const readOwn = () =>
          supabaseAdmin.from("quiz_attempts").select("*").eq("quiz_id", id).eq("student_id", learnerIdOf(userId)).order("started_at", { ascending: false });
        let { data, error } = await readOwn();

        if (error) {
          res.status(500).json({ error: error.message });
          return;
        }

        const { data: quiz } = await supabaseAdmin
          .from("quizzes")
          .select("*")
          .eq("id", id)
          .maybeSingle();

        // Nothing of their own here: only for someone in the course, and of a
        // published quiz (like GET /quizzes/:id). Everyone else in the school
        // was told its attempt limit. Who left keeps the attempts they made.
        if ((data ?? []).length === 0) {
          const access = await assertCourseAccess(own.course_id as string, userId, req.userRole, req.schoolId);
          if (!access.ok) {
            res.status(access.status).json({ error: access.error });
            return;
          }
          if (quiz?.is_published !== true) {
            res.status(404).json({ error: "Quiz not found" });
            return;
          }
        }

        // Their own attempt whose time ran out while they were away.
        if (quiz && (await finalizeExpiredAttempts(quiz, data ?? [])).size > 0) ({ data, error } = await readOwn());

        const released = scoresReleased(quiz);
        const attemptsUsed = (data ?? []).length;
        const attemptLimit = quiz?.attempt_limit ?? null;
        const remainingAttempts = attemptLimit != null ? Math.max(0, attemptLimit - attemptsUsed) : null;
        const open = (data ?? []).find((a) => a.status === "in_progress");
        const last = answersOpen(quiz, data ?? []) ? (data ?? [])[0] : undefined;
        let review = last ? await quizReview(id, last) : null;
        // Nor to someone looking at the student's page who still has to take it themselves.
        const peeking = (data ?? []).length ? await hiddenAnswers(req, { asLearner: true }) : null;
        if (review && peeking?.any([{ quiz_id: id }, ...review.questions])) review = null;
        const answersShown = !!review;

        res.json({
          attempts_used: attemptsUsed,
          attempt_limit: attemptLimit,
          remaining_attempts: remainingAttempts,
          // An unfinished attempt can always be resumed, even with no attempts left.
          in_progress_attempt_id: open?.id ?? null,
          scores_released: released,
          // The latest attempt with the correct answers, once there is no attempt left.
          answers_available: answersShown,
          review,
          attempts: (data ?? []).map((a) => studentAttemptView(peeking ? withoutHiddenWork(a, peeking, new Map()) : a, released, answersShown)),
        });
      }
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }
);

// ---------------------------------------------------------------------------
// PATCH /quizzes/:id/attempts/:aid/grade - teacher marks essay / short
// answer questions ({ scores: { [questionId]: points } }). The attempt's
// total is recomputed; once every question has a mark it becomes "graded".
// ---------------------------------------------------------------------------
router.patch(
  "/quizzes/:id/attempts/:aid/grade",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const id = String(req.params.id);
    const aid = String(req.params.aid);
    if (!isTeacherOrAdmin(req.userRole)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const access = await assertCanManageQuiz(id, req.userId, req.userRole, req.schoolId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }
    const scores = (req.body ?? {}).scores;
    // The marks the page showed when they were typed over: { [questionId]: points or null }.
    const seenRaw = (req.body ?? {}).seen;
    const seen = seenRaw && typeof seenRaw === "object" && !Array.isArray(seenRaw) ? (seenRaw as Record<string, unknown>) : {};

    let attempt: Record<string, unknown> | null = null;
    let updated: Record<string, unknown> | null = null;
    let shown = (a: Record<string, unknown>) => a;
    let pendingManual = 0;
    // Written only over the marks that were read; otherwise read again and
    // added to those. Two people sharing the marking of one attempt each wrote
    // the whole list back, and the last one took the other's marks out of it.
    for (let round = 0; round < 6 && !updated; round++) {
      ({ data: attempt } = await supabaseAdmin
        .from("quiz_attempts")
        .select("*")
        .eq("id", aid)
        .eq("quiz_id", id)
        .maybeSingle());
      if (!attempt) {
        res.status(404).json({ error: "Attempt not found" });
        return;
      }
      if (await teacherOfFormerStudent(req.userRole, await quizCourseId(id), attempt.student_id)) {
        res.status(409).json(STUDENT_LEFT);
        return;
      }
      if (await refuseOwnRecord(req, res, attempt.student_id as string)) return;
      const hidden = await hiddenAnswersOr503(req, res);
      if (!hidden) return;
      if (hidden.quiz(id)) {
        res.status(403).json(QUIZ_TO_TAKE);
        return;
      }
      if (attempt.status === "in_progress") {
        res.status(409).json({ error: "The student has not submitted this attempt yet" });
        return;
      }
      if (!scores || typeof scores !== "object" || Array.isArray(scores)) {
        res.status(400).json({ error: "scores must be an object of question id to points" });
        return;
      }
      // Marked out of what was handed in. The quiz as it is today can have other
      // questions: one added since counted as left blank, and one taken out took
      // its points with it, for whoever's essay was marked after that.
      const handedIn = new Map(((attempt.graded_answers as Record<string, unknown>[] | null) ?? []).map((g) => [g.question_id as string, g]));
      const today = await attemptQuestions(id, attempt);
      const still = new Set(today.map((q) => q.id as string));
      const gone = [...handedIn.values()].filter((g) => !still.has(g.question_id as string));
      // A written answer whose question was taken out is still marked by hand:
      // the page lists it, and refusing it refused every other mark with it.
      const questions = [
        ...(handedIn.size ? today.filter((q) => handedIn.has(q.id as string)) : today),
        ...gone.filter((g) => g.manual === true).map((g): Record<string, unknown> => ({ id: g.question_id, type: "essay", points: g.max_score })),
      ];
      const takenOut = gone.filter((g) => g.manual !== true && typeof g.score === "number");
      const qById = new Map(questions.map((q) => [q.id as string, q]));
      if (hidden.any(Object.keys(scores as Record<string, unknown>).map((qid) => qById.get(qid)))) {
        res.status(403).json(QUIZ_TO_TAKE);
        return;
      }
      shown = (a) => withoutHiddenWork(a, hidden, qById);
      const manual = new Map<string, number>();
      for (const g of (attempt.graded_answers as Record<string, unknown>[] | null) ?? []) {
        if (g.manual === true && typeof g.score === "number") manual.set(g.question_id as string, g.score);
      }
      for (const [qid, raw] of Object.entries(scores as Record<string, unknown>)) {
        const q = qById.get(qid);
        if (!q) {
          res.status(400).json({ error: "That question is not part of this attempt" });
          return;
        }
        if (AUTO_GRADE_TYPES.has(String(q.type ?? q.question_type ?? ""))) {
          res.status(400).json({ error: "Only essay and short-answer questions are marked by hand" });
          return;
        }
        const max = Number(q.points ?? 1) || 0;
        // An empty box is no mark: Number("") and Number(null) are 0.
        const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
        if (!Number.isFinite(n) || n < 0 || n > max) {
          res.status(400).json({ error: `Points must be between 0 and ${max}` });
          return;
        }
        if (Object.prototype.hasOwnProperty.call(seen, qid) && (manual.get(qid) ?? null) !== (seen[qid] ?? null) && manual.get(qid) !== n) {
          res.status(409).json(MARKED_MEANWHILE);
          return;
        }
        manual.set(qid, n);
      }

      const marked = gradeAnswers(
        questions,
        (attempt.answers as Record<string, unknown> | null) ?? {},
        manual
      );
      pendingManual = marked.pendingManual;
      const gradedAnswers = [...marked.gradedAnswers, ...takenOut];
      const earned = takenOut.reduce((sum, g) => sum + Number(g.score), marked.earned);
      const total = takenOut.reduce((sum, g) => sum + (Number(g.max_score) || 0), marked.total);
      const percent = total > 0 ? (earned / total) * 100 : 0;
      let write = supabaseAdmin
        .from("quiz_attempts")
        .update({
          graded_answers: gradedAnswers,
          earned_points: earned,
          total_points: total,
          score: Math.round(percent * 100) / 100,
          status: pendingManual > 0 ? "submitted" : "graded",
        })
        .eq("id", aid);
      ((attempt.graded_answers as Record<string, unknown>[] | null) ?? []).forEach((g, i) => {
        if (g.manual !== true) return;
        const at = `graded_answers->${i}->>score`;
        write = typeof g.score === "number" ? write.eq(at, String(g.score)) : write.is(at, null);
      });
      if (!attempt.graded_answers) write = write.is("graded_answers", null);
      const { data, error } = await write.select().maybeSingle();
      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }
      updated = data;
    }
    if (!attempt || !updated) {
      res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
      return;
    }

    const { data: quiz } = await supabaseAdmin.from("quizzes").select("title, release_scores_immediately, course_id").eq("id", id).maybeSingle();
    if (pendingManual === 0 && attempt.status !== "graded" && scoresReleased(quiz)) {
      const studentId = attempt.student_id as string;
      studentAndParentRecipients([studentId], () => `/dashboard/student/quiz/${id}`)
        .then((recipients) =>
          dispatchNotifications({
            recipients,
            type: "quiz_graded",
            category: "grades",
            title: msg("notifications.quiz_scores_released.title", { title: String(quiz?.title ?? "") }),
            body: msg("notifications.quiz_scores_released.body"),
            excludeUserId: req.userId ?? null,
            metadata: { quizId: id, attemptId: aid, studentId },
            courseId: quiz?.course_id as string | null | undefined,
            membersOnly: true,
            dedupeKey: `quiz_graded:${aid}`,
          })
        )
        .catch((err) => logger.error({ err }, "quiz graded notification failed"));
    }

    if (pendingManual === 0) checkCertificateAfterQuiz(id, attempt.student_id as string);
    await noteFamilyMark(req, attempt.student_id as string, "quiz", { quizId: id, attemptId: aid });
    res.json({ ...shown(updated), needs_manual_grading: pendingManual > 0 });
  }
);

// ---------------------------------------------------------------------------
// GET /quizzes/:id/analytics - return average score, attempt count, question breakdown
// ---------------------------------------------------------------------------
router.get(
  "/quizzes/:id/analytics",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    if (!isTeacherOrAdmin(req.userRole)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const { id } = req.params;

    const access = await assertCanManageQuiz(id, req.userId, req.userRole, req.schoolId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    try {
      // Fetch all submitted attempts
      const { data: attempts, error: attemptsError } = await supabaseAdmin
        .from("quiz_attempts")
        .select("*")
        .eq("quiz_id", id)
        .in("status", ["submitted", "graded"]);

      if (attemptsError) {
        res.status(500).json({ error: attemptsError.message });
        return;
      }

      const courseId = req.userRole === "teacher" ? await quizCourseId(String(id)) : null;
      const now = await studentsNow(req.userRole, courseId ? [courseId] : []);
      const attemptList = (attempts ?? []).filter((a) => now(courseId, a.student_id));
      const attemptCount = attemptList.length;

      // An attempt with answers still to be marked has no score yet.
      const scored = attemptList.filter((a) => !waitsForMark(a));
      const averageScore =
        scored.length > 0
          ? scored.reduce(
              (sum: number, a: Record<string, unknown>) => sum + ((a.score as number) ?? 0),
              0
            ) / scored.length
          : null;

      // Fetch questions for breakdown
      const { data: questions, error: qError } = await supabaseAdmin
        .from("quiz_questions")
        .select("*")
        .eq("quiz_id", id)
        .order("order_index", { ascending: true })
        .order("created_at", { ascending: true })
        .order("id", { ascending: true });

      if (qError) {
        res.status(500).json({ error: qError.message });
        return;
      }

      // Build per-question breakdown from graded_answers stored on each attempt
      const questionStats: Record<
        string,
        { question: string; type: string; correct: number; incorrect: number; unanswered: number }
      > = {};

      for (const q of questions ?? []) {
        questionStats[q.id as string] = {
          question: q.question as string,
          type: q.type as string,
          correct: 0,
          incorrect: 0,
          unanswered: 0,
        };
      }

      for (const attempt of attemptList) {
        const gradedAnswers = (attempt.graded_answers as Record<string, unknown>[] | null) ?? [];
        for (const ga of gradedAnswers) {
          const qid = ga.question_id as string;
          if (!questionStats[qid]) continue;
          if (ga.is_correct === true) {
            questionStats[qid].correct += 1;
          } else if (ga.is_correct === false) {
            questionStats[qid].incorrect += 1;
          } else {
            questionStats[qid].unanswered += 1;
          }
        }
      }

      res.json({
        quiz_id: id,
        attempt_count: attemptCount,
        average_score: averageScore,
        waiting_for_marks: attemptCount - scored.length,
        question_breakdown: Object.entries(questionStats).map(([qid, stats]) => ({
          question_id: qid,
          ...stats,
        })),
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  }
);

export default router;
