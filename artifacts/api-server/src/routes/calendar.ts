import { learnerIdOf } from "../lib/assistContext";
import { Router, type IRouter } from "express";
import { featuresFor } from "../lib/roleFeatures";
import { supabaseAdmin } from "../lib/supabase";
import { activeCourseIdsOf } from "../lib/courseAccess";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { effectiveDueDate, mapExtension, type Extension } from "../lib/lateWork";

const router: IRouter = Router();

export type CalendarEventType =
  | "assignment_due"
  | "assignment_opens"
  | "quiz_due"
  | "quiz_opens"
  | "video_session"
  | "reminder";

/** Assignment / quiz columns the calendar reads (start date included). */
const DATED_SELECT = "id, title, due_date, available_from, course_id, courses(title)";
/** Before assignment-start-dates.sql: assignments without a start date. */
const LEGACY_ASSIGNMENT_SELECT = "id, title, due_date, course_id, courses(title)";

/**
 * Rows of `table` in these courses with a due date or a start date inside
 * the window (two queries, merged). Before assignment-start-dates.sql the
 * start-date column is missing: assignments fall back to due dates only and
 * quizzes (which had no dates at all) to nothing.
 */
async function datedRows(
  table: "assignments" | "quizzes",
  courseIds: string[],
  startIso: string,
  endIso: string,
  publishedOnly: boolean
): Promise<Record<string, unknown>[]> {
  const byWindow = (col: "due_date" | "available_from", select: string) => {
    let q = supabaseAdmin
      .from(table)
      .select(select)
      .in("course_id", courseIds)
      .not(col, "is", null)
      .gte(col, startIso)
      .lte(col, endIso);
    if (publishedOnly) q = q.eq("is_published", true);
    return q;
  };
  const [dueRes, openRes] = await Promise.all([byWindow("due_date", DATED_SELECT), byWindow("available_from", DATED_SELECT)]);
  if (dueRes.error || openRes.error) {
    if (table === "quizzes") return [];
    const legacy = await byWindow("due_date", LEGACY_ASSIGNMENT_SELECT);
    return (legacy.data ?? []) as unknown as Record<string, unknown>[];
  }
  const out = new Map<string, Record<string, unknown>>();
  for (const r of [...(dueRes.data ?? []), ...(openRes.data ?? [])] as unknown as Record<string, unknown>[]) {
    out.set(r.id as string, r);
  }
  return Array.from(out.values());
}

export interface CalendarEvent {
  id: string;
  type: CalendarEventType;
  title: string;
  date: string;
  courseId: string | null;
  courseTitle: string | null;
  link: string | null;
}

// GET /calendar?start=ISO&end=ISO — a single feed of everything with a date
// on it that's relevant to the caller: assignment due dates, scheduled live
// video sessions, and reminders — previously three separate places with no
// combined view. Scoped by role: a student sees their enrolled courses'
// (published) items, a teacher sees the courses they teach, an admin sees
// the whole school. Defaults to a 30-days-back/60-days-forward window when
// start/end aren't given.
router.get("/calendar", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const role = req.userRole;
  const userId = req.userId;
  const schoolId = req.schoolId;

  const startParam = req.query.start as string | undefined;
  const endParam = req.query.end as string | undefined;
  const start = startParam && !isNaN(Date.parse(startParam)) ? new Date(startParam) : new Date(Date.now() - 30 * 86400000);
  const end = endParam && !isNaN(Date.parse(endParam)) ? new Date(endParam) : new Date(Date.now() + 60 * 86400000);
  const startIso = start.toISOString();
  const endIso = end.toISOString();

  // Resolve which courses are in scope for this caller.
  let courseIds: string[] = [];
  if (role === "teacher") {
    // Their courses in the active school (a teacher of two schools sees one at a time).
    let query = supabaseAdmin.from("courses").select("id").eq("teacher_id", userId ?? "");
    if (schoolId) query = query.eq("school_id", schoolId);
    const { data } = await query;
    courseIds = (data ?? []).map((c) => c.id as string);
  } else if (role === "admin" || role === "super_admin") {
    if (!schoolId && role !== "super_admin") {
      res.status(400).json({ error: "No school associated with this account" });
      return;
    }
    let query = supabaseAdmin.from("courses").select("id");
    if (schoolId) query = query.eq("school_id", schoolId);
    const { data } = await query;
    courseIds = (data ?? []).map((c) => c.id as string);
  } else {
    // student / staff: enrolled courses of the active school only
    try {
      courseIds = [...(await activeCourseIdsOf([userId ?? ""], schoolId ?? null))];
    } catch {
      courseIds = [];
    }
  }

  const events: CalendarEvent[] = [];

  // Where an event should open for this viewer. Admins have no per-course
  // detail page (/dashboard/admin/courses/:id isn't a frontend route — it
  // rendered the 404 page), so they land on the course list instead.
  const courseLink = (r: string | undefined, courseId: string): string => {
    if (r === "teacher") return `/dashboard/teacher/courses/${courseId}`;
    if (r === "admin" || r === "super_admin") return "/dashboard/admin/courses";
    return `/dashboard/student/courses/${courseId}`;
  };

  if (courseIds.length > 0) {
    const isStaffRole = role === "teacher" || role === "admin" || role === "super_admin";

    // Due dates and start dates ("opens") of assignments and quizzes.
    const [assignmentsInWindow, quizRows, videoRes] = await Promise.all([
      datedRows("assignments", courseIds, startIso, endIso, !isStaffRole),
      datedRows("quizzes", courseIds, startIso, endIso, !isStaffRole),
      supabaseAdmin
        .from("video_sessions")
        .select("id, title, scheduled_at, course_id, courses(title)")
        .in("course_id", courseIds)
        .not("scheduled_at", "is", null)
        .gte("scheduled_at", startIso)
        .lte("scheduled_at", endIso),
    ]);

    // A student with an extension sees their extended due date instead.
    // Extended dates can fall inside the window even when the original
    // doesn't (or vice versa), so fetch those assignments too and filter
    // by the effective date.
    let assignmentRows = assignmentsInWindow;
    const extByAssignment = new Map<string, Extension>();
    if (!isStaffRole && userId) {
      const { data: extRows, error: extError } = await supabaseAdmin
        .from("assignment_extensions")
        .select("*")
        .eq("student_id", learnerIdOf(userId));
      if (!extError) {
        for (const r of extRows ?? []) extByAssignment.set(r.assignment_id as string, mapExtension(r));
      }
      const missing = Array.from(extByAssignment.keys()).filter((id) => !assignmentRows.some((a) => a.id === id));
      if (missing.length > 0) {
        const { data: extra } = await supabaseAdmin
          .from("assignments")
          .select("id, title, due_date, course_id, courses(title)")
          .in("id", missing)
          .in("course_id", courseIds)
          .eq("is_published", true);
        assignmentRows = assignmentRows.concat((extra ?? []) as Record<string, unknown>[]);
      }
    }

    const inWindow = (d: string | null | undefined): d is string => !!d && new Date(d) >= start && new Date(d) <= end;
    for (const a of assignmentRows) {
      const courseTitle = (a.courses as { title?: string } | null)?.title ?? null;
      const opens = a.available_from as string | null | undefined;
      if (inWindow(opens)) {
        events.push({
          id: a.id as string,
          type: "assignment_opens",
          title: a.title as string,
          date: opens,
          courseId: a.course_id as string,
          courseTitle,
          link: courseLink(role, a.course_id as string),
        });
      }
      const date = effectiveDueDate(a.due_date as string | null, extByAssignment.get(a.id as string));
      if (!inWindow(date)) continue;
      events.push({
        id: a.id as string,
        type: "assignment_due",
        title: a.title as string,
        date,
        courseId: a.course_id as string,
        courseTitle,
        link: courseLink(role, a.course_id as string),
      });
    }

    for (const q of quizRows) {
      const courseTitle = (q.courses as { title?: string } | null)?.title ?? null;
      const link = role === "teacher" ? "/dashboard/teacher/quizzes" : isStaffRole ? courseLink(role, q.course_id as string) : "/dashboard/student/quizzes";
      for (const [type, date] of [["quiz_opens", q.available_from], ["quiz_due", q.due_date]] as const) {
        if (!inWindow(date as string | null)) continue;
        events.push({
          id: q.id as string,
          type,
          title: q.title as string,
          date: date as string,
          courseId: q.course_id as string,
          courseTitle,
          link,
        });
      }
    }

    for (const v of videoRes.data ?? []) {
      events.push({
        id: v.id as string,
        type: "video_session",
        title: v.title as string,
        date: v.scheduled_at as string,
        courseId: v.course_id as string,
        courseTitle: (v.courses as { title?: string } | null)?.title ?? null,
        link: courseLink(role, v.course_id as string),
      });
    }
  }

  // Reminders: an admin sees every reminder in the school. Everyone else
  // sees reminders they created, reminders addressed to them personally, and
  // role-targeted reminders for a course they're in.
  //
  // The personal branch was missing: POST /reminders' main admin path
  // requires target_user_id, but neither the teacher filter (created_by only)
  // nor the student filter (target_role + course_id) ever matched a row with
  // target_user_id set, so a reminder addressed to a specific person was
  // invisible to that person.
  let reminderQuery = supabaseAdmin
    .from("reminders")
    .select("id, message, send_at, target_role, course_id, created_by")
    .not("send_at", "is", null)
    .gte("send_at", startIso)
    .lte("send_at", endIso);

  if (role === "admin" || role === "super_admin") {
    if (schoolId) reminderQuery = reminderQuery.eq("school_id", schoolId);
  } else {
    if (schoolId) reminderQuery = reminderQuery.eq("school_id", schoolId);
    const clauses = [`created_by.eq.${userId ?? ""}`, `target_user_id.eq.${userId ?? ""}`];
    // Role-wide reminders belong to a school: an account with no school
    // (e.g. one left behind when its school was deleted, which keeps its
    // old role) gets only its own. Without a school filter these clauses
    // matched every school's "all teachers / all students" reminders.
    if (schoolId) {
      if (courseIds.length > 0) {
        clauses.push(`and(target_role.eq.${role ?? ""},course_id.in.(${courseIds.join(",")}))`);
      }
      // A role-targeted reminder with no course (the main admin -> "all
      // teachers" path in POST /reminders and the agent's create_reminder
      // tool both write target_role='teacher', course_id=null) never matched
      // the course-scoped clause above, so it reached no teacher's calendar.
      clauses.push(`and(target_role.eq.${role ?? ""},course_id.is.null)`);
    }
    reminderQuery = reminderQuery.or(clauses.join(","));
  }

  const { data: reminders } = await reminderQuery;
  for (const r of reminders ?? []) {
    events.push({
      id: r.id as string,
      type: "reminder",
      title: r.message as string,
      date: r.send_at as string,
      courseId: (r.course_id as string | null) ?? null,
      courseTitle: null,
      link: null,
    });
  }

  events.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  // Role Permissions: nothing from a feature switched off for this role.
  const feats = await featuresFor(req.schoolId, req.userRole, req.userId).catch(() => null);
  // (A failed lookup hides them rather than show what may be switched off.)
  const shown = (type: string) =>
    type.startsWith("assignment_") ? !!feats?.assignments : type.startsWith("quiz_") ? !!feats?.quizzes : type === "video_session" ? !!feats?.video : true;
  res.json(events.filter((e) => shown(String((e as { type?: unknown }).type ?? ""))));
});

export default router;
