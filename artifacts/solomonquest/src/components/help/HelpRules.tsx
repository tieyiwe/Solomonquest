import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Lock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { apiJson } from "@/lib/apiClient";
import { t } from "@/i18n";

type Rule = "open" | "ask" | "closed";
interface Rules { enabled: boolean; teachersHelp: boolean; adminsOffer: boolean; maxMinutes: number; areas: Record<string, Rule>; alwaysAsk: string[] }
const KEY = ["help-settings"];
const AREAS = ["learning", "records", "people", "settings", "account", "money", "messages", "delete"];

/** The school's rules for help sessions (admins): saved as soon as one is changed. */
export function HelpRules() {
  const qc = useQueryClient();
  const { data: rules, isError } = useQuery({ queryKey: KEY, queryFn: () => apiJson<Rules>("/api/help/settings") });
  const [saving, setSaving] = useState<string | null>(null);
  if (isError && !rules) return null;
  if (!rules) return <Skeleton className="h-64 w-full" />;
  const save = async (key: string, change: Partial<Rules>) => {
    setSaving(key);
    try {
      qc.setQueryData(KEY, await apiJson<Rules>("/api/help/settings", { method: "PUT", json: change }));
      void qc.invalidateQueries({ queryKey: ["help-sessions"] });
      toast.success(t("helpSessions.rules.saved"), { id: "help-rules" });
    } catch {
      toast.error(t("helpSessions.rules.failed"));
    } finally {
      setSaving(null);
    }
  };
  const toggle = (key: "enabled" | "teachersHelp" | "adminsOffer") => (
    <div className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0">
        <Label htmlFor={`help-${key}`} className="text-sm font-medium">{t(`helpSessions.rules.${key}`)}</Label>
        <p className="mt-0.5 text-xs text-muted-foreground">{t(`helpSessions.rules.${key}About`)}</p>
      </div>
      <Switch id={`help-${key}`} data-testid={`help-${key}`} checked={rules[key]} disabled={saving === key || (key !== "enabled" && !rules.enabled)} onCheckedChange={(v) => void save(key, { [key]: v })} />
    </div>
  );
  return (
    <Card data-testid="help-rules">
      <CardHeader>
        <CardTitle className="text-lg">{t("helpSessions.rules.title")}</CardTitle>
        <p className="text-sm text-muted-foreground">{t("helpSessions.rules.about")}</p>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="divide-y divide-border">
          {toggle("enabled")}
          {toggle("teachersHelp")}
          {toggle("adminsOffer")}
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <Label htmlFor="help-minutes" className="text-sm font-medium">{t("helpSessions.rules.length")}</Label>
            <Select value={String(rules.maxMinutes)} onValueChange={(v) => void save("minutes", { maxMinutes: Number(v) })} disabled={!rules.enabled || saving === "minutes"}>
              <SelectTrigger id="help-minutes" className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>{[...new Set([15, 30, 60, 90, 120, rules.maxMinutes])].sort((a, b) => a - b).map((m) => <SelectItem key={m} value={String(m)}>{t("helpSessions.rules.minutes", { count: m })}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>
        <div>
          <h3 className="text-sm font-semibold">{t("helpSessions.rules.areasTitle")}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("helpSessions.rules.areasAbout")}</p>
          <ul className="mt-2 divide-y divide-border">
            {AREAS.map((a) => (
              <li key={a} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <div className="min-w-0">
                  <Label htmlFor={`help-area-${a}`} className="text-sm font-medium">{t(`helpSessions.areas.${a}.name`)}</Label>
                  <p className="text-xs text-muted-foreground">{t(`helpSessions.areas.${a}.about`)}</p>
                </div>
                <Select value={rules.areas[a]} onValueChange={(v) => void save(a, { areas: { [a]: v as Rule } })} disabled={!rules.enabled || saving === a}>
                  <SelectTrigger id={`help-area-${a}`} data-testid={`help-area-${a}`} className="w-full shrink-0 sm:w-56"><SelectValue /></SelectTrigger>
                  <SelectContent>{(["open", "ask", "closed"] as Rule[]).filter((r) => r !== "open" || !rules.alwaysAsk.includes(a)).map((r) => <SelectItem key={r} value={r}>{t(`helpSessions.rules.${r}`)}</SelectItem>)}</SelectContent>
                </Select>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex items-start gap-2 rounded-lg bg-muted p-3 text-xs text-muted-foreground">
          <Lock size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          <p>{t("helpSessions.rules.never")}</p>
        </div>
      </CardContent>
    </Card>
  );
}
