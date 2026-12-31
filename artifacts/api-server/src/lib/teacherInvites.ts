import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { must } from "./must";
import { withoutHiddenCourses } from "./deletedPrograms";
import { findAccountByEmail } from "./guestApplications";
import { takesCourse, TAKES_COURSE } from "./ownRecords";
import { notifyUsers } from "./notifications";
import { memberIdsWithRole } from "./memberships";
import { teacherOfRecordLink } from "./staffLinks";
import { msg, t } from "../i18n";

/**
 * COURSES CHOSEN WHEN A TEACHER IS INVITED
 * ========================================
 * An admin picks the courses with the invitation, so that a new teacher's
 * classes are there the first time they sign in. Until they accept, the choice
 * is only written on the invitation (invitations.course_ids): the course keeps
 * no trace of it, so nobody has any right to it, and an invitation that is
 * deleted or runs out leaves nothing behind.
 *
 * Accepting makes them the teacher of each course that still has none, in one
 * conditional write per course: a course given to somebody else meanwhile is
 * never taken from them. The admins are told which ones were left out.
 */
export const COURSE_NOT_HERE = { code: "course_not_found", error: "One of these courses is no longer in your school. Choose the courses again." } as const;
export const COURSE_HAS_TEACHER = { code: "course_has_teacher", error: "One of these courses already has a teacher. Take the teacher off the course first, or leave it out." } as const;
export const COURSES_TEACHER_ONLY = { code: "courses_teacher_only", error: "Courses can only be chosen for a teacher's invitation." } as const;
export const COURSES_INVALID = { code: "courses_invalid", error: "Choose the courses from the list (50 at most)." } as const;
/** The school's rule: nobody is invited to teach nothing. */
export const COURSES_REQUIRED = { code: "courses_required", error: "Choose at least one course for this teacher before inviting them." } as const;
export const INVITE_NOT_OPEN = { code: "invitation_not_open", error: "This invitation has been used or has ended, so its courses can't be changed." } as const;

const MAX_COURSES = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface InviteCourse { id: string; title: string; teacher_id: string | null }

/** The ids on an invitation; none when it isn't a teacher's. */
export function invitedCourseIds(invitation: Record<string, unknown>): string[] {
  if (invitation.role !== "teacher" || !Array.isArray(invitation.course_ids)) return [];
  return [...new Set((invitation.course_ids as unknown[]).map(String))].filter((id) => UUID.test(id));
}

/** Those courses, as they are now, in this school and not in Deleted programs. */
export async function coursesOf(schoolId: string, ids: string[]): Promise<InviteCourse[]> {
  if (!ids.length) return [];
  const rows = must(await supabaseAdmin.from("courses").select("id, title, teacher_id").eq("school_id", schoolId).in("id", ids).order("title")) ?? [];
  return (await withoutHiddenCourses(rows as Record<string, unknown>[], "id")) as unknown as InviteCourse[];
}

/** Of an invitation's courses, those it can still give: without a teacher, or already this person's. */
export async function coursesStillOffered(invitation: Record<string, unknown>): Promise<InviteCourse[]> {
  const courses = await coursesOf(invitation.school_id as string, invitedCourseIds(invitation));
  if (!courses.some((c) => c.teacher_id)) return courses;
  const account = (await findAccountByEmail(String(invitation.email)))?.id ?? null;
  return courses.filter((c) => !c.teacher_id || c.teacher_id === account);
}

/** What an admin chose, checked: this school's courses, without a teacher, and not one the person studies in. */
export async function readInviteCourses(schoolId: string, email: string, raw: unknown): Promise<{ ok: true; ids: string[] } | { ok: false; status: number; body: { code: string; error: string } }> {
  if (raw === undefined || raw === null) return { ok: true, ids: [] };
  if (!Array.isArray(raw) || !raw.every((id) => typeof id === "string" && UUID.test(id))) return { ok: false, status: 400, body: COURSES_INVALID };
  const ids = [...new Set((raw as string[]).map((id) => id.toLowerCase()))];
  if (ids.length > MAX_COURSES) return { ok: false, status: 400, body: COURSES_INVALID };
  const courses = await coursesOf(schoolId, ids);
  if (courses.length !== ids.length) return { ok: false, status: 404, body: COURSE_NOT_HERE };
  const account = ids.length ? (await findAccountByEmail(email))?.id ?? null : null;
  if (courses.some((c) => c.teacher_id && c.teacher_id !== account)) return { ok: false, status: 409, body: COURSE_HAS_TEACHER };
  if (account) for (const id of ids) if (await takesCourse(account, id)) return { ok: false, status: 409, body: TAKES_COURSE };
  return { ok: true, ids };
}

export interface GivenCourses { given: InviteCourse[]; already: InviteCourse[]; left: InviteCourse[] }

/**
 * Makes the person the teacher of the invited courses that have none. Safe to
 * run again: one they have already is only counted. Throws when it failed, so
 * the invitation stays open and opening it again does the rest.
 */
export async function giveInvitedCourses(invitation: Record<string, unknown>, userId: string): Promise<GivenCourses> {
  const out: GivenCourses = { given: [], already: [], left: [] };
  const schoolId = invitation.school_id as string;
  for (const course of await coursesOf(schoolId, invitedCourseIds(invitation))) {
    if (course.teacher_id === userId) { out.already.push(course); continue; }
    if (course.teacher_id || (await takesCourse(userId, course.id))) { out.left.push(course); continue; }
    const mine = must(await supabaseAdmin.from("courses").update({ teacher_id: userId }).eq("id", course.id).eq("school_id", schoolId).is("teacher_id", null).select("id"));
    if (!mine?.length) {
      // Somebody was quicker: another person, or this one tapping Accept twice.
      const [now] = await coursesOf(schoolId, [course.id]);
      if (now) (now.teacher_id === userId ? out.already : out.left).push(now);
      continue;
    }
    out.given.push(course);
    const { error } = await supabaseAdmin.from("course_audit_log").insert({
      course_id: course.id,
      action: "teacher_assigned",
      performed_by: (invitation.invited_by as string | null) ?? null,
      previous_teacher_id: null,
      new_teacher_id: userId,
    });
    if (error) logger.warn({ err: error.message }, "[invitations] course log failed");
  }
  return out;
}

/** Takes back what this acceptance gave (the invitation was deleted, or the course taken off it, meanwhile). */
export async function takeBackCourses(courses: InviteCourse[], userId: string): Promise<void> {
  if (courses.length) must(await supabaseAdmin.from("courses").update({ teacher_id: null }).in("id", courses.map((c) => c.id)).eq("teacher_id", userId).select("id"));
}

/** The new teacher hears which classes are theirs (in the app: they are looking at it), once. */
export function tellInvitedTeacher(invitation: Record<string, unknown>, userId: string, courses: InviteCourse[]): void {
  if (!courses.length) return;
  void (async () => {
    const schoolId = invitation.school_id as string;
    const names = courses.map((c) => c.title).join(", ");
    const one = courses.length === 1 ? courses[0].id : null;
    await notifyUsers({
      userIds: [userId],
      type: "course_assigned",
      category: "platform",
      title: one ? msg("notifications.course_assigned.title", { course: names }) : msg("notifications.courses_assigned.title", { count: courses.length }),
      body: one ? msg("notifications.course_assigned.body", { course: names }) : msg("notifications.courses_assigned.body", { courses: names }),
      link: one
        ? await teacherOfRecordLink(userId, schoolId, { teacher: `/dashboard/teacher/courses/${one}`, admin: `/dashboard/admin/courses/${one}/modules` })
        : "/dashboard/teacher",
      schoolId,
      membersOnly: ["teacher", "admin"],
      email: false,
      metadata: { courseIds: courses.map((c) => c.id) },
      dedupeKey: `course_assigned:invitation:${String(invitation.id)}`,
    });
  })().catch((err) => logger.warn({ err: (err as Error).message }, "[invitations] teacher's course notice failed"));
}

/** A chosen course that went to somebody else meanwhile (or that they study in): every admin hears it, or the class would look seen to. */
export function tellCoursesLeft(invitation: Record<string, unknown>, name: string, courses: InviteCourse[]): void {
  if (!courses.length) return;
  void (async () => {
    const schoolId = invitation.school_id as string;
    await notifyUsers({
      userIds: await memberIdsWithRole(schoolId, "admin"),
      type: "invited_courses_left",
      category: "platform",
      title: msg("notifications.invited_courses_left.title", { name }),
      body: (l) => t(l, "notifications.invited_courses_left.body", { name, courses: courses.map((c) => c.title).join(", ") }),
      link: "/dashboard/admin/courses",
      schoolId,
      membersOnly: ["admin"],
      metadata: { invitationId: invitation.id, courseIds: courses.map((c) => c.id) },
      dedupeKey: `invited_courses_left:${String(invitation.id)}`,
    });
  })().catch((err) => logger.warn({ err: (err as Error).message }, "[invitations] courses left notice failed"));
}

/** Writes an open teacher invitation's courses. false: it was used, or deleted, meanwhile. */
export async function writeInviteCourses(invitationId: string, schoolId: string, ids: string[]): Promise<boolean> {
  const rows = must(await openInvite(invitationId, schoolId, ids));
  return !!rows?.length;
}

/**
 * Puts one course on an open teacher invitation, or takes it off, and leaves
 * the others: written only over what was read, so that two admins choosing at
 * once (on two servers) both have their course on it. "full": it has as many
 * as an invitation may have.
 */
export async function changeInviteCourse(invitationId: string, schoolId: string, courseId: string, on: boolean): Promise<"done" | "full" | "closed"> {
  for (let i = 0; i < 10; i++) {
    const row = must(await supabaseAdmin.from("invitations").select("role, status, course_ids").eq("id", invitationId).eq("school_id", schoolId).maybeSingle());
    if (!row || row.status !== "pending" || row.role !== "teacher") return "closed";
    const ids = invitedCourseIds(row);
    if (ids.includes(courseId) === on) return "done";
    if (on && ids.length >= MAX_COURSES) return "full";
    const write = openInvite(invitationId, schoolId, on ? [...ids, courseId] : ids.filter((x) => x !== courseId));
    const rows = must(await (row.course_ids === null ? write.is("course_ids", null) : write.eq("course_ids", JSON.stringify(row.course_ids))));
    if (rows?.length) return "done";
  }
  throw new Error("the invitation's courses kept changing");
}

function openInvite(invitationId: string, schoolId: string, ids: string[]) {
  return supabaseAdmin
    .from("invitations")
    .update({ course_ids: ids.length ? ids : null })
    .eq("id", invitationId)
    .eq("school_id", schoolId)
    .eq("role", "teacher")
    .eq("status", "pending")
    .select("id");
}

/** The school's teacher invitations still open today. */
export async function openTeacherInvites(schoolId: string): Promise<Record<string, unknown>[]> {
  return (must(await supabaseAdmin
    .from("invitations")
    .select("id, email, role, school_id, course_ids")
    .eq("school_id", schoolId)
    .eq("role", "teacher")
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString())
    .limit(1000)) ?? []) as Record<string, unknown>[];
}
