import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Archive } from "lucide-react";
import { EmptyState, LoadFailed, LoadingRows } from "@/components/common/States";
import { Button } from "@/components/ui/button";
import { apiJson } from "@/lib/apiClient";
import { formatDate } from "@/i18n/format";
import { t } from "@/i18n";

/** The kept books of a deleted school (api-server lib/schoolRecords.ts). */
export interface KeptSchool {
  id: string;
  schoolName: string;
  ownerName: string | null;
  deletedAt: string;
  keptUntil: string;
  counts: Record<string, number>;
  totals: ({ currency: string } & Record<string, number | string>)[];
}

/** One's own (`mine`), or every school's (super admins). */
export const useKeptRecords = (of: "mine" | "all", enabled = true) =>
  useQuery({ queryKey: ["school-records", of], enabled, queryFn: () => apiJson<KeptSchool[]>(of === "all" ? "/api/super-admin/school-records" : "/api/me/school-records"), retry: 1 });

export function KeptRecordsList({ of }: { of: "mine" | "all" }) {
  const list = useKeptRecords(of);
  if (list.isError && !list.data) return <LoadFailed onRetry={() => void list.refetch()} />;
  if (!list.data) return <LoadingRows rows={2} />;
  if (!list.data.length) return <EmptyState compact icon={Archive} title={t("records.kept.none")} />;
  const years = new Date(list.data[0].keptUntil).getUTCFullYear() - new Date(list.data[0].deletedAt).getUTCFullYear();
  return (
    <div className="space-y-3">
    <p className="text-sm text-muted-foreground">{t(of === "all" ? "records.kept.leadAll" : "records.kept.lead", { years })}</p>
    <ul className="space-y-3" data-testid="kept-records">
      {list.data.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-4">
          <div className="min-w-0 flex-1 basis-56">
            <p className="break-words font-medium text-foreground">{r.schoolName}</p>
            <p className="break-words text-sm text-muted-foreground">
              {t("records.kept.deleted", { date: formatDate(r.deletedAt) })} · {t("records.kept.until", { date: formatDate(r.keptUntil) })}
              {of === "all" && r.ownerName ? ` · ${t("records.kept.owner", { name: r.ownerName })}` : ""}
            </p>
          </div>
          <Button asChild variant="outline" size="sm" className="min-h-9">
            <Link href={`/school-records?id=${r.id}`} data-testid="kept-records-open">{t("records.kept.open")}</Link>
          </Button>
        </li>
      ))}
    </ul>
    </div>
  );
}

/** The profile and the no-school page link to them only for someone who has some. */
export function useHasKeptRecords(enabled = true): boolean {
  return (useKeptRecords("mine", enabled).data?.length ?? 0) > 0;
}
