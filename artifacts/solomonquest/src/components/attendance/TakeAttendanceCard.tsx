import { useEffect, useState } from "react";
import { Link } from "wouter";
import { CalendarCheck, ArrowRight, Video, CheckCircle2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { authedApi } from "@/lib/authedApi";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { formatTime } from "@/i18n/format";
import type { TodayCourse } from "@/lib/attendance";

/**
 * "Take attendance" prompt for a teacher's (or admin's) session days: every
 * course that meets today (its weekly schedule, a one-off live class date, a
 * session started ad hoc, or a live video class running now), with how much
 * of the roll is done. With `courseId`, only that course (course page).
 * Shows nothing on a day with no sessions unless `showEmpty`.
 */
export function TakeAttendanceCard({ courseId, showEmpty = false, className }: { courseId?: string; showEmpty?: boolean; className?: string }) {
  const [courses, setCourses] = useState<TodayCourse[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    authedApi<{ courses: TodayCourse[] }>("/attendance/today")
      .then((d) => !cancelled && setCourses(d.courses))
      .catch(() => !cancelled && setCourses([]));
    return () => {
      cancelled = true;
    };
  }, []);

  if (!courses) return null;
  const scoped = courseId ? courses.filter((c) => c.id === courseId) : courses;
  const today = scoped.filter((c) => c.meetsToday);
  const href = (c: TodayCourse) => `/dashboard/teacher/attendance?course=${encodeURIComponent(c.id)}`;

  if (today.length === 0) {
    if (!showEmpty || scoped.length === 0) return null;
    return (
      <Card className={cn("border-dashed", className)} data-testid="take-attendance-empty">
        <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
          <CalendarCheck className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
          <p className="flex-1 text-sm text-muted-foreground">{courseId ? t("attendance.card.noneCourse") : t("attendance.card.none")}</p>
          <Button asChild variant="outline" size="sm" className="min-h-10">
            <Link href={href(scoped[0])}>{t("attendance.card.anyway")}</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className={cn("border-primary/30 bg-primary/[0.03] shadow-sm", className)} data-testid="take-attendance-card">
      <CardContent className="space-y-3 p-4 sm:p-5">
        <div className="flex items-center gap-2">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <CalendarCheck className="h-5 w-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <h3 className="font-semibold leading-tight">{t("attendance.card.title")}</h3>
            <p className="text-xs text-muted-foreground">{t("attendance.card.subtitle", { count: today.length })}</p>
          </div>
        </div>
        <ul className="space-y-2">
          {today.map((c) => {
            const done = c.enrolled > 0 && c.marked >= c.enrolled;
            const pct = c.enrolled > 0 ? Math.round((c.marked / c.enrolled) * 100) : 0;
            return (
              <li key={c.id} className="flex flex-col gap-2 rounded-lg border bg-card p-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 truncate font-medium">
                    {c.reason === "video" && <Video className="h-4 w-4 shrink-0 text-destructive" aria-label={t("attendance.card.live")} />}
                    <span className="truncate">{c.title}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {c.startsAt ? `${formatTime(c.startsAt)} · ` : ""}
                    {c.enrolled === 0
                      ? t("attendance.card.noStudents")
                      : done
                        ? t("attendance.card.done", { present: c.present + c.late, total: c.enrolled })
                        : t("attendance.card.progress", { marked: c.marked, total: c.enrolled })}
                  </p>
                  {c.enrolled > 0 && (
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
                      <div className={cn("h-full rounded-full", done ? "bg-success" : "bg-primary")} style={{ width: `${pct}%` }} />
                    </div>
                  )}
                </div>
                <Button asChild size="sm" variant={done ? "outline" : "default"} className="min-h-11 shrink-0 sm:min-h-10">
                  <Link href={href(c)} data-testid="take-attendance-open">
                    {done ? <CheckCircle2 className="mr-1.5 h-4 w-4" /> : null}
                    {done ? t("attendance.card.review") : t("attendance.card.take")}
                    {!done && <ArrowRight className="ml-1.5 h-4 w-4" />}
                  </Link>
                </Button>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
