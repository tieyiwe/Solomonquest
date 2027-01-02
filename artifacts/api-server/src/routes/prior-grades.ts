/**
 * Prior course grades, one by one (prior-grades.sql). For a transfer student
 * arriving mid-year, or fixing a row after an import. School admins only,
 * for students of THEIR school (from the caller's session, never the
 * request); another school's student or row answers exactly like a missing
 * one. Every change is written to the audit log.
 *
 *   GET    /students/:id/prior-grades     the student's prior rows in this school
 *   POST   /students/:id/prior-grades     add one (same course + term again -> 409)
 *   PATCH  /prior-grades/:id              edit one
 *   DELETE /prior-grades/:id              delete one
 *   GET    /prior-grades/export           every prior row of the school as CSV,
 *                                         in the import's own columns (edit, re-import)
 *
 * The CSV import itself is POST /bulk-import/prior-grades/{validate,commit}
 * (routes/bulk-import.ts).
 */
import { noteFamilyMark, refuseOwnRecord } from "../lib/ownRecords";
import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { peopleExported } from "../lib/peopleWatch";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { logPlatformAction } from "../lib/auditLog";
import { toCsvCell } from "../lib/tuitionLedgerCore";
import { memberNumbersIn } from "../lib/memberNumbers";
import {
  PRIOR_COLUMNS,
  checkPriorFields,
  comparePrior,
  isMissingPriorTable,
  isStudentOfSchool,
  loadPriorGrades,
  priorRowValues,
  toPriorGrade,
} from "../lib/priorGrades";

const router: IRouter = Router();
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] ?? "" : v ?? "");

function adminSchool(req: AuthenticatedRequest, res: Response): string | null {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Admin access required" });
    return null;
  }
  if (!req.schoolId) {
    res.status(400).json({ error: "No school associated with this account" });
    return null;
  }
  return req.schoolId;
}

function dbError(res: Response, error: { message?: string; code?: string }, what: string): void {
  if (isMissingPriorTable(error)) {
    res.status(503).json({ error: "Past grades aren't set up yet (run prior-grades.sql)" });
    return;
  }
  if (error.code === "23505") {
    res.status(409).json({ error: "This student already has a grade for this course and term. Edit that one instead.", code: "duplicate" });
    return;
  }
  res.status(500).json({ error: what });
}

/** A student of the caller's school, or a 404 answer. */
async function studentInSchool(req: AuthenticatedRequest, res: Response, schoolId: string): Promise<{ id: string; name: string } | null> {
  const id = one(req.params.id);
  if (!UUID_RX.test(id) && !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    res.status(404).json({ error: "Student not found" });
    return null;
  }
  const { data: p } = await supabaseAdmin.from("profiles").select("id, first_name, last_name").eq("id", id).maybeSingle();
  if (!p || !(await isStudentOfSchool(id, schoolId))) {
    res.status(404).json({ error: "Student not found" });
    return null;
  }
  return { id, name: [p.first_name, p.last_name].filter(Boolean).join(" ") || "Student" };
}

function issuesResponse(res: Response, errors: { code: string; message: string; params?: Record<string, string | number> }[]): void {
  res.status(400).json({ error: errors.map((e) => e.message).join("; "), errors });
}

// ─── GET /students/:id/prior-grades ──────────────────────────────────────────
router.get("/students/:id/prior-grades", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = adminSchool(req, res);
  if (!schoolId) return;
  const student = await studentInSchool(req, res, schoolId);
  if (!student) return;
  let rows: Awaited<ReturnType<typeof loadPriorGrades>>;
  try {
    rows = await loadPriorGrades(student.id, { schoolId });
  } catch {
    res.status(503).json({ error: "Could not load the prior grades. Please try again." });
    return;
  }
  res.json({ studentId: student.id, studentName: student.name, priorGrades: rows });
});

// ─── POST /students/:id/prior-grades ─────────────────────────────────────────
router.post("/students/:id/prior-grades", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = adminSchool(req, res);
  if (!schoolId) return;
  const student = await studentInSchool(req, res, schoolId);
  if (!student) return;
  if (await refuseOwnRecord(req, res, student.id)) return;
  const { fields, errors, warnings } = checkPriorFields((req.body ?? {}) as Record<string, unknown>);
  if (errors.length) { issuesResponse(res, errors); return; }

  const { data, error } = await supabaseAdmin
    .from("prior_course_grades")
    .insert({
      school_id: schoolId,
      ...priorRowValues(fields, { studentId: student.id, pendingEmail: null }),
      source: "manual",
      created_by: req.userId ?? null,
      updated_by: req.userId ?? null,
    })
    .select(PRIOR_COLUMNS)
    .single();
  if (error || !data) { dbError(res, error ?? {}, "Failed to save the grade"); return; }

  logPlatformAction({
    action: "prior_grade.created",
    performedBy: req.userId,
    targetType: "student",
    targetId: student.id,
    targetName: student.name,
    metadata: { schoolId, priorGradeId: data.id, course: fields.code ?? fields.title, term: fields.term, schoolYear: fields.schoolYear, percent: fields.finalPercent, letter: fields.letterGrade },
  });
  await noteFamilyMark(req, student.id, "prior_grade", { priorGradeId: data.id });
  res.status(201).json({ priorGrade: toPriorGrade(data as Record<string, unknown>), warnings });
});

/** A prior row of the caller's school, or a 404 answer. */
async function rowInSchool(req: AuthenticatedRequest, res: Response, schoolId: string): Promise<Record<string, unknown> | null> {
  const id = one(req.params.id);
  if (!UUID_RX.test(id) && !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    res.status(404).json({ error: "Grade not found" });
    return null;
  }
  const { data, error } = await supabaseAdmin
    .from("prior_course_grades")
    .select(PRIOR_COLUMNS)
    .eq("id", id)
    .eq("school_id", schoolId)
    .maybeSingle();
  if (error) { dbError(res, error, "Failed to load the grade"); return null; }
  if (!data) { res.status(404).json({ error: "Grade not found" }); return null; }
  return data as Record<string, unknown>;
}

// ─── PATCH /prior-grades/:id ─────────────────────────────────────────────────
router.patch("/prior-grades/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = adminSchool(req, res);
  if (!schoolId) return;
  const row = await rowInSchool(req, res, schoolId);
  if (!row) return;
  const before = toPriorGrade(row);
  if (await refuseOwnRecord(req, res, before.studentId)) return;
  // Fields left out keep their value.
  const b = (req.body ?? {}) as Record<string, unknown>;
  const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k);
  const merged: Record<string, unknown> = {
    course: has("course") ? b.course : has("title") ? b.title : before.title,
    courseCode: has("courseCode") ? b.courseCode : has("code") ? b.code : before.code,
    term: has("term") ? b.term : before.term,
    schoolYear: has("schoolYear") ? b.schoolYear : before.schoolYear,
    termStart: has("termStart") ? b.termStart : has("termStartDate") ? b.termStartDate : before.termStartDate,
    percent: has("percent") ? b.percent : has("finalPercent") ? b.finalPercent : before.finalPercent,
    letter: has("letter") ? b.letter : has("letterGrade") ? b.letterGrade : before.letterGrade,
    credits: has("credits") ? b.credits : before.credits,
    completed: has("completed") ? b.completed : before.completed,
    sourceInstitution: has("sourceInstitution") ? b.sourceInstitution : before.sourceInstitution,
    note: has("note") ? b.note : before.note,
  };
  for (const k of Object.keys(merged)) if (merged[k] === null) merged[k] = "";
  if (merged.completed === "") merged.completed = true;
  const { fields, errors, warnings } = checkPriorFields(merged);
  if (errors.length) { issuesResponse(res, errors); return; }

  const { data, error } = await supabaseAdmin
    .from("prior_course_grades")
    .update({
      ...priorRowValues(fields, { studentId: before.studentId, pendingEmail: (row.pending_email as string | null) ?? null }),
      updated_by: req.userId ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", before.id)
    .eq("school_id", schoolId)
    .select(PRIOR_COLUMNS)
    .maybeSingle();
  if (error) { dbError(res, error, "Failed to save the grade"); return; }
  if (!data) { res.status(404).json({ error: "Grade not found" }); return; }

  logPlatformAction({
    action: "prior_grade.updated",
    performedBy: req.userId,
    targetType: "student",
    targetId: before.studentId ?? undefined,
    targetName: before.pendingEmail ?? undefined,
    metadata: {
      schoolId,
      priorGradeId: before.id,
      before: { course: before.code ?? before.title, term: before.term, schoolYear: before.schoolYear, percent: before.finalPercent, letter: before.letterGrade, credits: before.credits, completed: before.completed },
      after: { course: fields.code ?? fields.title, term: fields.term, schoolYear: fields.schoolYear, percent: fields.finalPercent, letter: fields.letterGrade, credits: fields.credits, completed: fields.completed },
    },
  });
  await noteFamilyMark(req, before.studentId, "prior_grade", { priorGradeId: data.id });
  res.json({ priorGrade: toPriorGrade(data as Record<string, unknown>), warnings });
});

// ─── DELETE /prior-grades/:id ────────────────────────────────────────────────
router.delete("/prior-grades/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = adminSchool(req, res);
  if (!schoolId) return;
  const row = await rowInSchool(req, res, schoolId);
  if (!row) return;
  const before = toPriorGrade(row);
  if (await refuseOwnRecord(req, res, before.studentId)) return;
  const { error } = await supabaseAdmin.from("prior_course_grades").delete().eq("id", before.id).eq("school_id", schoolId);
  if (error) { dbError(res, error, "Failed to delete the grade"); return; }
  logPlatformAction({
    action: "prior_grade.deleted",
    performedBy: req.userId,
    targetType: "student",
    targetId: before.studentId ?? undefined,
    targetName: before.pendingEmail ?? undefined,
    metadata: { schoolId, priorGradeId: before.id, course: before.code ?? before.title, term: before.term, schoolYear: before.schoolYear, percent: before.finalPercent, letter: before.letterGrade },
  });
  res.json({ success: true });
});

// ─── GET /prior-grades/export ────────────────────────────────────────────────
// The school's prior rows in the import's columns, so a file can be fixed
// in a spreadsheet and imported again (same student + course + term =
// update). Cells are formula-neutralised (toCsvCell).
export const PRIOR_EXPORT_HEADER = [
  "student_email", "student_id", "student_name", "course", "course_code", "term", "school_year", "term_start",
  "percent", "letter_grade", "credits", "completed", "source_institution", "note",
];
router.get("/prior-grades/export", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = adminSchool(req, res);
  if (!schoolId) return;
  const rows: Record<string, unknown>[] = [];
  for (let from = 0; from < 50000; from += 1000) {
    const { data, error } = await supabaseAdmin
      .from("prior_course_grades")
      .select(PRIOR_COLUMNS)
      .eq("school_id", schoolId)
      .order("created_at", { ascending: true })
      // An import's rows all carry the same time.
      .order("id")
      .range(from, from + 999);
    if (error) { dbError(res, error, "Failed to export past grades"); return; }
    rows.push(...((data ?? []) as Record<string, unknown>[]));
    if ((data ?? []).length < 1000) break;
  }
  const grades = rows.map(toPriorGrade);
  const ids = Array.from(new Set(grades.map((g) => g.studentId).filter((v): v is string => !!v)));
  const people = new Map<string, { email: string | null; sid: string | null; name: string }>();
  // Each student's number in THIS school (member-numbers.sql), as bulk import reads it back.
  const numbers = await memberNumbersIn(schoolId, ids);
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await supabaseAdmin.from("profiles").select("id, email, first_name, last_name").in("id", ids.slice(i, i + 200));
    for (const p of data ?? []) {
      people.set(p.id as string, {
        email: (p.email as string | null) ?? null,
        sid: numbers.get(p.id as string) ?? null,
        name: [p.first_name, p.last_name].filter(Boolean).join(" "),
      });
    }
  }
  grades.sort((a, b) => {
    const pa = a.studentId ? people.get(a.studentId)?.email ?? "" : a.pendingEmail ?? "";
    const pb = b.studentId ? people.get(b.studentId)?.email ?? "" : b.pendingEmail ?? "";
    return pa.localeCompare(pb) || comparePrior(a, b);
  });
  const lines = [PRIOR_EXPORT_HEADER.join(",")];
  for (const g of grades) {
    const p = g.studentId ? people.get(g.studentId) : null;
    lines.push([
      p?.email ?? g.pendingEmail ?? "", p?.sid ?? "", p?.name ?? "", g.title, g.code ?? "", g.term, g.schoolYear ?? "", g.termStartDate ?? "",
      g.finalPercent ?? "", g.letterGrade ?? "", g.credits ?? "", g.completed ? "yes" : "no", g.sourceInstitution ?? "", g.note ?? "",
    ].map((c) => toCsvCell(c as string | number)).join(","));
  }
  logPlatformAction({ action: "prior_grades.exported", performedBy: req.userId, targetType: "school", targetId: schoolId, metadata: { rows: grades.length } });
  peopleExported(res, grades.map((g) => g.studentId ?? g.pendingEmail));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="past-grades.csv"');
  res.send("\uFEFF" + lines.join("\r\n") + "\r\n");
});

export default router;
