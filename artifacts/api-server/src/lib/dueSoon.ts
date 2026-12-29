import { appendAll } from "./appendAll";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { claimRecurringEvent, deliver, releaseEvents } from "./notifications";
import { formatDateTimeUtcL, t, type Locale } from "../i18n";
import { mentionsHidden } from "./deletedPrograms";

/**
 * "Due soon": a day before a published assignment is due, every student
 * actively enrolled in its course who hasn't handed it in (and has no
 * extension past it) gets one notification, listing everything of theirs
 * that falls due in the next 24 hours, per school. Through the shared
 * delivery: the "assignments" preference, language, the school's name and
 * e-mail, students still in the school only.
 *
 * Exactly once per assignment and due date (claim_notification_event): the
 * scheduled runner calls this every minute while awake and hourly from the
 * cron, on any number of instances. Moving the due date gives a new notice.
 */
const WINDOW_MS = 24 * 60 * 60 * 1000;

type Row = Record<string, unknown>;
const dueKey = (a: Row) => `due_soon:${a.id as string}:${a.due_date as string}`;

async function inChunks<T>(ids: string[], fn: (part: string[]) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await fn(ids.slice(i, i + 150));
    if (error) throw new Error((error as { message?: string }).message ?? "lookup failed");
    appendAll(out, data);
  }
  return out;
}

export async function dispatchDueSoon(now = new Date()): Promise<number> {
  const until = new Date(now.getTime() + WINDOW_MS);
  const { data: due, error } = await supabaseAdmin
    .from("assignments")
    .select("id, title, course_id, due_date, is_published")
    .eq("is_published", true)
    .gt("due_date", now.toISOString())
    .lte("due_date", until.toISOString())
    // Every one of them, paged: at most 500, those told already included, kept
    // the rest of a busy evening from ever being announced.
    .order("due_date", { ascending: true });
  if (error) {
    logger.warn({ err: error.message }, "[due-soon] assignment lookup failed");
    return 0;
  }
  if (!due?.length) return 0;

  // Not open yet (assignment-start-dates.sql): it isn't announced, so it isn't reminded either.
  const ids = due.map((a) => a.id as string);
  const { data: starts, error: startErr } = await supabaseAdmin.from("assignments").select("id, available_from").in("id", ids);
  const notOpen = new Set(
    startErr ? [] : (starts ?? []).filter((s) => s.available_from && Date.parse(s.available_from as string) > now.getTime()).map((s) => s.id as string)
  );

  // Claim each (assignment, due date) once.
  const claimed: Row[] = [];
  for (const a of due) {
    if (notOpen.has(a.id as string)) continue;
    // Nothing about a course of a deleted program (lib/deletedPrograms.ts).
    if (await mentionsHidden([a.course_id, a.id])) continue;
    if (await claimRecurringEvent(dueKey(a))) claimed.push(a);
  }
  if (claimed.length === 0) return 0;

  let notified = 0;
  try {
    const courseIds = [...new Set(claimed.map((a) => a.course_id as string).filter(Boolean))];
    const assignmentIds = claimed.map((a) => a.id as string);
    const [courses, enrollments, submissions, extensions] = await Promise.all([
      inChunks<Row>(courseIds, (p) => supabaseAdmin.from("courses").select("id, title, school_id").in("id", p)),
      inChunks<Row>(courseIds, (p) => supabaseAdmin.from("course_enrollments").select("course_id, student_id").in("course_id", p).eq("status", "active")),
      inChunks<Row>(assignmentIds, (p) => supabaseAdmin.from("submissions").select("assignment_id, student_id, status").in("assignment_id", p)),
      inChunks<Row>(assignmentIds, (p) => supabaseAdmin.from("assignment_extensions").select("assignment_id, student_id, extended_due_at").in("assignment_id", p)).catch(() => [] as Row[]),
    ]);
    const courseById = new Map(courses.map((c) => [c.id as string, c]));
    const handedIn = new Set(submissions.filter((s) => s.status === "submitted" || s.status === "graded").map((s) => `${s.assignment_id}:${s.student_id}`));
    const extendedPast = new Set(
      extensions.filter((e) => e.extended_due_at && Date.parse(e.extended_due_at as string) > until.getTime()).map((e) => `${e.assignment_id}:${e.student_id}`)
    );
    const studentsOf = new Map<string, string[]>();
    for (const e of enrollments) studentsOf.set(e.course_id as string, [...(studentsOf.get(e.course_id as string) ?? []), e.student_id as string]);

    // student -> school -> their assignments due soon
    const perStudent = new Map<string, Map<string, Row[]>>();
    for (const a of claimed) {
      const course = courseById.get(a.course_id as string);
      if (!course?.school_id) continue;
      for (const sid of studentsOf.get(a.course_id as string) ?? []) {
        const key = `${a.id}:${sid}`;
        if (handedIn.has(key) || extendedPast.has(key)) continue;
        const bySchool = perStudent.get(sid) ?? new Map<string, Row[]>();
        const list = bySchool.get(course.school_id as string) ?? [];
        list.push({ ...a, courseTitle: course.title ?? "" });
        bySchool.set(course.school_id as string, list);
        perStudent.set(sid, bySchool);
      }
    }

    // Students with the same list in the same school get one delivery together.
    const groups = new Map<string, { schoolId: string; items: Row[]; students: string[] }>();
    for (const [sid, bySchool] of perStudent) {
      for (const [schoolId, items] of bySchool) {
        const key = `${schoolId}|${items.map((i) => i.id).sort().join(",")}`;
        const g = groups.get(key) ?? { schoolId, items, students: [] };
        g.students.push(sid);
        groups.set(key, g);
      }
    }

    for (const g of groups.values()) {
      const items = [...g.items].sort((x, y) => String(x.due_date).localeCompare(String(y.due_date)));
      const first = items[0];
      const line = (l: Locale, i: Row) =>
        t(l, "notifications.due_soon.line", { title: String(i.title ?? ""), course: String(i.courseTitle ?? ""), date: formatDateTimeUtcL(String(i.due_date), l) });
      const r = await deliver({
        recipients: g.students.map((userId) => ({ userId })),
        type: "assignment_due_soon",
        category: "assignments",
        title: (l) =>
          items.length === 1
            ? t(l, "notifications.due_soon.title_single", { title: String(first.title ?? "") })
            : t(l, "notifications.due_soon.title_many", { count: items.length }),
        body: (l) => items.map((i) => line(l, i)).join("\n"),
        link: items.length === 1 ? `/dashboard/student/courses/${first.course_id as string}` : "/dashboard/student/assignments",
        schoolId: g.schoolId,
        membersOnly: true,
        metadata: { assignmentIds: items.map((i) => i.id), courseId: items.length === 1 ? first.course_id : null },
        orThrow: true,
      });
      notified += r.inApp;
    }
    return notified;
  } catch (err) {
    logger.error({ err: (err as Error).message }, "[due-soon] dispatch failed");
    // Nobody heard yet: the next run tells them. Once somebody has, not again.
    if (notified === 0) await releaseEvents(claimed.map((a) => dueKey(a)));
    return notified;
  }
}
