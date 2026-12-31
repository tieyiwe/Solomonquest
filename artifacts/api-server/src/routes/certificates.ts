import { learnerIdOf } from "../lib/assistContext";
import { noteFamilyMark, refuseOwnRecord } from "../lib/ownRecords";
import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { schoolRolesOf } from "../lib/tenant";
import { computeCourseGrade, computeCourseGrades } from "../lib/gradingEngine";
import {
  awaitingQuizMarks,
  canIssue,
  getCertificateSettings,
  issueCertificate,
  mapCertificate,
  mapOwnCertificate,
  normalizeSignatories,
  DEFAULT_ACCENT,
  pendingCertificatesCache,
  invalidatePendingCertificates,
} from "../lib/certificates";
import { getCourseProgressForStudents, type CourseProgress } from "../lib/courseProgress";
import { must } from "../lib/must";
import { fetchAllIn } from "../lib/studentProgress";

const router: IRouter = Router();

const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] ?? "" : v ?? "");

/** The school an admin acts on: their own; super_admin may pass ?schoolId=. */
function adminSchoolId(req: AuthenticatedRequest): string | null {
  if (req.userRole === "admin") return req.schoolId ?? null;
  if (req.userRole === "super_admin") {
    const q = typeof req.query.schoolId === "string" ? req.query.schoolId : "";
    const b = typeof req.body?.schoolId === "string" ? req.body.schoolId : "";
    return q || b || req.schoolId || null;
  }
  return null;
}

function requireAdmin(req: AuthenticatedRequest, res: Response): string | null {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Admin access required" });
    return null;
  }
  const schoolId = adminSchoolId(req);
  if (!schoolId) {
    res.status(400).json({ error: "No school associated with this account" });
    return null;
  }
  return schoolId;
}

const isHttpsUrl = (v: unknown): v is string => typeof v === "string" && /^https:\/\/[^\s"'<>]+$/.test(v) && v.length <= 1000;

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

router.get("/certificates/settings", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireAdmin(req, res);
  if (!schoolId) return;
  try {
    const [settings, schoolRes] = await Promise.all([
      getCertificateSettings(schoolId),
      supabaseAdmin.from("schools").select("name, logo_url, primary_color, secondary_color").eq("id", schoolId).maybeSingle(),
    ]);
    res.json({
      ...settings,
      school: {
        name: (schoolRes.data?.name as string | null) ?? "",
        logoUrl: (schoolRes.data?.logo_url as string | null) ?? null,
        primaryColor: (schoolRes.data?.primary_color as string | null) ?? null,
        secondaryColor: (schoolRes.data?.secondary_color as string | null) ?? null,
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Failed to load certificate settings" });
  }
});

router.put("/certificates/settings", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireAdmin(req, res);
  if (!schoolId) return;

  const b = (req.body ?? {}) as Record<string, unknown>;
  const title = String(b.title ?? "").trim();
  const bodyTemplate = String(b.bodyTemplate ?? "").trim();
  const accentColor = String(b.accentColor ?? DEFAULT_ACCENT).trim();
  // An emptied box is not 0 ("everybody passes"): Number("") and Number(null) are.
  const passPercent = String(b.passPercent ?? "").trim() === "" ? NaN : Number(b.passPercent);
  const issueMode = b.issueMode === "auto" ? "auto" : b.issueMode === "approval" ? "approval" : null;

  if (!title || title.length > 120) { res.status(400).json({ error: "Title is required (max 120 characters)" }); return; }
  if (!bodyTemplate || bodyTemplate.length > 1000) { res.status(400).json({ error: "Certificate wording is required (max 1000 characters)" }); return; }
  if (!/^#[0-9a-fA-F]{6}$/.test(accentColor)) { res.status(400).json({ error: "Accent colour must be a hex colour like #c9a054" }); return; }
  if (!Number.isFinite(passPercent) || passPercent < 0 || passPercent > 100) { res.status(400).json({ error: "Pass mark must be between 0 and 100" }); return; }
  if (!issueMode) { res.status(400).json({ error: "issueMode must be 'approval' or 'auto'" }); return; }
  if (b.logoUrl != null && b.logoUrl !== "" && !isHttpsUrl(b.logoUrl)) { res.status(400).json({ error: "Logo must be an uploaded image URL" }); return; }

  if (Array.isArray(b.signatories) && b.signatories.length > 2) { res.status(400).json({ error: "At most two signatories" }); return; }
  const signatories = normalizeSignatories(b.signatories);
  for (const s of signatories) {
    if (s.signatureUrl && !isHttpsUrl(s.signatureUrl)) { res.status(400).json({ error: "Signature must be an uploaded image URL" }); return; }
  }

  try {
    const existing = must(await supabaseAdmin
      .from("certificate_settings")
      .select("configured_at")
      .eq("school_id", schoolId)
      .maybeSingle());
    const now = new Date().toISOString();
    const { error } = await supabaseAdmin.from("certificate_settings").upsert(
      {
        school_id: schoolId,
        enabled: b.enabled === true,
        logo_url: isHttpsUrl(b.logoUrl) ? b.logoUrl : null,
        title,
        body_template: bodyTemplate,
        signatories,
        accent_color: accentColor,
        issue_mode: issueMode,
        pass_percent: passPercent,
        teachers_can_issue: b.teachersCanIssue === true,
        configured_at: (existing?.configured_at as string | null) ?? now,
        updated_by: req.userId ?? null,
        updated_at: now,
      },
      { onConflict: "school_id" }
    );
    if (error) { res.status(500).json({ error: error.message }); return; }
    invalidatePendingCertificates(schoolId);
    res.json(await getCertificateSettings(schoolId));
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Failed to save certificate settings" });
  }
});

// ---------------------------------------------------------------------------
// Pending approval — students who meet the completion rule for a course but
// hold no valid certificate for it yet.
// ---------------------------------------------------------------------------

router.get("/certificates/pending", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireAdmin(req, res);
  if (!schoolId) return;
  try {
    // Cached per school for 60s (invalidated by issue / revoke / settings).
    res.json(await pendingCertificatesCache.wrap(`${schoolId}:pending`, () => computePendingCertificates(schoolId)));
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Failed to load pending certificates" });
  }
});

/**
 * Students who meet the completion rule for a course but hold no valid
 * certificate for it yet. Loads assignments / enrollments / certificates for
 * all of the school's courses in a few batched (paged) queries instead of
 * three queries per course.
 */
async function computePendingCertificates(schoolId: string) {
  const settings = await getCertificateSettings(schoolId);
  if (!canIssue(settings)) {
    return { configured: settings.configured, enabled: settings.enabled, pending: [] };
  }

  // Every read must answer: this list is kept for a minute, so one built from
  // a failed read was shown as "nobody is waiting" long after the database was back.
  const courses = must(await supabaseAdmin
    .from("courses")
    .select("id, title, code")
    .eq("school_id", schoolId)
    .limit(500));
  const courseIds = (courses ?? []).map((c) => c.id as string);

  type Row = Record<string, any>;
  const [assignRows, enrollRows, certRows] = await Promise.all([
    fetchAllIn<Row>(courseIds, (part, from, to) =>
      supabaseAdmin.from("assignments").select("id, course_id").in("course_id", part).eq("is_published", true).order("id").range(from, to)),
    fetchAllIn<Row>(courseIds, (part, from, to) =>
      supabaseAdmin.from("course_enrollments").select("course_id, student_id").in("course_id", part).eq("status", "active").order("course_id").order("student_id").range(from, to)),
    fetchAllIn<Row>(courseIds, (part, from, to) =>
      supabaseAdmin.from("certificates").select("course_id, student_id").in("course_id", part).eq("status", "valid").order("id").range(from, to)),
  ]);
  const group = (rows: Row[], key: string, val: string) => {
    const m = new Map<string, string[]>();
    for (const r of rows) {
      const k = r[key] as string;
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(r[val] as string);
    }
    return m;
  };
  const assignmentsByCourse = group(assignRows, "course_id", "id");
  const enrolledByCourse = group(enrollRows, "course_id", "student_id");
  const certifiedByCourse = group(certRows, "course_id", "student_id");

  const pending: {
    studentId: string; studentName: string; studentEmail: string | null;
    courseId: string; courseTitle: string; courseCode: string | null; finalPercent: number | null;
  }[] = [];

  for (const course of courses ?? []) {
    if (pending.length >= 300) break;
    const courseId = course.id as string;
    const assignmentIds = assignmentsByCourse.get(courseId) ?? [];
    if (assignmentIds.length === 0) continue;
    const certified = new Set(certifiedByCourse.get(courseId) ?? []);
    const studentIds = Array.from(new Set(enrolledByCourse.get(courseId) ?? [])).filter((id) => !certified.has(id));
    if (studentIds.length === 0) continue;

    const subs = must(await supabaseAdmin
      .from("submissions")
      .select("assignment_id, student_id, grade")
      .in("assignment_id", assignmentIds)
      .in("student_id", studentIds)
      .not("grade", "is", null));
    const gradedCount = new Map<string, Set<string>>();
    for (const s of subs ?? []) {
      const sid = s.student_id as string;
      if (!gradedCount.has(sid)) gradedCount.set(sid, new Set());
      gradedCount.get(sid)!.add(s.assignment_id as string);
    }
    const candidates = studentIds.filter((sid) => (gradedCount.get(sid)?.size ?? 0) >= assignmentIds.length);
    if (candidates.length === 0) continue;

    const batch = await computeCourseGrades(courseId, candidates);
    const grades = candidates.map((sid) => [sid, batch.get(sid)?.overallPercent ?? null] as const);
    let passing = grades.filter(([, pct]) => pct !== null && pct >= settings.passPercent);
    if (passing.length === 0) continue;
    const waiting = await awaitingQuizMarks(courseId, passing.map(([sid]) => sid));
    passing = passing.filter(([sid]) => !waiting.has(sid));
    if (passing.length === 0) continue;
    // Everything in the course's modules done too, as for automatic issuing
    // (lib/certificates.ts checkCourseEligibility).
    const progress = await getCourseProgressForStudents(courseId, passing.map(([sid]) => sid)).catch((err: Error) => {
      if (/does not exist|schema cache|Could not find the table/i.test(err.message)) return new Map<string, CourseProgress>();
      throw err;
    });
    passing = passing.filter(([sid]) => {
      const p = progress.get(sid);
      return !p || p.completedItems >= p.totalItems;
    });
    if (passing.length === 0) continue;

    const profiles = must(await supabaseAdmin
      .from("profiles")
      .select("id, first_name, last_name, email, role, school_id")
      .in("id", passing.map(([sid]) => sid)));
    const byId = new Map((profiles ?? []).map((p) => [p.id as string, p]));
    // Members of this school (they may be working in another of their schools right now).
    const rolesHere = await schoolRolesOf(passing.map(([sid]) => sid), schoolId, ["student", "staff"]);
    for (const [sid, pct] of passing) {
      const p = byId.get(sid);
      if (!p || !rolesHere.has(sid)) continue;
      pending.push({
        studentId: sid,
        studentName: `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim() || "Student",
        studentEmail: (p.email as string | null) ?? null,
        courseId,
        courseTitle: (course.title as string) ?? "",
        courseCode: (course.code as string | null) ?? null,
        finalPercent: pct,
      });
    }
  }

  return { configured: true, enabled: true, pending };
}

// ---------------------------------------------------------------------------
// Issue (admin; teacher of the course only when the school allows it)
// ---------------------------------------------------------------------------

router.post("/certificates/issue", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const { studentId, courseId, programId, approved, confirmDropped } = (req.body ?? {}) as {
    studentId?: string; courseId?: string; programId?: string; approved?: boolean; confirmDropped?: boolean;
  };
  if (!studentId || (!courseId && !programId)) {
    res.status(400).json({ error: "studentId and a courseId or programId are required" });
    return;
  }

  let schoolId: string | null = null;
  if (req.userRole === "admin" || req.userRole === "super_admin") {
    schoolId = adminSchoolId(req);
  } else if (req.userRole === "teacher" && courseId && req.schoolId) {
    const settings = await getCertificateSettings(req.schoolId);
    const { data: course } = await supabaseAdmin.from("courses").select("teacher_id, school_id").eq("id", courseId).maybeSingle();
    if (!settings.teachersCanIssue || !course || course.teacher_id !== req.userId || course.school_id !== req.schoolId) {
      res.status(403).json({ error: "Only admins can issue certificates" });
      return;
    }
    schoolId = req.schoolId;
  } else {
    res.status(403).json({ error: "Only admins can issue certificates" });
    return;
  }
  if (!schoolId) { res.status(400).json({ error: "No school associated with this account" }); return; }
  if (await refuseOwnRecord(req, res, studentId)) return;

  try {
    let finalPercent: number | null = null;
    if (courseId) {
      finalPercent = (await computeCourseGrade(courseId, studentId)).overallPercent;
    }
    const result = await issueCertificate({
      schoolId,
      studentId,
      courseId: courseId ?? null,
      programId: programId ?? null,
      issuedBy: req.userId ?? null,
      method: approved === true ? "approved" : "manual",
      finalPercent,
      confirmDropped: confirmDropped === true,
    });
    if (!result.ok) { res.status(result.status).json({ error: result.error, ...(result.code ? { code: result.code } : {}) }); return; }
    await noteFamilyMark(req, studentId, "certificate", { courseId: courseId ?? null, programId: programId ?? null });
    res.status(201).json(mapCertificate(result.certificate));
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Failed to issue certificate" });
  }
});

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

router.get("/certificates/mine", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  try {
    // The school the person is working in: someone who studies in two
    // schools sees each school's certificates under that school's name.
    let query = supabaseAdmin.from("certificates").select("*").eq("student_id", learnerIdOf(req.userId));
    if (req.schoolId) query = query.eq("school_id", req.schoolId);
    const { data, error } = await query.order("issued_at", { ascending: false });
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json((data ?? []).map(mapOwnCertificate));
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Failed to load certificates" });
  }
});

router.get("/certificates", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireAdmin(req, res);
  if (!schoolId) return;
  try {
    let query = supabaseAdmin
      .from("certificates")
      .select("*")
      .eq("school_id", schoolId)
      .order("issued_at", { ascending: false })
      .limit(1000);
    const status = typeof req.query.status === "string" ? req.query.status : "";
    if (status === "valid" || status === "revoked") query = query.eq("status", status);
    const { data, error } = await query;
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json((data ?? []).map(mapCertificate));
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Failed to load certificates" });
  }
});

// ---------------------------------------------------------------------------
// Public verification — no login. Returns only what a verifier needs.
// ---------------------------------------------------------------------------

router.get("/certificates/verify/:code", async (req, res): Promise<void> => {
  const code = one(req.params.code).trim().toUpperCase();
  if (!/^[A-Z0-9-]{6,40}$/.test(code)) {
    res.status(404).json({ error: "Certificate not found" });
    return;
  }
  try {
    const { data } = await supabaseAdmin
      .from("certificates")
      .select("verification_code, student_name, course_name, program_name, school_name, title, issued_at, status, revoked_at, logo_url, accent_color")
      .eq("verification_code", code)
      .maybeSingle();
    if (!data) { res.status(404).json({ error: "Certificate not found" }); return; }
    res.set("Cache-Control", "no-store");
    res.json({
      verificationCode: data.verification_code,
      valid: data.status === "valid",
      status: data.status,
      studentName: data.student_name,
      courseName: data.course_name ?? null,
      programName: data.program_name ?? null,
      schoolName: data.school_name,
      title: data.title,
      issuedAt: data.issued_at,
      revokedAt: data.revoked_at ?? null,
      logoUrl: data.logo_url ?? null,
      accentColor: data.accent_color ?? DEFAULT_ACCENT,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Verification failed" });
  }
});

// ---------------------------------------------------------------------------
// Single certificate (owner student, that school's admins, super_admin)
// ---------------------------------------------------------------------------

router.get("/certificates/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = one(req.params.id);
  try {
    const { data } = await supabaseAdmin.from("certificates").select("*").eq("id", id).maybeSingle();
    if (!data) { res.status(404).json({ error: "Certificate not found" }); return; }
    // Being the student, or the student's parent, is a tie to the person:
    // the certificate must also be one of the school they are working in
    // (an account with no school keeps its own).
    const here = !req.schoolId || req.schoolId === data.school_id;
    const isOwner = here && data.student_id === req.userId;
    const isSchoolAdmin = req.userRole === "admin" && req.schoolId === data.school_id;
    let isParent = false;
    if (here && !isOwner && !isSchoolAdmin && req.userRole === "parent") {
      const { data: link } = await supabaseAdmin
        .from("parent_student_links")
        .select("student_id")
        .eq("parent_id", req.userId ?? "")
        .eq("student_id", data.student_id as string)
        .maybeSingle();
      isParent = !!link;
    }
    if (!isOwner && !isSchoolAdmin && !isParent && req.userRole !== "super_admin") {
      res.status(404).json({ error: "Certificate not found" });
      return;
    }
    res.json(isSchoolAdmin || req.userRole === "super_admin" ? mapCertificate(data) : mapOwnCertificate(data));
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Failed to load certificate" });
  }
});

router.post("/certificates/:id/revoke", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireAdmin(req, res);
  if (!schoolId) return;
  const id = one(req.params.id);
  const reason = String((req.body ?? {}).reason ?? "").trim().slice(0, 500) || null;
  try {
    const { data, error } = await supabaseAdmin
      .from("certificates")
      .update({ status: "revoked", revoked_at: new Date().toISOString(), revoked_by: req.userId ?? null, revoke_reason: reason })
      .eq("id", id)
      .eq("school_id", schoolId)
      .eq("status", "valid")
      .select()
      .maybeSingle();
    if (error) { res.status(500).json({ error: error.message }); return; }
    if (!data) { res.status(404).json({ error: "Certificate not found or already revoked" }); return; }
    invalidatePendingCertificates(schoolId);
    res.json(mapCertificate(data));
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Failed to revoke certificate" });
  }
});

export default router;
