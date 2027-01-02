import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Lock, Search } from "lucide-react";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { BackLink } from "@/components/layout/BackLink";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LiveDot, personRole, roleLabel } from "@/components/activity/OnlineNowCard";
import { ACTIVITY_ROLES, fetchActivity, initials, type ActivityReport, type ByRole } from "@/components/activity/activityApi";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { formatDate, formatNumber, formatRelative } from "@/i18n/format";

/**
 * Admin → Activity: who is online now, and how many students and teachers
 * used the app on a day / in a week / in a month (GET /api/admin/activity).
 * Days are counted in UTC.
 */

type Range = "day" | "week" | "month";

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}
function shift(date: string, range: Range, dir: -1 | 1): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (range === "day") d.setUTCDate(d.getUTCDate() + dir);
  else if (range === "week") d.setUTCDate(d.getUTCDate() + 7 * dir);
  else d.setUTCMonth(d.getUTCMonth() + dir, 1);
  return d.toISOString().slice(0, 10);
}
const utc = (s: string) => new Date(`${s}T12:00:00Z`);

function periodLabel(range: Range, from: string, to: string) {
  if (range === "day") return formatDate(utc(from), { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  if (range === "month") return formatDate(utc(from), { month: "long", year: "numeric", timeZone: "UTC" });
  return `${formatDate(utc(from), { day: "numeric", month: "short", timeZone: "UTC" })} – ${formatDate(utc(to), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}`;
}

function Change({ now, before, range }: { now: number; before: number; range: Range }) {
  const vs = t(`admin.activity.vsPrevious.${range}`);
  if (before === 0 && now === 0) return <p className="mt-1 text-xs text-muted-foreground">{vs}: —</p>;
  if (before === 0) return <p className="mt-1 text-xs text-muted-foreground">{t("admin.activity.newThisPeriod")}</p>;
  const pct = Math.round(((now - before) / before) * 100);
  return (
    <p className={cn("mt-1 text-xs", pct > 0 ? "text-success" : pct < 0 ? "text-destructive" : "text-muted-foreground")}>
      {pct === 0 ? t("admin.activity.same") : `${pct > 0 ? "▲" : "▼"} ${formatNumber(Math.abs(pct))}%`}{" "}
      <span className="text-muted-foreground">{vs}</span>
    </p>
  );
}

function Figure({ label, value, before, range, loading }: { label: string; value: number; before: number; range: Range; loading: boolean }) {
  return (
    <div className="px-5 py-5 sm:px-6">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd>
        {loading ? <Skeleton className="mt-2 h-10 w-16" /> : <p className="sq-numeral mt-2 text-[2.6rem] text-foreground">{formatNumber(value)}</p>}
        {!loading && <Change now={value} before={before} range={range} />}
      </dd>
    </div>
  );
}

const SERIES: { key: keyof ByRole | "others"; cls: string; label: () => string }[] = [
  { key: "student", cls: "bg-primary", label: () => t("admin.activity.role.student") },
  { key: "teacher", cls: "bg-gold", label: () => t("admin.activity.role.teacher") },
  { key: "others", cls: "bg-muted-foreground/40", label: () => t("admin.activity.others") },
];

function DailyChart({ report, loading }: { report?: ActivityReport; loading: boolean }) {
  const days = report?.series.days ?? [];
  const max = Math.max(1, ...days.map((d) => d.total));
  if (loading && !days.length) {
    return <Skeleton className="h-44 w-full rounded-xl" />;
  }
  return (
    <figure>
      <div className="flex h-44 items-end gap-[3px]" role="img" aria-label={t("admin.activity.chartLabel")}>
        {days.map((d) => {
          // Someone here in two roles is in both parts, and once in the bar's height.
          const others = d.byRole.admin + d.byRole.staff + d.byRole.parent;
          const inPeriod = report && d.day >= report.from && d.day <= report.to;
          const parts = [d.byRole.student, d.byRole.teacher, others];
          const inRoles = parts.reduce((a, b) => a + b, 0);
          return (
            <div
              key={d.day}
              className={cn("group relative flex h-full flex-1 flex-col justify-end", !inPeriod && "opacity-45")}
              title={`${formatDate(utc(d.day), { day: "numeric", month: "short", timeZone: "UTC" })}: ${formatNumber(d.total)}`}
            >
              <div className="flex w-full flex-col-reverse overflow-hidden rounded-t-[3px]" style={{ height: `${(d.total / max) * 100}%` }}>
                {parts.map((n, i) => (
                  <div key={i} className={SERIES[i].cls} style={{ height: inRoles ? `${(n / inRoles) * 100}%` : 0 }} />
                ))}
              </div>
              {d.total === 0 && <div className="h-px w-full bg-border" />}
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex justify-between text-[11px] text-muted-foreground tabular">
        <span>{days[0] ? formatDate(utc(days[0].day), { day: "numeric", month: "short", timeZone: "UTC" }) : ""}</span>
        <span>{days.length ? formatDate(utc(days[days.length - 1].day), { day: "numeric", month: "short", timeZone: "UTC" }) : ""}</span>
      </div>
      <figcaption className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {SERIES.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className={cn("h-2.5 w-2.5 rounded-sm", s.cls)} />
            {s.label()}
          </span>
        ))}
      </figcaption>
      <p className="mt-1 text-xs text-muted-foreground">{t("admin.activity.severalRoles")}</p>
      {/* Screen readers get the numbers as a table */}
      <div className="sr-only"><table>
        <caption>{t("admin.activity.chartLabel")}</caption>
        <thead>
          <tr><th>{t("admin.activity.colDay")}</th><th>{t("admin.activity.role.student")}</th><th>{t("admin.activity.role.teacher")}</th><th>{t("admin.activity.total")}</th></tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.day}><td>{d.day}</td><td>{d.byRole.student}</td><td>{d.byRole.teacher}</td><td>{d.total}</td></tr>
          ))}
        </tbody>
      </table></div>
    </figure>
  );
}

export default function AdminActivity() {
  const [range, setRange] = useState<Range>("week");
  const [date, setDate] = useState(todayUtc);
  const [role, setRole] = useState("all");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);

  useEffect(() => {
    const id = setTimeout(() => setQ(search), 300);
    return () => clearTimeout(id);
  }, [search]);
  useEffect(() => setPage(0), [range, date, role, q]);

  const { data, isLoading, isError, isFetching } = useQuery({
    queryKey: ["admin-activity", range, date, role, q, page],
    queryFn: () => fetchActivity({ range, date, role, q, page }),
    placeholderData: keepPreviousData,
    retry: false,
  });

  const isCurrent = useMemo(() => !!data && todayUtc() >= data.from && todayUtc() <= data.to, [data]);
  const online = data?.onlineNow;
  const pages = data ? Math.max(1, Math.ceil(data.active.peopleTotal / data.active.pageSize)) : 1;

  // The list has a line for each role someone was active in; they are one person.
  const peopleCount = !data ? 0
    : role !== "all" ? data.active.peopleTotal
    : pages === 1 ? new Set(data.active.people.map((p) => p.id)).size
    : q ? data.active.peopleTotal : data.active.total;

  return (
    <AdminLayout>
      <BackLink href="/dashboard/admin" label={t("admin.activity.backToDashboard")} />
      <div className="space-y-8" data-testid="admin-activity">
        <header className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0">
            <h1>{t("admin.activity.title")}</h1>
            <p className="text-muted-foreground">{t("admin.activity.subtitle")}</p>
          </div>
          <p className="flex items-start gap-2 text-xs text-muted-foreground lg:max-w-xs lg:text-right">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t("admin.activity.privacy")}
          </p>
        </header>

        {isError && (
          <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            {t("admin.activity.loadFailed")}
          </div>
        )}

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] [&>*]:min-w-0">
          {/* Online now */}
          <section className="sq-card p-5 sm:p-6" aria-labelledby="online-heading" data-testid="activity-online">
            <p className="sq-label flex items-center gap-2 text-muted-foreground">
              <LiveDot />
              {t("admin.activity.onlineNowEyebrow")}
            </p>
            <div className="mt-2.5 flex items-baseline gap-3">
              {isLoading ? <Skeleton className="h-10 w-12" /> : <span className="sq-numeral text-[2.75rem] text-foreground">{formatNumber(online?.total ?? 0)}</span>}
              <h2 id="online-heading" className="text-[1rem] font-medium text-foreground">{t("admin.activity.onlineNowTitle", { count: online?.total ?? 0 })}</h2>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{t("admin.activity.onlineWindow", { count: data?.onlineWindowMinutes ?? 5 })}</p>
            {isLoading ? (
              <div className="mt-4 space-y-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}</div>
            ) : !data ? null : !online || online.people.length === 0 ? (
              <p className="mt-5 rounded-xl bg-muted/50 px-3.5 py-3 text-sm text-muted-foreground">{t("admin.activity.nobodyOnline")}</p>
            ) : (
              <ul className="mt-4 max-h-[22rem] divide-y divide-border/70 overflow-y-auto pr-1">
                {online.people.map((p) => (
                  <li key={p.id} className="flex items-center gap-3 py-2.5">
                    <span className="relative">
                      <Avatar className="h-9 w-9">
                        <AvatarImage src={p.avatarUrl || ""} alt="" />
                        <AvatarFallback className="bg-muted text-[11px] font-semibold text-foreground/80">{initials(p.name)}</AvatarFallback>
                      </Avatar>
                      <LiveDot className="absolute -bottom-0.5 -right-0.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-foreground">{p.name}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {personRole(p.role)} · {p.lastSeen ? t("admin.activity.activeAgo", { when: formatRelative(p.lastSeen) }) : ""}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Period */}
          <section className="sq-card @container overflow-hidden" aria-labelledby="period-heading">
            <div className="flex flex-col gap-4 border-b border-border/70 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
              <div role="radiogroup" aria-label={t("admin.activity.rangeLabel")} className="inline-flex max-w-full flex-wrap self-start rounded-3xl border border-border bg-muted/50 p-1">
                {(["day", "week", "month"] as Range[]).map((r) => (
                  <button
                    key={r}
                    type="button"
                    role="radio"
                    aria-checked={range === r}
                    onClick={() => setRange(r)}
                    className={cn(
                      "min-h-9 rounded-full px-4 text-sm font-medium transition-colors",
                      range === r ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t(`admin.activity.range.${r}`)}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <Button variant="ghost" size="icon" className="h-9 w-9 rounded-full" onClick={() => setDate((d) => shift(d, range, -1))} aria-label={t("admin.activity.previous")}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <h2 id="period-heading" className="min-w-0 flex-1 px-1 sm:flex-none text-center text-sm font-medium text-foreground first-letter:uppercase" aria-live="polite">
                  {data ? periodLabel(range, data.from, data.to) : "…"}
                </h2>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9 rounded-full"
                  onClick={() => setDate((d) => shift(d, range, 1))}
                  disabled={isCurrent}
                  aria-label={t("admin.activity.next")}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
                {!isCurrent && (
                  <Button variant="outline" size="sm" className="ml-1 rounded-full" onClick={() => setDate(todayUtc())}>
                    {t("admin.activity.today")}
                  </Button>
                )}
              </div>
            </div>

            {data && !data.available ? (
              <p className="m-5 rounded-xl bg-muted/50 px-4 py-3 text-sm text-muted-foreground sm:m-6">{t("admin.activity.notAvailable")}</p>
            ) : (
              <>
                <dl className={cn("grid grid-cols-1 divide-y divide-border/70 border-b @[19rem]:grid-cols-3 @[19rem]:divide-x @[19rem]:divide-y-0 border-border/70 transition-opacity", isFetching && !isLoading && "opacity-70")}>
                  <Figure label={t("admin.activity.studentsActive")} value={data?.active.byRole.student ?? 0} before={data?.previous.byRole.student ?? 0} range={range} loading={isLoading} />
                  <Figure label={t("admin.activity.teachersActive")} value={data?.active.byRole.teacher ?? 0} before={data?.previous.byRole.teacher ?? 0} range={range} loading={isLoading} />
                  <Figure label={t("admin.activity.everyoneActive")} value={data?.active.total ?? 0} before={data?.previous.total ?? 0} range={range} loading={isLoading} />
                </dl>
                <div className="p-5 sm:p-6">
                  <h3 className="sq-label mb-4 text-muted-foreground">
                    {range === "month" ? t("admin.activity.chartTitleMonth") : t("admin.activity.chartTitle")}
                  </h3>
                  <DailyChart report={data} loading={isLoading} />
                  <p className="mt-3 text-[11px] text-muted-foreground">{t("admin.activity.utcNote")}</p>
                </div>
              </>
            )}
          </section>
        </div>

        {/* Who was active */}
        {(!data || data.available) && (
          <section className="sq-card overflow-hidden" aria-labelledby="people-heading">
            <div className="flex flex-col gap-3 border-b border-border/70 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
              <div>
                <h2 id="people-heading" className="sq-section-title text-foreground">{t("admin.activity.whoTitle")}</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {data ? t("admin.activity.whoCount", { count: peopleCount }) : " "}
                </p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t("admin.activity.searchPlaceholder")}
                    aria-label={t("admin.activity.searchPlaceholder")}
                    className="h-10 rounded-full pl-9 sm:w-60"
                  />
                </div>
                <Select value={role} onValueChange={setRole}>
                  <SelectTrigger className="h-10 rounded-full sm:w-44" aria-label={t("admin.activity.roleFilter")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("admin.activity.allRoles")}</SelectItem>
                    {ACTIVITY_ROLES.map((r) => (
                      <SelectItem key={r} value={r}>{roleLabel(r)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {isLoading ? (
              <div className="space-y-3 p-5">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
            ) : !data || data.active.people.length === 0 ? (
              <p className="px-6 py-12 text-center text-sm text-muted-foreground">
                {!data ? t("common.loadFailed") : q || role !== "all" ? t("admin.activity.noMatch") : t("admin.activity.nobodyActive")}
              </p>
            ) : (
              <>
                <div className="hidden grid-cols-[minmax(0,1.6fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_minmax(0,1fr)] gap-4 bg-muted/55 px-6 py-2.5 sq-label text-muted-foreground sm:grid">
                  <span>{t("admin.activity.colName")}</span>
                  <span>{t("admin.activity.colRole")}</span>
                  <span>{t("admin.activity.colDays")}</span>
                  <span>{t("admin.activity.colLastSeen")}</span>
                </div>
                <ul className="divide-y divide-border/70" data-testid="activity-people">
                  {data.active.people.map((p) => (
                    <li key={`${p.id}:${p.role ?? ""}`} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-0.5 px-5 py-3 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_minmax(0,1fr)] sm:gap-4 sm:px-6">
                      <span className="row-span-2 flex items-center gap-3 sm:row-span-1 sm:min-w-0">
                        <Avatar className="h-8 w-8 shrink-0">
                          <AvatarImage src={p.avatarUrl || ""} alt="" />
                          <AvatarFallback className="bg-muted text-[11px] font-semibold text-foreground/80">{initials(p.name)}</AvatarFallback>
                        </Avatar>
                        <span className="hidden truncate text-sm font-medium text-foreground sm:inline">{p.name}</span>
                      </span>
                      <span className="truncate text-sm font-medium text-foreground sm:hidden">{p.name}</span>
                      <span className="truncate text-xs text-muted-foreground sm:hidden">
                        {personRole(p.role)} · {t("admin.activity.daysActive", { count: p.daysActive ?? 0 })} · {p.lastSeen ? formatRelative(p.lastSeen) : "—"}
                      </span>
                      <span className="hidden text-sm text-muted-foreground sm:inline">{personRole(p.role)}</span>
                      <span className="hidden text-sm tabular text-foreground sm:inline">{t("admin.activity.daysActive", { count: p.daysActive ?? 0 })}</span>
                      <span className="hidden text-sm text-muted-foreground sm:inline">{p.lastSeen ? formatRelative(p.lastSeen) : "—"}</span>
                    </li>
                  ))}
                </ul>
                {pages > 1 && (
                  <div className="flex items-center justify-between border-t border-border/70 px-5 py-3 text-sm sm:px-6">
                    <Button variant="outline" size="sm" className="rounded-full" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                      <ChevronLeft className="mr-1 h-4 w-4" /> {t("admin.activity.prevPage")}
                    </Button>
                    <span className="text-muted-foreground">{t("admin.activity.pageOf", { page: page + 1, pages })}</span>
                    <Button variant="outline" size="sm" className="rounded-full" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}>
                      {t("admin.activity.nextPage")} <ChevronRight className="ml-1 h-4 w-4" />
                    </Button>
                  </div>
                )}
              </>
            )}
          </section>
        )}
      </div>
    </AdminLayout>
  );
}
