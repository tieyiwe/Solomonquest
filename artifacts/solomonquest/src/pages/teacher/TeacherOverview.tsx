import { LoadFailed } from "@/components/common/States";
import { useState, useEffect, useRef } from "react";
import { useMyFeatures, withFeatures } from "@/lib/roleFeatures";
import { TeacherBottomNav } from "@/components/layout/TeacherLayout";
import { APP_BAR_CLASS } from "@/components/layout/MobileAppBar";
import { GlobalSearch } from "@/components/search/GlobalSearch";
import { SidebarSchoolBrand } from "@/components/brand/SchoolLogo";
import { SchoolSwitcher } from "@/components/schools/SchoolSwitcher";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { NotificationBell } from "@/components/NotificationBell";
import { ProfileMenu } from "@/components/layout/ProfileMenu";
import { FloatingDock, HeaderDock } from "@/components/layout/FloatingDock";
import { StickyNotesLayer } from "@/components/notes/StickyNotesLayer";
import { HelpCenter } from "@/components/lazyOverlays";
import { TourOverlay, useTour } from "@/components/lazyOverlays";
import {
  LayoutDashboard,
  BookOpen,
  ClipboardList,
  Star,
  HelpCircle,
  FolderOpen,
  MessageSquare,
  MessageCircle,
  LogOut,
  Menu,
  X,
  ChevronRight,
  Users,
  Video,
  Calendar,
  Clock,
  CheckCircle2,
  ArrowRight,
  Loader2,
  BookOpenCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { navIconActive, navIconIdle, navItemClass } from "@/components/layout/navStyles";
import { t } from "@/i18n";
import { TakeAttendanceCard } from "@/components/attendance/TakeAttendanceCard";
import { formatDate as fmtDate, formatDateTime } from "@/i18n/format";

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
    throw new Error((err as any).message ?? t("course.errors.requestFailed", { status: String(res.status) }));
  }
  return res.json() as Promise<T>;
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface TeacherStats {
  totalCourses?: number;
  totalStudents?: number;
  pendingGrading?: number | null;
  dueThisWeek?: number;
}

interface Course {
  id: string;
  title: string;
  code?: string;
  term?: string;
  isPublished?: boolean;
  is_published?: boolean;
  is_live?: boolean;
  studentCount?: number;
  student_count?: number;
  next_class_date?: string;
  nextClassDate?: string;
}

interface Submission {
  id: string;
  student_name?: string;
  studentName?: string;
  assignment_title?: string;
  assignmentTitle?: string;
  submitted_at?: string;
  submittedAt?: string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────


function formatDate(raw?: string | null) {
  if (!raw) return null;
  return formatDateTime(raw) || raw;
}

// ─── Sidebar ─────────────────────────────────────────────────────────────────

const NAV_LINKS = [
  { href: "/dashboard/teacher", label: "dashboard", icon: LayoutDashboard, exact: true },
  { href: "/dashboard/teacher", label: "myCourses", icon: BookOpen, exact: true },
  { href: "/dashboard/teacher/assignments", label: "assignments", icon: ClipboardList },
  { href: "/dashboard/teacher/gradebook", label: "gradebook", icon: Star },
  { href: "/dashboard/teacher/quizzes", label: "quizzes", icon: HelpCircle },
  { href: "/dashboard/teacher/resources", label: "resources", icon: FolderOpen },
  { href: "/forum", label: "forum", icon: MessageSquare },
  { href: "/chat", label: "chat", icon: MessageCircle },
  { href: "/messages", label: "messages", icon: MessageSquare },
  { href: "/sops", label: "sops", icon: BookOpenCheck },
];

function Sidebar({ onClose, onOpenHelp }: { onClose?: () => void; onOpenHelp: () => void }) {
  const [location] = useLocation();
  const { signOut } = useAuth();

  return (
    <div className="flex flex-col h-full bg-sidebar text-sidebar-foreground">
      {/* Logo */}
      <div className="px-4 h-16 border-b border-sidebar-border flex items-center justify-between shrink-0">
        <Link href="/dashboard/teacher">
          <SidebarSchoolBrand subtitle={t("teacher.nav.portal")} />
        </Link>
        {onClose && (
          <button onClick={onClose} aria-label={t("teacher.nav.closeNavigation")} className="p-1.5 rounded-md text-sidebar-foreground/70 hover:text-sidebar-accent-foreground hover:bg-sidebar-accent/60 md:hidden">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Nav */}
      <nav aria-label={t("teacher.nav.mainNavigation")} className="flex-1 overflow-y-auto py-3 px-3 space-y-0.5">
        {withFeatures(NAV_LINKS).map(({ href, label, icon: Icon, exact }, idx) => {
          const active = exact ? location === href : location.startsWith(href);
          // Deduplicate My Courses / Dashboard — show Dashboard as first active match only
          return (
            <Link key={`${href}-${idx}`} href={href}>
              <button
                onClick={onClose}
                aria-current={active ? "page" : undefined}
                className={navItemClass(active)}
              >
                <Icon className={active ? navIconActive : navIconIdle} aria-hidden="true" />
                <span className="flex-1 text-left">{t(`teacher.nav.${label}`)}</span>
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
          {t("teacher.nav.helpCenter")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start text-sidebar-foreground/70 hover:text-destructive hover:bg-destructive/15"
          onClick={signOut}
        >
          <LogOut className="mr-2 h-3.5 w-3.5" />
          {t("teacher.nav.signOut")}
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
}: {
  title: string;
  value: number | null | undefined;
  icon: React.ElementType;
  color: string;
  bg: string;
  loading: boolean;
}) {
  return (
    <Card className="border shadow-sm">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2 pt-4 px-4">
        <CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle>
        <div className={`h-9 w-9 rounded-lg ${bg} flex items-center justify-center`}>
          <Icon className={`h-4 w-4 ${color}`} />
        </div>
      </CardHeader>
      <CardContent className="px-4 pb-4">
        {loading ? (
          <Skeleton className="h-8 w-16" />
        ) : (
          <div className="text-3xl font-bold text-foreground">{value === null ? "—" : value ?? 0}</div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function TeacherOverview() {
  const { user } = useAuth();
  const [helpOpen, setHelpOpen] = useState(false);
  const { showTour, launchTour, closeTour } = useTour("teacher");

  const [stats, setStats] = useState<TeacherStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);

  const [courses, setCourses] = useState<Course[]>([]);
  const [coursesLoading, setCoursesLoading] = useState(true);

  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [submissionsLoading, setSubmissionsLoading] = useState(true);

  const [startingSession, setStartingSession] = useState<string | null>(null);
  // Reads that failed: the page said "No courses assigned" and 0 students.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Role Permissions: grading list (GET /submissions) is part of "Grades".
  const features = useMyFeatures();
  const gradesOnRef = useRef(features.grades);
  gradesOnRef.current = features.grades;
  useEffect(() => {
    setFailed(false);
    setStatsLoading(true);
    setCoursesLoading(true);
    setSubmissionsLoading(true);
    apiFetch<TeacherStats>("/api/dashboard/teacher/stats")
      .then(setStats)
      .catch(() => setFailed(true))
      .finally(() => setStatsLoading(false));

    // There is no /api/submissions/pending route; GET /api/submissions is
    // scoped per course (course_id is required), so gather the ungraded
    // submissions across this teacher's courses.
    apiFetch<Course[]>("/api/courses/my")
      .then(async (myCourses) => {
        const list = Array.isArray(myCourses) ? myCourses : [];
        setCourses(list);
        setCoursesLoading(false);
        // One request for all courses, only the 5 newest ungraded rows
        // (this used to download every submission of every course).
        const recent = list.length && gradesOnRef.current
          ? await apiFetch<{ submissions?: (Submission & { grade?: number | null })[] }>(
              `/api/submissions?course_ids=${encodeURIComponent(list.map((c) => c.id).join(","))}&ungraded=1&limit=5`
            )
              .then((d) => d.submissions ?? [])
              .catch(() => { setFailed(true); return []; })
          : [];
        const pending = recent
          .filter((s) => s.grade == null)
          .sort((a, b) => String(b.submitted_at ?? "").localeCompare(String(a.submitted_at ?? "")));
        setSubmissions(pending.slice(0, 5));
      })
      .catch(() => setFailed(true))
      .finally(() => {
        setCoursesLoading(false);
        setSubmissionsLoading(false);
      });
  }, [attempt]);

  const firstName = (user as any)?.firstName || (user as any)?.first_name || t("common.roles.teacher");

  async function startLiveClass(courseId: string) {
    setStartingSession(courseId);
    try {
      const data = await apiFetch<{ room_name?: string; jitsi_room?: string; room?: string }>("/api/video/sessions", {
        method: "POST",
        body: JSON.stringify({ course_id: courseId }),
      });
      const room = data.room_name || data.jitsi_room || data.room;
      if (room) {
        window.open(`https://meet.jit.si/${room}`, "_blank", "noopener,noreferrer");
      } else {
        toast.error(t("teacher.overview.noRoom"));
      }
    } catch (err: any) {
      toast.error(err.message || t("teacher.overview.startFailed"));
    } finally {
      setStartingSession(null);
    }
  }

  return (
    <div className="min-h-screen bg-muted/50 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex w-60 shrink-0 flex-col h-screen sticky top-0">
        <Sidebar onOpenHelp={() => setHelpOpen(true)} />
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className={`${APP_BAR_CLASS} h-[calc(3.5rem+env(safe-area-inset-top,0px))] md:h-16 pl-4 md:px-6 gap-1.5 md:gap-3`}>
          <div className="md:hidden flex min-w-0 flex-1 items-center" data-testid="app-bar-title">
            <SchoolSwitcher variant="phone" />
          </div>
          <div className="hidden md:flex min-w-0 flex-1 items-center gap-4">
            <SchoolSwitcher />
            <span aria-hidden="true" className="h-6 w-px bg-border" />
            <h1 className="truncate text-base font-semibold text-foreground">{t("teacher.overview.title")}</h1>
          </div>
          <div className="hidden sm:flex items-center gap-2 text-xs text-muted-foreground bg-muted px-3 py-1.5 rounded-full">
            <Calendar className="h-3.5 w-3.5" />
            {fmtDate(new Date())}
          </div>
          <HeaderDock />
          <GlobalSearch />
          <NotificationBell />
          <ProfileMenu />
        </header>

        {/* Page Body */}
        <main className="flex-1 overflow-y-auto">
          <div className="max-w-7xl mx-auto p-4 md:p-6 lg:p-8 space-y-8 sq-wrap-buttons has-bottom-nav md:pb-8 sq-dock-pad">

            {/* Welcome */}
            <div>
              <h1 className="sr-only md:hidden">{t("teacher.overview.title")}</h1>
              <h2 className="text-2xl font-bold tracking-tight text-foreground">
                {t("teacher.overview.welcome", { name: firstName })}
              </h2>
              <p className="text-muted-foreground mt-0.5">
                {t("teacher.overview.subtitle")}
              </p>
            </div>

            {/* Session day: take attendance */}
            {features.attendance && <TakeAttendanceCard showEmpty />}

            {/* Stats */}
            <div className={`grid grid-cols-2 gap-4 ${features.assignments ? "lg:grid-cols-4" : ""}`}>
              <StatCard
                title={t("teacher.nav.myCourses")}
                value={stats?.totalCourses}
                icon={BookOpen}
                color="text-primary"
                bg="bg-primary/10"
                loading={statsLoading}
              />
              <StatCard
                title={t("teacher.overview.totalStudents")}
                value={stats?.totalStudents}
                icon={Users}
                color="text-primary"
                bg="bg-primary/10"
                loading={statsLoading}
              />
              {/* Assignment tiles go with the Assignments switch (the API answers 0 when it is off). */}
              {features.assignments && <StatCard
                title={t("teacher.overview.pendingGrading")}
                value={stats?.pendingGrading}
                icon={ClipboardList}
                color="text-warning"
                bg="bg-warning/10"
                loading={statsLoading}
              />}
              {features.assignments && <StatCard
                title={t("teacher.overview.dueThisWeek")}
                value={stats?.dueThisWeek}
                icon={Calendar}
                color="text-success"
                bg="bg-success/10"
                loading={statsLoading}
              />}
            </div>

            {failed && <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />}

            {/* Two-column layout */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">

              {/* Left: Course cards */}
              <div className="lg:col-span-2 space-y-6">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-semibold text-foreground">{t("teacher.nav.myCourses")}</h3>
                  {features.assignments && (
                    <Link href="/dashboard/teacher/assignments">
                      <Button variant="ghost" size="sm" className="text-xs text-muted-foreground gap-1">
                        {t("teacher.overview.viewAssignments")} <ArrowRight className="h-3 w-3" />
                      </Button>
                    </Link>
                  )}
                </div>

                {coursesLoading ? (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-40 w-full rounded-xl" />)}
                  </div>
                ) : courses.length > 0 ? (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    {courses.map((course) => {
                      const isLive = course.is_live;
                      const studentCount = course.studentCount ?? course.student_count ?? 0;
                      const nextClass = course.nextClassDate || course.next_class_date;
                      const isStarting = startingSession === course.id;

                      return (
                        <Card
                          key={course.id}
                          className="hover:border-primary/50 transition-all hover:shadow-sm flex flex-col"
                        >
                          <CardHeader className="pb-3">
                            <div className="flex items-start justify-between gap-2">
                              <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                                <BookOpen className="h-4 w-4 text-primary" />
                              </div>
                              <div className="flex gap-1.5">
                                {isLive && (
                                  <Badge className="bg-destructive hover:bg-destructive/90 text-xs gap-1">
                                    <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                                    {t("teacher.overview.live")}
                                  </Badge>
                                )}
                                <Badge
                                  variant={
                                    course.isPublished || course.is_published ? "default" : "secondary"
                                  }
                                  className="text-xs"
                                >
                                  {course.isPublished || course.is_published ? t("course.modules.published") : t("course.modules.draft")}
                                </Badge>
                              </div>
                            </div>
                            <CardTitle className="text-sm font-semibold line-clamp-2 mt-2">
                              {course.title}
                            </CardTitle>
                            {course.code && (
                              <CardDescription className="text-xs">{course.code}</CardDescription>
                            )}
                          </CardHeader>
                          <CardContent className="pt-0 mt-auto space-y-3">
                            <div className="flex items-center gap-1 text-xs text-muted-foreground">
                              <Users className="h-3 w-3" />
                              {t("teacher.overview.studentsEnrolled", { count: studentCount })}
                            </div>
                            {nextClass && (
                              <div className="flex items-center gap-1 text-xs text-muted-foreground">
                                <Clock className="h-3 w-3" />
                                {t("teacher.overview.nextClass", { date: formatDate(nextClass) })}
                              </div>
                            )}
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t">
                              <Button
                                size="sm"
                                className="h-7 text-xs gap-1 bg-success hover:bg-success/90"
                                onClick={() => startLiveClass(course.id)}
                                disabled={isStarting}
                              >
                                {isStarting ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Video className="h-3 w-3" />
                                )}
                                {t("teacher.overview.startLive")}
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 text-xs text-primary hover:bg-primary/10 gap-1"
                                asChild
                              >
                                <Link href={`/dashboard/teacher/courses/${course.id}`}>
                                  {t("teacher.overview.manage")} <ArrowRight className="h-3 w-3" />
                                </Link>
                              </Button>
                            </div>
                          </CardContent>
                        </Card>
                      );
                    })}
                  </div>
                ) : failed ? null : (
                  <Card className="bg-muted/30 border-dashed">
                    <CardContent className="flex flex-col items-center justify-center p-12 text-center">
                      <BookOpen className="h-10 w-10 text-muted-foreground mb-3 opacity-40" />
                      <h3 className="text-base font-medium mb-1">{t("teacher.overview.noCourses")}</h3>
                      <p className="text-sm text-muted-foreground">
                        {t("teacher.overview.noCoursesBody")}
                      </p>
                    </CardContent>
                  </Card>
                )}
              </div>

              {/* Right: Recent submissions (part of "Grades") */}
              {features.grades && <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-x-2">
                  <h3 className="text-lg font-semibold text-foreground">{t("teacher.analytics.recentSubmissions")}</h3>
                  <Link href="/dashboard/teacher/gradebook">
                    <Button variant="ghost" size="sm" className="text-xs text-muted-foreground gap-1">
                      {t("teacher.nav.gradebook")} <ArrowRight className="h-3 w-3" />
                    </Button>
                  </Link>
                </div>

                <Card>
                  <CardContent className="p-0">
                    {submissionsLoading ? (
                      <div className="p-4 space-y-3">
                        {[1, 2, 3].map((i) => <Skeleton key={i} className="h-14 w-full" />)}
                      </div>
                    ) : submissions.length > 0 ? (
                      <div className="divide-y">
                        {submissions.map((sub) => {
                          const studentName = sub.studentName || sub.student_name || t("teacher.overview.unknownStudent");
                          const assignmentTitle = sub.assignmentTitle || sub.assignment_title || t("course.modules.itemType.assignment");
                          const submittedAt = sub.submittedAt || sub.submitted_at;
                          return (
                            <div key={sub.id} className="p-3 flex items-start gap-3 hover:bg-muted/50 transition-colors">
                              <div className="h-7 w-7 rounded-full bg-warning/10 flex items-center justify-center shrink-0 mt-0.5">
                                <Clock className="h-3.5 w-3.5 text-warning" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium text-foreground truncate">{studentName}</p>
                                <p className="text-xs text-muted-foreground truncate">{assignmentTitle}</p>
                                {submittedAt && (
                                  <p className="text-xs text-muted-foreground/60 mt-0.5">
                                    {formatDate(submittedAt)}
                                  </p>
                                )}
                              </div>
                              <Link href="/dashboard/teacher/gradebook">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-xs shrink-0"
                                >
                                  {t("teacher.overview.grade")}
                                </Button>
                              </Link>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="p-8 text-center">
                        <CheckCircle2 className="h-8 w-8 mx-auto text-success mb-2" />
                        <p className="text-sm text-muted-foreground">{t("teacher.overview.allCaughtUp")}</p>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>}
            </div>

          </div>
        </main>
      </div>

      <FloatingDock />
      <TeacherBottomNav />
      <StickyNotesLayer />

      {helpOpen && (
        <HelpCenter role="teacher" onClose={() => setHelpOpen(false)} onStartTour={launchTour} />
      )}
      {/* This page has its own shell instead of TeacherLayout, so the
          first-login tour (and Help Center's "Start tour") never ran on the
          page teachers land on. */}
      {showTour && <TourOverlay role="teacher" onClose={closeTour} />}
    </div>
  );
}
