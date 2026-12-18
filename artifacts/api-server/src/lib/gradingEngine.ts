import { supabaseAdmin } from "./supabase";
import { attendancePercentOf, tallyAttendance } from "./attendanceStats";
import {
  hasLateColumns,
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
}

export type GradeSubmissionResult =
  | { ok: true; submission: Record<string, unknown> }
  | { ok: false; status: number; error: string };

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

  const updates: Record<string, unknown> = {
    status: "graded",
    graded_by: gradedBy ?? null,
    graded_at: new Date().toISOString(),
  };
  if (feedback !== undefined) updates.feedback = feedback;

  let finalGrade: number;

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
      const bound = typeof pointsPossible === "number" ? ` and ${pointsPossible}` : "";
      return { ok: false, status: 400, error: `Grade must be a number between 0${bound}` };
    }
    updates.grade = grade;
    updates.rubric_scores = null;
    finalGrade = grade;
  }

  // Late penalty: the teacher's score is the raw grade; `grade` stores the
  // score after the penalty so every gradebook/transcript reader stays
  // consistent. Lateness is re-measured now against the student's effective
  // due date (an extension may have been granted after they handed in).
  if (assignment && hasLateColumns(assignment) && "raw_grade" in existing) {
    const ext = existing.student_id ? await getExtension(existing.assignment_id as string, existing.student_id as string) : null;
    const due = effectiveDueDate(assignment.due_date as string | null, ext);
    const mins = minutesLate(existing.submitted_at as string | null, due);
    const pct = penaltyPercent(latePolicyOf(assignment), mins, ext?.waivePenalty === true);
    updates.raw_grade = finalGrade;
    updates.late_penalty_percent = pct;
    updates.submitted_late = mins > 0;
    updates.minutes_late = mins;
    finalGrade = applyPenalty(finalGrade, pct);
    updates.grade = finalGrade;
  }

  const { data: updated, error: updateError } = await supabaseAdmin
    .from("submissions")
    .update(updates)
    .eq("id", submissionId)
    .select()
    .single();

  if (updateError || !updated) {
    return { ok: false, status: 500, error: updateError?.message ?? "Failed to update submission" };
  }

  // Fire-and-forget: transcript row + notification. Never block the grade
  // response on these — a transcript/notification failure shouldn't make
  // the grade itself appear to have failed to save.
  supabaseAdmin
    .from("transcripts")
    .upsert(
      {
        student_id: existing.student_id,
        school_id: assignment?.courses?.school_id ?? null,
        course_id: assignment?.course_id ?? null,
        assignment_id: existing.assignment_id,
        submission_id: existing.id,
        grade: String(finalGrade),
        feedback: feedback ?? null,
        graded_at: updates.graded_at,
      },
      { onConflict: "submission_id" }
    )
    .then(({ error }) => {
      if (error) console.warn("[gradingEngine] transcript upsert failed:", error.message);
    });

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
          metadata: { submissionId: existing.id, assignmentId: existing.assignment_id, studentId },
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
}

export async function computeCourseGrade(courseId: string, studentId: string): Promise<CourseGradeBreakdown> {
  const [courseRes, assignmentsRes, quizzesRes, attendanceRes] = await Promise.all([
    supabaseAdmin.from("courses").select("attendance_weight_percent").eq("id", courseId).maybeSingle(),
    supabaseAdmin
      .from("assignments")
      .select("id, points_possible, submissions:submissions(grade, student_id)")
      .eq("course_id", courseId)
      .eq("is_published", true),
    supabaseAdmin.from("quizzes").select("id").eq("course_id", courseId),
    supabaseAdmin.from("attendance").select("status").eq("course_id", courseId).eq("student_id", studentId),
  ]);

  let assignmentPointsEarned = 0;
  let assignmentPointsPossible = 0;
  for (const a of assignmentsRes.data ?? []) {
    const possible = (a.points_possible as number | null) ?? 0;
    if (possible <= 0) continue;
    const subs = (a.submissions as unknown as { grade: number | null; student_id: string }[]) ?? [];
    const mine = subs.find((s) => s.student_id === studentId);
    if (!mine || mine.grade === null || mine.grade === undefined) continue;
    assignmentPointsEarned += mine.grade;
    assignmentPointsPossible += possible;
  }

  let quizPointsEarned = 0;
  let quizPointsPossible = 0;
  const quizIds = (quizzesRes.data ?? []).map((q) => q.id as string);
  if (quizIds.length > 0) {
    const { data: attempts } = await supabaseAdmin
      .from("quiz_attempts")
      .select("quiz_id, earned_points, total_points, submitted_at")
      .in("quiz_id", quizIds)
      .eq("student_id", studentId)
      // "graded" = every question marked (auto-only quizzes, or essays marked
      // by the teacher); "submitted" = still waiting on essay marks.
      .in("status", ["submitted", "graded"])
      .order("submitted_at", { ascending: false });

    // Best (most recent, since order is submitted_at desc) attempt per quiz.
    const seenQuiz = new Set<string>();
    for (const attempt of attempts ?? []) {
      const qid = attempt.quiz_id as string;
      if (seenQuiz.has(qid)) continue;
      seenQuiz.add(qid);
      const earned = (attempt.earned_points as number | null) ?? 0;
      const total = (attempt.total_points as number | null) ?? 0;
      if (total <= 0) continue;
      quizPointsEarned += earned;
      quizPointsPossible += total;
    }
  }

  const academicPointsEarned = assignmentPointsEarned + quizPointsEarned;
  const academicPointsPossible = assignmentPointsPossible + quizPointsPossible;
  const academicPercent = academicPointsPossible > 0 ? (academicPointsEarned / academicPointsPossible) * 100 : null;

  // Shared definition (lib/attendance.ts): present + late attended, excused
  // and unmarked sessions not counted.
  const attendancePercent = attendancePercentOf(tallyAttendance(attendanceRes.data ?? []));

  const attendanceWeightPercent = (courseRes.data?.attendance_weight_percent as number | null) ?? 0;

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
  };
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
