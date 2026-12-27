import { type ReactNode } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Activity, ArrowRight, ArrowUpRight, BarChart2, KeyRound, Loader2, Plus, Wallet } from "lucide-react";
import { AdminLayout } from "@/components/layout/AdminLayout";
import PageHeader from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SchoolMark, useSchoolSwitch } from "@/components/schools/SchoolSwitcher";
import { apiJson, money } from "@/components/accounting/shared";
import { OVERVIEW_KEY, useMySchools, type Money, type MySchool, type OverviewResponse, type OverviewSchool } from "@/lib/memberships";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { formatNumber, formatTime } from "@/i18n/format";

/**
 * "All my schools": for someone who runs two or more schools, each school's
 * key figures side by side and the totals across them (money per currency,
 * never added across currencies). Each school's own Analytics / Activity /
 * Accounting pages stay per school; the links here switch to that school
 * first.
 */

function MoneyLines({ list, size = "lg", testId }: { list: Money[]; size?: "lg" | "sm"; testId?: string }) {
  if (list.length === 0) {
    return <p className={cn("sq-numeral text-muted-foreground", size === "lg" ? "text-[2rem]" : "text-[1.35rem]")} data-testid={testId}>—</p>;
  }
  return (
    <div className="space-y-1" data-testid={testId}>
      {list.map((m) => (
        <p key={m.currency} className={cn("sq-numeral text-foreground break-all", size === "lg" ? "text-[2rem]" : "text-[1.35rem]")}>
          {money(m.cents, m.currency)}
        </p>
      ))}
    </div>
  );
}

function Figure({ label, value, sub, tone, testId }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "alert"; testId?: string }) {
  return (
    <div className="flex min-w-0 flex-col" data-testid={testId}>
      <dt className="text-xs font-medium leading-snug text-muted-foreground [overflow-wrap:anywhere]">{label}</dt>
      <dd className={cn("sq-numeral mt-1.5 text-[1.6rem] sm:text-[1.75rem]", tone === "alert" ? "text-destructive" : "text-foreground")}>{value}</dd>
      {sub && <dd className="mt-1 truncate text-[0.7rem] text-muted-foreground">{sub}</dd>}
    </div>
  );
}

function TotalsBand({ data }: { data: OverviewResponse }) {
  const T = data.totals;
  const cells: { label: string; value: number; sub?: string; tone?: "alert"; id: string }[] = [
    { id: "students", label: t("schools.figures.students"), value: T.students },
    { id: "teachers", label: t("schools.figures.teachers"), value: T.teachers },
    { id: "courses", label: t("schools.figures.activeCourses"), value: T.activeCourses },
    {
      id: "active7d",
      label: t("schools.figures.active7d"),
      value: T.active7d,
      sub: t("schools.figures.activeSub", { today: formatNumber(T.activeToday), month: formatNumber(T.active30d) }),
    },
    { id: "online", label: t("schools.figures.onlineNow"), value: T.onlineNow },
    { id: "applications", label: t("schools.figures.pendingApplications"), value: T.pendingApplications },
    { id: "atrisk", label: t("schools.figures.atRisk"), value: T.atRiskStudents, tone: T.atRiskStudents > 0 ? "alert" : undefined },
    { id: "enrolments", label: t("schools.figures.newEnrolments"), value: T.newEnrolmentsThisMonth },
  ];
  return (
    <section aria-labelledby="totals-heading" className="space-y-4 sq-rise" data-testid="overview-totals">
      <h2 id="totals-heading" className="sq-label flex items-center gap-2.5 text-muted-foreground">
        <span aria-hidden="true" className="h-px w-6 bg-gold" />
        {t("schools.overview.acrossSchools", { count: T.schools })}
      </h2>
      <dl className="grid grid-cols-2 overflow-hidden rounded-2xl border border-border bg-card md:grid-cols-4">
        {cells.map((c, i) => (
          <div
            key={c.id}
            data-testid={`total-${c.id}`}
            className={cn(
              "min-w-0 px-4 py-5 sm:px-6",
              i % 2 === 1 && "border-l border-border",
              i >= 2 && "border-t border-border",
              i < 4 && i >= 2 && "md:border-t-0",
              i % 4 !== 0 && "md:border-l",
              i % 4 === 0 && "md:border-l-0",
            )}
          >
            <dt className="text-xs font-medium text-muted-foreground">{c.label}</dt>
            <dd className={cn("sq-numeral mt-2 text-[2.3rem] sm:text-[2.6rem]", c.tone === "alert" ? "text-destructive" : "text-foreground")}>{formatNumber(c.value)}</dd>
            {c.sub && <dd className="mt-1.5 text-[0.72rem] leading-snug text-muted-foreground">{c.sub}</dd>}
          </div>
        ))}
      </dl>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sq-card px-5 py-5 sm:px-6" data-testid="total-collected">
          <p className="sq-label flex items-center gap-2 text-muted-foreground">
            <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
            {t("schools.figures.collectedThisMonth")}
          </p>
          <div className="mt-3">
            <MoneyLines list={T.collectedThisMonth} />
          </div>
        </div>
        <div className="sq-card px-5 py-5 sm:px-6" data-testid="total-outstanding">
          <p className="sq-label text-muted-foreground">{t("schools.figures.outstanding")}</p>
          <div className="mt-3">
            <MoneyLines list={T.outstanding} />
          </div>
        </div>
      </div>
      {T.collectedThisMonth.length + T.outstanding.length > 2 && (
        <p className="text-xs text-muted-foreground">{t("schools.overview.currencyNote")}</p>
      )}
    </section>
  );
}

function SchoolCard({ s, membership, index }: { s: OverviewSchool; membership?: MySchool; index: number }) {
  const { switchTo, switchingId } = useSchoolSwitch();
  const target: MySchool = membership ?? {
    schoolId: s.schoolId,
    name: s.name,
    slug: s.slug,
    logoUrl: s.logoUrl,
    primaryColor: s.primaryColor,
    role: "admin",
    active: s.active,
    suspended: s.suspended,
    isOwner: s.isOwner,
  };
  const busy = switchingId === s.schoolId;
  const go = (path: string) => void switchTo(target, path);
  const pageLinks = [
    { label: t("nav.analytics"), path: "/dashboard/admin/analytics", icon: BarChart2 },
    { label: t("nav.activity"), path: "/dashboard/admin/activity", icon: Activity },
    { label: t("nav.accounting"), path: "/dashboard/admin/accounting", icon: Wallet },
  ];

  return (
    <article
      className="sq-card flex flex-col overflow-hidden sq-rise"
      style={{ ["--i" as string]: index + 1 }}
      aria-labelledby={`school-${s.schoolId}`}
      data-testid={`overview-school-${s.slug ?? s.schoolId}`}
    >
      {/* Large text on a small phone: the name goes under the logo and gets the full width. */}
      <header className="flex flex-wrap items-start gap-3.5 px-5 pt-5 sm:px-6 sm:pt-6">
        <SchoolMark school={s} className="h-12 w-12" />
        <div className="min-w-0 flex-1 basis-40">
          <h3 id={`school-${s.schoolId}`} className="font-serif text-[1.45rem] font-semibold leading-tight text-foreground break-words">{s.name}</h3>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {s.active && (
              <span className="max-w-full break-words rounded-full border border-gold/50 bg-gold/15 px-2 py-0.5 text-[0.68rem] font-semibold uppercase tracking-[0.1em] text-foreground">
                {t("schools.switcher.current")}
              </span>
            )}
            {s.isOwner && (
              <span className="max-w-full break-words rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[0.68rem] font-semibold uppercase tracking-[0.1em] text-foreground/80">
                {t("schools.switcher.owner")}
              </span>
            )}
            {s.suspended && (
              <span className="max-w-full break-words rounded-full border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-[0.68rem] font-semibold uppercase tracking-[0.1em] text-destructive">
                {t("schools.switcher.suspended")}
              </span>
            )}
            {s.slug && <span className="truncate text-xs text-muted-foreground">/{s.slug}</span>}
          </div>
        </div>
      </header>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-5 px-5 pt-5 sm:grid-cols-3 sm:px-6">
        <Figure label={t("schools.figures.students")} value={formatNumber(s.students)} testId="fig-students" />
        <Figure label={t("schools.figures.teachers")} value={formatNumber(s.teachers)} />
        <Figure label={t("schools.figures.activeCourses")} value={formatNumber(s.activeCourses)} />
        <Figure
          label={t("schools.figures.active7d")}
          value={formatNumber(s.active7d)}
          sub={t("schools.figures.activeSub", { today: formatNumber(s.activeToday), month: formatNumber(s.active30d) })}
        />
        <Figure label={t("schools.figures.onlineNow")} value={formatNumber(s.onlineNow)} />
        <Figure label={t("schools.figures.pendingApplications")} value={formatNumber(s.pendingApplications)} />
        <Figure
          label={t("schools.figures.atRisk")}
          value={s.atRiskStudents === null ? "—" : formatNumber(s.atRiskStudents)}
          tone={(s.atRiskStudents ?? 0) > 0 ? "alert" : undefined}
        />
        <Figure label={t("schools.figures.newEnrolmentsShort")} value={formatNumber(s.newEnrolmentsThisMonth)} />
      </dl>

      <div className="mx-5 mt-5 grid grid-cols-2 gap-4 rounded-xl bg-muted/40 px-4 py-4 sm:mx-6">
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted-foreground">{t("schools.figures.collectedThisMonth")}</p>
          <div className="mt-1.5">
            <MoneyLines list={s.collectedThisMonth} size="sm" />
          </div>
        </div>
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted-foreground">{t("schools.figures.outstanding")}</p>
          <div className="mt-1.5">
            <MoneyLines list={s.outstanding} size="sm" />
          </div>
        </div>
      </div>

      <footer className="mt-5 flex flex-col gap-3 border-t border-border/70 px-5 py-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {pageLinks.map((l) => (
            <button
              key={l.path}
              type="button"
              onClick={() => go(l.path)}
              disabled={!!switchingId || s.suspended}
              className="group inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-foreground/80 underline-offset-4 hover:text-foreground hover:underline disabled:opacity-50"
            >
              <l.icon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
              {l.label}
              <ArrowUpRight className="h-3 w-3 opacity-60" aria-hidden="true" />
            </button>
          ))}
          {s.isOwner && (
            <button
              type="button"
              onClick={() => go("/dashboard/admin/danger-zone")}
              disabled={!!switchingId || s.suspended}
              className="inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-foreground/80 underline-offset-4 hover:text-foreground hover:underline disabled:opacity-50"
            >
              <KeyRound className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
              {t("schools.overview.transferOwnership")}
            </button>
          )}
        </div>
        <Button
          onClick={() => go("/dashboard/admin")}
          disabled={!!switchingId || s.suspended}
          variant={s.active ? "outline" : "default"}
          className="w-full rounded-full sm:w-auto sm:self-start"
          data-testid="open-school"
        >
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
          {s.active ? t("schools.overview.goToDashboard") : t("schools.overview.open", { school: s.name })}
          {!busy && <ArrowRight className="ml-2 h-4 w-4" aria-hidden="true" />}
        </Button>
      </footer>
    </article>
  );
}

function LoadingState() {
  return (
    <div className="space-y-8" aria-busy="true">
      <span className="sr-only">{t("common.loading")}</span>
      <Skeleton className="h-56 w-full rounded-2xl" />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Skeleton className="h-96 rounded-2xl" />
        <Skeleton className="h-96 rounded-2xl" />
      </div>
    </div>
  );
}

export default function AdminMySchools() {
  const mine = useMySchools();
  const overview = useQuery<OverviewResponse>({
    queryKey: [...OVERVIEW_KEY],
    queryFn: () => apiJson<OverviewResponse>("/api/me/schools/overview"),
    enabled: !!mine.data?.canViewOverview,
    staleTime: 60_000,
    retry: false,
  });
  const byId = new Map((mine.data?.schools ?? []).map((m) => [m.schoolId, m]));
  const notEligible = mine.data && !mine.data.canViewOverview;

  return (
    <AdminLayout>
      <div data-testid="all-schools-page">
        <PageHeader
          eyebrow={t("schools.nav.group")}
          title={t("schools.overview.title")}
          description={
            overview.data
              ? t("schools.overview.description", { count: overview.data.totals.schools, time: formatTime(overview.data.generatedAt) })
              : t("schools.overview.descriptionShort")
          }
          actions={
            <Button asChild variant="outline" className="rounded-full">
              <Link href="/onboarding/setup?new=1">
                <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
                {t("schools.switcher.addSchool")}
              </Link>
            </Button>
          }
        />

        {mine.isLoading || (overview.isLoading && !notEligible) ? (
          <LoadingState />
        ) : notEligible ? (
          <div className="sq-card mx-auto max-w-xl p-8 text-center" data-testid="overview-not-eligible">
            <h2 className="sq-section-title text-foreground">{t("schools.overview.notEligibleTitle")}</h2>
            <p className="mt-3 text-sm text-muted-foreground">{t("schools.overview.notEligibleBody")}</p>
            <div className="mt-6 flex flex-wrap justify-center gap-2">
              <Button asChild className="rounded-full">
                <Link href="/onboarding/setup?new=1">{t("schools.switcher.addSchool")}</Link>
              </Button>
              <Button asChild variant="outline" className="rounded-full">
                <Link href="/dashboard/admin">{t("schools.overview.goToDashboard")}</Link>
              </Button>
            </div>
          </div>
        ) : !overview.data ? (
          <div className="sq-card p-8 text-center" role="alert">
            <p className="text-sm text-muted-foreground">{(overview.error as Error | null)?.message || t("schools.overview.loadFailed")}</p>
            <Button variant="outline" className="mt-4 rounded-full" onClick={() => overview.refetch()}>
              {t("schools.overview.retry")}
            </Button>
          </div>
        ) : (
          <div className="space-y-10">
            <TotalsBand data={overview.data} />
            {!overview.data.activityAvailable && <p className="text-xs text-muted-foreground">{t("schools.overview.activityUnavailable")}</p>}
            <section aria-labelledby="per-school-heading" className="space-y-4">
              <h2 id="per-school-heading" className="sq-section-title text-foreground">{t("schools.overview.perSchool")}</h2>
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 [&>*]:min-w-0">
                {overview.data.schools.map((s, i) => (
                  <SchoolCard key={s.schoolId} s={s} membership={byId.get(s.schoolId)} index={i} />
                ))}
              </div>
            </section>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
