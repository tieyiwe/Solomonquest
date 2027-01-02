import type { Response } from "express";
import { supabaseAdmin } from "./supabase";
import { logPlatformAction } from "./auditLog";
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
 *  - nor, for money and admission, on their own child or a student they
 *    sponsor (owner's decision, 2026-12-31). Their marks they may give, and the
 *    activity log says so.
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

export const FAMILY_RECORD = {
  code: "family_record",
  error: "This is about your own child, or a student you sponsor. Another admin has to do it.",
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

const missingTable = (e: { code?: string } | null | undefined): boolean => !!e && (e.code === "42P01" || e.code === "PGRST205");

/** Those acting who aren't the school's owner, for what their family may not get from them. */
async function actingAsStaff(req: AuthenticatedRequest): Promise<string[]> {
  if (req.assistSession || (req.userRole !== "teacher" && req.userRole !== "admin")) return [];
  const out: string[] = [];
  for (const id of await actingIds(req)) if ((id === req.userId && req.userRole !== "admin") || !(await isSchoolOwner(id, req.schoolId))) out.push(id);
  return out;
}

/** The students who are the children of someone acting here, or sponsored by them (one that ended doesn't count). Throws when it can't be told. */
export async function familyOf(req: AuthenticatedRequest): Promise<Set<string>> {
  const acting = await actingAsStaff(req);
  if (!acting.length) return new Set();
  const [links, sponsored] = await Promise.all([
    supabaseAdmin.from("parent_student_links").select("student_id").in("parent_id", acting).then(must),
    supabaseAdmin.from("application_sponsors").select("linked_student_id, student_applications(applicant_id)").eq("school_id", req.schoolId ?? "").in("sponsor_id", acting).is("ended_at", null),
  ]);
  if (sponsored.error && !missingTable(sponsored.error)) throw new Error(sponsored.error.message);
  const ids = (links ?? []).map((l) => l.student_id as string | null);
  for (const s of (sponsored.data ?? []) as unknown as { linked_student_id: string | null; student_applications: { applicant_id: string | null } | null }[]) ids.push(s.linked_student_id, s.student_applications?.applicant_id ?? null);
  return new Set(ids.filter((x): x is string => !!x));
}

/** Is someone acting here the sponsor named on this application (whose account may not be linked to it yet)? */
async function sponsorsApplication(req: AuthenticatedRequest, applicationId: string): Promise<boolean> {
  const acting = await actingAsStaff(req);
  if (!acting.length) return false;
  const { data: s, error } = await supabaseAdmin.from("application_sponsors").select("sponsor_id, email, ended_at").eq("application_id", applicationId).maybeSingle();
  if (error && !missingTable(error)) throw new Error(error.message);
  if (!s || s.ended_at) return false;
  if (s.sponsor_id) return acting.includes(s.sponsor_id as string);
  const mine = must(await supabaseAdmin.from("profiles").select("email").in("id", acting)) ?? [];
  const theirs = String(s.email ?? "").trim().toLowerCase();
  return !!theirs && mine.some((p) => String(p.email ?? "").trim().toLowerCase() === theirs);
}

async function refuseFamily(req: AuthenticatedRequest, res: Response, studentId: string | null | undefined, applicationId?: string | null): Promise<boolean> {
  try {
    if (!(studentId && (await familyOf(req)).has(studentId)) && !(applicationId && (await sponsorsApplication(req, applicationId)))) return false;
  } catch {
    tenantLookupFailed(res);
    return true;
  }
  res.status(403).json(FAMILY_RECORD);
  return true;
}

/** Money: neither their own, nor their child's or that of a student they sponsor. */
export async function refuseOwnMoney(req: AuthenticatedRequest, res: Response, studentId: string | null | undefined): Promise<boolean> {
  return (await refuseOwnRecord(req, res, studentId)) || (await refuseFamily(req, res, studentId));
}

/** An application, its fees and what completes it: the same. */
export async function refuseOwnAdmission(req: AuthenticatedRequest, res: Response, app: { id?: unknown; applicant_id?: unknown; applicant_email?: unknown } | null | undefined): Promise<boolean> {
  return (await refuseOwnApplication(req, res, app)) || (await refuseFamily(req, res, (app?.applicant_id as string | null | undefined) ?? null, (app?.id as string | null | undefined) ?? null));
}

/** Marks somebody gave their own child, or a student they sponsor: allowed, and written in the activity log. Never throws. */
export async function noteFamilyMark(req: AuthenticatedRequest, students: string | null | undefined | readonly string[], what: "assignment" | "quiz" | "prior_grade" | "certificate", detail: Record<string, unknown> = {}): Promise<void> {
  try {
    const given = typeof students === "string" ? [students] : students ?? [];
    if (!given.length) return;
    const family = await familyOf(req);
    const ids = [...new Set(given)].filter((id) => family.has(id));
    if (!ids.length) return;
    for (const p of must(await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", ids)) ?? []) {
      await logPlatformAction({
        action: "grade.own_family",
        performedBy: req.userId,
        targetType: "user",
        targetId: p.id as string,
        targetName: [p.first_name, p.last_name].filter(Boolean).join(" ") || undefined,
        schoolId: req.schoolId ?? null,
        metadata: { what, ...detail },
      });
    }
  } catch (err) {
    console.warn("[own-records] a mark for one's own family was not written down:", (err as Error).message);
  }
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
