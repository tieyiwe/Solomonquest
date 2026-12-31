import { useMyFeatures } from "@/lib/roleFeatures";
import { getExpectedSchool } from "@/lib/activeSchool";
import { schoolZone } from "@/lib/schoolDay";
import { loadFailed } from "@/lib/okJson";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearch } from "wouter";
import {
  CalendarCheck,
  ChevronLeft,
  ChevronRight,
  CheckCheck,
  Loader2,
  CloudOff,
  Check,
  StickyNote,
  Download,
  CalendarClock,
  PlayCircle,
  History,
  RotateCcw,
} from "lucide-react";
import { toast } from "sonner";
import { RoleLayout } from "@/components/layout/RoleLayout";
import PageHeader from "@/components/layout/PageHeader";
import { LoadFailed, EmptyState, LoadingRows } from "@/components/common/States";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { authedApi } from "@/lib/authedApi";
import { supabase } from "@/lib/supabase";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { MessagePersonButton } from "@/components/chat/MessagePerson";
import { formatDate, formatDateTime, formatDayShort, formatTime } from "@/i18n/format";
import {
  STATUSES,
  STATUS_STYLE,
  arrivalHints,
  dateOnly,
  initials,
  shiftDate,
  sourceLabel,
  statusLabel,
  type AttendanceStatus,
  type RollResponse,
  type RollStudent,
  type TodayCourse,
} from "@/lib/attendance";
import { useLatest } from "@/lib/latest";

/**
 * Roll call for one course and day (teachers of the course, school admins).
 * Every tap saves itself: changes are queued, sent in small batches
 * (PUT /courses/:id/attendance/roll, an idempotent upsert per student), kept
 * in this browser until the server confirms them, and retried on failure, so
 * closing the tab or losing the network never loses a mark.
 */

/** `at`: when the mark was made (this device's clock), so the server can tell how long it waited. */
type Pending = { status: AttendanceStatus | null; note?: string | null; at?: number };
type SaveState = "idle" | "saving" | "saved" | "error";

// Kept under the person who made the marks: on a shared computer the next
// account to open the same roll used to pick them up and send them as its own.
const pendingPrefix = () => `sq_att_pending:${getExpectedSchool()?.userId ?? "-"}:`;
const pendingKey = (courseId: string, date: string) => `${pendingPrefix()}${courseId}:${date}`;

/** What is sent for one mark: how long ago it was made, never a time of this device's clock. */
function entryOf(studentId: string, p: Pending) {
  return {
    studentId,
    status: p.status,
    ...(p.note !== undefined ? { note: p.note } : {}),
    ...(typeof p.at === "number" ? { ageMs: Math.max(0, Date.now() - p.at) } : {}),
  };
}

/** Rolls of this person with marks still waiting on this device, other than the one given. */
function waitingRolls(exceptKey: string | null): { key: string; courseId: string; date: string; marks: Record<string, Pending> }[] {
  const out: { key: string; courseId: string; date: string; marks: Record<string, Pending> }[] = [];
  try {
    const prefix = pendingPrefix();
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(prefix) || key === exceptKey) continue;
      const [courseId, date] = key.slice(prefix.length).split(":");
      if (!courseId || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) continue;
      let marks: Record<string, Pending> = {};
      try {
        const v = JSON.parse(localStorage.getItem(key) ?? "{}");
        if (v && typeof v === "object" && !Array.isArray(v)) marks = v as Record<string, Pending>;
      } catch {
        /* unreadable: dropped below */
      }
      out.push({ key, courseId, date, marks });
    }
  } catch {
    /* storage unavailable */
  }
  return out;
}

function readPending(courseId: string, date: string): Record<string, Pending> {
  try {
    const raw = localStorage.getItem(pendingKey(courseId, date));
    return raw ? (JSON.parse(raw) as Record<string, Pending>) : {};
  } catch {
    return {};
  }
}

function writePending(courseId: string, date: string, p: Record<string, Pending>) {
  try {
    if (Object.keys(p).length) localStorage.setItem(pendingKey(courseId, date), JSON.stringify(p));
    else localStorage.removeItem(pendingKey(courseId, date));
  } catch {
    /* storage unavailable: the in-memory queue still saves */
  }
}

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
function weekdayName(d: number): string {
  // 2026-01-04 was a Sunday.
  return formatDate(new Date(2026, 0, 4 + d, 12), { weekday: "short" });
}

// ─── Weekly schedule dialog ─────────────────────────────────────────────────

function ScheduleDialog({
  open,
  onOpenChange,
  roll,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  roll: RollResponse;
  onSaved: () => void;
}) {
  const [days, setDays] = useState<number[]>(roll.course.meetingDays);
  const [time, setTime] = useState(roll.course.meetingTime ?? "");
  const [saving, setSaving] = useState(false);
  const browserTz = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  }, []);
  const tz = roll.course.hasTimezone ? roll.course.timezone : (schoolZone() ?? browserTz);
  useEffect(() => {
    if (open) {
      setDays(roll.course.meetingDays);
      setTime(roll.course.meetingTime ?? "");
    }
  }, [open, roll.course]);

  const save = async () => {
    setSaving(true);
    try {
      await authedApi(`/courses/${roll.course.id}/attendance/schedule`, {
        method: "PUT",
        body: JSON.stringify({ meetingDays: days, meetingTime: time || null, meetingTimezone: tz }),
      });
      toast.success(t("attendance.schedule.saved"));
      onOpenChange(false);
      onSaved();
    } catch (err) {
      toast.error((err as Error).message || t("attendance.schedule.failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("attendance.schedule.title")}</DialogTitle>
          <DialogDescription>{t("attendance.schedule.desc")}</DialogDescription>
        </DialogHeader>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("attendance.schedule.days")}</legend>
          <div className="grid grid-cols-7 gap-1">
            {WEEKDAYS.map((d) => {
              const on = days.includes(d);
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setDays((prev) => (on ? prev.filter((x) => x !== d) : [...prev, d].sort()))}
                  className={cn(
                    "min-h-11 rounded-md border text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    on ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted"
                  )}
                >
                  {weekdayName(d)}
                </button>
              );
            })}
          </div>
        </fieldset>
        <div className="space-y-1.5">
          <Label htmlFor="att-meeting-time">{t("attendance.schedule.time")}</Label>
          <Input id="att-meeting-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} className="w-40" />
          <p className="text-xs text-muted-foreground">{t("attendance.schedule.tz", { tz })}</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── One student row ─────────────────────────────────────────────────────────

function StudentRow({
  s,
  pending,
  readOnly,
  onStatus,
  onNote,
}: {
  s: RollStudent;
  pending: boolean;
  readOnly: boolean;
  onStatus: (status: AttendanceStatus | null) => void;
  onNote: (note: string) => void;
}) {
  const [noteOpen, setNoteOpen] = useState(!!s.note);
  const [note, setNote] = useState(s.note ?? "");
  const noteTimer = useRef<number | null>(null);
  useEffect(() => {
    if (document.activeElement?.id !== `att-note-${s.studentId}`) setNote(s.note ?? "");
  }, [s.note, s.studentId]);
  const hints = arrivalHints(s);
  // "Marked by Ms Reyes 9:15" already says it was the teacher.
  const src = s.source === "teacher" && s.markedBy ? null : sourceLabel(s.source);
  const groupId = `att-${s.studentId}`;

  const commitNote = (value: string) => {
    if (noteTimer.current) window.clearTimeout(noteTimer.current);
    noteTimer.current = null;
    if ((s.note ?? "") !== value) onNote(value);
  };

  return (
    <li className="rounded-xl border bg-card p-3 sm:p-4" data-testid="roll-row" data-student={s.studentId} data-status={s.status ?? "unmarked"}>
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Avatar className="h-10 w-10 shrink-0 border">
            <AvatarImage src={s.avatarUrl || ""} alt="" />
            <AvatarFallback className="text-xs font-semibold">{initials(s.name)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <p className="truncate font-medium" id={`${groupId}-name`}>
              {s.name}
            </p>
            <p className="text-xs text-muted-foreground">
              {s.status ? (
                <>
                  {src && <span className="font-medium text-foreground/70">{src}</span>}
                  {src && hints.length > 0 && " · "}
                  {hints.join(" · ")}
                </>
              ) : hints.length ? (
                hints.join(" · ")
              ) : (
                t("attendance.status.unmarked")
              )}
              {s.own && <span className="block" data-testid="roll-own">{t("attendance.page.own")}</span>}
              {pending && <span className="sr-only"> {t("attendance.save.pendingRow")}</span>}
            </p>
          </div>
          <MessagePersonButton iconOnly variant="ghost" className="ml-auto text-muted-foreground" target={{ id: s.studentId, name: s.name, role: "student" }} />
        </div>
        <fieldset disabled={readOnly} className="flex min-w-0 items-center gap-2">
          <div className="@container min-w-0 flex-1 md:w-[22rem] md:flex-none">
          {/* Four in a row when the words fit, else two by two ("Justificada" on a 320px phone, or large text). */}
          <div role="radiogroup" aria-labelledby={`${groupId}-name`} className={cn("grid grid-cols-1 gap-1.5 @[8.25rem]:grid-cols-2", STATUSES.some((st) => statusLabel(st).length > 9) ? "@[17.75rem]:grid-cols-4" : "@[13.5rem]:grid-cols-4")}>
            {STATUSES.map((st) => {
              const on = s.status === st;
              return (
                <button
                  key={st}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  data-testid={`mark-${st}`}
                  onClick={() => onStatus(st)}
                  className={cn(
                    "min-h-11 rounded-lg border px-0.5 text-[0.6875rem] font-semibold max-sm:@[19rem]:text-xs transition-colors sm:text-sm",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                    on ? STATUS_STYLE[st].on : "bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                >
                  {statusLabel(st)}
                </button>
              );
            })}
          </div>
          </div>
          <Button
            type="button"
            variant={noteOpen || s.note ? "secondary" : "ghost"}
            size="icon"
            className="h-11 w-11 shrink-0"
            aria-expanded={noteOpen}
            aria-label={t("attendance.note.toggle", { name: s.name })}
            onClick={() => setNoteOpen((v) => !v)}
          >
            <StickyNote className="h-4 w-4" />
          </Button>
        </fieldset>
      </div>
      {noteOpen && (
        <fieldset disabled={readOnly} className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <Label htmlFor={`att-note-${s.studentId}`} className="sr-only">
            {t("attendance.note.label", { name: s.name })}
          </Label>
          <Input
            id={`att-note-${s.studentId}`}
            value={note}
            maxLength={500}
            disabled={!s.status}
            placeholder={s.status ? t("attendance.note.placeholder") : t("attendance.note.needsStatus")}
            onChange={(e) => {
              const v = e.target.value;
              setNote(v);
              if (noteTimer.current) window.clearTimeout(noteTimer.current);
              noteTimer.current = window.setTimeout(() => commitNote(v), 900);
            }}
            onBlur={(e) => commitNote(e.target.value)}
            className="h-11 flex-1"
          />
          {s.status && (
            <Button type="button" variant="ghost" size="sm" className="min-h-11 self-start text-muted-foreground" onClick={() => onStatus(null)}>
              <RotateCcw className="mr-1.5 h-4 w-4" />
              {t("attendance.clearMark")}
            </Button>
          )}
        </fieldset>
      )}
    </li>
  );
}

// ─── Summary & changes ──────────────────────────────────────────────────────

interface SummaryResponse {
  thresholds: { minAttendancePercent: number; maxConsecutiveAbsences: number };
  overall: { present: number; late: number; absent: number; excused: number; total: number; percent: number | null };
  enrolled: number;
  students: {
    studentId: string;
    name: string;
    avatarUrl: string | null;
    present: number;
    late: number;
    absent: number;
    excused: number;
    total: number;
    percent: number | null;
    absenceStreak: number;
    belowThreshold: boolean;
    streakAlert: boolean;
  }[];
  sessions: { date: string; startsAt: string | null; present: number; late: number; absent: number; excused: number; marked: number }[];
}

async function downloadExport(courseId: string, title: string | null) {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(`/api/courses/${courseId}/attendance/export.csv`, { headers: { Authorization: `Bearer ${data.session?.access_token ?? ""}` } });
  if (!res.ok) throw new Error(t("attendance.summary.exportFailed"));
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `attendance-${(title ?? "course").replace(/[^\w.-]+/g, "-")}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function SummaryPanel({ courseId, title, onOpenDate }: { courseId: string; title: string | null; onOpenDate: (d: string) => void }) {
  const [data, setData] = useState<SummaryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    authedApi<SummaryResponse>(`/courses/${courseId}/attendance/summary`)
      .then((d) => !cancelled && setData(d))
      .catch((e) => !cancelled && setError((e as Error).message));
    return () => {
      cancelled = true;
    };
  }, [courseId]);
  if (error) return <p role="alert" className="text-sm text-destructive">{error}</p>;
  if (!data) return <LoadingRows rows={4} />;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-start sm:justify-between space-y-0">
          <div>
            <CardTitle className="text-base">{t("attendance.summary.title")}</CardTitle>
            <CardDescription>{t("attendance.summary.definition", { target: data.thresholds.minAttendancePercent, streak: data.thresholds.maxConsecutiveAbsences })}</CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="min-h-10 shrink-0"
            onClick={() => downloadExport(courseId, title).catch((e) => toast.error((e as Error).message))}
          >
            <Download className="mr-1.5 h-4 w-4" /> {t("attendance.summary.export")}
          </Button>
        </CardHeader>
        <CardContent className="space-y-2">
          <p className="text-sm">
            {data.overall.percent === null
              ? t("attendance.summary.noneYet")
              : t("attendance.summary.overall", { percent: data.overall.percent, sessions: data.sessions.length })}
          </p>
          <ul className="divide-y" data-testid="att-summary">
            {data.students.map((s) => (
              <li key={s.studentId} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <Avatar className="h-8 w-8 shrink-0 border">
                    <AvatarImage src={s.avatarUrl || ""} alt="" />
                    <AvatarFallback className="text-[11px]">{initials(s.name)}</AvatarFallback>
                  </Avatar>
                  <span className="truncate font-medium">{s.name}</span>
                  <MessagePersonButton iconOnly variant="ghost" className="ml-auto h-8 w-8 text-muted-foreground" target={{ id: s.studentId, name: s.name, role: "student" }} />
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <Badge variant="outline" className={cn("font-semibold", s.belowThreshold ? STATUS_STYLE.absent.badge : "")}>
                    {s.percent === null ? "—" : `${s.percent}%`}
                  </Badge>
                  <span className="text-muted-foreground">
                    {t("attendance.summary.counts", { present: s.present, late: s.late, absent: s.absent, excused: s.excused })}
                  </span>
                  {s.absenceStreak > 0 && (
                    <Badge variant="outline" className={s.streakAlert ? STATUS_STYLE.absent.badge : ""}>
                      {t("attendance.summary.streak", { count: s.absenceStreak })}
                    </Badge>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
      {data.sessions.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">{t("attendance.summary.sessions")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">
              {data.sessions.slice(0, 60).map((s) => (
                <li key={s.date}>
                  <button
                    type="button"
                    className="flex min-h-11 w-full flex-wrap items-center justify-between gap-2 py-2 text-left text-sm hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md px-2"
                    onClick={() => onOpenDate(s.date)}
                  >
                    <span className="font-medium">
                      {formatDayShort(dateOnly(s.date))}
                      {s.startsAt && <span className="ml-2 font-normal text-muted-foreground">{formatTime(s.startsAt)}</span>}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {t("attendance.summary.sessionCounts", { marked: s.marked, total: data.enrolled, present: s.present + s.late, absent: s.absent })}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

interface AuditRow {
  id: string;
  studentName: string | null;
  sessionDate: string;
  oldStatus: AttendanceStatus | null;
  newStatus: AttendanceStatus | null;
  oldNote: string | null;
  newNote: string | null;
  source: string;
  changedBy: { id: string; name: string | null } | null;
  changedAt: string;
}

function ChangesPanel({ courseId, date, refreshKey }: { courseId: string; date: string; refreshKey: number }) {
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    authedApi<AuditRow[]>(`/courses/${courseId}/attendance/audit?date=${date}`)
      .then((d) => !cancelled && setRows(d))
      .catch(() => !cancelled && setRows([]));
    return () => {
      cancelled = true;
    };
  }, [courseId, date, refreshKey]);
  if (!rows) return <LoadingRows rows={3} />;
  if (rows.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">{t("attendance.changes.none")}</p>;
  return (
    <ul className="divide-y rounded-xl border bg-card" data-testid="att-changes">
      {rows.map((r) => (
        <li key={r.id} className="p-3 text-sm">
          <p>
            <span className="font-medium">{r.studentName ?? "—"}</span>
            {": "}
            {statusLabel(r.oldStatus)} → <span className="font-medium">{statusLabel(r.newStatus)}</span>
            {r.newNote && r.newNote !== r.oldNote && <span className="text-muted-foreground"> · “{r.newNote}”</span>}
          </p>
          <p className="text-xs text-muted-foreground">
            {r.source === "teacher"
              ? t("attendance.changes.by", { name: r.changedBy?.name ?? "—", time: formatDateTime(r.changedAt) })
              : t("attendance.changes.auto", { source: sourceLabel(r.source as never) ?? r.source, time: formatDateTime(r.changedAt) })}
          </p>
        </li>
      ))}
    </ul>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function TeacherAttendance() {
  const { attendance_take: mayTake } = useMyFeatures();
  const search = useSearch();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const [courses, setCourses] = useState<TodayCourse[] | null>(null);
  const [courseId, setCourseId] = useState<string>(params.get("course") ?? "");
  const [date, setDate] = useState<string>(params.get("date") ?? "");
  const [roll, setRoll] = useState<RollResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  // Marks made for another class or day that never reached the server.
  const [waitingElsewhere, setWaitingElsewhere] = useState(0);
  const strandedBusy = useRef(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [tab, setTab] = useState("roll");
  const [auditKey, setAuditKey] = useState(0);

  const pending = useRef<Record<string, Pending>>({});
  const version = useRef(0);
  const inflight = useRef(false);
  const timer = useRef<number | null>(null);
  const retryTimer = useRef<number | null>(null);
  const retryDelay = useRef(2000);
  const ctx = useRef<{ courseId: string; date: string }>({ courseId: "", date: "" });
  const lastLoaded = useRef("");

  // Courses this person can mark (and which meet today).
  const [coursesFailed, setCoursesFailed] = useState(false);
  const loadCourses = useCallback(() => {
    setCoursesFailed(false);
    authedApi<{ courses: TodayCourse[] }>("/attendance/today")
      .then((d) => {
        setCourses(d.courses);
        setCourseId((cur) => cur || d.courses.find((c) => c.meetsToday)?.id || d.courses[0]?.id || "");
      })
      .catch((e) => {
        // "No courses to take attendance for" only when the server said so.
        if (loadFailed(e)) return setCoursesFailed(true);
        setCourses([]);
        setLoadError((e as Error).message);
      });
  }, []);
  useEffect(loadCourses, [loadCourses]);

  // Keep the URL in step so a refresh / shared link reopens the same roll.
  useEffect(() => {
    if (!courseId) return;
    const q = new URLSearchParams();
    q.set("course", courseId);
    if (date) q.set("date", date);
    window.history.replaceState(null, "", `${window.location.pathname}?${q.toString()}`);
  }, [courseId, date]);

  const applyServer = useCallback((r: RollResponse) => {
    // Rows with unsent changes keep what the teacher tapped.
    setRoll((prev) => {
      if (!prev || prev.course.id !== r.course.id || prev.date !== r.date) return r;
      const local = new Map(prev.students.map((s) => [s.studentId, s]));
      return {
        ...r,
        students: r.students.map((s) => {
          const p = pending.current[s.studentId];
          const l = local.get(s.studentId);
          return p && l ? { ...s, status: p.status, note: p.note !== undefined ? p.note : s.note } : s;
        }),
      };
    });
  }, []);

  // Marks made for another class or day that are still on this device (the
  // connection dropped, the teacher moved on): sent from here, whichever roll
  // is open. They used to wait until that very roll was opened again on this
  // device, which for yesterday's class may be never.
  // Marks are sent as who they were made by. After a change of profile or school elsewhere they were
  // sent as the student in the same person, refused for good, and thrown away: they stay on the
  // device until the attendance page is opened in the right profile again.
  const madeAs = useRef(getExpectedSchool());
  const someoneElseNow = () => {
    const now = getExpectedSchool(), then = (madeAs.current ??= now);
    return !!now && !!then && (now.role !== then.role || now.schoolId !== then.schoolId || now.userId !== then.userId);
  };

  const sendWaiting = useCallback(async () => {
    if (strandedBusy.current || someoneElseNow()) return;
    strandedBusy.current = true;
    let sent = 0;
    try {
      const current = ctx.current.courseId && ctx.current.date ? pendingKey(ctx.current.courseId, ctx.current.date) : null;
      for (const w of waitingRolls(current)) {
        const entries = Object.entries(w.marks).map(([id, p]) => entryOf(id, p));
        if (entries.length === 0) {
          localStorage.removeItem(w.key);
          continue;
        }
        if (navigator.onLine === false) break;
        try {
          await authedApi(`/courses/${w.courseId}/attendance/roll`, { method: "PUT", body: JSON.stringify({ date: w.date, entries }) });
          // Unless more was queued for that roll meanwhile.
          if (localStorage.getItem(w.key) === JSON.stringify(w.marks)) localStorage.removeItem(w.key);
          sent += entries.length;
        } catch (err) {
          const status = (err as { status?: number }).status;
          // Refused for good (the course is no longer theirs to mark): nothing will ever take these.
          if (status && status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 409 && status !== 429) localStorage.removeItem(w.key);
          else break; // no connection, or the server is struggling: try again later
        }
      }
    } catch {
      /* storage unavailable */
    } finally {
      strandedBusy.current = false;
    }
    const current = ctx.current.courseId && ctx.current.date ? pendingKey(ctx.current.courseId, ctx.current.date) : null;
    setWaitingElsewhere(waitingRolls(current).reduce((n, w) => n + Object.keys(w.marks).length, 0));
    if (sent > 0) toast.success(t("attendance.save.waitingSent", { count: sent }));
  }, []);

  const flush = useCallback(async () => {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const { courseId: cId, date: d } = ctx.current;
    // The marks of the roll this save started on. The teacher may move to
    // another class or day before the server answers: everything below works
    // on THIS roll's marks, not on whatever is open by then.
    const bucket = pending.current;
    const entries = Object.entries(bucket);
    if (!cId || !d || entries.length === 0 || someoneElseNow()) return;
    if (inflight.current) {
      timer.current = window.setTimeout(() => void flush(), 300);
      return;
    }
    inflight.current = true;
    let failed = false;
    const sentVersion = version.current;
    const sent = Object.fromEntries(entries);
    const stillOpen = () => pending.current === bucket && ctx.current.courseId === cId && ctx.current.date === d;
    setSaveState("saving");
    try {
      const r = await authedApi<RollResponse & { superseded?: number }>(`/courses/${cId}/attendance/roll`, {
        method: "PUT",
        body: JSON.stringify({ date: d, entries: entries.map(([studentId, p]) => entryOf(studentId, p)) }),
      });
      // Drop what was confirmed (unless it changed again meanwhile).
      for (const [id, p] of Object.entries(sent)) {
        const now = bucket[id];
        if (now && now.status === p.status && now.note === p.note) delete bucket[id];
      }
      writePending(cId, d, bucket);
      if (stillOpen()) {
        setPendingCount(Object.keys(bucket).length);
        applyServer(r);
        setAuditKey((k) => k + 1);
        retryDelay.current = 2000;
        setSavedAt(r.savedAt ?? new Date().toISOString());
        setSaveState(Object.keys(bucket).length || version.current !== sentVersion ? "saving" : "saved");
      }
      if (r.superseded) toast.info(t("attendance.save.superseded", { count: r.superseded }));
    } catch (err) {
      failed = true;
      const status = (err as { status?: number }).status;
      if (stillOpen()) setSaveState("error");
      if (status && status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 409 && status !== 429) {
        // The server refused (the course is no longer theirs to mark): don't retry forever.
        toast.error((err as Error).message);
        for (const id of Object.keys(bucket)) delete bucket[id];
        writePending(cId, d, {});
        if (stillOpen()) {
          setPendingCount(0);
          void load(cId, d);
        }
      } else if (stillOpen()) {
        if (retryTimer.current) window.clearTimeout(retryTimer.current);
        retryTimer.current = window.setTimeout(() => void flush(), retryDelay.current);
        retryDelay.current = Math.min(retryDelay.current * 2, 30000);
      }
    } finally {
      inflight.current = false;
      if (stillOpen()) {
        if (!failed && Object.keys(bucket).length) timer.current = window.setTimeout(() => void flush(), 150);
      } else {
        // The teacher has moved on: what is left of this roll goes from the waiting list.
        void sendWaiting();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyServer, sendWaiting]);

  const latest = useLatest();
  const load = useCallback(
    async (cId: string, d: string) => {
      // The roll of the class chosen before must not open under the name of this one.
      const stillWanted = latest();
      setLoading(true);
      setLoadError(null);
      try {
        const r = await authedApi<RollResponse>(`/courses/${cId}/attendance/roll${d ? `?date=${d}` : ""}`);
        if (!stillWanted()) return;
        ctx.current = { courseId: cId, date: r.date };
        lastLoaded.current = `${cId}:${r.date}`;
        if (!d) setDate(r.date);
        // Restore anything not yet confirmed from an earlier visit, then send it.
        pending.current = readPending(cId, r.date);
        setPendingCount(Object.keys(pending.current).length);
        setRoll({
          ...r,
          students: r.students.map((s) => {
            const p = pending.current[s.studentId];
            return p ? { ...s, status: p.status, note: p.note !== undefined ? p.note : s.note } : s;
          }),
        });
        setSaveState(Object.keys(pending.current).length ? "saving" : "idle");
        if (Object.keys(pending.current).length) void flush();
        // And anything still waiting from another class or day.
        void sendWaiting();
      } catch (e) {
        if (!stillWanted()) return;
        setRoll(null);
        setLoadError((e as Error).message);
      } finally {
        if (stillWanted()) setLoading(false);
      }
    },
    [flush, sendWaiting, latest]
  );

  useEffect(() => {
    if (!courseId) return;
    if (date && lastLoaded.current === `${courseId}:${date}`) return;
    void load(courseId, date);
    // `date` changes after the first load fills it in; reload only for real changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseId, date]);

  // Warn before leaving with unsent marks (they are also kept in this browser).
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (Object.keys(pending.current).length) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    const onOnline = () => {
      void flush();
      void sendWaiting();
    };
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("online", onOnline);
    };
  }, [flush, sendWaiting]);

  const queue = (changes: Record<string, Pending>) => {
    const { courseId: cId, date: d } = ctx.current;
    if (!cId || !d) return;
    version.current++;
    const at = Date.now();
    for (const [id, p] of Object.entries(changes)) pending.current[id] = { ...pending.current[id], ...p, at };
    writePending(cId, d, pending.current);
    setPendingCount(Object.keys(pending.current).length);
    setRoll((prev) =>
      prev
        ? {
            ...prev,
            students: prev.students.map((s) => {
              const c = changes[s.studentId];
              if (!c) return s;
              return { ...s, status: c.status, note: c.note !== undefined ? c.note : c.status === null ? null : s.note, source: c.status ? "teacher" : s.source };
            }),
          }
        : prev
    );
    setSaveState("saving");
    if (retryTimer.current) {
      window.clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 500);
  };

  const switchTo = async (next: { courseId?: string; date?: string }) => {
    // Send what was tapped on this roll before leaving it. A save already on
    // its way used to make this a no-op, and the marks tapped during it were
    // left behind on the device.
    for (let i = 0; i < 80 && inflight.current; i++) await new Promise((r) => window.setTimeout(r, 100));
    await flush();
    if (retryTimer.current) {
      window.clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
    if (next.courseId !== undefined) {
      setCourseId(next.courseId);
      setDate("");
    }
    if (next.date !== undefined) setDate(next.date);
  };

  const markAllPresent = () => {
    if (!roll) return;
    const changes: Record<string, Pending> = {};
    for (const s of roll.students) if (!s.status && !s.own) changes[s.studentId] = { status: "present" };
    if (Object.keys(changes).length) queue(changes);
  };

  const startSession = async () => {
    if (!roll) return;
    setStarting(true);
    try {
      const r = await authedApi<RollResponse>(`/courses/${roll.course.id}/attendance/sessions`, { method: "POST", body: JSON.stringify({ date: roll.date }) });
      applyServer(r);
      toast.success(t("attendance.session.started"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setStarting(false);
    }
  };

  const counts = useMemo(() => {
    const c = { present: 0, late: 0, absent: 0, excused: 0, unmarked: 0 };
    for (const s of roll?.students ?? []) {
      if (s.status) c[s.status] += 1;
      else c.unmarked += 1;
    }
    return c;
  }, [roll]);
  // (Not their own line, for someone who also takes the class.)
  const toMark = roll?.students.filter((s) => !s.status && !s.own).length ?? 0;

  const course = courses?.find((c) => c.id === courseId);
  const startsAt = roll?.session?.startsAt ?? roll?.scheduledStartsAt ?? null;

  const saveIndicator = (
    <p className="flex items-center gap-1.5 text-sm" role="status" aria-live="polite" data-testid="save-state" data-state={saveState}>
      {saveState === "saving" && (
        <>
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> <span className="text-muted-foreground">{t("attendance.save.saving")}</span>
        </>
      )}
      {saveState === "saved" && (
        <>
          <Check className="h-4 w-4 text-success" />
          <span className="text-muted-foreground">{savedAt ? t("attendance.save.savedAt", { time: formatTime(savedAt) }) : t("attendance.save.saved")}</span>
        </>
      )}
      {saveState === "error" && (
        <>
          <CloudOff className="h-4 w-4 text-destructive" />
          <span className="text-destructive">{t("attendance.save.error", { count: pendingCount })}</span>
          <Button variant="link" size="sm" className="h-auto p-0" onClick={() => void flush()}>
            {t("attendance.save.retry")}
          </Button>
        </>
      )}
      {saveState === "idle" && <span className="text-muted-foreground">{t("attendance.save.autosave")}</span>}
    </p>
  );

  return (
    <RoleLayout>
      <div className="mx-auto max-w-5xl space-y-5">
        <PageHeader icon={CalendarCheck} title={t("attendance.page.title")} description={t("attendance.page.description")} className="mb-2" />

        {coursesFailed && !courses ? (
          <LoadFailed onRetry={loadCourses} />
        ) : courses && courses.length === 0 ? (
          <EmptyState icon={CalendarCheck} title={t("attendance.page.noCourses")} description={loadError ?? t("attendance.page.noCoursesDesc")} />
        ) : (
          <>
            {/* Course + day */}
            <Card>
              <CardContent className="flex flex-col gap-3 pt-5 sm:flex-row sm:items-end">
                <div className="min-w-0 flex-1 space-y-1">
                  <Label htmlFor="att-course">{t("attendance.page.course")}</Label>
                  {courses ? (
                    <Select value={courseId} onValueChange={(v) => void switchTo({ courseId: v })}>
                      <SelectTrigger id="att-course" className="h-11">
                        <SelectValue placeholder={t("attendance.page.selectCourse")} />
                      </SelectTrigger>
                      <SelectContent>
                        {courses.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.title ?? "—"}
                            {c.meetsToday ? ` · ${t("attendance.page.today")}` : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <div className="h-11 animate-pulse rounded-md bg-muted" />
                  )}
                </div>
                <div className="space-y-1">
                  <Label htmlFor="att-date">{t("attendance.page.date")}</Label>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-11 w-11 shrink-0"
                      aria-label={t("attendance.page.prevDay")}
                      disabled={!roll}
                      onClick={() => roll && void switchTo({ date: shiftDate(roll.date, -1) })}
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </Button>
                    <Input
                      id="att-date"
                      type="date"
                      value={roll?.date ?? date}
                      max={roll?.today}
                      onChange={(e) => e.target.value && void switchTo({ date: e.target.value })}
                      className="h-11 w-full min-w-0 sm:w-44"
                    />
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-11 w-11 shrink-0"
                      aria-label={t("attendance.page.nextDay")}
                      disabled={!roll || roll.date >= roll.today}
                      onClick={() => roll && void switchTo({ date: shiftDate(roll.date, 1) })}
                    >
                      <ChevronRight className="h-4 w-4" />
                    </Button>
                    {roll && !roll.isToday && (
                      <Button variant="ghost" className="h-11 shrink-0" onClick={() => void switchTo({ date: roll.today })}>
                        {t("attendance.page.today")}
                      </Button>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>

            {waitingElsewhere > 0 && (
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive" role="status" data-testid="att-waiting-elsewhere">
                <CloudOff className="h-4 w-4 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1">{t("attendance.save.waitingElsewhere", { count: waitingElsewhere })}</span>
                <Button variant="link" size="sm" className="h-auto min-h-6 p-0" onClick={() => void sendWaiting()}>
                  {t("attendance.save.retry")}
                </Button>
              </p>
            )}

            <Tabs value={tab} onValueChange={setTab}>
              <TabsList className="flex w-full sm:inline-flex sm:w-auto [&>button]:flex-1 sm:[&>button]:flex-none">
                <TabsTrigger value="roll" className="min-h-9">{t("attendance.tabs.roll")}</TabsTrigger>
                <TabsTrigger value="summary" className="min-h-9">{t("attendance.tabs.summary")}</TabsTrigger>
                <TabsTrigger value="changes" className="min-h-9">{t("attendance.tabs.changes")}</TabsTrigger>
              </TabsList>

              <TabsContent value="roll" className="mt-4 space-y-4">
                {loading && !roll ? (
                  <LoadingRows rows={5} />
                ) : loadError && !roll ? (
                  <EmptyState icon={CalendarCheck} title={t("attendance.page.loadError")} description={loadError} action={<Button onClick={() => void load(courseId, date)}>{t("common.retry")}</Button>} />
                ) : roll ? (
                  <>
                    {/* Session line */}
                    <div className="flex flex-col gap-3 rounded-xl border bg-card p-4 sm:flex-row sm:items-center">
                      <CalendarClock className="hidden h-5 w-5 shrink-0 text-primary sm:block" aria-hidden />
                      <div className="min-w-0 flex-1 text-sm">
                        <p className="font-medium">
                          {roll.isToday ? t("attendance.session.todayTitle") : t("attendance.session.onDate", { date: formatDayShort(dateOnly(roll.date)) })}
                          {" · "}
                          {roll.meetsOnDate
                            ? startsAt
                              ? t("attendance.session.startsAt", { time: formatTime(startsAt) })
                              : t("attendance.session.inSession")
                            : t("attendance.session.notScheduled")}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {startsAt
                            ? t("attendance.session.lateAfter", { minutes: roll.lateGraceMinutes, time: formatTime(new Date(new Date(startsAt).getTime() + roll.lateGraceMinutes * 60000)) })
                            : t("attendance.session.autoCapture")}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {mayTake && roll.isToday && !roll.session && (
                          <Button size="sm" className="min-h-10" onClick={startSession} disabled={starting} data-testid="start-session">
                            {starting ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <PlayCircle className="mr-1.5 h-4 w-4" />}
                            {t("attendance.session.start")}
                          </Button>
                        )}
                        {mayTake && (
                          <Button size="sm" variant="outline" className="min-h-10" onClick={() => setScheduleOpen(true)}>
                            <CalendarClock className="mr-1.5 h-4 w-4" />
                            {t("attendance.schedule.button")}
                          </Button>
                        )}
                      </div>
                    </div>

                    {/* Counts + mark all + save state */}
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex flex-wrap gap-1.5" data-testid="roll-counts">
                        {STATUSES.map((st) => (
                          <Badge key={st} variant="outline" className={cn("text-xs", counts[st] ? STATUS_STYLE[st].badge : "")}>
                            {statusLabel(st)} {counts[st]}
                          </Badge>
                        ))}
                        <Badge variant="outline" className="text-xs text-muted-foreground">
                          {t("attendance.status.unmarked")} {counts.unmarked}
                        </Badge>
                      </div>
                      <div className="flex flex-col gap-2 sm:items-end">
                        {mayTake && (
                          <Button
                            onClick={markAllPresent}
                            disabled={toMark === 0}
                            className="min-h-11 bg-success text-success-foreground hover:bg-success/90"
                            data-testid="mark-all-present"
                          >
                            <CheckCheck className="mr-2 h-4 w-4" />
                            {toMark === roll.students.length || toMark === 0 ? t("attendance.markAll") : t("attendance.markRest", { count: toMark })}
                          </Button>
                        )}
                        {saveIndicator}
                      </div>
                    </div>

                    {roll.students.length === 0 ? (
                      <EmptyState icon={CalendarCheck} title={t("attendance.page.noStudents")} description={t("attendance.page.noStudentsDesc")} />
                    ) : (
                      <ul className="space-y-2" data-testid="roll-list" aria-label={t("attendance.page.rollLabel")}>
                        {roll.students.map((s) => (
                          <StudentRow
                            key={s.studentId}
                            s={s}
                            readOnly={!mayTake || !!s.own}
                            pending={!!pending.current[s.studentId]}
                            onStatus={(status) => {
                              if (status === s.status) return;
                              queue({ [s.studentId]: { status } });
                            }}
                            onNote={(note) => s.status && queue({ [s.studentId]: { status: s.status, note } })}
                          />
                        ))}
                      </ul>
                    )}
                    <p className="text-xs text-muted-foreground">{t("attendance.page.definition")}</p>
                  </>
                ) : null}
              </TabsContent>

              <TabsContent value="summary" className="mt-4">
                {courseId && (
                  <SummaryPanel
                    courseId={courseId}
                    title={course?.title ?? roll?.course.title ?? null}
                    onOpenDate={(d) => {
                      setTab("roll");
                      void switchTo({ date: d });
                    }}
                  />
                )}
              </TabsContent>

              <TabsContent value="changes" className="mt-4 space-y-2">
                <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                  <History className="h-4 w-4" />
                  {roll ? t("attendance.changes.title", { date: formatDayShort(dateOnly(roll.date)) }) : null}
                </p>
                {courseId && roll && <ChangesPanel courseId={courseId} date={roll.date} refreshKey={auditKey} />}
              </TabsContent>
            </Tabs>
          </>
        )}
      </div>
      {roll && <ScheduleDialog open={scheduleOpen} onOpenChange={setScheduleOpen} roll={roll} onSaved={() => void load(roll.course.id, roll.date)} />}
    </RoleLayout>
  );
}
