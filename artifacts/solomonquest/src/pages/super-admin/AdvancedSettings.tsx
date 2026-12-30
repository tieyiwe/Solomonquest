import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bot, Info, Lock, Mail, SlidersHorizontal, ToggleLeft, UploadCloud, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { LoadFailed, LoadingRows } from "@/components/common/States";
import { apiJson } from "@/lib/apiClient";
import { t } from "@/i18n";
import { NumberSetting, saveSetting, SettingCard, type SettingsMeta } from "./SettingCard";

/** Console → Advanced Settings (super admins only). What each one does: API lib/platformControls.ts, lib/idleLock.ts. */
interface Settings extends SettingsMeta {
  sessionTimeoutMinutes: number;
  passwordMinLength: number;
  maxUploadSizeMb: number;
  aiMessagesPer10Min: number;
  aiPersonSharePercent: number;
  peopleAlertFrom: number;
  defaultEnabledFeatures: Record<string, boolean>;
  supportEmail: string;
  integrations: { smtpConfigured: boolean; stripeConfigured: boolean };
}
const URL = "/api/super-admin/advanced-settings";
const FEATURES = ["chat", "video_calls", "forum", "ai_agent", "custom_domain", "notes", "tuition"];

export default function AdvancedSettings({ refreshKey }: { refreshKey: number }) {
  const q = useQuery({ queryKey: ["super-admin", "advanced-settings"], queryFn: () => apiJson<Settings>(URL), staleTime: 0 });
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
    <div className="max-w-2xl space-y-8">
      <Group icon={Bot} title={t("superAdmin.integrations")}>
        <div className="flex flex-wrap gap-3">
          {([["SMTP", s.integrations.smtpConfigured], ["Stripe", s.integrations.stripeConfigured]] as const).map(([name, on]) => (
            <span key={name} className={`rounded-full border px-3 py-1.5 text-xs ${on ? "border-success/30 bg-success/10 text-success" : "border-input bg-muted text-muted-foreground"}`}>
              {t(on ? "superAdmin.integrationConnected" : "superAdmin.integrationNotConfigured", { name })}
            </span>
          ))}
        </div>
      </Group>

      <Group icon={SlidersHorizontal} title={t("superAdmin.general")}>
        <SupportEmail s={s} save={save} />
      </Group>

      <Group icon={Lock} title={t("superAdmin.security")}>
        <NumberSetting name="sessionTimeoutMinutes" title={t("superAdmin.sessionTimeoutMinutes0None")} hint={t("superAdmin.idleLockHint")} range={{ min: 5, max: 480, zero: true }} rangeHint={t("superAdmin.idleLockRange")} value={s.sessionTimeoutMinutes} onSave={(v) => save("sessionTimeoutMinutes", v)} />
        <NumberSetting name="passwordMinLength" title={t("superAdmin.minimumPasswordLength")} hint={t("superAdmin.controls.passwordHint")} range={{ min: 8, max: 32 }} value={s.passwordMinLength} info={s} onSave={(v) => save("passwordMinLength", v)} />
        <NumberSetting name="peopleAlertFrom" title={t("superAdmin.peopleAlertFrom")} hint={t("superAdmin.controls.peopleAlertHint")} range={{ min: 20, max: 10_000, zero: true }} rangeHint={t("superAdmin.controls.peopleAlertRange")} value={s.peopleAlertFrom} info={s} onSave={(v) => save("peopleAlertFrom", v)} />
        <p className="flex items-start gap-2 rounded-lg border border-border p-4 text-xs text-muted-foreground" data-testid="email-verification-note">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("superAdmin.controls.verificationNote")}</span>
        </p>
      </Group>

      <Group icon={UploadCloud} title={t("superAdmin.limits")}>
        <NumberSetting name="maxUploadSizeMb" title={t("superAdmin.maxFileUploadSizeMb")} hint={t("superAdmin.controls.uploadHint")} range={{ min: 1, max: 10 }} value={s.maxUploadSizeMb} info={s} onSave={(v) => save("maxUploadSizeMb", v)} />
        <NumberSetting name="aiMessagesPer10Min" title={t("superAdmin.aiAssistantMessagesPer10Minutes")} hint={t("superAdmin.controls.aiHint")} range={{ min: 1, max: 100 }} value={s.aiMessagesPer10Min} info={s} onSave={(v) => save("aiMessagesPer10Min", v)} />
        <NumberSetting name="aiPersonSharePercent" title={t("superAdmin.aiPersonShare")} hint={t("superAdmin.controls.aiShareHint")} range={{ min: 5, max: 100 }} value={s.aiPersonSharePercent} info={s} onSave={(v) => save("aiPersonSharePercent", v)} />
      </Group>

      <Group icon={ToggleLeft} title={t("superAdmin.defaultFeatures")}>
        <DefaultFeatures s={s} save={save} />
      </Group>

      <Group icon={Mail} title={t("superAdmin.sendTestEmail")}>
        <TestEmail ready={s.integrations.smtpConfigured} />
      </Group>
    </div>
  );
}

function Group({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="flex items-center gap-2 text-base font-medium text-foreground">
        <Icon size={16} aria-hidden="true" /> {title}
      </h2>
      {children}
    </section>
  );
}

type Save = (key: string, value: unknown) => Promise<boolean>;

function SupportEmail({ s, save }: { s: Settings; save: Save }) {
  const [text, setText] = useState(s.supportEmail);
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(s.supportEmail), [s.supportEmail]);
  const v = text.trim();
  const ok = v === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
  return (
    <SettingCard name="supportEmail" title={t("superAdmin.supportEmail")} hint={t("superAdmin.controls.supportHint")} info={s} old={(x) => String(x)}>
      <form
        className="flex flex-wrap gap-2"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!ok || busy) return;
          setBusy(true);
          void save("supportEmail", v).finally(() => setBusy(false));
        }}
      >
        <Input type="email" value={text} onChange={(e) => setText(e.target.value)} aria-labelledby="setting-supportEmail" aria-invalid={!ok} placeholder={t("superAdmin.supportYourdomainCom")} className="min-w-0 flex-1 basis-56 border-input bg-muted text-foreground" />
        <Button type="submit" size="sm" disabled={!ok || busy}>{busy ? t("superAdmin.saving") : t("superAdmin.save")}</Button>
      </form>
    </SettingCard>
  );
}

function DefaultFeatures({ s, save }: { s: Settings; save: Save }) {
  const [busy, setBusy] = useState(false);
  const label = (k: string) => t(`superAdmin.featureNames.${k}`);
  const oldText = (v: unknown) => {
    const off = Object.entries((v ?? {}) as Record<string, unknown>).filter(([k, on]) => on === false && FEATURES.includes(k)).map(([k]) => label(k));
    return off.length ? t("superAdmin.controls.featuresOff", { list: off.join(", ") }) : t("superAdmin.controls.on");
  };
  return (
    <SettingCard name="defaultEnabledFeatures" title={t("superAdmin.controls.featuresTitle")} hint={t("superAdmin.defaultFeaturesHint")} info={s} old={oldText}>
      <ul className="space-y-2">
        {FEATURES.map((k) => (
          <li key={k} className="flex items-center justify-between gap-3">
            <label htmlFor={`feature-${k}`} className="text-sm text-foreground/80">{label(k)}</label>
            <Switch
              id={`feature-${k}`}
              checked={s.defaultEnabledFeatures[k] !== false}
              disabled={busy}
              onCheckedChange={(on) => {
                setBusy(true);
                void save("defaultEnabledFeatures", { ...s.defaultEnabledFeatures, [k]: on }).finally(() => setBusy(false));
              }}
            />
          </li>
        ))}
      </ul>
    </SettingCard>
  );
}

function TestEmail({ ready }: { ready: boolean }) {
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!to.trim()) return void toast.error(t("superAdmin.enterAnEmailAddress"));
    setBusy(true);
    try {
      await apiJson("/api/super-admin/advanced-settings/test-email", { method: "POST", json: { to: to.trim() } });
      toast.success(t("superAdmin.t.testEmailSent", { email: to.trim() }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("superAdmin.t.testEmailFailed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-4">
      <p className="text-xs text-muted-foreground">{t("superAdmin.confirmSmtpIsActuallyWorkingWithout")}</p>
      <form
        className="flex flex-wrap gap-2"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void send();
        }}
      >
        <Input type="email" value={to} onChange={(e) => setTo(e.target.value)} aria-label={t("superAdmin.sendTestEmail")} placeholder={t("superAdmin.youExampleCom")} className="min-w-0 flex-1 basis-56 border-input bg-muted text-foreground" />
        <Button type="submit" size="sm" disabled={busy || !ready}>{busy ? t("superAdmin.sending") : t("superAdmin.send")}</Button>
      </form>
      {!ready && <p className="text-xs text-warning">{t("superAdmin.smtpIsnTConfiguredOnThe")}</p>}
    </div>
  );
}
