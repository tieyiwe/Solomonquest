import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { schoolRoleOf, tenantLookupFailed, type SchoolRole } from "../lib/tenant";
import { isValidTimezone } from "../lib/digestSchedule";
import { getRiskThresholds } from "../lib/studentProgress";
import {
  COURSE_SCHEDULE_COLUMNS,
  RECORD_COLUMNS,
  absenceStreak,
  attendancePercentOf,
  courseTimezone,
  ensureSession,
  isAttendanceStatus,
  isEnrolledStudent,
  isIsoDate,
  isSchoolAdmin,
  loadMarkableCourse,
  localDate,
  recordArrival,
  saveMarks,
  scheduledOn,
  scheduledStart,
  tallyAttendance,
  type CourseScheduleRow,
  type MarkEntry,
} from "../lib/attendance";

/**
 * Attendance (see lib/attendance.ts for the rate definition and
 * attendance-sessions.sql for the tables).
 *
 * Teachers of the course and the school's admins:
 *   GET  /attendance/today                          courses that meet today (+ roll progress)
 *   GET  /courses/:id/attendance/roll?date=         roll call for a date (default: today, course time)
 *   PUT  /courses/:id/attendance/roll               save marks { date, entries: [{studentId, status|null, note?}] }
 *   POST /courses/:id/attendance/sessions           "Start today's session" (ad hoc)
 *   PUT  /courses/:id/attendance/schedule           weekly meeting days / time / timezone
 *   GET  /courses/:id/attendance/summary            per-student rate, absence streak, sessions
 *   GET  /courses/:id/attendance/audit?date=        who changed what, when
 *   GET  /courses/:id/attendance/export.csv         every record with ISO 8601 timestamps
 *   GET  /courses/:id/attendance                    (older list form)
 *   POST /courses/:id/attendance                    (older single-mark form)
 *   GET  /attendance/live-class?course_id=          (older live check-in list)
 * Students:
 *   POST /attendance/checkin                        self check-in on a meeting day
 * Student / linked parent / the student's teachers / admins:
 *   GET  /students/:id/attendance                   history with timestamps
 */
const router: IRouter = Router();

type Row = Record<string, any>;

function param(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

function fullName(p: { first_name?: string | null; last_name?: string | null } | null | undefined): string | null {
  return [p?.first_name, p?.last_name].filter(Boolean).join(" ") || null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

async function profilesById(ids: string[]): Promise<Map<string, Row>> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  const out = new Map<string, Row>();
  for (let i = 0; i < unique.length; i += 150) {
    const { data } = await supabaseAdmin
      .from("profiles")
      .select("id, first_name, last_name, avatar_url, unique_student_id")
      .in("id", unique.slice(i, i + 150));
    for (const p of data ?? []) out.set(p.id as string, p);
  }
  return out;
}

/** "self" / "call" / "video" when the student arrived on their own; "teacher" once a teacher marked it. */
function sourceOf(r: Row | undefined): string | null {
  if (!r) return null;
  if (r.marked_by) return "teacher";
  return (r.checkin_method as string | null) ?? "teacher";
}

function recordJson(r: Row | undefined, markers: Map<string, Row>) {
  if (!r) {
    return {
      attendanceId: null, status: null, note: null, source: null, checkinMethod: null,
      checkedInAt: null, lastJoinedAt: null, joinCount: 0, markedAt: null, markedBy: null, createdAt: null, updatedAt: null,
    };
  }
  const marker = r.marked_by ? markers.get(r.marked_by as string) : undefined;
  return {
    attendanceId: r.id as string,
    status: (r.status as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    source: sourceOf(r),
    checkinMethod: (r.checkin_method as string | null) ?? null,
    checkedInAt: (r.checked_in_at as string | null) ?? null,
    lastJoinedAt: (r.last_joined_at as string | null) ?? null,
    joinCount: Number(r.join_count ?? 0) || (r.checked_in_at ? 1 : 0),
    markedAt: (r.marked_at as string | null) ?? null,
    markedBy: r.marked_by ? { id: r.marked_by as string, name: fullName(marker) } : null,
    createdAt: (r.created_at as string | null) ?? null,
    updatedAt: (r.updated_at as string | null) ?? (r.marked_at as string | null) ?? (r.checked_in_at as string | null) ?? null,
  };
}

function courseJson(c: CourseScheduleRow) {
  return {
    id: c.id,
    title: c.title ?? null,
    timezone: courseTimezone(c),
    meetingDays: Array.isArray(c.meeting_days) ? c.meeting_days.map(Number) : [],
    meetingTime: c.meeting_time ?? null,
    hasTimezone: !!c.meeting_timezone,
    isLive: !!c.is_live,
    classDate: c.class_date ? String(c.class_date).slice(0, 10) : null,
  };
}

async function activeStudentIds(courseId: string): Promise<string[]> {
  const out: string[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await supabaseAdmin
      .from("course_enrollments")
      .select("student_id")
      .eq("course_id", courseId)
      .eq("status", "active")
      .range(from, from + 999);
    out.push(...(data ?? []).map((e) => e.student_id as string));
    if (!data || data.length < 1000) break;
  }
  return out;
}

async function fail(res: any, access: { status: number; error: string }) {
  res.status(access.status).json({ error: access.error });
}

// ─── Roll call ────────────────────────────────────────────────────────────────

async function buildRoll(course: CourseScheduleRow, date: string) {
  const tz = courseTimezone(course);
  const today = localDate(tz);
  const studentIds = await activeStudentIds(course.id);
  const [{ data: records }, { data: session }, thresholds] = await Promise.all([
    supabaseAdmin.from("attendance").select(RECORD_COLUMNS).eq("course_id", course.id).eq("session_date", date),
    supabaseAdmin
      .from("attendance_sessions")
      .select("id, session_date, starts_at, source, started_by, created_at")
      .eq("course_id", course.id)
      .eq("session_date", date)
      .maybeSingle(),
    getRiskThresholds(course.school_id),
  ]);
  const byStudent = new Map<string, Row>((records ?? []).map((r: Row) => [r.student_id as string, r]));
  const markerIds = (records ?? []).map((r: Row) => r.marked_by as string).filter(Boolean);
  const people = await profilesById([...studentIds, ...markerIds, (session as Row | null)?.started_by as string]);
  const students = studentIds
    .map((id) => {
      const p = people.get(id);
      return {
        studentId: id,
        name: fullName(p) ?? "Student",
        firstName: (p?.first_name as string | null) ?? null,
        lastName: (p?.last_name as string | null) ?? null,
        avatarUrl: (p?.avatar_url as string | null) ?? null,
        uniqueStudentId: (p?.unique_student_id as string | null) ?? null,
        ...recordJson(byStudent.get(id), people),
      };
    })
    .sort((a, b) => (a.lastName ?? a.name).localeCompare(b.lastName ?? b.name) || a.name.localeCompare(b.name));
  const counts = { present: 0, late: 0, absent: 0, excused: 0, unmarked: 0 };
  for (const s of students) {
    if (s.status && isAttendanceStatus(s.status)) counts[s.status] += 1;
    else counts.unmarked += 1;
  }
  const sess = session as Row | null;
  return {
    course: courseJson(course),
    date,
    today,
    isToday: date === today,
    meetsOnDate: scheduledOn(course, date) || !!sess,
    session: sess
      ? {
          id: sess.id,
          startsAt: (sess.starts_at as string | null) ?? null,
          source: sess.source,
          startedBy: sess.started_by ? { id: sess.started_by, name: fullName(people.get(sess.started_by as string)) } : null,
          createdAt: sess.created_at ?? null,
        }
      : null,
    scheduledStartsAt: scheduledStart(course, date),
    lateGraceMinutes: thresholds.lateGraceMinutes,
    counts,
    students,
  };
}

function resolveDate(course: CourseScheduleRow, raw: unknown): { ok: true; date: string } | { ok: false; error: string } {
  const today = localDate(courseTimezone(course));
  if (raw === undefined || raw === null || raw === "") return { ok: true, date: today };
  if (!isIsoDate(raw)) return { ok: false, error: "date must be a date (YYYY-MM-DD)" };
  // Allow a day of slack for a teacher whose device is ahead of the course's timezone.
  const max = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  if (raw > max) return { ok: false, error: "You can't take attendance for a future date" };
  return { ok: true, date: raw };
}

router.get("/courses/:courseId/attendance/roll", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const access = await loadMarkableCourse(req, param(req.params.courseId));
  if (!access.ok) return fail(res, access);
  const d = resolveDate(access.course, req.query.date);
  if (!d.ok) {
    res.status(400).json({ error: d.error });
    return;
  }
  res.json(await buildRoll(access.course, d.date));
});

router.put("/courses/:courseId/attendance/roll", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const access = await loadMarkableCourse(req, param(req.params.courseId));
  if (!access.ok) return fail(res, access);
  const body = (req.body ?? {}) as { date?: unknown; entries?: unknown; markAllPresent?: unknown };
  const d = resolveDate(access.course, body.date);
  if (!d.ok) {
    res.status(400).json({ error: d.error });
    return;
  }
  let entries: MarkEntry[];
  if (body.markAllPresent === true) {
    // Everyone not yet marked becomes present; marks already made stand.
    const ids = await activeStudentIds(access.course.id);
    const { data: marked } = await supabaseAdmin
      .from("attendance")
      .select("student_id")
      .eq("course_id", access.course.id)
      .eq("session_date", d.date);
    const done = new Set((marked ?? []).map((r) => r.student_id as string));
    entries = ids.filter((id) => !done.has(id)).map((studentId) => ({ studentId, status: "present" as const }));
  } else {
    if (!Array.isArray(body.entries)) {
      res.status(400).json({ error: "entries must be a list" });
      return;
    }
    entries = (body.entries as Row[]).map((e) => ({ studentId: e?.studentId, status: e?.status ?? null, note: e?.note }));
  }
  const result = await saveMarks(access.course, d.date, entries, req.userId!);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  const roll = await buildRoll(access.course, d.date);
  res.json({ saved: result.saved, unchanged: result.unchanged, savedAt: new Date().toISOString(), ...roll });
});

router.post("/courses/:courseId/attendance/sessions", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const access = await loadMarkableCourse(req, param(req.params.courseId));
  if (!access.ok) return fail(res, access);
  const d = resolveDate(access.course, (req.body ?? {}).date);
  if (!d.ok) {
    res.status(400).json({ error: d.error });
    return;
  }
  const today = localDate(courseTimezone(access.course));
  const session = await ensureSession(access.course, d.date, {
    source: "adhoc",
    startedBy: req.userId,
    // Started now when it's today; otherwise the scheduled time (if any).
    startsAt: d.date === today ? scheduledStart(access.course, d.date) ?? new Date().toISOString() : null,
  });
  if (!session) {
    res.status(500).json({ error: "Could not start the session" });
    return;
  }
  res.status(201).json(await buildRoll(access.course, d.date));
});

router.put("/courses/:courseId/attendance/schedule", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const access = await loadMarkableCourse(req, param(req.params.courseId));
  if (!access.ok) return fail(res, access);
  const { meetingDays, meetingTime, meetingTimezone } = (req.body ?? {}) as Row;
  const updates: Row = {};
  if (meetingDays !== undefined) {
    if (!Array.isArray(meetingDays) || meetingDays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
      res.status(400).json({ error: "meetingDays must be a list of weekdays 0 (Sunday) to 6 (Saturday)" });
      return;
    }
    updates.meeting_days = Array.from(new Set(meetingDays as number[])).sort();
  }
  if (meetingTime !== undefined) {
    if (meetingTime !== null && meetingTime !== "" && !(typeof meetingTime === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(meetingTime))) {
      res.status(400).json({ error: "meetingTime must be HH:MM" });
      return;
    }
    updates.meeting_time = meetingTime || null;
  }
  if (meetingTimezone !== undefined) {
    if (meetingTimezone !== null && meetingTimezone !== "" && !isValidTimezone(meetingTimezone)) {
      res.status(400).json({ error: "meetingTimezone is not a valid time zone" });
      return;
    }
    updates.meeting_timezone = meetingTimezone || null;
  }
  if (Object.keys(updates).length === 0) {
    res.status(400).json({ error: "Nothing to update" });
    return;
  }
  const { data, error } = await supabaseAdmin.from("courses").update(updates).eq("id", access.course.id).select(COURSE_SCHEDULE_COLUMNS).maybeSingle();
  if (error || !data) {
    res.status(400).json({ error: error?.message ?? "Could not save the schedule" });
    return;
  }
  res.json(courseJson(data as unknown as CourseScheduleRow));
});

// ─── Today (dashboard card) ───────────────────────────────────────────────────

router.get("/attendance/today", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!isSchoolAdmin(req.userRole) && req.userRole !== "teacher") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  if (!req.schoolId) {
    res.json({ courses: [] });
    return;
  }
  let q = supabaseAdmin.from("courses").select(COURSE_SCHEDULE_COLUMNS).eq("school_id", req.schoolId);
  if (req.userRole === "teacher") q = q.eq("teacher_id", req.userId ?? "");
  const { data: rows, error } = await q.order("title", { ascending: true }).limit(500);
  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }
  const courses = (rows ?? []) as unknown as CourseScheduleRow[];
  const ids = courses.map((c) => c.id);
  const todayOf = new Map(courses.map((c) => [c.id, localDate(courseTimezone(c))]));
  const dates = Array.from(new Set(todayOf.values()));
  const [{ data: sessions }, { data: video }] = ids.length
    ? await Promise.all([
        supabaseAdmin.from("attendance_sessions").select("course_id, session_date, starts_at, source").in("course_id", ids).in("session_date", dates),
        supabaseAdmin.from("video_sessions").select("course_id, started_at").in("course_id", ids).eq("is_active", true),
      ])
    : [{ data: [] as Row[] }, { data: [] as Row[] }];
  const sessionOf = new Map<string, Row>();
  for (const s of sessions ?? []) if (todayOf.get(s.course_id as string) === s.session_date) sessionOf.set(s.course_id as string, s);
  const liveVideo = new Set((video ?? []).map((v) => v.course_id as string));

  const out = [];
  for (const c of courses) {
    const today = todayOf.get(c.id)!;
    const sess = sessionOf.get(c.id);
    const reason = liveVideo.has(c.id) ? "video" : sess ? "session" : scheduledOn(c, today) ? "schedule" : null;
    out.push({
      ...courseJson(c),
      today,
      meetsToday: reason !== null,
      reason,
      startsAt: (sess?.starts_at as string | null) ?? scheduledStart(c, today),
      enrolled: 0,
      marked: 0,
      present: 0,
      late: 0,
      absent: 0,
      excused: 0,
    });
  }
  // Roll progress only for today's courses.
  await Promise.all(
    out
      .filter((c) => c.meetsToday)
      .map(async (c) => {
        const studentIds = await activeStudentIds(c.id);
        c.enrolled = studentIds.length;
        if (!studentIds.length) return;
        const { data: recs } = await supabaseAdmin.from("attendance").select("student_id, status").eq("course_id", c.id).eq("session_date", c.today);
        const enrolled = new Set(studentIds);
        for (const r of recs ?? []) {
          if (!enrolled.has(r.student_id as string) || !isAttendanceStatus(r.status)) continue;
          c.marked += 1;
          c[r.status] += 1;
        }
      })
  );
  res.json({ courses: out });
});

// GET /attendance/my-today - a student's courses that meet today (check-in prompt)
router.get("/attendance/my-today", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (req.userRole !== "student") {
    res.json({ courses: [] });
    return;
  }
  const { data: enr } = await supabaseAdmin.from("course_enrollments").select("course_id").eq("student_id", req.userId ?? "").eq("status", "active");
  const ids = (enr ?? []).map((e) => e.course_id as string);
  if (!ids.length) {
    res.json({ courses: [] });
    return;
  }
  const { data: rows } = await supabaseAdmin.from("courses").select(COURSE_SCHEDULE_COLUMNS).in("id", ids).eq("school_id", req.schoolId ?? "");
  const courses = (rows ?? []) as unknown as CourseScheduleRow[];
  if (!courses.length) {
    res.json({ courses: [] });
    return;
  }
  const todayOf = new Map(courses.map((c) => [c.id, localDate(courseTimezone(c))]));
  const dates = Array.from(new Set(todayOf.values()));
  const cids = courses.map((c) => c.id);
  const [{ data: sessions }, { data: video }, { data: mine }] = await Promise.all([
    supabaseAdmin.from("attendance_sessions").select("course_id, session_date, starts_at").in("course_id", cids).in("session_date", dates),
    supabaseAdmin.from("video_sessions").select("course_id").in("course_id", cids).eq("is_active", true),
    supabaseAdmin.from("attendance").select("course_id, session_date, status, checked_in_at").eq("student_id", req.userId ?? "").in("course_id", cids).in("session_date", dates),
  ]);
  const sessionOf = new Map<string, Row>();
  for (const s of sessions ?? []) if (todayOf.get(s.course_id as string) === s.session_date) sessionOf.set(s.course_id as string, s);
  const live = new Set((video ?? []).map((v) => v.course_id as string));
  const recordOf = new Map<string, Row>();
  for (const r of mine ?? []) if (todayOf.get(r.course_id as string) === r.session_date) recordOf.set(r.course_id as string, r);
  res.json({
    courses: courses
      .filter((c) => live.has(c.id) || sessionOf.has(c.id) || scheduledOn(c, todayOf.get(c.id)!))
      .map((c) => ({
        id: c.id,
        title: c.title ?? null,
        today: todayOf.get(c.id),
        startsAt: (sessionOf.get(c.id)?.starts_at as string | null) ?? scheduledStart(c, todayOf.get(c.id)!),
        status: (recordOf.get(c.id)?.status as string | null) ?? null,
        checkedInAt: (recordOf.get(c.id)?.checked_in_at as string | null) ?? null,
      })),
  });
});

// ─── Summary, audit, export ───────────────────────────────────────────────────

async function allRecords(courseId: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabaseAdmin
      .from("attendance")
      .select(RECORD_COLUMNS)
      .eq("course_id", courseId)
      .order("session_date", { ascending: false })
      .range(from, from + 999);
    if (error || !data) break;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}

router.get("/courses/:courseId/attendance/summary", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const access = await loadMarkableCourse(req, param(req.params.courseId));
  if (!access.ok) return fail(res, access);
  const course = access.course;
  const [studentIds, records, thresholds, { data: sessionRows }] = await Promise.all([
    activeStudentIds(course.id),
    allRecords(course.id),
    getRiskThresholds(course.school_id),
    supabaseAdmin.from("attendance_sessions").select("session_date, starts_at, source").eq("course_id", course.id).order("session_date", { ascending: false }).limit(400),
  ]);
  const enrolled = new Set(studentIds);
  const people = await profilesById(studentIds);
  const byStudent = new Map<string, Row[]>();
  for (const r of records) {
    if (!enrolled.has(r.student_id as string)) continue;
    const list = byStudent.get(r.student_id as string) ?? [];
    list.push(r);
    byStudent.set(r.student_id as string, list);
  }
  const students = studentIds
    .map((id) => {
      const mine = byStudent.get(id) ?? [];
      const counts = tallyAttendance(mine);
      const pct = attendancePercentOf(counts);
      const streak = absenceStreak(mine);
      const last = mine[0];
      const p = people.get(id);
      return {
        studentId: id,
        name: fullName(p) ?? "Student",
        avatarUrl: (p?.avatar_url as string | null) ?? null,
        ...counts,
        percent: pct === null ? null : round1(pct),
        absenceStreak: streak,
        lastStatus: (last?.status as string | null) ?? null,
        lastSessionDate: (last?.session_date as string | null) ?? null,
        belowThreshold: pct !== null && pct < thresholds.minAttendancePercent,
        streakAlert: streak >= thresholds.maxConsecutiveAbsences,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const sessionMap = new Map<string, { date: string; startsAt: string | null; source: string | null; present: number; late: number; absent: number; excused: number; marked: number }>();
  for (const s of sessionRows ?? []) {
    sessionMap.set(s.session_date as string, { date: s.session_date as string, startsAt: (s.starts_at as string | null) ?? null, source: (s.source as string) ?? null, present: 0, late: 0, absent: 0, excused: 0, marked: 0 });
  }
  for (const r of records) {
    if (!enrolled.has(r.student_id as string) || !isAttendanceStatus(r.status)) continue;
    const d = r.session_date as string;
    const s = sessionMap.get(d) ?? { date: d, startsAt: null, source: null, present: 0, late: 0, absent: 0, excused: 0, marked: 0 };
    s[r.status as "present" | "late" | "absent" | "excused"] += 1;
    s.marked += 1;
    sessionMap.set(d, s);
  }
  const overall = tallyAttendance(records.filter((r) => enrolled.has(r.student_id as string)));
  const overallPct = attendancePercentOf(overall);
  res.json({
    course: courseJson(course),
    today: localDate(courseTimezone(course)),
    thresholds: { minAttendancePercent: thresholds.minAttendancePercent, maxConsecutiveAbsences: thresholds.maxConsecutiveAbsences },
    overall: { ...overall, percent: overallPct === null ? null : round1(overallPct) },
    enrolled: studentIds.length,
    students,
    sessions: Array.from(sessionMap.values()).sort((a, b) => b.date.localeCompare(a.date)),
  });
});

router.get("/courses/:courseId/attendance/audit", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const access = await loadMarkableCourse(req, param(req.params.courseId));
  if (!access.ok) return fail(res, access);
  let q = supabaseAdmin
    .from("attendance_audit")
    .select("id, student_id, session_date, old_status, new_status, old_note, new_note, source, changed_by, changed_at")
    .eq("course_id", access.course.id);
  if (typeof req.query.date === "string" && req.query.date) {
    if (!isIsoDate(req.query.date)) {
      res.status(400).json({ error: "date must be a date (YYYY-MM-DD)" });
      return;
    }
    q = q.eq("session_date", req.query.date);
  }
  if (typeof req.query.studentId === "string" && req.query.studentId) q = q.eq("student_id", req.query.studentId);
  const { data, error } = await q.order("changed_at", { ascending: false }).limit(500);
  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }
  const people = await profilesById([...(data ?? []).map((r) => r.student_id as string), ...(data ?? []).map((r) => r.changed_by as string)]);
  res.json(
    (data ?? []).map((r) => ({
      id: r.id,
      studentId: r.student_id,
      studentName: fullName(people.get(r.student_id as string)),
      sessionDate: r.session_date,
      oldStatus: r.old_status ?? null,
      newStatus: r.new_status ?? null,
      oldNote: r.old_note ?? null,
      newNote: r.new_note ?? null,
      source: r.source,
      changedBy: r.changed_by ? { id: r.changed_by, name: fullName(people.get(r.changed_by as string)) } : null,
      changedAt: r.changed_at,
    }))
  );
});

function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** ISO 8601 in UTC with its zone ("2026-12-18T09:03:00.000Z"). */
const isoOrEmpty = (v: unknown) => (v ? new Date(String(v)).toISOString() : "");

router.get("/courses/:courseId/attendance/export.csv", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const access = await loadMarkableCourse(req, param(req.params.courseId));
  if (!access.ok) return fail(res, access);
  const course = access.course;
  const [records, { data: sessions }] = await Promise.all([
    allRecords(course.id),
    supabaseAdmin.from("attendance_sessions").select("session_date, starts_at").eq("course_id", course.id),
  ]);
  const startOf = new Map((sessions ?? []).map((s) => [s.session_date as string, s.starts_at as string | null]));
  const people = await profilesById([...records.map((r) => r.student_id as string), ...records.map((r) => r.marked_by as string)]);
  const header = [
    "session_date", "session_starts_at", "student_id", "student_number", "student_name", "status", "note", "source",
    "checked_in_at", "last_joined_at", "join_count", "marked_by", "marked_at", "created_at", "updated_at",
  ];
  const lines = [header.join(",")];
  for (const r of records.slice().sort((a, b) => String(a.session_date).localeCompare(String(b.session_date)))) {
    const p = people.get(r.student_id as string);
    lines.push(
      [
        r.session_date,
        isoOrEmpty(startOf.get(r.session_date as string) ?? scheduledStart(course, r.session_date as string)),
        r.student_id,
        p?.unique_student_id ?? "",
        fullName(p) ?? "",
        r.status,
        r.note ?? "",
        sourceOf(r),
        isoOrEmpty(r.checked_in_at),
        isoOrEmpty(r.last_joined_at),
        Number(r.join_count ?? 0),
        r.marked_by ? fullName(people.get(r.marked_by as string)) ?? r.marked_by : "",
        isoOrEmpty(r.marked_at),
        isoOrEmpty(r.created_at),
        isoOrEmpty(r.updated_at),
      ]
        .map(csvCell)
        .join(",")
    );
  }
  const safeTitle = String(course.title ?? "course").replace(/[^\w.-]+/g, "-").slice(0, 60) || "course";
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="attendance-${safeTitle}.csv"`);
  res.send("\uFEFF" + lines.join("\r\n") + "\r\n");
});

// ─── A student's own history ──────────────────────────────────────────────────

router.get("/students/:id/attendance", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const rawId = param(req.params.id);
  const studentId = rawId === "me" ? req.userId ?? "" : rawId;
  const role = req.userRole;
  const { data: student } = await supabaseAdmin.from("profiles").select("id, role, school_id, first_name, last_name").eq("id", studentId).maybeSingle();
  // A school admin sees a student of THEIR school, who may be working in
  // another of their schools right now (their role here is the membership's).
  const isAdminView = role === "admin";
  let roleHere: SchoolRole | null = null;
  if (student && isAdminView) {
    try {
      roleHere = await schoolRoleOf(studentId, req.schoolId);
    } catch {
      tenantLookupFailed(res);
      return;
    }
  }
  if (!student || (isAdminView ? roleHere ?? student.role : student.role) !== "student") {
    res.status(404).json({ error: "Student not found" });
    return;
  }
  const { data: enrollments } = await supabaseAdmin.from("course_enrollments").select("course_id").eq("student_id", studentId).eq("status", "active");
  let courseIds = (enrollments ?? []).map((e) => e.course_id as string);

  let allowed = false;
  if (role === "super_admin") allowed = true;
  else if (role === "admin") allowed = roleHere === "student";
  else if (role === "student") allowed = studentId === req.userId;
  else if (role === "parent") {
    const { data: link } = await supabaseAdmin.from("parent_student_links").select("id").eq("parent_id", req.userId ?? "").eq("student_id", studentId).maybeSingle();
    allowed = !!link;
  } else if (role === "teacher" && courseIds.length > 0) {
    const { data: mine } = await supabaseAdmin.from("courses").select("id").eq("teacher_id", req.userId ?? "").eq("school_id", req.schoolId ?? "").in("id", courseIds);
    courseIds = (mine ?? []).map((c) => c.id as string);
    allowed = courseIds.length > 0;
  }
  if (!allowed) {
    res.status(403).json({ error: "You do not have access to this student's attendance" });
    return;
  }
  // Someone else's view (an admin, a parent) covers only the caller's
  // school, like the progress report: a student of several schools has
  // courses in each, and one school must not read another's attendance. The
  // student sees all of their own; a super admin everything.
  if (role !== "super_admin" && studentId !== req.userId && courseIds.length > 0) {
    if (!req.schoolId) courseIds = [];
    else {
      const { data: inSchool } = await supabaseAdmin.from("courses").select("id").eq("school_id", req.schoolId).in("id", courseIds);
      courseIds = (inSchool ?? []).map((c) => c.id as string);
    }
  }
  const filter = typeof req.query.courseId === "string" ? req.query.courseId : "";
  if (filter) courseIds = courseIds.filter((id) => id === filter);
  if (courseIds.length === 0) {
    res.json({ studentId, overall: { ...tallyAttendance([]), percent: null }, courses: [], records: [] });
    return;
  }
  const [{ data: courses }, { data: records }, { data: sessions }, thresholds] = await Promise.all([
    supabaseAdmin.from("courses").select(COURSE_SCHEDULE_COLUMNS).in("id", courseIds),
    supabaseAdmin.from("attendance").select(RECORD_COLUMNS).eq("student_id", studentId).in("course_id", courseIds).order("session_date", { ascending: false }).limit(1000),
    supabaseAdmin.from("attendance_sessions").select("course_id, session_date, starts_at").in("course_id", courseIds).order("session_date", { ascending: false }).limit(2000),
    getRiskThresholds(isAdminView ? req.schoolId ?? null : (student.school_id as string | null)),
  ]);
  const courseById = new Map(((courses ?? []) as unknown as CourseScheduleRow[]).map((c) => [c.id, c]));
  const startOf = new Map((sessions ?? []).map((s) => [`${s.course_id}:${s.session_date}`, s.starts_at as string | null]));
  const people = await profilesById((records ?? []).map((r: Row) => r.marked_by as string));
  const perCourse = courseIds
    .filter((id) => courseById.has(id))
    .map((id) => {
      const mine = (records ?? []).filter((r: Row) => r.course_id === id);
      const counts = tallyAttendance(mine);
      const pct = attendancePercentOf(counts);
      return {
        courseId: id,
        courseTitle: courseById.get(id)?.title ?? null,
        ...counts,
        percent: pct === null ? null : round1(pct),
        absenceStreak: absenceStreak(mine),
      };
    })
    .sort((a, b) => String(a.courseTitle).localeCompare(String(b.courseTitle)));
  const overall = tallyAttendance(records ?? []);
  const overallPct = attendancePercentOf(overall);
  res.json({
    studentId,
    thresholds: { minAttendancePercent: thresholds.minAttendancePercent, maxConsecutiveAbsences: thresholds.maxConsecutiveAbsences },
    overall: { ...overall, percent: overallPct === null ? null : round1(overallPct) },
    courses: perCourse,
    records: (records ?? []).map((r: Row) => {
      const c = courseById.get(r.course_id as string);
      return {
        courseId: r.course_id,
        courseTitle: c?.title ?? null,
        sessionDate: r.session_date,
        sessionStartsAt: startOf.get(`${r.course_id}:${r.session_date}`) ?? (c ? scheduledStart(c, r.session_date as string) : null),
        ...recordJson(r, people),
      };
    }),
  });
});

// ─── Older forms (kept for existing clients) ──────────────────────────────────

router.get("/courses/:courseId/attendance", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const access = await loadMarkableCourse(req, param(req.params.courseId));
  if (!access.ok) return fail(res, access);
  const records = await allRecords(access.course.id);
  const people = await profilesById([...records.map((r) => r.student_id as string), ...records.map((r) => r.marked_by as string)]);
  res.json(
    records.map((a) => ({
      id: a.id,
      courseId: a.course_id,
      studentId: a.student_id,
      sessionDate: a.session_date,
      studentName: fullName(people.get(a.student_id as string)),
      ...recordJson(a, people),
    }))
  );
});

router.post("/courses/:courseId/attendance", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const access = await loadMarkableCourse(req, param(req.params.courseId));
  if (!access.ok) return fail(res, access);
  const { studentId, sessionDate, status, note } = req.body ?? {};
  if (!studentId || !sessionDate || !status) {
    res.status(400).json({ error: "studentId, sessionDate, and status are required" });
    return;
  }
  if (!isAttendanceStatus(status)) {
    res.status(400).json({ error: "Invalid status" });
    return;
  }
  const d = resolveDate(access.course, sessionDate);
  if (!d.ok) {
    res.status(400).json({ error: "sessionDate must be a date (YYYY-MM-DD)" });
    return;
  }
  const result = await saveMarks(access.course, d.date, [{ studentId: String(studentId), status, note }], req.userId!);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  const row = result.records.find((r) => r.student_id === studentId);
  const people = await profilesById([String(studentId), req.userId!]);
  res.status(201).json({
    id: row?.id ?? null,
    courseId: access.course.id,
    studentId,
    sessionDate: d.date,
    studentName: fullName(people.get(String(studentId))),
    ...recordJson(row, people),
  });
});

// POST /attendance/checkin - student self check-in on a day the course meets
router.post("/attendance/checkin", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const { course_id } = req.body ?? {};
  const studentId = req.userId ?? "";
  if (!course_id || typeof course_id !== "string") {
    res.status(400).json({ error: "course_id is required" });
    return;
  }
  const { data: row } = await supabaseAdmin.from("courses").select(COURSE_SCHEDULE_COLUMNS).eq("id", course_id).maybeSingle();
  const course = row as unknown as CourseScheduleRow | null;
  if (!course || course.school_id !== req.schoolId) {
    res.status(404).json({ error: "Course not found" });
    return;
  }
  if (!(await isEnrolledStudent(course, studentId, req.userRole))) {
    res.status(403).json({ error: "You are not enrolled in this course" });
    return;
  }
  // Only within the live window: a day the course meets (its schedule, a
  // one-off live class date, a session the teacher started today, or a live
  // video session running now).
  const today = localDate(courseTimezone(course));
  let meets = scheduledOn(course, today);
  if (!meets) {
    const [{ data: sess }, { data: video }] = await Promise.all([
      supabaseAdmin.from("attendance_sessions").select("id").eq("course_id", course.id).eq("session_date", today).maybeSingle(),
      supabaseAdmin.from("video_sessions").select("id").eq("course_id", course.id).eq("is_active", true).limit(1),
    ]);
    meets = !!sess || (video ?? []).length > 0;
  }
  if (!meets) {
    res.status(400).json({ error: "No live class scheduled for today" });
    return;
  }
  try {
    const r = await recordArrival(course, studentId, "self");
    if (r.alreadyRecorded) {
      res.json({ success: true, alreadyRecorded: true, status: r.status, message: "Attendance already recorded for today", checked_in_at: r.checkedInAt });
      return;
    }
    res.json({ success: true, status: r.status, message: "Checked in successfully", checked_in_at: r.checkedInAt });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// GET /attendance/live-class?course_id=X - today's check-in list (older form of the roll call)
router.get("/attendance/live-class", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const course_id = param(req.query.course_id as string | string[] | undefined);
  if (!course_id) {
    res.status(400).json({ error: "course_id is required" });
    return;
  }
  const access = await loadMarkableCourse(req, course_id);
  if (!access.ok) return fail(res, access);
  const roll = await buildRoll(access.course, localDate(courseTimezone(access.course)));
  const students = roll.students.map((s) => ({
    id: s.studentId,
    name: s.name,
    unique_student_id: s.uniqueStudentId,
    checked_in: s.status === "present" || s.status === "late",
    status: s.status,
    checked_in_at: s.checkedInAt,
    attendance_id: s.attendanceId,
  }));
  res.json({ total_enrolled: students.length, total_checked_in: students.filter((s) => s.checked_in).length, students });
});

export default router;
