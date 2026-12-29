import { loadFailed } from "@/lib/okJson";
import { LoadFailed } from "@/components/common/States";
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useGetMySchool, useListApplications } from "@workspace/api-client-react";
import { toast } from "sonner";
import {
  ArrowRight,
  BellRing,
  BookOpen,
  Check,
  CircleAlert,
  ClipboardList,
  GraduationCap,
  Loader2,
  Send,
  UserPlus,
  Wallet,
} from "lucide-react";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { AnnouncementsPanel } from "@/components/AnnouncementsPanel";
import { OnlineNowCard } from "@/components/activity/OnlineNowCard";
import { BulkRemindDialog } from "@/components/accounting/BulkRemindDialog";
import { apiJson, money } from "@/components/accounting/shared";
import { useZellePending } from "@/components/payments/zelle/ZelleQueue";
import { useAuth } from "@/contexts/AuthContext";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { schoolLogoUrl } from "@/lib/schoolTheme";
import { cn } from "@/lib/utils";
import { riskFlagLabel } from "@/pages/reports/riskFlags";
import { t } from "@/i18n";
import { FinishedProgramsPrompt, hasFinished, type SeasonProgram } from "@/components/admin/ProgramSeason";
import { PlatformNotices } from "@/components/admin/PlatformNotices";
import { AssistDoneNotice } from "@/components/admin/AssistDoneNotice";
import { auditActionLabel } from "./i18nHelpers";
import { formatDate, formatNumber, formatRelative } from "@/i18n/format";

/**
 * The admin's home: what needs them today first (applications to review,
 * overdue tuition, students at risk, courses not ready, setup left to do),
 * then the school's key numbers, recent activity and announcements.
 * Every card reads an existing endpoint; one that fails just drops out.
 */

// ─── Types (shapes from the API routes named on each query) ─────────────────

interface DashboardStats {
  /** null: not shown to a helper before it was allowed. */
  totalStudents?: number | null;
  totalTeachers?: number | null;
  totalCourses?: number;
  pendingApplications?: number;
  activePrograms?: number;
}

interface AppRow {
  id: string;
  status: string;
  applicantName?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  programName?: string | null;
  createdAt?: string | null;
  created_at?: string | null;
}

interface BalanceRow {
  studentId: string;
  studentName: string;
  currency: string;
  overdueCents: number;
  balanceCents: number;
}
interface BalancesResponse {
  rows: BalanceRow[];
  counts: { overdue: number; withBalance: number };
  onlinePayments: boolean;
  hasPaymentInstructions: boolean;
}

type RiskRule = "grade" | "attendance" | "absences" | "missing_late" | "inactive";
interface AtRiskResponse {
  totalStudents: number;
  students: { studentId: string; name: string; avatarUrl: string | null; flags: { rule: RiskRule; label: string }[] }[];
}

interface CourseRow {
  id: string;
  title: string;
  code?: string | null;
  isPublished?: boolean;
  studentCount?: number | null;
}

interface AuditEntry {
  id: string;
  action: string;
  targetName: string | null;
  performerName: string;
  help?: { helper: string; account: string } | null;
  createdAt: string;
}

interface Person {
  id: string;
  firstName?: string;
  lastName?: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  avatarUrl?: string | null;
  avatar_url?: string | null;
}

const REVIEW_STATUSES = new Set(["submitted", "received", "under_review", "finalizing", "pending"]);
const RULE_LABEL: Record<RiskRule, string> = {
  grade: "reports.atRisk.ruleGrade",
  attendance: "reports.atRisk.ruleAttendance",
  absences: "attendance.risk.ruleAbsences",
  missing_late: "reports.atRisk.ruleMissingLate",
  inactive: "reports.atRisk.ruleInactive",
};

const opts = { retry: false, staleTime: 60_000 } as const;

// ─── Small pieces ───────────────────────────────────────────────────────────

function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]!.toUpperCase())
      .join("") || "?"
  );
}

function appName(a: AppRow) {
  return a.applicantName || [a.first_name, a.last_name].filter(Boolean).join(" ") || t("admin.admissions.unknown");
}

function personName(p: Person) {
  return [p.firstName ?? p.first_name, p.lastName ?? p.last_name].filter(Boolean).join(" ") || "—";
}

function greetingKey() {
  const h = new Date().getHours();
  return h < 12 ? "admin.dash.goodMorning" : h < 18 ? "admin.dash.goodAfternoon" : "admin.dash.goodEvening";
}

function Panel({
  eyebrow,
  title,
  count,
  icon: Icon,
  tone = "default",
  children,
  footer,
  testId,
}: {
  eyebrow: string;
  title: string;
  count?: ReactNode;
  icon: React.ComponentType<{ className?: string }>;
  tone?: "default" | "alert" | "calm";
  children: ReactNode;
  footer?: ReactNode;
  testId?: string;
}) {
  return (
    <section className="sq-card flex flex-col overflow-hidden" aria-label={title} data-testid={testId}>
      <div className="px-5 pt-5 sm:px-6 sm:pt-6">
        <p className="sq-label flex items-center gap-2 text-muted-foreground">
          <Icon className={cn("h-3.5 w-3.5 shrink-0", tone === "alert" ? "text-destructive" : tone === "calm" ? "text-success" : "text-muted-foreground")} />
          <span className="truncate">{eyebrow}</span>
        </p>
        <div className="mt-2.5 flex items-baseline gap-3 min-w-0">
          {count !== undefined && count !== "0" && <span className="sq-numeral shrink-0 text-[2.75rem] text-foreground">{count}</span>}
          <h3 className="min-w-0 text-[1rem] font-medium leading-snug text-foreground">{title}</h3>
        </div>
      </div>
      <div className="flex-1 px-5 pb-4 pt-3 sm:px-6">{children}</div>
      {footer && <div className="border-t border-border/70 px-5 py-3 sm:px-6">{footer}</div>}
    </section>
  );
}

function FooterLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="group inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-foreground/80 underline-offset-4 hover:text-foreground hover:underline"
    >
      {children}
      <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" aria-hidden="true" />
    </Link>
  );
}

function Calm({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2.5 rounded-xl bg-muted/50 px-3.5 py-3 text-sm text-muted-foreground">
      <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

function RowsSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-busy="true">
      <span className="sr-only">{t("common.loading")}</span>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3">
          <Skeleton className="h-8 w-8 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-1/4" />
          </div>
          <Skeleton className="h-8 w-16 rounded-full" />
        </div>
      ))}
    </div>
  );
}

// ─── Page ───────────────────────────────────────────────────────────────────

export default function AdminOverview() {
  const { user } = useAuth();
  const firstName = (user as { firstName?: string } | null)?.firstName;

  const stats = useQuery<DashboardStats>({ queryKey: ["admin-dashboard", "stats"], queryFn: () => apiJson("/api/dashboard/admin/stats"), ...opts });
  const apps = useListApplications();
  const overdue = useQuery<BalancesResponse>({
    queryKey: ["admin-dashboard", "overdue"],
    queryFn: () => apiJson("/api/accounting/balances?overdue=true&sort=balance_desc"),
    ...opts,
  });
  const atRisk = useQuery<AtRiskResponse>({ queryKey: ["admin-dashboard", "at-risk"], queryFn: () => apiJson("/api/at-risk"), ...opts });
  const courses = useQuery<CourseRow[]>({ queryKey: ["admin-dashboard", "courses"], queryFn: () => apiJson("/api/courses"), ...opts });
  const terms = useQuery<unknown[]>({ queryKey: ["admin-dashboard", "terms"], queryFn: () => apiJson("/api/terms"), ...opts });
  const programs = useQuery<unknown[]>({ queryKey: ["admin-dashboard", "programs"], queryFn: () => apiJson("/api/programs"), ...opts });
  const activity = useQuery<{ entries: AuditEntry[] }>({
    queryKey: ["admin-dashboard", "activity"],
    queryFn: () => apiJson("/api/activity-log?limit=6&offset=0"),
    ...opts,
  });
  const students = useQuery<Person[]>({ queryKey: ["admin-dashboard", "students"], queryFn: () => apiJson("/api/users?role=student"), ...opts });
  const teachers = useQuery<Person[]>({ queryKey: ["admin-dashboard", "teachers"], queryFn: () => apiJson("/api/users?role=teacher"), ...opts });
  const { data: school } = useGetMySchool({ query: { enabled: !!user?.schoolId } as never });

  const [remindIds, setRemindIds] = useState<string[] | null>(null);

  // Release transcripts
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [releaseSemester, setReleaseSemester] = useState("");
  const [releaseMessage, setReleaseMessage] = useState("");
  const [releasing, setReleasing] = useState(false);
  async function handleReleaseTranscripts() {
    setReleasing(true);
    try {
      const result = await apiJson<{ success: boolean; notified: number }>("/api/transcripts/release", {
        method: "POST",
        body: JSON.stringify({ semester: releaseSemester || undefined, message: releaseMessage || undefined }),
      });
      toast.success(t("admin.overview.released", { count: result.notified }));
      setReleaseOpen(false);
      setReleaseSemester("");
      setReleaseMessage("");
    } catch (e) {
      toast.error((e as Error).message || t("admin.overview.releaseFailed"));
    } finally {
      setReleasing(false);
    }
  }

  // ── Derived ──
  const toReview = useMemo(
    () => ((apps.data ?? []) as unknown as AppRow[]).filter((a) => REVIEW_STATUSES.has((a.status || "").toLowerCase())),
    [apps.data],
  );
  const overdueRows = useMemo(() => (overdue.data?.rows ?? []).filter((r) => r.overdueCents > 0), [overdue.data]);
  const overdueTotals = useMemo(() => {
    const by = new Map<string, number>();
    for (const r of overdueRows) by.set(r.currency, (by.get(r.currency) ?? 0) + r.overdueCents);
    return Array.from(by.entries()).sort((a, b) => b[1] - a[1]);
  }, [overdueRows]);
  const riskStudents = atRisk.data?.students ?? [];
  const courseIssues = useMemo(
    () =>
      (courses.data ?? [])
        .filter((c) => c.isPublished === false || (c.studentCount ?? 0) === 0)
        .map((c) => ({ ...c, draft: c.isPublished === false })),
    [courses.data],
  );

  const noCourses = courses.isSuccess && (courses.data?.length ?? 0) === 0;
  const schoolRec = school as Record<string, unknown> | undefined;
  const setup = [
    { key: "branding", done: !!schoolLogoUrl(schoolRec), href: "/dashboard/admin/branding", loading: !school },
    {
      key: "language",
      done: !!(schoolRec?.defaultLocale ?? (user as { schoolDefaultLocale?: string | null } | null)?.schoolDefaultLocale),
      href: "/dashboard/admin/settings",
      loading: !school,
    },
    { key: "programs", done: (programs.data?.length ?? 0) > 0, href: "/dashboard/admin/programs", loading: programs.isLoading },
    { key: "terms", done: (terms.data?.length ?? 0) > 0, href: "/dashboard/admin/terms", loading: terms.isLoading },
    { key: "admissions", done: !!schoolRec?.applicationsOpen, href: "/dashboard/admin/admissions/settings", loading: !school },
    {
      key: "payments",
      done: !!(overdue.data?.hasPaymentInstructions || overdue.data?.onlinePayments),
      href: "/dashboard/admin/accounting?tab=settings",
      loading: overdue.isLoading,
    },
    {
      key: "invite",
      done: (stats.data?.totalTeachers ?? 0) + (stats.data?.totalStudents ?? 0) > 0,
      href: "/dashboard/admin/users",
      loading: stats.isLoading,
    },
  ];
  const setupKnown = setup.every((s) => !s.loading);
  const setupDone = setup.filter((s) => s.done).length;
  const showSetup = setupKnown && setupDone < setup.length && !(terms.isError && programs.isError && !terms.data && !programs.data);

  const zelle = useZellePending();
  const zelleRows = zelle.data?.reports ?? [];
  const finishedPrograms = ((programs.data ?? []) as SeasonProgram[]).filter((p) => p.isActive !== false && hasFinished(p)).length;
  const needsCount =
    (finishedPrograms > 0 ? 1 : 0) +
    (zelleRows.length > 0 ? 1 : 0) +
    toReview.length + (overdueRows.length > 0 ? 1 : 0) + (riskStudents.length > 0 ? 1 : 0) + (courseIssues.length > 0 ? 1 : 0);
  // What the page is about could not be read: say so, never "nothing needs you".
  const needsReads = [apps, overdue, atRisk, courses, stats, zelle];
  const readFailed = needsReads.some((q) => q.isError && (q.data === undefined || q.data === null) && loadFailed(q.error));
  const retryReads = () => { for (const q of needsReads) if (q.isError) void q.refetch(); };
  const loadingNeeds = apps.isLoading || overdue.isLoading || atRisk.isLoading;

  const keyNumbers = [
    { label: t("admin.dash.numStudents"), value: stats.data?.totalStudents, href: "/dashboard/admin/users" },
    { label: t("admin.dash.numTeachers"), value: stats.data?.totalTeachers, href: "/dashboard/admin/users" },
    { label: t("admin.dash.numCourses"), value: stats.data?.totalCourses, href: "/dashboard/admin/courses" },
    { label: t("admin.dash.numPrograms"), value: stats.data?.activePrograms, href: "/dashboard/admin/programs" },
  ];

  // Recent activity: the audit log plus new applications, newest first.
  const feed = useMemo(() => {
    const items: { id: string; at: string; text: string; who?: string }[] = [];
    for (const e of activity.data?.entries ?? []) {
      items.push({ id: `a-${e.id}`, at: e.createdAt, who: e.help ? `${e.help.helper} → ${e.help.account}` : e.performerName, text: activityText(e) });
    }
    for (const a of ((apps.data ?? []) as unknown as AppRow[]).slice(0, 5)) {
      const at = a.createdAt || a.created_at;
      if (at) items.push({ id: `p-${a.id}`, at, text: t("admin.dash.activityApplied", { name: appName(a) }) });
    }
    return items.sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime()).slice(0, 6);
  }, [activity.data, apps.data]);

  const today = formatDate(new Date(), { weekday: "long", day: "numeric", month: "long" });

  return (
    <AdminLayout>
      <div className="space-y-10 md:space-y-12" data-testid="admin-dashboard">
        <AssistDoneNotice />
        <PlatformNotices />
        {/* ── Greeting ── */}
        <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between sq-rise">
          <div className="min-w-0">
            <p className="sq-label flex items-center gap-2.5 text-muted-foreground">
              <span aria-hidden="true" className="h-px w-6 bg-gold" />
              <span className="first-letter:uppercase">{today}</span>
            </p>
            <h1 className="mt-3 break-words">
              {firstName ? t(greetingKey(), { name: firstName }) : t("admin.overview.welcome")}
            </h1>
            <p className="mt-2 text-[0.98rem] text-muted-foreground">
              {loadingNeeds
                ? t("admin.dash.checking")
                : readFailed
                  ? null
                : needsCount > 0
                  ? t("admin.dash.needsYou")
                  : showSetup
                    ? t("admin.dash.setupFirst")
                    : t("admin.dash.allClear")}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <Button asChild variant="outline" className="rounded-full">
              <Link href="/dashboard/admin/users">
                <UserPlus className="mr-2 h-4 w-4" aria-hidden="true" />
                {t("admin.overview.inviteTeacher")}
              </Link>
            </Button>
            <Button asChild className="rounded-full">
              <Link href="/dashboard/admin/courses">
                <BookOpen className="mr-2 h-4 w-4" aria-hidden="true" />
                {t("admin.overview.createCourse")}
              </Link>
            </Button>
          </div>
        </header>

        {readFailed && <LoadFailed onRetry={retryReads} />}

        {/* A program past its finish date: close it or move the date */}
        <FinishedProgramsPrompt />

        {/* Setup: first thing a new school sees, until every step is done */}
        {showSetup && (
          <section className="sq-card overflow-hidden" aria-labelledby="setup-heading" data-testid="dash-setup">
            <div className="grid grid-cols-1 gap-6 p-5 sm:p-6 lg:grid-cols-[minmax(0,18rem)_1fr] lg:gap-10">
              <div>
                <p className="sq-label text-muted-foreground">{t("admin.dash.setupEyebrow")}</p>
                <h2 id="setup-heading" className="mt-2 font-serif text-2xl font-semibold leading-tight text-foreground">
                  {t("admin.dash.setupTitle")}
                </h2>
                <p className="mt-2 text-sm text-muted-foreground">{t("admin.dash.setupProgress", { done: setupDone, total: setup.length })}</p>
                <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                  <div className="h-full rounded-full bg-gold transition-[width] duration-500" style={{ width: `${(setupDone / setup.length) * 100}%` }} />
                </div>
              </div>
              <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {setup.map((s) => (
                  <li key={s.key}>
                    <Link
                      href={s.href}
                      className={cn(
                        "group flex h-full items-start gap-3 rounded-xl border px-4 py-3 transition-colors",
                        s.done ? "border-border/60 bg-muted/30" : "border-border bg-card hover:border-foreground/25 hover:bg-muted/40",
                      )}
                    >
                      <span
                        className={cn(
                          "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border",
                          s.done ? "border-success bg-success text-success-foreground" : "border-border",
                        )}
                        aria-hidden="true"
                      >
                        {s.done && <Check className="h-3 w-3" />}
                      </span>
                      <span className="min-w-0">
                        <span className={cn("block text-sm font-medium", s.done ? "text-muted-foreground line-through decoration-muted-foreground/40" : "text-foreground")}>
                          {t(`admin.dash.setup.${s.key}`)}
                        </span>
                        {!s.done && <span className="mt-0.5 block text-xs text-muted-foreground">{t(`admin.dash.setup.${s.key}Hint`)}</span>}
                        <span className="sr-only">{s.done ? t("admin.dash.setupDoneSr") : t("admin.dash.setupTodoSr")}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ol>
            </div>
          </section>
        )}

        {/* ── What needs you today ── */}
        <section aria-labelledby="needs-heading" className="space-y-5">
          <div className="flex items-baseline justify-between gap-4">
            <h2 id="needs-heading" className="sq-section-title text-foreground">{t("admin.dash.needsTitle")}</h2>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 [&>*]:min-w-0">
            {/* Applications */}
            <Panel
              testId="dash-applications"
              icon={ClipboardList}
              eyebrow={t("admin.dash.appsEyebrow")}
              title={toReview.length > 0 ? t("admin.dash.appsTitle", { count: toReview.length }) : apps.isError && !apps.data ? t("common.loadFailed") : t("admin.dash.appsNoneTitle")}
              count={apps.isLoading ? undefined : formatNumber(toReview.length)}
              tone={toReview.length > 0 ? "default" : "calm"}
              footer={<FooterLink href="/dashboard/admin/admissions">{t("admin.overview.manageApplications")}</FooterLink>}
            >
              {apps.isLoading ? (
                <RowsSkeleton />
              ) : toReview.length === 0 ? (
                <Calm>{t("admin.dash.appsNone")}</Calm>
              ) : (
                <ul className="divide-y divide-border/70">
                  {toReview.slice(0, 4).map((a) => {
                    const name = appName(a);
                    const at = a.createdAt || a.created_at;
                    return (
                      <li key={a.id} className="flex items-center gap-3 py-2.5">
                        <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground/80">
                          {initials(name)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-foreground">{name}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {[a.programName || t("admin.admissions.generalAdmission"), at ? formatRelative(at) : null].filter(Boolean).join(" · ")}
                          </p>
                        </div>
                        <Button asChild size="sm" variant="outline" className="h-9 shrink-0 rounded-full px-4">
                          <Link href={`/dashboard/admin/admissions?review=${encodeURIComponent(a.id)}`} aria-label={t("admin.dash.reviewName", { name })}>
                            {t("admin.dash.review")}
                          </Link>
                        </Button>
                      </li>
                    );
                  })}
                  {toReview.length > 4 && (
                    <li className="pt-2.5 text-xs text-muted-foreground">{t("admin.dash.andMore", { count: toReview.length - 4 })}</li>
                  )}
                </ul>
              )}
            </Panel>

            {/* Zelle payments people say they sent */}
            {zelleRows.length > 0 && (
              <Panel
                testId="dash-zelle"
                icon={Wallet}
                eyebrow={t("zelle.dash.eyebrow")}
                title={t("zelle.dash.title", { count: zelleRows.length })}
                count={formatNumber(zelleRows.length)}
                tone="alert"
                footer={<FooterLink href="/dashboard/admin/accounting?tab=zelle">{t("zelle.dash.open")}</FooterLink>}
              >
                <ul className="divide-y divide-border/70">
                  {zelleRows.slice(0, 3).map((r) => (
                    <li key={r.id} className="flex items-center gap-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-foreground">{r.payerName || r.studentName || "—"}</p>
                        <p className="truncate text-xs text-muted-foreground">
                          <span className="font-mono">{r.memoCode}</span> · {formatRelative(r.createdAt)}
                        </p>
                      </div>
                      <span className="shrink-0 text-sm font-semibold tabular-nums text-foreground">{money(r.amountCents, r.currency)}</span>
                    </li>
                  ))}
                  {zelleRows.length > 3 && (
                    <li className="pt-2.5 text-xs text-muted-foreground">{t("admin.dash.andMore", { count: zelleRows.length - 3 })}</li>
                  )}
                </ul>
              </Panel>
            )}

            {/* Overdue tuition */}
            {!(overdue.isError && !overdue.data) && (
              <Panel
                testId="dash-overdue"
                icon={Wallet}
                eyebrow={t("admin.dash.tuitionEyebrow")}
                title={
                  overdueRows.length > 0
                    ? t("admin.dash.overdueTitle", { count: overdueRows.length })
                    : t("admin.dash.overdueNoneTitle")
                }
                count={overdue.isLoading ? undefined : formatNumber(overdueRows.length)}
                tone={overdueRows.length > 0 ? "alert" : "calm"}
                footer={<FooterLink href="/dashboard/admin/accounting?tab=students">{t("admin.dash.viewBalances")}</FooterLink>}
              >
                {overdue.isLoading ? (
                  <RowsSkeleton rows={2} />
                ) : overdueRows.length === 0 ? (
                  <Calm>{t("admin.dash.overdueNone")}</Calm>
                ) : (
                  <div className="space-y-4">
                    <div>
                      <p className="text-xs text-muted-foreground">{t("admin.dash.overdueTotal")}</p>
                      <p className="sq-numeral mt-1 text-[2rem] text-foreground" data-testid="dash-overdue-total">
                        {money(overdueTotals[0]?.[1] ?? 0, overdueTotals[0]?.[0])}
                      </p>
                      {overdueTotals.length > 1 && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {overdueTotals.slice(1).map(([cur, cents]) => money(cents, cur)).join(" · ")}
                        </p>
                      )}
                    </div>
                    <p className="text-sm text-muted-foreground truncate">
                      {overdueRows.slice(0, 3).map((r) => r.studentName).join(", ")}
                      {overdueRows.length > 3 ? ` ${t("admin.dash.plusMore", { count: overdueRows.length - 3 })}` : ""}
                    </p>
                    <Button
                      variant="outline"
                      className="rounded-full"
                      onClick={() => setRemindIds(overdueRows.map((r) => r.studentId))}
                      data-testid="dash-send-reminders"
                    >
                      <BellRing className="mr-2 h-4 w-4" aria-hidden="true" />
                      {t("admin.dash.sendReminders")}
                    </Button>
                  </div>
                )}
              </Panel>
            )}

            {/* At-risk students */}
            {!(atRisk.isError && !atRisk.data) && (
              <Panel
                testId="dash-at-risk"
                icon={CircleAlert}
                eyebrow={t("admin.dash.riskEyebrow")}
                title={riskStudents.length > 0 ? t("admin.dash.riskTitle", { count: riskStudents.length }) : t("admin.dash.riskNoneTitle")}
                count={atRisk.isLoading ? undefined : formatNumber(riskStudents.length)}
                tone={riskStudents.length > 0 ? "alert" : "calm"}
                footer={<FooterLink href="/dashboard/admin/at-risk">{t("admin.dash.seeAtRisk")}</FooterLink>}
              >
                {atRisk.isLoading ? (
                  <RowsSkeleton />
                ) : riskStudents.length === 0 ? (
                  <Calm>{t("admin.dash.riskNone")}</Calm>
                ) : (
                  <ul className="divide-y divide-border/70">
                    {riskStudents.slice(0, 3).map((s) => (
                      <li key={s.studentId} className="flex items-center gap-3 py-2.5">
                        <Avatar className="h-9 w-9 shrink-0">
                          <AvatarImage src={s.avatarUrl || ""} alt="" />
                          <AvatarFallback className="bg-muted text-xs font-semibold text-foreground/80">{initials(s.name)}</AvatarFallback>
                        </Avatar>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-foreground">{s.name}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {s.flags
                              .map((f) => (f.rule === "attendance" || f.rule === "absences" ? riskFlagLabel(f) : t(RULE_LABEL[f.rule] ?? "reports.atRisk.ruleGrade")))
                              .join(" · ")}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            )}

            {/* Courses not ready */}
            {!(courses.isError && !courses.data) && (
              <Panel
                testId="dash-courses"
                icon={BookOpen}
                eyebrow={t("admin.dash.coursesEyebrow")}
                title={
                  courseIssues.length > 0
                    ? t("admin.dash.coursesTitle", { count: courseIssues.length })
                    : noCourses
                      ? t("admin.dash.coursesEmptyTitle")
                      : t("admin.dash.coursesNoneTitle")
                }
                count={courses.isLoading ? undefined : formatNumber(courseIssues.length)}
                tone={courseIssues.length > 0 ? "default" : "calm"}
                footer={<FooterLink href="/dashboard/admin/courses">{t("admin.dash.openCourses")}</FooterLink>}
              >
                {courses.isLoading ? (
                  <RowsSkeleton rows={2} />
                ) : noCourses ? (
                  <p className="rounded-xl bg-muted/50 px-3.5 py-3 text-sm text-muted-foreground">{t("admin.dash.coursesEmpty")}</p>
                ) : courseIssues.length === 0 ? (
                  <Calm>{t("admin.dash.coursesNone")}</Calm>
                ) : (
                  <ul className="divide-y divide-border/70">
                    {courseIssues.slice(0, 4).map((c) => (
                      <li key={c.id} className="flex items-center justify-between gap-3 py-2.5">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-foreground">{c.title}</p>
                          {c.code && <p className="truncate text-xs text-muted-foreground">{c.code}</p>}
                        </div>
                        <span
                          className={cn(
                            "shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium",
                            c.draft ? "border-border bg-muted text-foreground/80" : "border-warning/30 bg-warning/10 text-warning",
                          )}
                        >
                          {c.draft ? t("admin.dash.courseDraft") : t("admin.dash.courseEmpty")}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            )}
          </div>

        </section>

        {/* ── Key numbers ── */}
        <section aria-labelledby="numbers-heading">
          <h2 id="numbers-heading" className="sq-label mb-4 flex items-center gap-2.5 text-muted-foreground">
            <span aria-hidden="true" className="h-px w-6 bg-gold" />
            {t("admin.dash.atAGlance")}
          </h2>
          <dl className="grid grid-cols-2 overflow-hidden rounded-2xl border border-border bg-card md:grid-cols-4">
            {keyNumbers.map((n, i) => (
              <Link
                key={n.label}
                href={n.href}
                className={cn(
                  "group block px-5 py-5 transition-colors hover:bg-muted/40 sm:px-6",
                  i % 2 === 1 && "border-l border-border",
                  i >= 2 && "border-t border-border md:border-t-0",
                  i === 2 && "md:border-l",
                )}
              >
                <dt className="text-xs font-medium text-muted-foreground">{n.label}</dt>
                <dd className="sq-numeral mt-2 text-[2.4rem] text-foreground">
                  {stats.isLoading ? <Skeleton className="h-9 w-16" /> : n.value === null || (stats.isError && !stats.data) ? "—" : formatNumber(n.value ?? 0)}
                </dd>
              </Link>
            ))}
          </dl>
        </section>

        {/* ── Activity + announcements ── */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:items-start [&>*]:min-w-0">
          <section className="sq-card p-5 sm:p-6" aria-labelledby="activity-heading">
            <h2 id="activity-heading" className="sq-section-title text-foreground">{t("admin.dash.activityTitle")}</h2>
            {activity.isLoading && apps.isLoading ? (
              <div className="mt-4"><RowsSkeleton rows={4} /></div>
            ) : feed.length === 0 ? (
              <p className="mt-4 text-sm text-muted-foreground">{t((activity.isError && !activity.data) || (apps.isError && !apps.data) ? "common.loadFailed" : "admin.dash.activityEmpty")}</p>
            ) : (
              <ol className="mt-4 space-y-0">
                {feed.map((f, i) => (
                  <li key={f.id} className="relative flex gap-3 pb-4 last:pb-0">
                    {i < feed.length - 1 && <span aria-hidden="true" className="absolute left-[5px] top-4 bottom-0 w-px bg-border" />}
                    <span aria-hidden="true" className="relative mt-1.5 h-[11px] w-[11px] shrink-0 rounded-full border-2 border-gold bg-card" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-foreground break-words [overflow-wrap:anywhere]">
                        {f.who && <span className="font-medium">{f.who} · </span>}
                        {f.text}
                      </p>
                      <p className="text-xs text-muted-foreground">{formatRelative(f.at)}</p>
                    </div>
                  </li>
                ))}
              </ol>
            )}
            <div className="mt-4 border-t border-border/70 pt-3">
              <FooterLink href="/dashboard/admin/audit-log">{t("admin.dash.fullLog")}</FooterLink>
            </div>
          </section>

          <AnnouncementsPanel canPost collapsibleComposer title={t("admin.overview.schoolAnnouncements")} limit={5} />
        </div>

        {/* ── People + transcripts ── */}
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-4 [&>*]:min-w-0">
          <OnlineNowCard />
          <PeopleList
            title={t("admin.overview.recentStudents")}
            people={students.data}
            loading={students.isLoading}
            empty={t(students.isError && !students.data ? "common.loadFailed" : "admin.overview.noStudents")}
          />
          <PeopleList
            title={t("admin.overview.recentTeachers")}
            people={teachers.data}
            loading={teachers.isLoading}
            empty={t(teachers.isError && !teachers.data ? "common.loadFailed" : "admin.overview.noTeachers")}
          />
          <section className="sq-card flex flex-col p-5 sm:p-6" aria-labelledby="transcripts-heading">
            <p className="sq-label flex items-center gap-2 text-muted-foreground">
              <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
              {t("admin.overview.transcripts")}
            </p>
            <h2 id="transcripts-heading" className="mt-2 text-[0.95rem] font-medium text-foreground">{t("admin.overview.transcriptsDesc")}</h2>
            <div className="mt-auto pt-5">
              <Button variant="outline" onClick={() => setReleaseOpen(true)} className="h-auto min-h-9 max-w-full gap-2 whitespace-normal rounded-full py-1.5 text-left">
                <Send className="h-4 w-4" aria-hidden="true" />
                {t("admin.overview.releaseTranscripts")}
              </Button>
            </div>
          </section>
        </div>
      </div>

      <BulkRemindDialog
        studentIds={remindIds}
        title={t("admin.dash.remindOverdueTitle")}
        onOpenChange={(o) => !o && setRemindIds(null)}
        onSent={() => overdue.refetch()}
      />

      {/* Release Transcripts Dialog */}
      <Dialog open={releaseOpen} onOpenChange={setReleaseOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("admin.overview.releaseTranscripts")}</DialogTitle>
            <DialogDescription>{t("admin.overview.releaseDesc")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1">
              <Label htmlFor="semester">{t("admin.overview.semesterOptional")}</Label>
              <Input
                id="semester"
                placeholder={t("admin.overview.semesterPlaceholder")}
                value={releaseSemester}
                onChange={(e) => setReleaseSemester(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="release-message">{t("admin.overview.customMessage")}</Label>
              <Textarea
                id="release-message"
                placeholder={t("admin.overview.messagePlaceholder")}
                value={releaseMessage}
                onChange={(e) => setReleaseMessage(e.target.value)}
                rows={3}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReleaseOpen(false)} disabled={releasing}>
              {t("common.cancel")}
            </Button>
            <Button onClick={handleReleaseTranscripts} disabled={releasing} className="gap-2">
              {releasing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {releasing ? t("admin.overview.releasing") : t("admin.overview.release")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AdminLayout>
  );
}

function activityText(e: AuditEntry): string {
  // Same names as Admin > Audit log (this list used to know only six actions).
  const label =
    auditActionLabel(e.action, { inEnglish: true }) ??
    e.action.split(".").join(" ").replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  return e.targetName ? `${label}: ${e.targetName}` : label;
}

function PeopleList({ title, people, loading, empty }: { title: string; people?: Person[]; loading: boolean; empty: string }) {
  const list = (people ?? []).slice(0, 4);
  return (
    <section className="sq-card flex flex-col p-5 sm:p-6" aria-label={title}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="sq-label text-muted-foreground">{title}</h2>
        <Link href="/dashboard/admin/users" className="inline-flex min-h-9 items-center text-xs font-medium text-foreground/80 hover:text-foreground hover:underline underline-offset-4">
          {t("admin.overview.viewAll")}
        </Link>
      </div>
      {loading ? (
        <div className="mt-3"><RowsSkeleton rows={3} /></div>
      ) : list.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="mt-2 divide-y divide-border/70">
          {list.map((p) => {
            const name = personName(p);
            return (
              <li key={p.id} className="flex items-center gap-3 py-2.5">
                <Avatar className="h-8 w-8 shrink-0">
                  <AvatarImage src={p.avatarUrl || p.avatar_url || ""} alt="" />
                  <AvatarFallback className="bg-muted text-[11px] font-semibold text-foreground/80">{initials(name)}</AvatarFallback>
                </Avatar>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">{name}</p>
                  {p.email && <p className="truncate text-xs text-muted-foreground">{p.email}</p>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
