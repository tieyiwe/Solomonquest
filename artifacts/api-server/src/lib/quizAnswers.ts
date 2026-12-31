import type { Response } from "express";
import type { AuthenticatedRequest } from "../middlewares/auth";
import { supabaseAdmin } from "./supabase";
import { must, mustIfThere } from "./must";
import { actingIds } from "./ownRecords";
import { drawnIdsOf } from "./questionBanks";
import { fetchAllIn } from "./studentProgress";
import { isSchoolOwner, tenantLookupFailed, whoHasSchoolRole } from "./tenant";

/**
 * THE ANSWERS OF A QUIZ ONE STILL HAS TO TAKE (owner's decision, 2026-12-31)
 * ==========================================================================
 * An admin, teacher or staff member who also studies here must not read, in
 * that role, the answers of a quiz they will take as a student. While they
 * still can take it, nothing leaves the server that tells them: the right
 * options, answers and explanations in the quiz, in the question banks it
 * draws from, in copies of its questions anywhere (another quiz, another
 * bank, Deleted work), and what others answered. The rest of each page works.
 *
 * STILL TO TAKE: they take the course now, and could still hand something in:
 *   - tries left, or no limit on them (then there is always another try);
 *   - a try under way, unless its time ran out;
 *   - a draft, a quiz that opens later or is locked: they will take it.
 * The due date ends nothing (late tries are accepted), nor do scores held
 * back keep it going: once every try is handed in there is nothing to gain.
 *
 * "They" is whoever is at the keyboard (actingIds: also through View as and in
 * a help session). The school's owner is exempt, as in lib/ownRecords.ts.
 */
export const QUIZ_TO_TAKE = {
  code: "quiz_to_take",
  error: "You still have to take this quiz as a student, so you can't see its answers or change its questions here. The course's teacher or another admin can.",
} as const;

/** A try counts as handed in this long after its time limit (routes/quizzes.ts hands it in then). */
export const TIME_LIMIT_GRACE_MS = 2 * 60 * 1000;

type Row = Record<string, unknown>;

/** Strips answer keys from questions. The quiz builder also marks the right
 *  choice inside `options` ({ id, text, is_correct }), so stripping only
 *  `correct_answer` still handed out the answer key. An explanation tells the
 *  answer too. */
export function withoutAnswers(q: Row): Row {
  const { correct_answer: _c, explanation: _e, ...rest } = q;
  return {
    ...rest,
    options: Array.isArray(rest.options)
      ? (rest.options as unknown[]).map((o) => {
          if (!o || typeof o !== "object") return o;
          const { is_correct: _i, isCorrect: _j, ...opt } = o as Row;
          return opt;
        })
      : rest.options ?? null,
  };
}

const plain = (v: unknown): string => String(v ?? "").normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
/** The same question wherever it was copied to: its words and its choices. */
function wordsOf(q: Row): string {
  const text = plain(q.question || q.question_text);
  if (!text) return "";
  const options = Array.isArray(q.options) ? (q.options as unknown[]).map((o) => plain(o && typeof o === "object" ? (o as Row).text : o)).filter(Boolean).sort() : [];
  return JSON.stringify([text, options]);
}

export class HiddenAnswers {
  constructor(
    private readonly quizIds: ReadonlySet<string> = new Set(),
    private readonly bankIds: ReadonlySet<string> = new Set(),
    private readonly questionIds: ReadonlySet<string> = new Set(),
    private readonly words: ReadonlySet<string> = new Set(),
  ) {}
  quiz(id: unknown): boolean { return this.quizIds.has(String(id)); }
  bank(id: unknown): boolean { return this.bankIds.has(String(id)); }
  question(q: Row | null | undefined): boolean {
    return !!q && this.quizIds.size > 0 && (this.questionIds.has(String(q.id)) || this.quiz(q.quiz_id) || this.bank(q.bank_id) || this.words.has(wordsOf(q)));
  }
  any(questions: readonly (Row | null | undefined)[]): boolean { return questions.some((q) => this.question(q)); }
  /** The question as this person may see it; `answer_hidden` says that something was left out. */
  show(q: Row): Row { return this.question(q) ? { ...withoutAnswers(q), answer_hidden: true } : q; }
}

const NONE = new HiddenAnswers();

/** Can this person still hand in a try of the quiz? `tries`: all of theirs. */
function stillToTake(quiz: Row, tries: Row[]): boolean {
  const limit = Number(quiz.attempt_limit ?? 0);
  if (!(limit > 0) || tries.length < limit) return true;
  const minutes = Number(quiz.time_limit_minutes);
  return tries.some((a) => a.status === "in_progress" && !(minutes > 0 && Date.now() > Date.parse(String(a.started_at)) + minutes * 60_000 + TIME_LIMIT_GRACE_MS));
}

/**
 * Whose answers this request must not show, or none. `asLearner`: a student's
 * own page. What the student themselves may see there is decided elsewhere
 * (answersOpen); here it is about who else is looking at it. Throws when it
 * can't be told.
 */
export async function hiddenAnswers(req: AuthenticatedRequest, opts: { asLearner?: boolean } = {}): Promise<HiddenAnswers> {
  if (req.assistSession || req.userRole === "super_admin" || !req.schoolId) return NONE;
  const acting = (await actingIds(req)).filter((id) => !opts.asLearner || id !== req.userId);
  if (!acting.length) return NONE;
  const taking = must(await supabaseAdmin.from("course_enrollments").select("student_id, course_id, courses!inner(school_id)")
    .in("student_id", acting).eq("status", "active").eq("courses.school_id", req.schoolId)) ?? [];
  if (!taking.length) return NONE;

  // Someone without a studying role left in their old classes can't take anything there.
  const learners = await whoHasSchoolRole([...new Set(taking.map((e) => e.student_id as string))], req.schoolId, ["student", "staff"]);
  // The owner, as an admin: in their own account, or looking into someone's.
  for (const id of [...learners]) if ((id !== req.userId || req.userRole === "admin") && (await isSchoolOwner(id, req.schoolId))) learners.delete(id);
  const mine = taking.filter((e) => learners.has(e.student_id as string));
  if (!mine.length) return NONE;

  const quizzes = await fetchAllIn<Row>(mine.map((e) => e.course_id as string), (part, from, to) =>
    supabaseAdmin.from("quizzes").select("id, course_id, attempt_limit, time_limit_minutes").in("course_id", part).order("id").range(from, to));
  const attempts = await fetchAllIn<Row>(quizzes.map((q) => q.id as string), (part, from, to) =>
    supabaseAdmin.from("quiz_attempts").select("*").in("quiz_id", part).in("student_id", [...learners]).order("id").range(from, to));
  const quizIds = new Set<string>();
  for (const quiz of quizzes) for (const e of mine) {
    if (e.course_id === quiz.course_id && stillToTake(quiz, attempts.filter((a) => a.quiz_id === quiz.id && a.student_id === e.student_id))) quizIds.add(quiz.id as string);
  }
  if (!quizIds.size) return NONE;

  const own = await fetchAllIn<Row>([...quizIds], (part, from, to) =>
    supabaseAdmin.from("quiz_questions").select("*").in("quiz_id", part).order("id").range(from, to));
  // question-banks.sql may not have been run: no banks then.
  const bankIds = new Set<string>();
  const ids = [...quizIds];
  for (let i = 0; i < ids.length; i += 150) {
    for (const d of mustIfThere(await supabaseAdmin.from("quiz_bank_draws").select("bank_id").in("quiz_id", ids.slice(i, i + 150))) ?? []) bankIds.add(d.bank_id as string);
  }
  // Also those already drawn for a try under way, wherever they are now.
  const drawn = attempts.filter((a) => a.status === "in_progress" && quizIds.has(a.quiz_id as string)).flatMap(drawnIdsOf);
  const banked = [
    ...(await fetchAllIn<Row>([...bankIds], (part, from, to) => supabaseAdmin.from("question_bank_questions").select("id, question, options").in("bank_id", part).order("id").range(from, to))),
    ...(await fetchAllIn<Row>(drawn, (part, from, to) => supabaseAdmin.from("question_bank_questions").select("id, question, options").in("id", part).order("id").range(from, to))),
  ];
  const all = [...own, ...banked];
  return new HiddenAnswers(quizIds, bankIds, new Set(all.map((q) => q.id as string)), new Set(all.map(wordsOf).filter(Boolean)));
}

/** hiddenAnswers, or null after answering 503. */
export async function hiddenAnswersOr503(req: AuthenticatedRequest, res: Response): Promise<HiddenAnswers | null> {
  try {
    return await hiddenAnswers(req);
  } catch {
    tenantLookupFailed(res);
    return null;
  }
}

/** Answers 403 `quiz_to_take` (or 503) and returns true when `is` says this person still has to take it. */
export async function refuseQuizToTake(req: AuthenticatedRequest, res: Response, is: (h: HiddenAnswers) => boolean): Promise<boolean> {
  const hidden = await hiddenAnswersOr503(req, res);
  if (!hidden) return true;
  if (!is(hidden)) return false;
  res.status(403).json(QUIZ_TO_TAKE);
  return true;
}
