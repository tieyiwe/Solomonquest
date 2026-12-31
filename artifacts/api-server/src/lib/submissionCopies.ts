import { supabaseAdmin } from "./supabase";
import { teacherOfRecordLink } from "./staffLinks";
import { logger } from "./logger";
import { again, must, mustIfThere } from "./must";
import { msg, type Locale } from "../i18n";
import { schoolRolesOf, whoHasSchoolRole } from "./tenant";
import { deliver, schoolMemberIds } from "./notifications";

/**
 * WHO GETS A COPY OF EACH SUBMISSION
 * ==================================
 * A school chooses (Settings → School Settings) who is told, with the
 * details, every time a student hands in an assignment: the course's
 * teacher and the school's admins (both on unless switched off), and any
 * staff members it names. Stored in schools.assignment_routing (jsonb) as
 * { copies: { teacher, admins, staffIds } }.
 *
 * Older values of that column ({ mode: "teacher" | "staff" | "admin",
 * reviewer_id }) came from a "review before the teacher" choice that nothing
 * ever acted on; they're read as the nearest copy setting (admin -> the
 * admins get copies, staff -> that staff member does).
 *
 * The copy is an in-app notice plus an e-mail (the person's notification
 * settings, "Assignments") naming the student, the assignment and course,
 * when it came in and whether it was late, the start of the answer and the
 * attached file's name. Staff can't open submissions in the app, so the
 * copy itself carries the details; teachers and admins get a link that opens
 * the assignment's submissions (the teacher's course page, or the admin's).
 */
export interface SubmissionCopies {
  teacher: boolean;
  admins: boolean;
  staffIds: string[];
}

// The default (a school that never saved the setting): the course's teacher
// and every admin of the school.
export const DEFAULT_COPIES: SubmissionCopies = { teacher: true, admins: true, staffIds: [] };
const MAX_STAFF = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readCopies(routing: unknown): SubmissionCopies {
  const r = (routing && typeof routing === "object" ? routing : {}) as Record<string, unknown>;
  const c = r.copies as Record<string, unknown> | undefined;
  if (c && typeof c === "object") {
    return {
      teacher: c.teacher !== false,
      // A saved choice stays (false = off); unsaved means the default.
      admins: c.admins === undefined ? DEFAULT_COPIES.admins : c.admins === true,
      staffIds: Array.isArray(c.staffIds) ? [...new Set(c.staffIds.filter((x): x is string => typeof x === "string" && UUID.test(x)))].slice(0, MAX_STAFF) : [],
    };
  }
  if (r.mode === "admin") return { ...DEFAULT_COPIES, admins: true };
  // The older "staff reviews" choice was explicit: that staff member, not the admins.
  if (r.mode === "staff" && typeof r.reviewer_id === "string" && UUID.test(r.reviewer_id)) return { ...DEFAULT_COPIES, admins: false, staffIds: [r.reviewer_id] };
  return { ...DEFAULT_COPIES };
}

/** Null when `routing` is a valid setting for this school, else what's wrong (staff must be its own staff). */
export async function submissionCopiesProblem(routing: unknown, schoolId: string): Promise<string | null> {
  if (routing === null) return null;
  if (typeof routing !== "object" || Array.isArray(routing)) return "Invalid submission copy setting";
  const c = (routing as Record<string, unknown>).copies;
  if (c === undefined) return null; // an older { mode, reviewer_id } value
  if (!c || typeof c !== "object" || Array.isArray(c)) return "Invalid submission copy setting";
  const { teacher, admins, staffIds } = c as Record<string, unknown>;
  if ((teacher !== undefined && typeof teacher !== "boolean") || (admins !== undefined && typeof admins !== "boolean")) return "Invalid submission copy setting";
  if (staffIds !== undefined) {
    if (!Array.isArray(staffIds) || staffIds.length > MAX_STAFF || staffIds.some((x) => typeof x !== "string" || !UUID.test(x))) {
      return `Choose at most ${MAX_STAFF} staff members`;
    }
    if (staffIds.length) {
      const roles = await schoolRolesOf(staffIds as string[], schoolId, ["staff"]);
      if ((staffIds as string[]).some((id) => roles.get(id) !== "staff")) return "Only staff members of this school can receive copies";
    }
  }
  return null;
}

const excerpt = (text: unknown, n = 600) => {
  if (typeof text !== "string") return "";
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** Tells the people the school chose that this submission came in. Never throws. */
export async function sendSubmissionCopies(submission: Record<string, unknown>): Promise<void> {
  try {
    const assignment = await again(async () => must(await supabaseAdmin
      .from("assignments")
      .select("id, title, course_id, courses(id, title, school_id, teacher_id)")
      .eq("id", submission.assignment_id as string)
      .maybeSingle()));
    const course = (assignment as { courses?: { id: string; title: string | null; school_id: string | null; teacher_id: string | null } | null } | null)?.courses;
    if (!assignment || !course?.school_id) return;
    const schoolId = course.school_id;

    // Not known isn't "the usual": a copy would go to people the school switched off, and not to those it chose.
    const school = await again(async () => mustIfThere(await supabaseAdmin.from("schools").select("assignment_routing").eq("id", schoolId).maybeSingle()));
    const copies = readCopies(school?.assignment_routing);

    const teacherIds = copies.teacher && course.teacher_id ? [course.teacher_id] : [];
    const adminIds = copies.admins ? await again(() => schoolMemberIds(schoolId, ["admin"])) : [];
    // Chosen as staff: someone who has another role now gets no pupil's work through this.
    const staffIds = copies.staffIds.length ? [...(await again(() => whoHasSchoolRole(copies.staffIds, schoolId, ["staff"])))] : [];
    if (!teacherIds.length && !adminIds.length && !staffIds.length) return;

    const { data: student } = await supabaseAdmin
      .from("profiles")
      .select("first_name, last_name")
      .eq("id", submission.student_id as string)
      .maybeSingle();
    const studentName = [student?.first_name, student?.last_name].filter(Boolean).join(" ") || "A student";
    const title = (assignment as { title?: string | null }).title || "Assignment";
    const courseTitle = course.title || "";
    const late = submission.submitted_late === true;
    const answer = excerpt(submission.content);
    const fileName = typeof submission.file_name === "string" ? submission.file_name : null;
    const submittedAt = String(submission.submitted_at ?? new Date().toISOString());

    const body = msg("notifications.submission_copy.body", {
      student: studentName,
      title,
      course: courseTitle,
      when: submittedAt.replace("T", " ").slice(0, 16) + " UTC",
    });
    const details = [
      late ? msg("notifications.submission_copy.late") : null,
      fileName ? msg("notifications.submission_copy.file", { file: fileName }) : null,
      answer ? msg("notifications.submission_copy.answer", { answer }) : null,
    ].filter((d): d is (locale: Locale) => string => d !== null);
    const fullBody = (locale: Locale) => [body(locale), ...details.map((d) => d(locale))].join("\n");

    // Opens this assignment's submissions (TeacherAssignments reads ?assignment=).
    const gradebook = `/dashboard/teacher/courses/${encodeURIComponent(course.id)}/assignments?assignment=${encodeURIComponent(String(assignment.id))}`;
    // The admin's page for this course, on its Assignments tab with this one's submissions open.
    const adminPage = `/dashboard/admin/courses/${encodeURIComponent(course.id)}/modules?tab=assignments&assignment=${encodeURIComponent(String(assignment.id))}`;
    // A teacher of record who is one of the school's admins can't open the teacher's page.
    const teacherLinks = await Promise.all(teacherIds.map((id) => teacherOfRecordLink(id, schoolId, { teacher: gradebook, admin: adminPage })));
    const recipients = [
      ...teacherIds.map((userId, i) => ({ userId, link: teacherLinks[i] })),
      ...adminIds.map((userId) => ({ userId, link: adminPage })),
      ...staffIds.map((userId) => ({ userId, link: "/notifications" })),
    ];
    await deliver({
      recipients,
      type: "submission_received",
      category: "assignments",
      title: msg("notifications.submission_copy.title", { student: studentName, title }),
      body: fullBody,
      schoolId,
      // Only people still in the school, in the role that was chosen for them.
      membersOnly: ["teacher", "admin", "staff"],
      excludeUserId: submission.student_id as string,
      dedupeKey: `submission:${submission.id}:${submittedAt}`,
      // Handing in again (and again) before anyone read the copy updates that
      // copy instead of adding a notice and an e-mail each time.
      collapseKey: `submission:${submission.id}`,
      about: [submission.student_id as string],
    metadata: { submissionId: submission.id, assignmentId: assignment.id, courseId: course.id },
    });
  } catch (err) {
    logger.error({ err: (err as Error).message }, "[submissions] copy notice failed");
  }
}
