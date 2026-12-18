import { useState, useEffect, useRef } from "react";
import { SidebarSchoolBrand, SchoolHeaderName } from "@/components/brand/SchoolLogo";
import { AnnouncementsPanel } from "@/components/AnnouncementsPanel";
import { MyCertificatesCard } from "@/components/certificates/MyCertificatesCard";
import { Award, BookOpenCheck, CalendarDays } from "lucide-react";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { NotificationBell } from "@/components/NotificationBell";
import { ProfileMenu } from "@/components/layout/ProfileMenu";
import { FloatingDock, HeaderDock } from "@/components/layout/FloatingDock";
import { StickyNotesLayer } from "@/components/notes/StickyNotesLayer";
import { TourOverlay, useTour } from "@/components/lazyOverlays";
import { HelpCenter, HelpButton } from "@/components/lazyOverlays";
import {
  LayoutDashboard,
  BookOpen,
  ClipboardList,
  HelpCircle,
  FileText,
  FolderOpen,
  MessageSquare,
  MessageCircle,
  Inbox,
  Bell,
  LogOut,
  Menu,
  X,
  ChevronRight,
  Video,
  Clock,
  TrendingUp,
  Calendar,
  Star,
  AlertCircle,
  Wallet,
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
import { Skeleton } from "@/components/ui/skeleton";
import { isToday, isFuture, parseISO } from "date-fns";
import { t, hasKey } from "@/i18n";
import { formatDateTime, formatDayShort, formatTime, formatDate as fmtDate } from "@/i18n/format";
import { navIconActive, navIconIdle, navItemClass } from "@/components/layout/navStyles";
import AttendanceCheckin from "@/components/AttendanceCheckin";
import { reportLiveSessionJoin } from "@/lib/attendance";
import { MyCourseProgressBar } from "@/components/modules/MyCourseProgress";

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
  isLive?: boolean;
  classDate?: string | null;
  classEndTime?: string | null;
}

interface Grade {
  id: string;
  assignment_title?: string;
  assignmentTitle?: string;
  score?: number;
  max_score?: number;
  maxScore?: number;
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

function formatStudentId(id?: string | null) {
  if (!id) return "SQ-00000000";
  const numeric = id.replace(/\D/g, "").slice(0, 8).padStart(8, "0");
  return `SQ-${numeric}`;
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

// courses.class_date is a DATE column ("YYYY-MM-DD"); the only time of day
// is the free-text class_end_time. Formatting the date with "h:mm a" showed
// every live class as starting at 12:00 AM.
function liveClassLabel(classDate?: string | null, classEndTime?: string | null): string | null {
  if (!classDate) return null;
  try {
    const d = parseISO(classDate);
    const until = classEndTime ? t("student.overview.until", { time: classEndTime }) : "";
    if (classDate.length > 10) {
      return isToday(d)
        ? t("student.overview.todayAt", { time: formatTime(d) })
        : t("student.overview.dayAt", { day: formatDayShort(d), time: formatTime(d) });
    }
    return `${isToday(d) ? t("common.today") : formatDayShort(d)}${until}`;
  } catch {
    return classDate;
  }
}

// ─── Sidebar ─────────────────────────────────────────────────────────────────

const NAV_LINKS = [
  { href: "/dashboard/student", label: "student.nav.dashboard", icon: LayoutDashboard, exact: true },
  { href: "/dashboard/student", label: "student.nav.myCourses", icon: BookOpen, exact: true },
  { href: "/dashboard/student/assignments", label: "student.nav.assignments", icon: ClipboardList },
  { href: "/dashboard/student/quizzes", label: "student.nav.quizzes", icon: HelpCircle },
  { href: "/dashboard/student/transcript", label: "student.nav.transcript", icon: FileText },
  { href: "/forum", label: "student.nav.forum", icon: MessageSquare },
  { href: "/chat", label: "student.nav.chat", icon: MessageCircle },
  { href: "/messages", label: "student.nav.messages", icon: MessageSquare },
  { href: "/dashboard/student/tuition", label: "student.nav.tuition", icon: Wallet },
  { href: "/dashboard/student/certificates", label: "student.nav.certificates", icon: Award },
];

// Staff share the student dashboard; these links are theirs only (as in StudentLayout).
const STAFF_LINKS = [
  { href: "/dashboard/admin/terms", label: "nav.termsScheduling", icon: CalendarDays, exact: false },
  { href: "/sops", label: "nav.sops", icon: BookOpenCheck, exact: false },
];

function Sidebar({ onClose, onOpenHelp }: { onClose?: () => void; onOpenHelp: () => void }) {
  const [location] = useLocation();
  const { user, signOut } = useAuth();
  const links = user?.role === "staff" ? [...NAV_LINKS, ...STAFF_LINKS] : NAV_LINKS;

  return (
    <div className="flex flex-col h-full bg-sidebar text-sidebar-foreground">
      {/* Logo */}
      <div className="px-4 h-16 border-b border-sidebar-border flex items-center justify-between shrink-0">
        <Link href="/dashboard/student">
          <SidebarSchoolBrand subtitle={t("student.nav.portal")} />
        </Link>
        {onClose && (
          <button onClick={onClose} aria-label={t("student.nav.closeNavigation")} className="p-1.5 rounded-md text-sidebar-foreground/70 hover:text-sidebar-accent-foreground hover:bg-sidebar-accent/60 md:hidden">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Nav */}
      <nav aria-label={t("student.nav.mainNavigation")} className="flex-1 overflow-y-auto py-3 px-3 space-y-0.5">
        {links.map(({ href, label, icon: Icon, exact }, idx) => {
          const active = exact ? location === href : location.startsWith(href);
          return (
            <Link key={`${href}-${idx}`} href={href}>
              <button
                onClick={onClose}
                aria-current={active ? "page" : undefined}
                className={navItemClass(active)}
              >
                <Icon className={active ? navIconActive : navIconIdle} aria-hidden="true" />
                <span className="flex-1 text-left">{t(label)}</span>
              </button>
            </Link>
          );
        })}
      </nav>

      {/* Footer */}
      <div className="p-3 border-t border-sidebar-border shrink-0">
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start text-sidebar-foreground/70 hover:text-sidebar-accent-foreground hover:bg-sidebar-accent/60 mb-1"
          onClick={onOpenHelp}
        >
          <HelpCircle className="mr-2 h-3.5 w-3.5" />
          {t("student.nav.helpCenter")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start text-sidebar-foreground/70 hover:text-destructive hover:bg-destructive/15"
          onClick={signOut}
        >
          <LogOut className="mr-2 h-3.5 w-3.5" />
          {t("student.nav.signOut")}
        </Button>
      </div>
    </div>
  );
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
}: {
  title: string;
  value: string | number;
  icon: React.ElementType;
  color: string;
  bg: string;
  loading: boolean;
  highlight?: boolean;
}) {
  return (
    <Card className={`border shadow-sm ${highlight ? "border-warning/30" : ""}`}>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2 pt-4 px-4">
        <CardTitle className="text-xs font-medium text-muted-foreground">{title}</CardTitle>
        <div className={`h-8 w-8 rounded-full ${bg} flex items-center justify-center shrink-0`}>
          <Icon className={`h-4 w-4 ${color}`} />
        </div>
      </CardHeader>
      <CardContent className="px-4 pb-4">
        {loading ? (
          <Skeleton className="h-8 w-16" />
        ) : (
          <div className={`text-2xl font-bold capitalize ${highlight ? color : "text-foreground"}`}>
            {value}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function StudentOverview() {
  const { user } = useAuth();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const { showTour, launchTour, closeTour } = useTour(user?.role as "student" | "staff" | null);

  const [stats, setStats] = useState<StudentStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);

  const [courses, setCourses] = useState<Course[]>([]);
  const [coursesLoading, setCoursesLoading] = useState(true);

  const [grades, setGrades] = useState<Grade[]>([]);
  const [gradesLoading, setGradesLoading] = useState(true);

  // Active Jitsi sessions keyed by course id
  const [activeSessions, setActiveSessions] = useState<Record<string, string>>({});
  // Courses that meet today by their weekly schedule or a session started today.
  const [meetingToday, setMeetingToday] = useState<{ id: string; title: string | null; today: string; startsAt: string | null; status: string | null; checkedInAt: string | null }[]>([]);
  useEffect(() => {
    apiFetch<{ courses: typeof meetingToday }>("/api/attendance/my-today")
      .then((d) => setMeetingToday(d.courses ?? []))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // course id -> live video session id (to record attendance on join)
  const liveSessionIds = useRef<Record<string, string>>({});

  useEffect(() => {
    apiFetch<StudentStats>("/api/dashboard/student/stats")
      .then(setStats)
      .catch(() => {})
      .finally(() => setStatsLoading(false));

    apiFetch<Course[]>("/api/courses/my")
      .then(setCourses)
      .catch(() => {})
      .finally(() => setCoursesLoading(false));

    apiFetch<Grade[]>("/api/grades/recent")
      .then((data) => setGrades(data.slice(0, 5)))
      .catch(() => {})
      .finally(() => setGradesLoading(false));
  }, []);

  // Active video sessions for every enrolled course, in one batched request
  // (previously one request per course).
  useEffect(() => {
    if (!courses.length) return;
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

  // Close notif on outside click
  useEffect(() => {
    if (!notifOpen) return;
    const handler = () => setNotifOpen(false);
    window.addEventListener("click", handler);
    return () => window.removeEventListener("click", handler);
  }, [notifOpen]);

  const firstName = (user as any)?.firstName || (user as any)?.first_name || t("common.roles.student");
  const studentId = formatStudentId(
    (user as any)?.uniqueStudentId || (user as any)?.unique_student_id || (user as any)?.id
  );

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

  return (
    <div className="min-h-screen bg-muted/50 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex w-60 shrink-0 flex-col h-screen sticky top-0">
        <Sidebar onOpenHelp={() => setHelpOpen(true)} />
      </aside>

      {/* Mobile Sidebar Overlay */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setSidebarOpen(false)} />
          <div className="relative z-50 w-64 flex flex-col h-full shadow-xl">
            <Sidebar onClose={() => setSidebarOpen(false)} onOpenHelp={() => setHelpOpen(true)} />
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="h-16 bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/80 border-b flex items-center px-4 md:px-6 gap-3 sticky top-0 z-20">
          <Button aria-label={t("student.nav.openMenu")}
            variant="ghost"
            size="icon"
            className="md:hidden shrink-0"
            onClick={() => setSidebarOpen(true)}
          >
            <Menu className="h-5 w-5" />
          </Button>
          <div className="flex-1 min-w-0">
            <h1 className="text-base font-semibold text-foreground hidden md:block">
              {t("student.overview.title")}
            </h1>
            <h1 className="text-base font-semibold text-foreground md:hidden min-w-0"><SchoolHeaderName /></h1>
          </div>

          {/* Notification Bell */}
          <div className="relative">
            <Button
              variant="ghost"
              size="icon"
              className="relative"
              aria-label={pendingAssignments > 0 ? t("student.overview.pendingAria", { count: pendingAssignments }) : t("student.overview.pendingAssignments")}
              aria-expanded={notifOpen}
              onClick={(e) => {
                e.stopPropagation();
                setNotifOpen((o) => !o);
              }}
            >
              <Bell className="h-5 w-5 text-muted-foreground" />
              {pendingAssignments > 0 && (
                <span className="absolute -top-0.5 -right-0.5 h-4 w-4 rounded-full bg-destructive text-destructive-foreground text-xs flex items-center justify-center font-bold">
                  {pendingAssignments > 9 ? "9+" : pendingAssignments}
                </span>
              )}
            </Button>

            {notifOpen && (
              <div
                className="absolute right-0 top-11 w-72 max-w-[calc(100vw-2rem)] bg-card rounded-xl shadow-lg border z-50 overflow-hidden"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="px-4 py-3 border-b flex items-center justify-between">
                  <p className="text-sm font-semibold text-foreground">{t("student.overview.notifications")}</p>
                  <button
                    className="-m-2 p-2 text-muted-foreground hover:text-foreground"
                    aria-label={t("common.close")}
                    onClick={() => setNotifOpen(false)}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                {pendingAssignments > 0 ? (
                  <div className="px-4 py-3 flex items-start gap-3 hover:bg-muted/50">
                    <div className="mt-0.5 h-7 w-7 rounded-full bg-warning/10 flex items-center justify-center shrink-0">
                      <AlertCircle className="h-3.5 w-3.5 text-warning" />
                    </div>
                    <div>
                      <p className="text-sm font-medium text-foreground">
                        {t("student.overview.assignmentsPending", { count: pendingAssignments })}
                      </p>
                      <p className="text-xs text-muted-foreground mt-0.5">{t("student.overview.dontFallBehind")}</p>
                      <Link href="/dashboard/student/assignments">
                        <span className="text-xs text-primary font-medium cursor-pointer mt-1 inline-block hover:underline">
                          {t("student.overview.viewAssignments")}
                        </span>
                      </Link>
                    </div>
                  </div>
                ) : (
                  <div className="px-4 py-8 text-center">
                    <Bell className="h-8 w-8 text-muted-foreground/60 mx-auto mb-2" />
                    <p className="text-sm text-muted-foreground">{t("student.overview.allCaughtUp")}</p>
                  </div>
                )}
              </div>
            )}
          </div>

          <HeaderDock />
          <NotificationBell />
          <ProfileMenu />
        </header>

        {/* Page Body */}
        <main className="flex-1 overflow-y-auto">
          <div className="max-w-7xl mx-auto p-4 md:p-6 lg:p-8 space-y-8 sq-dock-pad sq-dock-solo">

            <MyCertificatesCard />

            {/* Welcome Banner */}
            <div className="rounded-xl bg-gradient-to-r from-primary/10 via-primary/5 to-gold/10 border p-6 flex flex-col sm:flex-row sm:items-center gap-4">
              <Avatar className="h-14 w-14 border-2 border-primary/30 shrink-0">
                <AvatarImage src={(user as any)?.avatarUrl || (user as any)?.avatar_url || ""} />
                <AvatarFallback className="bg-primary text-primary-foreground text-xl font-bold">
                  {getInitials((user as any)?.firstName, (user as any)?.lastName)}
                </AvatarFallback>
              </Avatar>
              <div className="flex-1 min-w-0">
                <h2 className="text-2xl font-bold tracking-tight text-foreground">
                  {t("student.overview.welcomeBack", { name: firstName })}
                </h2>
                <p className="text-muted-foreground mt-0.5 text-sm">
                  {t("student.overview.welcomeSub")}
                </p>
                <div className="flex flex-wrap items-center gap-3 mt-2">
                  <Badge variant="secondary" className="text-xs font-mono tracking-wide">
                    {t("student.overview.id", { id: studentId })}
                  </Badge>
                  <span className="text-xs text-muted-foreground flex items-center gap-1">
                    <Calendar className="h-3.5 w-3.5" />
                    {fmtDate(new Date(), { weekday: "long", month: "long", day: "numeric", year: "numeric" })}
                  </span>
                </div>
              </div>
            </div>

            {/* Stats */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <Link href="/dashboard/student">
                <StatCard
                  title={t("student.overview.enrolledCourses")}
                  value={stats?.enrolledCourses ?? 0}
                  icon={BookOpen}
                  color="text-primary"
                  bg="bg-primary/10"
                  loading={statsLoading}
                />
              </Link>
              <Link href="/dashboard/student/assignments">
                <StatCard
                  title={t("student.overview.pendingAssignments")}
                  value={pendingAssignments}
                  icon={ClipboardList}
                  color="text-warning"
                  bg="bg-warning/10"
                  loading={statsLoading}
                  highlight={pendingAssignments > 0}
                />
              </Link>
              <Link href="/dashboard/student/transcript">
                <StatCard
                  title={t("student.overview.averageGrade")}
                  value={avgGrade != null ? `${avgGrade}%` : t("student.overview.na")}
                  icon={TrendingUp}
                  color="text-success"
                  bg="bg-success/10"
                  loading={statsLoading}
                />
              </Link>
              <div>
                <StatCard
                  title={t("student.overview.applicationStatus")}
                  value={appStatus ? (hasKey(`student.overview.appStatuses.${appStatus}`) ? t(`student.overview.appStatuses.${appStatus}`) : appStatus.replace(/_/g, " ")) : t("student.overview.na")}
                  icon={Inbox}
                  color="text-primary"
                  bg="bg-primary/10"
                  loading={statsLoading}
                />
              </div>
            </div>

            {/* Main grid */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">

              {/* Left: Courses + Live sessions */}
              <div className="lg:col-span-2 space-y-8">

                {/* Enrolled Courses */}
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
                      <BookOpen className="h-5 w-5 text-primary" />
                      {t("student.nav.myCourses")}
                    </h3>
                    <Link href="/dashboard/student">
                      <Button variant="ghost" size="sm" className="text-xs text-muted-foreground gap-1">
                        {t("common.viewAll")} <ChevronRight className="h-3 w-3" />
                      </Button>
                    </Link>
                  </div>

                  {coursesLoading ? (
                    <div className="grid gap-4 sm:grid-cols-2">
                      {[1, 2].map((i) => <Skeleton key={i} className="h-36 w-full rounded-xl" />)}
                    </div>
                  ) : courses.length > 0 ? (
                    <div className="grid gap-4 sm:grid-cols-2">
                      {courses.map((course) => {
                        const activeRoom = activeSessions[course.id];
                        const classDisplay = course.isLive ? liveClassLabel(course.classDate, course.classEndTime) : null;

                        return (
                          <Card
                            key={course.id}
                            className="hover:border-primary/50 transition-colors flex flex-col"
                          >
                            <CardHeader className="pb-2">
                              <div className="flex items-start justify-between gap-2">
                                <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                                  <BookOpen className="h-4 w-4 text-primary" />
                                </div>
                                <div className="flex gap-1.5">
                                  {course.isLive && (
                                    <Badge className="text-xs gap-1 bg-destructive hover:bg-destructive/90">
                                      <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                                      {t("student.overview.live")}
                                    </Badge>
                                  )}
                                </div>
                              </div>
                              <CardTitle className="text-sm font-semibold line-clamp-2 mt-2">
                                {course.title}
                              </CardTitle>
                              {course.code && (
                                <CardDescription className="text-xs">{course.code}</CardDescription>
                              )}
                            </CardHeader>
                            <CardContent className="pt-0 space-y-2">
                              {(course.teacherName || course.teacher_name) && (
                                <p className="text-xs text-muted-foreground">
                                  {course.teacherName || course.teacher_name}
                                </p>
                              )}
                              {classDisplay && (
                                <p className="text-xs text-muted-foreground flex items-center gap-1">
                                  <Clock className="h-3 w-3" />
                                  {classDisplay}
                                </p>
                              )}
                              <MyCourseProgressBar courseId={course.id} />
                              <div className="flex items-center gap-2 pt-1">
                                {activeRoom ? (
                                  <Button
                                    size="sm"
                                    className="h-7 text-xs gap-1 bg-success hover:bg-success/90"
                                    onClick={() => {
                                      window.open(
                                        `https://meet.jit.si/${activeRoom}`,
                                        "_blank",
                                        "noopener,noreferrer"
                                      );
                                      void reportLiveSessionJoin(liveSessionIds.current[course.id]);
                                    }}
                                  >
                                    <Video className="h-3 w-3" />
                                    {t("student.overview.joinNow")}
                                  </Button>
                                ) : null}
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 text-xs text-primary hover:bg-primary/10 gap-1 ml-auto"
                                  asChild
                                >
                                  <Link href={`/dashboard/student/courses/${course.id}`}>
                                    {t("common.open")} <ChevronRight className="h-3 w-3" />
                                  </Link>
                                </Button>
                              </div>
                            </CardContent>
                          </Card>
                        );
                      })}
                    </div>
                  ) : (
                    <Card className="bg-muted/30 border-dashed">
                      <CardContent className="flex flex-col items-center justify-center p-10 text-center">
                        <Star className="h-10 w-10 text-muted-foreground mb-3 opacity-40" />
                        <h3 className="text-base font-medium mb-1">{t("student.overview.noCourses")}</h3>
                        <p className="text-sm text-muted-foreground">
                          {t("student.overview.noCoursesHint")}
                        </p>
                      </CardContent>
                    </Card>
                  )}
                </div>

                {/* Live-class self check-in (POST /attendance/checkin only
                    accepts a course that is live with class_date = today).
                    The AttendanceCheckin card existed but was never mounted,
                    so students had no way to check in. */}
                <AttendanceCheckin
                  courses={[
                    ...upcomingLive
                      .filter((c) => {
                        try { return !!c.classDate && isToday(parseISO(c.classDate)); } catch { return false; }
                      })
                      .map((c) => ({ id: c.id, name: c.title, class_date: c.classDate as string })),
                    // Weekly-schedule days and sessions the teacher started today.
                    ...meetingToday
                      .filter((m) => !upcomingLive.some((c) => c.id === m.id && !!c.classDate && (() => { try { return isToday(parseISO(c.classDate as string)); } catch { return false; } })()))
                      .map((m) => ({ id: m.id, name: m.title ?? "", class_date: m.startsAt ?? m.today, checked_in_at: m.checkedInAt, status: m.status })),
                  ]}
                />

                {/* Upcoming Live Classes */}
                {upcomingLive.length > 0 && (
                  <div className="space-y-4">
                    <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
                      <Video className="h-5 w-5 text-primary" />
                      {t("student.overview.upcomingLive")}
                    </h3>
                    <div className="space-y-3">
                      {upcomingLive.map((course) => {
                        const activeRoom = activeSessions[course.id];
                        const classDisplay = liveClassLabel(course.classDate, course.classEndTime);
                        return (
                          <Card
                            key={course.id}
                            className="border-success/30 bg-success/10"
                          >
                            <CardContent className="p-4">
                              <div className="flex items-center gap-3">
                                <div className="h-10 w-10 rounded-full bg-success/10 flex items-center justify-center shrink-0">
                                  <Video className="h-5 w-5 text-success" />
                                </div>
                                <div className="flex-1 min-w-0">
                                  <p className="font-semibold text-sm text-foreground truncate">
                                    {course.title}
                                  </p>
                                  {classDisplay && (
                                    <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                                      <Clock className="h-3 w-3" />
                                      {classDisplay}
                                    </p>
                                  )}
                                </div>
                                {activeRoom ? (
                                  <Button
                                    size="sm"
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
                                    <Video className="h-3.5 w-3.5" />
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
                  </div>
                )}
              </div>

              {/* Right: Recent Grades + Quick Links */}
              <div className="space-y-8">

                <AnnouncementsPanel title={t("student.overview.announcements")} limit={5} />

                {/* Recent Grades */}
                <div className="space-y-4">
                  <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
                    <Star className="h-5 w-5 text-primary" />
                    {t("student.overview.recentGrades")}
                  </h3>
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
                            const max = g.maxScore || g.max_score || 100;
                            const pct = max > 0 ? Math.round((score / max) * 100) : 0;
                            const gradedAt = g.gradedAt || g.graded_at;
                            return (
                              <div key={g.id} className="p-3 flex items-center gap-3">
                                <div className="flex-1 min-w-0">
                                  <p className="text-sm font-medium text-foreground truncate">{title}</p>
                                  {(g.courseTitle || g.course_title) && (
                                    <p className="text-xs text-muted-foreground truncate">
                                      {g.courseTitle || g.course_title}
                                    </p>
                                  )}
                                  {gradedAt && (
                                    <p className="text-xs text-muted-foreground/60">
                                      {formatDate(gradedAt)}
                                    </p>
                                  )}
                                </div>
                                <div className="text-right shrink-0">
                                  <p className={`text-sm font-bold ${gradeColor(pct)}`}>
                                    {score}/{max}
                                  </p>
                                  <p className={`text-xs ${gradeColor(pct)}`}>{pct}%</p>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="p-8 text-center">
                          <Star className="h-8 w-8 text-muted-foreground/40 mx-auto mb-2" />
                          <p className="text-sm text-muted-foreground">{t("student.overview.noGrades")}</p>
                        </div>
                      )}
                    </CardContent>
                    {grades.length > 0 && (
                      <div className="px-3 pb-3">
                        <Link href="/dashboard/student/transcript">
                          <Button variant="ghost" size="sm" className="w-full text-xs text-muted-foreground gap-1">
                            {t("student.overview.viewTranscript")} <ChevronRight className="h-3 w-3" />
                          </Button>
                        </Link>
                      </div>
                    )}
                  </Card>
                </div>

                {/* Quick Links */}
                <div className="space-y-3">
                  <h3 className="text-base font-semibold text-foreground">{t("student.overview.quickLinks")}</h3>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { label: t("student.nav.assignments"), href: "/dashboard/student/assignments", icon: ClipboardList },
                      { label: t("student.nav.quizzes"), href: "/dashboard/student/quizzes", icon: HelpCircle },
                      { label: t("student.nav.transcript"), href: "/dashboard/student/transcript", icon: FileText },
                      { label: t("student.nav.forum"), href: "/forum", icon: MessageSquare },
                    ].map(({ label, href, icon: Icon }) => (
                      <Button
                        key={href}
                        variant="outline"
                        className="h-auto py-3 flex flex-col items-center gap-1.5 text-xs font-medium"
                        asChild
                      >
                        <Link href={href}>
                          <Icon className="h-4 w-4 text-primary" />
                          {label}
                        </Link>
                      </Button>
                    ))}
                  </div>
                </div>

              </div>
            </div>

          </div>
        </main>
      </div>

      <FloatingDock bottomNav={false} />
      <StickyNotesLayer />
      <HelpButton onClick={() => setHelpOpen(true)} />
      {helpOpen && (
        <HelpCenter
          role={user?.role as "student" | "staff"}
          onClose={() => setHelpOpen(false)}
          onStartTour={launchTour}
        />
      )}
      {showTour && <TourOverlay role={user?.role as "student" | "staff"} onClose={closeTour} />}
    </div>
  );
}
