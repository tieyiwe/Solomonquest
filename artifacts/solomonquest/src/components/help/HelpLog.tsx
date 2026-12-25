import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { apiJson } from "@/lib/apiClient";
import { t } from "@/i18n";
import { formatDateTime, formatTime } from "@/i18n/format";
import type { HelpAction } from "./useHelped";

interface LogRow {
  id: string; kind: "request" | "offer"; category: string | null; status: string; startedBy: string; helped: string; helper: string;
  createdAt: string; startedAt: string | null; endedAt: string | null; endedReason: string | null; outcome: "solved" | "pending" | null; actions: HelpAction[];
}
interface Page { more: boolean; sessions: LogRow[] }

function state(r: LogRow): string {
  if (r.status === "active") return t("helpSessions.log.running");
  if (r.status !== "ended") return t("helpSessions.log.waiting");
  if (!r.startedAt) return t(`helpSessions.ended.${r.endedReason ?? "stopped"}`);
  return t(`helpSessions.outcome.${r.outcome ?? "unmarked"}`);
}

/** For the school's admins: every help session, who started it, who helped whom, and each thing that was changed. */
export function HelpLog() {
  const q = useInfiniteQuery({
    queryKey: ["help-log"],
    initialPageParam: "",
    queryFn: ({ pageParam }) => apiJson<Page>(`/api/help/log${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ""}`),
    getNextPageParam: (p: Page) => (p.more ? p.sessions[p.sessions.length - 1]?.createdAt : undefined),
  });
  const rows = q.data?.pages.flatMap((p) => p.sessions) ?? [];
  return (
    <Card data-testid="help-log">
      <CardHeader>
        <CardTitle className="text-lg">{t("helpSessions.log.title")}</CardTitle>
        <p className="text-sm text-muted-foreground">{t("helpSessions.log.about")}</p>
      </CardHeader>
      <CardContent>
        {q.isError && !q.data ? <p role="alert" className="text-sm text-destructive">{t("helpSessions.loadFailed")} <button type="button" className="underline" onClick={() => void q.refetch()}>{t("helpSessions.tryAgain")}</button></p>
          : !q.data ? <Skeleton className="h-24 w-full" />
          : !rows.length ? <p className="text-sm text-muted-foreground">{t("helpSessions.log.empty")}</p>
          : (
            <ul className="divide-y divide-border">
              {rows.map((r) => (
                <li key={r.id} className="space-y-1 py-3" data-testid="help-log-row">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="min-w-0 break-words text-sm font-medium">{t("helpSessions.log.who", { helper: r.helper, helped: r.helped })}</p>
                    <Badge variant={r.outcome === "solved" ? "default" : "secondary"}>{state(r)}</Badge>
                  </div>
                  <p className="break-words text-xs text-muted-foreground">
                    {t(r.kind === "request" ? "helpSessions.log.asked" : "helpSessions.log.offered", { name: r.startedBy })} · {formatDateTime(r.createdAt)}
                    {r.category ? ` · ${t(`helpSessions.categories.${r.category}`)}` : ""}
                    {r.startedAt && r.endedAt ? ` · ${formatTime(r.startedAt)}–${formatTime(r.endedAt)}` : ""}
                  </p>
                  {r.startedAt ? (
                    r.actions.length ? (
                      <details className="group">
                        <summary className="flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-primary max-sm:min-h-11"><ChevronDown size={14} className="transition-transform group-open:rotate-180" aria-hidden="true" /> {t("helpSessions.log.changes", { count: r.actions.length })}</summary>
                        <ul className="mt-1 divide-y divide-border rounded-md bg-muted px-3">
                          {r.actions.map((a) => (
                            <li key={a.id} className="flex justify-between gap-3 py-2 text-sm">
                              <span className="min-w-0 break-words">{r.helper} · {t(`superAdmin.assist.areas.${a.area}`)}: {t(`superAdmin.assist.verbs.${a.verb}`)}{a.failed ? <span className="block text-xs text-destructive">{t("helpSessions.live.failed")}</span> : null}</span>
                              <span className="shrink-0 text-xs text-muted-foreground">{formatTime(a.at)}</span>
                            </li>
                          ))}
                        </ul>
                      </details>
                    ) : <p className="text-xs text-muted-foreground">{t("helpSessions.live.noChanges")}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        {q.hasNextPage ? <Button variant="outline" className="mt-3 w-full" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t("helpSessions.log.older")}</Button> : null}
      </CardContent>
    </Card>
  );
}
