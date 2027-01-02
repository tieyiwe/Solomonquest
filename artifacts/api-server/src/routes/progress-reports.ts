import { callerMayUse } from "../lib/roleFeatures";
import { appendAll } from "../lib/appendAll";
import { Router, type IRouter } from "express";
import { withoutHiddenCourses } from "../lib/deletedPrograms";
import { TtlCache } from "../lib/ttlCache";
import { supabaseAdmin } from "../lib/supabase";
import { seesStudentContact } from "../lib/studentContact";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { schoolRoleOf, schoolRolesOf, holdsNow, tenantLookupFailed, type SchoolRole } from "../lib/tenant";
import { memberNumberOf } from "../lib/memberNumbers";
import {
  computeStudentMetrics,
  getRiskThresholds,
  riskFlags,
  DEFAULT_RISK_THRESHOLDS,
  RECENT_WORK_WINDOW_DAYS,
} from "../lib/studentProgress";

// A school id no school has: "no school" matches nothing (an empty string is not a uuid and errors).
const NO_SCHOOL = "00000000-0000-0000-0000-000000000000";

/**
 * Progress reports and at-risk alerts.
 *
 *   GET /at-risk[?courseId=]            admin: whole school; teacher: courses they teach
 *   PUT /at-risk/settings               admin: update thresholds (GET /at-risk returns them)
 *   GET /students/:id/progress-report   admin (same school), the student's teachers
 *                                       (their courses only), the student ("me"),
 *                                       linked parents, super_admin
 */
const router: IRouter = Router();

const atRiskCache = new TtlCache<unknown>(60_000, 300);

function param(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

function isAdmin(role?: string) {
  return role === "admin" || role === "super_admin";
}

/** School the caller acts for. super_admin may pass ?schoolId=. */
function callerSchoolId(req: AuthenticatedRequest): string | null {
  if (req.userRole === "super_admin" && typeof req.query.schoolId === "string" && req.query.schoolId) {
    return req.query.schoolId;
  }
  return req.schoolId ?? null;
}

function fullName(p: { first_name?: string | null; last_name?: string | null } | null | undefined): string {
  return [p?.first_name, p?.last_name].filter(Boolean).join(" ") || "Student";
}

// GET /at-risk/settings: removed (the web app reads the thresholds from GET /at-risk).

router.put("/at-risk/settings", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!isAdmin(req.userRole)) {
    res.status(403).json({ error: "Only school admins can change at-risk thresholds" });
    return;
  }
  const schoolId = callerSchoolId(req);
  if (!schoolId) {
    res.status(400).json({ error: "No school associated with this account" });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const fields: [keyof typeof DEFAULT_RISK_THRESHOLDS, string, number, number, boolean][] = [
    ["minGradePercent", "min_grade_percent", 0, 100, false],
    ["minAttendancePercent", "min_attendance_percent", 0, 100, false],
    ["maxMissingOrLate", "max_missing_or_late", 1, 100, true],
    ["inactiveDays", "inactive_days", 1, 365, true],
    ["maxConsecutiveAbsences", "max_consecutive_absences", 1, 60, true],
    ["lateGraceMinutes", "late_grace_minutes", 0, 240, true],
  ];
  // A field left out keeps its current value (an older client that doesn't
  // know the attendance settings must not reset them to the defaults).
  const current = await getRiskThresholds(schoolId);
  const row: Record<string, unknown> = { school_id: schoolId, updated_by: req.userId ?? null, updated_at: new Date().toISOString() };
  for (const [key, column, min, max, integer] of fields) {
    const raw = body[key];
    const n = raw === undefined ? current[key]
      // An emptied box is not 0 ("nobody is at risk").
      : raw === null || String(raw).trim() === "" ? NaN : Number(raw);
    if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
      res.status(400).json({ error: `${key} must be ${integer ? "a whole number " : ""}between ${min} and ${max}` });
      return;
    }
    row[column] = n;
  }
  const { error } = await supabaseAdmin.from("school_risk_settings").upsert(row, { onConflict: "school_id" });
  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  atRiskCache.invalidate(`${schoolId}:`);
  const t = await getRiskThresholds(schoolId);
  res.json({ ...t, defaults: DEFAULT_RISK_THRESHOLDS, recentWindowDays: RECENT_WORK_WINDOW_DAYS });
});

router.get("/at-risk", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!isAdmin(req.userRole) && req.userRole !== "teacher") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const schoolId = callerSchoolId(req);
  if (!schoolId) {
    res.status(400).json({ error: "No school associated with this account" });
    return;
  }

  let courseQuery = supabaseAdmin.from("courses").select("id, title").eq("school_id", schoolId).order("title").order("id");
  if (req.userRole === "teacher") courseQuery = courseQuery.eq("teacher_id", req.userId ?? "");
  const { data: courses, error: courseError } = await courseQuery;
  if (courseError) {
    res.status(500).json({ error: courseError.message });
    return;
  }
  let courseIds = (courses ?? []).map((c) => c.id as string);
  const courseFilter = typeof req.query.courseId === "string" ? req.query.courseId : "";
  if (courseFilter) {
    if (!courseIds.includes(courseFilter)) {
      res.status(404).json({ error: "Course not found" });
      return;
    }
    courseIds = [courseFilter];
  }

  // The at-risk list recomputes grades, attendance and late work for every
  // student in scope, so it's cached for 60s per school + viewer scope
  // (admins share the school-wide result; a teacher's is keyed by their id).
  // Changing the thresholds invalidates the school's entries.
  const scope = req.userRole === "teacher" ? `teacher:${req.userId}` : "admin";
  const payload = await atRiskCache.wrap(`${schoolId}:${scope}:${courseFilter}`, () =>
    computeAtRisk(schoolId, courseIds, courses ?? []),
  );
  // Not part of the cached list: the school's switches count at once.
  const [emails, attendanceOn] = await Promise.all([seesStudentContact(req), callerMayUse(req, "attendance")]);
  const list = payload as AtRiskList;
  res.json({
    ...list,
    // With attendance off for the reader's role it is neither a figure nor a reason: who is only listed for it isn't.
    closed: { attendance: !attendanceOn },
    students: list.students
      .map((s) => ({ ...s, email: emails ? s.email : null, ...(attendanceOn ? {} : { attendancePercent: null, absenceStreak: 0, flags: withoutAttendance(s.flags) }) }))
      .filter((s) => s.flags.length > 0)
      .sort((a, b) => b.flags.length - a.flags.length || a.name.localeCompare(b.name)),
  });
});

/**
 * How many students of a school are at risk, as the admin's at-risk report
 * counts them (same computation and 60s cache entry). Used by the owner's
 * "All my schools" overview; the caller has already checked access.
 */
export async function schoolAtRiskCount(schoolId: string): Promise<number> {
  const { data: courses, error } = await supabaseAdmin.from("courses").select("id, title").eq("school_id", schoolId).order("title").order("id");
  if (error) throw new Error(error.message);
  const payload = (await atRiskCache.wrap(`${schoolId}:admin:`, () =>
    computeAtRisk(schoolId, (courses ?? []).map((c) => c.id as string), courses ?? []),
  )) as { students?: unknown[] };
  return payload.students?.length ?? 0;
}

type AtRiskList = Awaited<ReturnType<typeof computeAtRisk>>;
const withoutAttendance = <F extends { rule: string }>(flags: F[]): F[] => flags.filter((f) => f.rule !== "attendance" && f.rule !== "absences");

async function computeAtRisk(schoolId: string, courseIds: string[], courses: Record<string, any>[]) {
  const thresholds = await getRiskThresholds(schoolId);
  const now = new Date();
  const metrics = await computeStudentMetrics({
    courseIds,
    loginLookbackDays: Math.max(thresholds.inactiveDays, 90),
    now,
  });

  const ids = Array.from(metrics.keys());
  const profiles: Record<string, any>[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const { data } = await supabaseAdmin
      .from("profiles")
      .select("id, first_name, last_name, email, avatar_url, role, school_id")
      .in("id", ids.slice(i, i + 150));
    appendAll(profiles, data);
  }
  // Only actual students of this school (enrollments can outlive a role
  // change), including those working in another of their schools right now.
  const rolesHere = await schoolRolesOf(ids, schoolId, ["student"]);
  const profileById = new Map(
    profiles.filter((p) => rolesHere.get(p.id as string) === "student").map((p) => [p.id as string, p])
  );

  const students = [];
  for (const m of metrics.values()) {
    const p = profileById.get(m.studentId);
    if (!p) continue;
    const flags = riskFlags(m, thresholds, now);
    if (flags.length === 0) continue;
    students.push({
      studentId: m.studentId,
      name: fullName(p),
      email: (p.email as string | null) ?? null,
      avatarUrl: (p.avatar_url as string | null) ?? null,
      flags,
      averageGrade: m.averageGrade,
      attendancePercent: m.attendance.percent,
      absenceStreak: m.absenceStreak.count,
      recentMissingCount: m.recentMissingCount,
      recentLateCount: m.recentLateCount,
      lastLoginAt: m.lastLoginAt,
      courses: m.courses.map((c) => ({ courseId: c.courseId, courseTitle: c.courseTitle, gradePercent: c.gradePercent })),
    });
  }
  students.sort((a, b) => b.flags.length - a.flags.length || a.name.localeCompare(b.name));

  return {
    thresholds,
    recentWindowDays: RECENT_WORK_WINDOW_DAYS,
    totalStudents: profileById.size,
    courses: courses.map((c) => ({ id: c.id, title: c.title })),
    students,
  };
}

router.get("/students/:id/progress-report", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const rawId = param(req.params.id);
  const studentId = rawId === "me" ? req.userId ?? "" : rawId;
  const role = req.userRole;

  const { data: student } = await supabaseAdmin
    .from("profiles")
    .select("id, first_name, last_name, email, avatar_url, role, school_id")
    .eq("id", studentId)
    .maybeSingle();
  // The report is the school's the caller is working in: the student must be
  // a student HERE (they may be working in another of their schools right
  // now: their role here is the membership's). A teacher, parent or the
  // student themselves in another school sees it from that school.
  let roleHere: SchoolRole | null = null;
  if (student && role !== "super_admin") {
    try {
      roleHere = await schoolRoleOf(studentId, req.schoolId, ["student"]);
    } catch {
      tenantLookupFailed(res);
      return;
    }
  }
  if (!student || (role === "super_admin" ? !(await holdsNow(student, "student")) : (roleHere ?? student.role) !== "student")) {
    res.status(404).json({ error: "Student not found" });
    return;
  }

  const { data: enrollments } = await supabaseAdmin
    .from("course_enrollments")
    .select("course_id")
    .eq("student_id", studentId)
    .eq("status", "active");
  // Never the courses of a program in Deleted programs (hidden from everyone).
  let courseIds = (await withoutHiddenCourses((enrollments ?? []) as { course_id: string }[])).map((e) => e.course_id as string);

  // Access: who may see this student's report, and which courses they see.
  let allowed = false;
  let scope: "full" | "teacher" = "full";
  if (role === "super_admin") allowed = true;
  // Not a student of the caller's school: nobody here may see it.
  else if (roleHere !== "student") allowed = false;
  else if (role === "admin") allowed = roleHere === "student";
  else if (role === "student") allowed = studentId === req.userId;
  else if (role === "parent") {
    const { data: link } = await supabaseAdmin
      .from("parent_student_links")
      .select("id")
      .eq("parent_id", req.userId ?? "")
      .eq("student_id", studentId)
      .maybeSingle();
    allowed = !!link;
  } else if (role === "teacher" && courseIds.length > 0) {
    // Teachers see the report limited to the courses they teach this student.
    const { data: mine } = await supabaseAdmin
      .from("courses")
      .select("id")
      .eq("teacher_id", req.userId ?? "")
      .eq("school_id", req.schoolId ?? NO_SCHOOL)
      .in("id", courseIds);
    courseIds = (mine ?? []).map((c) => c.id as string);
    allowed = courseIds.length > 0;
    scope = "teacher";
  }
  if (!allowed) {
    res.status(403).json({ error: "You do not have access to this student's report" });
    return;
  }

  // Only the caller's school: a student of several schools has courses in
  // each, and one school must not read another's grades and attendance (the
  // student sees each school's in that school). A super admin everything.
  if (role !== "super_admin" && courseIds.length > 0) {
    if (!req.schoolId) courseIds = [];
    else {
      const { data: inSchool } = await supabaseAdmin.from("courses").select("id").eq("school_id", req.schoolId).in("id", courseIds);
      courseIds = (inSchool ?? []).map((c) => c.id as string);
    }
  }

  const now = new Date();
  const thresholds = await getRiskThresholds(role === "super_admin" ? (student.school_id as string | null) : req.schoolId ?? null);
  const metrics = (
    await computeStudentMetrics({
      courseIds,
      studentIds: [studentId],
      loginLookbackDays: 90,
      now,
      // The student's / a parent's own report: quiz scores the teacher holds back don't count yet.
      heldQuizScores: role === "student" || role === "parent" ? "exclude" : "include",
    })
  ).get(studentId);

  // Teacher names for each course.
  const teacherIds = Array.from(new Set((metrics?.courses ?? []).map((c) => c.teacherId).filter((t): t is string => !!t)));
  const { data: teachers } = teacherIds.length
    ? await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", teacherIds)
    : { data: [] as { id: string; first_name: string | null; last_name: string | null }[] };
  const teacherName = new Map((teachers ?? []).map((t) => [t.id as string, fullName(t)]));

  // Recent activity: submissions, quiz attempts, logins.
  const scopeIds = courseIds.length > 0 ? courseIds : [NO_SCHOOL];
  const [subsRes, attemptsRes, loginsRes] = await Promise.all([
    supabaseAdmin
      .from("submissions")
      // Only these courses' work counts towards the newest 15 (another
      // school's or teacher's used to fill them, leaving this list empty).
      .select("submitted_at, status, assignments:assignment_id!inner (title, course_id)")
      .eq("student_id", studentId)
      .in("assignments.course_id", scopeIds)
      .not("submitted_at", "is", null)
      .order("submitted_at", { ascending: false })
      .limit(15),
    supabaseAdmin
      .from("quiz_attempts")
      .select("submitted_at, score, quizzes:quiz_id!inner (title, course_id)")
      .eq("student_id", studentId)
      .in("quizzes.course_id", scopeIds)
      .in("status", ["submitted", "graded"])
      .order("submitted_at", { ascending: false })
      .limit(10),
    supabaseAdmin
      .from("platform_audit_log")
      .select("created_at")
      .eq("action", "login")
      .eq("performed_by", studentId)
      .order("created_at", { ascending: false })
      .limit(5),
  ]);
  // Role Permissions: with attendance off for the reader's role it isn't in the
  // report either (as on a parent's page and in their weekly e-mail).
  const attendanceOn = await callerMayUse(req, "attendance");
  const noAttendance = { present: 0, absent: 0, late: 0, excused: 0, total: 0, percent: null };
  const inScope = new Set(courseIds);
  // (`title` for the page, which says it in the reader's language.)
  const activity: { type: string; description: string; title: string | null; at: string }[] = [];
  for (const s of (subsRes.data ?? []) as Record<string, any>[]) {
    if (!s.assignments || !inScope.has(s.assignments.course_id)) continue;
    activity.push({ type: "submission", description: `Submitted "${s.assignments.title}"`, title: s.assignments.title ?? null, at: s.submitted_at });
  }
  for (const a of (attemptsRes.data ?? []) as Record<string, any>[]) {
    if (!a.quizzes || !inScope.has(a.quizzes.course_id) || !a.submitted_at) continue;
    activity.push({ type: "quiz", description: `Completed quiz "${a.quizzes.title}"`, title: a.quizzes.title ?? null, at: a.submitted_at });
  }
  if (scope === "full") {
    for (const l of loginsRes.data ?? []) activity.push({ type: "login", description: "Signed in", title: null, at: l.created_at as string });
  }
  activity.sort((a, b) => b.at.localeCompare(a.at));

  // Separate lookup: an embedded schools(...) is ambiguous since school_memberships.
  // The school the report is from (the caller's), not the one the student
  // happens to be working in right now.
  const reportSchoolId = role === "super_admin" ? (student.school_id as string | null) : req.schoolId ?? null;
  const { data: schoolRow } = reportSchoolId
    ? await supabaseAdmin.from("schools").select("name").eq("id", reportSchoolId).maybeSingle()
    : { data: null };
  const school = schoolRow as { name?: string } | { name?: string }[] | null;
  res.json({
    generatedAt: now.toISOString(),
    scope,
    student: {
      id: student.id,
      name: fullName(student),
      email: (await seesStudentContact(req)) ? student.email ?? null : null,
      avatarUrl: student.avatar_url ?? null,
      // Their number in the school the report is from (member-numbers.sql).
      uniqueStudentId: await memberNumberOf(studentId, reportSchoolId),
      schoolName: (Array.isArray(school) ? school[0]?.name : school?.name) ?? null,
    },
    summary: {
      averageGrade: metrics?.averageGrade ?? null,
      attendancePercent: attendanceOn ? metrics?.attendance.percent ?? null : null,
      attendance: (attendanceOn && metrics?.attendance) || noAttendance,
      missingCount: metrics?.missing.length ?? 0,
      lateCount: metrics?.late.length ?? 0,
      lastLoginAt: metrics?.lastLoginAt ?? null,
      flags: metrics ? attendanceOn ? riskFlags(metrics, thresholds, now) : withoutAttendance(riskFlags(metrics, thresholds, now)) : [],
    },
    closed: { attendance: !attendanceOn },
    courses: (metrics?.courses ?? []).map((c) => ({
      courseId: c.courseId,
      courseTitle: c.courseTitle,
      teacherName: c.teacherId ? teacherName.get(c.teacherId) ?? null : null,
      gradePercent: c.gradePercent,
      letterGrade: c.letterGrade,
      attendancePercent: attendanceOn ? c.attendancePercent : null,
      attendance: attendanceOn ? c.attendance : noAttendance,
      absenceStreak: attendanceOn ? c.absenceStreak : 0,
      assignmentsPublished: c.assignmentsPublished,
      assignmentsSubmitted: c.assignmentsSubmitted,
      missingCount: c.missingCount,
      lateCount: c.lateCount,
      quizzesTaken: c.quizzesTaken,
      quizzesWaiting: c.quizzesWaiting,
      completionPercent: c.completionPercent,
    })),
    missingWork: metrics?.missing ?? [],
    lateWork: metrics?.late ?? [],
    recentActivity: activity.slice(0, 15),
  });
});

export default router;
