import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { LoadFailed } from "@/components/common/States";
import { apiJson } from "@/lib/apiClient";
import { downloadFile } from "@/lib/downloadFile";
import { t } from "@/i18n";
import { OwedList, type Owed } from "./OwedList";

/** One download per kind of record; `url` is where a section's file is made. */
export function BookDownloads({ url, sections }: { url: (section: string) => string; sections: string[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const get = async (s: string) => {
    setBusy(s);
    try {
      await downloadFile(url(s), `school-${s}.csv`);
    } catch {
      toast.error(t("records.books.failed"));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="flex flex-wrap gap-2">
      {sections.map((s) => (
        <Button key={s} type="button" variant="outline" size="sm" className="min-h-9" disabled={busy !== null} onClick={() => void get(s)} data-testid={`books-download-${s}`}>
          {busy === s ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />}
          {t(`records.books.sections.${s}`)}
        </Button>
      ))}
    </div>
  );
}

/**
 * Shown before a school is deleted: what it still owes (then it can't be), and
 * its money records to download. For its own admins and super admins.
 */
export function SchoolBeforeDeletion({ schoolId, onBlocked }: { schoolId: string; onBlocked?: (blocked: boolean) => void }) {
  const check = useQuery({
    queryKey: ["school-deletion-check", schoolId],
    queryFn: () => apiJson<{ owed: Owed[]; sections: string[]; keptYears: number | null }>(`/api/schools/${encodeURIComponent(schoolId)}/deletion-check`),
    staleTime: 0,
    gcTime: 0,
  });
  const owed = check.data?.owed.length ?? 0;
  useEffect(() => {
    onBlocked?.(owed > 0);
  }, [owed, onBlocked]);
  if (check.isError && !check.data) return <LoadFailed onRetry={() => void check.refetch()} />;
  if (!check.data) return null;
  const { sections, keptYears } = check.data;
  return (
    <div className="space-y-3">
      <OwedList owed={check.data.owed} of="school" />
      {sections.length > 0 && (
        <div className="space-y-2 rounded-lg border border-border p-3 text-sm" data-testid="books-before-deletion">
          <p className="font-semibold text-foreground">{t("records.books.title")}</p>
          <BookDownloads url={(s) => `/api/schools/${encodeURIComponent(schoolId)}/books/export?section=${s}`} sections={sections} />
          {keptYears !== null && <p className="text-xs text-muted-foreground">{t("records.books.note", { years: keptYears })}</p>}
        </div>
      )}
    </div>
  );
}
