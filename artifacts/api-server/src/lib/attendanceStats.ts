/**
 * THE attendance definition, shared by the at-risk list, progress reports,
 * analytics, course grades, the parent digest and the attendance pages.
 * No imports on purpose: gradingEngine / studentProgress use it too.
 *
 *   - present and late count as attended;
 *   - absent counts against;
 *   - excused is left out of the denominator entirely;
 *   - a session with no mark for a student is not counted (neither attended
 *     nor absent), so a roll the teacher hasn't taken yet never drags anyone's
 *     rate down.
 *   rate = (present + late) / (present + late + absent)
 *   "N absences in a row" = the most recent marked sessions that are absent,
 *   newest first, skipping excused ones (an excused day neither breaks nor
 *   extends the streak).
 */

export const ATTENDANCE_STATUSES = ["present", "late", "absent", "excused"] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export function isAttendanceStatus(v: unknown): v is AttendanceStatus {
  return typeof v === "string" && (ATTENDANCE_STATUSES as readonly string[]).includes(v);
}

export interface AttendanceCounts {
  present: number;
  late: number;
  absent: number;
  excused: number;
  /** Sessions that count toward the rate: present + late + absent (excused and unmarked are not counted). */
  total: number;
}

export function emptyAttendanceCounts(): AttendanceCounts {
  return { present: 0, late: 0, absent: 0, excused: 0, total: 0 };
}

export function addAttendance(c: AttendanceCounts, status: unknown): AttendanceCounts {
  if (status === "present") c.present += 1;
  else if (status === "late") c.late += 1;
  else if (status === "absent") c.absent += 1;
  else if (status === "excused") c.excused += 1;
  else return c;
  if (status !== "excused") c.total += 1;
  return c;
}

export function tallyAttendance(rows: { status?: unknown }[]): AttendanceCounts {
  const c = emptyAttendanceCounts();
  for (const r of rows) addAttendance(c, r.status);
  return c;
}

/** (present + late) / counted × 100, unrounded; null when nothing counts yet. */
export function attendancePercentOf(c: { present: number; late: number; total: number }): number | null {
  return c.total > 0 ? ((c.present + c.late) / c.total) * 100 : null;
}

/** Current run of absences, newest session first (excused skipped, unmarked never present in rows). */
export function absenceStreak(rows: { session_date?: unknown; status?: unknown }[]): number {
  const sorted = rows
    .filter((r) => r.status === "present" || r.status === "late" || r.status === "absent")
    .sort((a, b) => String(b.session_date ?? "").localeCompare(String(a.session_date ?? "")));
  let n = 0;
  for (const r of sorted) {
    if (r.status !== "absent") break;
    n += 1;
  }
  return n;
}
