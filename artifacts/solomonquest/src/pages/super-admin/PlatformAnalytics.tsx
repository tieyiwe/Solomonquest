import { useEffect, useMemo, useState } from "react";
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend, CartesianGrid } from "recharts";
import { Users, Activity, BookOpen, GraduationCap, FileText, CalendarCheck, AlertTriangle, DollarSign, Gift, HandHeart, Headset, LifeBuoy, Receipt, ShieldAlert } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { LoadingStats } from "@/components/common/States";
import { t } from "@/i18n";
import { formatMoneyCents, formatNumber, formatDate } from "@/i18n/format";

/**
 * Console → Analytics: one school or all schools, over a date range
 * (GET /api/super-admin/analytics/schools; lib/platformAnalytics.ts on the
 * API). Archived schools are never in the picker or the totals. Tuition uses
 * each school's own ledger figures, per currency.
 */

interface Money {
  currency: string;
  cents: number;
}
interface Tuition {
  currency: string;
  billedCents: number;
  collectedCents: number;
  outstandingCents: number;
  overdueCents: number;
  collectedInRangeCents: number;
}
interface Figures {
  people: { total: number; admin: number; teacher: number; staff: number; student: number; parent: number };
  newMembers: number;
  activePeople: number;
  active7d: number;
  courses: { total: number; published: number };
  enrollments: { active: number; new: number };
  applications: { submitted: number; approved: number; rejected: number; pending: number };
  attendance: { present: number; late: number; absent: number; excused: number; ratePercent: number | null };
  atRisk: number | null;
  tuition: Tuition[];
  /** null until platform-feature-analytics.sql has been run. */
  features: Features | null;
}
interface Cash extends Money {
  count: number;
}
interface Features {
  help: { requests: number; offers: number; held: number; solved: number; pending: number; minutes: number };
  helpCategories: Record<string, number>;
  support: { assists: number; views: number };
  sponsorships: { new: number; active: number };
  donations: Cash[];
  admissionPayments: Cash[];
  refundsOwed: number;
  disputes: { opened: number; open: number };
  suspended: number;
}
interface Month {
  month: string;
  newMembers: number;
  activePeople: number;
  newEnrollments: number;
  applications: number;
  approved: number;
  rejected: number;
  attendanceRatePercent: number | null;
  collected: Money[];
  billedDue: Money[];
}
interface Payload {
  from: string;
  to: string;
  today: string;
  school: string;
  schools: { id: string; name: string; suspended: boolean }[];
  totals: Figures;
  perSchool: (Figures & { schoolId: string; name: string; suspended: boolean })[];
  monthly: Month[];
  atRiskComplete: boolean;
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
function monthsBack(n: number): string {
  const d = new Date();
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, 1));
  return isoDay(first);
}
function daysBack(n: number): string {
  return isoDay(new Date(Date.now() - n * 86_400_000));
}

const tooltipStyle = { backgroundColor: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", color: "hsl(var(--popover-foreground))", borderRadius: 8 };
const axis = "hsl(var(--muted-foreground))";

function monthLabel(m: string): string {
  return formatDate(`${m}-01T12:00:00Z`, { month: "short", year: "2-digit" });
}

function moneyLine(list: { currency: string; cents: number }[]): string {
  if (!list.length) return formatMoneyCents(0, "usd");
  return list.map((m) => formatMoneyCents(m.cents, m.currency)).join(" · ");
}

function Kpi({ icon, label, value, sub, testId }: { icon: React.ReactNode; label: string; value: string; sub?: React.ReactNode; testId?: string }) {
  return (
    <div className="bg-card rounded-lg border border-border p-4 min-w-0" data-testid={testId}>
      <div className="flex items-center gap-2 text-muted-foreground">
        <span className="shrink-0" aria-hidden="true">{icon}</span>
        <p className="text-xs font-medium truncate">{label}</p>
      </div>
      <p className="text-2xl font-bold text-foreground mt-1 tabular-nums break-words">{value}</p>
      {sub && <div className="text-xs text-muted-foreground mt-1 space-y-0.5">{sub}</div>}
    </div>
  );
}

const counted = (list: Cash[]) => list.reduce((a, c) => a + c.count, 0);

/** Help sessions, sponsorships, donations, admission payments, disputes: the same school and dates as the rest. */
function FeatureFigures({ v }: { v: Features | null }) {
  if (!v) return <p className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground" data-testid="pa-features-missing">{t("superAdmin.pa.features.setupMissing")}</p>;
  const about = Object.entries(v.helpCategories).sort((a, b) => b[1] - a[1]);
  const top = Math.max(1, ...about.map(([, c]) => c));
  return (
    <section className="space-y-3" data-testid="pa-features">
      <h3 className="text-sm font-semibold text-foreground">{t("superAdmin.pa.features.title")}</h3>
      <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3">
        <Kpi testId="pa-help" icon={<LifeBuoy size={16} />} label={t("superAdmin.pa.features.help")} value={formatNumber(v.help.requests + v.help.offers)} sub={<><p>{t("superAdmin.pa.features.helpHeld", { held: formatNumber(v.help.held), minutes: formatNumber(v.help.minutes) })}</p><p>{t("superAdmin.pa.features.helpOutcome", { solved: formatNumber(v.help.solved), pending: formatNumber(v.help.pending) })}</p></>} />
        <Kpi testId="pa-support" icon={<Headset size={16} />} label={t("superAdmin.pa.features.support")} value={formatNumber(v.support.assists)} sub={<p>{t("superAdmin.pa.features.supportViews", { count: v.support.views })}</p>} />
        <Kpi testId="pa-sponsorships" icon={<HandHeart size={16} />} label={t("superAdmin.pa.features.sponsorships")} value={formatNumber(v.sponsorships.active)} sub={<p>{t("superAdmin.pa.features.sponsorshipsNew", { count: v.sponsorships.new })}</p>} />
        <Kpi testId="pa-donations" icon={<Gift size={16} />} label={t("superAdmin.pa.features.donations")} value={moneyLine(v.donations)} sub={<p>{t("superAdmin.pa.features.received", { count: counted(v.donations) })}</p>} />
        <Kpi testId="pa-admission-payments" icon={<Receipt size={16} />} label={t("superAdmin.pa.features.admissionPayments")} value={moneyLine(v.admissionPayments)} sub={<><p>{t("superAdmin.pa.features.received", { count: counted(v.admissionPayments) })}</p><p>{t("superAdmin.pa.features.refundsOwed", { count: v.refundsOwed })}</p></>} />
        <Kpi testId="pa-disputes" icon={<ShieldAlert size={16} />} label={t("superAdmin.pa.features.disputes")} value={formatNumber(v.disputes.opened)} sub={<><p>{t("superAdmin.pa.features.disputesOpen", { count: v.disputes.open })}</p><p>{t("superAdmin.pa.features.suspended", { count: v.suspended })}</p></>} />
      </div>
      {about.length ? (
        <div className="rounded-lg border border-border bg-card p-4" data-testid="pa-help-categories">
          <h4 className="text-sm font-semibold text-foreground">{t("superAdmin.pa.features.categories")}</h4>
          <ul className="mt-3 space-y-2">
            {about.map(([c, count]) => (
              <li key={c} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.5rem] items-center gap-3 text-sm">
                <span className="break-words">{t(`helpSessions.categories.${c}`)}</span>
                <span className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true"><span className="block h-full rounded-full bg-chart-1" style={{ width: `${(count / top) * 100}%`, backgroundColor: "hsl(var(--chart-1))" }} /></span>
                <span className="text-right tabular-nums">{formatNumber(count)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

export default function PlatformAnalytics({ apiFetch, refreshKey = 0 }: { apiFetch: (url: string) => Promise<Response>; refreshKey?: number }) {
  const [school, setSchool] = useState("all");
  const [from, setFrom] = useState(() => monthsBack(11));
  const [to, setTo] = useState(() => isoDay(new Date()));
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!from || !to) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams({ school, from, to });
    apiFetch(`/api/super-admin/analytics/schools?${qs.toString()}`)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setError(body?.code === "setup_missing" ? t("superAdmin.pa.setupMissing") : body?.error || t("superAdmin.failedToLoadAnalytics"));
          setData(null);
          return;
        }
        setData(body as Payload);
      })
      .catch(() => {
        if (!cancelled) setError(t("superAdmin.failedToLoadAnalytics"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [apiFetch, school, from, to, refreshKey]);

  const f = data?.totals;
  // The currency with the most money collected in the range leads the chart.
  const chartCurrency = useMemo(() => {
    const sums = new Map<string, number>();
    for (const m of data?.monthly ?? []) for (const c of [...m.collected, ...m.billedDue]) sums.set(c.currency, (sums.get(c.currency) ?? 0) + Math.abs(c.cents));
    return [...sums.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? f?.tuition[0]?.currency ?? "usd";
  }, [data, f]);
  const chart = useMemo(
    () =>
      (data?.monthly ?? []).map((m) => ({
        label: monthLabel(m.month),
        newMembers: m.newMembers,
        activePeople: m.activePeople,
        newEnrollments: m.newEnrollments,
        applications: m.applications,
        approved: m.approved,
        attendance: m.attendanceRatePercent,
        collected: (m.collected.find((c) => c.currency === chartCurrency)?.cents ?? 0) / 100,
        billedDue: (m.billedDue.find((c) => c.currency === chartCurrency)?.cents ?? 0) / 100,
      })),
    [data, chartCurrency],
  );

  const quick = (nextFrom: string) => {
    setFrom(nextFrom);
    setTo(isoDay(new Date()));
  };

  return (
    <div className="space-y-6" data-testid="platform-analytics">
      {/* Controls */}
      <div className="bg-card rounded-lg border border-border p-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3">
          <div className="min-w-0">
            <Label htmlFor="pa-school" className="text-xs">{t("superAdmin.pa.school")}</Label>
            <select
              id="pa-school"
              data-testid="pa-school"
              value={school}
              onChange={(e) => setSchool(e.target.value)}
              className="mt-1 w-full bg-card border border-input text-foreground rounded-md px-3 py-2 text-sm"
            >
              <option value="all">{t("superAdmin.pa.allSchools")}</option>
              {(data?.schools ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.suspended ? t("superAdmin.pa.suspendedName", { name: s.name }) : s.name}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <Label htmlFor="pa-from" className="text-xs">{t("superAdmin.pa.from")}</Label>
            <Input id="pa-from" data-testid="pa-from" type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className="mt-1" />
          </div>
          <div className="min-w-0">
            <Label htmlFor="pa-to" className="text-xs">{t("superAdmin.pa.to")}</Label>
            <Input id="pa-to" data-testid="pa-to" type="date" value={to} min={from} max={isoDay(new Date())} onChange={(e) => e.target.value && setTo(e.target.value)} className="mt-1" />
          </div>
        </div>
        <div className="flex flex-wrap gap-2 mt-3">
          <Button type="button" size="sm" variant="outline" onClick={() => quick(daysBack(29))}>{t("superAdmin.pa.last30")}</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => quick(monthsBack(2))}>{t("superAdmin.pa.last3m")}</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => quick(monthsBack(11))}>{t("superAdmin.pa.last12m")}</Button>
        </div>
        <p className="text-xs text-muted-foreground mt-3">{t("superAdmin.pa.archivedNote")}</p>
      </div>

      {loading && !data && <LoadingStats />}
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}

      {f && data && (
        <>
          <div className={`grid grid-cols-1 min-[420px]:grid-cols-2 lg:grid-cols-4 gap-3 ${loading ? "opacity-60" : ""}`}>
            <Kpi
              testId="pa-people"
              icon={<Users size={16} />}
              label={t("superAdmin.pa.people")}
              value={formatNumber(f.people.total)}
              sub={
                <>
                  <p>{t("superAdmin.pa.byRole", { students: formatNumber(f.people.student), teachers: formatNumber(f.people.teacher), staff: formatNumber(f.people.staff) })}</p>
                  <p>{t("superAdmin.pa.byRole2", { admins: formatNumber(f.people.admin), parents: formatNumber(f.people.parent) })}</p>
                  <p>{t("superAdmin.pa.newMembers", { count: f.newMembers })}</p>
                </>
              }
            />
            <Kpi
              testId="pa-active"
              icon={<Activity size={16} />}
              label={t("superAdmin.pa.active")}
              value={formatNumber(f.activePeople)}
              sub={<p>{t("superAdmin.pa.active7d", { count: f.active7d })}</p>}
            />
            <Kpi
              testId="pa-courses"
              icon={<BookOpen size={16} />}
              label={t("superAdmin.pa.courses")}
              value={formatNumber(f.courses.total)}
              sub={<p>{t("superAdmin.pa.published", { count: f.courses.published })}</p>}
            />
            <Kpi
              testId="pa-enrollments"
              icon={<GraduationCap size={16} />}
              label={t("superAdmin.pa.enrollments")}
              value={formatNumber(f.enrollments.active)}
              sub={<p>{t("superAdmin.pa.newEnrollments", { count: f.enrollments.new })}</p>}
            />
            <Kpi
              testId="pa-applications"
              icon={<FileText size={16} />}
              label={t("superAdmin.pa.applications")}
              value={formatNumber(f.applications.submitted)}
              sub={
                <p>
                  {t("superAdmin.pa.appBreakdown", {
                    approved: formatNumber(f.applications.approved),
                    rejected: formatNumber(f.applications.rejected),
                    pending: formatNumber(f.applications.pending),
                  })}
                </p>
              }
            />
            <Kpi
              testId="pa-attendance"
              icon={<CalendarCheck size={16} />}
              label={t("superAdmin.pa.attendance")}
              value={f.attendance.ratePercent === null ? "—" : `${formatNumber(f.attendance.ratePercent, { maximumFractionDigits: 1 })}%`}
              sub={
                <p>
                  {t("superAdmin.pa.attendanceBreakdown", {
                    present: formatNumber(f.attendance.present),
                    late: formatNumber(f.attendance.late),
                    absent: formatNumber(f.attendance.absent),
                    excused: formatNumber(f.attendance.excused),
                  })}
                </p>
              }
            />
            <Kpi
              testId="pa-at-risk"
              icon={<AlertTriangle size={16} />}
              label={t("superAdmin.pa.atRisk")}
              value={f.atRisk === null ? "—" : formatNumber(f.atRisk)}
              sub={!data.atRiskComplete ? <p>{t("superAdmin.pa.atRiskPartial")}</p> : <p>{t("superAdmin.pa.atRiskHint")}</p>}
            />
            <Kpi
              testId="pa-tuition"
              icon={<DollarSign size={16} />}
              label={t("superAdmin.pa.outstanding")}
              value={moneyLine(f.tuition.map((x) => ({ currency: x.currency, cents: x.outstandingCents })))}
              sub={
                f.tuition.length === 0 ? (
                  <p>{t("superAdmin.pa.noTuition")}</p>
                ) : (
                  f.tuition.map((x) => (
                    <p key={x.currency}>
                      {t("superAdmin.pa.tuitionLine", {
                        billed: formatMoneyCents(x.billedCents, x.currency),
                        collected: formatMoneyCents(x.collectedCents, x.currency),
                        inRange: formatMoneyCents(x.collectedInRangeCents, x.currency),
                        overdue: formatMoneyCents(x.overdueCents, x.currency),
                      })}
                    </p>
                  ))
                )
              }
            />
          </div>

          <FeatureFigures v={f.features} />

          {/* Trends */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-card rounded-lg border border-border p-4 min-w-0">
              <h3 className="font-semibold text-foreground mb-3 text-sm">{t("superAdmin.pa.trendEnrollments")}</h3>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={chart}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                  <XAxis dataKey="label" stroke={axis} fontSize={11} />
                  <YAxis stroke={axis} fontSize={11} allowDecimals={false} width={32} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Legend />
                  <Bar dataKey="newEnrollments" name={t("superAdmin.pa.legendEnrollments")} fill="hsl(var(--chart-1))" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="applications" name={t("superAdmin.pa.legendApplications")} fill="hsl(var(--chart-2))" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="approved" name={t("superAdmin.pa.legendApproved")} fill="hsl(var(--chart-3))" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="bg-card rounded-lg border border-border p-4 min-w-0">
              <h3 className="font-semibold text-foreground mb-3 text-sm">{t("superAdmin.pa.trendPeople")}</h3>
              <ResponsiveContainer width="100%" height={220}>
                <LineChart data={chart}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                  <XAxis dataKey="label" stroke={axis} fontSize={11} />
                  <YAxis stroke={axis} fontSize={11} allowDecimals={false} width={32} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Legend />
                  <Line type="monotone" dataKey="activePeople" name={t("superAdmin.pa.legendActive")} stroke="hsl(var(--chart-1))" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="newMembers" name={t("superAdmin.pa.legendNewMembers")} stroke="hsl(var(--chart-2))" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <div className="bg-card rounded-lg border border-border p-4 min-w-0">
              <h3 className="font-semibold text-foreground mb-3 text-sm">{t("superAdmin.pa.trendAttendance")}</h3>
              <ResponsiveContainer width="100%" height={220}>
                <LineChart data={chart}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                  <XAxis dataKey="label" stroke={axis} fontSize={11} />
                  <YAxis stroke={axis} fontSize={11} domain={[0, 100]} unit="%" width={40} />
                  <Tooltip contentStyle={tooltipStyle} formatter={(v) => (v === null || v === undefined ? "—" : `${formatNumber(Number(v), { maximumFractionDigits: 1 })}%`)} />
                  <Line type="monotone" dataKey="attendance" name={t("superAdmin.pa.legendAttendance")} stroke="hsl(var(--chart-4))" strokeWidth={2} connectNulls />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <div className="bg-card rounded-lg border border-border p-4 min-w-0">
              <h3 className="font-semibold text-foreground mb-3 text-sm">{t("superAdmin.pa.trendTuition", { currency: chartCurrency.toUpperCase() })}</h3>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={chart}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                  <XAxis dataKey="label" stroke={axis} fontSize={11} />
                  <YAxis stroke={axis} fontSize={11} width={48} />
                  <Tooltip contentStyle={tooltipStyle} formatter={(v) => formatMoneyCents(Math.round(Number(v) * 100), chartCurrency)} />
                  <Legend />
                  <Bar dataKey="billedDue" name={t("superAdmin.pa.legendBilledDue")} fill="hsl(var(--chart-5))" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="collected" name={t("superAdmin.pa.legendCollected")} fill="hsl(var(--chart-1))" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Per school */}
          {data.school === "all" && (
            <div className="bg-card rounded-lg border border-border">
              <div className="px-4 py-3 border-b border-border">
                <h3 className="font-semibold text-foreground text-sm">{t("superAdmin.pa.perSchool")}</h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="pa-per-school">
                  <thead>
                    <tr className="text-muted-foreground border-b border-border bg-background/50 text-xs">
                      <th className="text-left px-3 py-2 sticky left-0 z-10 bg-card min-w-[10rem]">{t("superAdmin.pa.colSchool")}</th>
                      <th className="text-right px-3 py-2">{t("superAdmin.pa.colPeople")}</th>
                      <th className="text-right px-3 py-2">{t("superAdmin.pa.colStudents")}</th>
                      <th className="text-right px-3 py-2">{t("superAdmin.pa.colActive")}</th>
                      <th className="text-right px-3 py-2">{t("superAdmin.pa.colEnrollments")}</th>
                      <th className="text-right px-3 py-2">{t("superAdmin.pa.colPending")}</th>
                      <th className="text-right px-3 py-2">{t("superAdmin.pa.colAttendance")}</th>
                      <th className="text-right px-3 py-2">{t("superAdmin.pa.colAtRisk")}</th>
                      <th className="text-right px-3 py-2">{t("superAdmin.pa.colOutstanding")}</th>
                      <th className="text-right px-3 py-2">{t("superAdmin.pa.features.help")}</th>
                      <th className="text-right px-3 py-2">{t("superAdmin.pa.features.donations")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.perSchool.map((s) => (
                      <tr key={s.schoolId} className="border-b border-border/60 hover:bg-muted/30">
                        <td className="px-3 py-2 sticky left-0 z-10 bg-card">
                          <button type="button" className="text-left text-primary hover:underline font-medium break-words" onClick={() => setSchool(s.schoolId)}>
                            {s.name}
                          </button>
                          {s.suspended && <span className="ml-1 text-[10px] uppercase tracking-wide text-warning">{t("superAdmin.pa.suspended")}</span>}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatNumber(s.people.total)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatNumber(s.people.student)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatNumber(s.activePeople)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatNumber(s.enrollments.active)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatNumber(s.applications.pending)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{s.attendance.ratePercent === null ? "—" : `${formatNumber(s.attendance.ratePercent, { maximumFractionDigits: 1 })}%`}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{s.atRisk === null ? "—" : formatNumber(s.atRisk)}</td>
                        <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{moneyLine(s.tuition.map((x) => ({ currency: x.currency, cents: x.outstandingCents })))}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{s.features ? formatNumber(s.features.help.requests + s.features.help.offers) : "—"}</td>
                        <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{s.features ? moneyLine(s.features.donations) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {data.perSchool.length === 0 && <p className="text-muted-foreground text-sm text-center py-6">{t("superAdmin.pa.noSchools")}</p>}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
