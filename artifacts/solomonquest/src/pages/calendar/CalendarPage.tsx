import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { RoleLayout } from "@/components/layout/RoleLayout";
import { dashboardPathForRole } from "@/lib/roleHome";
import { supabase } from "@/lib/supabase";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { ArrowLeft, ClipboardList, Video, Bell, CalendarDays, CalendarClock, ListChecks } from "lucide-react";
import PageHeader from "@/components/layout/PageHeader";
import { t } from "@/i18n";
import { formatDate, formatTime } from "@/i18n/format";

interface CalendarEvent {
  id: string;
  type: "assignment_due" | "assignment_opens" | "quiz_due" | "quiz_opens" | "video_session" | "reminder";
  title: string;
  date: string;
  courseId: string | null;
  courseTitle: string | null;
  link: string | null;
}

const EVENT_META: Record<CalendarEvent["type"], { label: string; icon: typeof ClipboardList; color: string }> = {
  assignment_due: { label: "calendar.types.assignment_due", icon: ClipboardList, color: "bg-warning/10 text-warning border-warning/30" },
  assignment_opens: { label: "calendar.types.assignment_opens", icon: CalendarClock, color: "bg-success/10 text-success border-success/30" },
  quiz_due: { label: "calendar.types.quiz_due", icon: ListChecks, color: "bg-warning/10 text-warning border-warning/30" },
  quiz_opens: { label: "calendar.types.quiz_opens", icon: CalendarClock, color: "bg-success/10 text-success border-success/30" },
  video_session: { label: "calendar.types.video_session", icon: Video, color: "bg-primary/10 text-primary border-primary/30" },
  reminder: { label: "calendar.types.reminder", icon: Bell, color: "bg-chart-5/10 text-chart-5 border-chart-5/30" },
};

function groupByDay(events: CalendarEvent[]): { day: string; events: CalendarEvent[] }[] {
  const groups = new Map<string, CalendarEvent[]>();
  for (const e of events) {
    const day = new Date(e.date).toDateString();
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day)!.push(e);
  }
  return Array.from(groups.entries()).map(([day, events]) => ({ day, events }));
}

/** Soonest first, so a phone opens on what's coming up; past days go last. */
function splitByToday(events: CalendarEvent[]) {
  const startOfToday = new Date(new Date().toDateString()).getTime();
  const sorted = [...events].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const upcoming = sorted.filter((e) => Date.parse(e.date) >= startOfToday);
  const earlier = sorted.filter((e) => Date.parse(e.date) < startOfToday).reverse();
  return { upcoming: groupByDay(upcoming), earlier: groupByDay(earlier) };
}

function CalendarContent() {
  const { user } = useAuth();
  const [rangeDays] = useState({ back: 14, forward: 60 });

  const { data: events, isLoading, isError, refetch } = useQuery<CalendarEvent[]>({
    queryKey: ["calendar", user?.id, rangeDays.back, rangeDays.forward],
    queryFn: async () => {
      const { data: { session } } = await supabase.auth.getSession();
      const start = new Date(Date.now() - rangeDays.back * 86400000).toISOString();
      const end = new Date(Date.now() + rangeDays.forward * 86400000).toISOString();
      const res = await fetch(`/api/calendar?start=${start}&end=${end}`, {
        headers: { Authorization: `Bearer ${session?.access_token}` },
      });
      if (!res.ok) throw new Error(t("calendar.loadFailed"));
      return res.json();
    },
    enabled: !!user,
  });

  const { upcoming, earlier } = useMemo(() => splitByToday(events ?? []), [events]);
  const grouped = [...upcoming, ...earlier];
  const now = Date.now();

  const dashboardPath = dashboardPathForRole(user?.role);

  return (
    <div className="sm:px-6 sm:pt-4 pb-8 space-y-6">
      <div>
        <Link href={dashboardPath} className="max-md:hidden inline-flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {t("calendar.backToDashboard")}
        </Link>
      </div>

      <PageHeader
        icon={CalendarDays}
        title={t("calendar.title")}
        description={t("calendar.description")}
      />

      {isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-16 w-full rounded-xl" />
          ))}
        </div>
      ) : isError && !events ? (
        <Card className="border-0 shadow-sm">
          <CardContent className="py-12 text-center space-y-3">
            <p className="text-sm text-muted-foreground">{t("calendar.loadFailed")}</p>
            <Button variant="outline" onClick={() => refetch()}>{t("common.retry")}</Button>
          </CardContent>
        </Card>
      ) : grouped.length === 0 ? (
        <Card className="border-0 shadow-sm">
          <CardContent className="py-16 text-center text-muted-foreground">
            <CalendarDays className="h-10 w-10 mx-auto mb-3 opacity-30" />
            <p className="text-sm">{t("calendar.empty", { count: rangeDays.forward })}</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          {upcoming.length === 0 && (
            <p className="text-sm text-muted-foreground">{t("calendar.empty", { count: rangeDays.forward })}</p>
          )}
          {grouped.map(({ day, events }, gi) => {
            const dayDate = new Date(day);
            const isPast = dayDate.getTime() < new Date(new Date().toDateString()).getTime();
            const isToday = dayDate.toDateString() === new Date().toDateString();
            return (
              <div key={day}>
                {gi === upcoming.length && earlier.length > 0 && (
                  <h2 className="mb-4 border-t pt-6 text-sm font-semibold text-muted-foreground">{t("calendar.earlier")}</h2>
                )}
                <p className={`text-xs font-semibold uppercase tracking-wide mb-2 ${isPast ? "text-muted-foreground" : "text-foreground/70"}`}>
                  {isToday
                    ? t("common.today")
                    : formatDate(dayDate, { weekday: "long", month: "long", day: "numeric" })}
                </p>
                <div className="space-y-2">
                  {events.map((event) => {
                    const meta = EVENT_META[event.type];
                    const Icon = meta.icon;
                    const past = new Date(event.date).getTime() < now;
                    const body = (
                      <Card
                        className={`border-0 shadow-sm transition-colors ${event.link ? "hover:bg-muted/40 cursor-pointer" : ""} ${past ? "opacity-75" : ""}`}
                      >
                        <CardContent className="py-3 px-4 flex items-center gap-3">
                          <div className={`h-9 w-9 rounded-lg border flex items-center justify-center shrink-0 ${meta.color}`} aria-hidden="true">
                            <Icon className="h-4 w-4" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium text-foreground break-words line-clamp-2">{event.title}</p>
                            <p className="text-xs text-muted-foreground break-words">
                              {event.courseTitle ? `${event.courseTitle} · ` : ""}
                              {formatTime(event.date)}
                            </p>
                            {/* Phones: the type under the title, so the title gets the full width. */}
                            <Badge variant="outline" className={`sm:hidden mt-1.5 max-w-full whitespace-normal break-words text-xs ${meta.color}`}>
                              {t(meta.label)}
                            </Badge>
                          </div>
                          <Badge variant="outline" className={`hidden sm:inline-flex text-xs shrink-0 ${meta.color}`}>
                            {t(meta.label)}
                          </Badge>
                        </CardContent>
                      </Card>
                    );
                    return event.link ? (
                      <Link key={`${event.type}:${event.id}`} href={event.link} className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        {body}
                      </Link>
                    ) : (
                      <div key={`${event.type}:${event.id}`}>{body}</div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function CalendarPage() {
  return (
    <RoleLayout>
      <CalendarContent />
    </RoleLayout>
  );
}
