import { heldRolesTable } from "./memberships";
import { createHash } from "node:crypto";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { percentToGpaPoints, percentToLetterGrade } from "./gradingEngine";

/**
 * Prior course grades (prior-grades.sql): a student's grades from before the
 * school used SolomonQuest, or from the school they transferred from.
 * Imported by an admin (Bulk import -> Past grades) or added one by one on
 * the student's transcript page. Transcripts list them with every other
 * course and count them in the GPA:
 *
 *   - a row with a percent counts exactly like a course here (the percent
 *     gives the letter and the GPA points, and is in the overall percent);
 *   - a letter-only row counts its letter's points on the school's 4-point
 *     scale (A 4, B 3, C 2, D 1, F 0; a + or - is shown as written and
 *     counts as the plain letter) and is left out of the overall percent;
 *   - a row marked not completed is shown but counts in neither.
 *
 * Only the API (service role) reads or writes the table.
 */

export const PRIOR_LETTERS = ["A", "B", "C", "D", "F"] as const;
const LETTER_POINTS: Record<string, number> = { A: 4, B: 3, C: 2, D: 1, F: 0 };

/** "b+" -> "B+"; null when not on the A-F scale. */
export function parseLetter(raw: unknown): string | null {
  const s = String(raw ?? "").trim().toUpperCase();
  const m = s.match(/^([ABCDF])\s*([+-])?$/);
  if (!m) return null;
  if (m[1] === "F" && m[2]) return null;
  return m[1] + (m[2] ?? "");
}

export function letterToGpaPoints(letter: string | null | undefined): number | null {
  if (!letter) return null;
  const base = letter.trim().toUpperCase().charAt(0);
  return base in LETTER_POINTS ? LETTER_POINTS[base] : null;
}

/** GPA points for a prior row: from the percent when there is one, else the letter; null when not completed. */
export function priorGpaPoints(row: { finalPercent: number | null; letterGrade: string | null; completed: boolean }): number | null {
  if (!row.completed) return null;
  if (row.finalPercent !== null) return percentToGpaPoints(row.finalPercent);
  return letterToGpaPoints(row.letterGrade);
}

// Same normalisation as the SQL trigger prior_course_grades_keys().
const squash = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
export const normEmail = (v: unknown) => String(v ?? "").trim().toLowerCase();
/**
 * After a year the address of someone who never joined is replaced by this
 * fingerprint (sq_address_print, privacy-year.sql): nobody can read it, and the
 * grades still find their owner when they join with that address.
 */
export const addressPrint = (schoolId: string, email: string): string =>
  "sha256:" + createHash("sha256").update(`${schoolId}:${normEmail(email)}`).digest("hex");
const readable = (address: string | null): string | null => (address?.startsWith("sha256:") ? null : address);
export function courseKey(code: unknown, title: unknown): string {
  const c = String(code ?? "").trim();
  return squash(c || title);
}
export function termKey(term: unknown, schoolYear: unknown): string {
  return `${squash(term)}|${squash(schoolYear)}`;
}
export function studentKey(studentId: string | null, pendingEmail: string | null): string {
  return studentId ?? `email:${normEmail(pendingEmail)}`;
}

export const PRIOR_COLUMNS =
  "id, school_id, student_id, pending_email, course_title, course_code, term_name, school_year, term_start_date, final_percent, letter_grade, credits, completed, source_institution, note, source, created_at, updated_at";

export interface PriorGrade {
  id: string;
  schoolId: string;
  studentId: string | null;
  /** Null too when it was taken out after a year (addressPrint). */
  pendingEmail: string | null;
  title: string;
  code: string | null;
  term: string;
  schoolYear: string | null;
  termStartDate: string | null;
  finalPercent: number | null;
  letterGrade: string | null;
  credits: number | null;
  completed: boolean;
  sourceInstitution: string | null;
  note: string | null;
  source: string;
  createdAt: string | null;
  updatedAt: string | null;
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v));

export function toPriorGrade(r: Record<string, unknown>): PriorGrade {
  return {
    id: r.id as string,
    schoolId: r.school_id as string,
    studentId: (r.student_id as string | null) ?? null,
    pendingEmail: readable((r.pending_email as string | null) ?? null),
    title: (r.course_title as string | null) ?? "Course",
    code: (r.course_code as string | null) ?? null,
    term: (r.term_name as string | null) ?? "",
    schoolYear: (r.school_year as string | null) ?? null,
    termStartDate: (r.term_start_date as string | null) ?? null,
    finalPercent: num(r.final_percent),
    letterGrade: (r.letter_grade as string | null) ?? null,
    credits: num(r.credits),
    completed: r.completed !== false,
    sourceInstitution: (r.source_institution as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    source: (r.source as string | null) ?? "import",
    createdAt: (r.created_at as string | null) ?? null,
    updatedAt: (r.updated_at as string | null) ?? null,
  };
}

/** Oldest first: term start date, then school year, then term name. */
export function comparePrior(a: PriorGrade, b: PriorGrade): number {
  const ka = a.termStartDate ?? "";
  const kb = b.termStartDate ?? "";
  if (ka && kb && ka !== kb) return ka.localeCompare(kb);
  if (ka && !kb) return -1;
  if (!ka && kb) return 1;
  return (
    String(a.schoolYear ?? "").localeCompare(String(b.schoolYear ?? "")) ||
    a.term.localeCompare(b.term) ||
    a.title.localeCompare(b.title)
  );
}

export function isMissingPriorTable(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === "42P01" || error.code === "PGRST205" || (/prior_course_grades/.test(error.message ?? "") && /does not exist|schema cache|Could not find/i.test(error.message ?? ""));
}

/**
 * Rows imported for this person's email while they only had a pending
 * invitation get their account once they belong to the school. Called on
 * accept and whenever their transcript is read, for the schools where they
 * are a student. A row the account already has for the same course and
 * term wins; the waiting copy is dropped.
 */
export async function claimPendingPriorGrades(studentId: string, email: string | null | undefined, schoolIds: string[]): Promise<number> {
  const e = normEmail(email);
  const schools = Array.from(new Set(schoolIds.filter(Boolean)));
  if (!e || schools.length === 0) return 0;
  const { data, error } = await supabaseAdmin
    .from("prior_course_grades")
    .select("id, school_id, pending_email")
    .is("student_id", null)
    .in("pending_email", [e, ...schools.map((s) => addressPrint(s, e))])
    .in("school_id", schools)
    .limit(5000);
  if (error) {
    if (!isMissingPriorTable(error)) logger.warn({ err: error.message }, "prior grades claim lookup failed");
    return 0;
  }
  let n = 0;
  // Imported again after the first year: the later grade is the one kept.
  const rows = ((data ?? []) as Record<string, unknown>[]).sort((a, b) => Number(b.pending_email === e) - Number(a.pending_email === e));
  for (const r of rows) {
    const { error: upErr } = await supabaseAdmin
      .from("prior_course_grades")
      .update({ student_id: studentId, student_key: studentKey(studentId, null), pending_email: null })
      .eq("id", r.id as string)
      .is("student_id", null);
    if (!upErr) { n++; continue; }
    if (upErr.code === "23505") {
      await supabaseAdmin.from("prior_course_grades").delete().eq("id", r.id as string).is("student_id", null);
    } else {
      logger.warn({ err: upErr.message }, "prior grade claim failed");
    }
  }
  return n;
}

/** The school gives the address of these waiting grades again: they carry it once more, so its import updates them instead of adding a second set. */
export async function readdressPending(schoolId: string, emails: string[]): Promise<void> {
  const of = new Map(emails.map((e) => [addressPrint(schoolId, e), normEmail(e)]));
  const prints = [...of.keys()];
  for (let i = 0; i < prints.length; i += 100) {
    const { data, error } = await supabaseAdmin.from("prior_course_grades").select("id, pending_email").eq("school_id", schoolId).is("student_id", null).in("pending_email", prints.slice(i, i + 100)).limit(20000);
    if (error) throw new Error(error.message);
    for (const r of data ?? []) {
      const { error: failed } = await supabaseAdmin.from("prior_course_grades").update({ pending_email: of.get(r.pending_email as string) }).eq("id", r.id as string).is("student_id", null);
      // 23505: that grade was imported again already.
      if (failed && failed.code !== "23505") throw new Error(failed.message);
    }
  }
}

/** Schools where this account is a student (active profile school and memberships). */
export async function studentSchoolIds(studentId: string): Promise<{ email: string | null; schoolIds: string[] }> {
  const { data: p } = await supabaseAdmin.from("profiles").select("email, school_id, role").eq("id", studentId).maybeSingle();
  const ids = new Set<string>();
  if (p?.school_id && p.role === "student") ids.add(p.school_id as string);
  const { data: ms, error } = await supabaseAdmin
    .from(await heldRolesTable())
    .select("school_id, role")
    .eq("user_id", studentId)
    .eq("role", "student");
  if (!error) for (const m of ms ?? []) ids.add(m.school_id as string);
  return { email: (p?.email as string | null) ?? null, schoolIds: Array.from(ids) };
}

/**
 * A student's prior course grades, oldest term first. `schoolId` limits them
 * to one school (staff only ever see their own school's records). Empty when
 * prior-grades.sql has not been run.
 */
export async function loadPriorGrades(studentId: string, opts: { schoolId?: string | null } = {}): Promise<PriorGrade[]> {
  try {
    const { email, schoolIds } = await studentSchoolIds(studentId);
    const claimable = opts.schoolId ? schoolIds.filter((s) => s === opts.schoolId) : schoolIds;
    if (claimable.length) await claimPendingPriorGrades(studentId, email, claimable);
  } catch (err) {
    logger.warn({ err: (err as Error)?.message }, "prior grades claim failed");
  }
  let query = supabaseAdmin.from("prior_course_grades").select(PRIOR_COLUMNS).eq("student_id", studentId).limit(2000);
  if (opts.schoolId) query = query.eq("school_id", opts.schoolId);
  const { data, error } = await query;
  if (error) {
    if (isMissingPriorTable(error)) return [];
    logger.warn({ err: error.message }, "prior grades lookup failed");
    // Not "none": a transcript would go out with grades silently missing.
    throw new Error("Could not load the prior grades");
  }
  return ((data ?? []) as Record<string, unknown>[]).map(toPriorGrade).sort(comparePrior);
}

/** One transcript course entry for a prior row (GET /transcript/:id). */
export function priorTranscriptEntry(p: PriorGrade) {
  return {
    id: `prior-${p.id}`,
    title: p.title,
    code: p.code,
    term: p.schoolYear ? `${p.term} (${p.schoolYear})` : p.term,
    teacherName: null,
    assignments: [],
    courseAverage: p.finalPercent,
    academicPercent: null,
    attendancePercent: null,
    attendanceWeightPercent: 0,
    letterGrade: p.letterGrade ?? percentToLetterGrade(p.finalPercent),
    gpaPoints: priorGpaPoints(p),
    credits: p.credits,
    completed: p.completed,
    priorRecord: true,
    sourceInstitution: p.sourceInstitution,
    note: p.note,
    schoolYear: p.schoolYear,
  };
}

/**
 * Overall percent, GPA and credits over a transcript's course entries — one
 * rule for live, archived and prior courses: GPA = the plain average of each
 * counted course's points (gpaPoints when the entry has it, else from its
 * percent); overall percent = the average of the counted percents; credits =
 * the credits of counted, passed (points > 0) courses that have credits.
 * A prior row marked not completed is not counted.
 */
export function summarizeTranscript(courses: { courseAverage: number | null; gpaPoints?: number | null; credits?: number | null; priorRecord?: boolean; completed?: boolean }[]) {
  const counted = courses.filter((c) => !(c.priorRecord && c.completed === false));
  const pcts = counted.map((c) => c.courseAverage).filter((v): v is number => v !== null && v !== undefined);
  const points = counted
    .map((c) => (c.gpaPoints !== undefined ? c.gpaPoints : percentToGpaPoints(c.courseAverage ?? null)))
    .filter((v): v is number => v !== null && v !== undefined);
  const credits = counted
    .filter((c) => c.credits !== null && c.credits !== undefined)
    .filter((c) => {
      const p = c.gpaPoints !== undefined ? c.gpaPoints : percentToGpaPoints(c.courseAverage ?? null);
      return p !== null && p !== undefined && p > 0;
    })
    .reduce((s, c) => s + Number(c.credits), 0);
  return {
    overallPercent: pcts.length ? Math.round((pcts.reduce((s, v) => s + v, 0) / pcts.length) * 10) / 10 : null,
    gpa: points.length ? Math.round((points.reduce((s, v) => s + v, 0) / points.length) * 100) / 100 : null,
    creditsEarned: Math.round(credits * 100) / 100,
  };
}

// ─── Field checks (shared by the CSV import and the one-by-one editor) ──────

export interface Issue {
  code: string;
  message: string;
  params?: Record<string, string | number>;
}

export interface PriorFields {
  title: string;
  code: string | null;
  term: string;
  schoolYear: string | null;
  termStartDate: string | null;
  finalPercent: number | null;
  letterGrade: string | null;
  credits: number | null;
  completed: boolean;
  sourceInstitution: string | null;
  note: string | null;
}

const txt = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** "87", "87.5", "87,5", "87.5%" -> number; "" -> null; anything else -> NaN. */
function parseNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  const s = String(v ?? "").trim().replace(/%$/, "").trim().replace(/^(\d+),(\d+)$/, "$1.$2");
  if (!s) return null;
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}

function parseBool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  const s = String(v ?? "").trim().toLowerCase();
  if (!s) return true;
  if (["yes", "y", "true", "1", "completed", "complete", "sim", "oui", "si", "sí", "ndiyo"].includes(s)) return true;
  if (["no", "n", "false", "0", "incomplete", "not completed", "nao", "não", "non", "hapana"].includes(s)) return false;
  return null;
}

/**
 * Checks one prior grade's fields. Course (title or code), term and a grade
 * (percent 0-100 and/or a letter on the A-F scale) are required; credits are
 * 0 or more; completed defaults to yes. A letter that doesn't match the
 * percent is a warning: the letter is shown as written, the GPA uses the
 * percent.
 */
export function checkPriorFields(r: Record<string, unknown>): { fields: PriorFields; errors: Issue[]; warnings: Issue[] } {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const title = txt(r.course ?? r.title, 200);
  const code = txt(r.courseCode ?? r.code, 50) || null;
  const term = txt(r.term, 120);
  const schoolYear = txt(r.schoolYear, 40) || null;
  const rawDate = txt(r.termStart ?? r.termStartDate, 20);
  const percentRaw = r.percent ?? r.finalPercent;
  const letterRaw = txt(r.letter ?? r.letterGrade, 5);
  const creditsRaw = r.credits;
  const completedRaw = r.completed;

  if (!title && !code) errors.push({ code: "course_required", message: "Course name or code is required" });
  if (!term) errors.push({ code: "term_required", message: "Term is required" });

  let termStartDate: string | null = null;
  if (rawDate) {
    const m = rawDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const d = m ? new Date(`${rawDate}T00:00:00Z`) : null;
    if (!m || !d || isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== rawDate) {
      errors.push({ code: "bad_date", message: `"${rawDate}" is not a date (use YYYY-MM-DD)`, params: { value: rawDate } });
    } else termStartDate = rawDate;
  }

  let finalPercent = parseNumber(percentRaw);
  if (finalPercent !== null && (isNaN(finalPercent) || finalPercent < 0 || finalPercent > 100)) {
    errors.push({ code: "bad_percent", message: `Percent must be a number from 0 to 100 (got "${txt(percentRaw, 20)}")`, params: { value: txt(percentRaw, 20) } });
    finalPercent = null;
  } else if (finalPercent !== null) finalPercent = Math.round(finalPercent * 100) / 100;

  let letterGrade: string | null = null;
  if (letterRaw) {
    letterGrade = parseLetter(letterRaw);
    if (!letterGrade) errors.push({ code: "bad_letter", message: `"${letterRaw}" is not a letter grade (A, B, C, D or F, with + or - allowed)`, params: { value: letterRaw } });
  }
  if (finalPercent === null && !letterRaw && !errors.some((e) => e.code === "bad_percent")) {
    errors.push({ code: "grade_required", message: "A percent or a letter grade is required" });
  }
  if (finalPercent !== null && letterGrade && percentToLetterGrade(finalPercent) !== letterGrade.charAt(0)) {
    warnings.push({ code: "letter_mismatch", message: `Letter ${letterGrade} doesn't match ${finalPercent}% (${percentToLetterGrade(finalPercent)}); the GPA uses the percent`, params: { letter: letterGrade, percent: finalPercent, expected: percentToLetterGrade(finalPercent) ?? "" } });
  }

  let credits = parseNumber(creditsRaw);
  if (credits !== null && (isNaN(credits) || credits < 0 || credits > 1000)) {
    errors.push({ code: "bad_credits", message: `Credits must be 0 or more (got "${txt(creditsRaw, 20)}")`, params: { value: txt(creditsRaw, 20) } });
    credits = null;
  }

  const completed = parseBool(completedRaw);
  if (completed === null) errors.push({ code: "bad_completed", message: `Completed must be yes or no (got "${txt(completedRaw, 20)}")`, params: { value: txt(completedRaw, 20) } });

  return {
    fields: {
      title: title || code || "",
      code,
      term,
      schoolYear,
      termStartDate,
      finalPercent,
      letterGrade,
      credits,
      completed: completed ?? true,
      sourceInstitution: txt(r.sourceInstitution ?? r.source, 200) || null,
      note: txt(r.note, 500) || null,
    },
    errors,
    warnings,
  };
}

/** Database row values for a checked prior grade (keys as the SQL trigger computes them). */
export function priorRowValues(f: PriorFields, who: { studentId: string | null; pendingEmail: string | null }) {
  return {
    student_id: who.studentId,
    pending_email: who.studentId ? null : normEmail(who.pendingEmail),
    student_key: studentKey(who.studentId, who.pendingEmail),
    course_title: f.title,
    course_code: f.code,
    course_key: courseKey(f.code, f.title),
    term_name: f.term,
    school_year: f.schoolYear,
    term_key: termKey(f.term, f.schoolYear),
    term_start_date: f.termStartDate,
    final_percent: f.finalPercent,
    letter_grade: f.letterGrade,
    credits: f.credits,
    completed: f.completed,
    source_institution: f.sourceInstitution,
    note: f.note,
  };
}

/** Is this account a student of the school (active school or membership)? */
export async function isStudentOfSchool(studentId: string, schoolId: string): Promise<boolean> {
  const { schoolIds } = await studentSchoolIds(studentId);
  return schoolIds.includes(schoolId);
}
