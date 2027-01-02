import { learnerIdOf } from "./assistContext";
import { supabaseAdmin } from "./supabase";
import { hiddenIndex, withoutHiddenCourses } from "./deletedPrograms";

// A school id no school has: "no school" matches nothing (an empty string is not a uuid and errors).
const NO_SCHOOL = "00000000-0000-0000-0000-000000000000";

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
  if (role !== "parent") return [learnerIdOf(userId)];
  const { data, error } = await supabaseAdmin.from("parent_student_links").select("student_id").eq("parent_id", userId);
  if (error) throw new Error(error.message);
  return (data ?? []).map((l) => l.student_id as string);
}

/**
 * Course ids with an active enrolment of any of `studentIds`; with
 * `schoolId`, only that school's courses (someone who studies in two schools
 * sees each school's courses while working in it).
 */
export async function activeCourseIdsOf(studentIds: readonly string[], schoolId?: string | null): Promise<Set<string>> {
  const ids = [...new Set(studentIds.filter(Boolean).map(learnerIdOf))];
  if (ids.length === 0) return new Set();
  const { data, error } = await supabaseAdmin.from("course_enrollments").select("course_id").in("student_id", ids).eq("status", "active");
  if (error) throw new Error(error.message);
  // Never the courses of a program in Deleted programs: hidden from everyone.
  const courseIds = [...new Set((await withoutHiddenCourses(data ?? [])).map((e) => e.course_id as string))];
  if (schoolId === undefined || courseIds.length === 0) return new Set(courseIds);
  const out = new Set<string>();
  for (let i = 0; i < courseIds.length; i += 150) {
    const { data: here, error: cErr } = await supabaseAdmin.from("courses").select("id").in("id", courseIds.slice(i, i + 150)).eq("school_id", schoolId ?? NO_SCHOOL);
    if (cErr) throw new Error(cErr.message);
    for (const c of here ?? []) out.add(c.id as string);
  }
  return out;
}

/**
 * Has this person ever studied in this school: a course taken (dropped or
 * finished ones too), a certificate, or something to pay? A staff member who
 * did keeps the student pages in their menu (their grades, what they owe).
 */
export async function hasStudiedIn(userId: string, schoolId: string): Promise<boolean> {
  const found = await Promise.all([
    supabaseAdmin.from("course_enrollments").select("course_id, courses!inner(school_id)").eq("student_id", userId).eq("courses.school_id", schoolId).limit(1),
    supabaseAdmin.from("certificates").select("id").eq("student_id", userId).eq("school_id", schoolId).limit(1),
    supabaseAdmin.from("tuition_payments").select("id").eq("student_id", userId).eq("school_id", schoolId).limit(1),
    supabaseAdmin.from("tuition_ledger_entries").select("id").eq("student_id", userId).eq("school_id", schoolId).limit(1),
  ]);
  for (const { error } of found) if (error) throw new Error(error.message);
  return found.some(({ data }) => (data ?? []).length > 0);
}

/**
 * True when `userId` still takes a course of `programId` in the program's
 * own school: an active enrolment in one of its courses, and the program is
 * not in Deleted programs. A student dropped from every course of the
 * program, or whose course was moved out of it, no longer takes it.
 */
export async function takesProgram(userId: string | null | undefined, programId: string | null | undefined): Promise<boolean> {
  if (!userId || !programId) return false;
  return (await whoTakesProgram(programId, [learnerIdOf(userId)])).has(userId);
}

/** Does `userId` teach a course of the program (in the program's own school)? */
export async function teachesInProgram(userId: string, programId: string): Promise<boolean> {
  if ((await hiddenIndex()).programIds.has(programId)) return false;
  const { data, error } = await supabaseAdmin
    .from("courses")
    .select("id, programs!inner(school_id), school_id")
    .eq("program_id", programId)
    .eq("teacher_id", userId);
  if (error) throw new Error(error.message);
  return ((data ?? []) as unknown as { school_id: string; programs: { school_id: string } }[]).some((c) => c.programs.school_id === c.school_id);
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

/**
 * The course, when it belongs to the school the caller is working in (their
 * active school; a super admin: any school). Null when it doesn't exist or is
 * another school's. One account can teach or study in several schools, and
 * being the teacher of record, or enrolled, is a tie to a course wherever the
 * person is working: every course route checks this first, so another
 * school's course is reached only from that school (and shows up under its
 * name in the header).
 */
export async function courseHere(
  courseId: string | null | undefined,
  req: { userRole?: string; schoolId?: string },
): Promise<{ id: string; school_id: string | null; teacher_id: string | null } | null> {
  if (!courseId) return null;
  const { data, error } = await supabaseAdmin.from("courses").select("id, school_id, teacher_id").eq("id", courseId).maybeSingle();
  if (error || !data) return null;
  if (req.userRole === "super_admin") return data as { id: string; school_id: string | null; teacher_id: string | null };
  return req.schoolId && data.school_id === req.schoolId ? (data as { id: string; school_id: string | null; teacher_id: string | null }) : null;
}
