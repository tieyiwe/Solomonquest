import { schoolZones, type Zone } from "./schoolDay";
import { must } from "./must";
import { supabaseAdmin } from "./supabase";
import { teacherOfRecordLink } from "./staffLinks";
import { memberIdsWithRole } from "./memberships";
import { logger } from "./logger";
import { invalidateSchoolCaches } from "./ttlCache";
import { isValidTimezone, localParts, zonedTimeToUtc } from "./digestSchedule";
import { DEFAULT_RISK_THRESHOLDS, getRiskThresholds } from "./studentProgress";
import { dispatchNotifications, type AudienceRecipient } from "./notifyAudience";
import { msg } from "../i18n";

/**
 * Session-day attendance: the course meeting schedule, teacher roll-call
 * saves, automatic capture from self check-in / course video sessions /
 * course chat calls, the audit trail and the at-risk alerts
 * (attendance-sessions.sql). The rate definition lives in attendanceStats.ts.
 */
export * from "./attendanceStats";
import { absenceStreak, attendancePercentOf, isAttendanceStatus, tallyAttendance, type AttendanceStatus } from "./attendanceStats";

// ─── Schedule & dates ────────────────────────────────────────────────────────

export interface CourseScheduleRow {
  id: string;
  school_id: string | null;
  teacher_id: string | null;
  title?: string | null;
  is_live?: boolean | null;
  class_date?: string | null;
  meeting_days?: number[] | null;
  meeting_time?: string | null;
  meeting_timezone?: string | null;
  /** The school's own zone, for a course without one (inSchoolZones). */
  school_zone?: Zone;
}

/**
 * How long a live class counts as live. The teacher starts one with a button
 * and nothing tells us when it is over (people just close the call), so a
 * class started weeks ago still showed "Join" to its students and let them
 * check in on days the course doesn't meet. Six hours covers the longest
 * class started in one go; a longer day is started again.
 */
export const LIVE_CLASS_HOURS = 6;
/** Live classes started before this moment are over. */
export function liveSince(now: number = Date.now()): string {
  return new Date(now - LIVE_CLASS_HOURS * 3600_000).toISOString();
}
export const startedRecently = (startedAt: unknown): boolean => typeof startedAt === "string" && Date.parse(startedAt) >= Date.parse(liveSince());

export const COURSE_SCHEDULE_COLUMNS =
  "id, school_id, teacher_id, title, is_live, class_date, meeting_days, meeting_time, meeting_timezone";

/** The course's own zone, else its school's, else UTC. The row must come from inSchoolZones. */
export function courseTimezone(c: Pick<CourseScheduleRow, "meeting_timezone" | "school_zone">): string {
  return c.meeting_timezone && isValidTimezone(c.meeting_timezone) ? c.meeting_timezone : (c.school_zone ?? "UTC");
}

/** Schedule rows as read from the database, each knowing its school's zone when it has none of its own. */
export async function inSchoolZones(rows: unknown[] | null | undefined): Promise<CourseScheduleRow[]> {
  const courses = (rows ?? []) as CourseScheduleRow[];
  const zones = await schoolZones(courses.filter((c) => !c.meeting_timezone).map((c) => c.school_id as string));
  return courses.map((c) => ({ ...c, school_zone: zones.get(c.school_id as string) ?? null }));
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The calendar date (YYYY-MM-DD) of an instant in a timezone. */
export function localDate(tz: string, at: Date = new Date()): string {
  const p = localParts(at, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export function isIsoDate(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
}

export function weekdayOf(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

/** Does the course's schedule say it meets on `date` (a one-off live class date or a weekly day)? */
export function scheduledOn(c: CourseScheduleRow, date: string): boolean {
  if (c.is_live && c.class_date && String(c.class_date).slice(0, 10) === date) return true;
  const days = Array.isArray(c.meeting_days) ? c.meeting_days.map(Number) : [];
  return days.includes(weekdayOf(date));
}

/**
 * Does the course have class on `date` (today): its schedule, a one-off live
 * class, a session already opened (by the teacher, or by the roll), or a live
 * video class running now? Students can only be there by themselves on such a day.
 */
export async function hasClassOn(course: CourseScheduleRow, date: string): Promise<boolean> {
  if (scheduledOn(course, date)) return true;
  const [{ data: sess }, { data: video }] = await Promise.all([
    supabaseAdmin.from("attendance_sessions").select("id").eq("course_id", course.id).eq("session_date", date).maybeSingle(),
    supabaseAdmin.from("video_sessions").select("id").eq("course_id", course.id).eq("is_active", true).gte("started_at", liveSince()).limit(1),
  ]);
  return !!sess || (video ?? []).length > 0;
}

/** The scheduled start of the session on `date` as an ISO instant, when the course has a meeting time. */
export function scheduledStart(c: CourseScheduleRow, date: string): string | null {
  if (!c.meeting_time || !/^([01]\d|2[0-3]):[0-5]\d$/.test(c.meeting_time)) return null;
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = c.meeting_time.split(":").map(Number);
  return zonedTimeToUtc(y, m, d, hh, mm, courseTimezone(c)).toISOString();
}

export function isLateArrival(joinedAt: string, startsAt: string | null, graceMinutes: number): boolean {
  if (!startsAt) return false;
  return new Date(joinedAt).getTime() > new Date(startsAt).getTime() + graceMinutes * 60_000;
}

// ─── Access ──────────────────────────────────────────────────────────────────

export interface Caller {
  userId?: string;
  userRole?: string;
  schoolId?: string;
}

export function isSchoolAdmin(role?: string) {
  return role === "admin" || role === "super_admin";
}

/**
 * Who may take or edit a course's roll: the course's teacher (in their
 * current school) and that school's admins; super admins anywhere.
 */
export async function loadMarkableCourse(
  caller: Caller,
  courseId: string
): Promise<{ ok: true; course: CourseScheduleRow } | { ok: false; status: number; error: string }> {
  if (!isSchoolAdmin(caller.userRole) && caller.userRole !== "teacher") return { ok: false, status: 403, error: "Forbidden" };
  if (!courseId) return { ok: false, status: 400, error: "courseId is required" };
  const { data: course, error } = await supabaseAdmin.from("courses").select(COURSE_SCHEDULE_COLUMNS).eq("id", courseId).maybeSingle();
  if (error || !course) return { ok: false, status: 404, error: "Course not found" };
  const [c] = await inSchoolZones([course]);
  if (caller.userRole !== "super_admin" && c.school_id !== caller.schoolId) return { ok: false, status: 404, error: "Course not found" };
  if (caller.userRole === "teacher" && c.teacher_id !== caller.userId) return { ok: false, status: 403, error: "You do not teach this course" };
  return { ok: true, course: c };
}

// ─── Sessions ────────────────────────────────────────────────────────────────

export interface SessionRow {
  id: string;
  course_id: string;
  session_date: string;
  starts_at: string | null;
  source: string;
  started_by: string | null;
  created_at?: string | null;
}

/**
 * The course's session for `date`, created if missing (one per course per
 * day: attendance_sessions_course_date_key). A start time is filled in when
 * the row has none yet.
 */
export async function ensureSession(
  course: CourseScheduleRow,
  date: string,
  opts: { source: string; startedBy?: string | null; startsAt?: string | null }
): Promise<SessionRow | null> {
  const now = new Date().toISOString();
  const startsAt = opts.startsAt ?? scheduledStart(course, date);
  try {
    await supabaseAdmin.from("attendance_sessions").upsert(
      {
        school_id: course.school_id,
        course_id: course.id,
        session_date: date,
        starts_at: startsAt,
        source: opts.source,
        started_by: opts.startedBy ?? null,
        created_at: now,
        updated_at: now,
      },
      { onConflict: "course_id,session_date", ignoreDuplicates: true }
    );
    const { data } = await supabaseAdmin
      .from("attendance_sessions")
      .select("id, course_id, session_date, starts_at, source, started_by, created_at")
      .eq("course_id", course.id)
      .eq("session_date", date)
      .maybeSingle();
    const row = (data as SessionRow | null) ?? null;
    if (row && !row.starts_at && startsAt) {
      await supabaseAdmin.from("attendance_sessions").update({ starts_at: startsAt, updated_at: now }).eq("id", row.id);
      row.starts_at = startsAt;
    }
    return row;
  } catch (err) {
    logger.warn({ err }, "attendance: could not ensure session (attendance-sessions.sql applied?)");
    return null;
  }
}

// ─── Records ─────────────────────────────────────────────────────────────────

export const RECORD_COLUMNS =
  "id, course_id, student_id, session_date, status, note, checkin_method, checked_in_at, last_joined_at, join_count, marked_by, marked_at, session_id, created_at, updated_at";

type Row = Record<string, any>;

async function writeAudit(rows: Row[]): Promise<void> {
  if (rows.length === 0) return;
  const { error } = await supabaseAdmin.from("attendance_audit").insert(rows);
  if (error) logger.warn({ err: error }, "attendance: audit insert failed");
}

async function activeEnrolled(courseId: string, studentIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const unique = Array.from(new Set(studentIds.filter(Boolean)));
  for (let i = 0; i < unique.length; i += 150) {
    // Not answered isn't "not enrolled": these marks were dropped, with "saved" for the rest.
    const data = must(await supabaseAdmin
      .from("course_enrollments")
      .select("student_id")
      .eq("course_id", courseId)
      .eq("status", "active")
      .in("student_id", unique.slice(i, i + 150)));
    for (const e of data ?? []) out.add(e.student_id as string);
  }
  return out;
}

export const MAX_ROLL_ENTRIES = 5000;

export interface MarkEntry {
  studentId: string;
  /** null clears the mark (back to "not marked"). */
  status: AttendanceStatus | null;
  /** undefined keeps the existing note; "" or null clears it. */
  note?: string | null;
  /**
   * How long ago the teacher made this mark, in milliseconds (marks made with
   * no connection are sent later, sometimes days later). A mark that someone
   * made after that moment is not replaced by it. An age, not a time: the
   * device's clock may be wrong, the time it measures between two moments isn't.
   */
  ageMs?: number;
}

/** Marks kept on a device are sent at most this long after they were made. */
const MAX_MARK_AGE_MS = 60 * 86400000;

export type SaveResult =
  | { ok: true; saved: number; unchanged: number; superseded: number; notEnrolled: number; records: Row[] }
  | { ok: false; status: number; error: string };

/**
 * A teacher's (or admin's) roll-call save for one course and date. Every
 * entry is an upsert on (course, student, date), so re-sending the same roll
 * changes nothing, and two saves racing each other can never create a
 * second row. A teacher's mark always replaces an automatic one (the join
 * time is kept and shown next to it). Each real change is written to the
 * audit trail, and at-risk alerts are re-evaluated for the students touched.
 */
export async function saveMarks(course: CourseScheduleRow, date: string, entries: MarkEntry[], actorId: string): Promise<SaveResult> {
  if (entries.length === 0) return { ok: true, saved: 0, unchanged: 0, superseded: 0, notEnrolled: 0, records: [] };
  // "Mark all present" sends every enrolled student, so the cap must be above
  // the largest course: at 1,000 a 1,500-student course could not be saved.
  if (entries.length > MAX_ROLL_ENTRIES) return { ok: false, status: 400, error: "Too many entries" };
  const byStudent = new Map<string, MarkEntry>();
  for (const e of entries) {
    if (!e || typeof e.studentId !== "string" || !e.studentId) return { ok: false, status: 400, error: "Each entry needs a studentId" };
    if (e.status !== null && !isAttendanceStatus(e.status)) return { ok: false, status: 400, error: "status must be present, late, absent, excused or null" };
    if (e.note !== undefined && e.note !== null && (typeof e.note !== "string" || e.note.length > 500)) {
      return { ok: false, status: 400, error: "note must be text of at most 500 characters" };
    }
    if (e.ageMs !== undefined && (typeof e.ageMs !== "number" || !Number.isFinite(e.ageMs) || e.ageMs < 0)) {
      return { ok: false, status: 400, error: "ageMs must be a number of milliseconds" };
    }
    byStudent.set(e.studentId, e); // last entry for a student wins
  }
  const allIds = Array.from(byStudent.keys());
  const enrolled = await activeEnrolled(course.id, allIds);
  const notEnrolled = allIds.filter((id) => !enrolled.has(id));
  // Nobody in the batch is in the course: refused. One student of a whole
  // roll who has since left the course: their mark is dropped and the rest
  // saved (the whole roll used to be refused, and the page then threw away
  // every unsent mark of the class).
  if (notEnrolled.length === allIds.length) return { ok: false, status: 400, error: "That student is not enrolled in this course" };
  for (const id of notEnrolled) byStudent.delete(id);
  const ids = Array.from(byStudent.keys());

  const { data: existingRows, error: exErr } = await supabaseAdmin
    .from("attendance")
    .select(RECORD_COLUMNS)
    .eq("course_id", course.id)
    .eq("session_date", date)
    .in("student_id", ids);
  if (exErr) return { ok: false, status: 500, error: exErr.message };
  const existing = new Map<string, Row>((existingRows ?? []).map((r: Row) => [r.student_id as string, r]));

  const session = await ensureSession(course, date, { source: "roll", startedBy: actorId });
  const now = new Date().toISOString();
  const upserts: Row[] = [];
  const clears: string[] = [];
  const audit: Row[] = [];
  let unchanged = 0;
  let superseded = 0;
  const nowMs = Date.now();

  for (const [studentId, e] of byStudent) {
    const prev = existing.get(studentId);
    // When the mark was made (now, unless it waited on the device).
    const madeMs = nowMs - Math.min(e.ageMs ?? 0, MAX_MARK_AGE_MS);
    // A mark that waited on a device never replaces one a person made after
    // it: a roll marked offline on Monday and sent on Thursday used to undo
    // Tuesday's corrections. (An automatic mark, marked_by null, always
    // gives way to a teacher's.)
    if (e.ageMs !== undefined && prev?.marked_by && Date.parse(String(prev.marked_at ?? "")) > madeMs) {
      superseded++;
      continue;
    }
    const note = e.note === undefined ? ((prev?.note as string | null) ?? null) : e.note ? e.note.trim() || null : null;
    if (e.status === null) {
      if (!prev) {
        unchanged++;
        continue;
      }
      clears.push(prev.id as string);
      audit.push({
        school_id: course.school_id, course_id: course.id, student_id: studentId, session_date: date, attendance_id: prev.id,
        old_status: prev.status ?? null, new_status: null, old_note: prev.note ?? null, new_note: null,
        source: "teacher", changed_by: actorId, changed_at: now,
      });
      continue;
    }
    if (prev && prev.status === e.status && (prev.note ?? null) === note && prev.marked_by) {
      unchanged++;
      continue;
    }
    upserts.push({
      course_id: course.id,
      student_id: studentId,
      session_date: date,
      status: e.status,
      note,
      marked_by: actorId,
      marked_at: new Date(madeMs).toISOString(),
      updated_at: now,
      session_id: (prev?.session_id as string | null) ?? session?.id ?? null,
    });
    audit.push({
      school_id: course.school_id, course_id: course.id, student_id: studentId, session_date: date, attendance_id: prev?.id ?? null,
      old_status: prev?.status ?? null, new_status: e.status, old_note: prev?.note ?? null, new_note: note,
      source: "teacher", changed_by: actorId, changed_at: now,
    });
  }

  if (upserts.length) {
    // One order for everyone: two people saving the same roll at once must not block each other.
    upserts.sort((a, b) => (String(a.student_id) < String(b.student_id) ? -1 : 1));
    const { error } = await supabaseAdmin.from("attendance").upsert(upserts, { onConflict: "course_id,student_id,session_date" });
    if (error) return { ok: false, status: 400, error: error.message };
  }
  if (clears.length) {
    const { error } = await supabaseAdmin.from("attendance").delete().in("id", clears);
    if (error) return { ok: false, status: 400, error: error.message };
  }
  // Fill in attendance_id on audit rows for records created just now.
  const { data: after } = await supabaseAdmin
    .from("attendance")
    .select(RECORD_COLUMNS)
    .eq("course_id", course.id)
    .eq("session_date", date)
    .in("student_id", ids);
  const afterBy = new Map<string, Row>((after ?? []).map((r: Row) => [r.student_id as string, r]));
  for (const a of audit) if (!a.attendance_id) a.attendance_id = afterBy.get(a.student_id)?.id ?? null;
  await writeAudit(audit);

  if (upserts.length || clears.length) {
    invalidateSchoolCaches(course.school_id);
    await evaluateAttendanceAlerts(course, ids);
  }
  return { ok: true, saved: upserts.length + clears.length, unchanged, superseded, notEnrolled: notEnrolled.length, records: after ?? [] };
}

export type ArrivalMethod = "self" | "call" | "video";

export interface ArrivalResult {
  recorded: boolean;
  /** The row already existed (teacher's mark or an earlier join): its status stands. */
  alreadyRecorded: boolean;
  status: string | null;
  checkedInAt: string | null;
  joinCount: number;
  sessionDate: string;
}

/**
 * A student arrived: self check-in, opened the course's live video session,
 * or joined a group call in the course's chat channel. First arrival wins:
 * it creates the day's record as present (late when past the session start
 * plus the school's grace window). Later joins only bump last_joined_at /
 * join_count. A mark the teacher already made is never changed; the join
 * time is filled in next to it when it had none.
 *
 * Callers must already have checked that `studentId` is an active, enrolled
 * student of the course in the caller's school.
 */
export async function recordArrival(
  course: CourseScheduleRow,
  studentId: string,
  method: ArrivalMethod,
  opts: { joinedAt?: string; startsAt?: string | null } = {}
): Promise<ArrivalResult> {
  const joinedAt = opts.joinedAt ?? new Date().toISOString();
  const date = localDate(courseTimezone(course), new Date(joinedAt));
  const sourceForSession = method === "self" ? "checkin" : method;
  const session = await ensureSession(course, date, { source: sourceForSession, startedBy: null, startsAt: opts.startsAt ?? null });
  // The arrival is written down either way: a grace period that can't be read is the usual one.
  const thresholds = await getRiskThresholds(course.school_id).catch(() => DEFAULT_RISK_THRESHOLDS);
  const startsAt = session?.starts_at ?? opts.startsAt ?? scheduledStart(course, date);
  const status: AttendanceStatus = isLateArrival(joinedAt, startsAt, thresholds.lateGraceMinutes) ? "late" : "present";

  const { data: inserted, error: insErr } = await supabaseAdmin
    .from("attendance")
    .upsert(
      {
        course_id: course.id,
        student_id: studentId,
        session_date: date,
        status,
        checkin_method: method,
        checked_in_at: joinedAt,
        last_joined_at: joinedAt,
        join_count: 1,
        session_id: session?.id ?? null,
        created_at: joinedAt,
        updated_at: joinedAt,
      },
      { onConflict: "course_id,student_id,session_date", ignoreDuplicates: true }
    )
    .select(RECORD_COLUMNS);
  if (insErr) throw new Error(insErr.message);

  const created = (inserted ?? [])[0] as Row | undefined;
  if (created) {
    await writeAudit([
      {
        school_id: course.school_id, course_id: course.id, student_id: studentId, session_date: date, attendance_id: created.id,
        old_status: null, new_status: status, old_note: null, new_note: null,
        source: method, changed_by: studentId, changed_at: joinedAt,
      },
    ]);
    invalidateSchoolCaches(course.school_id);
    await evaluateAttendanceAlerts(course, [studentId]);
    return { recorded: true, alreadyRecorded: false, status, checkedInAt: joinedAt, joinCount: 1, sessionDate: date };
  }

  // Already recorded today: keep the status, note the join.
  const { data: existing } = await supabaseAdmin
    .from("attendance")
    .select(RECORD_COLUMNS)
    .eq("course_id", course.id)
    .eq("student_id", studentId)
    .eq("session_date", date)
    .maybeSingle();
  if (!existing) return { recorded: false, alreadyRecorded: false, status: null, checkedInAt: null, joinCount: 0, sessionDate: date };
  const ex = existing as Row;
  const joinCount = Number(ex.join_count ?? 0) + 1;
  const patch: Row = { last_joined_at: joinedAt, join_count: joinCount };
  if (!ex.checked_in_at) {
    patch.checked_in_at = joinedAt;
    if (!ex.checkin_method || ex.checkin_method === "teacher") patch.checkin_method = method;
  }
  await supabaseAdmin.from("attendance").update(patch).eq("id", ex.id);
  return {
    recorded: false,
    alreadyRecorded: true,
    status: (ex.status as string | null) ?? null,
    checkedInAt: (patch.checked_in_at as string | undefined) ?? (ex.checked_in_at as string | null) ?? null,
    joinCount,
    sessionDate: date,
  };
}

/** Is `userId` an active student enrolled in the course (and a student of its school)? */
export async function isEnrolledStudent(course: CourseScheduleRow, userId: string, role?: string): Promise<boolean> {
  if (role !== "student") return false;
  const { data } = await supabaseAdmin
    .from("course_enrollments")
    .select("student_id")
    .eq("course_id", course.id)
    .eq("student_id", userId)
    .eq("status", "active")
    .maybeSingle();
  return !!data;
}

// ─── Alerts ──────────────────────────────────────────────────────────────────

export type AlertCondition = "below_threshold" | "consecutive_absences";

/**
 * Re-checks the attendance conditions for these students in one course and
 * notifies the course teacher and the school's admins (in-app, plus email
 * per their preferences) when a condition STARTS: an open row in
 * attendance_alerts blocks repeats until the condition has recovered, at
 * which point the row is resolved and a later relapse notifies again.
 * Parents hear about it through the parent digest (its at-risk reasons and
 * attendance section use the same numbers), not from this.
 */
export async function evaluateAttendanceAlerts(course: CourseScheduleRow, studentIds: string[]): Promise<void> {
  try {
    if (!course.school_id || studentIds.length === 0) return;
    const ids = Array.from(new Set(studentIds));
    const thresholds = await getRiskThresholds(course.school_id);
    const { data: rows, error } = await supabaseAdmin
      .from("attendance")
      .select("student_id, status, session_date")
      .eq("course_id", course.id)
      .in("student_id", ids);
    if (error) return;
    const { data: open, error: openErr } = await supabaseAdmin
      .from("attendance_alerts")
      .select("id, student_id, condition")
      .eq("course_id", course.id)
      .in("student_id", ids)
      .is("resolved_at", null);
    if (openErr) return; // attendance-sessions.sql not applied yet
    const openKey = new Set((open ?? []).map((a) => `${a.student_id}:${a.condition}`));
    const now = new Date().toISOString();
    const toResolve: string[] = [];
    const started: { studentId: string; condition: AlertCondition; value: number; threshold: number }[] = [];

    for (const sid of ids) {
      const mine = (rows ?? []).filter((r) => r.student_id === sid);
      const pct = attendancePercentOf(tallyAttendance(mine));
      const streak = absenceStreak(mine);
      const state: [AlertCondition, boolean, number, number][] = [
        ["below_threshold", pct !== null && pct < thresholds.minAttendancePercent, pct === null ? 0 : Math.round(pct * 10) / 10, thresholds.minAttendancePercent],
        ["consecutive_absences", streak >= thresholds.maxConsecutiveAbsences, streak, thresholds.maxConsecutiveAbsences],
      ];
      for (const [condition, active, value, threshold] of state) {
        const isOpen = openKey.has(`${sid}:${condition}`);
        if (active && !isOpen) started.push({ studentId: sid, condition, value, threshold });
        if (!active && isOpen) {
          for (const a of open ?? []) if (a.student_id === sid && a.condition === condition) toResolve.push(a.id as string);
        }
      }
    }

    if (toResolve.length) await supabaseAdmin.from("attendance_alerts").update({ resolved_at: now }).in("id", toResolve);

    const fresh: typeof started = [];
    for (const s of started) {
      // The partial unique index (one open alert per course/student/condition)
      // makes a concurrent duplicate fail here instead of notifying twice.
      const { error: insErr } = await supabaseAdmin.from("attendance_alerts").insert({
        school_id: course.school_id,
        course_id: course.id,
        student_id: s.studentId,
        condition: s.condition,
        value: s.value,
        threshold: s.threshold,
        opened_at: now,
      });
      if (!insErr) fresh.push(s);
    }
    if (fresh.length === 0) return;

    const [{ data: students }, adminIds] = await Promise.all([
      supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", fresh.map((f) => f.studentId)),
      memberIdsWithRole(course.school_id as string, "admin").catch(() => [] as string[]),
    ]);
    const nameOf = new Map((students ?? []).map((p) => [p.id as string, [p.first_name, p.last_name].filter(Boolean).join(" ") || "Student"]));
    // A teacher of record who is one of the school's admins opens the admin's roll.
    const teacherLink = course.teacher_id
      ? await teacherOfRecordLink(course.teacher_id as string, course.school_id as string, {
          teacher: `/dashboard/teacher/attendance?course=${course.id}`,
          admin: `/dashboard/admin/attendance?course=${course.id}`,
        })
      : null;
    for (const f of fresh) {
      const recipients: AudienceRecipient[] = [];
      if (course.teacher_id && teacherLink) recipients.push({ userId: course.teacher_id, link: teacherLink });
      for (const a of adminIds) recipients.push({ userId: a, link: `/dashboard/admin/at-risk` });
      const params = { name: nameOf.get(f.studentId) ?? "Student", course: course.title ?? "", value: f.value, target: f.threshold, count: f.value };
      dispatchNotifications({
        recipients,
        type: "attendance_alert",
        category: "attendance",
        title: msg(`notifications.attendance_alert.${f.condition}.title`, params),
        body: msg(`notifications.attendance_alert.${f.condition}.body`, params),
        about: [f.studentId],
    metadata: { course_id: course.id, student_id: f.studentId, condition: f.condition },
        schoolId: course.school_id,
        membersOnly: ["admin", "teacher"],
      });
    }
  } catch (err) {
    logger.warn({ err }, "attendance: alert evaluation failed");
  }
}
