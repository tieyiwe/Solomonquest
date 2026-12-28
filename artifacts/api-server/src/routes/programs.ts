import { Router, type IRouter } from "express";
import { must, mustIfThere } from "../lib/must";
import { supabaseAdmin } from "../lib/supabase";
import { memberIdsWithRole } from "../lib/memberships";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { requireSchoolRole, schoolRoleOf, tenantLookupFailed, type SchoolRole } from "../lib/tenant";
import { enrollStudentInCourse } from "../lib/enrollment";
import { PROGRAM_CLOSED } from "../lib/closedPrograms";
import { forgetNextOpening, openAndTellSoon, openingSetupMissing, OPENING_SETUP, OPENING_WHILE_OPEN, readOpening } from "../lib/scheduledOpenings";
import { dispatchWaitlistSoon } from "../lib/applicationWaitlist";
import { notifyUsers, schoolMemberIds } from "../lib/notifications";
import { msg, t, formatLongDateL } from "../i18n";
import { logger } from "../lib/logger";
import { logPlatformAction } from "../lib/auditLog";
import { invalidateHiddenIndex, isMissingSoftDeleteColumn, PROGRAM_DELETED } from "../lib/deletedPrograms";
import { missingProgramDates, PROGRAM_DATES_SETUP, readProgramDates } from "../lib/programDates";
import { missingPrerequisites, PREREQUISITE_LOOKUP_FAILED, PREREQUISITE_SETUP, prerequisiteRefusal, prerequisiteSetupMissing, readPrerequisite } from "../lib/prerequisites";
import { accountHasPassword, reauthRetryAfterSeconds, verifyCurrentPassword } from "../lib/reauth";

const router: IRouter = Router();

router.get("/programs", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const { data, error } = await supabaseAdmin
    .from("programs")
    .select("*")
    .eq("school_id", req.schoolId ?? "")
    .order("name");

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  // Programs in "Deleted programs" are listed by GET /programs/deleted only.
  res.json((data ?? []).filter((p) => !p.deleted_at).map(mapProgram));
});

router.post("/programs", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const { name, code, description, level } = req.body;

  if (typeof name !== "string" || !name.trim()) {
    res.status(400).json({ error: "A program needs a name" });
    return;
  }
  const dates = readProgramDates({ startDate: req.body.startDate, endDate: req.body.endDate });
  if (!dates.ok) {
    res.status(400).json({ code: dates.code, error: dates.error });
    return;
  }
  const needs = await readPrerequisite("program", req.body, { id: null, schoolId: req.schoolId ?? null });
  if (!needs.ok) {
    res.status(400).json({ error: needs.error });
    return;
  }

  // A program can be made closed, ahead of time, with the moment it opens. The
  // form's "Active" switch was sent and ignored: every new program was open.
  const { isActive } = req.body;
  if (isActive !== undefined && typeof isActive !== "boolean") {
    res.status(400).json({ error: "isActive must be true or false" });
    return;
  }
  const opening = readOpening(req.body.opensAt);
  if (!opening.ok) {
    res.status(400).json({ code: opening.code, error: opening.error });
    return;
  }
  if (opening.at && isActive !== false) {
    res.status(409).json(OPENING_WHILE_OPEN);
    return;
  }

  const { data, error } = await supabaseAdmin
    .from("programs")
    .insert({
      school_id: req.schoolId,
      name,
      code: code ?? null,
      description: description ?? null,
      level: level ?? null,
      is_active: isActive !== false,
      ...(opening.at ? { opens_at: opening.at } : {}),
      ...dates.updates,
      // Only when one is chosen: before prerequisites.sql has run, programs are made as before.
      ...(needs.updates.prerequisite_program_id ? needs.updates : {}),
    })
    .select()
    .single();

  if (openingSetupMissing(error)) {
    res.status(503).json(OPENING_SETUP);
    return;
  }
  if (missingProgramDates(error)) {
    res.status(503).json(PROGRAM_DATES_SETUP);
    return;
  }
  if (prerequisiteSetupMissing(error)) {
    res.status(503).json(PREREQUISITE_SETUP);
    return;
  }
  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }

  if (opening.at) forgetNextOpening();
  res.status(201).json(mapProgram(data));
});

// ─── GET /programs/deleted — the school's "Deleted programs" bin ────────────
// Each with who deleted it, when, when it will be permanently deleted, and
// how many courses/students it holds. `now` lets the page count down from
// the server's clock.
router.get("/programs/deleted", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const { data, error } = await supabaseAdmin
    .from("programs")
    .select("*")
    .eq("school_id", req.schoolId ?? "")
    .not("deleted_at", "is", null)
    .order("purge_after", { ascending: true });
  if (error) {
    if (isMissingSoftDeleteColumn(error.message)) {
      res.json({ available: false, now: new Date().toISOString(), programs: [] });
      return;
    }
    res.status(500).json({ error: error.message });
    return;
  }
  const rows = (data ?? []) as Record<string, unknown>[];
  const programIds = rows.map((r) => r.id as string);
  const deleterIds = Array.from(new Set(rows.map((r) => r.deleted_by as string).filter(Boolean)));
  const [{ data: deleters }, { data: courses }] = await Promise.all([
    deleterIds.length
      ? supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", deleterIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    programIds.length
      ? supabaseAdmin.from("courses").select("id, program_id").in("program_id", programIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
  ]);
  const courseIds = (courses ?? []).map((c) => c.id as string);
  const { data: enrollments } = courseIds.length
    ? await supabaseAdmin.from("course_enrollments").select("course_id, student_id").in("course_id", courseIds).eq("status", "active")
    : { data: [] as Record<string, unknown>[] };
  const programOfCourse = new Map((courses ?? []).map((c) => [c.id as string, c.program_id as string]));
  const studentsByProgram = new Map<string, Set<string>>();
  for (const e of enrollments ?? []) {
    const pid = programOfCourse.get(e.course_id as string);
    if (!pid) continue;
    if (!studentsByProgram.has(pid)) studentsByProgram.set(pid, new Set());
    studentsByProgram.get(pid)!.add(e.student_id as string);
  }
  const nameById = new Map((deleters ?? []).map((p) => [p.id as string, [p.first_name, p.last_name].filter(Boolean).join(" ") || null]));
  res.json({
    available: true,
    now: new Date().toISOString(),
    programs: rows.map((r) => ({
      ...mapProgram(r),
      deletedAt: r.deleted_at,
      purgeAfter: r.purge_after,
      deletedBy: (r.deleted_by as string | null) ?? null,
      deletedByName: r.deleted_by ? nameById.get(r.deleted_by as string) ?? null : null,
      courses: (courses ?? []).filter((c) => c.program_id === r.id).length,
      students: studentsByProgram.get(r.id as string)?.size ?? 0,
    })),
  });
});

router.get("/programs/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  let query = supabaseAdmin.from("programs").select("*").eq("id", id);
  if (req.userRole !== "super_admin") {
    query = query.eq("school_id", req.schoolId ?? "");
  }

  const { data, error } = await query.single();

  if (error || !data || data.deleted_at) {
    res.status(404).json({ error: "Program not found" });
    return;
  }

  res.json(mapProgram(data));
});

// ─── GET /programs/:id/students — every student enrolled in any of the
// program's courses, deduplicated, with a per-course breakdown ──────────────
router.get("/programs/:id/students", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  let programQuery = supabaseAdmin.from("programs").select("*").eq("id", id);
  if (req.userRole !== "super_admin") {
    programQuery = programQuery.eq("school_id", req.schoolId ?? "");
  }
  const { data: program } = await programQuery.maybeSingle();
  if (!program || program.deleted_at) {
    res.status(404).json({ error: "Program not found" });
    return;
  }
  // The roster (every student of the program and the courses each takes) is
  // for the school's admins (Programs page). Any student or parent of the
  // school could list another program's students.
  if (!requireSchoolRole(req, res, program.school_id as string, ["admin"])) return;

  const { data: courses } = await supabaseAdmin
    .from("courses")
    .select("id, title, code")
    .eq("program_id", id)
    .eq("school_id", program.school_id as string);

  const courseIds = (courses ?? []).map((c) => c.id as string);
  if (courseIds.length === 0) {
    res.json([]);
    return;
  }

  const { data: enrollments, error } = await supabaseAdmin
    .from("course_enrollments")
    .select("student_id, course_id")
    .in("course_id", courseIds)
    .eq("status", "active");

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  const courseById = new Map((courses ?? []).map((c) => [c.id, c]));
  const studentMap = new Map<string, { studentId: string; courses: { id: string; title: string; code: string | null }[] }>();
  for (const e of enrollments ?? []) {
    const entry = studentMap.get(e.student_id as string) ?? { studentId: e.student_id as string, courses: [] };
    const c = courseById.get(e.course_id as string);
    if (c) entry.courses.push({ id: c.id as string, title: c.title as string, code: (c.code as string) ?? null });
    studentMap.set(e.student_id as string, entry);
  }

  const studentIds = Array.from(studentMap.keys());
  if (studentIds.length === 0) {
    res.json([]);
    return;
  }

  const { data: profiles } = await supabaseAdmin.from("profiles").select("*").in("id", studentIds);

  res.json(
    (profiles ?? []).map((p) => ({
      id: p.id,
      firstName: p.first_name,
      lastName: p.last_name,
      avatarUrl: p.avatar_url,
      courses: studentMap.get(p.id as string)?.courses ?? [],
    }))
  );
});

router.patch("/programs/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { name, code, description, level, isActive } = req.body;

  // "false" (text) closed the program without recording when: the reminders
  // to set next season's dates count from that moment and never came. A
  // missing name answered "Program not found".
  if (isActive !== undefined && typeof isActive !== "boolean") {
    res.status(400).json({ error: "isActive must be true or false" });
    return;
  }
  if (name !== undefined && (typeof name !== "string" || !name.trim())) {
    res.status(400).json({ error: "A program needs a name" });
    return;
  }

  const updates: Record<string, unknown> = {};
  if (name !== undefined) updates.name = name;
  if (code !== undefined) updates.code = code;
  if (description !== undefined) updates.description = description;
  if (level !== undefined) updates.level = level;
  if (isActive !== undefined) updates.is_active = isActive;

  // A program in "Deleted programs" is restored first, never edited there.
  const current = await findProgram(req, id).catch(() => null);
  if (!current || isDeleted(current)) {
    res.status(404).json({ error: "Program not found" });
    return;
  }

  const dates = readProgramDates(req.body, current);
  if (!dates.ok) {
    res.status(400).json({ code: dates.code, error: dates.error });
    return;
  }
  Object.assign(updates, dates.updates);
  const needs = await readPrerequisite("program", req.body, { id, schoolId: current.school_id });
  if (!needs.ok) {
    res.status(400).json({ error: needs.error });
    return;
  }
  if ("prerequisite_program_id" in current || needs.updates.prerequisite_program_id) Object.assign(updates, needs.updates);
  // Closing and reopening: the "next season's dates" reminders count from here.
  if (isActive !== undefined && "closed_at" in current && (isActive === false) !== (current.is_active === false)) {
    updates.closed_at = isActive === false ? new Date().toISOString() : null;
  }

  // Opening by itself later (lib/scheduledOpenings.ts). The time already saved, sent back unchanged, is fine.
  const same = typeof req.body.opensAt === "string" && !!current.opens_at && Date.parse(req.body.opensAt) === Date.parse(String(current.opens_at));
  const opening = same ? { ok: true as const, at: current.opens_at as string } : readOpening(req.body.opensAt);
  if (!opening.ok) {
    res.status(400).json({ code: opening.code, error: opening.error });
    return;
  }
  const willBeOpen = isActive !== undefined ? isActive : current.is_active !== false;
  if (opening.at && !("opens_at" in current)) {
    res.status(503).json(OPENING_SETUP);
    return;
  }
  if (opening.at && willBeOpen) {
    res.status(409).json(OPENING_WHILE_OPEN);
    return;
  }
  if ("opens_at" in current && (willBeOpen || opening.at !== undefined)) updates.opens_at = willBeOpen ? null : opening.at;
  // Closed by hand without a new date: one left over from before doesn't open it again.
  else if (current.is_active !== false && current.opens_at) updates.opens_at = null;

  // Still not deleted when the edit lands (a delete may have just moved it to the bin).
  let query = supabaseAdmin.from("programs").update(updates).eq("id", id);
  if ("deleted_at" in current) query = query.is("deleted_at", null);
  // A date chosen in the moment somebody else opened it: an open program has none.
  if (opening.at && isActive === undefined) query = query.eq("is_active", false);
  if (req.userRole !== "super_admin") {
    query = query.eq("school_id", req.schoolId ?? "");
  }
  // A date chosen in the moment a colleague opens the program stayed behind:
  // closed again later, it opened by itself on a day nobody planned any more.
  const stillClosed = !!opening.at && isActive === undefined;
  if (stillClosed) query = query.eq("is_active", false);

  const { data, error } = await query.select().single();
  if (stillClosed && error?.code === "PGRST116") {
    const now = await findProgram(req, id);
    if (now && !isDeleted(now)) {
      res.status(409).json(OPENING_WHILE_OPEN);
      return;
    }
  }

  if (missingProgramDates(error)) {
    res.status(503).json(PROGRAM_DATES_SETUP);
    return;
  }
  if (prerequisiteSetupMissing(error)) {
    res.status(503).json(PREREQUISITE_SETUP);
    return;
  }
  if (error?.code === "PGRST116" && opening.at && isActive === undefined) {
    const now = await findProgram(req, id).catch(() => null);
    if (now && !isDeleted(now) && now.is_active !== false) {
      res.status(409).json(OPENING_WHILE_OPEN);
      return;
    }
  }
  if (error || !data) {
    res.status(404).json({ error: "Program not found" });
    return;
  }

  res.json(mapProgram(data));
  if (isActive !== undefined || opening.at !== undefined) forgetNextOpening();
  if (isActive === true) dispatchWaitlistSoon();
});

// ─── Deleting a program ──────────────────────────────────────────────────────
//
// GET  /programs/:id/delete-preview  what deleting would do, with real counts
// DELETE /programs/:id               { password?, confirmName? }
// GET  /programs/deleted             the school's "Deleted programs" bin
// POST /programs/:id/restore         take a program out of the bin
//
// "Activity" = anything a person did or holds in the program: an enrollment
// (any status) in one of its courses, a course teacher, a submission, quiz
// attempt, attendance record or grade in its courses, an application, a
// tuition charge, a chat message (program or course channels), a
// certificate, a forum topic, a pending invitation into it, or somebody
// waiting to hear when it opens.
//
//   * No activity: deleted at once after a single confirm. Its courses (no
//     students in them) are kept as standalone courses, never deleted.
//   * Activity: the admin must re-enter their password (lib/reauth.ts; for
//     an account with no password, type the program's name). The program
//     then goes to the bin for RETENTION_DAYS (programs.deleted_at /
//     purge_after); nothing is removed, and lib/deletedPrograms.ts hides it
//     and its courses from everyone. Restore brings it all back. After the
//     window, purge_deleted_programs() (program-soft-delete.sql) deletes it
//     for good, keeping money and admissions records.
//   * program-soft-delete.sql not run: the old safe behaviour (409, archive
//     instead) applies to programs with activity.

const RETENTION_DAYS = 10;

type ProgramRow = Record<string, unknown> & { id: string; school_id: string; name: string };

/** The caller's program (any state), or null. Super admins reach any school. */
async function findProgram(req: AuthenticatedRequest, id: string): Promise<ProgramRow | null> {
  let q = supabaseAdmin.from("programs").select("*").eq("id", id);
  if (req.userRole !== "super_admin") q = q.eq("school_id", req.schoolId ?? "");
  const { data, error } = await q.maybeSingle();
  if (error && !/invalid input syntax/i.test(error.message ?? "")) throw error;
  return (data as ProgramRow | null) ?? null;
}

const isDeleted = (p: Record<string, unknown> | null | undefined) => !!p?.deleted_at;

export interface ProgramImpact {
  courses: number;
  students: number;
  formerStudents: number;
  teachers: number;
  applications: number;
  tuitionRecords: number;
  chatMessages: number;
  submissions: number;
  quizAttempts: number;
  attendanceRecords: number;
  grades: number;
  certificates: number;
  pendingInvitations: number;
  forumTopics: number;
  /** People who asked to be told when it opens, and are still waiting. */
  waiting: number;
}

/** Real counts of what a program holds (see "Activity" above). */
async function programImpact(programId: string): Promise<{ impact: ProgramImpact; hasActivity: boolean; courseIds: string[] }> {
  const count = async (q: PromiseLike<{ count: number | null; error: { message?: string } | null }>) => {
    const { count: n, error } = await q;
    if (error) throw error;
    return n ?? 0;
  };
  const rows = async <T,>(q: PromiseLike<{ data: T[] | null; error: { message?: string } | null }>) => {
    const { data, error } = await q;
    if (error) throw error;
    return data ?? [];
  };
  const head = { count: "exact" as const, head: true };

  const courses = await rows<{ id: string; teacher_id: string | null }>(
    supabaseAdmin.from("courses").select("id, teacher_id").eq("program_id", programId)
  );
  const courseIds = courses.map((c) => c.id);
  const none = Promise.resolve(0);
  const inCourses = courseIds.length > 0;

  const [enrollments, plans, channels, assignments, quizzes] = await Promise.all([
    inCourses ? rows<{ student_id: string; status: string | null }>(supabaseAdmin.from("course_enrollments").select("student_id, status").in("course_id", courseIds)) : Promise.resolve([]),
    rows<{ id: string }>(
      inCourses
        ? supabaseAdmin.from("tuition_plans").select("id").or(`program_id.eq.${programId},course_id.in.(${courseIds.join(",")})`)
        : supabaseAdmin.from("tuition_plans").select("id").eq("program_id", programId)
    ),
    rows<{ id: string }>(
      inCourses
        ? supabaseAdmin.from("chat_channels").select("id").or(`program_id.eq.${programId},course_id.in.(${courseIds.join(",")})`)
        : supabaseAdmin.from("chat_channels").select("id").eq("program_id", programId)
    ),
    inCourses ? rows<{ id: string }>(supabaseAdmin.from("assignments").select("id").in("course_id", courseIds)) : Promise.resolve([]),
    inCourses ? rows<{ id: string }>(supabaseAdmin.from("quizzes").select("id").in("course_id", courseIds)) : Promise.resolve([]),
  ]);
  const planIds = plans.map((p) => p.id);
  const channelIds = channels.map((c) => c.id);
  const assignmentIds = assignments.map((a) => a.id);
  const quizIds = quizzes.map((q) => q.id);

  const tuitionOr = [`program_id.eq.${programId}`];
  if (inCourses) tuitionOr.push(`course_id.in.(${courseIds.join(",")})`);
  if (planIds.length) tuitionOr.push(`tuition_plan_id.in.(${planIds.join(",")})`);
  const scopedOr = inCourses ? `program_id.eq.${programId},course_id.in.(${courseIds.join(",")})` : `program_id.eq.${programId}`;

  const [applications, tuitionRecords, chatMessages, submissions, quizAttempts, attendanceRecords, grades, certificates, pendingInvitations, forumTopics, waiting] =
    await Promise.all([
      count(supabaseAdmin.from("student_applications").select("id", head).eq("program_id", programId)),
      count(supabaseAdmin.from("tuition_payments").select("id", head).or(tuitionOr.join(","))),
      channelIds.length ? count(supabaseAdmin.from("chat_messages").select("id", head).in("channel_id", channelIds)) : none,
      assignmentIds.length ? count(supabaseAdmin.from("submissions").select("id", head).in("assignment_id", assignmentIds)) : none,
      quizIds.length ? count(supabaseAdmin.from("quiz_attempts").select("id", head).in("quiz_id", quizIds)) : none,
      inCourses ? count(supabaseAdmin.from("attendance").select("id", head).in("course_id", courseIds)) : none,
      inCourses ? count(supabaseAdmin.from("transcripts").select("id", head).in("course_id", courseIds)) : none,
      count(supabaseAdmin.from("certificates").select("id", head).or(scopedOr)),
      count(supabaseAdmin.from("invitations").select("id", head).eq("program_id", programId).eq("status", "pending")),
      count(supabaseAdmin.from("forum_topics").select("id", head).or(scopedOr)),
      // Deleting the program deletes them. (No table before application-waitlist.sql.)
      supabaseAdmin.from("application_waitlist").select("id").eq("program_id", programId).is("notified_at", null).then((r) => (mustIfThere(r) ?? []).length),
    ]);

  const impact: ProgramImpact = {
    courses: courseIds.length,
    students: new Set(enrollments.filter((e) => e.status === "active").map((e) => e.student_id)).size,
    formerStudents: new Set(enrollments.filter((e) => e.status !== "active").map((e) => e.student_id)).size,
    teachers: new Set(courses.map((c) => c.teacher_id).filter(Boolean)).size,
    applications,
    tuitionRecords,
    chatMessages,
    submissions,
    quizAttempts,
    attendanceRecords,
    grades,
    certificates,
    pendingInvitations,
    forumTopics,
    waiting,
  };
  const hasActivity = enrollments.length > 0 || Object.entries(impact).some(([k, v]) => k !== "courses" && v > 0);
  return { impact, hasActivity, courseIds };
}

/** Whether program-soft-delete.sql has been run (the program row carries the column). */
const softDeleteAvailable = (p: Record<string, unknown>) => "deleted_at" in p;

router.get("/programs/:id/delete-preview", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  try {
    const program = await findProgram(req, id);
    if (!program || isDeleted(program)) {
      res.status(404).json({ error: "Program not found" });
      return;
    }
    const { impact, hasActivity } = await programImpact(id);
    const { hasPassword } = await accountHasPassword(req.userId ?? "");
    res.json({
      programId: id,
      name: program.name,
      impact,
      hasActivity,
      // What DELETE will do.
      mode: !hasActivity ? "delete_now" : softDeleteAvailable(program) ? "soft_delete" : "blocked",
      confirmWith: hasPassword ? "password" : "program_name",
      retentionDays: RETENTION_DAYS,
    });
  } catch (err) {
    logger.error({ err: (err as { message?: string })?.message ?? String(err), programId: id }, "[programs] delete preview failed");
    res.status(500).json({ error: "Couldn't check this program. Try again." });
  }
});

router.delete("/programs/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  // Never log the body: it carries the password.
  const body = (req.body ?? {}) as { password?: unknown; confirmName?: unknown };

  try {
    const program = await findProgram(req, id);
    if (!program) {
      res.status(404).json({ error: "Program not found" });
      return;
    }
    const schoolId = program.school_id;

    // Already in the bin: deleting again changes nothing.
    if (isDeleted(program)) {
      res.json({ status: "scheduled", deletedAt: program.deleted_at, purgeAfter: program.purge_after ?? null });
      return;
    }

    let { impact, hasActivity } = await programImpact(id);

    if (hasActivity && !softDeleteAvailable(program)) {
      res.status(409).json({
        code: "program_has_history",
        error: "This program has people or records in it, so it can't be deleted yet. Archive it instead to hide it.",
        impact,
      });
      return;
    }

    // Always the person's password, an empty program included (owner's rule,
    // 2026-12-23): one stray click on Delete and Confirm must not be enough.
    const check = await verifyCurrentPassword(req.userId ?? "", body.password);
    if (check === "no_password") {
      const typed = typeof body.confirmName === "string" ? body.confirmName.trim().toLowerCase() : "";
      if (!typed || typed !== String(program.name).trim().toLowerCase()) {
        res.status(403).json({ code: "confirm_name_mismatch", error: "Type the program's name exactly to confirm." });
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
        error: missing ? "Enter your password to delete this program." : "Password incorrect.",
      });
      return;
    }

    // Looked at again after the password: someone who joined meanwhile sends it
    // to Deleted programs instead of deleting it for good.
    if (!hasActivity && softDeleteAvailable(program)) ({ impact, hasActivity } = await programImpact(id));

    if (!hasActivity) {
      // Empty: delete now. Its courses have nobody in them and are kept as
      // standalone courses (never deleted here).
      if (impact.courses > 0) {
        const { error: detachErr } = await supabaseAdmin.from("courses").update({ program_id: null }).eq("program_id", id).eq("school_id", schoolId);
        if (detachErr) throw detachErr;
      }
      const { error } = await supabaseAdmin.from("programs").delete().eq("id", id).eq("school_id", schoolId);
      if (error) throw error;
      void logPlatformAction({
        action: "program_deleted",
        performedBy: req.userId,
        targetType: "program",
        targetId: id,
        targetName: program.name,
        metadata: { schoolId, mode: "immediate", coursesKept: impact.courses },
      });
      res.json({ status: "deleted", coursesKept: impact.courses });
      return;
    }

    const now = new Date();
    const purgeAfter = new Date(now.getTime() + RETENTION_DAYS * 86_400_000);
    const { data: updated, error: updErr } = await supabaseAdmin
      .from("programs")
      .update({ deleted_at: now.toISOString(), deleted_by: req.userId ?? null, purge_after: purgeAfter.toISOString() })
      .eq("id", id)
      .eq("school_id", schoolId)
      .is("deleted_at", null)
      .select("*");
    if (updErr) throw updErr;
    invalidateHiddenIndex();
    const row = (updated ?? [])[0] as ProgramRow | undefined;
    if (!row) {
      // Someone else deleted it a moment ago.
      const again = await findProgram(req, id);
      res.json({ status: "scheduled", deletedAt: again?.deleted_at ?? null, purgeAfter: again?.purge_after ?? null });
      return;
    }

    void logPlatformAction({
      action: "program_deleted",
      performedBy: req.userId,
      targetType: "program",
      targetId: id,
      targetName: program.name,
      metadata: { schoolId, mode: "soft_delete", purgeAfter: row.purge_after, impact },
    });
    void notifyOtherAdmins(req, schoolId, "program_deleted", program.name, String(row.purge_after ?? purgeAfter.toISOString()));

    res.json({ status: "scheduled", deletedAt: row.deleted_at, purgeAfter: row.purge_after, impact });
  } catch (err) {
    logger.error({ err: (err as { message?: string })?.message ?? String(err), programId: id }, "[programs] delete failed");
    res.status(500).json({ error: "Couldn't delete the program. Try again, or archive it instead." });
  }
});

/** In-app note to the school's other admins when a program is deleted or restored. */
async function notifyOtherAdmins(
  req: AuthenticatedRequest,
  schoolId: string,
  kind: "program_deleted" | "program_restored",
  programName: string,
  purgeAfter?: string
): Promise<void> {
  try {
    const [admins, { data: actor }] = await Promise.all([
      memberIdsWithRole(schoolId, "admin"),
      supabaseAdmin.from("profiles").select("first_name, last_name").eq("id", req.userId ?? "").maybeSingle(),
    ]);
    const ids = admins.filter((a) => a !== req.userId);
    if (ids.length === 0) return;
    const actorName = [actor?.first_name, actor?.last_name].filter(Boolean).join(" ") || "An admin";
    const day = (purgeAfter ?? "").slice(0, 10);
    await notifyUsers({
      userIds: ids,
      type: kind,
      category: "platform",
      title: msg(`notifications.${kind}.title`),
      body: (locale) => t(locale, `notifications.${kind}.body`, { actor: actorName, program: programName, date: day ? formatLongDateL(day, locale) : "" }),
      link: "/dashboard/admin/programs",
      schoolId,
    });
  } catch (err) {
    logger.error({ err: (err as { message?: string })?.message ?? String(err) }, "[programs] admin notice failed");
  }
}

router.post("/programs/:id/restore", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  try {
    const program = await findProgram(req, id);
    if (!program) {
      res.status(404).json({ error: "Program not found" });
      return;
    }
    if (!isDeleted(program)) {
      // Not in the bin (already restored): nothing to do.
      res.json(mapProgram(program));
      return;
    }
    const { data: updated, error } = await supabaseAdmin
      .from("programs")
      .update({ deleted_at: null, deleted_by: null, purge_after: null })
      .eq("id", id)
      .eq("school_id", program.school_id)
      .select("*");
    if (error) throw error;
    invalidateHiddenIndex();
    const row = (updated ?? [])[0] as ProgramRow | undefined;
    if (!row) {
      // Its ten days ended between the look and the restore: it is gone, and
      // saying "restored" would show a program that no longer exists.
      res.status(404).json({ code: "program_gone", error: "This program was already deleted for good." });
      return;
    }
    void logPlatformAction({
      action: "program_restored",
      performedBy: req.userId,
      targetType: "program",
      targetId: id,
      targetName: program.name,
      metadata: { schoolId: program.school_id, deletedAt: program.deleted_at, deletedBy: program.deleted_by ?? null },
    });
    void notifyOtherAdmins(req, program.school_id, "program_restored", program.name);
    res.json(mapProgram(row));
    openAndTellSoon();
  } catch (err) {
    logger.error({ err: (err as { message?: string })?.message ?? String(err), programId: id }, "[programs] restore failed");
    res.status(500).json({ error: "Couldn't restore the program. Try again." });
  }
});

// ─── POST /programs/:id/enroll-student ────────────────────────────────────────
// Retroactively places a student into a program -- e.g. a transferring
// student invited without a program picked at invite time. Enrolls them in
// every course currently in the program via the normal cascade helper.
router.post(
  "/programs/:id/enroll-student",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    // Admins only, as on the Users page (the only screen that offers it).
    // Teachers were let in too: any teacher could enrol any student of the
    // school in every course of any program, past admissions and tuition.
    if (req.userRole !== "admin" && req.userRole !== "super_admin") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { studentId, prerequisiteOverride } = req.body as { studentId?: string; prerequisiteOverride?: boolean };

    if (!studentId) {
      res.status(400).json({ error: "studentId is required" });
      return;
    }

    const program = must(await supabaseAdmin
      .from("programs")
      .select("*")
      .eq("id", id)
      .eq("school_id", req.schoolId ?? "")
      .maybeSingle());
    if (program?.deleted_at) {
      res.status(409).json(PROGRAM_DELETED);
      return;
    }
    if (!program) {
      res.status(404).json({ error: "Program not found" });
      return;
    }

    if (program.is_active === false) {
      res.status(409).json(PROGRAM_CLOSED.enroll);
      return;
    }

    // A student of this school (they may be working in another of their schools right now).
    let roleHere: SchoolRole | null;
    try {
      roleHere = await schoolRoleOf(studentId, req.schoolId);
    } catch {
      tenantLookupFailed(res);
      return;
    }
    if (roleHere !== "student") {
      res.status(404).json({ error: "Student not found in your school" });
      return;
    }

    let missing: Awaited<ReturnType<typeof missingPrerequisites>>;
    try {
      missing = await missingPrerequisites({ schoolId: req.schoolId!, programIds: [id], studentId });
    } catch {
      res.status(503).json(PREREQUISITE_LOOKUP_FAILED);
      return;
    }
    const needed = prerequisiteRefusal(missing, prerequisiteOverride === true);
    if (needed) {
      res.status(needed.status).json(needed.body);
      return;
    }

    const { data: courses, error: coursesError } = await supabaseAdmin
      .from("courses")
      .select("id")
      .eq("program_id", id)
      .eq("school_id", req.schoolId ?? "");

    if (coursesError) {
      res.status(500).json({ error: coursesError.message });
      return;
    }

    try {
      for (const course of courses ?? []) await enrollStudentInCourse(course.id as string, studentId);
    } catch (err) {
      logger.error({ err: (err as Error)?.message, programId: id, studentId }, "program enrolment failed");
      res.status(500).json({ error: "The student could not be enrolled. Try again in a moment." });
      return;
    }

    notifyUsers({
      userIds: [studentId],
      type: "program_enrolled",
      category: "platform",
      title: msg("notifications.program_enrolled.title"),
      body: msg("notifications.program_enrolled.body", { program: program.name }),
      link: "/dashboard/student",
      schoolId: req.schoolId ?? null,
      dedupeKey: `program_enrolled:${id}:${studentId}`,
      dedupeWindowSeconds: 600,
    }).catch((err) => logger.error({ err }, "Failed to notify student of program enrollment"));

    if (missing.length) void logPlatformAction({ action: "prerequisite.approved", performedBy: req.userId, targetType: "program", targetId: id, schoolId: req.schoolId ?? null, metadata: { studentId, prerequisite: missing[0].name } });
    res.json({ success: true, enrolledCourses: (courses ?? []).length });
  }
);

function mapProgram(p: Record<string, unknown>) {
  return {
    id: p.id,
    schoolId: p.school_id,
    name: p.name,
    code: p.code,
    description: p.description,
    level: p.level,
    isActive: p.is_active,
    startDate: p.start_date ?? null,
    endDate: p.end_date ?? null,
    /** When a closed program opens by itself (null: not planned). */
    opensAt: p.is_active === false ? (p.opens_at ?? null) : null,
    prerequisiteProgramId: p.prerequisite_program_id ?? null,
    prerequisiteApproval: p.prerequisite_approval !== false,
  };
}

export default router;
