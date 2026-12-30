import { waitingAmong } from "./quizMarks";
import { supabaseAdmin } from "./supabase";
import { must } from "./must";
import { attendancePercentOf, tallyAttendance } from "./attendanceStats";
import {
  hasLateColumns,
  inTheirFavour,
  getExtension,
  effectiveDueDate,
  minutesLate,
  penaltyPercent,
  latePolicyOf,
  applyPenalty,
} from "./lateWork";
import { dispatchNotifications, studentAndParentRecipients } from "./notifyAudience";
import { msg, t, type Locale } from "../i18n";

// ---------------------------------------------------------------------------
// gradeSubmission — the one correct path for setting a submission's grade.
//
// Previously two separate routes did this (submissions.ts's PATCH, which
// the gradebook UI actually calls but never wrote to `transcripts`, and
// grading.ts's PUT, which did write transcripts but referenced columns
// that don't exist — assignments.school_id, assignments.max_grade — and
// was effectively dead/broken). This is now the single implementation
// both routes call, so a grade always: updates the submission, upserts
// the corresponding transcript row, and notifies the student.
// ---------------------------------------------------------------------------

export interface GradeSubmissionParams {
  submissionId: string;
  grade?: number;
  rubricScores?: Record<string, number>;
  feedback?: string | null;
  gradedBy: string | undefined;
  /** Default true: notify the student + linked parents. */
  notify?: boolean;
  /** When the mark the marker's page showed was given (null: none). Left out: not checked. */
  seenGradedAt?: string | null;
  /** The marker agreed that plain points erase the scores given with the rubric. */
  eraseRubricScores?: boolean;
}

export type GradeSubmissionResult =
  | { ok: true; submission: Record<string, unknown> }
  | { ok: false; status: number; error: string; code?: string; grade?: number | null; gradedAt?: string | null; mine?: boolean };

/** The refusal when someone else marked it since the page that is saving was loaded. */
export const MARKED_MEANWHILE = { code: "marked_meanwhile", error: "Someone else marked this while you had it open. Reload to see their mark, then change it if you need to." } as const;

/** The refusal when plain points would erase the scores given with a rubric, and nobody said they may. */
export const RUBRIC_SCORES_ERASED = { code: "rubric_scores_erased", error: "This work was marked with a rubric. Saving plain points erases the rubric scores. Confirm that you want this, or mark it with the rubric." } as const;

export const hasRubricScores = (s: Record<string, unknown>): boolean => !!s.rubric_scores && typeof s.rubric_scores === "object" && Object.keys(s.rubric_scores).length > 0;

const meanwhile = (s: Record<string, unknown>, marker: string | undefined): GradeSubmissionResult => ({
  ok: false, status: 409, ...MARKED_MEANWHILE,
  // The score as given, before any late penalty: what the marker's box shows.
  grade: ((s.raw_grade ?? s.grade) as number | null | undefined) ?? null,
  gradedAt: (s.graded_at as string | null) ?? null,
  // Their own mark: the answer to their last save got lost, nobody else marked it.
  mine: !!marker && s.graded_by === marker,
});

export async function gradeSubmission(params: GradeSubmissionParams): Promise<GradeSubmissionResult> {
  const { submissionId, grade, rubricScores, feedback, gradedBy } = params;

  if ((grade === undefined || grade === null) && !rubricScores) {
    return { ok: false, status: 400, error: "grade (or rubricScores) is required" };
  }

  const { data: existing, error: fetchError } = await supabaseAdmin
    .from("submissions")
    // "*" on both so the late-work columns are picked up when
    // late-work-and-alerts.sql has been applied, and ignored when not.
    .select("*, assignments:assignment_id (*, courses:course_id (id, school_id))")
    .eq("id", submissionId)
    .single();

  if (fetchError || !existing) {
    return { ok: false, status: 404, error: "Submission not found" };
  }

  const assignment = existing.assignments as unknown as Record<string, unknown> & {
    id: string;
    title: string;
    course_id: string | null;
    points_possible: number | null;
    rubric: { id: string; name: string; maxPoints: number }[] | null;
    courses: { id: string; school_id: string | null } | null;
  } | null;

  const gradedAt = (existing.graded_at as string | null) ?? null;
  const instant = (v: string | null) => (v ? Date.parse(v) : null);
  if (params.seenGradedAt !== undefined && instant(params.seenGradedAt) !== instant(gradedAt)) return meanwhile(existing, gradedBy);

  const updates: Record<string, unknown> = {
    status: "graded",
    graded_by: gradedBy ?? null,
    graded_at: new Date().toISOString(),
  };
  if (feedback !== undefined) updates.feedback = feedback;

  let finalGrade: number;
  let keepRubric = false;

  if (rubricScores) {
    const rubric = assignment?.rubric ?? null;
    if (!rubric || rubric.length === 0) {
      return { ok: false, status: 400, error: "This assignment has no rubric to grade against" };
    }

    let total = 0;
    const validatedScores: Record<string, { score: number }> = {};
    for (const criterion of rubric) {
      const raw = rubricScores[criterion.id];
      if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > criterion.maxPoints) {
        return {
          ok: false,
          status: 400,
          error: `Score for "${criterion.name}" must be between 0 and ${criterion.maxPoints}`,
        };
      }
      validatedScores[criterion.id] = { score: raw };
      total += raw;
    }

    updates.rubric_scores = validatedScores;
    updates.grade = total;
    finalGrade = total;
  } else {
    const pointsPossible = assignment?.points_possible;
    if (
      typeof grade !== "number" ||
      !Number.isFinite(grade) ||
      grade < 0 ||
      (typeof pointsPossible === "number" && grade > pointsPossible)
    ) {
      return { ok: false, status: 400, error: typeof pointsPossible === "number" ? `Grade must be a number between 0 and ${pointsPossible}` : "Grade must be a number, 0 or more" };
    }
    updates.grade = grade;
    // The points it already has (new feedback, say) leave the rubric as it is;
    // others replace it, and only when the marker said so.
    const before = (existing.raw_grade ?? existing.grade) as number | null | undefined;
    if (hasRubricScores(existing) && before !== null && before !== undefined && Number(before) === grade) keepRubric = true;
    else if (hasRubricScores(existing) && params.eraseRubricScores !== true) return { ok: false, status: 409, ...RUBRIC_SCORES_ERASED };
    else updates.rubric_scores = null;
    finalGrade = grade;
  }

  // Late penalty: the teacher's score is the raw grade; `grade` stores the
  // score after the penalty so every gradebook/transcript reader stays
  // consistent. Lateness is re-measured now against the student's effective
  // due date (an extension may have been granted after they handed in).
  if (assignment && hasLateColumns(assignment) && "raw_grade" in existing) {
    let ext: Awaited<ReturnType<typeof getExtension>>;
    try {
      ext = existing.student_id ? await getExtension(existing.assignment_id as string, existing.student_id as string) : null;
    } catch (err) {
      console.warn("[gradingEngine] extension lookup failed:", (err as Error)?.message);
      return { ok: false, status: 500, error: "The grade could not be saved. Please try again." };
    }
    const due = effectiveDueDate(assignment.due_date as string | null, ext);
    const lateNow = minutesLate(existing.submitted_at as string | null, due);
    // A date moved back or a rule made stricter since they handed in doesn't count against them.
    const { mins, pct } = inTheirFavour(existing, lateNow, penaltyPercent(latePolicyOf(assignment), Math.min(lateNow, Number(existing.minutes_late) || 0), ext?.waivePenalty === true));
    updates.raw_grade = finalGrade;
    updates.late_penalty_percent = pct;
    updates.submitted_late = mins > 0;
    updates.minutes_late = mins;
    finalGrade = applyPenalty(finalGrade, pct);
    updates.grade = finalGrade;
  }

  // The mark is for the work read above: if the student handed in again
  // between that read and this write, nothing is written (the teacher reloads
  // and grades what is there now).
  let write = supabaseAdmin.from("submissions").update(updates).eq("id", submissionId);
  write = existing.submitted_at ? write.eq("submitted_at", existing.submitted_at as string) : write.is("submitted_at", null);
  // Nor over a mark given in that moment, when the page says what it showed.
  if (params.seenGradedAt !== undefined) write = gradedAt ? write.eq("graded_at", gradedAt) : write.is("graded_at", null);
  // Nor over rubric scores given in that moment.
  const plain = !rubricScores && !keepRubric && params.eraseRubricScores !== true;
  if (plain && existing.rubric_scores == null) write = write.is("rubric_scores", null);
  const { data: updated, error: updateError } = await write.select().maybeSingle();

  if (updateError) {
    console.warn("[gradingEngine] grade update failed:", updateError.message);
    return { ok: false, status: 500, error: "The grade could not be saved. Please try again." };
  }
  if (!updated) {
    if (params.seenGradedAt !== undefined || plain) {
      const { data: now } = await supabaseAdmin.from("submissions").select("*").eq("id", submissionId).maybeSingle();
      if (now && plain && params.seenGradedAt === undefined && hasRubricScores(now)) return { ok: false, status: 409, ...RUBRIC_SCORES_ERASED };
      if (now && params.seenGradedAt !== undefined && instant((now.graded_at as string | null) ?? null) !== instant(gradedAt)) return meanwhile(now, gradedBy);
    }
    return { ok: false, status: 409, error: "The student handed in this work again just now. Reload to see it, then grade it." };
  }

  // The transcript's row, tried twice: left behind, the student's transcript
  // kept the old grade (or none) and nothing ever put it right. Said below,
  // after the notice: saving the same grade again writes it, but doesn't notify.
  const transcript = {
    student_id: existing.student_id,
    school_id: assignment?.courses?.school_id ?? null,
    course_id: assignment?.course_id ?? null,
    assignment_id: existing.assignment_id,
    submission_id: existing.id,
    grade: String(finalGrade),
    // As the submission keeps it: a new score alone took it off the transcript.
    feedback: (feedback !== undefined ? feedback : (existing.feedback as string | null)) ?? null,
    graded_at: updates.graded_at,
  };
  const recordTranscript = async () => (await supabaseAdmin.from("transcripts").upsert(transcript, { onConflict: "submission_id" })).error;
  const transcriptError = (await recordTranscript()) && (await recordTranscript());
  if (transcriptError) console.error("[gradingEngine] transcript upsert failed:", transcriptError.message);

  // Re-saving the same mark (e.g. reopening the grading panel and pressing
  // Save) must not notify the student and parents again.
  const prevScore = (existing as Record<string, unknown>).raw_grade ?? existing.grade;
  const unchanged =
    existing.status === "graded" &&
    prevScore !== null && prevScore !== undefined &&
    Number(prevScore) === Number(updates.raw_grade ?? updates.grade) &&
    (feedback === undefined || (feedback ?? null) === (existing.feedback ?? null));

  if (existing.student_id && params.notify !== false && !unchanged) {
    const studentId = existing.student_id as string;
    const points = typeof assignment?.points_possible === "number" ? (assignment.points_possible as number) : null;
    const penalty =
      typeof updates.late_penalty_percent === "number" && updates.late_penalty_percent > 0 ? (updates.late_penalty_percent as number) : null;
    const gradeBody = (l: Locale) => {
      const score = points === null ? t(l, "notifications.grade.score", { score: String(finalGrade) }) : t(l, "notifications.grade.score_points", { score: String(finalGrade), points });
      const parts = [penalty === null ? `${score}.` : `${score} ${t(l, "notifications.grade.penalty", { percent: penalty })}.`];
      if (feedback) parts.push(t(l, "notifications.grade.feedback"));
      return parts.join(" ");
    };
    studentAndParentRecipients([studentId], () => "/dashboard/student/assignments")
      .then((recipients) =>
        dispatchNotifications({
          recipients,
          type: "grade",
          category: "grades",
          title: assignment?.title
            ? msg("notifications.grade.title", { title: assignment.title as string })
            : msg("notifications.grade.title_untitled"),
          body: gradeBody,
          excludeUserId: gradedBy ?? null,
          metadata: { submissionId: existing.id, assignmentId: existing.assignment_id, studentId, courseId: assignment?.course_id ?? null },
          schoolId: assignment?.courses?.school_id ?? null,
          courseId: assignment?.course_id ?? null,
          // Only a student still in the school (and their parents while they are).
          membersOnly: true,
          // The same mark saved twice at once (double click, two tabs) notifies once.
          dedupeKey: `grade:${existing.id}:${String(finalGrade)}:${feedback ? String(feedback).length : 0}`,
          dedupeWindowSeconds: 600,
        })
      )
      .catch((error) => console.warn("[gradingEngine] grade notification failed:", error?.message ?? error));
  }

  // Certificates in "issue automatically" mode: a grade may complete the
  // course. Fire-and-forget; a no-op unless the school opted into auto mode.
  // (Dynamic import: lib/certificates imports this module.)
  if (existing.student_id && assignment?.course_id) {
    const sid = existing.student_id as string;
    const cid = assignment.course_id;
    import("./certificates")
      .then((m) => m.maybeIssueCertificate(sid, cid))
      .catch((e) => console.warn("[gradingEngine] certificate check failed:", e));
  }

  // A database without the table, or a row it refuses, never blocks the grade.
  if (transcriptError && !/^(23|42|PGRST)/.test(transcriptError.code ?? "")) return { ok: false, status: 500, error: "The grade is not on the student's transcript yet. Save it again in a moment." };
  return { ok: true, submission: updated };
}

// ---------------------------------------------------------------------------
// computeCourseGrade — the one correct formula for "what's this student's
// grade in this course," blending assignments, quizzes, and (optionally,
// per the course's own attendance_weight_percent setting) attendance.
// Every aggregate-grade call site in the app should go through this rather
// than recomputing its own average — previously ten different places each
// had a slightly different, sometimes-disagreeing formula.
// ---------------------------------------------------------------------------

export interface CourseGradeBreakdown {
  academicPercent: number | null;
  attendancePercent: number | null;
  attendanceWeightPercent: number;
  overallPercent: number | null;
  assignmentPointsEarned: number;
  assignmentPointsPossible: number;
  quizPointsEarned: number;
  quizPointsPossible: number;
  /** Quizzes left out because the latest attempt still waits for a teacher's mark (lib/quizMarks.ts). */
  quizzesWaiting: number;
}

/**
 * `heldQuizScores: "exclude"` leaves out quizzes whose scores the teacher is
 * holding back (release_scores_immediately is not true, the same rule the
 * quiz pages use). Pass it wherever the grade is shown to the STUDENT, a
 * parent or anyone outside the school: otherwise the course grade moves the
 * moment a held quiz is submitted and gives its score away. Teachers and
 * admins (gradebook) see every quiz.
 */
export interface CourseGradeOptions {
  heldQuizScores?: "include" | "exclude";
}

/**
 * Quiz ids of a course that count, given the options (quizzes rows: select
 * "*"). Never an unpublished one, as with assignments: publishing it again
 * brings its results back.
 */
function countedQuizIds(rows: Record<string, unknown>[] | null | undefined, opts: CourseGradeOptions): string[] {
  return (rows ?? [])
    .filter((q) => q.is_published === true)
    .filter((q) => opts.heldQuizScores !== "exclude" || q.release_scores_immediately === true)
    .map((q) => q.id as string);
}

export async function computeCourseGrade(courseId: string, studentId: string, opts: CourseGradeOptions = {}): Promise<CourseGradeBreakdown> {
  const [courseRes, assignmentsRes, quizzesRes, attendanceRes] = await Promise.all([
    supabaseAdmin.from("courses").select("attendance_weight_percent").eq("id", courseId).maybeSingle(),
    supabaseAdmin
      .from("assignments")
      .select("id, points_possible, submissions:submissions(grade, student_id)")
      .eq("course_id", courseId)
      .eq("is_published", true)
      // This student's only: the database hands over at most 1,000 rows of an
      // embedded list, and in a bigger course theirs could be left out.
      .eq("submissions.student_id", studentId),
    // "*": tolerates a database without release_scores_immediately.
    supabaseAdmin.from("quizzes").select("*").eq("course_id", courseId),
    supabaseAdmin.from("attendance").select("status").eq("course_id", courseId).eq("student_id", studentId),
  ]);

  // A failed lookup is not "no grades": a mark worked out from half the data
  // would go onto transcripts and certificates. The callers answer an error.
  const failed = courseRes.error ?? assignmentsRes.error ?? quizzesRes.error ?? attendanceRes.error;
  if (failed) throw new Error(`course grade lookup failed: ${failed.message}`);

  const assignments = ((assignmentsRes.data ?? []) as unknown as { id: string; points_possible: number | null; submissions: { grade: number | null; student_id: string }[] | null }[]).map((a) => {
    const mine = (a.submissions ?? []).find((s) => s.student_id === studentId);
    return { points_possible: a.points_possible, grade: mine ? mine.grade : null };
  });

  const quizIds = countedQuizIds(quizzesRes.data as Record<string, unknown>[] | null, opts);
  let attempts: AttemptRow[] = [];
  if (quizIds.length > 0) {
    const { data, error } = await supabaseAdmin
      .from("quiz_attempts")
      .select("id, quiz_id, earned_points, total_points, submitted_at, status")
      .in("quiz_id", quizIds)
      .eq("student_id", studentId)
      // "graded" = every question marked (auto-only quizzes, or essays marked
      // by the teacher); "submitted" = still waiting on essay marks.
      .in("status", ["submitted", "graded"])
      .order("submitted_at", { ascending: false });
    if (error) throw new Error(`course grade lookup failed: ${error.message}`);
    attempts = (data ?? []) as AttemptRow[];
  }
  const waiting = await waitingAmong(attempts);

  return breakdownOf(
    assignments,
    attempts,
    waiting,
    (attendanceRes.data ?? []) as { status?: unknown }[],
    (courseRes.data?.attendance_weight_percent as number | null) ?? 0
  );
}

interface AttemptRow { id: string; status: string | null; quiz_id: string; earned_points: number | null; total_points: number | null; submitted_at?: string | null }

/**
 * The formula itself, from one student's rows: each published assignment's
 * points and that student's grade on it (null = not graded), their quiz
 * attempts newest first, their attendance rows and the course's weighting.
 * computeCourseGrade() and computeCourseGrades() both use it, so the
 * gradebook (many students at once) and every single-student view agree.
 */
function breakdownOf(
  assignments: { points_possible: number | null; grade: number | null }[],
  attemptsNewestFirst: AttemptRow[],
  /** Attempts that wait for a teacher's mark. */
  waiting: Set<string>,
  attendanceRows: { status?: unknown }[],
  attendanceWeightPercent: number
): CourseGradeBreakdown {
  let assignmentPointsEarned = 0;
  let assignmentPointsPossible = 0;
  for (const a of assignments) {
    const possible = a.points_possible ?? 0;
    if (possible <= 0) continue;
    if (a.grade === null || a.grade === undefined) continue;
    assignmentPointsEarned += a.grade;
    assignmentPointsPossible += possible;
  }

  let quizPointsEarned = 0;
  let quizPointsPossible = 0;
  let quizzesWaiting = 0;
  // Best (most recent, since the rows are newest first) attempt per quiz.
  const seenQuiz = new Set<string>();
  for (const attempt of attemptsNewestFirst) {
    const qid = attempt.quiz_id;
    if (seenQuiz.has(qid)) continue;
    seenQuiz.add(qid);
    if (waiting.has(attempt.id)) {
      quizzesWaiting += 1;
      continue;
    }
    const earned = attempt.earned_points ?? 0;
    const total = attempt.total_points ?? 0;
    if (total <= 0) continue;
    quizPointsEarned += earned;
    quizPointsPossible += total;
  }

  const academicPointsEarned = assignmentPointsEarned + quizPointsEarned;
  const academicPointsPossible = assignmentPointsPossible + quizPointsPossible;
  const academicPercent = academicPointsPossible > 0 ? (academicPointsEarned / academicPointsPossible) * 100 : null;

  // Shared definition (lib/attendance.ts): present + late attended, excused
  // and unmarked sessions not counted.
  const attendancePercent = attendancePercentOf(tallyAttendance(attendanceRows));

  let overallPercent: number | null;
  if (attendanceWeightPercent > 0 && attendancePercent !== null && academicPercent !== null) {
    const w = attendanceWeightPercent / 100;
    overallPercent = academicPercent * (1 - w) + attendancePercent * w;
  } else {
    overallPercent = academicPercent;
  }

  return {
    academicPercent: academicPercent !== null ? Math.round(academicPercent * 10) / 10 : null,
    attendancePercent: attendancePercent !== null ? Math.round(attendancePercent * 10) / 10 : null,
    attendanceWeightPercent,
    overallPercent: overallPercent !== null ? Math.round(overallPercent * 10) / 10 : null,
    assignmentPointsEarned,
    assignmentPointsPossible,
    quizPointsEarned,
    quizPointsPossible,
    quizzesWaiting,
  };
}

/**
 * computeCourseGrade() for many students of one course in a handful of
 * queries. The gradebook used to call computeCourseGrade() once per student:
 * each call re-read every submission of every student in the course, so a
 * 1,500-student course meant ~6,000 requests and ~8 s per page load.
 */
export async function computeCourseGrades(courseId: string, studentIds: string[], opts: CourseGradeOptions = {}): Promise<Map<string, CourseGradeBreakdown>> {
  const out = new Map<string, CourseGradeBreakdown>();
  const ids = Array.from(new Set(studentIds));
  if (ids.length === 0) return out;
  const [courseRes, assignmentsRes, quizzesRes] = await Promise.all([
    supabaseAdmin.from("courses").select("attendance_weight_percent").eq("id", courseId).maybeSingle(),
    supabaseAdmin.from("assignments").select("id, points_possible").eq("course_id", courseId).eq("is_published", true),
    supabaseAdmin.from("quizzes").select("*").eq("course_id", courseId),
  ]);
  // As in computeCourseGrade(): a failed lookup is not "no grades".
  const failed = courseRes.error ?? assignmentsRes.error ?? quizzesRes.error;
  if (failed) throw new Error(`course grades lookup failed: ${failed.message}`);
  const assignments = (assignmentsRes.data ?? []) as { id: string; points_possible: number | null }[];
  const assignmentIds = assignments.map((a) => a.id);
  const quizIds = countedQuizIds(quizzesRes.data as Record<string, unknown>[] | null, opts);
  const wanted = new Set(ids);

  const [subsRes, attemptsRes, attendanceRes] = await Promise.all([
    assignmentIds.length
      ? supabaseAdmin.from("submissions").select("assignment_id, student_id, grade").in("assignment_id", assignmentIds)
      : Promise.resolve({ data: [] as { assignment_id: string; student_id: string; grade: number | null }[] }),
    quizIds.length
      ? supabaseAdmin
          .from("quiz_attempts")
          .select("id, quiz_id, student_id, earned_points, total_points, submitted_at, status")
          .in("quiz_id", quizIds)
          .in("status", ["submitted", "graded"])
          .order("submitted_at", { ascending: false })
      : Promise.resolve({ data: [] as (AttemptRow & { student_id: string })[] }),
    supabaseAdmin.from("attendance").select("student_id, status").eq("course_id", courseId),
  ]);

  for (const r of [subsRes, attemptsRes, attendanceRes] as { error?: { message: string } | null }[]) {
    if (r.error) throw new Error(`course grades lookup failed: ${r.error.message}`);
  }

  const waiting = await waitingAmong((attemptsRes.data ?? []) as AttemptRow[]);

  const gradeBy = new Map<string, number | null>();
  for (const s of (subsRes.data ?? []) as { assignment_id: string; student_id: string; grade: number | null }[]) {
    if (!wanted.has(s.student_id)) continue;
    const key = `${s.student_id}:${s.assignment_id}`;
    if (!gradeBy.has(key)) gradeBy.set(key, s.grade);
  }
  const attemptsBy = new Map<string, AttemptRow[]>();
  for (const a of (attemptsRes.data ?? []) as (AttemptRow & { student_id: string })[]) {
    if (!wanted.has(a.student_id)) continue;
    (attemptsBy.get(a.student_id) ?? attemptsBy.set(a.student_id, []).get(a.student_id)!).push(a);
  }
  const attendanceBy = new Map<string, { status?: unknown }[]>();
  for (const r of (attendanceRes.data ?? []) as { student_id: string; status: unknown }[]) {
    if (!wanted.has(r.student_id)) continue;
    (attendanceBy.get(r.student_id) ?? attendanceBy.set(r.student_id, []).get(r.student_id)!).push(r);
  }
  const weight = (courseRes.data?.attendance_weight_percent as number | null) ?? 0;
  for (const id of ids) {
    out.set(
      id,
      breakdownOf(
        assignments.map((a) => ({ points_possible: a.points_possible, grade: gradeBy.has(`${id}:${a.id}`) ? gradeBy.get(`${id}:${a.id}`)! : null })),
        attemptsBy.get(id) ?? [],
        waiting,
        attendanceBy.get(id) ?? [],
        weight
      )
    );
  }
  return out;
}

export interface UnpublishedQuiz { id: string; title: string; students: number }

/**
 * Unpublished quizzes of a course that students have results on: they count
 * in no grade until published again, and the teacher is told so (gradebook,
 * and before unpublishing one: `onlyQuizId`, whatever its state). `students`
 * is how many students' result (their latest attempt, as in the grade) that is.
 */
export async function resultsNotCounted(courseId: string, onlyQuizId?: string): Promise<UnpublishedQuiz[]> {
  let q = supabaseAdmin.from("quizzes").select("id, title").eq("course_id", courseId);
  q = onlyQuizId ? q.eq("id", onlyQuizId) : q.not("is_published", "is", true);
  const quizzes = (must(await q) ?? []) as { id: string; title: string | null }[];
  if (quizzes.length === 0) return [];
  const [attempts, enrolled] = await Promise.all([
    supabaseAdmin
      .from("quiz_attempts")
      .select("quiz_id, student_id, total_points, submitted_at")
      .in("quiz_id", quizzes.map((x) => x.id))
      .in("status", ["submitted", "graded"])
      .order("submitted_at", { ascending: false }),
    supabaseAdmin.from("course_enrollments").select("student_id").eq("course_id", courseId).eq("status", "active"),
  ]);
  const active = new Set((must(enrolled) ?? []).map((e) => e.student_id as string));
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  for (const a of must(attempts) ?? []) {
    const key = `${a.quiz_id}:${a.student_id}`;
    if (seen.has(key) || !active.has(a.student_id as string)) continue;
    seen.add(key);
    if (Number(a.total_points ?? 0) > 0) counts.set(a.quiz_id as string, (counts.get(a.quiz_id as string) ?? 0) + 1);
  }
  return quizzes.filter((x) => counts.has(x.id)).map((x) => ({ id: x.id, title: x.title ?? "Quiz", students: counts.get(x.id)! }));
}

/** A-F letter grade from a 0-100 percentage, matching the thresholds already used client-side. */
export function percentToLetterGrade(percent: number | null): string | null {
  if (percent === null) return null;
  if (percent >= 90) return "A";
  if (percent >= 80) return "B";
  if (percent >= 70) return "C";
  if (percent >= 60) return "D";
  return "F";
}

/** 0-4 GPA points from a 0-100 percentage, matching StudentTranscript's existing mapping. */
export function percentToGpaPoints(percent: number | null): number | null {
  if (percent === null) return null;
  if (percent >= 90) return 4;
  if (percent >= 80) return 3;
  if (percent >= 70) return 2;
  if (percent >= 60) return 1;
  return 0;
}
