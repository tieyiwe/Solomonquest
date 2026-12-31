/**
 * Transcript share codes (transcript-shares.sql).
 *
 *   GET    /transcripts/shares[?studentId=]   live shares (student: own; admin: a student of their school)
 *   POST   /transcripts/shares                create one; the code is returned ONCE
 *   DELETE /transcripts/shares/:id            revoke
 *   POST   /transcripts/verify                PUBLIC, rate-limited (app.ts): { code } -> transcript
 *
 * The verify endpoint used to take a student's internal email + unique
 * student ID — both visible to every classmate — and returned the full
 * transcript including teacher feedback. It now takes only a share code the
 * student chose to hand out, and returns only what an issued transcript
 * shows: no feedback, no email, no submission data.
 */
import { Router, type IRouter, type Response } from "express";
import { hiddenIndex } from "../lib/deletedPrograms";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { computeCourseGrade, percentToLetterGrade } from "../lib/gradingEngine";
import { logger } from "../lib/logger";
import { schoolRoleOf, holdsNow, type SchoolRole } from "../lib/tenant";
import { loadArchivedCourseGrades } from "../lib/archivedGrades";
import { loadPriorGrades, priorGpaPoints, summarizeTranscript } from "../lib/priorGrades";
import { memberNumberOf } from "../lib/memberNumbers";
import {
  SHARE_LABEL_MAX,
  SHARE_MAX_ACTIVE,
  generateShareCode,
  hashShareCode,
  normalizeShareCode,
  shareLifetimeDays,
} from "../lib/transcriptShares";

const router: IRouter = Router();

const DAY_MS = 24 * 60 * 60 * 1000;
const NOT_FOUND = "This share code isn't valid. It may have been mistyped, or it has expired or been withdrawn.";

// adminScope: the school whose shares the caller sees and revokes. A school
// admin: their school's (not the student's own, or another school's). A
// student or staff member: the school they are working in. Someone who
// studies in two schools used to list, and could revoke, the other school's
// codes from here.
type Target = { ok: true; studentId: string; schoolId: string | null; adminScope?: string; former?: boolean } | { ok: false; status: number; error: string };

/**
 * Whose shares the caller may manage. Students (and staff, who also have a
 * transcript page) manage only their own; school admins those of students
 * in THEIR school (from the caller's profile, never the request); super
 * admins any student's. `former`: looking at and withdrawing what was made
 * while they were a student (a code goes on showing the record after they
 * leave, or become a teacher); making a new one is for students only.
 */
async function resolveTarget(req: AuthenticatedRequest, requestedStudentId: unknown, opts: { former?: boolean } = {}): Promise<Target> {
  const role = req.userRole;
  const userId = req.userId;
  if (!userId) return { ok: false, status: 401, error: "Unauthorized" };
  const requested = typeof requestedStudentId === "string" && requestedStudentId ? requestedStudentId : null;

  if (role === "student" || role === "staff") {
    if (requested && requested !== userId) return { ok: false, status: 403, error: "You can only share your own transcript" };
    return { ok: true, studentId: userId, schoolId: req.schoolId ?? null, adminScope: req.schoolId ?? undefined };
  }

  if (role === "admin" || role === "super_admin") {
    if (!requested) return { ok: false, status: 400, error: "studentId is required" };
    const { data: student } = await supabaseAdmin
      .from("profiles")
      .select("id, role, school_id")
      .eq("id", requested)
      .maybeSingle();
    if (!student) return { ok: false, status: 404, error: "Student not found" };
    if (role === "super_admin") {
      if (!opts.former && !(await holdsNow(student, "student"))) return { ok: false, status: 400, error: "Transcripts can only be shared for students" };
      return { ok: true, studentId: student.id as string, schoolId: (student.school_id as string | null) ?? null };
    }
    // A school admin: a student of THEIR school (who may be working in
    // another of their schools right now). The share covers this school's
    // records only, so it is tied to this school, not to wherever the
    // student is active. Another school's student answers like a missing one.
    let roleHere: SchoolRole | null;
    try {
      roleHere = await schoolRoleOf(student.id as string, req.schoolId, ["student"]);
    } catch {
      return { ok: false, status: 503, error: "Service temporarily unavailable. Please try again." };
    }
    // (adminScope keeps a former student's list to the codes made in this
    // school; an admin without one has no such list.)
    if (roleHere !== "student" && opts.former && req.schoolId) return { ok: true, studentId: student.id as string, schoolId: req.schoolId, adminScope: req.schoolId, former: true };
    if (!roleHere) return { ok: false, status: 404, error: "Student not found" };
    if (roleHere !== "student") return { ok: false, status: 400, error: "Transcripts can only be shared for students" };
    return { ok: true, studentId: student.id as string, schoolId: req.schoolId ?? null, adminScope: req.schoolId };
  }

  return { ok: false, status: 403, error: "Forbidden" };
}

function toShareJson(s: Record<string, unknown>) {
  return {
    id: s.id,
    studentId: s.student_id,
    label: s.label ?? null,
    createdAt: s.created_at ?? null,
    expiresAt: s.expires_at ?? null,
    revokedAt: s.revoked_at ?? null,
    viewCount: (s.view_count as number | null) ?? 0,
    lastViewedAt: s.last_viewed_at ?? null,
    createdBy: s.created_by ?? null,
  };
}

function isLive(s: Record<string, unknown>, now = Date.now()): boolean {
  if (s.revoked_at) return false;
  const exp = Date.parse(String(s.expires_at ?? ""));
  return Number.isFinite(exp) && exp > now;
}

function missingTable(res: Response, error: { message?: string; code?: string } | null): boolean {
  const msg = error?.message ?? "";
  if (error && (error.code === "42P01" || error.code === "PGRST205" || (/transcript_shares/.test(msg) && /does not exist|schema cache/i.test(msg)))) {
    res.status(503).json({ error: "Transcript sharing isn't set up yet (run transcript-shares.sql)" });
    return true;
  }
  return false;
}

// ─── GET /transcripts/shares ─────────────────────────────────────────────────
router.get("/transcripts/shares", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const target = await resolveTarget(req, req.query.studentId ?? req.query.student_id, { former: true });
  if (!target.ok) {
    res.status(target.status).json({ error: target.error });
    return;
  }

  let listQuery = supabaseAdmin
    .from("transcript_shares")
    .select("id, student_id, label, created_at, expires_at, revoked_at, view_count, last_viewed_at, created_by")
    .eq("student_id", target.studentId)
    .is("revoked_at", null);
  if (target.adminScope) listQuery = listQuery.eq("school_id", target.adminScope);
  const { data, error } = await listQuery.order("created_at", { ascending: false }).limit(100);

  if (error) {
    if (missingTable(res, error)) return;
    res.status(500).json({ error: "Failed to load transcript shares" });
    return;
  }

  const now = Date.now();
  const shares = (data ?? []).filter((s) => isLive(s, now)).map(toShareJson);
  // Nothing of this school's: they answer like someone who doesn't exist.
  if (target.former && shares.length === 0) {
    res.status(404).json({ error: "Student not found" });
    return;
  }
  res.json({ shares });
});

// ─── POST /transcripts/shares ────────────────────────────────────────────────
router.post("/transcripts/shares", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const body = (req.body ?? {}) as { studentId?: unknown; label?: unknown; expiresInDays?: unknown };
  const target = await resolveTarget(req, body.studentId);
  if (!target.ok) {
    res.status(target.status).json({ error: target.error });
    return;
  }

  const days = shareLifetimeDays(body.expiresInDays);
  if (days === null) {
    res.status(400).json({ error: "expiresInDays must be a whole number of days from 1 to 365" });
    return;
  }

  let label: string | null = null;
  if (body.label !== undefined && body.label !== null) {
    if (typeof body.label !== "string") {
      res.status(400).json({ error: "label must be text" });
      return;
    }
    label = body.label.replace(/\s+/g, " ").trim().slice(0, SHARE_LABEL_MAX) || null;
  }

  // Bound how many live codes a student can have out at once.
  const liveShares = () => {
    let existingQuery = supabaseAdmin
      .from("transcript_shares")
      .select("id, expires_at, revoked_at")
      .eq("student_id", target.studentId)
      .is("revoked_at", null);
    // Counted per school, like the list the person sees.
    if (target.adminScope) existingQuery = existingQuery.eq("school_id", target.adminScope);
    return existingQuery;
  };
  const tooMany = () => res.status(409).json({ error: `You already have ${SHARE_MAX_ACTIVE} active share codes. Revoke one before creating another.` });
  const { data: existing, error: existingError } = await liveShares();
  if (existingError) {
    if (missingTable(res, existingError)) return;
    res.status(500).json({ error: "Failed to create a share code" });
    return;
  }
  if ((existing ?? []).filter((s) => isLive(s)).length >= SHARE_MAX_ACTIVE) {
    tooMany();
    return;
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + days * DAY_MS).toISOString();

  // A collision on the unique code_hash is astronomically unlikely; retry anyway.
  for (let attempt = 0; attempt < 6; attempt++) {
    const code = generateShareCode();
    const { data, error } = await supabaseAdmin
      .from("transcript_shares")
      .insert({
        student_id: target.studentId,
        school_id: target.schoolId,
        code_hash: hashShareCode(normalizeShareCode(code)!),
        label,
        expires_at: expiresAt,
        created_by: req.userId,
        created_at: now.toISOString(),
      })
      .select("id, student_id, label, created_at, expires_at, revoked_at, view_count, last_viewed_at, created_by")
      .single();

    if (!error && data) {
      // Counted again now that it is in: requests at the same moment all
      // passed the check above. One over the limit takes itself back, then
      // looks once more after a moment of its own: when all of them did so at
      // once, the places that were free stayed empty and everyone was refused.
      const { data: after } = await liveShares();
      if ((after ?? []).filter((s) => isLive(s)).length > SHARE_MAX_ACTIVE) {
        const { error: backError } = await supabaseAdmin.from("transcript_shares").delete().eq("id", data.id as string);
        if (!backError) {
          await new Promise((r) => setTimeout(r, 50 + Math.random() * 400));
          const { data: again, error: againError } = await liveShares();
          if (!againError && (again ?? []).filter((s) => isLive(s)).length < SHARE_MAX_ACTIVE) continue;
        }
        tooMany();
        return;
      }
      // The only time the code itself is ever returned.
      res.status(201).json({ code, share: toShareJson(data) });
      return;
    }
    if (error?.code === "23505") continue;
    if (missingTable(res, error)) return;
    logger.error({ err: error }, "Failed to create transcript share");
    res.status(500).json({ error: "Failed to create a share code" });
    return;
  }
  res.status(503).json({ error: "Failed to create a share code" });
});

// ─── DELETE /transcripts/shares/:id ──────────────────────────────────────────
router.delete("/transcripts/shares/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const { data: share, error } = await supabaseAdmin
    .from("transcript_shares")
    .select("id, student_id, school_id, revoked_at")
    .eq("id", id)
    .maybeSingle();
  if (error && missingTable(res, error)) return;
  if (!share) {
    res.status(404).json({ error: "Share not found" });
    return;
  }

  // Same rules as creating: the student themselves, an admin of the
  // student's school, or a super admin. Anyone else sees "not found".
  const target = await resolveTarget(req, share.student_id, { former: true });
  if (!target.ok || target.studentId !== share.student_id || (target.adminScope && share.school_id !== target.adminScope)) {
    res.status(404).json({ error: "Share not found" });
    return;
  }

  if (!share.revoked_at) {
    const { error: updateError } = await supabaseAdmin
      .from("transcript_shares")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", share.id as string);
    if (updateError) {
      res.status(500).json({ error: "Failed to revoke the share code" });
      return;
    }
  }
  res.json({ success: true });
});

// ─── Public transcript built for a share ─────────────────────────────────────

/**
 * `scopeSchoolId` limits the transcript to one school's records: the school
 * the share was made in, whoever made it. It is issued under that school's
 * name and the student's number there, and holds what the student's own
 * transcript page shows in that school (GET /transcript/:id). A student's own
 * share used to add their other schools' courses and grades under this
 * school's name; an admin's could have read another school's grades. Only a
 * share with no school on record (made before shares carried one) by the
 * student themselves still covers everything.
 */
async function buildSharedTranscript(studentId: string, scopeSchoolId: string | null = null, recordSchoolId: string | null = null) {
  const inScope = (schoolId: unknown) => scopeSchoolId === null || schoolId === scopeSchoolId;
  // Any lookup that fails throws (the route answers "try again"): outside the
  // school this page is taken for the whole record.
  const must = <T extends { error: { message: string } | null }>(r: T): T => {
    if (r.error) throw new Error(r.error.message);
    return r;
  };
  const [{ data: profile }, { data: rows }, { data: enrolled }] = await Promise.all([
    supabaseAdmin
      .from("profiles")
      .select("id, first_name, last_name, school_id")
      .eq("id", studentId)
      .maybeSingle()
      .then(must),
    // Same course source as the student's own transcript page
    // (GET /transcript/:id): the transcripts table. Only course ids and
    // dates are read from it — never feedback.
    supabaseAdmin.from("transcripts").select("course_id, graded_at").eq("student_id", studentId).then(must),
    // ... and, like that page, the courses taken now: one graded only by
    // quizzes has no transcripts row and was missing here, with its grade
    // left out of the GPA (without any grade at all it is dropped below).
    supabaseAdmin.from("course_enrollments").select("course_id").eq("student_id", studentId).eq("status", "active").then(must),
  ]);
  if (!profile) return null;

  // The school the transcript is issued by: the one the share was made in
  // (not wherever the student is working right now), and the student's
  // number there (member-numbers.sql), never another school's.
  const schoolOfRecord = scopeSchoolId ?? recordSchoolId ?? (profile.school_id as string | null);
  const [{ data: school }, memberNumber] = await Promise.all([
    schoolOfRecord
      ? supabaseAdmin.from("schools").select("name").eq("id", schoolOfRecord).maybeSingle().then(must)
      : Promise.resolve({ data: null }),
    memberNumberOf(studentId, schoolOfRecord),
  ]);

  const lastGradedByCourse = new Map<string, string | null>();
  for (const r of (rows ?? []) as { course_id: string | null; graded_at: string | null }[]) {
    if (!r.course_id) continue;
    const prev = lastGradedByCourse.get(r.course_id) ?? null;
    if (!prev || (r.graded_at && r.graded_at > prev)) lastGradedByCourse.set(r.course_id, r.graded_at ?? prev);
  }
  const courseIds = Array.from(new Set([...lastGradedByCourse.keys(), ...(enrolled ?? []).map((e) => e.course_id as string).filter(Boolean)]));

  // "*" so an optional credits column is picked up if a school adds one.
  const { data: allCourseRows } = courseIds.length
    ? await supabaseAdmin.from("courses").select("*").in("id", courseIds).then(must)
    : { data: [] as Record<string, unknown>[] };
  // Not the courses of a program in Deleted programs: the school has taken
  // them down for everyone, and this page is read by people outside it.
  const hiddenCourses = (await hiddenIndex()).courseIds;
  const courseRows = ((allCourseRows ?? []) as Record<string, unknown>[]).filter((c) => inScope(c.school_id) && !hiddenCourses.has(c.id as string));

  const courses = (await Promise.all(
    ((courseRows ?? []) as Record<string, unknown>[]).map(async (c) => {
      // Outside the school: quiz scores the teacher holds back don't count yet.
      const breakdown = await computeCourseGrade(c.id as string, studentId, { heldQuizScores: "exclude" });
      const pct = breakdown.overallPercent;
      const credits = c.credits ?? c.credit_hours ?? null;
      return {
        title: (c.title as string | null) ?? "Course",
        code: (c.code as string | null) ?? null,
        term: (c.term as string | null) ?? null,
        termStartDate: (c.term_start_date as string | null) ?? null,
        termEndDate: (c.term_end_date as string | null) ?? null,
        credits: typeof credits === "number" ? credits : credits != null && !isNaN(Number(credits)) ? Number(credits) : null,
        finalPercent: pct,
        letterGrade: percentToLetterGrade(pct),
        /** Quizzes a teacher still has to mark: not in the percent. */
        quizzesWaiting: breakdown.quizzesWaiting,
        completedAt: lastGradedByCourse.get(c.id as string) ?? null,
        archived: false,
        programName: null as string | null,
        priorRecord: false,
        sourceInstitution: null as string | null,
        note: null as string | null,
        completed: true,
        gpaPoints: undefined as number | null | undefined,
        quizOnly: !lastGradedByCourse.has(c.id as string),
      };
    })
  ))
    .filter((c) => !c.quizOnly || c.finalPercent !== null || c.quizzesWaiting > 0)
    .map(({ quizOnly: _q, ...c }) => c);
  // Permanently deleted courses keep the grade saved at that moment.
  for (const a of await loadArchivedCourseGrades(studentId, { schoolId: scopeSchoolId, excludeCourseIds: (allCourseRows ?? []).map((c) => c.id as string) })) {
    courses.push({
      title: a.title,
      code: a.code,
      term: a.term,
      termStartDate: a.termStartDate,
      termEndDate: a.termEndDate,
      credits: a.credits,
      finalPercent: a.finalPercent,
      letterGrade: a.letterGrade ?? percentToLetterGrade(a.finalPercent),
      completedAt: a.lastGradedAt ?? a.archivedAt,
      quizzesWaiting: 0,
      archived: true,
      programName: a.programName,
      priorRecord: false,
      sourceInstitution: null,
      note: null,
      completed: true,
      gpaPoints: undefined,
    });
  }
  courses.sort((a, b) =>
    String(a.termStartDate ?? a.completedAt ?? "").localeCompare(String(b.termStartDate ?? b.completedAt ?? "")) ||
    a.title.localeCompare(b.title)
  );
  // Grades from before the school used SolomonQuest (prior-grades.sql):
  // first, oldest term first (loadPriorGrades' order).
  const prior: typeof courses = [];
  for (const p of await loadPriorGrades(studentId, { schoolId: scopeSchoolId })) {
    prior.push({
      title: p.title,
      code: p.code,
      term: p.schoolYear ? `${p.term} (${p.schoolYear})` : p.term,
      termStartDate: p.termStartDate,
      termEndDate: null,
      credits: p.credits,
      finalPercent: p.finalPercent,
      letterGrade: p.letterGrade ?? percentToLetterGrade(p.finalPercent),
      completedAt: null,
      quizzesWaiting: 0,
      archived: false,
      programName: null,
      priorRecord: true,
      sourceInstitution: p.sourceInstitution,
      note: p.note,
      completed: p.completed,
      gpaPoints: priorGpaPoints(p),
    });
  }
  courses.unshift(...prior);
  const { overallPercent, gpa, creditsEarned } = summarizeTranscript(
    courses.map((c) => ({ courseAverage: c.finalPercent, gpaPoints: c.gpaPoints, credits: c.credits, priorRecord: c.priorRecord, completed: c.completed }))
  );

  return {
    student: {
      name: [profile.first_name, profile.last_name].filter(Boolean).join(" ") || "Student",
      studentId: memberNumber,
    },
    school: { name: (school?.name as string | null) ?? null },
    courses: courses.map(({ gpaPoints, ...c }) => (gpaPoints === undefined ? c : { ...c, gpaPoints })),
    overallPercent,
    gpa,
    creditsEarned,
    issuedAt: new Date().toISOString(),
  };
}

// ─── POST /transcripts/verify (public) ───────────────────────────────────────
router.post("/transcripts/verify", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  const body = (req.body ?? {}) as { code?: unknown; internal_email?: unknown; unique_student_id?: unknown };

  if (body.code === undefined || body.code === null || body.code === "") {
    if (body.internal_email !== undefined || body.unique_student_id !== undefined) {
      res.status(400).json({
        error: "Transcripts can no longer be looked up by email and student ID. Ask the student for a transcript share code.",
        reason: "share_code_required",
      });
      return;
    }
    res.status(400).json({ error: "code is required" });
    return;
  }

  const normalized = normalizeShareCode(body.code);
  if (!normalized) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }

  const { data: share, error } = await supabaseAdmin
    .from("transcript_shares")
    .select("id, student_id, school_id, created_by, label, expires_at, revoked_at, view_count")
    .eq("code_hash", hashShareCode(normalized))
    .maybeSingle();

  if (error) {
    logger.error({ err: error }, "transcript share lookup failed");
    res.status(503).json({ error: "Transcript verification is unavailable right now. Try again shortly." });
    return;
  }
  // Unknown, expired and revoked codes all get the same answer.
  if (!share || !isLive(share)) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }

  // The school the share was made in, whoever made it. No school on record:
  // the student's own share covers what it always did; anyone else's nothing
  // (a school id that matches nothing).
  const ownShare = !!share.created_by && share.created_by === share.student_id;
  const shareSchool = (share.school_id as string | null) ?? null;
  let transcript: Awaited<ReturnType<typeof buildSharedTranscript>>;
  try {
    transcript = await buildSharedTranscript(
      share.student_id as string,
      shareSchool ?? (ownShare ? null : "00000000-0000-0000-0000-000000000000"),
      shareSchool
    );
  } catch (err) {
    logger.error({ err: (err as Error).message }, "shared transcript could not be built");
    res.status(503).json({ error: "Transcript verification is unavailable right now. Try again shortly." });
    return;
  }
  if (!transcript) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }

  const { error: viewError } = await supabaseAdmin
    .from("transcript_shares")
    .update({ view_count: ((share.view_count as number | null) ?? 0) + 1, last_viewed_at: new Date().toISOString() })
    .eq("id", share.id as string);
  if (viewError) logger.warn({ err: viewError }, "Failed to record transcript share view");

  res.json({
    ...transcript,
    share: { label: share.label ?? null, expiresAt: share.expires_at },
  });
});

export default router;
