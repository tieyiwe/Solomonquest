import { supabaseAdmin } from "./supabase";
import { must } from "./must";

/**
 * STUDENTS WHO LEFT A COURSE (course-leavers.sql)
 * ==============================================
 * A teacher sees the grades and the work of the students who take the course
 * now. For a year, what somebody who left had that day can be looked at in the
 * gradebook ("Students who left"): a copy, read only. Admins keep their usual
 * access to the records themselves.
 */

/** How long a teacher can look at the grades of a student who left; the daily cleanup deletes the copy after it. */
export const LEAVER_GRADES_DAYS = 365;
const oldest = (): string => new Date(Date.now() - LEAVER_GRADES_DAYS * 86_400_000).toISOString();

type DbError = { code?: string; message: string } | null;
const notSetUp = (e: DbError): boolean => !!e && (e.code === "42P01" || e.code === "PGRST205");

/** Every row for these ids. Throws: half a list would say of somebody in the course that they left it. */
async function allFor<T>(ids: readonly string[], make: (part: string[], from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  const unique = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 150) {
    for (let from = 0; ; from += 1000) {
      const rows = must(await make(unique.slice(i, i + 150), from, from + 999)) ?? [];
      out.push(...rows);
      if (rows.length < 1000) break;
    }
  }
  return out;
}

/**
 * "Does this student take this course now?", for a list a TEACHER is about to
 * see (submissions, attempts, averages). Always yes for an admin. Throws when
 * it can't be read: never everyone.
 */
export async function studentsNow(role: string | null | undefined, courseIds: string[]): Promise<(courseId: unknown, studentId: unknown) => boolean> {
  if (role !== "teacher") return () => true;
  const rows = await allFor<{ course_id: string; student_id: string }>(courseIds, (part, from, to) =>
    supabaseAdmin.from("course_enrollments").select("course_id, student_id").in("course_id", part).eq("status", "active").order("course_id").order("student_id").range(from, to)
  );
  const now = new Set(rows.map((r) => `${r.course_id}:${r.student_id}`));
  return (courseId, studentId) => now.has(`${courseId}:${studentId}`);
}

/**
 * The first `limit` rows that pass `keep`, read 200 at a time in the query's
 * order. Cut first and left out after, a short list ("the 5 newest to grade")
 * was empty while the newest were all by students who left.
 */
export async function firstKept<T>(
  limit: number,
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
  keep: (row: T) => boolean
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; out.length < limit; from += 200) {
    const rows = (must((await page(from, from + 199)) as { data: T[] | null; error: { message: string } | null }) ?? []) as T[];
    out.push(...rows.filter(keep));
    if (rows.length < 200) break;
  }
  return out.slice(0, limit);
}

/** The refusal for a teacher opening or marking the work of someone who left. */
export const STUDENT_LEFT = { code: "student_left", error: "This student is no longer in the course. Their grades are under Students who left, in the gradebook." } as const;

export async function teacherOfFormerStudent(role: string | null | undefined, courseId: unknown, studentId: unknown): Promise<boolean> {
  if (role !== "teacher") return false;
  const row = must(await supabaseAdmin.from("course_enrollments").select("status").eq("course_id", String(courseId)).eq("student_id", String(studentId)).maybeSingle());
  return row?.status !== "active";
}

export interface LeaverWork { id: string; title: string; pointsPossible: number | null; grade: number | null; submittedAt: string | null; /** A quiz that waited for a teacher's mark when they left: not in the average. */ waiting?: boolean }
export interface CourseLeaver {
  studentId: string;
  name: string | null;
  leftAt: string;
  /** The day it disappears from this page. */
  shownUntil: string;
  /** Null when the copy could not be made at the time. */
  grades: { average: number | null; attendance: number | null; assignments: LeaverWork[]; quizzes: LeaverWork[] } | null;
}

/** Who left this course in the past year, latest first, with their grades as they were. */
export async function leaversOf(courseId: string): Promise<CourseLeaver[]> {
  const { data, error } = await supabaseAdmin
    .from("course_leavers")
    .select("student_id, left_at, grades")
    .eq("course_id", courseId)
    .gt("left_at", oldest())
    .order("left_at", { ascending: false })
    .limit(500);
  if (notSetUp(error)) return [];
  if (error) throw new Error(error.message);
  const ids = (data ?? []).map((r) => r.student_id as string);
  const people = await allFor<{ id: string; first_name: string | null; last_name: string | null }>(ids, (part, from, to) =>
    supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", part).range(from, to)
  );
  const names = new Map(people.map((p) => [p.id, [p.first_name, p.last_name].filter(Boolean).join(" ") || null]));
  return (data ?? []).map((r) => ({
    studentId: r.student_id as string,
    name: names.get(r.student_id as string) ?? null,
    leftAt: r.left_at as string,
    shownUntil: new Date(new Date(r.left_at as string).getTime() + LEAVER_GRADES_DAYS * 86_400_000).toISOString(),
    grades: (r.grades as CourseLeaver["grades"]) ?? null,
  }));
}

export async function pruneCourseLeavers(): Promise<{ message: string } | null> {
  const { error } = await supabaseAdmin.from("course_leavers").delete().lt("left_at", oldest());
  return notSetUp(error) ? null : error;
}
