import { useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, X } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { apiJson } from "@/components/accounting/shared";
import { isInsideSchool } from "@/lib/viewOnly";
import { formatRelative } from "@/i18n/format";
import { t } from "@/i18n";

export const ASSIST_NOTICE_KEY = ["assist-notice"];

/**
 * "Assistance completed" on the admin dashboard, for 3 days after a super
 * admin left the school (School assist), until this admin dismisses it.
 */
export function AssistDoneNotice() {
  const { user } = useAuth();
  const storeKey = `sq_assist_done:${user?.id ?? ""}`;
  const [gone, setGone] = useState<string | null>(() => {
    try {
      return localStorage.getItem(storeKey);
    } catch {
      return null;
    }
  });
  const { data } = useQuery({
    queryKey: ASSIST_NOTICE_KEY,
    queryFn: () => apiJson<{ notice: { id: string; endedAt: string; changes: number } | null }>("/api/admin/assist-notice"),
    enabled: user?.role === "admin" && !isInsideSchool(),
    refetchOnWindowFocus: true,
    retry: false,
  });
  const n = data?.notice;
  if (!n || gone === n.id) return null;
  return (
    <div role="status" className="flex items-start gap-3 rounded-xl border border-success/40 bg-success/10 p-4" data-testid="assist-done">
      <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="break-words font-semibold text-foreground">{t("admin.assistDone.title")}</p>
        <p className="mt-0.5 break-words text-foreground/80">
          {t("admin.assistDone.body", { when: formatRelative(n.endedAt) })}
          {n.changes ? ` ${t("admin.assistDone.changes", { count: n.changes })}` : ""}{" "}
          <Link href="/dashboard/admin/audit-log" className="font-medium text-primary underline underline-offset-2">{t("admin.assistDone.see")}</Link>
        </p>
      </div>
      <button
        type="button"
        aria-label={t("admin.assistDone.dismiss")}
        onClick={() => {
          setGone(n.id);
          try {
            localStorage.setItem(storeKey, n.id);
          } catch {
            /* shown again next time */
          }
        }}
        className="-mr-2 -mt-2 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
        data-testid="assist-done-dismiss"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
