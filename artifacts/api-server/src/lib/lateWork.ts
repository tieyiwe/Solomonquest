import { must, mustIfThere } from "./must";
import { supabaseAdmin } from "./supabase";

/**
 * Late-work rules and per-student extensions (late-work-and-alerts.sql).
 *
 * Effective due date for a student = the later of the assignment's due_date
 * and their extension's extended_due_at, if they have one (an assignment
 * without a due_date can't be handed in late). Lateness is measured against
 * the effective due date. The hard cutoff (late_cutoff_at) is pushed out to
 * the extended due date when an extension is later than the cutoff.
 *
 * Penalty = min(late_penalty_per_day * ceil(days late), late_penalty_max),
 * or 0 when the extension waives it. `submissions.grade` stores the score
 * after the penalty (what counts everywhere); `raw_grade` keeps the score
 * the teacher entered and `late_penalty_percent` the % deducted.
 *
 * Every reader tolerates the migration not having been applied yet: the
 * columns are then simply absent from `select("*")` rows and the extension
 * lookups return nothing, so behaviour falls back to "no late rules".
 */

export interface LatePolicy {
  allowLateSubmissions: boolean;
  latePenaltyPerDay: number;
  latePenaltyMax: number;
  lateCutoffAt: string | null;
}

export interface Extension {
  id: string;
  assignmentId: string;
  studentId: string;
  extendedDueAt: string;
  waivePenalty: boolean;
  reason: string | null;
  grantedBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** True when late-work-and-alerts.sql has been applied (the row has the column). */
export function hasLateColumns(assignment: Record<string, unknown> | null | undefined): boolean {
  return !!assignment && "allow_late_submissions" in assignment;
}

function num(v: unknown, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function latePolicyOf(a: Record<string, unknown>): LatePolicy {
  return {
    allowLateSubmissions: a.allow_late_submissions !== false,
    latePenaltyPerDay: num(a.late_penalty_per_day, 0),
    latePenaltyMax: num(a.late_penalty_max, 100),
    lateCutoffAt: (a.late_cutoff_at as string | null) ?? null,
  };
}

export function mapExtension(r: Record<string, unknown>): Extension {
  return {
    id: r.id as string,
    assignmentId: r.assignment_id as string,
    studentId: r.student_id as string,
    extendedDueAt: r.extended_due_at as string,
    waivePenalty: r.waive_penalty === true,
    reason: (r.reason as string | null) ?? null,
    grantedBy: (r.granted_by as string | null) ?? null,
    createdAt: (r.created_at as string | null) ?? null,
    updatedAt: (r.updated_at as string | null) ?? null,
  };
}

/**
 * An extension lookup that failed must not read as "no extension": the
 * student was refused at the original deadline, or marked down for work
 * handed in on time. Only a table that isn't there yet means none.
 */
function readable(error: { code?: string; message: string } | null): boolean {
  if (!error) return true;
  if (error.code === "42P01" || error.code === "PGRST205") return false;
  throw new Error(error.message);
}

/** One student's extensions for these assignments, keyed by assignment id. */
export async function getStudentExtensions(studentId: string, assignmentIds: string[]): Promise<Map<string, Extension>> {
  const map = new Map<string, Extension>();
  if (!studentId || assignmentIds.length === 0) return map;
  for (let i = 0; i < assignmentIds.length; i += 200) {
    const { data, error } = await supabaseAdmin
      .from("assignment_extensions")
      .select("*")
      .eq("student_id", studentId)
      .in("assignment_id", assignmentIds.slice(i, i + 200));
    if (!readable(error)) return map;
    for (const r of data ?? []) map.set(r.assignment_id as string, mapExtension(r));
  }
  return map;
}

/** Every student's extensions for these assignments, keyed `${assignmentId}:${studentId}`. */
export async function getExtensionsForAssignments(assignmentIds: string[]): Promise<Map<string, Extension>> {
  const map = new Map<string, Extension>();
  for (let i = 0; i < assignmentIds.length; i += 200) {
    const { data, error } = await supabaseAdmin
      .from("assignment_extensions")
      .select("*")
      .in("assignment_id", assignmentIds.slice(i, i + 200));
    if (!readable(error)) return map;
    for (const r of data ?? []) map.set(`${r.assignment_id}:${r.student_id}`, mapExtension(r));
  }
  return map;
}

export async function getExtension(assignmentId: string, studentId: string): Promise<Extension | null> {
  // A failure isn't "no extension": the work was marked late and lost points.
  const data = mustIfThere(await supabaseAdmin
    .from("assignment_extensions")
    .select("*")
    .eq("assignment_id", assignmentId)
    .eq("student_id", studentId)
    .maybeSingle());
  return data ? mapExtension(data) : null;
}

export function effectiveDueDate(dueDate: string | null | undefined, ext: Extension | null | undefined): string | null {
  if (!ext) return dueDate ?? null;
  // An extension is more time, never less: when the whole class is given
  // longer than it, the class's date counts. When the class has no deadline
  // (it was taken off, or never set) the student's own date is only a date to
  // aim at: once it is over there is nothing to be late for.
  if (!dueDate && Date.parse(ext.extendedDueAt) <= Date.now()) return null;
  return dueDate && Date.parse(dueDate) > Date.parse(ext.extendedDueAt) ? dueDate : ext.extendedDueAt;
}

export function minutesLate(submittedAt: string | Date | null | undefined, effectiveDue: string | null): number {
  if (!submittedAt || !effectiveDue) return 0;
  const diff = new Date(submittedAt).getTime() - new Date(effectiveDue).getTime();
  return diff > 0 ? Math.ceil(diff / 60000) : 0;
}

export function daysLateFromMinutes(mins: number): number {
  return mins > 0 ? Math.ceil(mins / 1440) : 0;
}

export function penaltyPercent(policy: LatePolicy, mins: number, waived: boolean): number {
  if (waived || mins <= 0) return 0;
  const raw = policy.latePenaltyPerDay * daysLateFromMinutes(mins);
  return Math.max(0, Math.min(raw, policy.latePenaltyMax, 100));
}

export function applyPenalty(rawGrade: number, pct: number): number {
  return Math.round(rawGrade * (1 - pct / 100) * 100) / 100;
}

/** The cutoff that applies to this student (extension pushes it out). */
export function effectiveCutoff(policy: LatePolicy, ext: Extension | null | undefined): string | null {
  if (!policy.lateCutoffAt) return null;
  if (ext && new Date(ext.extendedDueAt).getTime() > new Date(policy.lateCutoffAt).getTime()) return ext.extendedDueAt;
  return policy.lateCutoffAt;
}

/** May this student hand in now? Returns a refusal reason, or null. */
export function submissionRefusal(
  assignment: Record<string, unknown>,
  ext: Extension | null,
  now: Date = new Date()
): string | null {
  if (!hasLateColumns(assignment)) return null;
  const policy = latePolicyOf(assignment);
  const due = effectiveDueDate(assignment.due_date as string | null, ext);
  const cutoff = effectiveCutoff(policy, ext);
  if (cutoff && now.getTime() > new Date(cutoff).getTime()) {
    return "The deadline for this assignment has passed and submissions are closed.";
  }
  if (!policy.allowLateSubmissions && due && now.getTime() > new Date(due).getTime()) {
    return "This assignment does not accept late submissions.";
  }
  return null;
}

/** camelCase late-policy fields for API responses. */
export function latePolicyFields(a: Record<string, unknown>) {
  const p = latePolicyOf(a);
  return {
    allowLateSubmissions: p.allowLateSubmissions,
    latePenaltyPerDay: p.latePenaltyPerDay,
    latePenaltyMax: p.latePenaltyMax,
    lateCutoffAt: p.lateCutoffAt,
  };
}

/** camelCase lateness fields of a submission row. */
export function submissionLateFields(s: Record<string, unknown>) {
  const mins = num(s.minutes_late, 0);
  return {
    submittedLate: s.submitted_late === true,
    minutesLate: mins,
    daysLate: daysLateFromMinutes(mins),
    rawGrade: (s.raw_grade as number | null) ?? null,
    latePenaltyPercent: num(s.late_penalty_percent, 0),
  };
}

/**
 * Parses late-policy settings from a create/update body (accepts snake_case
 * and camelCase, like the rest of the assignment routes). Returns only the
 * keys present, or an error string.
 */
export function parseLatePolicyInput(body: Record<string, unknown>): { updates: Record<string, unknown>; error: string | null } {
  const updates: Record<string, unknown> = {};
  const pick = (a: string, b: string) => (body[a] !== undefined ? body[a] : body[b]);

  const allow = pick("allow_late_submissions", "allowLateSubmissions");
  if (allow !== undefined) {
    if (typeof allow !== "boolean") return { updates, error: "allow_late_submissions must be true or false" };
    updates.allow_late_submissions = allow;
  }
  // Blank per-day penalty = none (0); blank maximum = no cap (100).
  for (const [snake, camel, label, blank] of [
    ["late_penalty_per_day", "latePenaltyPerDay", "Penalty per day", 0],
    ["late_penalty_max", "latePenaltyMax", "Maximum penalty", 100],
  ] as const) {
    const v = pick(snake, camel);
    if (v === undefined) continue;
    const n = v === null || v === "" ? blank : Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 100) return { updates, error: `${label} must be between 0 and 100` };
    updates[snake] = n;
  }
  const cutoff = pick("late_cutoff_at", "lateCutoffAt");
  if (cutoff !== undefined) {
    if (cutoff === null || cutoff === "") updates.late_cutoff_at = null;
    else if (typeof cutoff !== "string" || isNaN(Date.parse(cutoff))) return { updates, error: "late_cutoff_at must be a valid date" };
    else updates.late_cutoff_at = new Date(cutoff).toISOString();
  }
  return { updates, error: null };
}

type Row = Record<string, unknown>;

/** A mark (as given, before a penalty) is there to take a penalty off. */
const marked = (sub: Row) => sub.raw_grade != null && sub.grade != null;

/**
 * What a rule or date changed after the work was handed in may still do to a
 * mark (owner's decision, 2026-12-30): lower or drop its penalty, never raise
 * it or add one. The same for how late the work counts as.
 */
export function inTheirFavour(sub: Row, mins: number, pct: number): { mins: number; pct: number } {
  return { mins: Math.min(mins, num(sub.minutes_late, 0)), pct: sub.grade != null ? Math.min(pct, num(sub.late_penalty_percent, 0)) : pct };
}

const asOnTranscript = (grade: unknown, submissionId: string) => supabaseAdmin.from("transcripts").update({ grade: String(grade) }).eq("submission_id", submissionId);

/** The transcript's row follows the mark, tried twice; throws when it can't. */
async function writeTranscript(grade: unknown, submissionId: string): Promise<void> {
  const failed = (await asOnTranscript(grade, submissionId)).error && (await asOnTranscript(grade, submissionId)).error;
  if (failed) throw new Error(`the transcript keeps the old grade: ${failed.message}`);
}

/**
 * Recomputes one submission's lateness (and, if already graded, its
 * penalised grade + transcript row) after an extension changes. Throws when
 * that couldn't be done: the mark would keep the old penalty without a word.
 * `mayRise`: time was taken back from the student. Otherwise they were given
 * some, and a class rule made stricter since doesn't get in that way.
 */
export async function recomputeSubmissionLateness(assignmentId: string, studentId: string, mayRise: boolean): Promise<void> {
  const [assignment, sub] = (await Promise.all([
    supabaseAdmin.from("assignments").select("*").eq("id", assignmentId).maybeSingle(),
    supabaseAdmin.from("submissions").select("*").eq("assignment_id", assignmentId).eq("student_id", studentId).maybeSingle(),
  ])).map(must);
  if (!assignment || !sub || !hasLateColumns(assignment) || !("raw_grade" in sub)) return;
  if (sub.status !== "submitted" && sub.status !== "graded") return;

  const ext = await getExtension(assignmentId, studentId);
  let mins = minutesLate(sub.submitted_at as string | null, effectiveDueDate(assignment.due_date as string | null, ext));
  let pct = penaltyPercent(latePolicyOf(assignment), mins, ext?.waivePenalty === true);
  if (!mayRise) ({ mins, pct } = inTheirFavour(sub, mins, pct));
  const updates: Row = { submitted_late: mins > 0, minutes_late: mins };
  if (marked(sub)) {
    updates.late_penalty_percent = pct;
    updates.grade = applyPenalty(Number(sub.raw_grade), pct);
  }

  must(await supabaseAdmin.from("submissions").update(updates).eq("id", sub.id as string));
  if (updates.grade !== undefined) await writeTranscript(updates.grade, sub.id as string);
}

/** A mark whose late penalty was lowered: the percent before and now. */
export interface LoweredPenalty { submissionId: string; studentId: string; from: number; to: number }

/** The part of an assignment a penalty is worked out from. */
export const LATE_RULE_COLUMNS = ["due_date", "allow_late_submissions", "late_penalty_per_day", "late_penalty_max"];

/**
 * After the class's due date or late rules changed: every penalty is worked
 * out again, only in the student's favour (inTheirFavour), on the mark and on
 * the transcript. `before` is the assignment as it was. Safe to run again;
 * throws when some could not be done, and doing it again does the rest.
 *
 * "Late work isn't accepted" says nothing about the late work already let in
 * (the page sends a penalty of 0 with it): then only the date counts.
 */
export async function lowerLatePenalties(before: Row, assignment: Row): Promise<LoweredPenalty[]> {
  const lowered: LoweredPenalty[] = [];
  if (!hasLateColumns(assignment)) return lowered;
  const rule = assignment.allow_late_submissions !== false ? assignment : before.allow_late_submissions !== false ? before : null;
  const id = assignment.id as string;

  const redo = async (first: Row, ext: Extension | null, onTranscript: unknown): Promise<void> => {
    let sub: Row | null = first;
    for (let tries = 0; sub && tries < 4; tries++) {
      const now = minutesLate(sub.submitted_at as string | null, effectiveDueDate(assignment.due_date as string | null, ext));
      const kept = num(sub.late_penalty_percent, 0);
      const { mins, pct } = inTheirFavour(sub, now, rule ? penaltyPercent(latePolicyOf(rule), now, ext?.waivePenalty === true) : now > 0 && !ext?.waivePenalty ? kept : 0);
      const lower = marked(sub) && pct < kept;
      const grade = lower ? applyPenalty(Number(sub.raw_grade), pct) : sub.grade;
      if (lower || mins !== num(sub.minutes_late, 0)) {
        // Only over what was read: handed in or marked again meanwhile, it is looked at anew.
        let write = supabaseAdmin.from("submissions").update({ submitted_late: mins > 0, minutes_late: mins, ...(lower ? { late_penalty_percent: pct, grade } : {}) }).eq("id", sub.id as string);
        for (const c of ["submitted_at", "graded_at"]) write = sub[c] ? write.eq(c, sub[c] as string) : write.is(c, null);
        if (!must(await write.select("id").maybeSingle())) {
          sub = must(await supabaseAdmin.from("submissions").select("*").eq("id", sub.id as string).maybeSingle()) as Row | null;
          continue;
        }
        if (lower) lowered.push({ submissionId: sub.id as string, studentId: sub.student_id as string, from: kept, to: pct });
      }
      // Also one a try before this left behind.
      if (marked(sub) && (lower || (onTranscript != null && Number(onTranscript) !== Number(grade)))) await writeTranscript(grade, sub.id as string);
      return;
    }
    if (sub) throw new Error("a mark kept changing while its late penalty was worked out");
  };

  let failed: unknown = null;
  for (let after = "00000000-0000-0000-0000-000000000000"; ; ) {
    const subs: Row[] = must(await supabaseAdmin.from("submissions").select("*").eq("assignment_id", id).in("status", ["submitted", "graded"]).gt("id", after).order("id").limit(200)) ?? [];
    if (!subs.length || !("raw_grade" in subs[0])) break;
    const [exts, rows] = await Promise.all([
      supabaseAdmin.from("assignment_extensions").select("*").eq("assignment_id", id).in("student_id", subs.map((x) => x.student_id as string)).then(mustIfThere),
      supabaseAdmin.from("transcripts").select("submission_id, grade").in("submission_id", subs.map((x) => x.id as string)).then(must),
    ]);
    const extOf = new Map((exts ?? []).map((r: Row) => [r.student_id, mapExtension(r)]));
    const shown = new Map((rows ?? []).map((r: Row) => [r.submission_id, r.grade]));
    for (let i = 0; i < subs.length; i += 20) {
      const done = await Promise.allSettled(subs.slice(i, i + 20).map((x) => redo(x, extOf.get(x.student_id) ?? null, shown.get(x.id))));
      failed ??= done.find((d) => d.status === "rejected")?.reason ?? null;
    }
    // The database isn't answering: not two hundred more tries for each page.
    if (failed || subs.length < 200) break;
    after = subs[subs.length - 1].id as string;
  }
  if (failed) throw Object.assign(failed as Error, { lowered });
  return lowered;
}
