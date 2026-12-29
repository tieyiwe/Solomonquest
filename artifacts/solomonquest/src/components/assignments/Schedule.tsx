import { format } from "date-fns";
import { CalendarClock, Clock, Lock } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";

/**
 * Start ("available from") and due dates for assignments and quizzes.
 *
 * The inputs are datetime-local, i.e. the teacher's own time zone; they are
 * sent to the API as absolute ISO times (UTC), so a deadline means the same
 * moment for everyone. An empty start = open as soon as it is published.
 */

/** ISO -> local "yyyy-MM-ddTHH:mm" for datetime-local inputs. */
export function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : format(d, "yyyy-MM-dd'T'HH:mm");
}

/** Local "yyyy-MM-ddTHH:mm" -> ISO (UTC); "" -> null. */
export function localInputToIso(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

/** True while a start date is still in the future. */
export function isScheduled(availableFrom: string | null | undefined, now = Date.now()): boolean {
  if (!availableFrom) return false;
  const ms = Date.parse(availableFrom);
  return Number.isFinite(ms) && ms > now;
}

/** "Mon, Dec 21, 9:00 AM" in the app's language. */
export function formatScheduleDate(iso: string | null | undefined): string {
  return formatDate(iso, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export interface ScheduleCheck {
  /** Blocks saving. */
  error: string | null;
  /** Shown, but saving is allowed. */
  warning: string | null;
}

/**
 * Checks the two local input values. A start in the past only warns, and
 * only when creating (students can open it straight away).
 */
export function checkSchedule(start: string, due: string, opts: { creating: boolean }): ScheduleCheck {
  if (start && isNaN(Date.parse(start))) return { error: t("assignment.schedule.errStart"), warning: null };
  if (due && isNaN(Date.parse(due))) return { error: t("assignment.form.errDueDate"), warning: null };
  if (start && due && Date.parse(due) <= Date.parse(start)) return { error: t("assignment.schedule.errOrder"), warning: null };
  if (opts.creating && start && Date.parse(start) < Date.now() - 60_000) {
    return { error: null, warning: t("assignment.schedule.warnPast") };
  }
  return { error: null, warning: null };
}

/** The API's refusal for a bad schedule, in the user's language (or null). */
export function scheduleApiError(body: { code?: unknown; error?: unknown } | null | undefined): string | null {
  const code = typeof body?.code === "string" ? body.code : "";
  if (code === "start_after_due") return t("assignment.schedule.errOrder");
  if (code === "start_dates_unavailable") {
    return t("assignment.schedule.unavailable");
  }
  return null;
}

function timeZoneName(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
}

/** "Starts" + "Due" inputs side by side (stacked on phones), with hints and checks. */
export function ScheduleFields({
  idPrefix,
  start,
  due,
  onStartChange,
  onDueChange,
  creating,
  startId,
  dueId,
}: {
  idPrefix: string;
  /** Input ids (default `${idPrefix}-starts` / `${idPrefix}-due`). */
  startId?: string;
  dueId?: string;
  start: string;
  due: string;
  onStartChange: (v: string) => void;
  onDueChange: (v: string) => void;
  creating: boolean;
}) {
  const check = checkSchedule(start, due, { creating });
  const tz = timeZoneName();
  const sId = startId ?? `${idPrefix}-starts`;
  const dId = dueId ?? `${idPrefix}-due`;
  return (
    <div className="space-y-2" data-testid={`${idPrefix}-schedule`}>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1.5 min-w-0">
          <Label htmlFor={sId}>{t("assignment.schedule.startsOptional")}</Label>
          <Input
            id={sId}
            type="datetime-local"
            value={start}
            onChange={(e) => onStartChange(e.target.value)}
            aria-describedby={`${idPrefix}-schedule-help`}
            aria-invalid={!!check.error && !!start}
          />
        </div>
        <div className="space-y-1.5 min-w-0">
          <Label htmlFor={dId}>{t("assignment.form.dueDate")}</Label>
          <Input
            id={dId}
            type="datetime-local"
            value={due}
            onChange={(e) => onDueChange(e.target.value)}
            aria-describedby={`${idPrefix}-schedule-help`}
            aria-invalid={!!check.error && !!due}
          />
        </div>
      </div>
      <p id={`${idPrefix}-schedule-help`} className="text-xs text-muted-foreground">
        {t("assignment.schedule.startsHint")} {tz ? t("assignment.schedule.timezone", { tz }) : ""}
      </p>
      {check.error && (
        <p className="text-xs text-destructive" role="alert" data-testid={`${idPrefix}-schedule-error`}>
          {check.error}
        </p>
      )}
      {!check.error && check.warning && (
        <p className="text-xs text-warning" role="status" data-testid={`${idPrefix}-schedule-warning`}>
          {check.warning}
        </p>
      )}
    </div>
  );
}

/** "Opens Mon 9:00 AM · Due Fri 11:59 PM" (either part may be missing). */
export function ScheduleLine({
  availableFrom,
  dueDate,
  className,
}: {
  availableFrom: string | null | undefined;
  dueDate: string | null | undefined;
  className?: string;
}) {
  if (!availableFrom && !dueDate) return null;
  const parts: string[] = [];
  if (availableFrom) {
    parts.push(
      isScheduled(availableFrom)
        ? t("assignment.schedule.opens", { date: formatScheduleDate(availableFrom) })
        : t("assignment.schedule.opened", { date: formatScheduleDate(availableFrom) })
    );
  }
  if (dueDate) parts.push(t("assignment.schedule.dueOn", { date: formatScheduleDate(dueDate) }));
  return (
    <span className={className ?? "inline-flex items-center gap-1 min-w-0"} data-testid="schedule-line">
      <Clock className="h-3 w-3 shrink-0" />
      <span className="break-words">{parts.join(" · ")}</span>
    </span>
  );
}

/** "Scheduled" badge for teacher lists while the start date is in the future. */
export function ScheduledBadge({ availableFrom }: { availableFrom: string | null | undefined }) {
  if (!isScheduled(availableFrom)) return null;
  return (
    <Badge variant="outline" className="text-xs gap-1 border-primary/40 text-primary" data-testid="scheduled-badge">
      <CalendarClock className="h-2.5 w-2.5" />
      {t("assignment.schedule.scheduled")}
    </Badge>
  );
}

/** On a student's list, in place of the button: when it opens, or what has to be done first. */
export function LockedLabel({ opensAt, lockTitle }: { opensAt?: string | null; lockTitle?: string | null }) {
  return (
    <span className="min-w-0 max-w-full text-xs font-medium text-muted-foreground inline-flex items-center gap-1" data-testid={opensAt ? "opens-label" : "locked-label"}>
      <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">
        {opensAt
          ? t("assignment.schedule.opens", { date: formatScheduleDate(opensAt) })
          : lockTitle ? t("course.modules.finishFirst", { title: lockTitle }) : t("course.modules.locked")}
      </span>
    </span>
  );
}

/** Student-side notice for an item that hasn't opened yet. */
export function NotOpenYetNotice({ opensAt, kind = "assignment" }: { opensAt: string | null | undefined; kind?: "assignment" | "quiz" }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-dashed p-3 text-sm text-muted-foreground" role="status" data-testid="not-open-notice">
      <Lock className="h-4 w-4 mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">
        {kind === "quiz"
          ? t("assignment.schedule.quizLockedUntil", { date: formatScheduleDate(opensAt) })
          : t("assignment.schedule.lockedUntil", { date: formatScheduleDate(opensAt) })}
      </span>
    </div>
  );
}
