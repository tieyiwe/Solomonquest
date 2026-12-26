import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, HelpCircle, XCircle, type LucideIcon } from "lucide-react";
import { LoadFailed, LoadingRows } from "@/components/common/States";
import { apiJson } from "@/lib/apiClient";
import { hasKey, t } from "@/i18n";
import { formatDateTime, formatNumber } from "@/i18n/format";

/** Console → Health (super admins only): what works and what doesn't. The API (lib/platformHealth.ts) says a state and a code; the sentences are ours. */
type State = "ok" | "attention" | "problem" | "unknown";
interface Item {
  id: string;
  state: State;
  code: string;
  at?: string | null;
  params?: Record<string, string | number>;
  list?: { name: string; state?: State; at?: string | null; day?: number; week?: number }[];
}
const LOOK: Record<State, { icon: LucideIcon; tone: string }> = {
  ok: { icon: CheckCircle2, tone: "text-success" },
  attention: { icon: AlertTriangle, tone: "text-warning" },
  problem: { icon: XCircle, tone: "text-destructive" },
  unknown: { icon: HelpCircle, tone: "text-muted-foreground" },
};
const ORDER: State[] = ["problem", "attention", "unknown", "ok"];

export default function PlatformHealth({ refreshKey }: { refreshKey: number }) {
  const q = useQuery({ queryKey: ["super-admin", "health"], queryFn: () => apiJson<{ checkedAt: string; items: Item[] }>("/api/super-admin/health"), staleTime: 0, retry: false });
  const { refetch } = q;
  useEffect(() => {
    if (refreshKey) void refetch();
  }, [refreshKey, refetch]);
  // Not an old picture under a failed look: that is when it matters.
  if (q.isError) {
    return (
      <div className="max-w-3xl space-y-3" data-testid="health-failed">
        <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm">{t("superAdmin.health.pageFailed")}</p>
        <LoadFailed onRetry={() => void refetch()} />
      </div>
    );
  }
  if (!q.data) return <LoadingRows />;
  const items = [...q.data.items].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  const problems = items.filter((i) => i.state === "problem").length;
  const attention = items.filter((i) => i.state === "attention").length;
  const worst: State = problems ? "problem" : attention ? "attention" : "ok";
  const { icon: Icon, tone } = LOOK[worst];
  return (
    <div className="max-w-3xl space-y-4" data-testid="health">
      <div className="flex items-start gap-3 rounded-lg border border-border bg-card p-4">
        <Icon className={`mt-0.5 h-6 w-6 shrink-0 ${tone}`} aria-hidden="true" />
        <div>
          <p className="font-medium text-foreground">{problems ? t("superAdmin.health.summary.problem", { count: problems }) : attention ? t("superAdmin.health.summary.attention", { count: attention }) : t("superAdmin.health.summary.ok")}</p>
          <p className="text-xs text-muted-foreground">{t("superAdmin.health.checkedAt", { date: formatDateTime(q.data.checkedAt) })}</p>
        </div>
      </div>
      {items.map((i) => (
        <HealthCard key={i.id} item={i} />
      ))}
      <p className="text-xs text-muted-foreground">{t("superAdmin.health.privacy")}</p>
    </div>
  );
}

const jobName = (n: string) => (hasKey(`superAdmin.health.jobNames.${n}`) ? t(`superAdmin.health.jobNames.${n}`) : n);

function HealthCard({ item }: { item: Item }) {
  const { icon: Icon, tone } = LOOK[item.state];
  const params: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(item.params ?? {})) params[k] = k === "count" || typeof v !== "number" ? v : formatNumber(v);
  return (
    <section className="rounded-lg border border-border bg-card p-4" data-testid={`health-${item.id}`} data-state={item.state} aria-labelledby={`health-${item.id}-t`}>
      <div className="flex items-start gap-3">
        <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${tone}`} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h2 id={`health-${item.id}-t`} className="flex flex-wrap items-center gap-x-2 text-sm font-medium text-foreground">
            {t(`superAdmin.health.${item.id}.title`)}
            <span className={`text-xs font-normal ${tone}`}>{t(`superAdmin.health.states.${item.state}`)}</span>
          </h2>
          <p className="mt-0.5 text-sm text-foreground/80">{t(`superAdmin.health.${item.id}.${item.code}`, params)}</p>
          {item.at && item.id !== "jobs" && <p className="mt-0.5 text-xs text-muted-foreground">{t(`superAdmin.health.${item.id}.last`, { date: formatDateTime(item.at) })}</p>}
          {!!item.list?.length && (item.id === "errors" ? <Errors list={item.list} /> : (
            <ul className="mt-2 space-y-1 text-xs">
              {item.list.map((x) => (
                <li key={x.name} className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
                  {x.state && <span className={LOOK[x.state].tone}>{t(`superAdmin.health.states.${x.state}`)}</span>}
                  <span className={item.id === "jobs" ? "text-foreground" : "break-all font-mono text-foreground"}>{item.id === "jobs" ? jobName(x.name) : x.name}</span>
                  {item.id === "jobs" && <span>{x.at ? t("superAdmin.health.jobs.last", { date: formatDateTime(x.at) }) : t("superAdmin.health.jobs.never")}</span>}
                </li>
              ))}
            </ul>
          ))}
        </div>
      </div>
    </section>
  );
}

function Errors({ list }: { list: NonNullable<Item["list"]> }) {
  return (
    <ul className="mt-2 divide-y divide-border text-xs">
      {list.map((x) => (
        <li key={x.name} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1.5">
          <span className="break-all font-mono text-foreground">{x.name === "other" ? t("superAdmin.health.errors.other") : x.name}</span>
          <span className="text-muted-foreground">{t("superAdmin.health.errors.counts", { day: formatNumber(x.day ?? 0), week: formatNumber(x.week ?? 0) })}{x.at && ` · ${formatDateTime(x.at)}`}</span>
        </li>
      ))}
    </ul>
  );
}
