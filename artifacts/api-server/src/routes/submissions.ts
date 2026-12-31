import { learnerIdOf } from "../lib/assistContext";
import { noteFamilyMark, refuseOwnRecord } from "../lib/ownRecords";
import { STUDENT_LEFT, studentsNow, teacherOfFormerStudent } from "../lib/courseLeavers";
import { Router, type IRouter } from "express";
import { ATTACHMENT_MAX_BYTES, singleAttachment } from "../lib/uploadLimits";
import { must } from "../lib/must";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { courseHere } from "../lib/courseAccess";
import { gradeSubmission } from "../lib/gradingEngine";
import { scanFile } from "../lib/fileScan";
import { lockedItemError } from "../lib/courseProgress";
import { isNotOpenYet, notOpenRefusal } from "../lib/availability";
import {
  SUBMISSIONS_BUCKET,
  SIGNED_URL_TTL_SECONDS,
  ensurePrivateBucket,
  signPath,
  signPaths,
  storedPathIn,
} from "../lib/privateFiles";
import { sendSubmissionCopies } from "../lib/submissionCopies";
import {
  getExtension,
  submissionRefusal,
  hasLateColumns,
  effectiveDueDate,
  minutesLate,
  submissionLateFields,
  getExtensionsForAssignments,
} from "../lib/lateWork";

const router: IRouter = Router();

// 10 MB (was 25 MB): enforced here by multer, and as the bucket limit when
// this server creates the bucket.
const MAX_SUBMISSION_FILE_BYTES = ATTACHMENT_MAX_BYTES;

/** Lazily creates the (private) submission-files bucket, so no manual
 *  storage setup is needed. private-files.sql makes an existing one private. */
function ensureSubmissionsBucket(): Promise<void> {
  return ensurePrivateBucket(SUBMISSIONS_BUCKET, MAX_SUBMISSION_FILE_BYTES);
}

/** Where a submission's uploaded file must live: "<assignmentId>/<studentId>/". */
function submissionFilePrefix(s: { assignment_id?: unknown; student_id?: unknown }): string | null {
  if (typeof s.assignment_id !== "string" || typeof s.student_id !== "string") return null;
  return `${s.assignment_id}/${s.student_id}/`;
}

/** Object path of a submission row's file (stored path or an older public URL), validated to be that submission's own upload. */
function submissionFilePath(s: Record<string, unknown>): string | null {
  const prefix = submissionFilePrefix(s);
  if (!prefix) return null;
  return storedPathIn(s.file_url, SUBMISSIONS_BUCKET, prefix);
}

/**
 * Who may open a submission's file: the submitting student, the course's
 * teacher, admins of the course's school, a parent linked to the student,
 * and super admins.
 */
async function canViewSubmission(req: AuthenticatedRequest, sub: { student_id: string; assignment_id: string }): Promise<boolean> {
  const role = req.userRole;
  const userId = req.userId;
  if (!userId) return false;
  if (role === "super_admin") return true;
  // Only work of a course of the school the caller is working in (their own,
  // or their child's, of another school is opened from that school).
  const { data: a } = await supabaseAdmin.from("assignments").select("courses(school_id)").eq("id", sub.assignment_id).maybeSingle();
  const c = (a as { courses?: { school_id?: string | null } | { school_id?: string | null }[] | null } | null)?.courses;
  const courseSchool = Array.isArray(c) ? c[0]?.school_id : c?.school_id;
  if (!req.schoolId || courseSchool !== req.schoolId) return false;
  if (sub.student_id === userId) return true;

  if (role === "parent") {
    const { data } = await supabaseAdmin
      .from("parent_student_links")
      .select("id")
      .eq("parent_id", userId)
      .eq("student_id", sub.student_id)
      .maybeSingle();
    return !!data;
  }

  if (role === "teacher" || role === "admin") {
    const access = await assertAssignmentTeacherOrAdmin(req, sub.assignment_id);
    return access.ok && !(await teacherOfFormerStudent(role, access.courseId, sub.student_id));
  }
  return false;
}

/** The caller may hand in work for this assignment: a student, actively
 *  enrolled in its course, the assignment published, and not already graded. */
async function assertStudentCanSubmit(
  req: AuthenticatedRequest,
  assignmentId: string
): Promise<
  | { ok: true; lateFields: Record<string, unknown>; assignment: Record<string, unknown>; priorId: string | null }
  | { ok: false; status: number; error: string; code: string; opensAt?: string }
> {
  if (req.userRole !== "student") {
    return { ok: false, status: 403, error: "Only students can submit assignments", code: "not_student" };
  }

  // "*" so the late-policy columns come along once late-work-and-alerts.sql
  // is applied (and are simply absent before).
  const { data: assignment } = await supabaseAdmin
    .from("assignments")
    .select("*")
    .eq("id", assignmentId)
    .single();

  if (!assignment) return { ok: false, status: 404, error: "Assignment not found", code: "not_found" };
  // Being enrolled is a tie to the course wherever the student is working:
  // someone who studies in two schools could hand in the other school's
  // assignment from here (its teacher and admins were told, under this
  // school's name on the screen). Work is handed in from inside its school.
  if (!(await courseHere(assignment.course_id as string, req))) {
    return { ok: false, status: 404, error: "Assignment not found", code: "not_found" };
  }
  if (!assignment.is_published) return { ok: false, status: 403, error: "This assignment is not yet published", code: "not_published" };
  // Start date (assignment-start-dates.sql): nothing can be handed in before it.
  if (isNotOpenYet(assignment)) {
    const r = notOpenRefusal(assignment);
    return { ok: false, status: r.status, error: r.error, code: r.code, opensAt: r.opensAt };
  }

  // "Must watch the full video" used to be enforced only by the browser
  // hiding the submit form, so a direct API call could submit unwatched.
  // The server's watch record (rate-limited in POST /watch-progress) is the
  // source of truth.
  if (assignment.assignment_type === "video" && assignment.require_full_watch === true) {
    const { data: progress } = await supabaseAdmin
      .from("video_watch_progress")
      .select("completed")
      .eq("assignment_id", assignmentId)
      .eq("student_id", learnerIdOf(req.userId))
      .maybeSingle();
    if (progress?.completed !== true) {
      return { ok: false, status: 403, error: "Watch the full video before submitting this assignment", code: "watch_video" };
    }
  }

  const { data: enrollment } = await supabaseAdmin
    .from("course_enrollments")
    .select("course_id")
    .eq("course_id", assignment.course_id as string)
    .eq("student_id", learnerIdOf(req.userId))
    .eq("status", "active")
    .maybeSingle();

  if (!enrollment) return { ok: false, status: 403, error: "You are not enrolled in this course", code: "not_enrolled" };

  // Module prerequisites / sequential items (course-modules.sql).
  const lockError = await lockedItemError(assignment.course_id as string, req.userId ?? "", { type: "assignment", id: assignmentId });
  if (lockError) return { ok: false, status: 403, error: lockError, code: "locked" };

  // The upsert below overwrote content (and reset status to "submitted") on
  // an already-graded submission while keeping its grade, so a student
  // could swap in different work after seeing their mark and the grade
  // would silently attach to it.
  const prior = must(await supabaseAdmin
    .from("submissions")
    .select("id, grade, graded_at")
    .eq("assignment_id", assignmentId)
    .eq("student_id", learnerIdOf(req.userId))
    .maybeSingle());
  if (prior && (prior.grade != null || prior.graded_at)) {
    return { ok: false, status: 409, error: "This submission has already been graded and can no longer be changed", code: "already_graded" };
  }

  // Late-work rules: refuse after the (extension-adjusted) cutoff, or after
  // the due date when the assignment doesn't accept late work. Otherwise
  // record how late this hand-in is against the student's effective due date.
  let lateFields: Record<string, unknown> = {};
  if (hasLateColumns(assignment)) {
    const ext = await getExtension(assignmentId, req.userId ?? "");
    const refusal = submissionRefusal(assignment, ext);
    if (refusal) return { ok: false, status: 403, error: refusal, code: /cutoff|closed|deadline/i.test(refusal) ? "deadline_passed" : "late_not_accepted" };
    const mins = minutesLate(new Date(), effectiveDueDate(assignment.due_date as string | null, ext));
    lateFields = { submitted_late: mins > 0, minutes_late: mins };
  }

  return { ok: true, lateFields, assignment, priorId: (prior?.id as string | undefined) ?? null };
}

/** Verifies the caller may see/grade submissions for this assignment's course. */
async function assertAssignmentTeacherOrAdmin(
  req: AuthenticatedRequest,
  assignmentId: string
): Promise<{ ok: true; courseId: string } | { ok: false; status: number; error: string }> {
  if (req.userRole !== "admin" && req.userRole !== "super_admin" && req.userRole !== "teacher") {
    return { ok: false, status: 403, error: "Forbidden" };
  }

  const { data: assignment, error } = await supabaseAdmin
    .from("assignments")
    .select("id, course_id, courses(school_id, teacher_id)")
    .eq("id", assignmentId)
    .single();

  if (error || !assignment) {
    return { ok: false, status: 404, error: "Assignment not found" };
  }

  const course = (assignment as any).courses as { school_id: string; teacher_id: string } | null;

  if (req.userRole === "teacher" && course?.teacher_id !== req.userId) {
    return { ok: false, status: 403, error: "You do not teach this course" };
  }

  if (req.userRole !== "super_admin" && course?.school_id !== req.schoolId) {
    return { ok: false, status: 403, error: "Forbidden" };
  }

  return { ok: true, courseId: assignment.course_id as string };
}

// List submissions for an assignment
router.get("/assignments/:assignmentId/submissions", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const assignmentId = Array.isArray(req.params.assignmentId)
    ? req.params.assignmentId[0]
    : req.params.assignmentId;

  const access = await assertAssignmentTeacherOrAdmin(req, assignmentId);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }

  const { data, error } = await supabaseAdmin
    .from("submissions")
    .select("*")
    .eq("assignment_id", assignmentId);

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  // A teacher's list is about the students who take the course now (those who left: GET /gradebook/left).
  const now = await studentsNow(req.userRole, [access.courseId]);
  const submissions = await enrichSubmissions((data ?? []).filter((s) => now(access.courseId, s.student_id)));
  res.json(submissions);
});

// Submit assignment
router.post("/assignments/:assignmentId/submissions", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const assignmentId = Array.isArray(req.params.assignmentId)
    ? req.params.assignmentId[0]
    : req.params.assignmentId;

  // Security: this previously had NO check at all — any authenticated user
  // (any role, any school) could upsert a "submission" against any
  // assignment id, including ones in other schools or not yet published,
  // polluting gradebooks/analytics with fake rows. Only the enrolled
  // student themselves may submit, and only against a published
  // assignment they're actively enrolled in.
  const allowed = await assertStudentCanSubmit(req, assignmentId);
  if (!allowed.ok) {
    // `code` lets the page show the reason in the student's language.
    res.status(allowed.status).json({ error: allowed.error, code: allowed.code, ...(allowed.opensAt ? { opensAt: allowed.opensAt } : {}) });
    return;
  }

  const { content, fileUrl, filePath, fileName } = req.body as {
    content?: string;
    fileUrl?: string | null;
    filePath?: string | null;
    fileName?: string | null;
  };

  // Only accept files that the upload route below produced (our own
  // bucket, under this assignment + this student's folder), so a submission
  // can't point the teacher at an arbitrary link dressed up as an attached
  // file. Pasted links still go in `content`. The storage PATH is stored
  // (the bucket is private); `filePath` is what the upload route returns,
  // and `fileUrl` (the signed/older public URL) is still accepted from
  // older clients.
  const fileRef = filePath !== undefined ? filePath : fileUrl;
  let storedFilePath: string | null = null;
  if (typeof fileRef === "string" && fileRef) {
    storedFilePath = storedPathIn(fileRef, SUBMISSIONS_BUCKET, `${assignmentId}/${req.userId}/`);
    if (!storedFilePath) {
      res.status(400).json({ error: "The file must come from the submission upload endpoint" });
      return;
    }
  }

  // An empty hand-in (no text, no file) used to be accepted and showed up
  // as "submitted" in the gradebook. A video assignment is the exception:
  // watching it is the work.
  const hasText = typeof content === "string" && content.trim().length > 0;
  if (!hasText && !storedFilePath && allowed.assignment.assignment_type !== "video") {
    res.status(400).json({ error: "Write an answer or attach a file before submitting", code: "empty" });
    return;
  }
  if (typeof content === "string" && content.length > 100_000) {
    res.status(400).json({ error: "Your answer is too long (at most 100,000 characters)" });
    return;
  }

  const work = {
    content: content ?? null,
    // Only touch the file columns when the client sent a file, so plain
    // text/link submissions keep working even before submission-files.sql
    // has been applied.
    ...(fileRef !== undefined
      ? { file_url: storedFilePath, file_name: storedFilePath && typeof fileName === "string" ? fileName.slice(0, 255) : null }
      : {}),
    ...allowed.lateFields,
    status: "submitted",
    // The column default only fires on insert — a resubmission kept the
    // first attempt's timestamp, so late resubmits looked on time.
    submitted_at: new Date().toISOString(),
  };
  // Handing in again only replaces work that is still ungraded, in the same
  // write: the "already graded" check above runs earlier, so a grade saved in
  // between used to end up on work the teacher never saw (and the row went
  // back to "submitted" with the mark on it).
  const replaceUngraded = (id: string) =>
    supabaseAdmin.from("submissions").update(work).eq("id", id).is("grade", null).is("graded_at", null).select().maybeSingle();
  let { data, error } = allowed.priorId
    ? await replaceUngraded(allowed.priorId)
    : await supabaseAdmin.from("submissions").insert({ assignment_id: assignmentId, student_id: req.userId, ...work }).select().single();
  if (error?.code === "23505") {
    // Two first hand-ins at once: the other one made the row; replace it if still ungraded.
    const { data: existing } = await supabaseAdmin.from("submissions").select("id").eq("assignment_id", assignmentId).eq("student_id", learnerIdOf(req.userId)).maybeSingle();
    ({ data, error } = existing ? await replaceUngraded(existing.id as string) : { data: null, error });
  }

  if (error) {
    req.log?.error?.({ err: error.message }, "submission save failed");
    res.status(400).json({ error: "Your work could not be saved. Please try again." });
    return;
  }
  if (!data) {
    res.status(409).json({ error: "This submission has already been graded and can no longer be changed", code: "already_graded" });
    return;
  }

  // A required-watch video is graded full credit once the server has seen it
  // watched in full. watch-progress only did this when the video was
  // finished AFTER a submission existed, but the submit button only appears
  // once the video is finished, so in the normal flow it never graded.
  // The people the school chose hear about it (teacher, admins, staff): lib/submissionCopies.ts.
  void sendSubmissionCopies(data as Record<string, unknown>);

  const a = allowed.assignment;
  if (a.assignment_type === "video" && a.require_full_watch === true) {
    const graded = await gradeSubmission({
      submissionId: data.id as string,
      grade: typeof a.points_possible === "number" ? a.points_possible : 100,
      gradedBy: undefined,
    });
    if (graded.ok) {
      res.status(201).json(await enrichSubmission(graded.submission));
      return;
    }
  }

  res.status(201).json(await enrichSubmission(data));
});

// Upload a file for a submission. Goes through the API (not client-direct
// to storage) so it can be virus-scanned first, like chat attachments.
// Returns the stored path plus a short-lived signed URL for immediate
// display; the client then submits with { content, filePath, fileName }.
router.post(
  "/assignments/:assignmentId/submissions/upload",
  requireAuth,
  singleAttachment("file"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const assignmentId = Array.isArray(req.params.assignmentId)
      ? req.params.assignmentId[0]
      : req.params.assignmentId;

    const allowed = await assertStudentCanSubmit(req, assignmentId);
    if (!allowed.ok) {
      res.status(allowed.status).json({ error: allowed.error, code: allowed.code, ...(allowed.opensAt ? { opensAt: allowed.opensAt } : {}) });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: "No file uploaded" });
      return;
    }

    const scan = await scanFile(req.file.buffer, req.file.originalname);
    if (!scan.allowed) {
      res.status(422).json({ error: scan.reason ?? "This file could not be uploaded.", flagged: true });
      return;
    }

    await ensureSubmissionsBucket();

    const safeName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
    const path = `${assignmentId}/${req.userId}/${Date.now()}-${safeName}`;
    // Client-claimed mimetype: never serve active content
    // (HTML/SVG/XML/JS) inline from it.
    // Any "+xml" type (e.g. application/rss+xml) is rendered as a document
    // too, so it is caught along with the named ones; the type is the
    // client's claim, not the file's.
    const ACTIVE_CONTENT = /^(text\/html|application\/xhtml\+xml|image\/svg|text\/xml|application\/xml|text\/xsl|text\/javascript|application\/(x-)?javascript|application\/ecmascript|text\/ecmascript)|\+xml\b/i;
    const contentType = ACTIVE_CONTENT.test(req.file.mimetype) ? "application/octet-stream" : req.file.mimetype;

    const { error: uploadError } = await supabaseAdmin.storage
      .from(SUBMISSIONS_BUCKET)
      .upload(path, req.file.buffer, { contentType, upsert: false });
    if (uploadError) {
      res.status(500).json({ error: uploadError.message });
      return;
    }

    const signedUrl = await signPath(SUBMISSIONS_BUCKET, path);
    res.status(201).json({
      filePath: path,
      fileUrl: signedUrl,
      fileUrlExpiresIn: SIGNED_URL_TTL_SECONDS,
      fileName: req.file.originalname,
      fileSize: req.file.size,
      fileType: req.file.mimetype,
    });
  }
);

// Grade a submission
router.patch("/submissions/:id/grade", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { grade, rubricScores, feedback, seenGradedAt, eraseRubricScores } = req.body as {
    grade?: number;
    rubricScores?: Record<string, number>;
    feedback?: string;
    /** When the mark the page showed was given (null: none yet). */
    seenGradedAt?: string | null;
    /** The marker was asked, and plain points may erase the rubric's scores. */
    eraseRubricScores?: boolean;
  };

  if ((grade === undefined || grade === null) && !rubricScores) {
    res.status(400).json({ error: "grade (or rubricScores) is required" });
    return;
  }

  const { data: existing, error: fetchError } = await supabaseAdmin
    .from("submissions")
    .select("assignment_id, student_id")
    .eq("id", id)
    .single();

  if (fetchError || !existing) {
    res.status(404).json({ error: "Submission not found" });
    return;
  }

  const access = await assertAssignmentTeacherOrAdmin(req, existing.assignment_id as string);
  if (!access.ok) {
    res.status(access.status).json({ error: access.error });
    return;
  }

  if (await teacherOfFormerStudent(req.userRole, access.courseId, existing.student_id)) {
    res.status(409).json(STUDENT_LEFT);
    return;
  }
  if (await refuseOwnRecord(req, res, existing.student_id as string)) return;

  const result = await gradeSubmission({
    submissionId: id,
    grade,
    rubricScores,
    feedback,
    gradedBy: req.userId,
    seenGradedAt,
    eraseRubricScores: eraseRubricScores === true,
  });

  if (!result.ok) {
    const { ok: _ok, status, ...refusal } = result;
    res.status(status).json(refusal);
    return;
  }

  await noteFamilyMark(req, existing.student_id as string, "assignment", { assignmentId: existing.assignment_id, submissionId: id });
  res.json(await enrichSubmission(result.submission));
});

// GET /submissions/:id/file — a fresh short-lived signed URL for a
// submission's uploaded file, after checking the caller may see that
// submission. Resolved by submission id: the client never supplies a path.
router.get("/submissions/:id/file", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const { data: sub } = await supabaseAdmin
    .from("submissions")
    .select("id, assignment_id, student_id, file_url, file_name")
    .eq("id", id)
    .maybeSingle();

  // Same answer for "no such submission" and "not yours", so ids can't be probed.
  if (!sub || !(await canViewSubmission(req, sub as { student_id: string; assignment_id: string }))) {
    res.status(404).json({ error: "Submission not found" });
    return;
  }

  const path = submissionFilePath(sub as Record<string, unknown>);
  if (!path) {
    res.status(404).json({ error: "This submission has no attached file" });
    return;
  }

  const url = await signPath(SUBMISSIONS_BUCKET, path);
  if (!url) {
    res.status(502).json({ error: "Could not create a download link. Please try again." });
    return;
  }

  res.json({ url, fileName: sub.file_name ?? null, expiresIn: SIGNED_URL_TTL_SECONDS });
});

async function enrichSubmission(s: Record<string, unknown>) {
  let studentName: string | null = null;
  const filePath = submissionFilePath(s);
  const fileUrl = filePath ? await signPath(SUBMISSIONS_BUCKET, filePath) : null;

  if (s.student_id) {
    const { data: profile } = await supabaseAdmin
      .from("profiles")
      .select("first_name, last_name")
      .eq("id", s.student_id as string)
      .single();
    if (profile) {
      studentName = [profile.first_name, profile.last_name].filter(Boolean).join(" ") || null;
    }
  }

  return {
    id: s.id,
    assignmentId: s.assignment_id,
    studentId: s.student_id,
    content: s.content,
    grade: s.grade,
    rubricScores: s.rubric_scores ?? null,
    feedback: s.feedback ?? null,
    gradedAt: s.graded_at ?? null,
    submittedAt: s.submitted_at ?? null,
    // A fresh signed URL (the bucket is private); GET /submissions/:id/file
    // issues a new one once it has expired.
    fileUrl,
    fileName: s.file_name ?? null,
    hasFile: !!filePath,
    status: s.status,
    ...submissionLateFields(s),
    studentName,
  };
}

async function enrichSubmissions(rows: Record<string, unknown>[]) {
  if (rows.length === 0) return [];

  const studentIds = Array.from(
    new Set(rows.filter((s) => s.student_id).map((s) => s.student_id as string))
  );

  const { data: profiles } = studentIds.length
    ? await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", studentIds)
    : { data: [] as { id: string; first_name: string | null; last_name: string | null }[] };

  const nameById = new Map(
    (profiles ?? []).map((p) => [p.id, [p.first_name, p.last_name].filter(Boolean).join(" ") || null])
  );

  const assignmentIds = Array.from(new Set(rows.map((s) => s.assignment_id as string).filter(Boolean)));
  const pathById = new Map<unknown, string>();
  for (const s of rows) {
    const p = submissionFilePath(s);
    if (p) pathById.set(s.id, p);
  }
  const [extensions, signed] = await Promise.all([
    getExtensionsForAssignments(assignmentIds),
    signPaths(SUBMISSIONS_BUCKET, Array.from(pathById.values())),
  ]);

  return rows.map((s) => ({
    id: s.id,
    assignmentId: s.assignment_id,
    studentId: s.student_id,
    content: s.content,
    grade: s.grade,
    rubricScores: s.rubric_scores ?? null,
    feedback: s.feedback ?? null,
    gradedAt: s.graded_at ?? null,
    submittedAt: s.submitted_at ?? null,
    fileUrl: pathById.has(s.id) ? signed.get(pathById.get(s.id)!) ?? null : null,
    fileName: s.file_name ?? null,
    hasFile: pathById.has(s.id),
    status: s.status,
    ...submissionLateFields(s),
    extension: extensions.get(`${s.assignment_id}:${s.student_id}`) ?? null,
    studentName: s.student_id ? nameById.get(s.student_id as string) ?? null : null,
  }));
}

export default router;
