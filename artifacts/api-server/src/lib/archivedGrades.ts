import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";

/**
 * Archived course grades (final-fixes.sql).
 *
 * When a course is permanently deleted (a program purged from Deleted
 * programs after 10 days, or a course deleted outright), the database first
 * keeps a read-only copy of each student's final grade in it, computed the
 * same way as computeCourseGrade(). Transcripts show these next to the live
 * courses so a student's record never loses a course.
 */
export interface ArchivedCourseGrade {
  id: string;
  schoolId: string;
  programName: string | null;
  courseId: string;
  title: string;
  code: string | null;
  term: string | null;
  termStartDate: string | null;
  termEndDate: string | null;
  teacherName: string | null;
  finalPercent: number | null;
  academicPercent: number | null;
  attendancePercent: number | null;
  attendanceWeightPercent: number;
  letterGrade: string | null;
  credits: number | null;
  completed: boolean;
  assignments: {
    id: string;
    title: string;
    grade: number | null;
    pointsPossible: number | null;
    submittedAt: string | null;
    status: string;
  }[];
  lastGradedAt: string | null;
  archivedAt: string | null;
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v));

/**
 * A student's archived course grades, oldest term first. `schoolId` limits
 * them to one school (staff of a school only ever see that school's
 * records). Courses that still exist are left out, so a course is never
 * listed twice. Empty when final-fixes.sql has not been run; any other
 * failure throws (a transcript with grades silently missing is wrong).
 */
export async function loadArchivedCourseGrades(
  studentId: string,
  opts: { schoolId?: string | null; excludeCourseIds?: Iterable<string> } = {}
): Promise<ArchivedCourseGrade[]> {
  let query = supabaseAdmin
    .from("archived_course_grades")
    .select(
      "id, school_id, program_name, course_id_snapshot, course_title, course_code, term_name, term_start_date, term_end_date, teacher_name, final_percent, academic_percent, attendance_percent, attendance_weight_percent, letter_grade, credits, completed, assignments, last_graded_at, archived_at"
    )
    .eq("student_id", studentId)
    .order("term_start_date", { ascending: true, nullsFirst: true })
    .order("archived_at", { ascending: true })
    .limit(1000);
  if (opts.schoolId) query = query.eq("school_id", opts.schoolId);
  const { data, error } = await query;
  if (error) {
    // Table missing (final-fixes.sql not run yet): no archived grades.
    if (error.code === "42P01" || error.code === "PGRST205" || /does not exist|schema cache|Could not find/i.test(error.message ?? "")) return [];
    logger.warn({ err: error.message }, "archived course grades lookup failed");
    throw new Error("Could not load the archived grades");
  }
  const exclude = new Set(opts.excludeCourseIds ?? []);
  return ((data ?? []) as Record<string, unknown>[])
    .filter((r) => !exclude.has(r.course_id_snapshot as string))
    .map((r) => ({
      id: r.id as string,
      schoolId: r.school_id as string,
      programName: (r.program_name as string | null) ?? null,
      courseId: r.course_id_snapshot as string,
      title: (r.course_title as string | null) ?? "Course",
      code: (r.course_code as string | null) ?? null,
      term: (r.term_name as string | null) ?? null,
      termStartDate: (r.term_start_date as string | null) ?? null,
      termEndDate: (r.term_end_date as string | null) ?? null,
      teacherName: (r.teacher_name as string | null) ?? null,
      finalPercent: num(r.final_percent),
      academicPercent: num(r.academic_percent),
      attendancePercent: num(r.attendance_percent),
      attendanceWeightPercent: num(r.attendance_weight_percent) ?? 0,
      letterGrade: (r.letter_grade as string | null) ?? null,
      credits: num(r.credits),
      completed: r.completed === true,
      assignments: Array.isArray(r.assignments)
        ? (r.assignments as Record<string, unknown>[]).map((a) => ({
            // Prefixed for the same reason as the course entry (see routes/grading.ts).
            id: `archived-${String(a.id ?? "")}`,
            title: String(a.title ?? "Assignment"),
            grade: num(a.grade),
            pointsPossible: num(a.pointsPossible),
            submittedAt: (a.submittedAt as string | null) ?? null,
            status: String(a.status ?? "graded"),
          }))
        : [],
      lastGradedAt: (r.last_graded_at as string | null) ?? null,
      archivedAt: (r.archived_at as string | null) ?? null,
    }));
}
