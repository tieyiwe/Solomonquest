import { useState } from "react";
import { ShieldQuestion } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { apiJson, ApiError } from "@/lib/apiClient";
import { helpError } from "@/lib/helpSession";
import { t } from "@/i18n";
import type { Watch } from "./useHelped";

export async function answerHelper(id: string, area: string, allow: boolean): Promise<void> {
  try {
    await apiJson(`/api/help/sessions/${id}/answer`, { method: "POST", json: { area, allow } });
  } catch (err) {
    const code = err instanceof ApiError ? (err.body as { code?: string } | null)?.code : undefined;
    toast.error(helpError(code) ?? (err as Error).message);
  }
}

/** "May I open Payments?" — the person being helped says yes or no. */
export function AskedFor({ id, name, grants, onAnswered }: { id: string; name: string; grants: Watch["grants"]; onAnswered: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const asked = grants.filter((g) => g.status === "asked");
  if (!asked.length) return null;
  const say = async (area: string, allow: boolean) => {
    setBusy(area);
    await answerHelper(id, area, allow);
    setBusy(null);
    onAnswered();
  };
  return (
    <div className="space-y-2" role="alertdialog" aria-label={t("helpSessions.asked.title", { name })}>
      {asked.map((g) => (
        <div key={g.area} data-testid={`help-asked-${g.area}`} className="rounded-lg border border-warning/40 bg-card p-3 text-foreground shadow-sm">
          <p className="flex items-start gap-2 text-sm font-medium">
            <ShieldQuestion size={18} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
            <span>{t(g.area === "delete" ? "helpSessions.asked.delete" : "helpSessions.asked.open", { name, area: t(`helpSessions.areas.${g.area}.name`) })}</span>
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{t(`helpSessions.areas.${g.area}.about`)}</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Button variant="outline" disabled={busy === g.area} onClick={() => void say(g.area, false)} data-testid={`help-refuse-${g.area}`}>{t("helpSessions.asked.no")}</Button>
            <Button disabled={busy === g.area} onClick={() => void say(g.area, true)} data-testid={`help-allow-${g.area}`}>{t(g.area === "delete" ? "helpSessions.asked.once" : "helpSessions.asked.yes")}</Button>
          </div>
        </div>
      ))}
    </div>
  );
}
