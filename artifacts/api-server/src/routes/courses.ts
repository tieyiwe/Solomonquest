import { courseCodeKey, courseCodeRefusal, courseCodeTaken } from "../lib/courseCodes";
import { learnerIdOf } from "../lib/assistContext";
import { refuseOwnRecord, takesCourse, teachesCourse, TAKES_COURSE, TEACHES_COURSE } from "../lib/ownRecords";
import { signCourseCopies } from "../lib/deletedWork";
import { typedTitle } from "../lib/confirmPassword";
import { Router, type IRouter, type Response } from "express";
import { teacherOfRecordLink } from "../lib/staffLinks";
import { supabaseAdmin } from "../lib/supabase";
import { seesStudentContact } from "../lib/studentContact";
import { formatDateTimeUtcL, msg, recipientLocales, t, type Locale } from "../i18n";
import { dispatchNotifications } from "../lib/notifyAudience";
import { requireAuth, optionalAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { publicSchoolVisible } from "../lib/publicSchool";
import { courseLimit } from "../lib/platformLimits";
import { schoolRoleOf, schoolRolesOf, tenantLookupFailed, type SchoolRole } from "../lib/tenant";
import { missingPrerequisites, PREREQUISITE_LOOKUP_FAILED, PREREQUISITE_SETUP, prerequisiteRefusal, prerequisiteSetupMissing, prerequisitesOf, publicPrerequisite, readPrerequisite } from "../lib/prerequisites";
import { isCalendarDate } from "../lib/tuitionLedgerCore";
import { enrollStudentInCourse } from "../lib/enrollment";
import { PROGRAM_CLOSED, anyClosed, closedAmong } from "../lib/closedPrograms";
import { activeCourseIdsOf, learnersOf } from "../lib/courseAccess";
import { logPlatformAction } from "../lib/auditLog";
import { accountHasPassword, reauthRetryAfterSeconds, verifyCurrentPassword } from "../lib/reauth";

// A school id no school has: "no school" matches nothing (an empty string is not a uuid and errors).
const NO_SCHOOL = "00000000-0000-0000-0000-000000000000";

function canManageCourses(role: string | undefined): boolean {
  return role === "admin" || role === "super_admin" || role === "teacher";
}

/**
 * Confirms the caller may modify/delete this specific course: a teacher
 * must own it, an admin must be in the same school, super_admin always
 * passes. Every write route below previously only checked the caller's
 * ROLE, never that the course actually belonged to them — any teacher or
 * admin in any school could edit/delete/enroll into any other school's
 * course by id, a cross-tenant IDOR.
 */
async function assertCanManageCourse(
  courseId: string,
  userId: string | undefined,
  role: string | undefined,
  callerSchoolId: string | null | undefined,
): Promise<{ ok: true; schoolId: string | null } | { ok: false; status: number; error: string }> {
  const { data: course } = await supabaseAdmin
    .from("courses")
    .select("teacher_id, school_id")
    .eq("id", courseId)
    .single();

  if (!course) return { ok: false, status: 404, error: "Course not found" };
  if (role === "super_admin") return { ok: true, schoolId: course.school_id as string | null };
  if (role === "teacher") {
    if (course.teacher_id !== userId) return { ok: false, status: 403, error: "You do not teach this course" };
    // Teacher of record of a course in another of their schools: it is
    // theirs to change once they work in that school, not from this one.
    const { data: caller } = await supabaseAdmin.from("profiles").select("school_id").eq("id", userId ?? "").single();
    return caller?.school_id === course.school_id
      ? { ok: true, schoolId: course.school_id as string | null }
      : { ok: false, status: 404, error: "Course not found" };
  }
  if (role === "admin") {
    // The school the request acts in (req.schoolId), never re-read from the profile row.
    return !!callerSchoolId && callerSchoolId === course.school_id
      ? { ok: true, schoolId: course.school_id as string | null }
      : { ok: false, status: 403, error: "Forbidden" };
  }
  return { ok: false, status: 403, error: "Forbidden" };
}

/**
 * teacherId is raw client input on create/update. Nothing checked that the
 * profile belonged to the course's school, so an admin could assign any
 * profile id on the platform (another school's teacher, a student) as the
 * teacher of record — which then grants that account full teacher access
 * to the course (roster, grades, attendance) via every teacher_id check.
 */
async function assertTeacherInSchool(
  teacherId: string,
  schoolId: string | null | undefined,
  courseId?: string,
): Promise<string | null> {
  const { data: teacher } = await supabaseAdmin
    .from("profiles")
    .select("id")
    .eq("id", teacherId)
    .maybeSingle();
  if (!teacher) return "Teacher not found";
  // Their role in THIS school (they may teach at another school too).
  const roleHere = await schoolRoleOf(teacherId, schoolId);
  if (!roleHere) return "That teacher is not in this school";
  if (roleHere === "student" || roleHere === "parent") return "Only staff can be assigned as a course teacher";
  if (courseId && (await takesCourse(teacherId, courseId))) return TAKES_COURSE.error;
  return null;
}

/**
 * programId is raw client input on create/update. A course pointed at
 * another school's program joins that program's enrollment cascade and
 * shared chat channel (lib/enrollment.ts): enrolling one of your own
 * students in the course added them to the other school's program chat,
 * and the other school's program enrollments pulled their students into
 * your course roster.
 */
async function assertProgramInSchool(
  programId: string,
  schoolId: string | null | undefined
): Promise<string | null> {
  const { data: program } = await supabaseAdmin
    .from("programs")
    .select("school_id")
    .eq("id", programId)
    .maybeSingle();
  if (!program || program.school_id !== schoolId) return "Program not found in this school";
  return null;
}

const router: IRouter = Router();

// Public: list a school's published courses for its public homepage —
// no auth required, and school is taken from the school_id query param
// rather than the caller's own school (GET /courses below does the
// opposite: it's for an authenticated user's own school and ignores
// school_id entirely).
router.get("/courses/public", optionalAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = req.query.school_id as string | undefined;
  if (!schoolId) {
    res.status(400).json({ error: "school_id query parameter is required" });
    return;
  }

  // An archived (deleted) school has no public page any more.
  const { data: school } = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(schoolId)
    ? await supabaseAdmin.from("schools").select("id, slug, is_active").eq("id", schoolId).is("deleted_at", null).maybeSingle()
    : { data: null };
  if (!school) {
    res.status(404).json({ error: "School not found" });
    return;
  }
  // A suspended one is hidden too (platform staff may preview it).
  if (!(await publicSchoolVisible(req, res, school))) return;

  const { data, error } = await supabaseAdmin
    .from("courses")
    .select("*")
    .eq("school_id", schoolId)
    .eq("is_published", true)
    .order("title");

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  // A course of a closed program isn't offered: nobody can apply to it.
  const closed = await closedAmong((data ?? []).map((c) => c.program_id as string | null));
  // Only what the school's public and apply pages show. The staff card
  // (enrichCourses) also carried who created the course, the teacher's
  // account id and the grading weights, to anyone.
  const courses = await enrichCourses((data ?? []).filter((c) => !closed.has(String(c.program_id ?? ""))));
  const needs = await prerequisitesOf("course", data ?? []).catch(() => new Map());
  res.json(
    courses.map((c) => ({
      id: c.id,
      schoolId: c.schoolId,
      programId: c.programId,
      title: c.title,
      code: c.code,
      term: c.term,
      termStartDate: c.termStartDate,
      termEndDate: c.termEndDate,
      description: c.description,
      isPublished: c.isPublished,
      isLive: c.isLive,
      classDate: c.classDate,
      classStartTime: c.classStartTime,
      classEndTime: c.classEndTime,
      teacherName: c.teacherName,
      studentCount: c.studentCount,
      prerequisite: publicPrerequisite(needs.get(String(c.id))),
    })),
  );
});

// Get my courses (teacher = teaching, student = enrolled)
router.get("/courses/my", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const role = req.userRole;
  const userId = req.userId;

  // Only the school they are working in: a teacher (or student) of several
  // schools sees each school's courses there.
  if (role === "teacher") {
    const { data, error } = await supabaseAdmin
      .from("courses")
      .select("*")
      .eq("teacher_id", userId ?? "")
      .eq("school_id", req.schoolId ?? NO_SCHOOL);

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    const courses = await enrichCourses(data ?? []);
    res.json(courses);
    return;
  }

  // Student: get enrolled courses
  const { data: enrollments, error: enrollErr } = await supabaseAdmin
    .from("course_enrollments")
    .select("course_id")
    .eq("student_id", learnerIdOf(userId))
    .eq("status", "active");

  if (enrollErr) {
    res.status(500).json({ error: enrollErr.message });
    return;
  }

  const courseIds = (enrollments ?? []).map((e: Record<string, unknown>) => e.course_id as string);

  if (courseIds.length === 0) {
    res.json([]);
    return;
  }

  const { data, error } = await supabaseAdmin
    .from("courses")
    .select("*")
    .in("id", courseIds)
    .eq("school_id", req.schoolId ?? NO_SCHOOL);

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  const courses = await enrichCourses(data ?? []);
  res.json(courses);
});

/** Students and parents see a course only when it is published or they (their child) take it. */
const isLearnerOrParent = (role: string | undefined) => role === "student" || role === "parent";

/** The courses the caller (or, for a parent, their children) actively takes; null once a failed lookup answered 503. */
async function takenCourseIds(req: AuthenticatedRequest, res: Response): Promise<Set<string> | null> {
  try {
    return await activeCourseIdsOf(await learnersOf(req.userId ?? "", req.userRole));
  } catch {
    tenantLookupFailed(res);
    return null;
  }
}

// List courses
router.get("/courses", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  let query = supabaseAdmin
    .from("courses")
    .select("*")
    .eq("school_id", req.schoolId ?? "");

  if (req.query.programId) {
    query = query.eq("program_id", req.query.programId as string);
  }
  if (req.query.published === "true") {
    query = query.eq("is_published", true);
  }

  const { data, error } = await query.order("title");

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  // A student or parent got every course of the school, unpublished drafts
  // included (title, description, teacher, head count). They get what the
  // school's public page shows (published courses) plus their own (their
  // child's) courses, published or not.
  let rows = data ?? [];
  if (isLearnerOrParent(req.userRole)) {
    const mine = await takenCourseIds(req, res);
    if (!mine) return;
    rows = rows.filter((c) => c.is_published === true || mine.has(c.id as string));
  }

  const courses = await enrichCourses(rows);
  res.json(courses);
});

// Create course
/** What is wrong with the days and times sent for a course, or null. Null and "" mean "none". */
function courseDatesProblem(b: Record<string, unknown>, current?: { term_start_date?: string | null; term_end_date?: string | null }): string | null {
  const given = (v: unknown) => v !== undefined && v !== null && v !== "";
  for (const v of [b.termStartDate, b.termEndDate, b.classDate, b.class_date]) {
    // An older page sends a class day with a time after it ("2027-02-03T09:30").
    if (given(v) && (typeof v !== "string" || !isCalendarDate(v.slice(0, 10)))) return "Dates must be real dates (YYYY-MM-DD)";
  }
  const start = b.termStartDate !== undefined ? b.termStartDate : current?.term_start_date;
  const end = b.termEndDate !== undefined ? b.termEndDate : current?.term_end_date;
  if (given(start) && given(end) && String(end).slice(0, 10) < String(start).slice(0, 10)) return "The end date can't be before the start date";
  const from = classTime(b.classStartTime ?? b.class_start_time);
  const to = classTime(b.classEndTime ?? b.class_end_time);
  if (from && to && to <= from) return "The class must end after it starts";
  return null;
}

/** "09:30" out of "09:30", "09:30:00" or an older page's "2027-02-03T09:30"; null when there is none. */
function classTime(v: unknown): string | null {
  return (typeof v === "string" && /(?:^|T)([01]\d|2[0-3]):([0-5]\d)/.exec(v)?.[0].replace("T", "")) || null;
}

/** An emptied box is no value: "" in a date column is refused by the database. */
const trimmed = (v: unknown) => orNull(typeof v === "string" ? v.trim() : v);
const orNull = (v: unknown) => (v === "" || v === undefined ? null : v);

router.post("/courses", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  // The school's admins do this; a teacher runs the courses they are given.
  if (!canManageCourses(req.userRole) || req.userRole === "teacher") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const {
    title, programId, teacherId, code, term, termStartDate, termEndDate, termId, description,
    isPublished, attendanceWeightPercent, isLive, classDate, classStartTime, classEndTime,
  } = req.body;

  if (!title) {
    res.status(400).json({ error: "title is required" });
    return;
  }

  if (
    attendanceWeightPercent !== undefined &&
    (typeof attendanceWeightPercent !== "number" || attendanceWeightPercent < 0 || attendanceWeightPercent > 100)
  ) {
    res.status(400).json({ error: "attendanceWeightPercent must be a number between 0 and 100" });
    return;
  }

  const dates = courseDatesProblem(req.body);
  if (dates) {
    res.status(400).json({ error: dates });
    return;
  }

  if (termId) {
    const { data: termRow } = await supabaseAdmin.from("terms").select("id").eq("id", termId).eq("school_id", req.schoolId ?? "").maybeSingle();
    if (!termRow) {
      res.status(400).json({ error: "Term not found" });
      return;
    }
  }

  if (teacherId) {
    const teacherError = await assertTeacherInSchool(teacherId, req.schoolId);
    if (teacherError) {
      res.status(400).json({ error: teacherError });
      return;
    }
  }

  if (programId) {
    const programError = await assertProgramInSchool(programId, req.schoolId);
    if (programError) {
      res.status(400).json({ error: programError });
      return;
    }
  }

  const needs = await readPrerequisite("course", req.body, { id: null, schoolId: req.schoolId ?? null });
  if (!needs.ok) {
    res.status(400).json({ error: needs.error });
    return;
  }

  const full = req.schoolId ? await courseLimit(req.schoolId) : null;
  if (full) {
    res.status(full.status).json(full.body);
    return;
  }

  const taken = await courseCodeTaken(req.schoolId, code);
  if (taken) {
    res.status(409).json(taken);
    return;
  }

  const startsAt = isLive === true ? classTime(classStartTime) ?? classTime(String(classDate ?? "").slice(10)) : null;
  const { data, error } = await supabaseAdmin
    .from("courses")
    .insert({
      school_id: req.schoolId,
      title,
      program_id: orNull(programId),
      teacher_id: orNull(teacherId),
      code: trimmed(code),
      term: orNull(term),
      term_start_date: orNull(termStartDate),
      term_end_date: orNull(termEndDate),
      term_id: orNull(termId),
      description: orNull(description),
      // The create form sends Published / attendance weight / live-class
      // fields; they used to be dropped (every new course came out
      // unpublished, 0% attendance weight, not live) until a second edit.
      is_published: isPublished === true,
      attendance_weight_percent: attendanceWeightPercent ?? 0,
      is_live: isLive === true,
      class_date: isLive === true && classDate ? String(classDate).slice(0, 10) : null,
      // Only when there is one: before course-class-time.sql has run, every other course can still be made.
      ...(startsAt ? { class_start_time: startsAt } : {}),
      class_end_time: isLive === true ? classTime(classEndTime) : null,
      created_by: req.userId,
      // A course inside a program has none of its own (lib/prerequisites.ts).
      ...(needs.updates.prerequisite_course_id && !programId ? needs.updates : {}),
    })
    .select()
    .single();

  if (prerequisiteSetupMissing(error)) {
    res.status(503).json(PREREQUISITE_SETUP);
    return;
  }
  if (error) {
    const late = await courseCodeRefusal(error, code);
    res.status(late ? 409 : 400).json(late ?? { error: error.message });
    return;
  }

  // Fire-and-forget: who built this course, and whether a teacher was
  // assigned right away. Never blocks the response on logging.
  supabaseAdmin
    .from("course_audit_log")
    .insert({
      course_id: data.id,
      action: "created",
      performed_by: req.userId,
      new_teacher_id: teacherId ?? null,
    })
    .then(({ error: logError }) => {
      if (logError) console.warn("[courses] audit log error:", logError);
    });
  if (teacherId) notifyTeacherAssigned(String(teacherId), data as Record<string, unknown>, req.userId ?? null);

  res.status(201).json(await enrichCourse(data));
});

// Get single course
router.get("/courses/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const { data, error } = await supabaseAdmin
    .from("courses")
    .select("*")
    .eq("id", id)
    .single();

  if (error || !data) {
    res.status(404).json({ error: "Course not found" });
    return;
  }

  if (req.userRole !== "super_admin" && data.school_id !== req.schoolId) {
    res.status(404).json({ error: "Course not found" });
    return;
  }

  // Same rule as the list: an unpublished course only for those who take it.
  if (isLearnerOrParent(req.userRole) && data.is_published !== true) {
    const mine = await takenCourseIds(req, res);
    if (!mine) return;
    if (!mine.has(id)) {
      res.status(404).json({ error: "Course not found" });
      return;
    }
  }

  res.json(await enrichCourse(data));
});

// Update course
router.patch("/courses/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!canManageCourses(req.userRole)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const access = await assertCanManageCourse(id, req.userId, req.userRole, req.schoolId);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }

  const { title, programId, teacherId, code, term, termStartDate, termEndDate, termId, description, isPublished, attendanceWeightPercent } = req.body;

  const { data: datesNow } = await supabaseAdmin.from("courses").select("*").eq("id", id).maybeSingle();
  const dates = courseDatesProblem(req.body, datesNow ?? undefined);
  if (dates && (termStartDate !== undefined || termEndDate !== undefined)) {
    res.status(400).json({ error: dates });
    return;
  }

  if (termId) {
    const { data: termRow } = await supabaseAdmin.from("terms").select("id").eq("id", termId).eq("school_id", req.schoolId ?? "").maybeSingle();
    if (!termRow && req.userRole !== "super_admin") {
      res.status(400).json({ error: "Term not found" });
      return;
    }
  }

  if (
    attendanceWeightPercent !== undefined &&
    (typeof attendanceWeightPercent !== "number" || attendanceWeightPercent < 0 || attendanceWeightPercent > 100)
  ) {
    res.status(400).json({ error: "attendanceWeightPercent must be a number between 0 and 100" });
    return;
  }

  if (teacherId) {
    const teacherError = await assertTeacherInSchool(teacherId, access.schoolId, id);
    if (teacherError) {
      res.status(400).json({ error: teacherError });
      return;
    }
  }

  if (programId) {
    const programError = await assertProgramInSchool(programId, access.schoolId);
    if (programError) {
      res.status(400).json({ error: programError });
      return;
    }
  }

  const updates: Record<string, unknown> = {};
  if (title !== undefined) updates.title = title;
  if (programId !== undefined) updates.program_id = orNull(programId);
  if (teacherId !== undefined) updates.teacher_id = orNull(teacherId);
  if (code !== undefined) updates.code = trimmed(code);
  if (term !== undefined) updates.term = orNull(term);
  if (termStartDate !== undefined) updates.term_start_date = orNull(termStartDate);
  if (termEndDate !== undefined) updates.term_end_date = orNull(termEndDate);
  if (termId !== undefined) updates.term_id = orNull(termId);
  if (description !== undefined) updates.description = orNull(description);
  if (isPublished !== undefined) updates.is_published = isPublished;
  if (attendanceWeightPercent !== undefined) updates.attendance_weight_percent = attendanceWeightPercent;

  const needs = await readPrerequisite("course", req.body, { id, schoolId: access.schoolId ?? null });
  if (!needs.ok) {
    res.status(400).json({ error: needs.error });
    return;
  }
  // Moved into a program: the program's prerequisite is the one that counts.
  if (programId) Object.assign(needs.updates, { prerequisite_course_id: null });
  if (needs.updates.prerequisite_course_id || (datesNow && "prerequisite_course_id" in datesNow)) Object.assign(updates, needs.updates);

  // Two courses that share a code from before keep it: only a new code is looked at.
  if (code !== undefined && courseCodeKey(code) !== courseCodeKey(datesNow?.code)) {
    const taken = await courseCodeTaken(access.schoolId, code, id);
    if (taken) {
      res.status(409).json(taken);
      return;
    }
  }

  // Capture the pre-update teacher so a reassignment can be logged with
  // both sides of the change — fetched before the write, not from
  // assertCanManageCourse's result, since that only ran the auth check.
  let previousTeacherId: string | null = null;
  if (teacherId !== undefined) {
    const { data: before } = await supabaseAdmin.from("courses").select("teacher_id").eq("id", id).single();
    previousTeacherId = (before?.teacher_id as string | null) ?? null;
  }

  const { data, error } = await supabaseAdmin
    .from("courses")
    .update(updates)
    .eq("id", id)
    .select()
    .single();

  if (teacherId !== undefined && !error && data && previousTeacherId !== (teacherId ?? null)) {
    supabaseAdmin
      .from("course_audit_log")
      .insert({
        course_id: id,
        action: teacherId ? "teacher_assigned" : "teacher_unassigned",
        performed_by: req.userId,
        previous_teacher_id: previousTeacherId,
        new_teacher_id: teacherId ?? null,
      })
      .then(({ error: logError }) => {
        if (logError) console.warn("[courses] audit log error:", logError);
      });
    if (teacherId) notifyTeacherAssigned(String(teacherId), data as Record<string, unknown>, req.userId ?? null);
  }

  if (prerequisiteSetupMissing(error)) {
    res.status(503).json(PREREQUISITE_SETUP);
    return;
  }
  const late = await courseCodeRefusal(error, code);
  if (late) {
    res.status(409).json(late);
    return;
  }
  if (error || !data) {
    res.status(404).json({ error: "Course not found" });
    return;
  }

  res.json(await enrichCourse(data));
});

// Delete course
router.delete("/courses/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  // The school's admins do this; a teacher runs the courses they are given.
  if (!canManageCourses(req.userRole) || req.userRole === "teacher") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const access = await assertCanManageCourse(id, req.userId, req.userRole, req.schoolId);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }

  // Never log the body: it can carry the admin's password.
  const body = (req.body ?? {}) as { password?: unknown; confirmName?: unknown; sawEmpty?: unknown };

  // What still belongs to the course. Only ACTIVE enrollments of people who
  // are still in the school count as students: dropped enrollments and
  // people removed from the school (a deleted teacher's or student's
  // leftovers) used to block the delete with a message that named nothing.
  const { data: courseRow } = await supabaseAdmin.from("courses").select("title, school_id").eq("id", id).maybeSingle();
  const schoolId = (courseRow?.school_id as string | null | undefined) ?? access.schoolId;
  const countRecords = async () => {
    const { data: enrolledRows, error: enrolledErr } = await supabaseAdmin
      .from("course_enrollments")
      .select("student_id, status")
      .eq("course_id", id);
    // A count that failed is never "empty": that would delete a full course.
    if (enrolledErr) throw enrolledErr;
    const activeIds = Array.from(new Set((enrolledRows ?? []).filter((r) => r.status === "active").map((r) => r.student_id as string)));
    let studentIds: string[] = [];
    if (activeIds.length > 0 && schoolId) {
      const roles = await Promise.all(activeIds.map((sid) => schoolRoleOf(sid, schoolId)));
      studentIds = activeIds.filter((_, i) => roles[i] !== null);
    }
    const [assignmentsRes, attendanceRes, attemptsRes] = await Promise.all([
      supabaseAdmin.from("assignments").select("id", { count: "exact", head: true }).eq("course_id", id),
      supabaseAdmin.from("attendance").select("course_id", { count: "exact", head: true }).eq("course_id", id),
      // A course whose only work was quizzes people took looked empty here.
      supabaseAdmin.from("quiz_attempts").select("id, quizzes!inner(course_id)", { count: "exact", head: true }).eq("quizzes.course_id", id),
    ]);
    // A failed count-only request can come back with no error and no count.
    for (const r of [assignmentsRes, attendanceRes, attemptsRes]) {
      if (r.error || typeof r.count !== "number") throw r.error ?? new Error("count failed");
    }
    const impact = {
      students: studentIds.length,
      assignments: assignmentsRes.count as number,
      attendance: attendanceRes.count as number,
      quizAttempts: attemptsRes.count as number,
      studentNames: [] as string[],
    };
    if (studentIds.length > 0) {
      const { data: people } = await supabaseAdmin.from("profiles").select("first_name, last_name").in("id", studentIds.slice(0, 5));
      impact.studentNames = (people ?? []).map((p) => `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim()).filter(Boolean);
    }
    return { impact, hasRecords: impact.students > 0 || impact.assignments > 0 || impact.attendance > 0 || impact.quizAttempts > 0 };
  };
  const lookAgain = async () => {
    try {
      return await countRecords();
    } catch (err) {
      req.log?.error?.({ err: (err as { message?: string })?.message ?? String(err), courseId: id }, "course delete: couldn't count its records");
      res.status(500).json({ error: "Could not check what is in this course. Nothing was changed." });
      return null;
    }
  };
  const first = await lookAgain();
  if (!first) return;
  let { impact, hasRecords } = first;

  // Always the person's password (owner's rule, 2026-12-23), an empty course
  // included. One with people or records: only a school admin, never the
  // course's teacher.
  const isAdmin = req.userRole === "super_admin" || req.userRole === "admin";
  const withConfirmation = body.password !== undefined || body.confirmName !== undefined;
  const askToConfirm = async () => {
    const allowed = isAdmin || !hasRecords;
    const { hasPassword } = allowed ? await accountHasPassword(req.userId ?? "") : { hasPassword: true };
    res.status(409).json({
      code: hasRecords ? "course_has_records" : "confirm_required",
      impact,
      canForce: allowed,
      confirmWith: !allowed ? "none" : hasPassword ? "password" : "course_title",
      error: hasRecords ? "This course still has students, assignments or attendance." : "Enter your password to delete this course.",
    });
  };
  // sawEmpty: the person was told nobody is in it. If that's no longer true,
  // show what's there now instead of deleting it.
  if ((hasRecords && (!isAdmin || body.sawEmpty === true)) || !withConfirmation) {
    await askToConfirm();
    return;
  }
  const check = await verifyCurrentPassword(req.userId ?? "", body.password);
  if (check === "no_password") {
    if (!typedTitle(body.confirmName, courseRow?.title)) {
      res.status(403).json({ code: "confirm_name_mismatch", error: "Type the course's title exactly to confirm." });
      return;
    }
  } else if (check === "rate_limited") {
    res.setHeader("Retry-After", String(reauthRetryAfterSeconds(req.userId ?? "")));
    res.status(429).json({ code: "too_many_attempts", error: "Too many wrong passwords. Wait 15 minutes and try again." });
    return;
  } else if (check === "unavailable") {
    res.status(503).json({ code: "password_check_unavailable", error: "Couldn't check your password right now. Try again in a minute." });
    return;
  } else if (check === "incorrect") {
    const missing = typeof body.password !== "string" || body.password.length === 0;
    res.status(missing ? 401 : 403).json({
      code: missing ? "password_required" : "password_incorrect",
      error: missing ? "Enter your password to delete this course." : "Password incorrect.",
    });
    return;
  }
  // Counted again after the password: someone enrolled meanwhile is shown
  // first instead of being swept away with an "empty" course.
  if (!hasRecords) {
    const again = await lookAgain();
    if (!again) return;
    ({ impact, hasRecords } = again);
    if (hasRecords) {
      await askToConfirm();
      return;
    }
  }

  let purged: unknown = null;
  if (!hasRecords) {
    // Empty (left-over enrollments only): remove those rows and the course's
    // announcements and reminders (no ON DELETE CASCADE on them), then the course.
    const { error: leftoverErr } = await supabaseAdmin.from("course_enrollments").delete().eq("course_id", id);
    if (leftoverErr) {
      res.status(500).json({ error: "Could not delete the course. Nothing was changed." });
      return;
    }
    for (const table of ["announcements", "reminders"] as const) {
      const { error: contentError } = await supabaseAdmin.from(table).delete().eq("course_id", id);
      if (contentError) {
        res.status(500).json({ error: "Could not delete the course. Nothing was changed." });
        return;
      }
    }
    // Grades are kept for transcripts by the database itself (final-fixes.sql:
    // a trigger copies them to archived_course_grades before the row goes).
    const { error } = await supabaseAdmin.from("courses").delete().eq("id", id);
    if (error) {
      if (error.code === "23503") {
        res.status(409).json({ code: "course_in_use", error: "This course still has records in it." });
        return;
      }
      res.status(404).json({ error: "Course not found" });
      return;
    }
  } else {
    const { data, error } = await supabaseAdmin.rpc("purge_course", { p_course: id });
    if (error) {
      const missing = /function .*purge_course|Could not find the function/i.test(error.message ?? "") || error.code === "PGRST202";
      req.log?.warn?.({ err: error.message, code: error.code }, "purge_course failed");
      res.status(missing ? 503 : 500).json(
        missing
          ? { code: "setup_missing", error: "Run course-delete.sql in the Supabase SQL editor first." }
          : { error: "Could not delete the course. Nothing was changed." },
      );
      return;
    }
    purged = (data as { rows?: unknown } | null)?.rows ?? null;
  }

  // Students' work on it was kept for the school's admins: say who deleted it.
  await signCourseCopies(id, req.userId).catch(() => {});
  // Admin > Audit log: who deleted which course (nothing recorded it).
  void logPlatformAction({
    action: "course.deleted",
    performedBy: req.userId,
    targetType: "course",
    targetId: id,
    targetName: (courseRow?.title as string | undefined) ?? undefined,
    metadata: { schoolId, impact: { students: impact.students, assignments: impact.assignments, attendance: impact.attendance, quizAttempts: impact.quizAttempts }, ...(purged ? { rows: purged } : {}) },
  });
  res.sendStatus(204);
});

// Get course students
router.get("/courses/:id/students", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const { data: course } = await supabaseAdmin.from("courses").select("school_id, teacher_id").eq("id", id).maybeSingle();
  if (!course) {
    res.status(404).json({ error: "Course not found" });
    return;
  }
  // Only from the course's own school (a teacher or student of several).
  if (req.userRole !== "super_admin" && course.school_id !== req.schoolId) {
    res.status(403).json({ error: "Not authorized to view this course's roster" });
    return;
  }

  const isSchoolStaff =
    (req.userRole === "admin" || req.userRole === "super_admin") && course.school_id === req.schoolId;
  const isCourseTeacher = req.userRole === "teacher" && course.teacher_id === req.userId;
  let isEnrolledStudent = false;
  if (!isSchoolStaff && !isCourseTeacher && req.userRole === "student") {
    const { data: ownEnrollment } = await supabaseAdmin
      .from("course_enrollments")
      .select("course_id")
      .eq("course_id", id)
      .eq("student_id", learnerIdOf(req.userId))
      .eq("status", "active")
      .maybeSingle();
    isEnrolledStudent = !!ownEnrollment;
  }

  if (!isSchoolStaff && !isCourseTeacher && !isEnrolledStudent) {
    res.status(403).json({ error: "Not authorized to view this course's roster" });
    return;
  }

  const { data, error } = await supabaseAdmin
    .from("course_enrollments")
    .select("student_id")
    .eq("course_id", id)
    .eq("status", "active");

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  const studentIds = (data ?? []).map((e: Record<string, unknown>) => e.student_id as string);

  if (studentIds.length === 0) {
    res.json([]);
    return;
  }

  const { data: profiles, error: profErr } = await supabaseAdmin
    .from("profiles")
    .select("*")
    .in("id", studentIds);

  if (profErr) {
    res.status(500).json({ error: profErr.message });
    return;
  }

  const contact = !isEnrolledStudent && (await seesStudentContact(req));
  // As they take this course, in this school: not the role (or the school) they are using right now.
  let takesAs: Map<string, SchoolRole>;
  try {
    takesAs = await schoolRolesOf(studentIds, course.school_id as string | null, ["student", "staff"]);
  } catch {
    tenantLookupFailed(res);
    return;
  }
  const withEmails = (profiles ?? []).map((p: Record<string, unknown>) => ({
    id: p.id,
    schoolId: course.school_id,
    role: takesAs.get(p.id as string) ?? "student",
    firstName: p.first_name,
    lastName: p.last_name,
    avatarUrl: p.avatar_url,
    bio: p.bio,
    // Classmates see names only; contact details are for staff (a teacher: when the school allows it).
    email: !contact ? null : (p.email as string | null) ?? null,
  }));

  res.json(withEmails);
});

// Enroll student
router.post("/courses/:id/enroll", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { studentId } = req.body;

  if (!canManageCourses(req.userRole)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  if (!studentId) {
    res.status(400).json({ error: "studentId is required" });
    return;
  }

  const access = await assertCanManageCourse(id, req.userId, req.userRole, req.schoolId);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }

  // The student being enrolled must also belong to the same school as the
  // course — otherwise a caller could enroll an arbitrary user from a
  // different school into a course they're legitimately allowed to manage.
  // A member of the course's school (who may be working in another of
  // their schools right now).
  let roleHere: SchoolRole | null;
  try {
    roleHere = await schoolRoleOf(String(studentId), access.schoolId, ["student"]);
  } catch {
    tenantLookupFailed(res);
    return;
  }
  if (!roleHere) {
    res.status(403).json({ error: "That student is not in this course's school" });
    return;
  }
  // Students only, as the bulk action and the program route already say: a
  // parent, teacher or admin of the school could be put on the roster (and
  // billed the course's tuition) by anyone who manages the course.
  if (roleHere !== "student") {
    res.status(400).json({ code: "not_student", error: "Only students can be enrolled in a course" });
    return;
  }

  if (await teachesCourse(String(studentId), id)) {
    res.status(409).json(TEACHES_COURSE);
    return;
  }

  if (await anyClosed({ courseIds: [id] })) {
    res.status(409).json(PROGRAM_CLOSED.enroll);
    return;
  }

  let missing: Awaited<ReturnType<typeof missingPrerequisites>>;
  try {
    missing = await missingPrerequisites({ schoolId: access.schoolId!, courseIds: [id], studentId });
  } catch {
    res.status(503).json(PREREQUISITE_LOOKUP_FAILED);
    return;
  }
  // Letting someone in without it is a decision about them: never one's own.
  if (missing.length && req.body?.prerequisiteOverride === true && (await refuseOwnRecord(req, res, String(studentId)))) return;
  const needed = prerequisiteRefusal(missing, req.body?.prerequisiteOverride === true);
  if (needed) {
    res.status(needed.status).json(needed.body);
    return;
  }

  try {
    await enrollStudentInCourse(id, studentId);
  } catch (err) {
    req.log?.error?.({ err: (err as Error)?.message, courseId: id, studentId }, "enrolment failed");
    res.status(500).json({ error: "The student could not be enrolled. Try again in a moment." });
    return;
  }

  if (missing.length) void logPlatformAction({ action: "prerequisite.approved", performedBy: req.userId, targetType: "course", targetId: id, schoolId: access.schoolId ?? null, metadata: { studentId, prerequisite: missing[0].name } });
  res.status(201).json({ courseId: id, studentId, status: "active" });
});

// Update live class settings
router.put("/courses/:id/live-settings", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const role = req.userRole;
  if (role !== "admin" && role !== "super_admin" && role !== "teacher") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const access = await assertCanManageCourse(id, req.userId, role, req.schoolId);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }

  const { is_live, class_date, class_start_time, class_end_time } = req.body;
  const dates = courseDatesProblem(req.body);
  if (dates) {
    res.status(400).json({ error: dates });
    return;
  }

  const updates: Record<string, unknown> = {};
  if (is_live !== undefined) updates.is_live = is_live;
  if (class_date !== undefined) updates.class_date = class_date ? String(class_date).slice(0, 10) : null;
  if (class_start_time !== undefined) {
    const at = classTime(class_start_time);
    // Emptying it where the column isn't there yet (course-class-time.sql) is nothing to do.
    const kept = at ? true : !(await supabaseAdmin.from("courses").select("class_start_time").limit(0)).error;
    if (kept) updates.class_start_time = at;
  }
  if (class_end_time !== undefined) updates.class_end_time = classTime(class_end_time);

  const { data, error } = await supabaseAdmin
    .from("courses")
    .update(updates)
    .eq("id", id)
    .select()
    .single();

  if (error || !data) {
    res.status(404).json({ error: "Course not found" });
    return;
  }

  // Send notifications to enrolled students if going live with a date
  if (is_live === true && class_date) {
    const { data: enrollments } = await supabaseAdmin
      .from("course_enrollments")
      .select("student_id")
      .eq("course_id", id)
      .eq("status", "active");

    if (enrollments && enrollments.length > 0) {
      dispatchNotifications({
        recipients: (enrollments as Record<string, unknown>[]).map((e) => ({ userId: e.student_id as string, link: `/dashboard/student/courses/${id}` })),
        type: "live_class",
        category: "announcements",
        title: msg("notifications.live_class_scheduled.title"),
        body: (l) => t(l, "notifications.live_class_scheduled.body", { date: liveClassDate(String(class_date), l) }),
        metadata: { courseId: id },
        courseId: String(id),
        membersOnly: true,
        excludeUserId: req.userId ?? null,
        // Saving the same date again (or twice at once) doesn't notify again.
        dedupeKey: `live_class_scheduled:${id}:${String(class_date)}`,
      });
    }
  }

  res.json(await enrichCourse(data as Record<string, unknown>));
});

async function enrichCourse(c: Record<string, unknown>) {
  let teacherName: string | null = null;
  let studentCount: number | null = null;
  let createdByName: string | null = null;

  if (c.teacher_id) {
    const { data: teacher } = await supabaseAdmin
      .from("profiles")
      .select("first_name, last_name")
      .eq("id", c.teacher_id as string)
      .single();
    if (teacher) {
      teacherName = [teacher.first_name, teacher.last_name].filter(Boolean).join(" ") || null;
    }
  }

  if (c.created_by) {
    const { data: creator } = await supabaseAdmin
      .from("profiles")
      .select("first_name, last_name")
      .eq("id", c.created_by as string)
      .single();
    if (creator) {
      createdByName = [creator.first_name, creator.last_name].filter(Boolean).join(" ") || null;
    }
  }

  const { count } = await supabaseAdmin
    .from("course_enrollments")
    .select("*", { count: "exact", head: true })
    .eq("course_id", c.id as string)
    .eq("status", "active");

  studentCount = count ?? 0;

  return {
    id: c.id,
    schoolId: c.school_id,
    programId: c.program_id,
    teacherId: c.teacher_id,
    title: c.title,
    code: c.code,
    term: c.term,
    termStartDate: c.term_start_date,
    termEndDate: c.term_end_date,
    termId: c.term_id ?? null,
    attendanceWeightPercent: c.attendance_weight_percent ?? 0,
    description: c.description,
    isPublished: c.is_published,
    // Live-class schedule (PUT /courses/:id/live-settings). Without these the
    // admin edit form always reopened as "not live" and the student
    // dashboard never showed a live class / check-in.
    isLive: c.is_live ?? false,
    classDate: c.class_date ?? null,
    classStartTime: c.class_start_time ?? null,
    prerequisiteCourseId: c.prerequisite_course_id ?? null,
    prerequisiteApproval: c.prerequisite_approval !== false,
    classEndTime: c.class_end_time ?? null,
    teacherName,
    studentCount,
    createdBy: c.created_by ?? null,
    createdByName,
    createdAt: c.created_at ?? null,
  };
}

// Batched version of enrichCourse for list endpoints — one profiles query
// for all teacher/creator ids and one enrollments query for all courses,
// instead of 3 queries per course.
async function enrichCourses(rows: Record<string, unknown>[]) {
  if (rows.length === 0) return [];

  const profileIds = new Set<string>();
  const courseIds: string[] = [];
  for (const c of rows) {
    if (c.teacher_id) profileIds.add(c.teacher_id as string);
    if (c.created_by) profileIds.add(c.created_by as string);
    courseIds.push(c.id as string);
  }

  const { data: profiles } = profileIds.size
    ? await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", Array.from(profileIds))
    : { data: [] as { id: string; first_name: string | null; last_name: string | null }[] };

  const nameById = new Map(
    (profiles ?? []).map((p) => [p.id, [p.first_name, p.last_name].filter(Boolean).join(" ") || null])
  );

  const { data: enrollments } = await supabaseAdmin
    .from("course_enrollments")
    .select("course_id")
    .in("course_id", courseIds)
    .eq("status", "active");

  const countByCourse = new Map<string, number>();
  for (const e of enrollments ?? []) {
    const cid = e.course_id as string;
    countByCourse.set(cid, (countByCourse.get(cid) ?? 0) + 1);
  }

  return rows.map((c) => ({
    id: c.id,
    schoolId: c.school_id,
    programId: c.program_id,
    teacherId: c.teacher_id,
    title: c.title,
    code: c.code,
    term: c.term,
    termStartDate: c.term_start_date,
    termEndDate: c.term_end_date,
    termId: c.term_id ?? null,
    attendanceWeightPercent: c.attendance_weight_percent ?? 0,
    description: c.description,
    isPublished: c.is_published,
    isLive: c.is_live ?? false,
    classDate: c.class_date ?? null,
    classStartTime: c.class_start_time ?? null,
    prerequisiteCourseId: c.prerequisite_course_id ?? null,
    prerequisiteApproval: c.prerequisite_approval !== false,
    classEndTime: c.class_end_time ?? null,
    teacherName: c.teacher_id ? nameById.get(c.teacher_id as string) ?? null : null,
    studentCount: countByCourse.get(c.id as string) ?? 0,
    createdBy: c.created_by ?? null,
    createdByName: c.created_by ? nameById.get(c.created_by as string) ?? null : null,
    createdAt: c.created_at ?? null,
  }));
}

// GET /courses/:id/audit-log — who created this course and every teacher
// (re)assignment since, newest first. Staff/admin/teacher-of-record only.
router.get("/courses/:id/audit-log", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const access = await assertCanManageCourse(id, req.userId, req.userRole, req.schoolId);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }

  const { data, error } = await supabaseAdmin
    .from("course_audit_log")
    .select("id, action, performed_by, previous_teacher_id, new_teacher_id, created_at")
    .eq("course_id", id)
    .order("created_at", { ascending: false });

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  const actorIds = new Set<string>();
  for (const row of data ?? []) {
    if (row.performed_by) actorIds.add(row.performed_by as string);
    if (row.previous_teacher_id) actorIds.add(row.previous_teacher_id as string);
    if (row.new_teacher_id) actorIds.add(row.new_teacher_id as string);
  }

  const { data: profiles } = actorIds.size
    ? await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", Array.from(actorIds))
    : { data: [] as { id: string; first_name: string | null; last_name: string | null }[] };

  const nameById = new Map(
    (profiles ?? []).map((p) => [p.id, [p.first_name, p.last_name].filter(Boolean).join(" ") || null])
  );

  res.json(
    (data ?? []).map((row) => ({
      id: row.id,
      action: row.action,
      performedBy: row.performed_by,
      performedByName: row.performed_by ? nameById.get(row.performed_by as string) ?? null : null,
      previousTeacherId: row.previous_teacher_id,
      previousTeacherName: row.previous_teacher_id ? nameById.get(row.previous_teacher_id as string) ?? null : null,
      newTeacherId: row.new_teacher_id,
      newTeacherName: row.new_teacher_id ? nameById.get(row.new_teacher_id as string) ?? null : null,
      createdAt: row.created_at,
    }))
  );
});

export default router;

/** The live class date as the recipient reads dates (raw text when it isn't a date). */
function liveClassDate(raw: string, l: Locale): string {
  return Number.isFinite(Date.parse(raw)) ? formatDateTimeUtcL(raw, l) : raw;
}

/**
 * A teacher made the teacher of record of a course (when it is created, or
 * when it changes hands) hears about it: in-app and by e-mail per their
 * "School and account updates" choice, with the school's name and a link to
 * the course. Not when they assigned themselves.
 */
function notifyTeacherAssigned(teacherId: string, course: Record<string, unknown>, actorId: string | null): void {
  if (!teacherId || teacherId === actorId) return;
  void sendTeacherAssigned(teacherId, course).catch(() => {});
}
async function sendTeacherAssigned(teacherId: string, course: Record<string, unknown>): Promise<void> {
  const title = String(course.title ?? "");
  // One of the school's admins made teacher of record opens the admin's page for the course.
  const link = await teacherOfRecordLink(teacherId, (course.school_id as string | null) ?? null, {
    teacher: `/dashboard/teacher/courses/${course.id as string}`,
    admin: `/dashboard/admin/courses/${course.id as string}/modules`,
  });
  dispatchNotifications({
    recipients: [{ userId: teacherId, link }],
    type: "course_assigned",
    category: "platform",
    title: msg("notifications.course_assigned.title", { course: title }),
    body: msg("notifications.course_assigned.body", { course: title }),
    schoolId: (course.school_id as string | null) ?? null,
    membersOnly: ["teacher", "admin"],
    metadata: { courseId: course.id },
    dedupeKey: `course_assigned:${course.id as string}:${teacherId}`,
    dedupeWindowSeconds: 600,
  });
}
