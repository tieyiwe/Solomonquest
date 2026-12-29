import { appendAll } from "./appendAll";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { claimRecurringEvent, deliver, isSettled, releaseEvents } from "./notifications";
import { formatDateTimeUtcL, t, type Locale } from "../i18n";
import { mentionsHidden } from "./deletedPrograms";
import { isNotOpenYet } from "./availability";
import { again, notThere } from "./must";

/**
 * "Due soon": a day before a published assignment is due, every student
 * actively enrolled in its course who hasn't handed it in gets one
 * notification (a student with an extension: a day before THEIR date, which
 * used to pass without a word), listing everything of theirs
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

/** A student's own later date falling in the window. */
interface Personal { assignment: Row; studentId: string; key: string }

/** Extensions that end in the window, for published work the student can still hand in and isn't told of yet. */
async function personalDue(now: Date, until: Date): Promise<Personal[]> {
  const { data: rows, error } = await supabaseAdmin
    .from("assignment_extensions")
    .select("assignment_id, student_id, extended_due_at")
    .gt("extended_due_at", now.toISOString())
    .lte("extended_due_at", until.toISOString());
  if (error) {
    if (!notThere(error.code)) logger.warn({ err: error.message }, "[due-soon] extension lookup failed");
    return [];
  }
  if (!rows?.length) return [];
  const ids = [...new Set(rows.map((e) => e.assignment_id as string))];
  const [assignments, submissions] = await Promise.all([
    inChunks<Row>(ids, (p) => supabaseAdmin.from("assignments").select("*").in("id", p).eq("is_published", true)),
    inChunks<Row>(ids, (p) => supabaseAdmin.from("submissions").select("assignment_id, student_id, status").in("assignment_id", p).in("status", ["submitted", "graded"])),
  ]);
  const byId = new Map(assignments.map((a) => [a.id as string, a]));
  const courseIds = [...new Set(assignments.map((a) => a.course_id as string).filter(Boolean))];
  const enrolled = new Set(
    (await inChunks<Row>(courseIds, (p) => supabaseAdmin.from("course_enrollments").select("course_id, student_id").in("course_id", p).eq("status", "active"))).map((e) => `${e.course_id}:${e.student_id}`)
  );
  const handedIn = new Set(submissions.map((s) => `${s.assignment_id}:${s.student_id}`));
  const out: Personal[] = [];
  for (const e of rows) {
    const a = byId.get(e.assignment_id as string);
    if (!a || !laterThanClass(e, a) || isNotOpenYet(a, now.getTime())) continue;
    if (!enrolled.has(`${a.course_id}:${e.student_id}`) || handedIn.has(`${a.id}:${e.student_id}`)) continue;
    const key = `due_soon:${a.id as string}:${e.student_id as string}:${e.extended_due_at as string}`;
    if (isSettled(key) || (await mentionsHidden([a.course_id, a.id]))) continue;
    out.push({ assignment: { ...a, due_date: e.extended_due_at }, studentId: e.student_id as string, key });
  }
  return out;
}

/** The extension is what gives the student their time (not once the class's own date is later, or there is none). */
const laterThanClass = (e: Row, a: Row): boolean => !!a.due_date && Date.parse(e.extended_due_at as string) > Date.parse(a.due_date as string);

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

  // Not open yet (assignment-start-dates.sql): it isn't announced, so it isn't reminded either.
  const ids = due.map((a) => a.id as string);
  const { data: starts, error: startErr } = ids.length
    ? await supabaseAdmin.from("assignments").select("id, available_from").in("id", ids)
    : { data: [] as { id: string; available_from: string | null }[], error: null };
  const notOpen = new Set(
    startErr ? [] : (starts ?? []).filter((s) => s.available_from && Date.parse(s.available_from as string) > now.getTime()).map((s) => s.id as string)
  );

  const forClass: Row[] = [];
  for (const a of due) {
    if (notOpen.has(a.id as string) || isSettled(dueKey(a))) continue;
    // Nothing about a course of a deleted program (lib/deletedPrograms.ts).
    if (await mentionsHidden([a.course_id, a.id])) continue;
    forClass.push(a);
  }
  const personal = await personalDue(now, until).catch((err) => {
    logger.warn({ err: (err as Error).message }, "[due-soon] own dates could not be read");
    return [] as Personal[];
  });
  const courseIds = [...new Set([...forClass, ...personal.map((p) => p.assignment)].map((a) => a.course_id as string).filter(Boolean))];
  if (courseIds.length === 0) return 0;
  let courses: Row[];
  try {
    courses = await inChunks<Row>(courseIds, (p) => supabaseAdmin.from("courses").select("id, title, school_id").in("id", p));
  } catch (err) {
    logger.error({ err: (err as Error).message }, "[due-soon] course lookup failed");
    return 0;
  }
  const courseById = new Map(courses.map((c) => [c.id as string, c]));

  // One school after the other, each claimed when its turn comes: claimed all
  // at once, a server that stopped halfway left every school after it untold.
  let notified = 0;
  for (const schoolId of new Set(courses.map((c) => c.school_id as string).filter(Boolean))) {
    const here = (a: Row) => courseById.get(a.course_id as string)?.school_id === schoolId;
    notified += await tellSchool(schoolId, forClass.filter(here), personal.filter((p) => here(p.assignment)), courseById);
  }
  return notified;
}

/** One school's reminders. Never throws: the other schools go on. */
async function tellSchool(schoolId: string, forClass: Row[], own: Personal[], courseById: Map<string, Row>): Promise<number> {
  // Claim each (assignment, due date) once.
  const claimed: Row[] = [];
  for (const a of forClass) if (await claimRecurringEvent(dueKey(a))) claimed.push(a);
  const personal: Personal[] = [];
  for (const p of own) if (await claimRecurringEvent(p.key)) personal.push(p);
  if (claimed.length === 0 && personal.length === 0) return 0;

  let notified = 0;
  try {
    const courseIds = [...new Set([...claimed, ...personal.map((p) => p.assignment)].map((a) => a.course_id as string))];
    const assignmentIds = claimed.map((a) => a.id as string);
    const [enrollments, submissions, extensions] = await Promise.all([
      inChunks<Row>(courseIds, (p) => supabaseAdmin.from("course_enrollments").select("course_id, student_id").in("course_id", p).eq("status", "active")),
      inChunks<Row>(assignmentIds, (p) => supabaseAdmin.from("submissions").select("assignment_id, student_id, status").in("assignment_id", p)),
      inChunks<Row>(assignmentIds, (p) => supabaseAdmin.from("assignment_extensions").select("assignment_id, student_id, extended_due_at").in("assignment_id", p)).catch(() => [] as Row[]),
    ]);
    const handedIn = new Set(submissions.filter((s) => s.status === "submitted" || s.status === "graded").map((s) => `${s.assignment_id}:${s.student_id}`));
    // Theirs is another date: personalDue() tells them when that one comes.
    const claimedById = new Map(claimed.map((a) => [a.id as string, a]));
    const ownDate = new Set(
      extensions.filter((e) => e.extended_due_at && laterThanClass(e, claimedById.get(e.assignment_id as string) ?? {})).map((e) => `${e.assignment_id}:${e.student_id}`)
    );
    const studentsOf = new Map<string, string[]>();
    for (const e of enrollments) studentsOf.set(e.course_id as string, [...(studentsOf.get(e.course_id as string) ?? []), e.student_id as string]);

    // student -> their assignments due soon
    const perStudent = new Map<string, Row[]>();
    const toTell = [
      ...claimed.map((a) => ({ a, students: (studentsOf.get(a.course_id as string) ?? []).filter((sid) => !handedIn.has(`${a.id}:${sid}`) && !ownDate.has(`${a.id}:${sid}`)) })),
      ...personal.map((p) => ({ a: p.assignment, students: [p.studentId] })),
    ];
    for (const { a, students } of toTell) {
      const courseTitle = courseById.get(a.course_id as string)?.title ?? "";
      for (const sid of students) perStudent.set(sid, [...(perStudent.get(sid) ?? []), { ...a, courseTitle }]);
    }

    // Students with the same list get one delivery together.
    const groups = new Map<string, { items: Row[]; students: string[] }>();
    for (const [sid, items] of perStudent) {
      const key = items.map((i) => `${i.id}@${i.due_date}`).sort().join(",");
      const g = groups.get(key) ?? { items, students: [] };
      g.students.push(sid);
      groups.set(key, g);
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
        schoolId,
        membersOnly: true,
        metadata: { assignmentIds: items.map((i) => i.id), courseId: items.length === 1 ? first.course_id : null },
        orThrow: true,
      });
      notified += r.inApp;
    }
    return notified;
  } catch (err) {
    logger.error({ err: (err as Error).message, schoolId }, "[due-soon] dispatch failed");
    // Nobody here heard yet: the next run tells them. Once somebody has, not again.
    if (notified === 0) {
      await again(() => releaseEvents([...claimed.map((a) => dueKey(a)), ...personal.map((p) => p.key)]))
        .catch((e) => logger.error({ err: (e as Error).message, schoolId }, "[due-soon] could not be given back"));
    }
    return notified;
  }
}
