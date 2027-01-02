import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { again, must } from "./must";
import { msg } from "../i18n";
import { deliver } from "./notifications";

/**
 * Start dates ("available from") for assignments and quizzes
 * (assignment-start-dates.sql).
 *
 *   available_from NULL  -> open as soon as it is published (every older row)
 *   available_from later -> students see the title and dates only: no
 *                           instructions, attachments, video, questions,
 *                           attempts or submissions until then. Teachers and
 *                           admins always see everything.
 *
 * The "new assignment / quiz" notice goes out once, when the item is both
 * published and open: right away on publish, or from the scheduled job
 * (dispatchDueOpenings) once the start passes. open_notified_at is the
 * sent flag, claimed atomically so two instances never both send it.
 *
 * Every reader tolerates the migration not having been run: the columns are
 * then absent from select("*") rows, so everything counts as open.
 */

export type ScheduledKind = "assignment" | "quiz";

/** Columns that only exist once assignment-start-dates.sql has been run. */
export const START_DATE_COLUMNS = ["available_from", "open_notified_at"];

/** True when a database error is about a start-date column that isn't there yet. */
export function isMissingStartDateColumn(message: string | undefined | null): boolean {
  return !!message && /available_from|open_notified_at/.test(message);
}

/** Whether the row came from a database that has the start-date columns. */
export function hasStartDateColumns(row: Record<string, unknown> | null | undefined): boolean {
  return !!row && "open_notified_at" in row;
}

/** The row's start as an ISO string, or null (no start date). */
export function availableFromOf(row: Record<string, unknown> | null | undefined): string | null {
  const v = row?.available_from;
  return typeof v === "string" && v ? v : null;
}

/** True while the item's start date is still in the future. */
export function isNotOpenYet(row: Record<string, unknown> | null | undefined, now: number = Date.now()): boolean {
  const from = availableFromOf(row);
  if (!from) return false;
  const t = Date.parse(from);
  return Number.isFinite(t) && t > now;
}

/** The refusal students get before the start: 403 with code not_open_yet and the opening time. */
export function notOpenRefusal(row: Record<string, unknown>): { status: 403; error: string; code: "not_open_yet"; opensAt: string } {
  const opensAt = new Date(availableFromOf(row) as string).toISOString();
  return { status: 403, error: `This opens on ${opensAt}`, code: "not_open_yet", opensAt };
}

/**
 * Reads a start date from a create/update body (`available_from`,
 * `availableFrom`, or `startDate`).
 *   undefined -> not sent; null/"" -> clear it; otherwise an ISO timestamp.
 */
export function parseAvailableFromInput(body: Record<string, unknown>): { value?: string | null; error?: string } {
  const raw = body.available_from !== undefined ? body.available_from : body.availableFrom !== undefined ? body.availableFrom : body.startDate;
  if (raw === undefined) return {};
  if (raw === null || raw === "") return { value: null };
  if (typeof raw !== "string" || isNaN(Date.parse(raw))) return { error: "available_from must be a valid date" };
  return { value: new Date(raw).toISOString() };
}

/** Reads a due date the same way (`due_date` or `dueDate`). */
export function parseDueDateInput(body: Record<string, unknown>): { value?: string | null; error?: string } {
  const raw = body.due_date !== undefined ? body.due_date : body.dueDate;
  if (raw === undefined) return {};
  if (raw === null || raw === "") return { value: null };
  if (typeof raw !== "string" || isNaN(Date.parse(raw))) return { error: "due_date must be a valid date" };
  return { value: new Date(raw).toISOString() };
}

/**
 * Start must be before due, judged on the values the row will have after
 * this write (sent values win over the stored ones).
 */
export function scheduleError(
  updates: Record<string, unknown>,
  existing: Record<string, unknown> | null
): { error: string; code: "start_after_due" } | null {
  const from = "available_from" in updates ? (updates.available_from as string | null) : availableFromOf(existing);
  const due = "due_date" in updates ? (updates.due_date as string | null) : ((existing?.due_date as string | null | undefined) ?? null);
  if (from && due && Date.parse(from) >= Date.parse(due)) {
    return { error: "The start date must be before the due date", code: "start_after_due" };
  }
  return null;
}

/**
 * Sets open_notified_at in an update so the notice goes out at the right
 * time: cleared when the item is (re)published, or when its start moves into
 * the future, so the next opening is announced; announceIfOpen() / the
 * scheduled job then claim it.
 */
export function resetOpenNoticeIfNeeded(
  updates: Record<string, unknown>,
  existing: Record<string, unknown>
): void {
  if (!hasStartDateColumns(existing)) return;
  const publishing = updates.is_published === true && existing.is_published !== true;
  const startMovedLater =
    "available_from" in updates &&
    updates.available_from !== null &&
    Date.parse(updates.available_from as string) > Date.now() &&
    updates.available_from !== existing.available_from;
  if (publishing || startMovedLater) updates.open_notified_at = null;
}

/** Notifies a course's active students that an assignment or quiz is now open. */
async function notifyStudentsOpen(kind: ScheduledKind, row: Record<string, unknown>): Promise<void> {
  const courseId = row.course_id as string;
  const enrollments = await again(async () => must(await supabaseAdmin
    .from("course_enrollments")
    .select("student_id")
    .eq("course_id", courseId)
    .eq("status", "active")));
  if (!enrollments || enrollments.length === 0) return;
  const title = String(row.title ?? "");
  // Through the shared fan-out so the student's notification preferences
  // ("assignments"), language and email delivery apply.
  await deliver({
    recipients: enrollments.map((e: Record<string, unknown>) => ({
      userId: e.student_id as string,
      link: kind === "quiz" ? "/dashboard/student/quizzes" : `/dashboard/student/courses/${courseId}`,
    })),
    type: kind === "quiz" ? "quiz_published" : "assignment_published",
    category: "assignments",
    title: msg(kind === "quiz" ? "notifications.quiz_published.title" : "notifications.assignment_published.title"),
    body: msg(kind === "quiz" ? "notifications.quiz_published.body" : "notifications.assignment_published.body", { title }),
    metadata: { courseId, referenceId: row.id, kind },
    courseId,
    // Only students who still belong to the course's school.
    membersOnly: true,
    orThrow: true,
  });
}

/** Claimed, and the notice could not go out: not announced yet after all. */
async function notifyOrGiveBack(kind: ScheduledKind, row: Record<string, unknown>): Promise<boolean> {
  try {
    await notifyStudentsOpen(kind, row);
    return true;
  } catch (err) {
    logger.error({ err, kind, id: row.id }, "[openings] notify failed");
    await supabaseAdmin.from(tableOf(kind)).update({ open_notified_at: null }).eq("id", row.id as string);
    return false;
  }
}

const tableOf = (kind: ScheduledKind) => (kind === "quiz" ? "quizzes" : "assignments");

/**
 * Sends the "now open" notice for a row that was just written, if it is
 * published, open, and not announced yet. The claim (open_notified_at null ->
 * now) makes it exactly-once across requests and the scheduled job.
 *
 * Before assignment-start-dates.sql: there is no flag, so an assignment is
 * announced when `justPublished` (the old behaviour); quizzes were never
 * announced and still aren't.
 */
export async function announceIfOpen(
  kind: ScheduledKind,
  row: Record<string, unknown>,
  opts: { justPublished: boolean }
): Promise<void> {
  try {
    if (row.is_published !== true) return;
    if (!hasStartDateColumns(row)) {
      if (kind === "assignment" && opts.justPublished) void notifyStudentsOpen(kind, row).catch((err) => logger.error({ err, id: row.id }, "[openings] notify failed"));
      return;
    }
    if (row.open_notified_at || isNotOpenYet(row)) return;
    const claim = () => supabaseAdmin
      .from(tableOf(kind))
      .update({ open_notified_at: new Date().toISOString() })
      .eq("id", row.id as string)
      .eq("is_published", true)
      .is("open_notified_at", null)
      .select("id")
      .maybeSingle();
    // Twice: the scheduled job announces only what has a start date, so
    // nobody would hear of this one.
    let claimed = await claim();
    if (claimed.error) claimed = await claim();
    // The answer to the teacher doesn't wait for the e-mails.
    if (must(claimed)) void notifyOrGiveBack(kind, row).catch((err) => logger.error({ err, id: row.id }, "[openings] could not be given back"));
  } catch (err) {
    logger.warn({ err, kind, id: row.id }, "[openings] announce failed");
  }
}

const BATCH = 100;

/**
 * Scheduled job: announces every published assignment/quiz whose start has
 * passed and whose notice hasn't gone out. Returns how many were sent.
 * Quietly does nothing until assignment-start-dates.sql has been run.
 */
export async function dispatchDueOpenings(): Promise<number> {
  let sent = 0;
  const nowIso = new Date().toISOString();
  for (const kind of ["assignment", "quiz"] as const) {
    const { data, error } = await supabaseAdmin
      .from(tableOf(kind))
      .select("*")
      .eq("is_published", true)
      .is("open_notified_at", null)
      .not("available_from", "is", null)
      .lte("available_from", nowIso)
      .order("available_from", { ascending: true })
      .limit(BATCH);
    if (error) {
      if (!isMissingStartDateColumn(error.message)) logger.error({ err: error.message, kind }, "[openings] load failed");
      continue;
    }
    for (const row of data ?? []) {
      const { data: claimed } = await supabaseAdmin
        .from(tableOf(kind))
        .update({ open_notified_at: new Date().toISOString() })
        .eq("id", row.id as string)
        .is("open_notified_at", null)
        .select("id")
        .maybeSingle();
      if (!claimed) continue; // another instance took it
      if (await notifyOrGiveBack(kind, row)) sent += 1;
    }
  }
  return sent;
}

/**
 * Student view of a not-yet-open assignment (camelCase API shape): title,
 * dates, points and type stay; content is removed.
 */
export function lockAssignmentView<T extends Record<string, unknown>>(view: T): T {
  return {
    ...withoutContent(view),
    notOpenYet: true,
    opensAt: view.availableFrom ?? null,
  };
}

const withoutContent = <T extends Record<string, unknown>>(view: T): T => ({
  ...view,
  description: null,
  instructions: null,
  fileUrl: null,
  videoUrl: null,
  videoDurationSeconds: null,
  rubric: null,
});

/** What locks an item for a student (ItemState in lib/courseProgress.ts). */
interface Lock { lockReason: string | null; lockTitle: string | null }

/** Student view of an assignment that waits for something else in the course: as above, with what comes first. */
export function lockedAssignmentView<T extends Record<string, unknown>>(view: T, lock: Lock): T {
  return { ...withoutContent(view), notOpenYet: false, opensAt: null, locked: true, lockTitle: lock.lockTitle, lockReason: lock.lockReason };
}

/** The same for a quiz row (snake_case). */
export function lockedQuizRow<T extends Record<string, unknown>>(row: T, lock: Lock): T {
  return { ...row, description: null, locked: true, lock_title: lock.lockTitle, lock_reason: lock.lockReason };
}

/** Student view of a not-yet-open quiz row (snake_case): no description. */
export function lockQuizRow<T extends Record<string, unknown>>(row: T): T {
  return { ...row, description: null, not_open_yet: true, opens_at: availableFromOf(row) };
}
