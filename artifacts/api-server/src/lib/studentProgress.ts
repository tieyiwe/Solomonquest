import { waitingAmong } from "./quizMarks";
import { mustIfThere, notThere } from "./must";
import { appendAll } from "./appendAll";
import { hiddenIndex } from "./deletedPrograms";
import { supabaseAdmin } from "./supabase";
import { isNotOpenYet } from "./availability";
import { percentToLetterGrade } from "./gradingEngine";
import { mapExtension, type Extension, effectiveDueDate, minutesLate } from "./lateWork";
import { getCourseProgressForStudents } from "./courseProgress";
import { addAttendance, absenceStreak, attendancePercentOf, emptyAttendanceCounts, type AttendanceCounts } from "./attendanceStats";

/**
 * Batch student metrics for progress reports and the at-risk view.
 *
 * Grades follow gradingEngine.computeCourseGrade exactly (graded assignment
 * points + most recent submitted attempt per quiz, blended with attendance
 * when the course sets attendance_weight_percent), but computed for many
 * students at once with a fixed number of paginated queries instead of
 * 4+ queries per student per course.
 *
 * Due dates are each student's effective due date (extensions honoured).
 * Lateness is measured from submitted_at, so it works whether or not
 * late-work-and-alerts.sql has been applied.
 */

export interface RiskThresholds {
  minGradePercent: number;
  minAttendancePercent: number;
  maxMissingOrLate: number;
  inactiveDays: number;
  /** "N absences in a row" in one course (attendance-sessions.sql). */
  maxConsecutiveAbsences: number;
  /** Joining a session more than this many minutes after it started marks the student late. */
  lateGraceMinutes: number;
}

export const DEFAULT_RISK_THRESHOLDS: RiskThresholds = {
  minGradePercent: 70,
  minAttendancePercent: 80,
  maxMissingOrLate: 2,
  inactiveDays: 14,
  maxConsecutiveAbsences: 3,
  lateGraceMinutes: 10,
};

/** Window for the "missing or late work" rule. */
export const RECENT_WORK_WINDOW_DAYS = 14;

export async function getRiskThresholds(schoolId: string | null | undefined): Promise<RiskThresholds & { stored: boolean }> {
  if (!schoolId) return { ...DEFAULT_RISK_THRESHOLDS, stored: false };
  // A failure isn't "nothing set": saving one limit wrote the defaults over the others.
  const data = mustIfThere(await supabaseAdmin.from("school_risk_settings").select("*").eq("school_id", schoolId).maybeSingle());
  if (!data) return { ...DEFAULT_RISK_THRESHOLDS, stored: false };
  return {
    minGradePercent: Number(data.min_grade_percent ?? DEFAULT_RISK_THRESHOLDS.minGradePercent),
    minAttendancePercent: Number(data.min_attendance_percent ?? DEFAULT_RISK_THRESHOLDS.minAttendancePercent),
    maxMissingOrLate: Number(data.max_missing_or_late ?? DEFAULT_RISK_THRESHOLDS.maxMissingOrLate),
    inactiveDays: Number(data.inactive_days ?? DEFAULT_RISK_THRESHOLDS.inactiveDays),
    maxConsecutiveAbsences: Number(data.max_consecutive_absences ?? DEFAULT_RISK_THRESHOLDS.maxConsecutiveAbsences),
    lateGraceMinutes: Number(data.late_grace_minutes ?? DEFAULT_RISK_THRESHOLDS.lateGraceMinutes),
    stored: true,
  };
}

export interface WorkItem {
  assignmentId: string;
  title: string;
  courseId: string;
  courseTitle: string | null;
  dueDate: string | null;
  extended: boolean;
  submittedAt: string | null;
  minutesLate: number;
  latePenaltyPercent: number;
}

export interface CourseMetrics {
  courseId: string;
  courseTitle: string;
  teacherId: string | null;
  gradePercent: number | null;
  letterGrade: string | null;
  attendancePercent: number | null;
  /** total = sessions that count (present + late + absent); excused and unmarked are left out. */
  attendance: AttendanceCounts;
  /** Current run of absences in this course (newest marked sessions). */
  absenceStreak: number;
  assignmentsPublished: number;
  assignmentsSubmitted: number;
  missingCount: number;
  lateCount: number;
  quizzesTaken: number;
  /** Of those, waiting for a teacher's mark: in no average until then (lib/quizMarks.ts). */
  quizzesWaiting: number;
  // COURSE COMPLETION: course modules/lessons (getCourseProgress) are being
  // built separately. Once lib/getCourseProgress exists, fill this with its
  // completion % per (course, student); the UI already renders it when set.
  completionPercent: number | null;
}

export interface StudentMetrics {
  studentId: string;
  courses: CourseMetrics[];
  averageGrade: number | null;
  attendance: AttendanceCounts & { percent: number | null };
  /** Longest current absence streak across the student's courses, and where. */
  absenceStreak: { count: number; courseId: string | null; courseTitle: string | null };
  missing: WorkItem[];
  late: WorkItem[];
  recentMissingCount: number;
  recentLateCount: number;
  lastLoginAt: string | null;
}

const PAGE = 1000;
const ID_CHUNK = 150;

/**
 * Pages through a PostgREST query (default max 1000 rows per response).
 * Throws when a page can't be read: with what had arrived so far, a digest
 * told parents that nothing was missing and their child was never absent.
 */
export async function fetchAll<T>(make: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await make(from, from + PAGE - 1);
    if (!mustIfThere({ data, error: error as { message: string; code?: string } | null }) || !data) break;
    appendAll(out, data);
    if (data.length < PAGE) break;
  }
  return out;
}

/** fetchAll over chunks of an id list (keeps URLs short). */
export async function fetchAllIn<T>(ids: string[], make: (chunk: string[], from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  const unique = Array.from(new Set(ids.filter(Boolean)));
  for (let i = 0; i < unique.length; i += ID_CHUNK) {
    const part = unique.slice(i, i + ID_CHUNK);
    appendAll(out, await fetchAll<T>((from, to) => make(part, from, to)));
  }
  return out;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

type Row = Record<string, any>;

export async function computeStudentMetrics(opts: {
  courseIds: string[];
  /** Restrict to these students (default: everyone actively enrolled). */
  studentIds?: string[];
  loginLookbackDays?: number;
  now?: Date;
  /** "exclude" for a student's / parent's own view: held quiz scores don't count yet (gradingEngine CourseGradeOptions). */
  heldQuizScores?: "include" | "exclude";
}): Promise<Map<string, StudentMetrics>> {
  const now = opts.now ?? new Date();
  const result = new Map<string, StudentMetrics>();
  // Courses of a program in "Deleted programs" are left out (lib/deletedPrograms.ts).
  const hiddenCourses = (await hiddenIndex()).courseIds;
  const inputCourseIds = hiddenCourses.size ? opts.courseIds.filter((id) => !hiddenCourses.has(id)) : opts.courseIds;
  if (inputCourseIds.length === 0) return result;

  let enrollments = await fetchAllIn<Row>(inputCourseIds, (part, from, to) =>
    supabaseAdmin.from("course_enrollments").select("course_id, student_id").in("course_id", part).eq("status", "active").order("course_id").order("student_id").range(from, to)
  );
  if (opts.studentIds) {
    const allow = new Set(opts.studentIds);
    enrollments = enrollments.filter((e) => allow.has(e.student_id));
  }
  const studentIds = Array.from(new Set(enrollments.map((e) => e.student_id as string)));
  if (studentIds.length === 0) return result;
  const courseIds = Array.from(new Set(enrollments.map((e) => e.course_id as string)));

  // One student's report (or a parent's few children) reads those students'
  // rows only. Without this it read the whole class's attendance, attempts
  // and handed-in work (text included) to keep one student's: 56 pages of
  // attendance for a single report in a school with three years behind it.
  const few = opts.studentIds && studentIds.length <= 5 ? studentIds : null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ofFew = (q: any): any => (few ? q.in("student_id", few) : q);

  const lookbackDays = opts.loginLookbackDays ?? 90;
  const loginSince = new Date(now.getTime() - lookbackDays * 86400000).toISOString();

  const [courses, assignments, quizzes, attendance, logins] = await Promise.all([
    fetchAllIn<Row>(courseIds, (part, from, to) =>
      supabaseAdmin.from("courses").select("id, title, teacher_id, attendance_weight_percent").in("id", part).order("id").range(from, to)
    ),
    fetchAllIn<Row>(courseIds, (part, from, to) =>
      supabaseAdmin.from("assignments").select("*").in("course_id", part).eq("is_published", true).order("id").range(from, to)
    ),
    fetchAllIn<Row>(courseIds, (part, from, to) =>
      // Never an unpublished one, as with assignments (the shared grade engine's rule).
      supabaseAdmin.from("quizzes").select("*").in("course_id", part).eq("is_published", true).order("id").range(from, to)
    ),
    fetchAllIn<Row>(courseIds, (part, from, to) =>
      ofFew(supabaseAdmin.from("attendance").select("course_id, student_id, status, session_date").in("course_id", part)).range(from, to)
    ),
    fetchAllIn<Row>(studentIds, (part, from, to) =>
      supabaseAdmin
        .from("platform_audit_log")
        .select("performed_by, created_at")
        .eq("action", "login")
        .in("performed_by", part)
        .gte("created_at", loginSince)
        .order("created_at", { ascending: false })
        .order("id")
        .range(from, to)
    ),
  ]);

  const assignmentIds = assignments.map((a) => a.id as string);
  const quizIds = quizzes.map((q) => q.id as string);
  const studentSet = new Set(studentIds);

  const [submissions, extensionRows, attempts] = await Promise.all([
    fetchAllIn<Row>(assignmentIds, (part, from, to) =>
      ofFew(supabaseAdmin.from("submissions").select("*").in("assignment_id", part)).range(from, to)
    ),
    fetchAllIn<Row>(assignmentIds, (part, from, to) =>
      ofFew(supabaseAdmin.from("assignment_extensions").select("*").in("assignment_id", part)).range(from, to)
    ),
    fetchAllIn<Row>(quizIds, (part, from, to) =>
      ofFew(supabaseAdmin.from("quiz_attempts").select("id, quiz_id, student_id, earned_points, total_points, submitted_at, status").in("quiz_id", part))
        .in("status", ["submitted", "graded"])
        .order("submitted_at", { ascending: false })
        .order("id")
        .range(from, to)
    ),
  ]);

  const courseById = new Map(courses.map((c) => [c.id as string, c]));
  const subByKey = new Map<string, Row>();
  for (const s of submissions) if (studentSet.has(s.student_id)) subByKey.set(`${s.assignment_id}:${s.student_id}`, s);
  const extByKey = new Map<string, Extension>();
  for (const r of extensionRows) extByKey.set(`${r.assignment_id}:${r.student_id}`, mapExtension(r));
  const quizCourse = new Map(quizzes.map((q) => [q.id as string, q.course_id as string]));
  // Quizzes whose scores the teacher holds back: still "taken", but their
  // points stay out of the grade in a student's / parent's own view.
  const heldQuiz = new Set(
    opts.heldQuizScores === "exclude" ? quizzes.filter((q) => q.release_scores_immediately !== true).map((q) => q.id as string) : []
  );
  const lastLogin = new Map<string, string>();
  for (const l of logins) if (!lastLogin.has(l.performed_by)) lastLogin.set(l.performed_by, l.created_at);

  const assignmentsByCourse = new Map<string, Row[]>();
  for (const a of assignments) {
    const list = assignmentsByCourse.get(a.course_id) ?? [];
    list.push(a);
    assignmentsByCourse.set(a.course_id, list);
  }
  // Most recent submitted attempt per (quiz, student) — attempts are desc.
  const latestAttempt = new Map<string, Row>();
  for (const at of attempts) {
    const key = `${at.quiz_id}:${at.student_id}`;
    if (!latestAttempt.has(key)) latestAttempt.set(key, at);
  }
  const waiting = await waitingAmong([...latestAttempt.values()]);
  // One definition of attendance everywhere (lib/attendance.ts): present +
  // late attended, excused left out, unmarked sessions not counted.
  const attendanceByKey = new Map<string, AttendanceCounts>();
  const attendanceRowsByKey = new Map<string, Row[]>();
  for (const r of attendance) {
    const key = `${r.course_id}:${r.student_id}`;
    attendanceByKey.set(key, addAttendance(attendanceByKey.get(key) ?? emptyAttendanceCounts(), r.status));
    const list = attendanceRowsByKey.get(key) ?? [];
    list.push(r);
    attendanceRowsByKey.set(key, list);
  }

  const windowStart = now.getTime() - RECENT_WORK_WINDOW_DAYS * 86400000;
  const inWindow = (iso: string | null | undefined) => !!iso && new Date(iso).getTime() >= windowStart && new Date(iso).getTime() <= now.getTime();

  for (const studentId of studentIds) {
    const metrics: StudentMetrics = {
      studentId,
      courses: [],
      averageGrade: null,
      attendance: { ...emptyAttendanceCounts(), percent: null },
      absenceStreak: { count: 0, courseId: null, courseTitle: null },
      missing: [],
      late: [],
      recentMissingCount: 0,
      recentLateCount: 0,
      lastLoginAt: lastLogin.get(studentId) ?? null,
    };
    result.set(studentId, metrics);
  }

  for (const e of enrollments) {
    const studentId = e.student_id as string;
    const courseId = e.course_id as string;
    const metrics = result.get(studentId)!;
    const course = courseById.get(courseId);
    const courseTitle = (course?.title as string) ?? "Course";

    let aEarned = 0;
    let aPossible = 0;
    let submittedCount = 0;
    let missingCount = 0;
    let lateCount = 0;
    // An assignment whose start date hasn't come yet can't be missing, late
    // or counted against the student (at-risk, digests, progress reports).
    const published = assignmentsByCourse.get(courseId) ?? [];
    const courseAssignments = published.filter((a) => !isNotOpenYet(a, now.getTime()));
    for (const a of courseAssignments) {
      const key = `${a.id}:${studentId}`;
      const sub = subByKey.get(key);
      const ext = extByKey.get(key) ?? null;
      const due = effectiveDueDate(a.due_date as string | null, ext);
      const handedIn = !!sub && (sub.status === "submitted" || sub.status === "graded");
      const item: WorkItem = {
        assignmentId: a.id,
        title: a.title,
        courseId,
        courseTitle,
        dueDate: due,
        extended: !!ext && due === ext.extendedDueAt,
        submittedAt: (sub?.submitted_at as string | null) ?? null,
        minutesLate: 0,
        latePenaltyPercent: Number(sub?.late_penalty_percent ?? 0) || 0,
      };
      if (handedIn) {
        submittedCount += 1;
        const mins = minutesLate(sub!.submitted_at as string | null, due);
        if (mins > 0) {
          lateCount += 1;
          metrics.late.push({ ...item, minutesLate: mins });
          if (inWindow(due) || inWindow(sub!.submitted_at as string | null)) metrics.recentLateCount += 1;
        }
      } else if (due && new Date(due).getTime() < now.getTime()) {
        missingCount += 1;
        metrics.missing.push(item);
        if (inWindow(due)) metrics.recentMissingCount += 1;
      }
    }
    // The grade: every published assignment that has a mark, as in the
    // gradebook. One marked before its start date (moved, or given early)
    // counted there and on the transcript but not here.
    for (const a of published) {
      const sub = subByKey.get(`${a.id}:${studentId}`);
      const possible = Number(a.points_possible ?? 0);
      if (possible > 0 && sub && sub.grade !== null && sub.grade !== undefined) {
        aEarned += Number(sub.grade);
        aPossible += possible;
      }
    }

    let qEarned = 0;
    let qPossible = 0;
    let quizzesTaken = 0;
    let quizzesWaiting = 0;
    for (const [quizId, qCourse] of quizCourse) {
      if (qCourse !== courseId) continue;
      const at = latestAttempt.get(`${quizId}:${studentId}`);
      if (!at) continue;
      quizzesTaken += 1;
      if (heldQuiz.has(quizId)) continue;
      if (waiting.has(at.id as string)) {
        quizzesWaiting += 1;
        continue;
      }
      const total = Number(at.total_points ?? 0);
      if (total <= 0) continue;
      qEarned += Number(at.earned_points ?? 0);
      qPossible += total;
    }

    const att = attendanceByKey.get(`${courseId}:${studentId}`) ?? emptyAttendanceCounts();
    const attendancePercent = attendancePercentOf(att);
    const streak = absenceStreak(attendanceRowsByKey.get(`${courseId}:${studentId}`) ?? []);
    if (streak > metrics.absenceStreak.count) metrics.absenceStreak = { count: streak, courseId, courseTitle };
    const academic = aPossible + qPossible > 0 ? ((aEarned + qEarned) / (aPossible + qPossible)) * 100 : null;
    const weight = Number(course?.attendance_weight_percent ?? 0);
    const overall =
      weight > 0 && attendancePercent !== null && academic !== null
        ? academic * (1 - weight / 100) + attendancePercent * (weight / 100)
        : academic;

    metrics.courses.push({
      courseId,
      courseTitle,
      teacherId: (course?.teacher_id as string | null) ?? null,
      gradePercent: overall !== null ? round1(overall) : null,
      // Of the rounded figure that is shown next to it: 89.96 is "90%, A" on the transcript too.
      letterGrade: percentToLetterGrade(overall !== null ? round1(overall) : null),
      attendancePercent: attendancePercent !== null ? round1(attendancePercent) : null,
      attendance: att,
      absenceStreak: streak,
      assignmentsPublished: courseAssignments.length,
      assignmentsSubmitted: submittedCount,
      missingCount,
      lateCount,
      quizzesTaken,
      quizzesWaiting,
      completionPercent: null,
    });
    metrics.attendance.present += att.present;
    metrics.attendance.absent += att.absent;
    metrics.attendance.late += att.late;
    metrics.attendance.excused += att.excused;
    metrics.attendance.total += att.total;
  }

  for (const m of result.values()) {
    const graded = m.courses.map((c) => c.gradePercent).filter((g): g is number => g !== null);
    m.averageGrade = graded.length > 0 ? round1(graded.reduce((s, g) => s + g, 0) / graded.length) : null;
    const pct = attendancePercentOf(m.attendance);
    m.attendance.percent = pct !== null ? round1(pct) : null;
    m.courses.sort((a, b) => a.courseTitle.localeCompare(b.courseTitle));
    m.missing.sort((a, b) => (b.dueDate ?? "").localeCompare(a.dueDate ?? ""));
    m.late.sort((a, b) => (b.dueDate ?? "").localeCompare(a.dueDate ?? ""));
  }

  // Course completion % from modules (course-modules.sql). Only courses that
  // actually have module items get a value; the rest stay null so the report
  // hides the column.
  const studentsByCourse = new Map<string, string[]>();
  for (const [studentId, m] of result.entries()) {
    for (const c of m.courses) {
      const list = studentsByCourse.get(c.courseId) ?? [];
      list.push(studentId);
      studentsByCourse.set(c.courseId, list);
    }
  }
  await Promise.all(
    Array.from(studentsByCourse.entries()).map(async ([courseId, ids]) => {
      try {
        const progress = await getCourseProgressForStudents(courseId, ids);
        for (const id of ids) {
          const p = progress.get(id);
          const course = result.get(id)?.courses.find((c) => c.courseId === courseId);
          if (course && p && p.totalItems > 0) course.completionPercent = Math.round(p.percent);
        }
      } catch (err) {
        // No modules in this database, or a lookup given up for taking too long
        // (one slow extra doesn't close the page): the column is left out.
        // Anything else isn't "no modules": the digest went out without it.
        const code = (err as { dbCode?: string } | null)?.dbCode;
        if (!notThere(code) && code !== "57014") throw err;
      }
    })
  );

  return result;
}

export type RiskRule = "grade" | "attendance" | "absences" | "missing_late" | "inactive";

export interface RiskFlag {
  rule: RiskRule;
  label: string;
  /** The numbers behind `label`, so it can be worded in another language. */
  params?: Record<string, number>;
  /** Course the flag is about, when it is about one (absences). */
  course?: string;
}

export function riskFlags(m: StudentMetrics, t: RiskThresholds, now: Date = new Date()): RiskFlag[] {
  const flags: RiskFlag[] = [];
  if (m.averageGrade !== null && m.averageGrade < t.minGradePercent) {
    flags.push({ rule: "grade", label: `Average grade ${m.averageGrade}% (below ${t.minGradePercent}%)`, params: { percent: m.averageGrade, target: t.minGradePercent } });
  }
  if (m.attendance.percent !== null && m.attendance.percent < t.minAttendancePercent) {
    flags.push({ rule: "attendance", label: `Attendance ${m.attendance.percent}% (below ${t.minAttendancePercent}%)`, params: { percent: m.attendance.percent, target: t.minAttendancePercent } });
  }
  if (m.absenceStreak.count >= t.maxConsecutiveAbsences) {
    flags.push({
      rule: "absences",
      label: `${m.absenceStreak.count} absences in a row${m.absenceStreak.courseTitle ? ` (${m.absenceStreak.courseTitle})` : ""}`,
      params: { count: m.absenceStreak.count, target: t.maxConsecutiveAbsences },
      course: m.absenceStreak.courseTitle ?? undefined,
    });
  }
  const recent = m.recentMissingCount + m.recentLateCount;
  if (recent >= t.maxMissingOrLate) {
    flags.push({
      rule: "missing_late",
      label: `${m.recentMissingCount} missing, ${m.recentLateCount} late in the last ${RECENT_WORK_WINDOW_DAYS} days`,
      params: { missing: m.recentMissingCount, late: m.recentLateCount, days: RECENT_WORK_WINDOW_DAYS },
    });
  }
  const inactiveSince = now.getTime() - t.inactiveDays * 86400000;
  if (!m.lastLoginAt || new Date(m.lastLoginAt).getTime() < inactiveSince) {
    flags.push({ rule: "inactive", label: `No login in ${t.inactiveDays}+ days`, params: { days: t.inactiveDays } });
  }
  return flags;
}
