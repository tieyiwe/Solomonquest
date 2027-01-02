import { useEffect, useState } from "react";
import { CalendarCheck } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { authedApi } from "@/lib/authedApi";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { formatDayShort, formatTime } from "@/i18n/format";
import { STATUS_STYLE, arrivalHints, dateOnly, sourceLabel, statusLabel, type AttendanceRecord } from "@/lib/attendance";

interface HistoryResponse {
  thresholds?: { minAttendancePercent: number; maxConsecutiveAbsences: number };
  overall: { present: number; late: number; absent: number; excused: number; total: number; percent: number | null };
  courses: { courseId: string; courseTitle: string | null; present: number; late: number; absent: number; excused: number; total: number; percent: number | null; absenceStreak: number }[];
  records: (AttendanceRecord & { courseId: string; courseTitle: string | null; sessionDate: string; sessionStartsAt: string | null })[];
}

/**
 * A student's attendance, session by session, with the times behind each
 * mark (checked in / joined the call at, marked by whom and when). Used on
 * the progress report, which students, their parents, their teachers and
 * school admins all open; the server decides what each may see.
 */
export function AttendanceHistory({ studentId }: { studentId: string }) {
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setFailed(false);
    authedApi<HistoryResponse>(`/students/${encodeURIComponent(studentId)}/attendance`)
      .then((d) => !cancelled && setData(d))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [studentId]);

  if (failed || !data) return null;
  const records = showAll ? data.records : data.records.slice(0, 12);

  return (
    <Card data-testid="attendance-history">
      <CardHeader className="pb-2">
        <div className="flex items-center gap-2">
          <CalendarCheck className="h-4 w-4 text-primary" />
          <CardTitle className="text-base">{t("attendance.history.title")}</CardTitle>
        </div>
        <CardDescription>
          {data.overall.percent === null
            ? t("attendance.history.none")
            : t("attendance.history.overall", {
                percent: data.overall.percent,
                present: data.overall.present,
                late: data.overall.late,
                absent: data.overall.absent,
                excused: data.overall.excused,
              })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {data.courses.length > 1 && (
          <div className="flex flex-wrap gap-1.5">
            {data.courses.map((c) => (
              <Badge key={c.courseId} variant="outline" className="text-xs font-normal">
                {c.courseTitle}: {c.percent === null ? "—" : `${c.percent}%`}
                {c.absenceStreak >= (data.thresholds?.maxConsecutiveAbsences ?? 3) ? ` · ${t("attendance.summary.streak", { count: c.absenceStreak })}` : ""}
              </Badge>
            ))}
          </div>
        )}
        {data.records.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("attendance.history.empty")}</p>
        ) : (
          <ul className="divide-y">
            {records.map((r) => {
              const hints = arrivalHints(r);
              const src = sourceLabel(r.source);
              return (
                <li key={`${r.courseId}:${r.sessionDate}`} className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">
                      {formatDayShort(dateOnly(r.sessionDate))}
                      {r.sessionStartsAt && <span className="font-normal text-muted-foreground"> · {formatTime(r.sessionStartsAt)}</span>}
                      {data.courses.length > 1 && <span className="font-normal text-muted-foreground"> · {r.courseTitle}</span>}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {[src, ...hints].filter(Boolean).join(" · ")}
                      {r.note ? ` · “${r.note}”` : ""}
                    </p>
                  </div>
                  {r.status && (
                    <Badge variant="outline" className={cn("w-fit text-xs", STATUS_STYLE[r.status].badge)}>
                      {statusLabel(r.status)}
                    </Badge>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {data.records.length > 12 && (
          <Button variant="ghost" size="sm" className="min-h-10" onClick={() => setShowAll((v) => !v)}>
            {showAll ? t("attendance.history.showLess") : t("attendance.history.showAll", { count: data.records.length })}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
