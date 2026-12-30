import { TermLine } from "@/components/courses/TermLine";
import { LoadFailed } from "@/components/common/States";
import { useState, useEffect, useRef } from "react";
import { featureOfHref, useMyFeatures, useStudiesHere } from "@/lib/roleFeatures";
import { StaffWork } from "./StaffWork";
import { AnnouncementsPanel } from "@/components/AnnouncementsPanel";
import { MyCertificatesCard } from "@/components/certificates/MyCertificatesCard";
import { Link } from "wouter";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { StudentLayout } from "@/components/layout/StudentLayout";
import { TourOverlay, useTour } from "@/components/lazyOverlays";
import { HelpCenter, HelpButton } from "@/components/lazyOverlays";
import {
  BookOpen,
  ClipboardList,
  HelpCircle,
  FileText,
  MessageSquare,
  Inbox,
  ChevronRight,
  Video,
  Clock,
  TrendingUp,
  Calendar,
  Star,
  CheckCircle2,
  ArrowRight,
} from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { isToday, isFuture, parseISO } from "date-fns";
import { QuizzesWaiting } from "@/components/quiz/QuizzesWaiting";
import { t, hasKey } from "@/i18n";
import { formatDateTime, formatDayShort, formatClock, formatTime, formatDate as fmtDate } from "@/i18n/format";
import AttendanceCheckin from "@/components/AttendanceCheckin";
import { reportLiveSessionJoin } from "@/lib/attendance";
import { LockedLabel } from "@/components/assignments/Schedule";
import { MyCourseProgressBar } from "@/components/modules/MyCourseProgress";
import { useListPendingAssignments } from "@workspace/api-client-react";
import type { Assignment } from "@workspace/api-client-react";
import { SubmitDialog, DueDateBadge, getDuePriority, submissionClosedReason, lateInfo } from "@/pages/student/StudentAssignments";
import { cn } from "@/lib/utils";

// ─── apiFetch helper ──────────────────────────────────────────────────────────

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  const res = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as any).message ?? `Request failed: ${res.status}`);
  }
  return res.json() as Promise<T>;
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface StudentStats {
  enrolledCourses?: number;
  pendingAssignments?: number;
  averageGrade?: number;
  /** Quizzes a teacher still has to mark: not in the average. */
  quizzesWaiting?: number;
  applicationStatus?: string;
}

interface Course {
  id: string;
  title: string;
  code?: string;
  teacherName?: string;
  teacher_name?: string;
  // GET /courses/my is camelCase (isLive / classDate / classEndTime); the
  // snake_case names were never sent, so live classes never showed here.
  term?: string | null;
  termStartDate?: string | null;
  termEndDate?: string | null;
  isLive?: boolean;
  classDate?: string | null;
  classStartTime?: string | null;
  classEndTime?: string | null;
}

interface Grade {
  id: string;
  assignment_title?: string;
  assignmentTitle?: string;
  score?: number;
  max_score?: number | null;
  /** null: the work has no maximum. */
  maxScore?: number | null;
  graded_at?: string;
  gradedAt?: string;
  course_title?: string;
  courseTitle?: string;
}

interface VideoSession {
  id?: string;
  course_id?: string;
  room_name?: string;
  jitsi_room?: string;
  room?: string;
  is_active?: boolean;
  status?: string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getInitials(first?: string | null, last?: string | null) {
  return `${first?.[0] ?? ""}${last?.[0] ?? ""}`.toUpperCase() || "S";
}

function formatDate(raw?: string | null) {
  if (!raw) return null;
  try {
    return formatDateTime(raw);
  } catch {
    return raw;
  }
}

function gradeColor(pct: number) {
  if (pct >= 90) return "text-success";
  if (pct >= 75) return "text-primary";
  if (pct >= 60) return "text-warning";
  return "text-destructive";
}

// courses.class_date is a DATE column ("YYYY-MM-DD"); the times of day are
// separate. Formatting the date with "h:mm a" showed every live class as
// starting at 12:00 AM.
function liveClassLabel(classDate?: string | null, classStartTime?: string | null, classEndTime?: string | null): string | null {
  if (!classDate) return null;
  try {
    const d = parseISO(classDate);
    const end = formatClock(classEndTime);
    const until = end ? t("student.overview.until", { time: end }) : "";
    const start = formatClock(classStartTime) || (classDate.length > 10 ? formatTime(d) : "");
    if (start) return (isToday(d) ? t("student.overview.todayAt", { time: start }) : t("student.overview.dayAt", { day: formatDayShort(d), time: start })) + until;
    return `${isToday(d) ? t("common.today") : formatDayShort(d)}${until}`;
  } catch {
    return classDate;
  }
}


// ─── Stat Card ────────────────────────────────────────────────────────────────

function StatCard({
  title,
  value,
  icon: Icon,
  color,
  bg,
  loading,
  highlight,
  note,
}: {
  title: string;
  value: string | number;
  icon: React.ElementType;
  color: string;
  bg: string;
  loading: boolean;
  highlight?: boolean;
  note?: React.ReactNode;
}) {
  return (
    <Card className={cn("h-full border shadow-sm transition-colors group-hover:border-primary/40", highlight && "border-warning/30")}>
      <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0 pb-1.5 pt-3.5 px-3.5 sm:pt-4 sm:px-4">
        <CardTitle className="text-xs font-medium leading-snug text-muted-foreground">{title}</CardTitle>
        <div className={`h-8 w-8 rounded-full ${bg} flex items-center justify-center shrink-0`} aria-hidden="true">
          <Icon className={`h-4 w-4 ${color}`} />
        </div>
      </CardHeader>
      <CardContent className="px-3.5 pb-3.5 sm:px-4 sm:pb-4">
        {loading ? (
          <Skeleton className="h-8 w-16" />
        ) : (
          <div className={`text-2xl font-bold capitalize tabular-nums ${highlight ? color : "text-foreground"}`}>
            {value}
          </div>
        )}
        {note}
      </CardContent>
    </Card>
  );
}

// ─── Up next ─────────────────────────────────────────────────────────────────

/**
 * "What's due next": the student's unsubmitted work, soonest first, with a
 * one-tap way to open the hand-in sheet. It sits right under the greeting so
 * a student on a phone sees it without scrolling.
 */
function UpNext() {
  const { assignments: assignmentsOn } = useMyFeatures();
  const { data: pending, isLoading, isError } = useListPendingAssignments({ query: { enabled: assignmentsOn } as never });
  const [target, setTarget] = useState<Assignment | null>(null);
  // Work that can be handed in now comes first; anything whose start date is
  // still ahead is listed after it as "Opens …" and can't be opened.
  const all = pending ?? [];
  const lockOf = (a: Assignment) => a as { notOpenYet?: boolean; opensAt?: string | null; locked?: boolean; lockTitle?: string | null };
  const isLocked = (a: Assignment) => lockOf(a).notOpenYet === true || lockOf(a).locked === true;
  const items = [...all.filter((a) => !isLocked(a)), ...all.filter(isLocked)].slice(0, 3);
  const more = Math.max(0, all.length - items.length);

  if (!assignmentsOn) return null;
  return (
    <section aria-labelledby="up-next-title" className="space-y-3" data-testid="up-next">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="up-next-title" className="text-lg font-semibold text-foreground flex items-center gap-2">
          <ClipboardList className="h-5 w-5 text-primary" aria-hidden="true" />
          {t("student.overview.upNext")}
        </h2>
        <Button variant="ghost" size="sm" className="text-xs text-muted-foreground gap-1 -mr-2" asChild>
          <Link href="/dashboard/student/assignments">
            {t("student.overview.allAssignments")} <ChevronRight className="h-3 w-3" aria-hidden="true" />
          </Link>
        </Button>
      </div>

      {isLoading ? (
        <div className="space-y-2">
          {[1, 2].map((i) => <Skeleton key={i} className="h-[72px] w-full rounded-xl" />)}
        </div>
      ) : isError && !pending ? (
        <Card>
          <CardContent className="p-4 text-sm text-muted-foreground flex flex-wrap items-center justify-between gap-2">
            <span>{t("student.overview.upNextError")}</span>
            <Button variant="outline" size="sm" asChild>
              <Link href="/dashboard/student/assignments">{t("student.overview.openAssignments")}</Link>
            </Button>
          </CardContent>
        </Card>
      ) : items.length === 0 ? (
        <Card className="border-dashed bg-muted/20">
          <CardContent className="p-4 flex items-center gap-3">
            <CheckCircle2 className="h-8 w-8 shrink-0 text-success" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-medium text-foreground">{t("student.overview.allCaughtUp")}</p>
              <p className="text-sm text-muted-foreground">{t("student.overview.upNextEmpty")}</p>
            </div>
          </CardContent>
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <ul className="divide-y">
            {items.map((a) => {
              const priority = getDuePriority(a.dueDate);
              const closed = submissionClosedReason(a, lateInfo(a));
              if (isLocked(a)) {
                return (
                  <li key={a.id} className="flex items-center gap-3 px-4 py-3 min-h-[64px]" data-testid="up-next-locked">
                    <span className="min-w-0 flex-1">
                      {a.courseTitle && <span className="block text-xs font-medium text-muted-foreground break-words">{a.courseTitle}</span>}
                      <span className="block font-semibold text-foreground/80 leading-snug break-words">{a.title}</span>
                      <span className="mt-0.5 block"><LockedLabel opensAt={lockOf(a).opensAt} lockTitle={lockOf(a).lockTitle} /></span>
                    </span>
                  </li>
                );
              }
              return (
                <li key={a.id}>
                  <button
                    type="button"
                    onClick={() => setTarget(a)}
                    className={cn(
                      "w-full text-left flex items-center gap-3 px-4 py-3 min-h-[64px] transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      priority === "overdue" && "bg-destructive/5",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      {a.courseTitle && <span className="block text-xs font-medium text-primary break-words">{a.courseTitle}</span>}
                      <span className="block font-semibold text-foreground leading-snug break-words">{a.title}</span>
                      <span className="mt-0.5 block">
                        {closed ? (
                          <span className="text-xs font-medium text-destructive">{closed}</span>
                        ) : (
                          <DueDateBadge dueDate={a.dueDate} extended={!!(a as { extendedDueDate?: string | null }).extendedDueDate} />
                        )}
                      </span>
                    </span>
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary" aria-hidden="true">
                      <ArrowRight className="h-4 w-4" />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {more > 0 && (
            <div className="border-t px-4 py-2.5 text-sm">
              <Link href="/dashboard/student/assignments" className="inline-flex min-h-10 items-center gap-1 font-medium text-primary hover:underline">
                {t("student.overview.moreDue", { count: more })} <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
          )}
        </Card>
      )}

      <Dialog open={!!target} onOpenChange={(v) => !v && setTarget(null)}>
        {target && <SubmitDialog assignment={target} onClose={() => setTarget(null)} />}
      </Dialog>
    </section>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function StudentOverview() {
  const features = useMyFeatures();
  const { user } = useAuth();
  // Staff share this address, not the page: their work first, and the student
  // part only for those who take (or took) a course here.
  const isStaff = user?.role === "staff";
  const studies = useStudiesHere();
  const [helpOpen, setHelpOpen] = useState(false);
  const { showTour, launchTour, closeTour } = useTour(user?.role as "student" | "staff" | null);

  const [stats, setStats] = useState<StudentStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);

  const [courses, setCourses] = useState<Course[]>([]);
  const [coursesLoading, setCoursesLoading] = useState(true);

  const [grades, setGrades] = useState<Grade[]>([]);
  const [gradesLoading, setGradesLoading] = useState(true);

  // Reads that failed: the page said "0 pending" and "no courses" instead.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Active Jitsi sessions keyed by course id
  const [activeSessions, setActiveSessions] = useState<Record<string, string>>({});
  // Courses that meet today by their weekly schedule or a session started today.
  const [meetingToday, setMeetingToday] = useState<{ id: string; title: string | null; today: string; startsAt: string | null; status: string | null; checkedInAt: string | null }[]>([]);
  useEffect(() => {
    if (!features.attendance || !studies) return;
    apiFetch<{ courses: typeof meetingToday }>("/api/attendance/my-today")
      .then((d) => setMeetingToday(d.courses ?? []))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [features.attendance, studies]);
  // course id -> live video session id (to record attendance on join)
  const liveSessionIds = useRef<Record<string, string>>({});

  useEffect(() => {
    if (!studies) return;
    setFailed(false);
    setStatsLoading(true);
    setCoursesLoading(true);
    apiFetch<StudentStats>("/api/dashboard/student/stats")
      .then(setStats)
      .catch(() => setFailed(true))
      .finally(() => setStatsLoading(false));

    apiFetch<Course[]>("/api/courses/my")
      .then(setCourses)
      .catch(() => setFailed(true))
      .finally(() => setCoursesLoading(false));

    if (features.grades) {
      apiFetch<Grade[]>("/api/grades/recent")
        .then((data) => setGrades(data.slice(0, 5)))
        .catch(() => setFailed(true))
        .finally(() => setGradesLoading(false));
    } else {
      setGrades([]);
      setGradesLoading(false);
    }
  }, [features.grades, attempt, studies]);

  // Active video sessions for every enrolled course, in one batched request
  // (previously one request per course).
  useEffect(() => {
    if (!courses.length || !features.video) return;
    (async () => {
      try {
        const ids = courses.map((c) => c.id).join(",");
        const data = await apiFetch<VideoSession[] | VideoSession | null>(
          `/api/video/sessions?course_ids=${encodeURIComponent(ids)}`
        );
        const list = Array.isArray(data) ? data : data ? [data] : [];
        const next: Record<string, string> = {};
        for (const session of list) {
          const courseId = session?.course_id;
          const room = session?.room_name || session?.jitsi_room || session?.room;
          const isActive = session?.is_active ?? session?.status === "active";
          if (courseId && room && isActive) {
            next[courseId] = room;
            if (session?.id) liveSessionIds.current[courseId] = String(session.id);
          }
        }
        if (Object.keys(next).length) setActiveSessions((prev) => ({ ...prev, ...next }));
      } catch {
        // ignore
      }
    })();
  }, [courses]);

  const firstName = (user as any)?.firstName || (user as any)?.first_name || t(isStaff ? "layout.roles.staff" : "common.roles.student");
  // The student's number in the school they are working in, exactly as the
  // school sees it (member-numbers.sql). It used to be rebuilt as "SQ-" plus
  // digits, from the account id when there was none: a number no school uses.
  const studentId: string | null = (user as { uniqueStudentId?: string | null } | null)?.uniqueStudentId ?? null;

  const pendingAssignments = stats?.pendingAssignments ?? 0;
  const avgGrade = stats?.averageGrade;
  const appStatus = stats?.applicationStatus;

  // Upcoming live courses
  const upcomingLive = courses.filter((c) => {
    if (!c.isLive) return false;
    const raw = c.classDate;
    if (!raw) return true; // is_live but no date — still show
    try {
      const d = parseISO(raw);
      return isToday(d) || isFuture(d);
    } catch {
      return false;
    }
  });
  const liveToday = upcomingLive.filter((c) => {
    try { return !!c.classDate && isToday(parseISO(c.classDate)); } catch { return false; }
  });

  return (
    <StudentLayout>
      <div className="max-w-7xl mx-auto sq-wrap-buttons space-y-6 sm:space-y-8">

        {/* Welcome — compact on phones so "Up next" is on the first screen */}
        <div className="rounded-xl bg-gradient-to-r from-primary/10 via-primary/5 to-gold/10 border p-4 sm:p-6 flex items-center gap-3 sm:gap-4">
          <Avatar className="h-11 w-11 sm:h-14 sm:w-14 border-2 border-primary/30 shrink-0">
            <AvatarImage src={(user as any)?.avatarUrl || (user as any)?.avatar_url || ""} alt="" />
            <AvatarFallback className="bg-primary text-primary-foreground text-base sm:text-xl font-bold">
              {getInitials((user as any)?.firstName, (user as any)?.lastName)}
            </AvatarFallback>
          </Avatar>
          <div className="flex-1 min-w-0">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground break-words">
              {t("student.overview.welcomeBack", { name: firstName })}
            </h1>
            <p className="text-muted-foreground mt-0.5 text-sm hidden sm:block">
              {t(isStaff ? "student.staffHome.welcomeSub" : "student.overview.welcomeSub")}
            </p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5">
              <span className="text-xs text-muted-foreground flex items-center gap-1">
                <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                {fmtDate(new Date(), { weekday: "long", month: "long", day: "numeric" })}
              </span>
              {studentId && (
                <Badge variant="secondary" className="text-xs font-mono tracking-wide" data-testid="student-member-number">
                  {t("student.overview.id", { id: studentId })}
                </Badge>
              )}
            </div>
          </div>
        </div>

        {isStaff && <StaffWork />}
        {isStaff && studies && <h2 className="border-t pt-6 text-xl font-bold text-foreground" data-testid="staff-studies">{t("student.staffHome.myStudies")}</h2>}

        {studies && <>
        {/* Live-class self check-in, first when there is a class today: it is
            the most time-sensitive thing on the page. (POST /attendance/checkin
            only accepts a course that is live with class_date = today.) */}
        {features.attendance && <AttendanceCheckin
          courses={[
            ...liveToday.map((c) => ({ id: c.id, name: c.title, class_date: c.classDate as string })),
            // Weekly-schedule days and sessions the teacher started today.
            ...meetingToday
              .filter((m) => !liveToday.some((c) => c.id === m.id))
              .map((m) => ({ id: m.id, name: m.title ?? "", class_date: m.startsAt ?? m.today, checked_in_at: m.checkedInAt, status: m.status })),
          ]}
        />}

        <UpNext />

        {failed && <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />}

        {features.certificates && <MyCertificatesCard />}

        {/* Stats */}
        <div className={cn("grid grid-cols-2 gap-3 sm:gap-4", appStatus ? "lg:grid-cols-4" : "lg:grid-cols-3")}>
          {features.assignments && <Link href="/dashboard/student/assignments" className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <StatCard
              title={t("student.overview.pendingAssignments")}
              value={pendingAssignments}
              icon={ClipboardList}
              color="text-warning"
              bg="bg-warning/10"
              loading={statsLoading}
              highlight={pendingAssignments > 0}
            />
          </Link>}
          {features.grades && <Link href="/dashboard/student/transcript" className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <StatCard
              title={t("student.overview.averageGrade")}
              value={avgGrade != null ? `${avgGrade}%` : t("student.overview.na")}
              icon={TrendingUp}
              color="text-success"
              bg="bg-success/10"
              loading={statsLoading}
              note={<QuizzesWaiting count={stats?.quizzesWaiting} />}
            />
          </Link>}
          <a href="#my-courses" className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <StatCard
              title={t("student.overview.enrolledCourses")}
              value={stats?.enrolledCourses ?? 0}
              icon={BookOpen}
              color="text-primary"
              bg="bg-primary/10"
              loading={statsLoading}
            />
          </a>
          {/* Only meaningful while an application is open; "N/A" told an enrolled student nothing. */}
          {appStatus && (
            <div>
              <StatCard
                title={t("student.overview.applicationStatus")}
                value={hasKey(`student.overview.appStatuses.${appStatus}`) ? t(`student.overview.appStatuses.${appStatus}`) : appStatus.replace(/_/g, " ")}
                icon={Inbox}
                color="text-primary"
                bg="bg-primary/10"
                loading={statsLoading}
              />
            </div>
          )}
        </div>

        {/* Main grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 sm:gap-8">

          {/* Left: Courses + Live sessions */}
          <div className="lg:col-span-2 space-y-6 sm:space-y-8">

            {/* Enrolled Courses */}
            <section id="my-courses" aria-labelledby="my-courses-title" className="space-y-3 sm:space-y-4 scroll-mt-20">
              <h2 id="my-courses-title" className="text-lg font-semibold text-foreground flex items-center gap-2">
                <BookOpen className="h-5 w-5 text-primary" aria-hidden="true" />
                {t("student.nav.myCourses")}
              </h2>

              {coursesLoading ? (
                <div className="grid grid-cols-1 gap-3 sm:gap-4 sm:grid-cols-2">
                  {[1, 2].map((i) => <Skeleton key={i} className="h-36 w-full rounded-xl" />)}
                </div>
              ) : courses.length > 0 ? (
                <div className="grid grid-cols-1 gap-3 sm:gap-4 sm:grid-cols-2">
                  {courses.map((course) => {
                    const activeRoom = activeSessions[course.id];
                    const classDisplay = course.isLive ? liveClassLabel(course.classDate, course.classStartTime, course.classEndTime) : null;

                    return (
                      <Card
                        key={course.id}
                        className="relative hover:border-primary/50 transition-colors flex flex-col"
                      >
                        <CardHeader className="pb-2 p-4 sm:p-6 sm:pb-2">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 flex-1 basis-36 break-words">
                              <CardTitle className="text-base font-semibold leading-snug line-clamp-2">
                                {/* The whole card opens the course (stretched link). */}
                                <Link href={`/dashboard/student/courses/${course.id}`} className="after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring">
                                  {course.title}
                                </Link>
                              </CardTitle>
                              {course.code && (
                                <CardDescription className="text-xs mt-0.5">{course.code}</CardDescription>
                              )}
                            </div>
                            {course.isLive && (
                              <Badge className="text-xs gap-1 bg-destructive hover:bg-destructive/90 shrink-0">
                                <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse motion-reduce:animate-none" aria-hidden="true" />
                                {t("student.overview.live")}
                              </Badge>
                            )}
                          </div>
                        </CardHeader>
                        <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0 space-y-2">
                          {(course.teacherName || course.teacher_name) && (
                            <p className="text-xs text-muted-foreground">
                              {course.teacherName || course.teacher_name}
                            </p>
                          )}
                          {classDisplay && (
                            <p className="text-xs text-muted-foreground flex items-center gap-1">
                              <Clock className="h-3 w-3" aria-hidden="true" />
                              {classDisplay}
                            </p>
                          )}
                          <TermLine course={course} />
                          <MyCourseProgressBar courseId={course.id} />
                          <div className="flex items-center gap-2 pt-1">
                            {activeRoom ? (
                              <Button
                                size="sm"
                                className="relative z-10 text-xs gap-1 bg-success hover:bg-success/90"
                                onClick={() => {
                                  window.open(
                                    `https://meet.jit.si/${activeRoom}`,
                                    "_blank",
                                    "noopener,noreferrer"
                                  );
                                  void reportLiveSessionJoin(liveSessionIds.current[course.id]);
                                }}
                              >
                                <Video className="h-3 w-3" aria-hidden="true" />
                                {t("student.overview.joinNow")}
                              </Button>
                            ) : null}
                            <span className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-primary" aria-hidden="true">
                              {t("common.open")} <ChevronRight className="h-3 w-3" />
                            </span>
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              ) : failed ? null : (
                <Card className="bg-muted/30 border-dashed">
                  <CardContent className="flex flex-col items-center justify-center p-8 sm:p-10 text-center">
                    <Star className="h-10 w-10 text-muted-foreground mb-3 opacity-40" aria-hidden="true" />
                    <h3 className="text-base font-medium mb-1">{t("student.overview.noCourses")}</h3>
                    <p className="text-sm text-muted-foreground">
                      {t("student.overview.noCoursesHint")}
                    </p>
                  </CardContent>
                </Card>
              )}
            </section>

            {/* Upcoming Live Classes */}
            {upcomingLive.length > 0 && (
              <section aria-labelledby="live-title" className="space-y-3 sm:space-y-4">
                <h2 id="live-title" className="text-lg font-semibold text-foreground flex items-center gap-2">
                  <Video className="h-5 w-5 text-primary" aria-hidden="true" />
                  {t("student.overview.upcomingLive")}
                </h2>
                <div className="space-y-3">
                  {upcomingLive.map((course) => {
                    const activeRoom = activeSessions[course.id];
                    const classDisplay = liveClassLabel(course.classDate, course.classStartTime, course.classEndTime);
                    return (
                      <Card
                        key={course.id}
                        className="border-success/30 bg-success/10"
                      >
                        <CardContent className="p-4">
                          <div className="flex flex-wrap items-center gap-3">
                            <div className="h-10 w-10 rounded-full bg-success/10 flex items-center justify-center shrink-0" aria-hidden="true">
                              <Video className="h-5 w-5 text-success" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="font-semibold text-sm text-foreground break-words">
                                {course.title}
                              </p>
                              {classDisplay && (
                                <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                                  <Clock className="h-3 w-3" aria-hidden="true" />
                                  {classDisplay}
                                </p>
                              )}
                            </div>
                            {activeRoom ? (
                              <Button
                                className="bg-success hover:bg-success/90 shrink-0 gap-1"
                                onClick={() => {
                                  window.open(
                                    `https://meet.jit.si/${activeRoom}`,
                                    "_blank",
                                    "noopener,noreferrer"
                                  );
                                  void reportLiveSessionJoin(liveSessionIds.current[course.id]);
                                }}
                              >
                                <Video className="h-3.5 w-3.5" aria-hidden="true" />
                                {t("student.overview.joinNow")}
                              </Button>
                            ) : (
                              <Badge variant="outline" className="text-xs shrink-0">
                                {t("student.overview.scheduled")}
                              </Badge>
                            )}
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              </section>
            )}
          </div>

          {/* Right: Recent Grades + Quick Links */}
          <div className="space-y-6 sm:space-y-8">

            {features.announcements && !isStaff && <AnnouncementsPanel title={t("student.overview.announcements")} limit={5} />}

            {/* Recent Grades */}
            {features.grades && <section aria-labelledby="grades-title" className="space-y-3 sm:space-y-4">
              <h2 id="grades-title" className="text-lg font-semibold text-foreground flex items-center gap-2">
                <Star className="h-5 w-5 text-primary" aria-hidden="true" />
                {t("student.overview.recentGrades")}
              </h2>
              <Card>
                <CardContent className="p-0">
                  {gradesLoading ? (
                    <div className="p-4 space-y-3">
                      {[1, 2, 3].map((i) => <Skeleton key={i} className="h-10 w-full" />)}
                    </div>
                  ) : grades.length > 0 ? (
                    <div className="divide-y">
                      {grades.map((g) => {
                        const title = g.assignmentTitle || g.assignment_title || t("student.overview.assignment");
                        const score = g.score ?? 0;
                        const max = g.maxScore ?? g.max_score ?? null;
                        const pct = max ? Math.round((score / max) * 100) : null;
                        const gradedAt = g.gradedAt || g.graded_at;
                        return (
                          <div key={g.id} className="p-3 sm:px-4 flex items-center gap-3">
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-foreground break-words">{title}</p>
                              {(g.courseTitle || g.course_title) && (
                                <p className="text-xs text-muted-foreground truncate">
                                  {g.courseTitle || g.course_title}
                                </p>
                              )}
                              {gradedAt && (
                                <p className="text-xs text-muted-foreground">
                                  {formatDate(gradedAt)}
                                </p>
                              )}
                            </div>
                            <div className="text-right shrink-0">
                              <p className={`text-sm font-bold tabular-nums ${pct === null ? "text-foreground" : gradeColor(pct)}`}>
                                {score}/{max ?? "?"}
                              </p>
                              {pct !== null && <p className={`text-xs tabular-nums ${gradeColor(pct)}`}>{pct}%</p>}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="p-8 text-center">
                      <Star className="h-8 w-8 text-muted-foreground/40 mx-auto mb-2" aria-hidden="true" />
                      <p className="text-sm text-muted-foreground">{t(failed ? "common.loadFailed" : "student.overview.noGrades")}</p>
                    </div>
                  )}
                </CardContent>
                {grades.length > 0 && (
                  <div className="px-3 pb-3">
                    <Button variant="ghost" size="sm" className="w-full text-xs text-muted-foreground gap-1" asChild>
                      <Link href="/dashboard/student/transcript">
                        {t("student.overview.viewTranscript")} <ChevronRight className="h-3 w-3" aria-hidden="true" />
                      </Link>
                    </Button>
                  </div>
                )}
              </Card>
            </section>}

            {/* Quick Links (none of them on: no heading over nothing) */}
            {(features.assignments || features.quizzes || features.grades || features.forum) && <section aria-labelledby="quick-links-title" className="space-y-3">
              <h2 id="quick-links-title" className="text-base font-semibold text-foreground">{t("student.overview.quickLinks")}</h2>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { label: t("student.nav.assignments"), href: "/dashboard/student/assignments", icon: ClipboardList },
                  { label: t("student.nav.quizzes"), href: "/dashboard/student/quizzes", icon: HelpCircle },
                  { label: t("student.nav.transcript"), href: "/dashboard/student/transcript", icon: FileText },
                  { label: t("student.nav.forum"), href: "/forum", icon: MessageSquare },
                ].filter(({ href }) => { const f = featureOfHref(href); return !f || features[f]; }).map(({ label, href, icon: Icon }) => (
                  <Button
                    key={href}
                    variant="outline"
                    className="h-auto min-h-[64px] py-3 flex flex-col items-center gap-1.5 text-xs font-medium whitespace-normal text-center"
                    asChild
                  >
                    <Link href={href}>
                      <Icon className="h-4 w-4 text-primary" aria-hidden="true" />
                      {label}
                    </Link>
                  </Button>
                ))}
              </div>
            </section>}

          </div>
        </div>
        </>}
      </div>

      {/* Help: in the menu on phones (the floating button sat on top of the page there). */}
      <div className="hidden md:block">
        <HelpButton onClick={() => setHelpOpen(true)} besideSidebar />
      </div>
      {helpOpen && (
        <HelpCenter
          role={user?.role as "student" | "staff"}
          onClose={() => setHelpOpen(false)}
          onStartTour={launchTour}
        />
      )}
      {showTour && <TourOverlay role={user?.role as "student" | "staff"} onClose={closeTour} />}
    </StudentLayout>
  );
}
