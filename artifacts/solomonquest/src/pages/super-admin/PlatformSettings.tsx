import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Construction } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { LoadFailed, LoadingRows } from "@/components/common/States";
import { apiJson } from "@/lib/apiClient";
import { loadPlatformStatus, usePlatformView } from "@/lib/platformStatus";
import { t } from "@/i18n";
import { formatDateTime } from "@/i18n/format";
import { NumberSetting, saveSetting, SettingCard, type SettingsMeta } from "./SettingCard";

/**
 * Console → Platform Settings (super admins, and supervisors with
 * platform_settings.manage; maintenance mode super admins only). What each
 * one does is decided by the API: lib/platformControls.ts.
 */
interface Settings extends SettingsMeta {
  maxSchoolsPerAdmin: number;
  maxStudentsPerSchool: number;
  maxCoursesPerSchool: number;
  maxInvitationsPerDay: number;
  allowSchoolRegistration: boolean;
  maintenanceMode: { mode: boolean; message: string };
}
const URL = "/api/super-admin/platform-settings";
const LIMITS = [
  ["maxSchoolsPerAdmin", "superAdmin.maxSchoolsPerAdmin", "superAdmin.controls.maxSchoolsHint", 100],
  ["maxStudentsPerSchool", "superAdmin.maxStudentsPerSchool", "superAdmin.controls.maxStudentsHint", 1_000_000],
  ["maxCoursesPerSchool", "superAdmin.maxCoursesPerSchool", "superAdmin.controls.maxCoursesHint", 100_000],
  ["maxInvitationsPerDay", "superAdmin.maxInvitationsPerDay", "superAdmin.controls.maxInvitationsHint", 100_000],
] as const;
export const onOff = (v: unknown): string => t(v ? "superAdmin.controls.on" : "superAdmin.controls.off");
const MESSAGE_MAX = 500;

export default function PlatformSettings({ isSuper, refreshKey }: { isSuper: boolean; refreshKey: number }) {
  const q = useQuery({ queryKey: ["super-admin", "platform-settings"], queryFn: () => apiJson<Settings>(URL), staleTime: 0 });
  const { refetch } = q;
  useEffect(() => {
    if (refreshKey) void refetch();
  }, [refreshKey, refetch]);
  const save = async (key: string, value: unknown) => {
    const ok = await saveSetting(URL, key, value);
    if (ok) await refetch();
    return ok;
  };
  if (q.data === undefined) return q.isError ? <LoadFailed onRetry={() => void refetch()} /> : <LoadingRows />;
  const s = q.data;
  return (
    <div className="max-w-2xl space-y-4">
      {LIMITS.map(([key, title, hint, max]) => (
        <NumberSetting key={key} name={key} title={t(title)} hint={t(hint)} range={{ min: 1, max, zero: true }} value={s[key]} info={s} onSave={(v) => save(key, v)} />
      ))}
      <SettingCard name="allowSchoolRegistration" title={t("superAdmin.allowSchoolRegistration")} hint={t("superAdmin.controls.registrationHint")} info={s} old={onOff}>
        <Toggle name="allowSchoolRegistration" on={s.allowSchoolRegistration} onChange={(v) => save("allowSchoolRegistration", v)} />
      </SettingCard>
      {isSuper ? (
        <Maintenance s={s} save={save} />
      ) : (
        <p className="text-xs text-muted-foreground">{t("superAdmin.controls.maintenanceSuperOnly")}</p>
      )}
    </div>
  );
}

/** A switch that is saved as it is flipped, and flips back when that fails. */
export function Toggle({ name, on, onChange }: { name: string; on: boolean; onChange: (v: boolean) => Promise<boolean> }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex items-center gap-3">
      <Switch
        checked={on}
        disabled={busy}
        aria-labelledby={`setting-${name}`}
        onCheckedChange={(v) => {
          setBusy(true);
          void onChange(v).finally(() => setBusy(false));
        }}
      />
      <span className="text-sm text-foreground">{onOff(on)}</span>
    </div>
  );
}

function Maintenance({ s, save }: { s: Settings; save: (key: string, value: unknown) => Promise<boolean> }) {
  const { mode, message } = s.maintenanceMode;
  const [text, setText] = useState(message);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(message), [message]);
  const put = async (on: boolean) => {
    setBusy(true);
    await save("maintenanceMode", { mode: on, message: text.trim() });
    setBusy(false);
  };
  return (
    <SettingCard name="maintenanceMode" title={t("superAdmin.maintenanceMode")} hint={t("superAdmin.controls.maintenanceHint")} info={s} old={(v) => onOff((v as { mode?: unknown } | null)?.mode === true)}>
      <div className="space-y-3">
        <p className={`inline-block rounded-full px-2.5 py-1 text-xs font-medium ${mode ? "bg-warning/15 text-foreground" : "bg-muted text-muted-foreground"}`} data-testid="maintenance-state">
          {t(mode ? "superAdmin.controls.maintenanceIsOn" : "superAdmin.controls.maintenanceIsOff")}
        </p>
        <div className="space-y-1">
          <Label htmlFor="maintenance-message">{t("superAdmin.controls.maintenanceMessage")}</Label>
          <Textarea id="maintenance-message" value={text} maxLength={MESSAGE_MAX} rows={3} onChange={(e) => setText(e.target.value)} placeholder={t("superAdmin.controls.maintenanceMessageExample")} />
          <p className="text-xs text-muted-foreground">{t("superAdmin.controls.maintenanceMessageHint")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {mode ? (
            <>
              <Button size="sm" disabled={busy} onClick={() => void put(false)}>{t("superAdmin.controls.turnOff")}</Button>
              {text.trim() !== message && <Button size="sm" variant="outline" disabled={busy} onClick={() => void put(true)}>{t("superAdmin.controls.saveMessage")}</Button>}
            </>
          ) : (
            <Button size="sm" variant="destructive" disabled={busy} onClick={() => setAsking(true)}>{t("superAdmin.controls.turnOn")}</Button>
          )}
        </div>
      </div>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("superAdmin.controls.maintenanceAskTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("superAdmin.controls.maintenanceAskBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void put(true)}>{t("superAdmin.controls.turnOn")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingCard>
  );
}

/** On every page of the console while the platform is closed, so nobody forgets it. */
export function MaintenanceNotice({ onOpen }: { onOpen: (() => void) | null }) {
  const m = usePlatformView().status.maintenance;
  useEffect(() => {
    void loadPlatformStatus(true);
    const timer = window.setInterval(() => void loadPlatformStatus(true), 5 * 60_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!m) return null;
  return (
    <div role="status" data-testid="maintenance-on" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-foreground">
      <Construction className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      <span className="min-w-0 flex-1 basis-60">{m.since ? t("superAdmin.controls.noticeSince", { date: formatDateTime(m.since) }) : t("superAdmin.controls.notice")}</span>
      {onOpen && <Button size="sm" variant="outline" onClick={onOpen}>{t("superAdmin.controls.noticeOpen")}</Button>}
    </div>
  );
}
