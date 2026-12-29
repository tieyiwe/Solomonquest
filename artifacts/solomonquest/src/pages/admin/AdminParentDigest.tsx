import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Bell, CalendarClock, History, Loader2, Mail, MailCheck, RefreshCw, Send, Users } from "lucide-react";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { LoadFailed } from "@/components/common/States";
import PageHeader from "@/components/layout/PageHeader";
import { HelpLink } from "@/help/components/HelpLink";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { apiJson, ApiError } from "@/lib/apiClient";
import { Rich } from "@/components/accounting/Rich";
import { bcp47, t } from "@/i18n";

// ─── Types (camelCase, as /api/parent-digest returns them) ──────────────────

type Frequency = "manual" | "weekly" | "biweekly" | "monthly";
type Audience = "all" | "programs" | "courses";

interface Include {
  grades: boolean;
  attendance: boolean;
  missingLate: boolean;
  completion: boolean;
  upcoming: boolean;
  announcements: boolean;
}

interface DigestSettings {
  enabled: boolean;
  frequency: Frequency;
  weekday: number;
  dayOfMonth: number;
  sendTime: string;
  timezone: string | null;
  include: Include;
  message: string | null;
  audience: Audience;
  audienceProgramIds: string[];
  audienceCourseIds: string[];
  nextRunAt: string | null;
  lastRunAt: string | null;
  stored: boolean;
  smtpConfigured: boolean;
  messageMax: number;
  sendNowRetryAfterMs: number;
}

interface Options {
  students: { id: string; name: string; parentCount: number }[];
  programs: { id: string; name: string }[];
  courses: { id: string; title: string; programId: string | null }[];
}

interface Preview {
  parentName: string | null;
  parentCount: number;
  parentOptedOut: boolean;
  children: { studentId: string; name: string }[];
  email: { subject: string; html: string };
  inApp: { title: string; body: string; link: string };
}

interface Run {
  id: string;
  trigger: "manual" | "scheduled";
  triggeredByName: string | null;
  scheduledFor: string | null;
  status: "running" | "completed" | "failed";
  recipients: number;
  inAppSent: number;
  emailsSent: number;
  emailsFailed: number;
  skippedOptedOut: number;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

interface AudienceCount {
  parents: number;
  students: number;
  optedOut: number;
  notMembers?: number;
}

type Form = Pick<
  DigestSettings,
  "enabled" | "frequency" | "weekday" | "dayOfMonth" | "sendTime" | "timezone" | "include" | "message" | "audience" | "audienceProgramIds" | "audienceCourseIds"
>;

/** Weekday name, 0 = Sunday. */
const weekdayName = (i: number) => t(`admin.digest.weekdays.${i}`);

// Labels and hints are translated at render (admin.digest.include.<key>Label / <key>Hint).
const INCLUDE_ITEMS: { key: keyof Include }[] = [
  { key: "grades" },
  { key: "attendance" },
  { key: "missingLate" },
  { key: "completion" },
  { key: "upcoming" },
  { key: "announcements" },
];

function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function allTimezones(current: string): string[] {
  let zones: string[] = [];
  try {
    zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    zones = [];
  }
  if (!zones.includes("UTC")) zones = ["UTC", ...zones];
  if (current && !zones.includes(current)) zones = [current, ...zones];
  return zones;
}

function formatInZone(iso: string, tz: string | null): string {
  try {
    return new Intl.DateTimeFormat(bcp47(), {
      timeZone: tz ?? undefined,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString(bcp47());
  }
}

function toForm(s: DigestSettings): Form {
  return {
    enabled: s.enabled,
    frequency: s.frequency,
    weekday: s.weekday,
    dayOfMonth: s.dayOfMonth,
    sendTime: s.sendTime,
    timezone: s.timezone ?? browserTimezone(),
    include: { ...s.include },
    message: s.message ?? "",
    audience: s.audience,
    audienceProgramIds: [...s.audienceProgramIds],
    audienceCourseIds: [...s.audienceCourseIds],
  };
}

function scheduleSummary(f: Form): string {
  const at = (() => {
    const [h, m] = f.sendTime.split(":").map(Number);
    const d = new Date(2000, 0, 1, h, m);
    return d.toLocaleTimeString(bcp47(), { hour: "numeric", minute: "2-digit" });
  })();
  if (f.frequency === "manual") return t("admin.digest.manualSummary");
  if (f.frequency === "weekly") return t("admin.digest.weeklySummary", { day: weekdayName(f.weekday), time: at });
  if (f.frequency === "biweekly") return t("admin.digest.biweeklySummary", { day: weekdayName(f.weekday), time: at });
  return t("admin.digest.monthlySummary", { day: f.dayOfMonth, time: at }) + (f.dayOfMonth > 28 ? t("admin.digest.monthlyLastDay") : "");
}

const nativeSelect =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";

// ─── Page ───────────────────────────────────────────────────────────────────

export default function AdminParentDigest() {
  const [settings, setSettings] = useState<DigestSettings | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [options, setOptions] = useState<Options | null>(null);
  const [runs, setRuns] = useState<Run[] | null>(null);
  // "Nothing sent yet" is only said when the history was read: it asks for a second send.
  const [runsFailed, setRunsFailed] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [studentId, setStudentId] = useState<string>("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [testing, setTesting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [audience, setAudience] = useState<AudienceCount | null>(null);
  const [audienceLoading, setAudienceLoading] = useState(false);
  const [sending, setSending] = useState(false);

  const loadRuns = useCallback(async () => {
    try {
      setRuns(await apiJson<Run[]>("/api/parent-digest/runs"));
      setRunsFailed(false);
    } catch {
      setRunsFailed(true);
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [s, o] = await Promise.all([
          apiJson<DigestSettings>("/api/parent-digest/settings"),
          apiJson<Options>("/api/parent-digest/options"),
        ]);
        setSettings(s);
        setForm(toForm(s));
        setOptions(o);
        const firstWithParent = o.students.find((x) => x.parentCount > 0) ?? o.students[0];
        if (firstWithParent) setStudentId(firstWithParent.id);
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : t("admin.digest.loadFailed"));
      }
    })();
    loadRuns();
  }, [loadRuns]);

  // Keep the history fresh while a send is in progress.
  useEffect(() => {
    if (!runs?.some((r) => r.status === "running")) return;
    const timer = setTimeout(loadRuns, 3000);
    return () => clearTimeout(timer);
  }, [runs, loadRuns]);

  const savedForm = useMemo(() => (settings ? toForm(settings) : null), [settings]);
  const dirty = !!form && !!savedForm && (JSON.stringify(form) !== JSON.stringify(savedForm) || !settings?.stored);

  const update = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => (f ? { ...f, [key]: value } : f));

  const settingsBody = (f: Form) => ({
    enabled: f.enabled,
    frequency: f.frequency,
    weekday: f.weekday,
    dayOfMonth: f.dayOfMonth,
    sendTime: f.sendTime,
    timezone: f.timezone,
    include: f.include,
    message: f.message ?? "",
    audience: f.audience,
    audienceProgramIds: f.audienceProgramIds,
    audienceCourseIds: f.audienceCourseIds,
  });

  // Preview follows the form (unsaved changes included), debounced.
  const previewSeq = useRef(0);
  useEffect(() => {
    if (!form || !studentId) return;
    const seq = ++previewSeq.current;
    const timer = setTimeout(async () => {
      setPreviewLoading(true);
      setPreviewError(null);
      try {
        const p = await apiJson<Preview>("/api/parent-digest/preview", { method: "POST", json: { studentId, settings: settingsBody(form) } });
        if (seq === previewSeq.current) setPreview(p);
      } catch (e) {
        if (seq !== previewSeq.current) return;
        setPreview(null); // it may be another child's
        setPreviewError(e instanceof Error ? e.message : t("admin.digest.previewFailed"));
      } finally {
        if (seq === previewSeq.current) setPreviewLoading(false);
      }
    }, 500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, studentId]);

  const save = async () => {
    if (!form) return;
    setSaving(true);
    try {
      const s = await apiJson<DigestSettings>("/api/parent-digest/settings", { method: "PUT", json: settingsBody(form) });
      setSettings(s);
      setForm(toForm(s));
      toast.success(s.enabled && s.nextRunAt ? t("admin.digest.savedNext", { when: formatInZone(s.nextRunAt, s.timezone) }) : t("admin.digest.saved"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("admin.digest.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const sendTest = async () => {
    if (!form) return;
    setTesting(true);
    try {
      const r = await apiJson<{ email: "sent" | "not_configured" | "no_address" | "failed"; to: string | null }>("/api/parent-digest/test", {
        method: "POST",
        json: { studentId: studentId || undefined, settings: settingsBody(form) },
      });
      if (r.email === "sent") toast.success(t("admin.digest.testSent", { to: r.to }));
      else if (r.email === "not_configured") toast.success(t("admin.digest.testNoEmail"));
      else if (r.email === "no_address") toast.warning(t("admin.digest.testNoAddress"));
      else toast.error(t("admin.digest.testFailedEmail"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("admin.digest.testFailed"));
    } finally {
      setTesting(false);
    }
  };

  const openSendNow = async () => {
    setConfirmOpen(true);
    setAudience(null);
    setAudienceLoading(true);
    try {
      setAudience(await apiJson<AudienceCount>("/api/parent-digest/audience"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("admin.digest.countFailed"));
    } finally {
      setAudienceLoading(false);
    }
  };

  const sendNow = async () => {
    setSending(true);
    try {
      const r = await apiJson<{ runId: string; recipients: number }>("/api/parent-digest/send-now", { method: "POST", json: {} });
      toast.success(t("admin.digest.sending", { count: r.recipients }));
      setConfirmOpen(false);
      setSettings((s) => (s ? { ...s, sendNowRetryAfterMs: 10 * 60_000 } : s));
      loadRuns();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("admin.digest.sendFailed"));
      if (e instanceof ApiError && e.status === 429) setConfirmOpen(false);
    } finally {
      setSending(false);
    }
  };

  const zones = useMemo(() => allTimezones(form?.timezone ?? browserTimezone()), [form?.timezone]);
  const messageMax = settings?.messageMax ?? 1000;

  return (
    <AdminLayout>
      <PageHeader
        icon={Mail}
        title={t("admin.digest.title")}
        description={t("admin.digest.description")}
        actions={<HelpLink slug="admin-parent-digest" label={t("admin.digest.help")} />}
      />

      {loadError && (
        <Alert variant="destructive" className="mb-5">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}

      {!form || !settings || !options ? (
        !loadError && (
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            <Skeleton className="h-96 w-full" />
            <Skeleton className="h-96 w-full" />
          </div>
        )
      ) : (
        <>
          {!settings.smtpConfigured && (
            <Alert className="mb-5">
              <AlertDescription>
                {t("admin.digest.noSmtp")}
              </AlertDescription>
            </Alert>
          )}

          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            {/* ── Settings ── */}
            <div className="min-w-0 space-y-5">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <CalendarClock className="h-4 w-4" aria-hidden="true" /> {t("admin.digest.schedule")}
                  </CardTitle>
                  <CardDescription>{scheduleSummary(form)}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
                    <div className="min-w-0 break-words">
                      <Label htmlFor="digest-enabled" className="font-medium">
                        {form.enabled ? t("admin.digest.isOn") : t("admin.digest.isOff")}
                      </Label>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {form.enabled ? t("admin.digest.onHint") : t("admin.digest.offHint")}
                      </p>
                    </div>
                    <Switch id="digest-enabled" checked={form.enabled} onCheckedChange={(v) => update("enabled", v)} />
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="digest-frequency">{t("admin.digest.howOften")}</Label>
                      <select id="digest-frequency" className={nativeSelect} value={form.frequency} onChange={(e) => update("frequency", e.target.value as Frequency)}>
                        <option value="manual">{t("admin.digest.manual")}</option>
                        <option value="weekly">{t("admin.digest.weekly")}</option>
                        <option value="biweekly">{t("admin.digest.biweekly")}</option>
                        <option value="monthly">{t("admin.digest.monthly")}</option>
                      </select>
                    </div>
                    {(form.frequency === "weekly" || form.frequency === "biweekly") && (
                      <div className="space-y-1.5">
                        <Label htmlFor="digest-weekday">{t("admin.digest.day")}</Label>
                        <select id="digest-weekday" className={nativeSelect} value={form.weekday} onChange={(e) => update("weekday", Number(e.target.value))}>
                          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
                            <option key={i} value={i}>{weekdayName(i)}</option>
                          ))}
                        </select>
                      </div>
                    )}
                    {form.frequency === "monthly" && (
                      <div className="space-y-1.5">
                        <Label htmlFor="digest-day">{t("admin.digest.dayOfMonth")}</Label>
                        <select id="digest-day" className={nativeSelect} value={form.dayOfMonth} onChange={(e) => update("dayOfMonth", Number(e.target.value))}>
                          {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                            <option key={d} value={d}>{d}</option>
                          ))}
                        </select>
                      </div>
                    )}
                    {form.frequency !== "manual" && (
                      <>
                        <div className="space-y-1.5">
                          <Label htmlFor="digest-time">{t("admin.digest.time")}</Label>
                          <Input id="digest-time" type="time" value={form.sendTime} onChange={(e) => e.target.value && update("sendTime", e.target.value)} />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="digest-tz">{t("admin.digest.timeZone")}</Label>
                          <select id="digest-tz" className={nativeSelect} value={form.timezone ?? ""} onChange={(e) => update("timezone", e.target.value)}>
                            {zones.map((z) => (
                              <option key={z} value={z}>{z.replace(/_/g, " ")}</option>
                            ))}
                          </select>
                        </div>
                      </>
                    )}
                  </div>
                  {form.frequency === "monthly" && form.dayOfMonth > 28 && (
                    <p className="text-xs text-muted-foreground">{t("admin.digest.shortMonths", { day: form.dayOfMonth })}</p>
                  )}
                  <p className="text-sm text-muted-foreground" data-testid="digest-next-run">
                    {settings.enabled && settings.nextRunAt
                      ? <Rich
                          text={t("admin.digest.nextDigest", { when: formatInZone(settings.nextRunAt, settings.timezone), zone: settings.timezone?.replace(/_/g, " ") })}
                          tags={{ b: (s) => <strong className="text-foreground">{s}</strong> }}
                        />
                      : settings.stored
                      ? t("admin.digest.noneScheduled")
                      : t("admin.digest.notSetUp")}
                  </p>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">{t("admin.digest.whatsIncluded")}</CardTitle>
                  <CardDescription>{t("admin.digest.whatsIncludedDesc")}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {INCLUDE_ITEMS.map((item) => (
                    <div key={item.key} className="flex items-start justify-between gap-4">
                      <div className="min-w-0 break-words">
                        <Label htmlFor={`inc-${item.key}`} className="text-sm font-medium">{t(`admin.digest.include.${item.key}Label`)}</Label>
                        <p className="text-xs text-muted-foreground mt-0.5">{t(`admin.digest.include.${item.key}Hint`)}</p>
                      </div>
                      <Switch
                        id={`inc-${item.key}`}
                        checked={form.include[item.key]}
                        onCheckedChange={(v) => update("include", { ...form.include, [item.key]: v })}
                      />
                    </div>
                  ))}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Users className="h-4 w-4" aria-hidden="true" /> {t("admin.digest.messageAudience")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-5">
                  <div className="space-y-1.5">
                    <Label htmlFor="digest-message">{t("admin.digest.personalMessage")}</Label>
                    <Textarea
                      id="digest-message"
                      rows={4}
                      maxLength={messageMax}
                      placeholder={t("admin.digest.messagePlaceholder")}
                      value={form.message ?? ""}
                      onChange={(e) => update("message", e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground flex justify-between gap-2">
                      <span>{t("admin.digest.messageHelp")}</span>
                      <span aria-live="polite">{(form.message ?? "").length} / {messageMax}</span>
                    </p>
                  </div>

                  <fieldset className="space-y-2">
                    <legend className="text-sm font-medium mb-1">{t("admin.digest.whoGetsIt")}</legend>
                    <RadioGroup value={form.audience} onValueChange={(v) => update("audience", v as Audience)} className="gap-2">
                      <div className="flex items-center gap-2">
                        <RadioGroupItem value="all" id="aud-all" />
                        <Label htmlFor="aud-all" className="font-normal">{t("admin.digest.allParents")}</Label>
                      </div>
                      <div className="flex items-center gap-2">
                        <RadioGroupItem value="programs" id="aud-programs" disabled={options.programs.length === 0} />
                        <Label htmlFor="aud-programs" className="font-normal">{t("admin.digest.programParents")}</Label>
                      </div>
                      <div className="flex items-center gap-2">
                        <RadioGroupItem value="courses" id="aud-courses" disabled={options.courses.length === 0} />
                        <Label htmlFor="aud-courses" className="font-normal">{t("admin.digest.courseParents")}</Label>
                      </div>
                    </RadioGroup>
                    {form.audience !== "all" && (
                      <div className="mt-2 max-h-48 overflow-y-auto rounded-md border p-3 space-y-2">
                        {(form.audience === "programs"
                          ? options.programs.map((p) => ({ id: p.id, label: p.name }))
                          : options.courses.map((c) => ({ id: c.id, label: c.title }))
                        ).map((o) => {
                          const key = form.audience === "programs" ? "audienceProgramIds" : "audienceCourseIds";
                          const list = form[key];
                          const checked = list.includes(o.id);
                          return (
                            <div key={o.id} className="flex items-center gap-2">
                              <Checkbox
                                id={`aud-${o.id}`}
                                checked={checked}
                                onCheckedChange={(v) => update(key, v ? [...list, o.id] : list.filter((x) => x !== o.id))}
                              />
                              <Label htmlFor={`aud-${o.id}`} className="font-normal">{o.label}</Label>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <p className="text-xs text-muted-foreground">{t("admin.digest.severalChildren")}</p>
                  </fieldset>
                </CardContent>
              </Card>

              <div className="sticky bottom-20 md:bottom-4 z-10 flex flex-wrap items-center justify-end gap-3 rounded-lg border bg-background/95 p-3 shadow-sm backdrop-blur">
                {dirty && <span className="mr-auto text-sm text-muted-foreground">{t("admin.digest.unsaved")}</span>}
                <Button onClick={save} disabled={saving || !dirty}>
                  {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {t("admin.digest.saveSettings")}
                </Button>
              </div>
            </div>

            {/* ── Preview & send ── */}
            <div className="min-w-0 space-y-5">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">{t("admin.digest.preview")}</CardTitle>
                  <CardDescription>{t("admin.digest.previewDesc")}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {options.students.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("admin.digest.noStudents")}</p>
                  ) : (
                    <>
                      <div className="flex items-end gap-2">
                        <div className="flex-1 min-w-0 space-y-1.5">
                          <Label htmlFor="digest-student">{t("admin.digest.student")}</Label>
                          <select id="digest-student" className={nativeSelect} value={studentId} onChange={(e) => setStudentId(e.target.value)}>
                            {options.students.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}{s.parentCount === 0 ? t("admin.digest.noParentLinked") : ""}
                              </option>
                            ))}
                          </select>
                        </div>
                        {previewLoading && <Loader2 className="mb-3 h-4 w-4 animate-spin text-muted-foreground" aria-label={t("admin.digest.updatingPreview")} />}
                      </div>

                      {preview && (
                        <p className="text-sm text-muted-foreground" data-testid="digest-preview-recipient">
                          {preview.parentName
                            ? <>
                                <Rich text={t("admin.digest.goesTo", { name: preview.parentName })} tags={{ b: (s) => <strong className="text-foreground">{s}</strong> }} />
                                {preview.parentCount > 1 ? t("admin.digest.andOthers", { count: preview.parentCount - 1 }) : ""}
                                {preview.children.length > 1 ? t("admin.digest.covers", { names: preview.children.map((c) => c.name).join(t("admin.digest.and")) }) : "."}
                              </>
                            : t("admin.digest.noParentYet")}
                          {preview.parentOptedOut && <> <Badge variant="outline" className="ml-1">{t("admin.digest.turnedOff")}</Badge></>}
                        </p>
                      )}
                      {previewError && <p className="text-sm text-destructive" role="alert">{previewError}</p>}

                      {!previewError && <Tabs defaultValue="email">
                        <TabsList>
                          <TabsTrigger value="email"><Mail className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />{t("admin.digest.email")}</TabsTrigger>
                          <TabsTrigger value="inapp"><Bell className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />{t("admin.digest.inApp")}</TabsTrigger>
                        </TabsList>
                        <TabsContent value="email" className="mt-3">
                          {preview ? (
                            <div className="overflow-hidden rounded-lg border">
                              <div className="border-b bg-muted/40 px-3 py-2 text-xs">
                                <span className="text-muted-foreground">{t("admin.digest.subject")}</span>
                                <span className="font-medium" data-testid="digest-preview-subject">{preview.email.subject}</span>
                              </div>
                              <iframe
                                title={t("admin.digest.emailPreview")}
                                sandbox=""
                                srcDoc={preview.email.html}
                                className="h-[640px] w-full bg-white"
                              />
                            </div>
                          ) : (
                            <Skeleton className="h-[640px] w-full" />
                          )}
                        </TabsContent>
                        <TabsContent value="inapp" className="mt-3">
                          {preview ? (
                            <div className="rounded-lg border bg-card p-4" data-testid="digest-preview-inapp">
                              <div className="flex items-start gap-3">
                                <span className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                                  <Bell className="h-4 w-4" aria-hidden="true" />
                                </span>
                                <div className="min-w-0">
                                  <p className="text-sm font-medium leading-snug">{preview.inApp.title}</p>
                                  <p className="mt-1 whitespace-pre-line text-sm text-muted-foreground">{preview.inApp.body}</p>
                                  <p className="mt-2 text-xs text-muted-foreground">{t("admin.digest.opens", { link: preview.inApp.link })}</p>
                                </div>
                              </div>
                            </div>
                          ) : (
                            <Skeleton className="h-28 w-full" />
                          )}
                        </TabsContent>
                      </Tabs>}
                    </>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">{t("admin.digest.send")}</CardTitle>
                  <CardDescription>{t("admin.digest.sendDesc")}</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-3">
                  <Button variant="outline" onClick={sendTest} disabled={testing || options.students.length === 0}>
                    {testing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <MailCheck className="mr-2 h-4 w-4" />}
                    {t("admin.digest.sendTest")}
                  </Button>
                  <Button onClick={openSendNow} disabled={dirty || sending}>
                    <Send className="mr-2 h-4 w-4" />
                    {t("admin.digest.sendNow")}
                  </Button>
                  {dirty && <p className="w-full text-xs text-muted-foreground">{t("admin.digest.saveFirst")}</p>}
                </CardContent>
              </Card>
            </div>
          </div>

          {/* ── History ── */}
          <Card className="mt-5">
            <CardHeader className="pb-3 flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  <History className="h-4 w-4" aria-hidden="true" /> {t("admin.digest.history")}
                </CardTitle>
                <CardDescription className="mt-1">{t("admin.digest.historyDesc")}</CardDescription>
              </div>
              <Button variant="ghost" size="sm" onClick={loadRuns} aria-label={t("admin.digest.refreshHistory")}>
                <RefreshCw className="h-4 w-4" />
              </Button>
            </CardHeader>
            <CardContent>
              {runsFailed ? (
                <LoadFailed onRetry={() => void loadRuns()} />
              ) : !runs ? (
                <Skeleton className="h-24 w-full" />
              ) : runs.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">{t("admin.digest.noneSent")}</p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t("admin.digest.date")}</TableHead>
                        <TableHead>{t("admin.digest.sentBy")}</TableHead>
                        <TableHead className="text-right">{t("admin.digest.parents")}</TableHead>
                        <TableHead className="text-right">{t("admin.digest.emailsSent")}</TableHead>
                        <TableHead className="text-right">{t("admin.digest.failed")}</TableHead>
                        <TableHead>{t("admin.digest.status")}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {runs.map((r) => (
                        <TableRow key={r.id}>
                          <TableCell className="whitespace-nowrap">{formatInZone(r.startedAt, settings.timezone)}</TableCell>
                          <TableCell>{r.trigger === "scheduled" ? <Badge variant="secondary">{t("admin.digest.scheduled")}</Badge> : r.triggeredByName ?? t("admin.digest.admin")}</TableCell>
                          <TableCell className="text-right">
                            {r.recipients}
                            {r.skippedOptedOut > 0 && <span className="block text-xs text-muted-foreground">{t("admin.digest.optedOut", { count: r.skippedOptedOut })}</span>}
                          </TableCell>
                          <TableCell className="text-right">{r.emailsSent}</TableCell>
                          <TableCell className={`text-right ${r.emailsFailed > 0 ? "font-medium text-destructive" : ""}`}>{r.emailsFailed}</TableCell>
                          <TableCell>
                            {r.status === "running" ? (
                              <Badge variant="outline"><Loader2 className="mr-1 h-3 w-3 animate-spin" />{t("admin.digest.sendingStatus")}</Badge>
                            ) : r.status === "failed" ? (
                              <Badge variant="destructive" title={r.error ?? undefined}>{t("admin.digest.failedStatus")}</Badge>
                            ) : (
                              <Badge variant="outline">{t("admin.digest.done")}</Badge>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          <AlertDialog open={confirmOpen} onOpenChange={(o) => !sending && setConfirmOpen(o)}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("admin.digest.confirmTitle")}</AlertDialogTitle>
                <AlertDialogDescription asChild>
                  <div className="space-y-2 text-sm text-muted-foreground">
                    {audienceLoading ? (
                      <p className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> {t("admin.digest.counting")}</p>
                    ) : audience ? (
                      <>
                        <p data-testid="digest-recipient-count">
                          <Rich
                            text={t("admin.digest.sendsTo", {
                              parents: t("admin.digest.parentsN", { count: audience.parents }),
                              students: t("admin.digest.studentsN", { count: audience.students }),
                            })}
                            tags={{ b: (s) => <strong className="text-foreground">{s}</strong> }}
                          />
                        </p>
                        {audience.optedOut > 0 && <p>{t("admin.digest.parentsOptedOut", { count: audience.optedOut })}</p>}
                        {(audience.notMembers ?? 0) > 0 && <p data-testid="digest-not-members">{t("admin.digest.notMembers", { count: audience.notMembers })}</p>}
                        <p>{settings.smtpConfigured ? t("admin.digest.viaBoth") : t("admin.digest.viaApp")}</p>
                      </>
                    ) : (
                      <p>{t("admin.digest.countFailedShort")}</p>
                    )}
                    {settings.sendNowRetryAfterMs > 0 && <p className="text-warning">{t("admin.digest.recentlySent")}</p>}
                  </div>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={sending}>{t("common.cancel")}</AlertDialogCancel>
                <AlertDialogAction
                  onClick={(e) => {
                    e.preventDefault();
                    sendNow();
                  }}
                  disabled={sending || audienceLoading || !audience || audience.parents === 0}
                >
                  {sending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {audience ? t("admin.digest.sendToN", { count: audience.parents }) : t("admin.digest.sendToPending")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      )}
    </AdminLayout>
  );
}
