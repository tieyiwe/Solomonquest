import { LoadFailed } from "@/components/common/States";
import { downloadCsv } from "@/lib/csv";
import { useState, useEffect } from "react";
import { SidebarSchoolBrand } from "@/components/brand/SchoolLogo";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { toast } from "sonner";
import {
  LayoutDashboard,
  Users,
  BookOpen,
  FileText,
  FolderOpen,
  MessageSquare,
  MessageCircle,
  ArrowLeft,
  BarChart2,
  Settings,
  LogOut,
  Menu,
  X,
  ChevronRight,
  GraduationCap,
  ClipboardList,
  TrendingUp,
  Activity,
  Download,
  Trophy,
  MessagesSquare,
  Reply,
  ClipboardCheck,
  Upload,
  LogIn,
  ArrowUpDown,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { navIconActive, navIconIdle, navItemClass } from "@/components/layout/navStyles";
import { t } from "@/i18n";
import { formatDate, formatDateTime } from "@/i18n/format";
import { isEnglish, roleText } from "./i18nHelpers";
import { BackLink } from "@/components/layout/BackLink";
import { AdminLayout } from "@/components/layout/AdminLayout";

// ─── apiFetch ─────────────────────────────────────────────────────────────────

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
    throw new Error((err as any).message ?? t("admin.analytics.requestFailed", { status: res.status }));
  }
  return res.json() as Promise<T>;
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface EnrollmentPoint { month: string; count: number }
interface ApplicationFunnel { submitted: number; under_review: number; approved: number; rejected: number }
interface TopCourse { course_id: string; name: string; enrolled_count: number; avg_grade: number | null }
interface StudentActivity { active_this_week: number; avg_assignments_submitted: number }
interface TeacherPerformance { teacher_id: string; name: string; courses: number; avg_student_grade: number | null }
interface AdminAnalyticsData {
  enrollments_over_time: EnrollmentPoint[];
  application_funnel: ApplicationFunnel;
  top_courses: TopCourse[];
  student_activity: StudentActivity;
  teacher_performance: TeacherPerformance[];
}
interface TeacherActivity {
  teacherId: string;
  name: string;
  avatarUrl: string | null;
  lastOnlineAt: string | null;
  lastLoginAt: string | null;
  forumPosts: number;
  forumReplies: number;
  quizzesCreated: number;
  resourcesUploaded: number;
  chatMessages: number;
  loginCount: number;
  activityScore: number;
  rank: number;
}
interface DashboardStats {
  /** null: not shown to a helper before it was allowed. */
  totalStudents?: number | null;
  totalTeachers?: number | null;
  totalCourses?: number;
  pendingApplications?: number | null;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getInitials(first?: string | null, last?: string | null) {
  return `${first?.[0] ?? ""}${last?.[0] ?? ""}`.toUpperCase() || "U";
}

// ─── Stat Card ────────────────────────────────────────────────────────────────

function StatCard({
  title,
  value,
  icon: Icon,
  color,
  loading,
}: {
  title: string;
  value: number | null | undefined;
  icon: React.ElementType;
  color: string;
  loading: boolean;
}) {
  return (
    <Card className="border shadow-sm">
      <CardContent className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex-1">
            <p className="text-sm font-medium text-muted-foreground">{title}</p>
            {loading ? (
              <Skeleton className="h-9 w-20 mt-1" />
            ) : (
              <p className="text-3xl font-bold tracking-tight mt-1 text-foreground">{value === null ? "—" : value ?? 0}</p>
            )}
          </div>
          <div className={`p-3 rounded-xl ${color} shrink-0`}>
            <Icon className="h-5 w-5" aria-hidden="true" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Bar Chart (CSS only) ─────────────────────────────────────────────────────

function EnrollmentsChart({ data, loading }: { data: EnrollmentPoint[]; loading: boolean }) {
  if (loading) {
    return (
      <div className="flex items-end gap-2 h-40">
        {Array.from({ length: 12 }).map((_, i) => (
          <Skeleton key={i} className="flex-1 rounded" style={{ height: `${Math.random() * 60 + 20}%` }} />
        ))}
      </div>
    );
  }

  const max = Math.max(...data.map((d) => d.count), 1);

  return (
    <div className="space-y-2">
      <div className="flex items-end gap-1.5 h-40">
        {data.map((d) => {
          const pct = Math.round((d.count / max) * 100);
          return (
            <div key={d.month} className="min-w-0 flex-1 flex flex-col items-center gap-1 group relative">
              <div
                className="w-full bg-primary/80 hover:bg-primary rounded-t transition-all cursor-default"
                style={{ height: `${Math.max(pct, 2)}%` }}
                title={t("admin.analytics.enrollmentsTitle", { month: d.month, count: d.count })}
              />
              {/* Tooltip */}
              <span className="absolute -top-7 left-1/2 -translate-x-1/2 hidden group-hover:block bg-foreground text-background text-[11px] px-1.5 py-0.5 rounded whitespace-nowrap z-10">
                {d.count}
              </span>
            </div>
          );
        })}
      </div>
      <div className="flex gap-1.5">
        {/* On a small phone every other month: twelve don't fit side by side in large text. */}
        {data.map((d) => (
          <div key={d.month} className="flex min-w-0 flex-1 justify-center text-[11px] max-[400px]:odd:invisible text-muted-foreground">
            {d.month.slice(5)}
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Application Funnel ───────────────────────────────────────────────────────

function FunnelBar({ label, value, total, color }: { label: string; value: number; total: number; color: string }) {
  const pct = total > 0 ? Math.round((value / total) * 100) : 0;
  return (
    <div className="space-y-1">
      <div className="flex justify-between gap-2 text-sm">
        <span className="min-w-0 break-words text-muted-foreground capitalize">{label.replace("_", " ")}</span>
        <span className="font-semibold text-foreground">{value}</span>
      </div>
      <div className="h-2.5 bg-muted rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all ${color}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="text-[11px] text-muted-foreground text-right">{t("admin.analytics.ofTotal", { pct })}</p>
    </div>
  );
}

// ─── Export helpers ───────────────────────────────────────────────────────────

function exportCSV(rows: Record<string, unknown>[], filename: string) {
  if (!rows.length) return;
  const headers = Object.keys(rows[0]);
  // downloadCsv neutralises spreadsheet formulas (=, +, -, @) in names.
  downloadCsv(filename, [headers, ...rows.map((r) => headers.map((h) => r[h] ?? ""))]);
}

function exportJSON(data: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function AdminAnalytics() {
  const { user } = useAuth();

  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);

  const [analytics, setAnalytics] = useState<AdminAnalyticsData | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(true);

  // Figures that couldn't be read are not zeros or "no data", on screen or in the export.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setFailed(false);
    setStatsLoading(true);
    setAnalyticsLoading(true);
    apiFetch<DashboardStats>("/api/dashboard/admin/stats")
      .then(setStats)
      .catch(() => { setFailed(true); toast.error(t("admin.analytics.statsFailed")); })
      .finally(() => setStatsLoading(false));

    apiFetch<AdminAnalyticsData>("/api/analytics/admin")
      .then(setAnalytics)
      .catch(() => { setFailed(true); toast.error(t("admin.analytics.analyticsFailed")); })
      .finally(() => setAnalyticsLoading(false));
  }, [attempt]);

  const funnel = analytics?.application_funnel;
  const funnelTotal = funnel
    ? funnel.submitted + funnel.under_review + funnel.approved + funnel.rejected
    : 0;

  return (
    <AdminLayout>
      <BackLink href="/dashboard/admin" label={t("admin.analytics.backToDashboard")} />
      <div className="space-y-8">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
              <div className="min-w-0">
                <h1>{t("admin.analytics.schoolAnalytics")}</h1>
                <p className="text-muted-foreground">{t("admin.analytics.subtitle")}</p>
              </div>
              <div className="shrink-0">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="gap-2" disabled={!stats || !analytics}>
              <Download className="h-4 w-4" />
              {t("admin.analytics.export")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => {
              const metric = t("admin.analytics.csvMetric");
              const value = t("admin.analytics.csvValue");
              const rows = [
                { [metric]: t("admin.analytics.totalStudents"), [value]: stats?.totalStudents ?? 0 },
                { [metric]: t("admin.analytics.totalTeachers"), [value]: stats?.totalTeachers ?? 0 },
                { [metric]: t("admin.analytics.activeCourses"), [value]: stats?.totalCourses ?? 0 },
                { [metric]: t("admin.analytics.pendingApplications"), [value]: stats?.pendingApplications ?? 0 },
                { [metric]: t("admin.analytics.applicationsSubmitted"), [value]: analytics?.application_funnel?.submitted ?? 0 },
                { [metric]: t("admin.analytics.applicationsApproved"), [value]: analytics?.application_funnel?.approved ?? 0 },
                { [metric]: t("admin.analytics.applicationsRejected"), [value]: analytics?.application_funnel?.rejected ?? 0 },
              ];
              exportCSV(rows, t("admin.analytics.summaryCsv"));
            }}>
              {t("admin.analytics.summary")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => {
              const rows = (analytics?.enrollments_over_time ?? []).map((d: any) => ({
                [t("admin.analytics.csvMonth")]: d.month, [t("admin.analytics.csvEnrollments")]: d.count
              }));
              exportCSV(rows, t("admin.analytics.trendCsv"));
            }}>
              {t("admin.analytics.trend")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => {
              exportJSON({ stats, analytics }, "analytics-full.json");
            }}>
              {t("admin.analytics.fullData")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
              </div>
            </div>


            {failed && <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />}

            {/* Stats Row */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <StatCard title={t("admin.analytics.totalStudents")} value={stats?.totalStudents} icon={GraduationCap} color="bg-success/10 text-success" loading={statsLoading} />
              <StatCard title={t("admin.analytics.totalTeachers")} value={stats?.totalTeachers} icon={Users} color="bg-primary/10 text-primary" loading={statsLoading} />
              <StatCard title={t("admin.analytics.activeCourses")} value={stats?.totalCourses} icon={BookOpen} color="bg-chart-5/10 text-chart-5" loading={statsLoading} />
              <StatCard title={t("admin.analytics.applications")} value={funnelTotal || stats?.pendingApplications} icon={ClipboardList} color="bg-warning/10 text-warning" loading={statsLoading || analyticsLoading} />
            </div>

            {/* Enrollments Chart + Application Funnel */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <Card className="shadow-sm">
                <CardHeader>
                  <CardTitle className="text-base font-semibold flex items-center gap-2">
                    <TrendingUp className="h-4 w-4 text-primary" />
                    {t("admin.analytics.enrollmentsOverTime")}
                  </CardTitle>
                  <CardDescription>{t("admin.analytics.enrollmentsDesc")}</CardDescription>
                </CardHeader>
                <CardContent>
                  <EnrollmentsChart
                    data={analytics?.enrollments_over_time ?? []}
                    loading={analyticsLoading}
                  />
                </CardContent>
              </Card>

              <Card className="shadow-sm">
                <CardHeader>
                  <CardTitle className="text-base font-semibold flex items-center gap-2">
                    <Activity className="h-4 w-4 text-primary" />
                    {t("admin.analytics.funnel")}
                  </CardTitle>
                  <CardDescription>{t("admin.analytics.funnelDesc")}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-5">
                  {analyticsLoading ? (
                    Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)
                  ) : funnel ? (
                    <>
                      <FunnelBar label={t("admin.analytics.submitted")} value={funnel.submitted} total={funnelTotal} color="bg-warning" />
                      <FunnelBar label={t("admin.analytics.underReview")} value={funnel.under_review} total={funnelTotal} color="bg-primary" />
                      <FunnelBar label={t("admin.analytics.approved")} value={funnel.approved} total={funnelTotal} color="bg-success" />
                      <FunnelBar label={t("admin.analytics.rejected")} value={funnel.rejected} total={funnelTotal} color="bg-destructive" />
                    </>
                  ) : (
                    <p className="text-sm text-muted-foreground text-center py-4">{(failed && !analytics ? "—" : t("admin.analytics.noApplicationData"))}</p>
                  )}
                </CardContent>
              </Card>
            </div>

            {/* Top Courses Table */}
            <Card className="shadow-sm">
              <CardHeader>
                <CardTitle className="text-base font-semibold">{t("admin.analytics.topCourses")}</CardTitle>
                <CardDescription>{t("admin.analytics.topCoursesDesc")}</CardDescription>
              </CardHeader>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b bg-muted/40">
                        {[t("admin.analytics.course"), t("admin.analytics.enrolled"), t("admin.analytics.avgGrade")].map((h) => (
                          <th key={h} className="text-left px-4 py-2.5 font-medium text-muted-foreground text-xs uppercase tracking-wide whitespace-nowrap">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {analyticsLoading ? (
                        Array.from({ length: 5 }).map((_, i) => (
                          <tr key={i} className="border-b">
                            {Array.from({ length: 3 }).map((_, j) => (
                              <td key={j} className="px-4 py-3"><Skeleton className="h-4 w-full max-w-[140px]" /></td>
                            ))}
                          </tr>
                        ))
                      ) : (analytics?.top_courses ?? []).length > 0 ? (
                        (analytics?.top_courses ?? []).map((c, idx) => (
                          <tr key={c.course_id} className="border-b last:border-0 hover:bg-muted/50 transition-colors">
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2">
                                <span className="text-xs text-muted-foreground font-mono w-5">{idx + 1}</span>
                                <span className="font-medium text-foreground">{c.name}</span>
                              </div>
                            </td>
                            <td className="px-4 py-3 text-muted-foreground">{c.enrolled_count}</td>
                            <td className="px-4 py-3">
                              {c.avg_grade !== null ? (
                                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                                  c.avg_grade >= 90 ? "bg-success/10 text-success" :
                                  c.avg_grade >= 70 ? "bg-warning/10 text-warning" :
                                  "bg-destructive/10 text-destructive"
                                }`}>
                                  {c.avg_grade}%
                                </span>
                              ) : (
                                <span className="text-muted-foreground/60">—</span>
                              )}
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={3} className="px-4 py-10 text-center text-muted-foreground text-sm">
                            {(failed && !analytics ? "—" : t("admin.analytics.noCourseData"))}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>

            {/* Student Activity + Teacher Performance */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Student Activity */}
              <Card className="shadow-sm">
                <CardHeader>
                  <CardTitle className="text-base font-semibold">{t("admin.analytics.studentActivity")}</CardTitle>
                  <CardDescription>{t("admin.analytics.studentActivityDesc")}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {analyticsLoading ? (
                    Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)
                  ) : analytics?.student_activity ? (
                    <>
                      <div className="flex items-center justify-between p-4 bg-success/10 rounded-xl border border-success/30">
                        <div>
                          <p className="text-sm font-medium text-success">{t("admin.analytics.activeThisWeek")}</p>
                          <p className="text-2xl font-bold text-success mt-0.5">
                            {analytics.student_activity.active_this_week}
                          </p>
                        </div>
                        <div className="h-10 w-10 rounded-full bg-success text-success-foreground flex items-center justify-center">
                          <Activity className="h-5 w-5" aria-hidden="true" />
                        </div>
                      </div>
                      <div className="flex items-center justify-between p-4 bg-primary/10 rounded-xl border border-primary/30">
                        <div>
                          <p className="text-sm font-medium text-primary">{t("admin.analytics.avgSubmitted")}</p>
                          <p className="text-2xl font-bold text-primary mt-0.5">
                            {analytics.student_activity.avg_assignments_submitted}
                          </p>
                        </div>
                        <div className="h-10 w-10 rounded-full bg-primary text-primary-foreground flex items-center justify-center">
                          <ClipboardList className="h-5 w-5" aria-hidden="true" />
                        </div>
                      </div>
                    </>
                  ) : (
                    <p className="text-sm text-muted-foreground text-center py-4">{(failed && !analytics ? "—" : t("admin.analytics.noActivityData"))}</p>
                  )}
                </CardContent>
              </Card>

              {/* Teacher Performance */}
              <Card className="shadow-sm">
                <CardHeader>
                  <CardTitle className="text-base font-semibold">{t("admin.analytics.teacherPerformance")}</CardTitle>
                  <CardDescription>{t("admin.analytics.teacherPerformanceDesc")}</CardDescription>
                </CardHeader>
                <CardContent className="p-0">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b bg-muted/40">
                          {[t("admin.analytics.teacher"), t("admin.analytics.courses"), t("admin.analytics.avgStudentGrade")].map((h) => (
                            <th key={h} className="text-left px-4 py-2.5 font-medium text-muted-foreground text-xs uppercase tracking-wide whitespace-nowrap">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {analyticsLoading ? (
                          Array.from({ length: 4 }).map((_, i) => (
                            <tr key={i} className="border-b">
                              {Array.from({ length: 3 }).map((_, j) => (
                                <td key={j} className="px-4 py-3"><Skeleton className="h-4 w-full max-w-[120px]" /></td>
                              ))}
                            </tr>
                          ))
                        ) : (analytics?.teacher_performance ?? []).length > 0 ? (
                          (analytics?.teacher_performance ?? []).map((tp) => (
                            <tr key={tp.teacher_id} className="border-b last:border-0 hover:bg-muted/50 transition-colors">
                              <td className="px-4 py-3 font-medium text-foreground">{tp.name}</td>
                              <td className="px-4 py-3 text-muted-foreground">{tp.courses}</td>
                              <td className="px-4 py-3">
                                {tp.avg_student_grade !== null ? (
                                  <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                                    tp.avg_student_grade >= 90 ? "bg-success/10 text-success" :
                                    tp.avg_student_grade >= 70 ? "bg-warning/10 text-warning" :
                                    "bg-destructive/10 text-destructive"
                                  }`}>
                                    {tp.avg_student_grade}%
                                  </span>
                                ) : (
                                  <span className="text-muted-foreground/60">—</span>
                                )}
                              </td>
                            </tr>
                          ))
                        ) : (
                          <tr>
                            <td colSpan={3} className="px-4 py-10 text-center text-muted-foreground text-sm">
                              {(failed && !analytics ? "—" : t("admin.analytics.noTeacherData"))}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* Teacher Activity Ranking */}
            <TeacherActivityRanking />

            {/* Activity Log */}
            <ActivityLog />

      </div>
    </AdminLayout>
  );
}

// ─── Teacher Activity Ranking ──────────────────────────────────────────────────

type ActivitySortKey = "activityScore" | "forumPosts" | "forumReplies" | "quizzesCreated" | "resourcesUploaded" | "chatMessages" | "loginCount";

// Labels are translation keys, translated at render.
const ACTIVITY_COLUMNS: { key: ActivitySortKey; label: string; icon: React.ElementType }[] = [
  { key: "forumPosts", label: "admin.analytics.colForumPosts", icon: MessagesSquare },
  { key: "forumReplies", label: "admin.analytics.colForumReplies", icon: Reply },
  { key: "quizzesCreated", label: "admin.analytics.colQuizzes", icon: ClipboardCheck },
  { key: "resourcesUploaded", label: "admin.analytics.colResources", icon: Upload },
  { key: "chatMessages", label: "admin.analytics.colChat", icon: MessageCircle },
  { key: "loginCount", label: "admin.analytics.colLogins", icon: LogIn },
];

function getInitialsFromName(name: string) {
  const parts = name.trim().split(/\s+/);
  return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase() || "T";
}

function timeAgo(iso: string | null): string {
  if (!iso) return t("admin.analytics.never");
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return t("admin.analytics.justNow");
  if (mins < 60) return t("admin.analytics.minutesAgo", { count: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t("admin.analytics.hoursAgo", { count: hours });
  const days = Math.floor(hours / 24);
  if (days < 30) return t("admin.analytics.daysAgo", { count: days });
  return formatDate(iso);
}

function TeacherActivityRanking() {
  const [teachers, setTeachers] = useState<TeacherActivity[]>([]);
  const [loading, setLoading] = useState(true);
  const [sortKey, setSortKey] = useState<ActivitySortKey>("activityScore");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setLoading(true);
    setFailed(false);
    apiFetch<{ teachers: TeacherActivity[] }>("/api/analytics/admin/teacher-activity")
      .then((d) => setTeachers(d.teachers ?? []))
      .catch(() => { setFailed(true); toast.error(t("admin.analytics.teacherActivityFailed")); })
      .finally(() => setLoading(false));
  }, [attempt]);

  const sorted = [...teachers].sort((a, b) => b[sortKey] - a[sortKey]);

  return (
    <Card className="shadow-sm">
      <CardHeader>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <Trophy className="h-4 w-4 text-primary" />
              {t("admin.analytics.ranking")}
            </CardTitle>
            <CardDescription>
              {t("admin.analytics.rankingDesc")}
            </CardDescription>
          </div>
          {!loading && teachers.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              className="gap-2"
              onClick={() => {
                const rows = sorted.map((ta) => ({
                  [t("admin.analytics.csvRank")]: ta.rank,
                  [t("admin.analytics.csvName")]: ta.name,
                  [t("admin.analytics.csvScore")]: ta.activityScore,
                  [t("admin.analytics.csvForumPosts")]: ta.forumPosts,
                  [t("admin.analytics.csvForumReplies")]: ta.forumReplies,
                  [t("admin.analytics.csvQuizzes")]: ta.quizzesCreated,
                  [t("admin.analytics.csvResources")]: ta.resourcesUploaded,
                  [t("admin.analytics.csvChat")]: ta.chatMessages,
                  [t("admin.analytics.csvLogins")]: ta.loginCount,
                  [t("admin.analytics.csvLastLogin")]: ta.lastLoginAt ?? "",
                  [t("admin.analytics.csvLastActive")]: ta.lastOnlineAt ?? "",
                }));
                exportCSV(rows, t("admin.analytics.rankingCsv"));
              }}
            >
              <Download className="h-3.5 w-3.5" />
              {t("admin.analytics.exportCsv")}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {failed && <LoadFailed className="m-4" onRetry={() => setAttempt((n) => n + 1)} />}
        <div className={failed ? "hidden" : "overflow-x-auto"}>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/40">
                <th className="text-left px-4 py-2.5 font-medium text-muted-foreground text-xs uppercase tracking-wide whitespace-nowrap">
                  {t("admin.analytics.rank")}
                </th>
                <th className="text-left px-4 py-2.5 font-medium text-muted-foreground text-xs uppercase tracking-wide whitespace-nowrap">
                  {t("admin.analytics.teacher")}
                </th>
                {ACTIVITY_COLUMNS.map(({ key, label, icon: Icon }) => (
                  <th
                    key={key}
                    className="text-left px-4 py-2.5 font-medium text-muted-foreground text-xs uppercase tracking-wide whitespace-nowrap cursor-pointer hover:text-foreground select-none"
                    onClick={() => setSortKey(key)}
                    title={t("admin.analytics.sortBy", { label: t(label) })}
                  >
                    <span className="inline-flex items-center gap-1">
                      <Icon className="h-3 w-3" />
                      {t(label)}
                      {sortKey === key && <ArrowUpDown className="h-3 w-3" />}
                    </span>
                  </th>
                ))}
                <th className="text-left px-4 py-2.5 font-medium text-muted-foreground text-xs uppercase tracking-wide whitespace-nowrap">
                  {t("admin.analytics.lastActive")}
                </th>
                <th className="text-left px-4 py-2.5 font-medium text-muted-foreground text-xs uppercase tracking-wide whitespace-nowrap">
                  {t("admin.analytics.lastLogin")}
                </th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i} className="border-b">
                    {Array.from({ length: 9 }).map((_, j) => (
                      <td key={j} className="px-4 py-3"><Skeleton className="h-4 w-full max-w-[90px]" /></td>
                    ))}
                  </tr>
                ))
              ) : sorted.length > 0 ? (
                sorted.map((ta, idx) => (
                  <tr key={ta.teacherId} className="border-b last:border-0 hover:bg-muted/50 transition-colors">
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center justify-center h-6 w-6 rounded-full text-xs font-bold ${
                          idx === 0 ? "bg-warning/10 text-warning" :
                          idx === 1 ? "bg-muted text-foreground/80" :
                          idx === 2 ? "bg-warning/10 text-warning" :
                          "bg-muted/50 text-muted-foreground"
                        }`}
                      >
                        {idx + 1}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <Avatar className="h-7 w-7 border shrink-0">
                          <AvatarImage src={ta.avatarUrl || ""} />
                          <AvatarFallback className="text-[10px] bg-primary/10 text-primary font-semibold">
                            {getInitialsFromName(ta.name)}
                          </AvatarFallback>
                        </Avatar>
                        <div>
                          <p className="font-medium text-foreground whitespace-nowrap">{ta.name}</p>
                          <p className="text-[11px] text-muted-foreground">{t("admin.analytics.score", { score: ta.activityScore })}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">{ta.forumPosts}</td>
                    <td className="px-4 py-3 text-muted-foreground">{ta.forumReplies}</td>
                    <td className="px-4 py-3 text-muted-foreground">{ta.quizzesCreated}</td>
                    <td className="px-4 py-3 text-muted-foreground">{ta.resourcesUploaded}</td>
                    <td className="px-4 py-3 text-muted-foreground">{ta.chatMessages}</td>
                    <td className="px-4 py-3 text-muted-foreground">{ta.loginCount}</td>
                    <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">{timeAgo(ta.lastOnlineAt)}</td>
                    <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">{timeAgo(ta.lastLoginAt)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-muted-foreground text-sm">
                    {t("admin.analytics.noTeacherActivity")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

function ActivityLog() {
  const [entries, setEntries] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    import("@/lib/supabase").then(({ supabase }) =>
      supabase.auth.getSession().then(({ data: { session } }) => {
        if (cancelled) return;
        if (!session) { setLoading(false); return; }
        fetch("/api/activity-log?limit=50", {
          headers: { Authorization: `Bearer ${session.access_token}` },
        })
          .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
          .then((d) => { if (!cancelled) setEntries(d.entries ?? []); })
          .catch(() => { if (!cancelled) setFailed(true); })
          .finally(() => { if (!cancelled) setLoading(false); });
      })
    );
    return () => { cancelled = true; };
  }, [attempt]);

  const KNOWN_ACTIONS = ["login", "logout", "assignment_submitted", "assignment_graded", "course_enrolled", "topic_created", "comment_posted", "deletion_requested", "branding_updated"];
  const ACTION_LABELS: Record<string, string> = Object.fromEntries(KNOWN_ACTIONS.map((a) => [a, t(`admin.analytics.actions.${a}`)]));

  return (
    <Card className="border-0 shadow-sm">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <Activity className="h-4 w-4 text-primary" />
              {t("admin.analytics.activityLog")}
            </CardTitle>
            <CardDescription>{t("admin.analytics.activityLogDesc")}</CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="gap-2"
            onClick={() => {
              // downloadCsv quotes properly and neutralises spreadsheet
              // formulas: names and targets here are user-entered text.
              const header = ["csvDate", "csvUser", "csvRole", "csvAction", "csvTarget"].map((k) => t(`admin.analytics.${k}`));
              downloadCsv(t("admin.analytics.activityCsv"), [
                header,
                ...entries.map((e) => [
                  e.createdAt,
                  // Made in a help session: the helper and the account, both.
                  e.help ? t("helpSessions.log.who", { helper: e.help.helper, helped: e.help.account }) : e.performerName,
                  e.performerRole,
                  ACTION_LABELS[e.action] ?? e.action,
                  e.targetName ?? e.targetId ?? "",
                ]),
              ]);
            }}
          >
            <Download className="h-3.5 w-3.5" />
            {t("admin.analytics.exportCsv")}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {loading ? (
          <div className="divide-y">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3 px-4 py-3">
                <Skeleton className="h-8 w-8 rounded-full" />
                <div className="flex-1 space-y-1">
                  <Skeleton className="h-3.5 w-48" />
                  <Skeleton className="h-3 w-32" />
                </div>
                <Skeleton className="h-3 w-24" />
              </div>
            ))}
          </div>
        ) : failed ? (
          <LoadFailed className="m-4" onRetry={() => setAttempt((n) => n + 1)} />
        ) : entries.length === 0 ? (
          <div className="py-12 text-center text-muted-foreground text-sm">
            {t("admin.analytics.noActivity")}
          </div>
        ) : (
          <div className="divide-y max-h-96 overflow-y-auto">
            {entries.map((e) => (
              <div key={e.id} className="flex items-start gap-3 px-4 py-3 hover:bg-muted/50 transition-colors">
                <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center text-primary font-semibold text-xs shrink-0">
                  {(e.performerName || "?")[0].toUpperCase()}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground truncate">
                    {e.performerName}
                    <span className="ml-1.5 text-xs font-normal text-muted-foreground capitalize">{roleText(e.performerRole, "")}</span>
                  </p>
                  {e.help && <p className="text-xs text-muted-foreground">{t("helpSessions.log.who", { helper: e.help.helper, helped: e.help.account })}</p>}
                  <p className="text-xs text-muted-foreground">
                    {ACTION_LABELS[e.action] ?? e.action}
                    {e.targetName && <span className="font-medium text-foreground/80"> · {e.targetName}</span>}
                  </p>
                </div>
                <span className="text-xs text-muted-foreground whitespace-nowrap shrink-0">
                  {formatDateTime(e.createdAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
