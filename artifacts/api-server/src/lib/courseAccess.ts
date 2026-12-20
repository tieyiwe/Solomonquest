import { supabaseAdmin } from "./supabase";
import { hiddenIndex } from "./deletedPrograms";

/**
 * COURSE MEMBERSHIP
 * =================
 * A student (or a staff member taking a course) sees a course only through an
 * ACTIVE row in course_enrollments: a "dropped" row keeps the history (their
 * submissions and grades stay on their transcript) but opens nothing. A
 * parent sees what their linked children take. These helpers answer that
 * question in one place; the school question ("is this person a <role> of
 * this school?") stays with lib/tenant.ts.
 *
 * Lookups that fail throw, like the tenant helpers: the caller answers 503
 * rather than guess.
 */

/** The students whose courses `userId` sees: themselves, or a parent's linked children. */
export async function learnersOf(userId: string, role: string | null | undefined): Promise<string[]> {
  if (role !== "parent") return [userId];
  const { data, error } = await supabaseAdmin.from("parent_student_links").select("student_id").eq("parent_id", userId);
  if (error) throw new Error(error.message);
  return (data ?? []).map((l) => l.student_id as string);
}

/** Course ids with an active enrolment of any of `studentIds`. */
export async function activeCourseIdsOf(studentIds: readonly string[]): Promise<Set<string>> {
  const ids = [...new Set(studentIds.filter(Boolean))];
  if (ids.length === 0) return new Set();
  const { data, error } = await supabaseAdmin.from("course_enrollments").select("course_id").in("student_id", ids).eq("status", "active");
  if (error) throw new Error(error.message);
  return new Set((data ?? []).map((e) => e.course_id as string));
}

/**
 * True when `userId` still takes a course of `programId` in the program's
 * own school: an active enrolment in one of its courses, and the program is
 * not in Deleted programs. A student dropped from every course of the
 * program, or whose course was moved out of it, no longer takes it.
 */
export async function takesProgram(userId: string | null | undefined, programId: string | null | undefined): Promise<boolean> {
  if (!userId || !programId) return false;
  return (await whoTakesProgram(programId, [userId])).has(userId);
}

/** takesProgram for many people at once: those of `userIds` who take the program. */
export async function whoTakesProgram(programId: string, userIds: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length === 0 || (await hiddenIndex()).programIds.has(programId)) return out;
  const { data: program, error: pErr } = await supabaseAdmin.from("programs").select("school_id").eq("id", programId).maybeSingle();
  if (pErr) throw new Error(pErr.message);
  if (!program) return out;
  const { data: courses, error: cErr } = await supabaseAdmin
    .from("courses")
    .select("id")
    .eq("program_id", programId)
    .eq("school_id", program.school_id as string);
  if (cErr) throw new Error(cErr.message);
  const courseIds = (courses ?? []).map((c) => c.id as string);
  if (courseIds.length === 0) return out;
  for (let i = 0; i < ids.length; i += 150) {
    const { data: enr, error: eErr } = await supabaseAdmin
      .from("course_enrollments")
      .select("student_id")
      .eq("status", "active")
      .in("course_id", courseIds)
      .in("student_id", ids.slice(i, i + 150));
    if (eErr) throw new Error(eErr.message);
    for (const e of enr ?? []) out.add(e.student_id as string);
  }
  return out;
}
