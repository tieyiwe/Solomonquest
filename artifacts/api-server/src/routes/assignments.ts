import { deleteWork } from "../lib/deletedWork";
import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { checkNewVideoLink } from "../lib/videoLinks";
import { optionalLink } from "../lib/safeUrl";
import { logPlatformAction } from "../lib/auditLog";
import { logger } from "../lib/logger";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { activeCourseIdsOf, courseHere } from "../lib/courseAccess";
import { roleFeatureAllowed } from "../lib/roleFeatures";
import { gradeSubmission } from "../lib/gradingEngine";
import { helperMaySee } from "../lib/helpSessions";
import {
  LATE_RULE_COLUMNS,
  type LoweredPenalty,
  lowerLatePenalties,
  parseLatePolicyInput,
  latePolicyFields,
  getStudentExtensions,
  effectiveDueDate,
  submissionLateFields,
} from "../lib/lateWork";
import {
  START_DATE_COLUMNS,
  isMissingStartDateColumn,
  isNotOpenYet,
  notOpenRefusal,
  parseAvailableFromInput,
  scheduleError,
  resetOpenNoticeIfNeeded,
  announceIfOpen,
  lockAssignmentView,
  lockedAssignmentView,
} from "../lib/availability";
import { lockedItemError, lockedItems } from "../lib/courseProgress";

const router: IRouter = Router();

function isTeacherOrAdmin(role?: string): boolean {
  return role === "teacher" || role === "admin" || role === "super_admin";
}

function isAdmin(role?: string): boolean {
  return role === "admin" || role === "super_admin";
}

export interface RubricCriterion {
  id: string;
  name: string;
  maxPoints: number;
}

/** What a rubric is worth (0.1 + 0.2 + 0.7 is 1). */
const rubricTotal = (rubric: RubricCriterion[]): number => Math.round(rubric.reduce((sum, c) => sum + c.maxPoints, 0) * 1e6) / 1e6;

/** Validates a rubric shape from request input; returns null (valid, possibly empty) or an error string. */
function validateRubric(input: unknown): { rubric: RubricCriterion[] | null; error: string | null } {
  if (input === undefined || input === null) return { rubric: null, error: null };
  if (!Array.isArray(input)) return { rubric: null, error: "rubric must be an array of criteria" };
  if (input.length === 0) return { rubric: null, error: null };

  const seenIds = new Set<string>();
  const rubric: RubricCriterion[] = [];
  for (const raw of input) {
    const c = (raw ?? {}) as Record<string, unknown>;
    const id = typeof c.id === "string" && c.id ? c.id : null;
    const name = typeof c.name === "string" ? c.name.trim() : "";
    const maxPoints = typeof c.maxPoints === "number" ? c.maxPoints : Number(c.maxPoints);
    if (!id || seenIds.has(id)) return { rubric: null, error: "Each rubric criterion needs a unique id" };
    if (!name) return { rubric: null, error: "Each rubric criterion needs a name" };
    if (!Number.isFinite(maxPoints) || maxPoints <= 0) {
      return { rubric: null, error: `Criterion "${name}" needs a positive maxPoints value` };
    }
    seenIds.add(id);
    rubric.push({ id, name, maxPoints });
  }
  return { rubric, error: null };
}

/**
 * Confirms the caller may manage this assignment's course: a teacher must
 * own the course, an admin must be in the same school as it, super_admin
 * always passes. Every admin-bypass check below previously only asked "is
 * this caller an admin?" with no comparison to the course's own school —
 * any school's admin could edit/delete/publish another school's
 * assignments, or plant a new one, just by knowing/guessing the id.
 */
async function assertCanManageAssignmentCourse(
  courseId: string,
  userId: string | undefined,
  role: string | undefined,
  callerSchoolId: string | null | undefined,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const { data: course } = await supabaseAdmin
    .from("courses")
    .select("teacher_id, school_id")
    .eq("id", courseId)
    .single();

  if (!course) return { ok: false, status: 404, error: "Course not found" };
  if (role === "super_admin") return { ok: true };
  if (role === "admin") {
    // The school the request acts in (req.schoolId), never re-read from the profile row.
    return !!callerSchoolId && callerSchoolId === course.school_id
      ? { ok: true }
      : { ok: false, status: 403, error: "Forbidden" };
  }
  if (course.teacher_id !== userId) return { ok: false, status: 403, error: "You do not have permission to manage this assignment" };
  // Their course in another of their schools: managed from that school.
  const { data: me } = await supabaseAdmin.from("profiles").select("school_id").eq("id", userId ?? "").single();
  return me?.school_id === course.school_id ? { ok: true } : { ok: false, status: 404, error: "Course not found" };
}

/** Writes an assignment row; if the late-policy columns don't exist yet
 *  (late-work-and-alerts.sql not applied) retries without them, so creating
 *  and editing assignments keeps working before the migration is run. */
const LATE_POLICY_COLUMNS = ["allow_late_submissions", "late_penalty_per_day", "late_penalty_max", "late_cutoff_at"];
async function writeAssignment(
  op: (row: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }>,
  row: Record<string, unknown>
): Promise<{ data: any; error: { message: string } | null; code?: string }> {
  let result = await op(row);
  // assignment-start-dates.sql not applied yet: save without the start-date
  // columns — but never drop a real start date silently (students would see
  // the assignment straight away), so that is refused instead.
  if (result.error && isMissingStartDateColumn(result.error.message)) {
    if (row.available_from) {
      return { data: null, error: { message: "Start dates need the assignment-start-dates.sql migration; ask your administrator to run it" }, code: "start_dates_unavailable" };
    }
    row = Object.fromEntries(Object.entries(row).filter(([k]) => !START_DATE_COLUMNS.includes(k)));
    result = await op(row);
  }
  // video-duration.sql not applied yet: save without the duration.
  if (result.error && /video_duration_seconds/.test(result.error.message) && "video_duration_seconds" in row) {
    row = Object.fromEntries(Object.entries(row).filter(([k]) => k !== "video_duration_seconds"));
    result = await op(row);
  }
  if (result.error && /late_|allow_late/.test(result.error.message)) {
    return op(Object.fromEntries(Object.entries(row).filter(([k]) => !LATE_POLICY_COLUMNS.includes(k))));
  }
  return result;
}

/** Longest video a "Video Watch" assignment may declare: 12 hours. */
const MAX_VIDEO_DURATION_SECONDS = 12 * 60 * 60;

/**
 * Reads the teacher-supplied video length (`videoDurationSeconds`, or
 * `video_duration_seconds`) from a create/update body.
 *   undefined → field not sent (leave as is)
 *   null      → clear it ("" and null both mean "unknown")
 *   number    → seconds, must be > 0 and <= 12h (stored to the millisecond)
 */
function parseVideoDurationInput(body: Record<string, unknown>): { value?: number | null; error?: string } {
  const raw = body.videoDurationSeconds !== undefined ? body.videoDurationSeconds : body.video_duration_seconds;
  if (raw === undefined) return {};
  if (raw === null || raw === "") return { value: null };
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > MAX_VIDEO_DURATION_SECONDS) {
    return { error: "videoDurationSeconds must be a positive number of seconds, at most 12 hours" };
  }
  return { value: Math.round(n * 1000) / 1000 };
}

const ASSIGNMENT_TYPES = ["standard", "video"];
/** Highest points an assignment may be worth (points_possible is an int column). */
const MAX_ASSIGNMENT_POINTS = 10000;

/**
 * Validates and normalises an assignment create/update body. The routes
 * accept both snake_case and camelCase (the generated client sends
 * camelCase, older screens snake_case). Returns only the columns present
 * in the body (all of them, with defaults, on create).
 *
 * Previously only POST /assignments validated the rubric, and nothing
 * validated points: the teacher UI's routes (POST /courses/:id/assignments,
 * PATCH /assignments/:id) silently dropped the rubric, and negative,
 * fractional (int column -> 500) or absurd point values were stored.
 */
function parseAssignmentInput(
  body: Record<string, unknown>,
  mode: "create" | "update"
): { row: Record<string, unknown>; error: string | null } {
  const pick = (...keys: string[]) => {
    for (const k of keys) if (body[k] !== undefined) return body[k];
    return undefined;
  };
  const row: Record<string, unknown> = {};
  const fail = (error: string) => ({ row, error });

  const title = pick("title");
  if (title !== undefined || mode === "create") {
    if (typeof title !== "string" || !title.trim()) return fail("title is required");
    row.title = title.trim().slice(0, 300);
  }
  for (const [col, ...keys] of [
    ["description", "description"],
    ["instructions", "instructions"],
    ["file_url", "file_url", "fileUrl"],
    ["video_url", "video_url", "videoUrl"],
  ]) {
    const v = pick(...keys);
    if (v === undefined) { if (mode === "create") row[col] = null; continue; }
    if (v !== null && typeof v !== "string") return fail(`${keys[0]} must be text`);
    // The student's page only opens web addresses: anything else would be saved and never shown.
    if (col === "file_url") {
      const link = optionalLink(typeof v === "string" ? v.trim() : v);
      if (!link.ok) return fail("Links must be web addresses starting with https://");
      row[col] = link.value;
      continue;
    }
    row[col] = typeof v === "string" && v.trim() ? v : null;
  }

  const due = pick("due_date", "dueDate");
  if (due !== undefined) {
    if (due === null || due === "") row.due_date = null;
    else if (typeof due !== "string" || isNaN(Date.parse(due))) return fail("due_date must be a valid date");
    else row.due_date = new Date(due).toISOString();
  } else if (mode === "create") row.due_date = null;

  // Start date ("available from"): null = open as soon as it is published.
  const start = parseAvailableFromInput(body);
  if (start.error) return fail(start.error);
  if (start.value !== undefined) row.available_from = start.value;
  else if (mode === "create") row.available_from = null;

  const points = pick("points", "pointsPossible", "points_possible");
  if (points !== undefined) {
    if (points === null || points === "") row.points_possible = null;
    else {
      const n = typeof points === "number" ? points : Number(points);
      if (!Number.isInteger(n) || n < 0 || n > MAX_ASSIGNMENT_POINTS) {
        return fail(`Points must be a whole number between 0 and ${MAX_ASSIGNMENT_POINTS}`);
      }
      row.points_possible = n;
    }
  } else if (mode === "create") row.points_possible = null;

  const type = pick("assignment_type", "assignmentType");
  if (type !== undefined) {
    if (typeof type !== "string" || !ASSIGNMENT_TYPES.includes(type)) return fail("assignment_type must be standard or video");
    row.assignment_type = type;
  } else if (mode === "create") row.assignment_type = "standard";
  if (row.assignment_type === "video" && mode === "create" && !row.video_url) return fail("video_url is required for a video assignment");

  const fullWatch = pick("require_full_watch", "requireFullWatch");
  if (fullWatch !== undefined) row.require_full_watch = fullWatch === true;
  else if (mode === "create") row.require_full_watch = false;

  const published = pick("isPublished", "is_published");
  if (published !== undefined) row.is_published = published === true;
  else if (mode === "create") row.is_published = false;

  const rubricInput = pick("rubric");
  if (rubricInput !== undefined) {
    const { rubric, error } = validateRubric(rubricInput);
    if (error) return fail(error);
    row.rubric = rubric;
  } else if (mode === "create") row.rubric = null;

  // A rubric-graded assignment is worth exactly its rubric total, so the
  // gradebook never shows e.g. "10 / 100" for a perfect rubric score.
  if (Array.isArray(row.rubric) && row.rubric.length > 0) {
    const total = rubricTotal(row.rubric as RubricCriterion[]);
    if (!Number.isInteger(total) || total > MAX_ASSIGNMENT_POINTS) return fail(`Points must be a whole number between 0 and ${MAX_ASSIGNMENT_POINTS}`);
    row.points_possible = total;
  }

  const { updates: latePolicy, error: lateError } = parseLatePolicyInput(body);
  if (lateError) return fail(lateError);
  Object.assign(row, latePolicy);

  return { row, error: null };
}

/**
 * Student view of assignment rows: `dueDate` becomes the student's
 * effective due date (their extension, if any — so every list, the "Due
 * This Week" count and sorting use it), with the original and extended
 * dates alongside, plus the student's own submission state (status, grade,
 * lateness and any late penalty).
 */
async function withStudentView<T extends { id: unknown; dueDate: unknown }>(
  items: T[],
  studentId: string,
  hideGrades = false
): Promise<(T & Record<string, unknown>)[]> {
  const ids = items.map((a) => a.id as string);
  if (ids.length === 0) return items as (T & Record<string, unknown>)[];
  const [extensions, locks, subsRes] = await Promise.all([
    getStudentExtensions(studentId, ids),
    lockedItems(studentId, "assignment", ids),
    supabaseAdmin.from("submissions").select("*").eq("student_id", studentId).in("assignment_id", ids),
  ]);
  const subByAssignment = new Map((subsRes.data ?? []).map((s) => [s.assignment_id as string, s as Record<string, unknown>]));
  return items.map((a) => {
    const ext = extensions.get(a.id as string) ?? null;
    const due = effectiveDueDate(a.dueDate as string | null, ext);
    const sub = subByAssignment.get(a.id as string);
    const handedIn = !!sub && (sub.status === "submitted" || sub.status === "graded");
    const lock = locks.get(a.id as string);
    // Before its start date, or while something else in the course comes
    // first, a student sees the title and dates only.
    const shown = isNotOpenYet({ available_from: (a as Record<string, unknown>).availableFrom })
      ? lockAssignmentView(a as Record<string, unknown>)
      : lock && !handedIn
        ? lockedAssignmentView(a as Record<string, unknown>, lock)
        : { ...a, notOpenYet: false, opensAt: null, locked: false };
    // Role Permissions: "Grades" off for this role hides the mark, feedback and penalty.
    const graded = hideGrades ? undefined : sub;
    return {
      ...(shown as T),
      dueDate: due,
      originalDueDate: a.dueDate ?? null,
      // Null once the class's own date is later: it isn't what gives them the time.
      extendedDueDate: ext && due === ext.extendedDueAt ? due : null,
      penaltyWaived: ext?.waivePenalty ?? false,
      hasSubmitted: handedIn,
      // "graded" says a mark exists: hidden with it, as on the dashboard.
      submissionStatus: handedIn ? (hideGrades ? "submitted" : sub!.status) : null,
      grade: graded?.grade ?? null,
      // The student's own feedback: it was saved by the teacher and
      // emailed about, but no student screen could ever show it.
      feedback: graded?.status === "graded" ? (graded.feedback as string | null) ?? null : null,
      rubricScores: graded?.status === "graded" ? graded.rubric_scores ?? null : null,
      gradedAt: graded?.graded_at ?? null,
      submittedAt: handedIn ? sub!.submitted_at ?? null : null,
      ...(sub
        ? { ...submissionLateFields(sub), ...(hideGrades ? { rawGrade: null, latePenaltyPercent: 0 } : {}) }
        : { submittedLate: false, minutesLate: 0, daysLate: 0, rawGrade: null, latePenaltyPercent: 0 }),
    };
  });
}

async function gradesHidden(req: AuthenticatedRequest): Promise<boolean> {
  try {
    // Nor on a helper's screen before the student allowed "Grades and records".
    return !(await roleFeatureAllowed(req.schoolId, req.userRole, "grades")) || !(await helperMaySee(req, "records"));
  } catch {
    return true; // can't tell: don't show a mark the school may have hidden
  }
}

function isStudentViewer(role?: string): boolean {
  return role === "student" || role === "staff";
}

/**
 * Who may list/open a course's assignments, and whether drafts are
 * included. Staff of the course's school (super_admin anywhere) see them;
 * only the course's own teacher and admins see drafts. Students must be
 * actively enrolled: the routes below only checked the school, so any
 * student (including one who had dropped the course) could read every
 * published assignment of every course in their school.
 */
async function courseViewAccess(
  req: AuthenticatedRequest,
  course: { teacher_id?: unknown; school_id?: unknown },
  courseId: string
): Promise<{ ok: true; includeDrafts: boolean } | { ok: false }> {
  const role = req.userRole;
  if (role === "super_admin") return { ok: true, includeDrafts: true };
  if (course.school_id !== req.schoolId) return { ok: false };
  if (role === "admin") return { ok: true, includeDrafts: true };
  if (role === "teacher") return { ok: true, includeDrafts: course.teacher_id === req.userId };
  if (isStudentViewer(role)) {
    const { data: enrollment } = await supabaseAdmin
      .from("course_enrollments")
      .select("course_id")
      .eq("course_id", courseId)
      .eq("student_id", req.userId ?? "")
      .eq("status", "active")
      .maybeSingle();
    return enrollment ? { ok: true, includeDrafts: false } : { ok: false };
  }
  return { ok: false };
}

// Pending assignments for current student
router.get("/assignments/pending", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const userId = req.userId;

  // Enrolled courses of the school they are working in: a student of two
  // schools saw (and was counted "due") both schools' work in each.
  let courseIds: string[];
  try {
    courseIds = [...(await activeCourseIdsOf([userId ?? ""], req.schoolId ?? null))];
  } catch {
    res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
    return;
  }

  if (courseIds.length === 0) {
    res.json([]);
    return;
  }

  const { data: assignments, error } = await supabaseAdmin
    .from("assignments")
    .select("*")
    .in("course_id", courseIds)
    .eq("is_published", true)
    .order("due_date", { ascending: true });

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  // Filter out already submitted
  const { data: submitted } = await supabaseAdmin
    .from("submissions")
    .select("assignment_id")
    .eq("student_id", userId ?? "")
    .in("status", ["submitted", "graded"]);

  const submittedIds = new Set((submitted ?? []).map((s: Record<string, unknown>) => s.assignment_id as string));

  const pending = (assignments ?? []).filter(
    (a: Record<string, unknown>) => !submittedIds.has(a.id as string)
  );

  const view = await withStudentView(await enrichAssignments(pending), userId ?? "", await gradesHidden(req));
  // Re-sort by the effective (possibly extended) due date.
  view.sort((a, b) => {
    if (!a.dueDate) return 1;
    if (!b.dueDate) return -1;
    return new Date(a.dueDate as string).getTime() - new Date(b.dueDate as string).getTime();
  });
  res.json(view);
});

// GET /assignments: removed (the web app lists a course's assignments with GET /courses/:id/assignments).

// POST /assignments: removed (the web app creates assignments with POST /courses/:id/assignments).

/** Shared by both create routes: video length, insert, publish notification. */
async function createAssignmentRow(
  courseId: string,
  row: Record<string, unknown>,
  body: Record<string, unknown>
): Promise<{ assignment: Record<string, unknown> } | { status: number; error: string; code?: string }> {
  const duration = parseVideoDurationInput(body);
  if (duration.error) return { status: 400, error: duration.error };
  const badSchedule = scheduleError(row, null);
  if (badSchedule) return { status: 400, error: badSchedule.error, code: badSchedule.code };

  const { data: assignment, error, code } = await writeAssignment((r) => supabaseAdmin
    .from("assignments")
    .insert(r)
    .select()
    .single(), {
      ...row,
      course_id: courseId,
      ...(duration.value !== undefined ? { video_duration_seconds: duration.value } : {}),
    });

  if (error || !assignment) return { status: 400, error: error?.message ?? "Failed to create assignment", ...(code ? { code } : {}) };

  // Students hear about it once it is published AND open: now, or from the
  // scheduled job when its start date passes.
  await announceIfOpen("assignment", assignment, { justPublished: assignment.is_published === true });
  return { assignment: await enrichAssignment(assignment) };
}

// PUT /assignments/:id: removed (the web app updates with PATCH /assignments/:id).

/** Shared by PUT and PATCH /assignments/:id. */
async function pointsBelowMarks(id: string, points: unknown, before: unknown): Promise<{ status: number; error: string; code?: string } | null> {
  // 0 or none: it doesn't count towards the grade, whatever the marks.
  if (typeof points !== "number" || points <= 0 || points === before) return null;
  // "raw_grade": before a late penalty (the column may not be there yet).
  const { data, error } = await supabaseAdmin.from("submissions").select("*").eq("assignment_id", id).not("grade", "is", null);
  if (error) return { status: 500, error: "Service temporarily unavailable. Please try again." };
  const highest = (data ?? []).reduce((max, s) => Math.max(max, Number(s.raw_grade ?? s.grade)), 0);
  if (highest <= points) return null;
  return { status: 409, code: "points_below_grades", error: `A student already has ${highest} points on this assignment. Change that grade first, or make it worth at least ${highest} points.` };
}

/** Late penalties already given follow the new date or rules, in the student's favour only; logged. False: not all of them could. */
async function penaltiesFollow(before: Record<string, unknown>, now: Record<string, unknown>, actor: { userId?: string }): Promise<boolean> {
  let lowered: LoweredPenalty[] = [], ok = true;
  try {
    lowered = await lowerLatePenalties(before, now);
  } catch (err) {
    lowered = (err as { lowered?: LoweredPenalty[] }).lowered ?? [];
    ok = false;
    logger.error({ err: (err as Error)?.message, assignmentId: now.id }, "late penalties could not all be worked out again");
  }
  if (lowered.length) {
    const rules = (a: Record<string, unknown>) => Object.fromEntries(LATE_RULE_COLUMNS.map((c) => [c, a[c] ?? null]));
    void logPlatformAction({
      action: "late_penalties_lowered",
      performedBy: actor.userId,
      targetType: "assignment",
      targetId: now.id as string,
      targetName: (now.title as string | undefined) ?? undefined,
      metadata: { courseId: now.course_id, students: lowered.length, before: rules(before), after: rules(now), marks: lowered.slice(0, 500) },
    });
    // A better mark may finish the course, as when it is given (lib/gradingEngine.ts).
    void import("../lib/certificates").then(async (m) => {
      for (const l of lowered) await m.maybeIssueCertificate(l.studentId, now.course_id as string);
    }).catch((err) => logger.warn({ err: String(err?.message ?? err) }, "certificate check after a lower penalty failed"));
  }
  return ok;
}

async function updateAssignmentRow(
  id: string,
  existing: Record<string, unknown>,
  body: Record<string, unknown>,
  actor: { userId?: string }
): Promise<{ assignment: Record<string, unknown> } | { status: number; error: string; code?: string }> {
  const input = parseAssignmentInput(body, "update");
  if (input.error) return { status: 400, error: input.error };
  const updates = input.row;
  // Only YouTube / Google Drive for new links; an older saved link stays.
  const badVideo = checkNewVideoLink(updates.video_url, existing.video_url);
  if (badVideo) return { status: 400, error: badVideo.error, code: badVideo.code };
  const badSchedule = scheduleError(updates, existing);
  if (badSchedule) return { status: 400, error: badSchedule.error, code: badSchedule.code };
  const duration = parseVideoDurationInput(body);
  if (duration.error) return { status: 400, error: duration.error };
  applyVideoDuration(updates, existing, updates.video_url, duration.value);
  // Points sent alone don't change what a rubric is worth.
  const rubricNow = existing.rubric as RubricCriterion[] | null;
  if (updates.points_possible !== undefined && updates.rubric === undefined && Array.isArray(rubricNow) && rubricNow.length > 0) updates.points_possible = rubricTotal(rubricNow);
  if (Object.keys(updates).length === 0) return { assignment: await enrichAssignment(existing) };
  const tooLow = await pointsBelowMarks(id, updates.points_possible, existing.points_possible);
  if (tooLow) return tooLow;

  const wasPublished = existing.is_published === true;
  resetOpenNoticeIfNeeded(updates, existing);

  const { data, error, code } = await writeAssignment((row) => supabaseAdmin
    .from("assignments")
    .update(row)
    .eq("id", id)
    .select()
    .single(), updates);

  if (error || !data) return { status: 400, error: error?.message ?? "Failed to update assignment", ...(code ? { code } : {}) };

  await announceIfOpen("assignment", data, { justPublished: data.is_published === true && !wasPublished });
  // Whenever they were sent, changed or not: saving again finishes what a save before this one couldn't.
  if (LATE_RULE_COLUMNS.some((c) => c in updates) && !(await penaltiesFollow(existing, data, actor))) {
    return { status: 500, code: "marks_not_updated", error: "The assignment was changed, but some late penalties couldn't be worked out again. Save it again in a moment." };
  }
  return { assignment: await enrichAssignment(data) };
}

// DELETE /assignments/:id — delete assignment (teacher who owns course / admin)
router.delete("/assignments/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const role = req.userRole;
  const userId = req.userId;

  // Fetch existing assignment for ownership check
  const { data: existing, error: fetchError } = await supabaseAdmin
    .from("assignments")
    .select("*, courses(teacher_id)")
    .eq("id", id)
    .single();

  if (fetchError || !existing) {
    res.status(404).json({ error: "Assignment not found" });
    return;
  }

  const access = await assertCanManageAssignmentCourse(existing.course_id as string, userId, role, req.schoolId);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }

  // Asks for the password when students have handed something in, and keeps a
  // copy for the school's admins (lib/deletedWork.ts). Their submissions and
  // transcript rows (neither cascades) go with it.
  const done = await deleteWork(req, res, "assignment", id, String(existing.title ?? ""));
  if (!done) return;

  // Admin > Audit log: deleting an assignment deletes its submissions and grades.
  void logPlatformAction({
    action: "assignment.deleted",
    performedBy: userId,
    targetType: "assignment",
    targetId: id,
    targetName: (existing.title as string | undefined) ?? undefined,
    metadata: { courseId: existing.course_id, students: done.students, copyKept: done.copied },
  });
  res.sendStatus(204);
});

// List assignments for a course (legacy route by path param)
router.get("/courses/:courseId/assignments", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const courseId = Array.isArray(req.params.courseId) ? req.params.courseId[0] : req.params.courseId;

  // Security: this had no tenant scoping and no draft filtering at all —
  // any authenticated user of any role could list any other school's
  // course assignments, drafts included, just by guessing/enumerating a
  // course id.
  const { data: course } = await supabaseAdmin
    .from("courses")
    .select("school_id, teacher_id")
    .eq("id", courseId)
    .maybeSingle();

  const view = course ? await courseViewAccess(req, course, courseId) : { ok: false as const };
  if (!course || !view.ok) {
    res.status(404).json({ error: "Course not found" });
    return;
  }

  let query = supabaseAdmin
    .from("assignments")
    .select("*")
    .eq("course_id", courseId);

  if (!view.includeDrafts) {
    query = query.eq("is_published", true);
  }

  const { data, error } = await query.order("due_date", { ascending: true });

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  const enriched = await enrichAssignments(data ?? []);
  res.json(isStudentViewer(req.userRole) && req.userId ? await withStudentView(enriched, req.userId, await gradesHidden(req)) : enriched);
});

// Create assignment (legacy route by path param — TeacherAssignments.tsx sends
// a mix of snake_case and camelCase for the same fields, so both are accepted)
router.post(
  "/courses/:courseId/assignments",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const courseId = Array.isArray(req.params.courseId) ? req.params.courseId[0] : req.params.courseId;

    if (!isTeacherOrAdmin(req.userRole)) {
      res.status(403).json({ error: "Only teachers and admins can create assignments" });
      return;
    }

    const access = await assertCanManageAssignmentCourse(courseId, req.userId, req.userRole, req.schoolId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const body = req.body ?? {};
    const input = parseAssignmentInput(body, "create");
    if (input.error) {
      res.status(400).json({ error: input.error });
      return;
    }
    const badVideo = checkNewVideoLink(input.row.video_url, null);
    if (badVideo) {
      res.status(400).json(badVideo);
      return;
    }
    const created = await createAssignmentRow(courseId, input.row, body);
    if ("error" in created) {
      res.status(created.status).json({ error: created.error, ...(created.code ? { code: created.code } : {}) });
      return;
    }
    res.status(201).json(created.assignment);
  }
);

// Get assignment
router.get("/assignments/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const { data, error } = await supabaseAdmin
    .from("assignments")
    .select("*, courses(school_id, teacher_id)")
    .eq("id", id)
    .single();

  if (error || !data) {
    res.status(404).json({ error: "Assignment not found" });
    return;
  }

  // Same rule as the list routes: enrolled students, staff of the school;
  // drafts only for the course's teacher and admins.
  const course = (data.courses as Record<string, unknown> | null) ?? {};
  const view = await courseViewAccess(req, course, data.course_id as string);
  if (!view.ok || (!view.includeDrafts && data.is_published !== true)) {
    res.status(404).json({ error: "Assignment not found" });
    return;
  }

  // Before the start date a student gets the title and opening time only
  // (403 not_open_yet), never the instructions, attachment or video.
  if (isStudentViewer(req.userRole) && isNotOpenYet(data)) {
    const refusal = notOpenRefusal(data);
    res.status(refusal.status).json({ error: refusal.error, code: refusal.code, opensAt: refusal.opensAt, title: data.title, dueDate: data.due_date ?? null });
    return;
  }

  const one = await enrichAssignment(data);
  res.json(isStudentViewer(req.userRole) && req.userId ? (await withStudentView([one], req.userId, await gradesHidden(req)))[0] : one);
});

interface WatchAssignmentRow {
  id: string;
  course_id: string;
  is_published?: boolean | null;
  assignment_type: string | null;
  require_full_watch: boolean | null;
  points_possible: number | null;
  video_duration_seconds?: number | string | null;
  available_from?: string | null;
}

/** The assignment fields watch-progress needs. Retries without
 *  video_duration_seconds if video-duration.sql hasn't been applied yet. */
async function loadWatchAssignment(id: string): Promise<WatchAssignmentRow | null> {
  // "*" so optional columns (video_duration_seconds, available_from) come
  // along once their migrations are applied and are simply absent before.
  const { data } = await supabaseAdmin.from("assignments").select("*").eq("id", id).maybeSingle();
  return (data as WatchAssignmentRow | null) ?? null;
}

/** Is this student in the course now? */
async function takesCourse(courseId: string, studentId: string): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from("course_enrollments")
    .select("course_id")
    .eq("course_id", courseId)
    .eq("student_id", studentId)
    .eq("status", "active")
    .maybeSingle();
  return !!data;
}

/** The teacher-saved video length, or null when none is stored. */
function assignmentVideoDuration(a: WatchAssignmentRow): number | null {
  const n = Number(a.video_duration_seconds ?? NaN);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Threshold at which server-verified watch progress counts as "fully
// watched." Not 100 — a student who watches to 99.x% (browser rounding,
// player stopping a frame short of the end event, etc.) shouldn't be
// blocked from credit, and the client's own forward-seek block already
// makes it impossible to reach a high percentage without having played
// through nearly the whole video. 90 leaves a small, deliberate margin
// while still requiring the student to have watched the bulk of it.
const VIDEO_COMPLETION_THRESHOLD_PERCENT = 90;

// GET /assignments/:id/watch-progress — the student's own server-side watch
// record, so the page can show "watched in full" after a reload.
router.get("/assignments/:id/watch-progress", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const assignmentId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (req.userRole !== "student" || !req.userId) {
    res.status(403).json({ error: "Only students have watch progress" });
    return;
  }
  const [{ data }, assignment] = await Promise.all([
    supabaseAdmin
      .from("video_watch_progress")
      .select("max_watched_seconds, duration_seconds, watched_percent, completed")
      .eq("assignment_id", assignmentId)
      .eq("student_id", req.userId)
      .maybeSingle(),
    loadWatchAssignment(assignmentId),
  ]);
  // In the school the student is working in (someone who studies in two schools), and never a draft.
  if (!assignment || assignment.is_published !== true || !(await courseHere(assignment.course_id as string, req))) {
    res.status(404).json({ error: "Assignment not found" });
    return;
  }
  if (!(await takesCourse(assignment.course_id, req.userId))) {
    res.status(403).json({ error: "You are not enrolled in this course" });
    return;
  }
  const trueDuration = assignment ? assignmentVideoDuration(assignment) : null;
  res.json({
    maxWatchedSeconds: Number(data?.max_watched_seconds ?? 0),
    durationSeconds: trueDuration ?? (data?.duration_seconds != null ? Number(data.duration_seconds) : null),
    watchedPercent: Number(data?.watched_percent ?? 0),
    completed: data?.completed === true,
  });
});

// POST /assignments/:id/watch-progress — the video player pings this
// periodically (not on every timeupdate tick) with how far the student has
// gotten. This is the server-side backstop for video-watch verification:
// the client's own maxWatchedRef/seek-blocking gives immediate UX feedback,
// but nothing previously stopped a student from bypassing it (devtools, a
// direct API call) and submitting anyway. The server now tracks its own
// high-water mark independently and only it is trusted for auto-grading.
router.post("/assignments/:id/watch-progress", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const assignmentId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const studentId = req.userId;

  if (req.userRole !== "student" || !studentId) {
    res.status(403).json({ error: "Only students record watch progress" });
    return;
  }

  const watchedSecondsRaw = (req.body ?? {}).watchedSeconds;
  const durationSecondsRaw = (req.body ?? {}).durationSeconds;
  const watchedSeconds = typeof watchedSecondsRaw === "number" ? watchedSecondsRaw : Number(watchedSecondsRaw);
  const durationSeconds = typeof durationSecondsRaw === "number" ? durationSecondsRaw : Number(durationSecondsRaw);

  if (!Number.isFinite(watchedSeconds) || watchedSeconds < 0) {
    res.status(400).json({ error: "watchedSeconds must be a non-negative number" });
    return;
  }

  const assignment = await loadWatchAssignment(assignmentId);
  // Watched from inside the assignment's school and once published, like handing it in.
  if (!assignment || assignment.is_published !== true || !(await courseHere(assignment.course_id as string, req))) {
    res.status(404).json({ error: "Assignment not found" });
    return;
  }

  // The teacher-saved length (video-duration.sql) is the truth whenever it
  // is set; the student's durationSeconds is then ignored entirely. Only
  // assignments without one still need (and lock) the client's value.
  const assignmentDuration = assignmentVideoDuration(assignment);
  if (assignmentDuration === null && (!Number.isFinite(durationSeconds) || durationSeconds <= 0)) {
    res.status(400).json({ error: "durationSeconds must be a positive number" });
    return;
  }

  if (assignment.assignment_type !== "video") {
    res.status(400).json({ error: "This assignment is not a video assignment" });
    return;
  }

  // The video is part of the assignment's content: not before its start.
  if (isNotOpenYet(assignment as unknown as Record<string, unknown>)) {
    const refusal = notOpenRefusal(assignment as unknown as Record<string, unknown>);
    res.status(refusal.status).json({ error: refusal.error, code: refusal.code, opensAt: refusal.opensAt });
    return;
  }

  // Same enrollment check submissions.ts uses for POST /submissions — only
  // an actively enrolled student may record progress against this
  // assignment's course.
  if (!(await takesCourse(assignment.course_id, studentId))) {
    res.status(403).json({ error: "You are not enrolled in this course" });
    return;
  }

  // Waits for something else in the course: not handed out yet either.
  const lockError = await lockedItemError(assignment.course_id, studentId, { type: "assignment", id: assignmentId });
  if (lockError) {
    res.status(403).json({ error: lockError, code: "locked" });
    return;
  }

  const { data: existingProgress } = await supabaseAdmin
    .from("video_watch_progress")
    .select("completed, max_watched_seconds, duration_seconds, updated_at")
    .eq("assignment_id", assignmentId)
    .eq("student_id", studentId)
    .maybeSingle();

  const wasCompleted = existingProgress?.completed === true;

  // The client reports its own position, so without limits a student could
  // POST { watchedSeconds: duration } once and be marked complete. Two
  // server-side limits make the record reflect real playback time:
  //  1. Duration comes from the assignment when the teacher saved one.
  //     Otherwise it is fixed by the first report; later reports can't
  //     shrink the video to make a small position count as "complete".
  //  2. The recorded position can only advance about as fast as real time
  //     passes between reports (the player reports every ~12s while
  //     playing). Each report may add at most the wall-clock time since the
  //     previous one x 1.25, plus a few seconds of slack, capped at 60s of
  //     elapsed time so a long pause can't be cashed in as one big jump. The
  //     slack grows with the time passed too: given whole to every report, a
  //     hundred reports in a second were ten minutes of video.
  // Values beyond the limit are clamped, not rejected: the player re-sends
  // its true position on the next report and catches up legitimately.
  const prevMax = Number(existingProgress?.max_watched_seconds ?? 0) || 0;
  const lockedDuration = Number(existingProgress?.duration_seconds ?? 0);
  const effectiveDuration = assignmentDuration ?? (lockedDuration > 0 ? lockedDuration : durationSeconds);
  const lastReportAt = existingProgress?.updated_at ? Date.parse(existingProgress.updated_at as string) : NaN;
  const elapsedSinceLast = Number.isFinite(lastReportAt)
    ? Math.min(Math.max(0, (Date.now() - lastReportAt) / 1000), 60)
    : 0;
  const maxAllowed = existingProgress
    ? prevMax + elapsedSinceLast * 1.25 + 5 * Math.min(1, elapsedSinceLast / 12)
    : 15; // first report: playback has only just started
  const acceptedWatchedSeconds = Math.min(watchedSeconds, maxAllowed, effectiveDuration);

  // High-water mark only: a client re-reporting a lower value (e.g. after
  // seeking back) must never reduce what the server has already recorded.
  // This is the actual anti-cheat property — the server doesn't trust
  // "current position," only the furthest point ever reached. The GREATEST
  // computation happens atomically inside upsert_video_watch_progress
  // (see video-watch-progress-atomic-upsert.sql) so concurrent requests for
  // the same student/assignment (e.g. two tabs) can't race each other and
  // silently lower the recorded max.
  const { data: savedRaw, error: upsertError } = await supabaseAdmin
    .rpc("upsert_video_watch_progress", {
      p_assignment_id: assignmentId,
      p_student_id: studentId,
      p_watched_seconds: acceptedWatchedSeconds,
      p_duration_seconds: effectiveDuration,
      p_completion_threshold_percent: VIDEO_COMPLETION_THRESHOLD_PERCENT,
    })
    .single();

  if (upsertError || !savedRaw) {
    res.status(500).json({ error: upsertError?.message ?? "Failed to save watch progress" });
    return;
  }

  const saved = savedRaw as {
    max_watched_seconds: number;
    duration_seconds: number;
    watched_percent: number;
    completed: boolean;
    updated_at: string;
  };
  const completed = saved.completed === true;

  // Auto-grade on the transition into "completed," only for assignments
  // that require a full watch, and only when there's already an ungraded
  // submission to grade — submission creation itself is a separate,
  // unchanged flow.
  if (completed && !wasCompleted && assignment.require_full_watch === true) {
    const { data: submission } = await supabaseAdmin
      .from("submissions")
      .select("id, status")
      .eq("assignment_id", assignmentId)
      .eq("student_id", studentId)
      .maybeSingle();

    if (submission && submission.status !== "graded") {
      // Full credit for completing a required-watch video. Assignments
      // created without an explicit points value still default to 100 so
      // completion always grades instead of silently never grading.
      const fullCreditPoints =
        typeof assignment.points_possible === "number" ? assignment.points_possible : 100;
      await gradeSubmission({
        submissionId: submission.id as string,
        grade: fullCreditPoints,
        gradedBy: undefined,
      });
    }
  }

  res.json({
    assignmentId,
    studentId,
    maxWatchedSeconds: saved.max_watched_seconds,
    durationSeconds: saved.duration_seconds,
    watchedPercent: saved.watched_percent,
    completed: saved.completed,
    updatedAt: saved.updated_at,
  });
});

// Update assignment (PATCH - legacy — accepts the same mixed-casing body as
// the create route above, and enforces the same ownership rule PUT does)
router.patch("/assignments/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const { data: existing, error: fetchError } = await supabaseAdmin
    .from("assignments")
    .select("*, courses(teacher_id)")
    .eq("id", id)
    .single();

  if (fetchError || !existing) {
    res.status(404).json({ error: "Assignment not found" });
    return;
  }

  const access = await assertCanManageAssignmentCourse(existing.course_id as string, req.userId, req.userRole, req.schoolId);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }

  const result = await updateAssignmentRow(id, existing, req.body ?? {}, { userId: req.userId });
  if ("error" in result) {
    res.status(result.status).json({ error: result.error, ...(result.code ? { code: result.code } : {}) });
    return;
  }
  res.json(result.assignment);
});

/**
 * Puts the video length into an update. A new length is saved as sent; when
 * the video URL changes without one, the old length no longer describes the
 * video, so it is cleared (watch-progress then falls back to locking the
 * first length the student's player reports, as before).
 */
function applyVideoDuration(
  updates: Record<string, unknown>,
  existing: Record<string, unknown>,
  newVideoUrl: unknown,
  duration: number | null | undefined
) {
  if (duration !== undefined) {
    updates.video_duration_seconds = duration;
    return;
  }
  const urlChanged = newVideoUrl !== undefined && (newVideoUrl ?? null) !== (existing.video_url ?? null);
  if (urlChanged && existing.video_duration_seconds != null) updates.video_duration_seconds = null;
}

function enrichAssignmentFields(a: Record<string, unknown>, courseTitle: string | null) {
  return {
    id: a.id,
    courseId: a.course_id,
    title: a.title,
    description: a.description,
    instructions: a.instructions,
    fileUrl: a.file_url,
    dueDate: a.due_date,
    // Start date: null = open as soon as it is published.
    availableFrom: (a.available_from as string | null | undefined) ?? null,
    pointsPossible: a.points_possible,
    isPublished: a.is_published,
    courseTitle,
    assignmentType: (a.assignment_type as string) ?? "standard",
    videoUrl: (a.video_url as string | null) ?? null,
    requireFullWatch: (a.require_full_watch as boolean) ?? false,
    videoDurationSeconds: a.video_duration_seconds != null ? Number(a.video_duration_seconds) : null,
    rubric: (a.rubric as RubricCriterion[] | null) ?? null,
    ...latePolicyFields(a),
  };
}

async function enrichAssignment(a: Record<string, unknown>) {
  let courseTitle: string | null = null;

  if (a.course_id) {
    const { data: course } = await supabaseAdmin
      .from("courses")
      .select("title")
      .eq("id", a.course_id as string)
      .single();
    if (course) courseTitle = course.title;
  }

  return enrichAssignmentFields(a, courseTitle);
}

async function enrichAssignments(rows: Record<string, unknown>[]) {
  if (rows.length === 0) return [];

  const courseIds = Array.from(
    new Set(rows.filter((a) => a.course_id).map((a) => a.course_id as string))
  );

  const { data: courses } = courseIds.length
    ? await supabaseAdmin.from("courses").select("id, title").in("id", courseIds)
    : { data: [] as { id: string; title: string | null }[] };

  const titleById = new Map((courses ?? []).map((c) => [c.id, c.title]));

  return rows.map((a) =>
    enrichAssignmentFields(a, a.course_id ? titleById.get(a.course_id as string) ?? null : null)
  );
}

export default router;
