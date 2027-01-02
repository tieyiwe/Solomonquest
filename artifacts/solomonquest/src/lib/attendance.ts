import { t } from "@/i18n";
import { formatTime } from "@/i18n/format";

/**
 * Attendance types and helpers shared by the roll call, the dashboard card,
 * progress reports and the student/parent history. The rate definition is the
 * server's (lib/attendanceStats.ts): present + late attended, excused left
 * out, unmarked sessions not counted.
 */

export type AttendanceStatus = "present" | "late" | "absent" | "excused";
export type AttendanceSource = "teacher" | "self" | "call" | "video" | null;

export const STATUSES: AttendanceStatus[] = ["present", "late", "absent", "excused"];

export interface AttendanceRecord {
  attendanceId: string | null;
  status: AttendanceStatus | null;
  note: string | null;
  source: AttendanceSource;
  checkinMethod: "self" | "call" | "video" | "teacher" | "auto" | null;
  checkedInAt: string | null;
  lastJoinedAt: string | null;
  joinCount: number;
  markedAt: string | null;
  markedBy: { id: string; name: string | null } | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface RollStudent extends AttendanceRecord {
  studentId: string;
  name: string;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
  uniqueStudentId: string | null;
  /** The person at this roll is this student: somebody else marks them. */
  own?: boolean;
}

export interface CourseSchedule {
  id: string;
  title: string | null;
  timezone: string;
  meetingDays: number[];
  meetingTime: string | null;
  hasTimezone: boolean;
  isLive: boolean;
  classDate: string | null;
}

export interface RollResponse {
  course: CourseSchedule;
  date: string;
  today: string;
  isToday: boolean;
  meetsOnDate: boolean;
  session: { id: string; startsAt: string | null; source: string; startedBy: { id: string; name: string | null } | null; createdAt: string | null } | null;
  scheduledStartsAt: string | null;
  lateGraceMinutes: number;
  counts: Record<AttendanceStatus | "unmarked", number>;
  students: RollStudent[];
  saved?: number;
  unchanged?: number;
  savedAt?: string;
}

export interface TodayCourse extends CourseSchedule {
  today: string;
  meetsToday: boolean;
  reason: "schedule" | "session" | "video" | null;
  startsAt: string | null;
  enrolled: number;
  marked: number;
  present: number;
  late: number;
  absent: number;
  excused: number;
}

/** Status button / badge colours. */
export const STATUS_STYLE: Record<AttendanceStatus, { on: string; badge: string }> = {
  present: { on: "bg-success text-success-foreground border-success", badge: "border-success/40 bg-success/10 text-success" },
  late: { on: "bg-warning text-warning-foreground border-warning", badge: "border-warning/50 bg-warning/10 text-warning" },
  absent: { on: "bg-destructive text-destructive-foreground border-destructive", badge: "border-destructive/40 bg-destructive/10 text-destructive" },
  excused: { on: "bg-primary text-primary-foreground border-primary", badge: "border-primary/30 bg-primary/5 text-primary" },
};

export function statusLabel(s: AttendanceStatus | null): string {
  return s ? t(`attendance.status.${s}`) : t("attendance.status.unmarked");
}

/**
 * The little line under a student's name: how they arrived and who marked
 * them, with times in the viewer's locale ("Joined call 9:03 AM · Marked by
 * Ms Reyes 9:15 AM").
 */
export function arrivalHints(r: AttendanceRecord): string[] {
  const out: string[] = [];
  if (r.checkedInAt) {
    const time = formatTime(r.checkedInAt);
    const key =
      r.checkinMethod === "call" ? "attendance.hint.joinedCall" : r.checkinMethod === "video" ? "attendance.hint.joinedLive" : "attendance.hint.checkedIn";
    out.push(t(key, { time }));
    if (r.joinCount > 1 && r.lastJoinedAt) out.push(t("attendance.hint.rejoined", { count: r.joinCount, time: formatTime(r.lastJoinedAt) }));
  }
  if (r.markedBy && r.markedAt) {
    out.push(r.markedBy.name ? t("attendance.hint.markedBy", { name: r.markedBy.name, time: formatTime(r.markedAt) }) : t("attendance.hint.marked", { time: formatTime(r.markedAt) }));
  }
  return out;
}

export function sourceLabel(s: AttendanceSource): string | null {
  if (!s) return null;
  return t(`attendance.source.${s}`);
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}

/** YYYY-MM-DD shifted by `days`. */
export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** A YYYY-MM-DD shown as a local calendar date (noon avoids a timezone shift). */
export function dateOnly(date: string): Date {
  return new Date(`${date}T12:00:00`);
}

/**
 * Tell the server the signed-in person opened a course's live session. For
 * an enrolled student this records attendance (present, or late after the
 * grace window); for the teacher it does nothing. Never throws: joining the
 * room must not depend on it.
 */
export async function reportLiveSessionJoin(sessionId: string | null | undefined): Promise<void> {
  if (!sessionId) return;
  // A busy moment, or the phone already gone to the room, isn't an absence: asked again.
  for (const wait of [0, 3000, 15000]) {
    if (wait) await new Promise((done) => setTimeout(done, wait));
    try {
      const { supabase } = await import("@/lib/supabase");
      const { data } = await supabase.auth.getSession();
      const res = await fetch(`/api/video/sessions/${encodeURIComponent(sessionId)}/join`, {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` },
      });
      if (res.status < 500 && res.status !== 429) return;
    } catch {
      /* no connection: asked again */
    }
  }
}
