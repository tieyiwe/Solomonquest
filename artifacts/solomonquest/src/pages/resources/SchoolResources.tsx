import { useEffect, useMemo, useState } from "react";
import { useSearch } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, File, FileText, Film, FolderOpen, Image, Link2, Search, type LucideIcon } from "lucide-react";
import { RoleLayout } from "@/components/layout/RoleLayout";
import { EmptyState, LoadFailed } from "@/components/common/States";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/AuthContext";
import { authedApi } from "@/lib/authedApi";
import { categoryLabel } from "@/lib/resourceCategories";
import { cn } from "@/lib/utils";
import { formatDate } from "@/i18n/format";
import { t } from "@/i18n";

/**
 * What the school shares (admin: Resources), for the people it is shared
 * with. The API decides which ones they get. A "New school resource" notice
 * opens it here: ?open=<id> puts that one first and marks it.
 */
interface Resource {
  id: string;
  title: string;
  description: string | null;
  category: string | null;
  file_type: string | null;
  file_url: string | null;
  uploaded_by: string | null;
  created_at: string;
}

const ICONS: Record<string, LucideIcon> = { link: Link2, document: FileText, image: Image, video: Film };

export default function SchoolResources() {
  const { user } = useAuth();
  const wanted = new URLSearchParams(useSearch()).get("open");
  const [q, setQ] = useState("");
  const { data, isLoading, isError, refetch } = useQuery<Resource[]>({
    queryKey: ["school-resources", user?.schoolId, user?.role],
    queryFn: () => authedApi<Resource[]>("/school-resources"),
    enabled: !!user?.schoolId,
  });
  // A notice opened while this page is already up: the new one isn't in the list yet.
  useEffect(() => { if (wanted) void refetch(); }, [wanted, refetch]);

  const shown = useMemo(() => {
    const words = q.trim().toLowerCase();
    const list = (data ?? []).filter((r) => !words || `${r.title} ${r.description ?? ""}`.toLowerCase().includes(words));
    return [...list.filter((r) => r.id === wanted), ...list.filter((r) => r.id !== wanted)];
  }, [data, q, wanted]);
  const missing = !!wanted && !!data && !data.some((r) => r.id === wanted);

  const opened = (id: string) => {
    void authedApi(`/school-resources/${id}/download`, { method: "POST" }).catch(() => undefined); // only a count
  };

  return (
    <RoleLayout>
      <div className="mx-auto max-w-4xl space-y-6">
        <header>
          <h1 className="text-2xl font-bold text-foreground">{t("schoolResources.title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("schoolResources.intro")}</p>
        </header>
        {missing && <p role="status" className="rounded-lg border bg-muted/50 px-4 py-3 text-sm" data-testid="resource-gone">{t("schoolResources.gone")}</p>}
        {(data?.length ?? 0) > 5 && (
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input className="pl-9" aria-label={t("schoolResources.search")} placeholder={t("schoolResources.search")} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        )}
        {isLoading ? (
          <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>
        ) : isError && !data ? (
          <LoadFailed onRetry={() => void refetch()} />
        ) : !shown.length ? (
          <EmptyState icon={FolderOpen} title={t(q ? "schoolResources.noMatch" : "schoolResources.none")} description={q ? undefined : t("schoolResources.noneDesc")} />
        ) : (
          <ul className="space-y-3">
            {shown.map((r) => {
              const Icon = ICONS[r.file_type ?? ""] ?? File;
              const mine = r.id === wanted;
              return (
                <li key={r.id}>
                  <Card data-testid={mine ? "resource-wanted" : "resource"} className={cn(mine && "border-primary ring-1 ring-primary")}>
                    <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><Icon className="h-5 w-5" aria-hidden="true" /></div>
                        <div className="min-w-0 flex-1 break-words">
                          {mine && <Badge className="mb-1">{t("schoolResources.new")}</Badge>}
                          <h2 className="text-sm font-semibold leading-snug text-foreground">{r.title}</h2>
                          {r.description && <p className="mt-0.5 whitespace-pre-line text-sm text-muted-foreground">{r.description}</p>}
                          <p className="mt-1 text-xs text-muted-foreground">
                            {[r.category && categoryLabel(r.category), formatDate(r.created_at), r.uploaded_by && t("schoolResources.by", { name: r.uploaded_by })].filter(Boolean).join(" · ")}
                          </p>
                        </div>
                      </div>
                      {r.file_url && (
                        <Button asChild variant={mine ? "default" : "outline"} className="w-full sm:w-auto">
                          <a href={r.file_url} target="_blank" rel="noopener noreferrer" onClick={() => opened(r.id)} aria-label={`${t("schoolResources.open")}: ${r.title}`}>
                            <ExternalLink className="mr-2 h-4 w-4" aria-hidden="true" />
                            {t("schoolResources.open")}
                          </a>
                        </Button>
                      )}
                    </CardContent>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </RoleLayout>
  );
}
