import { supabaseAdmin } from "./supabase";
import { must } from "./must";
import { checkCourseEligibility, getCertificateSettings } from "./certificates";

/**
 * PREREQUISITES (owner's request, 2026-12-27; prerequisites.sql)
 * =============================================================
 * A program can require another program of the same school, and a stand-alone
 * course another course. A course inside a program has none of its own: people
 * join the program, and the program's prerequisite is the one that counts.
 *
 * Completed = a valid certificate for it (never one the school revoked), or everything in it graded at the
 * school's pass mark (the certificate rule, lib/certificates.ts); a program:
 * its certificate, or every published course of it completed.
 *
 * `canApprove`: the school may let in someone who hasn't completed it. Each
 * way in asks for that decision by name (code "prerequisite_missing",
 * canOverride) and sends `prerequisiteOverride: true` once it is made. When
 * the school didn't allow it, nobody gets past, admins included.
 *
 * Every lookup throws when it can't be read: the caller answers "try again".
 */
export interface Prerequisite {
  kind: "program" | "course";
  /** What must be completed first. */
  id: string;
  name: string;
  /** What it is needed for. */
  forId: string;
  forName: string;
  canApprove: boolean;
}

type Row = Record<string, unknown>;
const TABLES = { program: ["programs", "prerequisite_program_id", "name"], course: ["courses", "prerequisite_course_id", "title"] } as const;

async function byId(kind: Prerequisite["kind"], ids: readonly string[]): Promise<Map<string, Row>> {
  const out = new Map<string, Row>();
  const wanted = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < wanted.length; i += 150) {
    // "*": the columns may not be there yet (prerequisites.sql).
    const rows = must(await supabaseAdmin.from(TABLES[kind][0]).select("*").in("id", wanted.slice(i, i + 150)));
    for (const r of rows ?? []) out.set((r as Row).id as string, r as Row);
  }
  return out;
}

/** The prerequisites of these rows (as read with "*"), by the id of what needs them. */
export async function prerequisitesOf(kind: Prerequisite["kind"], rows: readonly Row[]): Promise<Map<string, Prerequisite>> {
  const [, col, label] = TABLES[kind];
  const having = rows.filter((r) => r[col] && !(kind === "course" && r.program_id));
  const needed = having.length ? await byId(kind, having.map((r) => r[col] as string)) : new Map<string, Row>();
  const out = new Map<string, Prerequisite>();
  for (const r of having) {
    const n = needed.get(r[col] as string);
    if (n) out.set(r.id as string, { kind, id: n.id as string, name: String(n[label] ?? ""), forId: r.id as string, forName: String(r[label] ?? ""), canApprove: r.prerequisite_approval !== false });
  }
  return out;
}

/** What a page shows about it. */
export function publicPrerequisite(p: Prerequisite | undefined | null) {
  return p ? { kind: p.kind, name: p.name, canApprove: p.canApprove } : null;
}

async function certificateStates(studentId: string, col: "course_id" | "program_id", id: string): Promise<string[]> {
  let q = supabaseAdmin.from("certificates").select("status").eq("student_id", studentId).eq(col, id);
  // A course's certificate may name its program too: only the program's own counts for the program.
  if (col === "program_id") q = q.is("course_id", null);
  return (must(await q.limit(50)) ?? []).map((c) => c.status as string);
}

async function completedCourse(studentId: string, courseId: string, pass: number): Promise<boolean> {
  const held = await certificateStates(studentId, "course_id", courseId);
  // One the school revoked is a "no", whatever the grades still say.
  return held.includes("valid") || (!held.length && (await checkCourseEligibility(studentId, courseId, pass)).eligible);
}

async function completed(p: Prerequisite, studentId: string, pass: number): Promise<boolean> {
  if (p.kind === "course") return completedCourse(studentId, p.id, pass);
  const held = await certificateStates(studentId, "program_id", p.id);
  if (held.length) return held.includes("valid");
  const courses = must(await supabaseAdmin.from("courses").select("id").eq("program_id", p.id).eq("is_published", true)) ?? [];
  for (const c of courses) if (!(await completedCourse(studentId, c.id as string, pass))) return false;
  return courses.length > 0;
}

/**
 * What this person still has to complete before joining these programs and
 * courses (a course of a program counts as its program). `studentId` null: no
 * account, so nothing completed. Nothing is asked again of someone already in.
 */
export async function missingPrerequisites(target: { schoolId: string; programIds?: readonly (string | null | undefined)[]; courseIds?: readonly string[]; studentId: string | null }): Promise<Prerequisite[]> {
  const courses = await byId("course", target.courseIds ?? []);
  const programs = await byId("program", [...(target.programIds ?? []), ...[...courses.values()].map((c) => c.program_id)].filter(Boolean) as string[]);
  const needed = [...(await prerequisitesOf("program", [...programs.values()])).values(), ...(await prerequisitesOf("course", [...courses.values()])).values()];
  if (!needed.length || !target.studentId) return needed;
  const pass = (await getCertificateSettings(target.schoolId)).passPercent;
  const out: Prerequisite[] = [];
  for (const p of needed) {
    const inIt = p.kind === "course" ? [p.forId] : (must(await supabaseAdmin.from("courses").select("id").eq("program_id", p.forId)) ?? []).map((c) => c.id as string);
    const already = inIt.length ? must(await supabaseAdmin.from("course_enrollments").select("course_id").eq("student_id", target.studentId).eq("status", "active").in("course_id", inIt.slice(0, 500)).limit(1)) : [];
    if (!already?.length && !(await completed(p, target.studentId, pass))) out.push(p);
  }
  return out;
}

/** The refusal for the first of them the school hasn't decided about, or null: they may come in. */
export function prerequisiteRefusal(missing: readonly Prerequisite[], approved: boolean) {
  const p = missing.find((m) => !m.canApprove) ?? (approved ? undefined : missing[0]);
  if (!p) return null;
  return {
    status: 409,
    body: {
      code: "prerequisite_missing",
      error: `${p.name} must be completed before joining ${p.forName}.`,
      canOverride: missing.every((m) => m.canApprove),
      prerequisite: { kind: p.kind, name: p.name, forName: p.forName },
    },
  };
}

export const PREREQUISITE_LOOKUP_FAILED = { code: "lookup_failed", error: "Couldn't check the prerequisite right now. Try again in a moment." };

/**
 * The prerequisite fields of a program or course form, checked: another one of
 * the same school, never itself, never in a circle (A needs B needs A lets
 * nobody into either). Only what was sent is returned.
 */
export async function readPrerequisite(kind: Prerequisite["kind"], body: Row, target: { id: string | null; schoolId: string | null }): Promise<{ ok: true; updates: Row } | { ok: false; error: string }> {
  const [, col] = TABLES[kind];
  const wanted = body[kind === "program" ? "prerequisiteProgramId" : "prerequisiteCourseId"];
  const approval = body.prerequisiteApproval;
  const updates: Row = {};
  if (approval !== undefined && approval !== null) {
    if (typeof approval !== "boolean") return { ok: false, error: "prerequisiteApproval must be true or false" };
    updates.prerequisite_approval = approval;
  }
  if (wanted === undefined) return { ok: true, updates };
  if (wanted === null || wanted === "") return { ok: true, updates: { ...updates, [col]: null } };
  const bad = { ok: false as const, error: kind === "program" ? "Choose a program of this school as the prerequisite" : "Choose a course of this school as the prerequisite" };
  if (typeof wanted !== "string" || !/^[0-9a-f-]{36}$/i.test(wanted)) return bad;
  let at: string | null = wanted;
  const seen = new Set<string>(target.id ? [target.id] : []);
  for (let first = true; at; first = false) {
    if (seen.has(at)) return { ok: false, error: "A prerequisite can't lead back to itself. Choose another one." };
    seen.add(at);
    const row: Row | undefined = (await byId(kind, [at])).get(at);
    if (first && (!row || row.school_id !== target.schoolId || row.deleted_at)) return bad;
    at = (row?.[col] as string | null | undefined) ?? null;
  }
  return { ok: true, updates: { ...updates, [col]: wanted } };
}

/** prerequisites.sql hasn't run. */
export function prerequisiteSetupMissing(err: { message?: string } | null | undefined): boolean {
  return /prerequisite_/.test(err?.message ?? "") && /does not exist|schema cache|Could not find/i.test(err?.message ?? "");
}
export const PREREQUISITE_SETUP = { code: "setup_missing", error: "Prerequisites aren't set up on this platform yet. Run prerequisites.sql, then try again." };
