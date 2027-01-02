import { LoadFailed } from "@/components/common/States";
import { okJson } from "@/lib/okJson";
import { useEffect, useState } from "react";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { supabase } from "@/lib/supabase";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ArrowLeft, History, ChevronLeft, ChevronRight } from "lucide-react";
import { Link } from "wouter";
import { EmptyState } from "@/components/common/States";
import { t } from "@/i18n";
import { formatDateTime } from "@/i18n/format";
import { auditActionLabel, auditRoles, isEnglish, roleText } from "./i18nHelpers";
import { BackLink } from "@/components/layout/BackLink";
import { useLatest } from "@/lib/latest";

interface AuditEntry {
  id: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  targetName: string | null;
  metadata: Record<string, unknown> | null;
  performedBy: string | null;
  performerName: string;
  performerRole: string;
  /** Made in a help session: the helper, and the account they worked in. */
  help: { helper: string; account: string } | null;
  /** Made during "View as" or Test Mode: who was at the keyboard, and in whose account. */
  viewAs?: { helper: string; account: string } | null;
  createdAt: string;
}

const PAGE_SIZE = 50;

async function apiFetch(path: string) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return fetch(path, {
    headers: { Authorization: `Bearer ${session?.access_token ?? ""}` },
  });
}



function actionLabel(action: string) {
  const known = auditActionLabel(action, { inEnglish: action.startsWith("user.role") });
  if (known) return known;
  return action
    .split(".")
    .join(" ")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function actionBadgeClass(action: string) {
  if (action.includes("delete") || action.includes("danger")) return "bg-destructive/10 text-destructive border-destructive/30";
  if (action.includes("password") || action.includes("role")) return "bg-warning/10 text-warning border-warning/30";
  if (action.includes("invitation")) return "bg-primary/10 text-primary border-primary/30";
  if (action.includes("login") || action.includes("logout")) return "bg-muted text-muted-foreground border-border";
  return "bg-chart-5/10 text-chart-5 border-chart-5/30";
}

export default function AdminAuditLog() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [actions, setActions] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [page, setPage] = useState(0);
  const [actionFilter, setActionFilter] = useState<string>("all");
  const [actorSearch, setActorSearch] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  useEffect(() => {
    apiFetch("/api/activity-log/actions")
      .then((res) => (res.ok ? res.json() : []))
      .then(setActions)
      .catch(() => {});
  }, []);

  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const latest = useLatest();
  useEffect(() => {
    const stillWanted = latest();
    setIsLoading(true);
    setFailed(false);
    const params = new URLSearchParams({
      limit: String(PAGE_SIZE),
      offset: String(page * PAGE_SIZE),
    });
    if (actionFilter !== "all") params.set("action", actionFilter);
    if (fromDate) params.set("from", new Date(fromDate + "T00:00:00").toISOString());
    if (toDate) params.set("to", new Date(toDate + "T23:59:59").toISOString());

    apiFetch(`/api/activity-log?${params.toString()}`)
      .then(okJson)
      .then((data) => {
        if (!stillWanted()) return;
        setEntries(data.entries ?? []);
        setTotal(data.total ?? 0);
      })
      .catch(() => { if (stillWanted()) setFailed(true); })
      .finally(() => { if (stillWanted()) setIsLoading(false); });
  }, [page, actionFilter, fromDate, toDate, attempt, latest]);

  // Actor name search is applied client-side against the current page —
  // the backend doesn't index performer names, only ids.
  const visibleEntries = actorSearch.trim()
    ? entries.filter((e) => [e.performerName, e.help?.helper, e.help?.account, e.viewAs?.helper].join("\n").toLowerCase().includes(actorSearch.trim().toLowerCase()))
    : entries;

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <AdminLayout>
      <BackLink href="/dashboard/admin" label={t("admin.audit.backToDashboard")} />
      <div className="space-y-6">
        <div>
          <h1>{t("admin.audit.title")}
          </h1>
          <p className="text-muted-foreground mt-0.5">
            {t("admin.audit.subtitle")}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 sm:items-end flex-wrap">
          <div className="space-y-1.5">
            <label htmlFor="audit-action" className="text-xs font-medium text-muted-foreground">{t("admin.audit.action")}</label>
            <Select
              value={actionFilter}
              onValueChange={(v) => {
                setActionFilter(v);
                setPage(0);
              }}
            >
              <SelectTrigger id="audit-action" className="w-[220px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("admin.audit.allActions")}</SelectItem>
                {actions.map((a) => (
                  <SelectItem key={a} value={a}>
                    {actionLabel(a)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="audit-actor" className="text-xs font-medium text-muted-foreground">{t("admin.audit.actorName")}</label>
            <Input
              id="audit-actor"
              className="w-[200px]"
              placeholder={t("admin.audit.searchByName")}
              value={actorSearch}
              onChange={(e) => setActorSearch(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="audit-from" className="text-xs font-medium text-muted-foreground">{t("admin.audit.from")}</label>
            <Input
              id="audit-from"
              type="date"
              className="w-[160px]"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(0);
              }}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="audit-to" className="text-xs font-medium text-muted-foreground">{t("admin.audit.to")}</label>
            <Input
              id="audit-to"
              type="date"
              className="w-[160px]"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(0);
              }}
            />
          </div>
          {(actionFilter !== "all" || actorSearch || fromDate || toDate) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setActionFilter("all");
                setActorSearch("");
                setFromDate("");
                setToDate("");
                setPage(0);
              }}
            >
              {t("admin.audit.clearFilters")}
            </Button>
          )}
        </div>

        <Card className="border-0 shadow-sm">
          <CardContent className="p-0">
            {isLoading ? (
              <div className="p-4 space-y-3">
                {[1, 2, 3, 4, 5].map((i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            ) : failed ? (
              <LoadFailed onRetry={() => setAttempt((n) => n + 1)} className="m-4" />
            ) : visibleEntries.length === 0 ? (
              <EmptyState compact icon={History} title={t("admin.audit.emptyTitle")} description={t("admin.audit.emptyDesc")} className="m-4" />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/30">
                    <TableHead className="font-semibold">{t("admin.audit.action")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.audit.target")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.audit.performedBy")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.audit.when")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleEntries.map((entry) => (
                    <TableRow key={entry.id} className="hover:bg-muted/30">
                      <TableCell>
                        <Badge className={`border text-xs ${actionBadgeClass(entry.action)}`}>
                          {actionLabel(entry.action)}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm">
                        {entry.targetName ?? (entry.action === "user.role_switched" ? entry.performerName : entry.targetId) ?? <span className="text-muted-foreground">—</span>}
                        {auditRoles(entry.action, entry.metadata) && <span className="block text-xs text-muted-foreground" data-testid="audit-roles">{auditRoles(entry.action, entry.metadata)}</span>}
                      </TableCell>
                      <TableCell className="text-sm">
                        {entry.performerName}
                        {entry.performerRole && (
                          <span className="text-xs text-muted-foreground ml-1.5 capitalize">
                            ({isEnglish() ? entry.performerRole.replace("_", " ") : roleText(entry.performerRole)})
                          </span>
                        )}
                        {entry.help && <span className="block text-xs text-muted-foreground" data-testid="audit-help">{t("helpSessions.log.who", { helper: entry.help.helper, helped: entry.help.account })}</span>}
                        {entry.viewAs && <span className="block text-xs text-muted-foreground" data-testid="audit-view-as">{t("layout.impersonation.doneBy", { viewer: entry.viewAs.helper || "?", name: entry.viewAs.account })}</span>}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatDateTime(entry.createdAt)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        {!isLoading && total > PAGE_SIZE && (
          <div className="flex items-center justify-between">
            <p className="text-xs text-muted-foreground">
              {t("admin.audit.pageInfo", { page: page + 1, pages: totalPages, total })}
            </p>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" aria-label={t("admin.audit.previousPage")} disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                aria-label={t("admin.audit.nextPage")}
                disabled={page + 1 >= totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
