import type { Response } from "express";
import { supabaseAdmin } from "./supabase";
import { must } from "./must";
import { isSchoolOwner, tenantLookupFailed } from "./tenant";
import { viewerIdOf } from "./viewAs";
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
 *
 * "They" is whoever is at the keyboard: an admin who opened a teacher's account
 * (View as) or helps on someone's screen is still themselves (actingIds).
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

export const OWN_INVITE = {
  code: "own_invite",
  error: "This is your own email address. Another admin has to give you the role.",
} as const;

/** Everyone acting in this request: the account, and who opened it (View as) or helps in it. Throws when it can't be told. */
export async function actingIds(req: AuthenticatedRequest): Promise<string[]> {
  return [...new Set([req.userId, await viewerIdOf(req), req.helpSession?.helperId].filter((x): x is string => !!x))];
}

/** Is this the caller's own record as a student (or an applicant), and not theirs to change? Throws when it can't be told. */
export async function isOwnRecord(req: AuthenticatedRequest, studentId: string | null | undefined): Promise<boolean> {
  if (!studentId || req.assistSession || (req.userRole !== "teacher" && req.userRole !== "admin")) return false;
  if (!(await actingIds(req)).includes(studentId)) return false;
  // The owner, as an admin: in their own account, or looking into someone's.
  if (studentId === req.userId && req.userRole !== "admin") return true;
  return !(await isSchoolOwner(studentId, req.schoolId));
}

/** Whose records and roles this request may not touch, with their addresses (lower case): nobody for the owner alone. */
export async function ownSelves(req: AuthenticatedRequest): Promise<{ ids: Set<string>; emails: Set<string> }> {
  const ids = new Set<string>();
  for (const id of await actingIds(req)) if (await isOwnRecord(req, id)) ids.add(id);
  const rows = ids.size ? must(await supabaseAdmin.from("profiles").select("email").in("id", [...ids])) : [];
  return { ids, emails: new Set((rows ?? []).map((r) => String(r.email ?? "").trim().toLowerCase()).filter(Boolean)) };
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

/**
 * refuseOwnRecord for an application. One sent without signing in names no
 * account, only a (confirmed) address: approving it gives the student role to
 * whoever's address it is, so an admin's own is theirs too.
 */
export async function refuseOwnApplication(req: AuthenticatedRequest, res: Response, app: { applicant_id?: unknown; applicant_email?: unknown } | null | undefined): Promise<boolean> {
  if (!app || app.applicant_id) return refuseOwnRecord(req, res, app?.applicant_id as string | undefined);
  try {
    if (!(await ownSelves(req)).emails.has(String(app.applicant_email ?? "").trim().toLowerCase())) return false;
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
