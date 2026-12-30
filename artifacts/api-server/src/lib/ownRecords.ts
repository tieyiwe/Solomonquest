import type { Response } from "express";
import { supabaseAdmin } from "./supabase";
import { must } from "./must";
import { isSchoolOwner, tenantLookupFailed } from "./tenant";
import type { AuthenticatedRequest } from "../middlewares/auth";

/**
 * NOT FOR YOURSELF
 * ================
 * One person can be a teacher or an admin of a school and one of its students
 * (several-roles.sql). Nothing of the one role may be used for the other:
 *  - they don't grade themselves, mark their own attendance, issue their own
 *    certificate, confirm their own payments or decide on their own
 *    application: another teacher or admin does;
 *  - a course's teacher is not one of its students.
 * The school's owner may (a small school has nobody else), and so may the
 * platform's super admin.
 */
export const OWN_RECORD = {
  code: "own_record",
  error: "This is about yourself as a student. Another admin or teacher has to do it.",
} as const;
export const TEACHES_COURSE = {
  code: "teaches_course",
  error: "The teacher of a course can't be one of its students.",
} as const;
export const TAKES_COURSE = {
  code: "takes_course",
  error: "This person is a student in this course, so they can't be its teacher.",
} as const;

/** Is this the caller's own record as a student (or an applicant), and not theirs to change? Throws when it can't be told. */
export async function isOwnRecord(req: AuthenticatedRequest, studentId: string | null | undefined): Promise<boolean> {
  if (!studentId || req.userId !== studentId || (req.userRole !== "teacher" && req.userRole !== "admin")) return false;
  if (req.assistSession) return false;
  return !(req.userRole === "admin" && (await isSchoolOwner(req.userId, req.schoolId)));
}

/** Answers 403 `own_record` (or 503) and returns true when it is. */
export async function refuseOwnRecord(req: AuthenticatedRequest, res: Response, studentId: string | null | undefined): Promise<boolean> {
  try {
    if (!(await isOwnRecord(req, studentId))) return false;
  } catch {
    tenantLookupFailed(res);
    return true;
  }
  res.status(403).json(OWN_RECORD);
  return true;
}

/** Is this person the teacher of the course? */
export async function teachesCourse(userId: string, courseId: string): Promise<boolean> {
  return must(await supabaseAdmin.from("courses").select("teacher_id").eq("id", courseId).maybeSingle())?.teacher_id === userId;
}

/** Does this person take the course as a student now? */
export async function takesCourse(userId: string, courseId: string): Promise<boolean> {
  return !!must(await supabaseAdmin.from("course_enrollments").select("course_id").eq("course_id", courseId).eq("student_id", userId).eq("status", "active").maybeSingle());
}

/** Titles of the school's courses this person both teaches and takes (they may be neither once they have both roles). */
export async function takesCoursesTheyWouldTeach(userId: string, schoolId: string): Promise<string[]> {
  const taught = must(await supabaseAdmin.from("courses").select("id, title").eq("school_id", schoolId).eq("teacher_id", userId)) ?? [];
  if (!taught.length) return [];
  const taken = must(await supabaseAdmin.from("course_enrollments").select("course_id").eq("student_id", userId).eq("status", "active").in("course_id", taught.map((c) => c.id as string))) ?? [];
  const ids = new Set(taken.map((e) => e.course_id as string));
  return taught.filter((c) => ids.has(c.id as string)).map((c) => (c.title as string | null) ?? "");
}
