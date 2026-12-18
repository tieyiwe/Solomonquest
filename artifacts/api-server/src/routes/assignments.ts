import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { checkNewVideoLink } from "../lib/videoLinks";
import { logPlatformAction } from "../lib/auditLog";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { gradeSubmission } from "../lib/gradingEngine";
import {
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
} from "../lib/availability";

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

/** Validates a rubric shape from request input; returns null (valid, possibly empty) or an error string. */
function validateRubric(input: unknown): { rubric: RubricCriterion[] | null; error: string | null } {
  if (input === undefined || input === null) return { rubric: null, error: null };
  if (!Array.isArray(input)) return { rubric: null, error: "rubric must be an array of criteria" };
  if (input.length === 0) return { rubric: null, error: null };

  const seenIds = new Set<string>();
  const rubric: RubricCriterion[] = [];
  for (const raw of input) {
    const c = raw as Record<string, unknown>;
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
  role: string | undefined
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const { data: course } = await supabaseAdmin
    .from("courses")
    .select("teacher_id, school_id")
    .eq("id", courseId)
    .single();

  if (!course) return { ok: false, status: 404, error: "Course not found" };
  if (role === "super_admin") return { ok: true };
  if (role === "admin") {
    const { data: caller } = await supabaseAdmin
      .from("profiles")
      .select("school_id")
      .eq("id", userId ?? "")
      .single();
    return caller?.school_id === course.school_id
      ? { ok: true }
      : { ok: false, status: 403, error: "Forbidden" };
  }
  return course.teacher_id === userId
    ? { ok: true }
    : { ok: false, status: 403, error: "You do not have permission to manage this assignment" };
}

/** Writes an assignment row; if the late-policy columns don't exist yet
 *  (late-work-and-alerts.sql not applied) retries without them, so creating
 *  and editing assignments keeps working before the migration is run. */
const LATE_POLICY_COLUMNS = ["allow_late_submissions", "late_penalty_per_day", "late_penalty_max", "late_cutoff_at"];
async function writeAssignment(
  op: (row: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }>,
  row: Record<string, unknown>
): Promise<{ data: any; error: { message: string } | null }> {
  let result = await op(row);
  // assignment-start-dates.sql not applied yet: save without the start-date
  // columns — but never drop a real start date silently (students would see
  // the assignment straight away), so that is refused instead.
  if (result.error && isMissingStartDateColumn(result.error.message)) {
    if (row.available_from) {
      return { data: null, error: { message: "Start dates need the assignment-start-dates.sql migration; ask your administrator to run it" } };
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
    row.points_possible = (row.rubric as RubricCriterion[]).reduce((sum, c) => sum + c.maxPoints, 0);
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
  studentId: string
): Promise<(T & Record<string, unknown>)[]> {
  const ids = items.map((a) => a.id as string);
  if (ids.length === 0) return items as (T & Record<string, unknown>)[];
  const [extensions, subsRes] = await Promise.all([
    getStudentExtensions(studentId, ids),
    supabaseAdmin.from("submissions").select("*").eq("student_id", studentId).in("assignment_id", ids),
  ]);
  const subByAssignment = new Map((subsRes.data ?? []).map((s) => [s.assignment_id as string, s as Record<string, unknown>]));
  return items.map((a) => {
    const ext = extensions.get(a.id as string) ?? null;
    const sub = subByAssignment.get(a.id as string);
    const handedIn = !!sub && (sub.status === "submitted" || sub.status === "graded");
    // Before its start date a student sees the title and dates only.
    const shown = isNotOpenYet({ available_from: (a as Record<string, unknown>).availableFrom })
      ? lockAssignmentView(a as Record<string, unknown>)
      : { ...a, notOpenYet: false, opensAt: null };
    return {
      ...(shown as T),
      dueDate: effectiveDueDate(a.dueDate as string | null, ext),
      originalDueDate: a.dueDate ?? null,
      extendedDueDate: ext?.extendedDueAt ?? null,
      penaltyWaived: ext?.waivePenalty ?? false,
      hasSubmitted: handedIn,
      submissionStatus: handedIn ? sub!.status : null,
      grade: sub?.grade ?? null,
      // The student's own feedback: it was saved by the teacher and
      // emailed about, but no student screen could ever show it.
      feedback: sub?.status === "graded" ? (sub.feedback as string | null) ?? null : null,
      rubricScores: sub?.status === "graded" ? sub.rubric_scores ?? null : null,
      gradedAt: sub?.graded_at ?? null,
      submittedAt: handedIn ? sub!.submitted_at ?? null : null,
      ...(sub
        ? submissionLateFields(sub)
        : { submittedLate: false, minutesLate: 0, daysLate: 0, rawGrade: null, latePenaltyPercent: 0 }),
    };
  });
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

  // Get enrolled courses
  const { data: enrollments } = await supabaseAdmin
    .from("course_enrollments")
    .select("course_id")
    .eq("student_id", userId ?? "")
    .eq("status", "active");

  const courseIds = (enrollments ?? []).map((e: Record<string, unknown>) => e.course_id as string);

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

  const view = await withStudentView(await enrichAssignments(pending), userId ?? "");
  // Re-sort by the effective (possibly extended) due date.
  view.sort((a, b) => {
    if (!a.dueDate) return 1;
    if (!b.dueDate) return -1;
    return new Date(a.dueDate as string).getTime() - new Date(b.dueDate as string).getTime();
  });
  res.json(view);
});

// GET /assignments?course_id=X — list assignments for a course with submission info
router.get("/assignments", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const courseId = Array.isArray(req.query.course_id)
    ? (req.query.course_id[0] as string)
    : (req.query.course_id as string | undefined);

  if (!courseId) {
    res.status(400).json({ error: "course_id query param is required" });
    return;
  }

  // Security: this previously had no tenant check at all — any
  // authenticated user could pass any other school's course_id and read
  // its (published) assignment list, since only role determined whether
  // drafts were included, never whether the course belonged to the
  // caller's school.
  const { data: courseForAccess } = await supabaseAdmin
    .from("courses")
    .select("school_id, teacher_id, title")
    .eq("id", courseId)
    .maybeSingle();

  const view = courseForAccess ? await courseViewAccess(req, courseForAccess, courseId) : { ok: false as const };
  if (!courseForAccess || !view.ok) {
    res.status(404).json({ error: "Course not found" });
    return;
  }

  let query = supabaseAdmin
    .from("assignments")
    .select("*")
    .eq("course_id", courseId);

  // Students only see published assignments; the course's teacher and
  // admins see drafts too.
  if (!view.includeDrafts) {
    query = query.eq("is_published", true);
  }

  const { data: assignments, error } = await query.order("due_date", { ascending: true });

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  const userId = req.userId;
  const assignmentIds = (assignments ?? []).map((a) => a.id as string);

  // These used to run per-assignment (submission count + "did I submit"
  // check + a course-title lookup that's identical for every row here,
  // since the whole list is already scoped to one course_id) — a course
  // with 20 assignments meant 60+ extra round-trips to render one page.
  // Batched into 3 queries total regardless of list size.
  const [submissionCountRows, mySubmissionRows] = await Promise.all([
    assignmentIds.length > 0
      ? supabaseAdmin.from("submissions").select("assignment_id").in("assignment_id", assignmentIds)
      : Promise.resolve({ data: [] as { assignment_id: string }[] }),
    userId && assignmentIds.length > 0
      ? supabaseAdmin
          .from("submissions")
          .select("assignment_id")
          .in("assignment_id", assignmentIds)
          .eq("student_id", userId)
      : Promise.resolve({ data: [] as { assignment_id: string }[] }),
  ]);

  const submissionCounts = new Map<string, number>();
  for (const row of submissionCountRows.data ?? []) {
    const id = row.assignment_id as string;
    submissionCounts.set(id, (submissionCounts.get(id) ?? 0) + 1);
  }
  const submittedSet = new Set((mySubmissionRows.data ?? []).map((row) => row.assignment_id as string));
  const courseTitle = courseForAccess.title ?? null;

  const enriched = (assignments ?? []).map((a: Record<string, unknown>) => ({
    ...enrichAssignmentFields(a, courseTitle),
    submissionCount: submissionCounts.get(a.id as string) ?? 0,
    hasSubmitted: submittedSet.has(a.id as string),
  }));

  res.json(isStudentViewer(req.userRole) && userId ? await withStudentView(enriched, userId) : enriched);
});

// POST /assignments — create assignment (teacher/admin)
router.post("/assignments", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const role = req.userRole;
  if (!isTeacherOrAdmin(role)) {
    res.status(403).json({ error: "Only teachers and admins can create assignments" });
    return;
  }

  const course_id = (req.body ?? {}).course_id;
  if (!course_id || typeof course_id !== "string") {
    res.status(400).json({ error: "course_id is required" });
    return;
  }
  const input = parseAssignmentInput(req.body ?? {}, "create");
  if (input.error) {
    res.status(400).json({ error: input.error });
    return;
  }
  const badVideo = checkNewVideoLink(input.row.video_url, null);
  if (badVideo) {
    res.status(400).json(badVideo);
    return;
  }

  // Security: this was the only write route in this file that never
  // checked the course actually belonged to the caller (every other
  // create/update/delete route calls assertCanManageAssignmentCourse) — a
  // teacher or admin in any school could create (and immediately publish,
  // triggering a student notification blast) an assignment against any
  // other school's course_id.
  const access = await assertCanManageAssignmentCourse(course_id, req.userId, role);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }

  const created = await createAssignmentRow(course_id, input.row, req.body ?? {});
  if ("error" in created) {
    res.status(created.status).json({ error: created.error, ...(created.code ? { code: created.code } : {}) });
    return;
  }
  res.status(201).json(created.assignment);
});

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

  const { data: assignment, error } = await writeAssignment((r) => supabaseAdmin
    .from("assignments")
    .insert(r)
    .select()
    .single(), {
      ...row,
      course_id: courseId,
      ...(duration.value !== undefined ? { video_duration_seconds: duration.value } : {}),
    });

  if (error || !assignment) return { status: 400, error: error?.message ?? "Failed to create assignment" };

  // Students hear about it once it is published AND open: now, or from the
  // scheduled job when its start date passes.
  await announceIfOpen("assignment", assignment, { justPublished: assignment.is_published === true });
  return { assignment: await enrichAssignment(assignment) };
}

// PUT /assignments/:id — update assignment (teacher who owns course / admin)
router.put("/assignments/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const role = req.userRole;
  const userId = req.userId;

  // Fetch existing assignment
  const { data: existing, error: fetchError } = await supabaseAdmin
    .from("assignments")
    .select("*, courses(teacher_id)")
    .eq("id", id)
    .single();

  if (fetchError || !existing) {
    res.status(404).json({ error: "Assignment not found" });
    return;
  }

  const access = await assertCanManageAssignmentCourse(existing.course_id as string, userId, role);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }

  const result = await updateAssignmentRow(id, existing, req.body ?? {});
  if ("error" in result) {
    res.status(result.status).json({ error: result.error, ...(result.code ? { code: result.code } : {}) });
    return;
  }
  res.json(result.assignment);
});

/** Shared by PUT and PATCH /assignments/:id. */
async function updateAssignmentRow(
  id: string,
  existing: Record<string, unknown>,
  body: Record<string, unknown>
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
  if (Object.keys(updates).length === 0) return { assignment: await enrichAssignment(existing) };

  const wasPublished = existing.is_published === true;
  resetOpenNoticeIfNeeded(updates, existing);

  const { data, error } = await writeAssignment((row) => supabaseAdmin
    .from("assignments")
    .update(row)
    .eq("id", id)
    .select()
    .single(), updates);

  if (error || !data) return { status: 400, error: error?.message ?? "Failed to update assignment" };

  await announceIfOpen("assignment", data, { justPublished: data.is_published === true && !wasPublished });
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

  const access = await assertCanManageAssignmentCourse(existing.course_id as string, userId, role);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }

  // submissions.assignment_id has no ON DELETE CASCADE, so deleting an
  // assignment anyone had handed in failed with a foreign-key error (a 500)
  // even though the confirm dialog promises to remove its submissions. Their
  // transcript rows (keyed by submission, not cascaded) go with them.
  const { data: subs } = await supabaseAdmin.from("submissions").select("id").eq("assignment_id", id);
  const subIds = (subs ?? []).map((r) => r.id as string);
  for (let i = 0; i < subIds.length; i += 200) {
    const part = subIds.slice(i, i + 200);
    const { error: tErr } = await supabaseAdmin.from("transcripts").delete().in("submission_id", part);
    if (tErr) {
      res.status(500).json({ error: tErr.message });
      return;
    }
  }
  if (subIds.length > 0) {
    const { error: sErr } = await supabaseAdmin.from("submissions").delete().eq("assignment_id", id);
    if (sErr) {
      res.status(500).json({ error: sErr.message });
      return;
    }
  }

  const { error } = await supabaseAdmin.from("assignments").delete().eq("id", id);

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  // Admin > Audit log: deleting an assignment deletes its submissions and grades.
  void logPlatformAction({
    action: "assignment.deleted",
    performedBy: userId,
    targetType: "assignment",
    targetId: id,
    targetName: (existing.title as string | undefined) ?? undefined,
    metadata: { courseId: existing.course_id, submissionsDeleted: subIds.length },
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
  res.json(isStudentViewer(req.userRole) && req.userId ? await withStudentView(enriched, req.userId) : enriched);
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

    const access = await assertCanManageAssignmentCourse(courseId, req.userId, req.userRole);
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
  res.json(isStudentViewer(req.userRole) && req.userId ? (await withStudentView([one], req.userId))[0] : one);
});

interface WatchAssignmentRow {
  id: string;
  course_id: string;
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
  if (!assignment) {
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
  const { data: enrollment } = await supabaseAdmin
    .from("course_enrollments")
    .select("course_id")
    .eq("course_id", assignment.course_id as string)
    .eq("student_id", studentId)
    .eq("status", "active")
    .maybeSingle();

  if (!enrollment) {
    res.status(403).json({ error: "You are not enrolled in this course" });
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
  //     elapsed time so a long pause can't be cashed in as one big jump.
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
    ? prevMax + elapsedSinceLast * 1.25 + 5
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

  const access = await assertCanManageAssignmentCourse(existing.course_id as string, req.userId, req.userRole);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }

  const result = await updateAssignmentRow(id, existing, req.body ?? {});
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
