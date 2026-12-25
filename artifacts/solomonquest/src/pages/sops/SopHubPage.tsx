/**
 * SOP hub: standard operating procedures for school staff, at /sops and
 * /sops/<id>.
 *
 * The procedures come from the API (GET /api/sops, GET /api/sops/:id), which
 * only returns the ones the viewer's role may read: admins get everything,
 * teachers get teacher + all-staff procedures, staff get staff + all-staff
 * ones. Nothing admin-only ships in this bundle. Ticked steps are kept per
 * viewer in this browser (localStorage), never sent anywhere.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useRoute } from "wouter";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowRight, BookOpenCheck, Check, ChevronRight, CircleCheckBig, Clock, ExternalLink, Lightbulb, ListChecks,
  MapPin, Printer, RotateCcw, Search, X,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { RoleLayout } from "@/components/layout/RoleLayout";
import PageHeader from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { apiJson } from "@/components/accounting/shared";
import { setPageMeta } from "@/lib/seo";
import { cn } from "@/lib/utils";
import { getLocale, t } from "@/i18n";
import { formatDate } from "@/i18n/format";

// ─── Types (mirror api-server/src/sops/index.ts) ─────────────────────────────

type Audience = "admin" | "teacher" | "staff" | "all_staff" | "owner" | "super_admin";
const AUDIENCES: Audience[] = ["admin", "teacher", "staff", "all_staff", "owner", "super_admin"];
const CATEGORY_ORDER = [
  "platform", "setup", "people", "admissions", "finance", "academics", "teaching", "grading", "communication", "insights", "account", "security",
];

interface SopSummary {
  id: string;
  title: string;
  summary: string;
  category: string;
  audience: Audience;
  minutes: number;
  updated: string;
  stepCount: number;
  lang: string;
}
interface SopStep { action: string; where?: string; link?: string; tip?: string; warning?: string }
interface SopDetail extends Omit<SopSummary, "stepCount"> {
  before: string[];
  steps: SopStep[];
  done: string[];
  problems: { q: string; a: string }[];
  related: { id: string; title: string; audience: Audience }[];
}

// ─── Progress (this browser only) ────────────────────────────────────────────

interface Progress { steps: number[]; done: number[] }
const EMPTY: Progress = { steps: [], done: [] };
const progressKey = (userId: string | undefined, id: string) => `sq_sop_progress:${userId ?? "anon"}:${id}`;

function readProgress(userId: string | undefined, id: string): Progress {
  try {
    const raw = localStorage.getItem(progressKey(userId, id));
    if (!raw) return EMPTY;
    const p = JSON.parse(raw) as Partial<Progress>;
    const nums = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n) && n >= 0) : []);
    return { steps: nums(p.steps), done: nums(p.done) };
  } catch {
    return EMPTY;
  }
}
function writeProgress(userId: string | undefined, id: string, p: Progress) {
  try {
    if (!p.steps.length && !p.done.length) localStorage.removeItem(progressKey(userId, id));
    else localStorage.setItem(progressKey(userId, id), JSON.stringify(p));
  } catch {
    /* private mode or storage blocked: ticks just don't persist */
  }
}

// ─── Shared bits ─────────────────────────────────────────────────────────────

function useSops() {
  const lang = getLocale();
  return useQuery({
    queryKey: ["sops", lang],
    queryFn: () => apiJson<{ locale: string; sops: SopSummary[] }>(`/api/sops?lang=${lang}`),
    staleTime: 5 * 60_000,
  });
}

function AudienceBadge({ audience, className }: { audience: Audience; className?: string }) {
  const tone: Record<Audience, string> = {
    admin: "border-gold/50 bg-gold/10 text-gold-ink",
    teacher: "border-primary/25 bg-primary/5 text-primary",
    staff: "border-border bg-muted/60 text-foreground/80",
    all_staff: "border-border bg-background text-muted-foreground",
    super_admin: "border-primary/40 bg-primary/10 text-primary",
    owner: "border-gold/60 bg-gold/15 text-gold-ink",
  };
  return (
    <span
      data-testid="sop-audience"
      data-audience={audience}
      className={cn("inline-flex max-w-full items-center rounded-full border px-2.5 py-0.5 text-[0.7rem] font-semibold tracking-wide", tone[audience], className)}
    >
      {t(`sops.audience.${audience}`)}
    </span>
  );
}

/** "Accounting > Payment settings > Zelle" as a breadcrumb chip. */
function WherePath({ where }: { where: string }) {
  const parts = where.split(">").map((p) => p.trim()).filter(Boolean);
  return (
    <p className="mt-2.5 inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-1 rounded-lg border border-border/80 bg-muted/40 px-2.5 py-1.5 text-[0.8rem] text-foreground/85">
      <MapPin className="h-3.5 w-3.5 shrink-0 text-gold-ink" aria-hidden="true" />
      <span className="sr-only">{t("sops.detail.where")}: </span>
      {parts.map((p, i) => (
        <span key={i} className="inline-flex min-w-0 items-center gap-1.5">
          {i > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />}
          <span className="break-words font-medium">{p}</span>
        </span>
      ))}
    </p>
  );
}

function SectionTitle({ icon: Icon, children, id }: { icon: React.ComponentType<{ className?: string }>; children: ReactNode; id?: string }) {
  return (
    <h2 id={id} className="flex items-center gap-2.5 font-serif text-[1.35rem] font-semibold leading-tight text-foreground">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-gold/40 bg-gold/10 text-gold-ink print:hidden" aria-hidden="true">
        <Icon className="h-4 w-4" />
      </span>
      {children}
    </h2>
  );
}

function ErrorBox({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="sq-card flex flex-col items-start gap-3 p-6 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-sm text-muted-foreground">{t("sops.hub.loadFailed")}</p>
      <Button variant="outline" size="sm" onClick={onRetry}>{t("sops.hub.retry")}</Button>
    </div>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function SopHubPage() {
  const [, params] = useRoute<{ id: string }>("/sops/:id");
  const id = params?.id;
  useEffect(() => { window.scrollTo({ top: 0 }); }, [id]);
  return (
    <RoleLayout>
      <div className="sq-sops mx-auto w-full max-w-6xl min-w-0">
        {id ? <SopView id={id} /> : <Hub />}
      </div>
    </RoleLayout>
  );
}

// ─── Hub (list) ──────────────────────────────────────────────────────────────

function Hub() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin" || user?.role === "super_admin";
  const { data, isLoading, isError, refetch } = useSops();
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string>("all");
  const [aud, setAud] = useState<Audience | "all">("all");

  useEffect(() => {
    setPageMeta({ title: t("sops.meta.title"), description: t("sops.meta.description") });
  }, []);

  const sops = data?.sops ?? [];
  const categories = useMemo(
    () => CATEGORY_ORDER.filter((c) => sops.some((s) => s.category === c)),
    [sops],
  );
  const filtered = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return sops.filter((s) => {
      if (cat !== "all" && s.category !== cat) return false;
      if (aud !== "all" && s.audience !== aud) return false;
      if (!words.length) return true;
      const hay = `${s.title} ${s.summary} ${t(`sops.categories.${s.category}`)} ${t(`sops.audience.${s.audience}`)}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [sops, q, cat, aud]);
  const groups = useMemo(
    () => CATEGORY_ORDER.map((c) => ({ c, items: filtered.filter((s) => s.category === c) })).filter((g) => g.items.length),
    [filtered],
  );
  const filtering = q.trim() !== "" || cat !== "all" || aud !== "all";
  const clear = () => { setQ(""); setCat("all"); setAud("all"); };

  return (
    <div className="space-y-8" data-testid="sop-hub">
      <PageHeader
        eyebrow={t("sops.hub.eyebrow")}
        title={t("sops.hub.title")}
        icon={BookOpenCheck}
        description={
          <>
            {t("sops.hub.description")}
            {isAdmin && (
              <span className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
                <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-gold" />
                {t("sops.hub.adminNote")}
              </span>
            )}
          </>
        }
        className="mb-0"
      />

      {/* Filters */}
      <div className="sq-card space-y-4 p-4 sm:p-5 print:hidden">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("sops.hub.searchPlaceholder")}
            aria-label={t("sops.hub.searchLabel")}
            className="h-11 rounded-xl pl-10 pr-10"
            data-testid="sop-search"
          />
          {q && (
            <button
              type="button"
              onClick={() => setQ("")}
              aria-label={t("sops.hub.clearSearch")}
              className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div role="group" aria-label={t("sops.hub.categoryLabel")} className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 no-scrollbar sm:flex-wrap sm:overflow-visible">
          {["all", ...categories].map((c) => {
            const active = cat === c;
            return (
              <button
                key={c}
                type="button"
                aria-pressed={active}
                onClick={() => setCat(c)}
                data-testid={`sop-cat-${c}`}
                className={cn(
                  "shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-foreground/80 hover:border-gold/60 hover:text-foreground",
                )}
              >
                {c === "all" ? t("sops.hub.allTopics") : t(`sops.categories.${c}`)}
              </button>
            );
          })}
        </div>

        {isAdmin && (
          <div role="group" aria-label={t("sops.hub.audienceLabel")} className="flex flex-wrap items-center gap-2 border-t border-border/70 pt-4" data-testid="sop-audience-filter">
            <span className="sq-label mr-1 text-muted-foreground">{t("sops.hub.audienceLabel")}</span>
            {(["all", ...AUDIENCES.filter((a) => (a !== "owner" && a !== "super_admin") || sops.some((x) => x.audience === a))] as const).map((a) => {
              const active = aud === a;
              return (
                <button
                  key={a}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setAud(a)}
                  data-testid={`sop-aud-${a}`}
                  className={cn(
                    "rounded-full border px-3 py-1 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active ? "border-gold bg-gold/15 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  {a === "all" ? t("sops.hub.allAudiences") : t(`sops.audience.${a}`)}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {isError ? (
        <ErrorBox onRetry={() => void refetch()} />
      ) : isLoading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-44 rounded-2xl" />)}
        </div>
      ) : (
        <>
          <p className="text-sm text-muted-foreground" aria-live="polite" data-testid="sop-count">
            {t("sops.hub.results", { count: filtered.length })}
          </p>
          {groups.length === 0 ? (
            <div className="sq-card flex flex-col items-center gap-2 px-6 py-12 text-center">
              <p className="font-serif text-xl font-semibold">{t("sops.hub.emptyTitle")}</p>
              <p className="text-sm text-muted-foreground">{t("sops.hub.emptyBody")}</p>
              {filtering && <Button variant="outline" size="sm" className="mt-2" onClick={clear}>{t("sops.hub.clearFilters")}</Button>}
            </div>
          ) : (
            <div className="space-y-10">
              {groups.map(({ c, items }) => (
                <section key={c} aria-labelledby={`sop-group-${c}`} className="space-y-4">
                  <h2 id={`sop-group-${c}`} className="sq-label flex items-center gap-2.5 text-muted-foreground">
                    <span aria-hidden="true" className="h-px w-6 bg-gold" />
                    {t(`sops.categories.${c}`)}
                    <span className="font-normal normal-case tracking-normal text-muted-foreground/80">· {items.length}</span>
                  </h2>
                  <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {items.map((s) => <li key={s.id} className="min-w-0"><SopCard sop={s} userId={user?.id} /></li>)}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function SopCard({ sop, userId }: { sop: SopSummary; userId: string | undefined }) {
  const p = readProgress(userId, sop.id);
  const done = Math.min(p.steps.length, sop.stepCount);
  const complete = sop.stepCount > 0 && done >= sop.stepCount;
  return (
    <Link
      href={`/sops/${sop.id}`}
      aria-label={t("sops.hub.open", { title: sop.title })}
      data-testid="sop-card"
      data-sop-id={sop.id}
      className="group sq-card flex h-full min-w-0 flex-col p-5 transition-all duration-200 hover:-translate-y-0.5 hover:border-gold/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none motion-reduce:hover:translate-y-0"
    >
      <div className="flex items-start justify-between gap-3">
        <AudienceBadge audience={sop.audience} />
        {complete ? (
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-success"><CircleCheckBig className="h-3.5 w-3.5" aria-hidden="true" />{t("sops.hub.completed")}</span>
        ) : (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Clock className="h-3.5 w-3.5" aria-hidden="true" />{t("sops.hub.minutes", { count: sop.minutes })}</span>
        )}
      </div>
      <h3 className="mt-3.5 break-words font-serif text-[1.2rem] font-semibold leading-snug text-foreground">{sop.title}</h3>
      <p className="mt-1.5 line-clamp-3 break-words text-sm leading-relaxed text-muted-foreground">{sop.summary}</p>
      <div className="mt-auto pt-4">
        {done > 0 && !complete && (
          <div className="mb-3">
            <div className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <div className="h-full rounded-full bg-gold" style={{ width: `${(done / sop.stepCount) * 100}%` }} />
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">{t("sops.hub.progress", { done, total: sop.stepCount })}</p>
          </div>
        )}
        <div className="flex items-center justify-between text-sm">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground"><ListChecks className="h-4 w-4" aria-hidden="true" />{t("sops.hub.steps", { count: sop.stepCount })}</span>
          <ArrowRight className="h-4 w-4 text-gold-ink transition-transform duration-200 group-hover:translate-x-0.5 motion-reduce:transition-none" aria-hidden="true" />
        </div>
      </div>
    </Link>
  );
}

// ─── One SOP ─────────────────────────────────────────────────────────────────

function SopView({ id }: { id: string }) {
  const { user } = useAuth();
  const lang = getLocale();
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["sop", id, lang],
    queryFn: () => apiJson<{ locale: string; sop: SopDetail }>(`/api/sops/${encodeURIComponent(id)}?lang=${lang}`),
    retry: (count, err) => (err as { status?: number }).status !== 404 && count < 2,
  });
  const sop = data?.sop;
  const [progress, setProgress] = useState<Progress>(() => readProgress(user?.id, id));
  useEffect(() => { setProgress(readProgress(user?.id, id)); }, [user?.id, id]);

  useEffect(() => {
    if (sop) setPageMeta({ title: sop.title, description: sop.summary });
  }, [sop]);

  const update = (next: Progress) => { setProgress(next); writeProgress(user?.id, id, next); };
  const toggle = (kind: "steps" | "done", i: number) => {
    const list = progress[kind].includes(i) ? progress[kind].filter((n) => n !== i) : [...progress[kind], i];
    update({ ...progress, [kind]: list });
  };

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-12 w-3/4" />
        <Skeleton className="h-64 w-full rounded-2xl" />
      </div>
    );
  }
  if (isError && (error as { status?: number })?.status === 404) {
    return (
      <div className="sq-card mx-auto max-w-xl px-6 py-12 text-center" data-testid="sop-not-found">
        <p className="font-serif text-2xl font-semibold">{t("sops.detail.notFoundTitle")}</p>
        <p className="mt-2 text-sm text-muted-foreground">{t("sops.detail.notFoundBody")}</p>
        <Button asChild variant="outline" className="mt-5"><Link href="/sops">{t("sops.detail.backToHub")}</Link></Button>
      </div>
    );
  }
  if (isError || !sop) return <ErrorBox onRetry={() => void refetch()} />;

  const total = sop.steps.length;
  const doneSteps = progress.steps.filter((i) => i < total).length;
  const pct = total ? Math.round((doneSteps / total) * 100) : 0;

  return (
    <article className="space-y-8" data-testid="sop-detail" data-sop-id={sop.id}>
      <Link href="/sops" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground print:hidden">
        <BookOpenCheck className="h-4 w-4" aria-hidden="true" />
        {t("sops.detail.backToHub")}
      </Link>

      <header className="space-y-4">
        <p className="sq-label flex flex-wrap items-center gap-2.5 text-muted-foreground">
          <span aria-hidden="true" className="h-px w-6 bg-gold" />
          {t(`sops.categories.${sop.category}`)}
        </p>
        <h1 className="sq-title break-words text-foreground">{sop.title}</h1>
        <p className="max-w-3xl text-[1.02rem] leading-relaxed text-muted-foreground">
          <span className="sr-only">{t("sops.detail.purpose")}: </span>{sop.summary}
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
          <AudienceBadge audience={sop.audience} />
          <span className="inline-flex items-center gap-1.5"><Clock className="h-4 w-4" aria-hidden="true" />{t("sops.detail.estimated", { count: sop.minutes })}</span>
          <span className="inline-flex items-center gap-1.5"><ListChecks className="h-4 w-4" aria-hidden="true" />{t("sops.hub.steps", { count: total })}</span>
          <span>{t("sops.detail.updated", { date: formatDate(`${sop.updated}T12:00:00Z`) })}</span>
        </div>
        {sop.lang !== lang && (
          <p className="rounded-xl border border-border bg-muted/40 px-3.5 py-2.5 text-sm text-muted-foreground" data-testid="sop-fallback">{t("sops.detail.englishFallback")}</p>
        )}
        <div className="flex flex-wrap gap-2 print:hidden">
          <Button variant="outline" size="sm" onClick={() => window.print()} data-testid="sop-print">
            <Printer className="mr-1.5 h-4 w-4" aria-hidden="true" />{t("sops.detail.print")}
          </Button>
          {(progress.steps.length > 0 || progress.done.length > 0) && (
            <Button variant="ghost" size="sm" onClick={() => { update(EMPTY); toast.success(t("sops.detail.resetDone")); }}>
              <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden="true" />{t("sops.detail.reset")}
            </Button>
          )}
        </div>
      </header>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start [&>*]:min-w-0">
        <div className="space-y-8">
          {/* Before you start */}
          <section aria-labelledby="sop-before" className="sq-card p-5 sm:p-6">
            <SectionTitle icon={ListChecks} id="sop-before">{t("sops.detail.before")}</SectionTitle>
            {sop.before.length ? (
              <ul className="mt-4 space-y-2.5">
                {sop.before.map((b, i) => (
                  <li key={i} className="flex gap-3 text-[0.95rem] leading-relaxed">
                    <span aria-hidden="true" className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-gold" />
                    <span className="min-w-0 break-words">{b}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-sm text-muted-foreground">{t("sops.detail.nothingBefore")}</p>
            )}
          </section>

          {/* Steps */}
          <section aria-labelledby="sop-steps" className="space-y-4">
            <SectionTitle icon={BookOpenCheck} id="sop-steps">{t("sops.detail.steps")}</SectionTitle>
            <ol className="space-y-3" data-testid="sop-steps">
              {sop.steps.map((s, i) => {
                const checked = progress.steps.includes(i);
                return (
                  <li key={i} className={cn("sq-card relative flex gap-4 p-4 transition-colors sm:p-5 print:break-inside-avoid", checked && "border-success/40 bg-success/[0.04]")} data-testid="sop-step" data-checked={checked ? "true" : "false"}>
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      aria-label={t("sops.detail.markStep", { n: i + 1 })}
                      onClick={() => toggle("steps", i)}
                      data-testid="sop-step-check"
                      className={cn(
                        "flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 font-serif text-base font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                        checked ? "border-success bg-success text-white" : "border-gold/70 text-gold-ink hover:bg-gold/10",
                      )}
                    >
                      {checked ? <Check className="h-4 w-4" aria-hidden="true" /> : <span className="sq-num">{i + 1}</span>}
                    </button>
                    <div className="min-w-0 flex-1">
                      <p className="sr-only">{t("sops.detail.stepN", { n: i + 1 })}</p>
                      <p className={cn("break-words text-[0.97rem] leading-relaxed text-foreground", checked && "text-foreground/70")}>{s.action}</p>
                      {s.where && <WherePath where={s.where} />}
                      {s.tip && (
                        <p className="mt-3 flex gap-2 rounded-lg bg-primary/[0.05] px-3 py-2 text-sm leading-relaxed text-foreground/85">
                          <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-gold-ink" aria-hidden="true" />
                          <span className="min-w-0 break-words"><span className="font-semibold">{t("sops.detail.tip")}: </span>{s.tip}</span>
                        </p>
                      )}
                      {s.warning && (
                        <p className="mt-3 flex gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm leading-relaxed text-foreground" role="note">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                          <span className="min-w-0 break-words"><span className="font-semibold">{t("sops.detail.warning")}: </span>{s.warning}</span>
                        </p>
                      )}
                      {s.link && (
                        <Button asChild variant="outline" size="sm" className="mt-3 h-8 rounded-full print:hidden">
                          <Link href={s.link} data-testid="sop-step-link">
                            {t("sops.detail.openPage")}
                            <ExternalLink className="ml-1.5 h-3.5 w-3.5" aria-hidden="true" />
                          </Link>
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>

          {/* Done when */}
          <section aria-labelledby="sop-done" className="sq-card border-gold/40 p-5 sm:p-6">
            <SectionTitle icon={CircleCheckBig} id="sop-done">{t("sops.detail.doneWhen")}</SectionTitle>
            <ul className="mt-4 space-y-2">
              {sop.done.map((d, i) => {
                const checked = progress.done.includes(i);
                return (
                  <li key={i}>
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      onClick={() => toggle("done", i)}
                      className="flex w-full items-start gap-3 rounded-lg px-1 py-1.5 text-left text-[0.95rem] leading-relaxed hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid="sop-done-check"
                    >
                      <span className={cn("mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-2", checked ? "border-success bg-success text-white" : "border-muted-foreground/40")} aria-hidden="true">
                        {checked && <Check className="h-3.5 w-3.5" />}
                      </span>
                      <span className={cn("min-w-0 break-words", checked && "text-foreground/70")}>{d}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>

          {/* Common problems */}
          {sop.problems.length > 0 && (
            <section aria-labelledby="sop-problems" className="space-y-3">
              <SectionTitle icon={AlertTriangle} id="sop-problems">{t("sops.detail.problems")}</SectionTitle>
              <Accordion type="multiple" className="sq-card px-5 print:hidden">
                {sop.problems.map((p, i) => (
                  <AccordionItem key={i} value={`p${i}`} className={i === sop.problems.length - 1 ? "border-b-0" : undefined}>
                    <AccordionTrigger className="text-left text-[0.95rem] font-medium">{p.q}</AccordionTrigger>
                    <AccordionContent className="text-[0.93rem] leading-relaxed text-muted-foreground">{p.a}</AccordionContent>
                  </AccordionItem>
                ))}
              </Accordion>
              {/* Printed copy: every answer visible */}
              <dl className="hidden space-y-3 print:block">
                {sop.problems.map((p, i) => (
                  <div key={i}>
                    <dt className="font-semibold">{p.q}</dt>
                    <dd className="text-sm">{p.a}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </div>

        {/* Side: progress + related */}
        <aside className="space-y-6 lg:sticky lg:top-24 print:hidden">
          <div className="sq-card p-5" data-testid="sop-progress">
            <p className="sq-label text-muted-foreground">{t("sops.detail.progressLabel")}</p>
            <p className="mt-2 flex items-baseline gap-1.5">
              <span className="sq-numeral text-[2.4rem] text-foreground">{pct}%</span>
            </p>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={doneSteps} aria-label={t("sops.detail.progressLabel")}>
              <div className="h-full rounded-full bg-gold transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
            </div>
            <p className="mt-2 text-sm text-muted-foreground" data-testid="sop-progress-text">{t("sops.hub.progress", { done: doneSteps, total })}</p>
            {total > 0 && doneSteps >= total && <p className="mt-2 text-sm font-medium text-success">{t("sops.detail.allDone")}</p>}
            <p className="mt-3 text-xs text-muted-foreground/90">{t("sops.detail.progressNote")}</p>
          </div>

          {sop.related.length > 0 && (
            <nav aria-labelledby="sop-related" className="space-y-3">
              <p id="sop-related" className="sq-label text-muted-foreground">{t("sops.detail.related")}</p>
              <ul className="space-y-2">
                {sop.related.map((r) => (
                  <li key={r.id}>
                    <Link href={`/sops/${r.id}`} className="group sq-card flex items-start gap-3 p-3.5 transition-colors hover:border-gold/50" data-testid="sop-related">
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-sm font-medium leading-snug text-foreground">{r.title}</p>
                        <AudienceBadge audience={r.audience} className="mt-2" />
                      </div>
                      <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground group-hover:text-foreground" aria-hidden="true" />
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </aside>
      </div>
    </article>
  );
}
