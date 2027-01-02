import { useEffect, useMemo, useRef, useState } from "react";
import { PhoneInput } from "@/components/forms/PhoneInput";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CreditCard,
  ExternalLink,
  Loader2,
  Mail,
  Plus,
  Send,
  Trash2,
} from "lucide-react";
import {
  api,
  ApiError,
  CURRENCIES,
  formatMoney,
  type AdmissionDetails,
  type ExtraLink,
  type NextStep,
  type ProgramPrice,
} from "@/lib/admissions";
import { priceText } from "@/components/admissions/pricingText";
import { LoadFailed } from "@/components/common/States";
import { Rich } from "@/components/accounting/Rich";
import { t } from "@/i18n";
import { BackLink } from "@/components/layout/BackLink";

interface StripeView {
  platformConfigured: boolean;
  connected: boolean;
  chargesEnabled: boolean;
  status: string;
  ready: boolean;
}

interface ProgramRow {
  id: string;
  name: string;
  isActive: boolean;
  price: ProgramPrice | null;
  override: { applicationFeeCents: number | null; congratsMessage: string | null; nextSteps: NextStep[] | null } | null;
}

interface SettingsResponse {
  fee: { enabled: boolean; amountCents: number; currency: string };
  stripe: StripeView;
  /** Zelle on for the school (US-dollar fees can be collected by Zelle). */
  zelle?: { enabled: boolean };
  details: AdmissionDetails;
  isDefaultDetails: boolean;
  defaults: AdmissionDetails;
  placeholders: string[];
  programs: ProgramRow[];
  minFeeCents: number;
}

// Translation keys for the placeholder tooltips.
const PLACEHOLDER_HELP: Record<string, string> = {
  "{studentName}": "admin.admissionSettings.phStudentName",
  "{programName}": "admin.admissionSettings.phProgramName",
  "{schoolName}": "admin.admissionSettings.phSchoolName",
  "{startDate}": "admin.admissionSettings.phStartDate",
};

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setV(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return v;
}

// ─── Application fee ────────────────────────────────────────────────────────
function FeeSettings({ data, onSaved }: { data: SettingsResponse; onSaved: () => void }) {
  const [enabled, setEnabled] = useState(data.fee.enabled);
  const [amount, setAmount] = useState(data.fee.amountCents > 0 ? (data.fee.amountCents / 100).toFixed(2) : "");
  const [currency, setCurrency] = useState(data.fee.currency || "usd");
  const [saving, setSaving] = useState(false);
  const [stripeError, setStripeError] = useState<string | null>(null);
  const stripe = data.stripe;
  const zelleOn = !!data.zelle?.enabled;
  const canCharge = stripe.ready || zelleOn;

  const save = async (nextEnabled = enabled) => {
    setSaving(true);
    setStripeError(null);
    try {
      const cents = Math.round(parseFloat(amount || "0") * 100);
      if (nextEnabled && (!Number.isFinite(cents) || cents < data.minFeeCents)) {
        toast.error(t("admin.admissionSettings.minFee", { amount: formatMoney(data.minFeeCents, currency) }));
        return;
      }
      await api("/admissions/settings/fee", {
        method: "PUT",
        body: JSON.stringify({ enabled: nextEnabled, amountCents: Number.isFinite(cents) ? cents : 0, currency }),
      });
      setEnabled(nextEnabled);
      toast.success(nextEnabled ? t("admin.admissionSettings.feeOn") : t("admin.admissionSettings.feeOff"));
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.code === "stripe_not_ready") {
        setStripeError(err.message);
        setEnabled(false);
      } else {
        toast.error((err as Error).message || t("admin.admissionSettings.saveFailed"));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <CreditCard className="h-4 w-4 text-primary" /> {t("admin.admissionSettings.applicationFee")}
        </CardTitle>
        <CardDescription>
          {t("admin.admissionSettings.feeDesc")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!stripe.ready && zelleOn && (
          <div className="flex items-start gap-3 rounded-lg border border-border/70 bg-muted/40 p-3 text-sm" role="status" data-testid="fee-by-zelle">
            <CreditCard className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
            <p className="text-foreground">{t("zelle.fee.adminByZelle")}</p>
          </div>
        )}
        {!stripe.ready && !zelleOn && (
          <div className="flex items-start gap-3 rounded-lg border border-warning/40 bg-warning/10 p-3" role="status" data-testid="stripe-required">
            <AlertTriangle className="h-4 w-4 text-warning shrink-0 mt-0.5" />
            <div className="text-sm">
              <p className="font-medium text-foreground">{t("admin.admissionSettings.connectToCharge")}</p>
              <p className="text-muted-foreground mt-0.5">{t("zelle.fee.adminOrZelle")}</p>
              <p className="text-muted-foreground mt-0.5">
                {!stripe.platformConfigured
                  ? t("admin.admissionSettings.noPlatformPayments")
                  : !stripe.connected
                  ? t("admin.admissionSettings.notConnected")
                  : t("admin.admissionSettings.notReady")}
              </p>
              {stripe.platformConfigured && (
                <Link href="/dashboard/admin/accounting?tab=settings" className="inline-flex items-center gap-1 mt-1.5 text-primary font-medium hover:underline">
                  {stripe.connected ? t("admin.admissionSettings.finishConnecting") : t("admin.admissionSettings.connectStripe")} <ExternalLink className="h-3 w-3" />
                </Link>
              )}
            </div>
          </div>
        )}

        <div className="flex items-center justify-between rounded-lg border p-3">
          <div>
            <p className="text-sm font-medium">{t("admin.admissionSettings.chargeFee")}</p>
            <p className="text-xs text-muted-foreground">{enabled ? t("admin.admissionSettings.onState") : t("admin.admissionSettings.offState")}</p>
          </div>
          <Switch
            checked={enabled}
            disabled={saving || (!enabled && !canCharge)}
            onCheckedChange={(v) => {
              if (!v) save(false);
              else setEnabled(true);
            }}
            aria-label={t("admin.admissionSettings.chargeFee")}
          />
        </div>

        {enabled && (
          <div className="space-y-3">
            <div className="grid grid-cols-[1fr_110px] gap-2 max-w-sm">
              <div className="space-y-1.5">
                <Label htmlFor="fee-amount">{t("admin.admissionSettings.feeAmount")}</Label>
                <Input id="fee-amount" type="number" inputMode="decimal" min="0.5" step="0.01" placeholder="50.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="fee-currency">{t("admin.admissionSettings.currency")}</Label>
                <select id="fee-currency" className="h-10 w-full rounded-md border border-input bg-background px-2 text-sm" value={currency} onChange={(e) => setCurrency(e.target.value)}>
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>{c.toUpperCase()}</option>
                  ))}
                </select>
              </div>
            </div>
            <Button onClick={() => save(true)} disabled={saving} size="sm">
              {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {t("admin.admissionSettings.saveFee")}
            </Button>
          </div>
        )}

        {stripeError && (
          <p className="text-sm text-destructive" role="alert">{stripeError}</p>
        )}

        <div className="rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground space-y-1">
          <p>{t("admin.admissionSettings.programsOwnFee")}</p>
          <p>{t("admin.admissionSettings.unpaidVisible")}</p>
          <p><Rich text={t("admin.admissionSettings.refundsNote")} tags={{ b: (s) => <strong>{s}</strong> }} /></p>
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Editors ────────────────────────────────────────────────────────────────
function StepsEditor({ steps, onChange, idPrefix }: { steps: NextStep[]; onChange: (s: NextStep[]) => void; idPrefix: string }) {
  const update = (i: number, patch: Partial<NextStep>) => onChange(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i: number, d: number) => {
    const next = [...steps];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x);
    onChange(next);
  };
  return (
    <div className="space-y-3">
      {steps.map((s, i) => (
        <div key={i} className="rounded-lg border p-3 space-y-2" data-testid="next-step">
          <div className="flex flex-wrap items-center gap-2">
            <span className="h-6 w-6 rounded-full bg-primary text-primary-foreground text-xs font-semibold flex items-center justify-center shrink-0">{i + 1}</span>
            <Input className="w-auto min-w-0 flex-1 basis-24" aria-label={t("admin.admissionSettings.stepTitle", { n: i + 1 })} id={`${idPrefix}-title-${i}`} placeholder={t("admin.admissionSettings.stepTitlePlaceholder")} maxLength={120} value={s.title} onChange={(e) => update(i, { title: e.target.value })} />
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t("admin.admissionSettings.moveUp")}>
              <ArrowUp className="h-3.5 w-3.5" />
            </Button>
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label={t("admin.admissionSettings.moveDown")}>
              <ArrowDown className="h-3.5 w-3.5" />
            </Button>
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0 text-destructive" onClick={() => onChange(steps.filter((_, j) => j !== i))} aria-label={t("admin.admissionSettings.removeStep")}>
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
          <Textarea aria-label={t("admin.admissionSettings.stepDescription", { n: i + 1 })} rows={2} maxLength={600} placeholder={t("admin.admissionSettings.stepDescPlaceholder")} value={s.description} onChange={(e) => update(i, { description: e.target.value })} />
          <Input aria-label={t("admin.admissionSettings.stepLink", { n: i + 1 })} type="url" placeholder={t("admin.admissionSettings.stepLinkPlaceholder")} maxLength={500} value={s.url ?? ""} onChange={(e) => update(i, { url: e.target.value || null })} />
        </div>
      ))}
      {steps.length < 10 && (
        <Button type="button" variant="outline" size="sm" className="max-w-full whitespace-normal" onClick={() => onChange([...steps, { title: "", description: "", url: null }])}>
          <Plus className="h-4 w-4 mr-1" /> {t("admin.admissionSettings.addStep")}
        </Button>
      )}
    </div>
  );
}

function ListEditor({
  items,
  onChange,
  placeholder,
  itemLabel,
  removeLabel,
  addLabel,
}: {
  items: string[];
  onChange: (v: string[]) => void;
  placeholder: string;
  itemLabel: (n: number) => string;
  removeLabel: string;
  addLabel: string;
}) {
  return (
    <div className="space-y-2">
      {items.map((d, i) => (
        <div key={i} className="flex gap-2">
          <Input aria-label={itemLabel(i + 1)} maxLength={200} value={d} placeholder={placeholder} onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))} />
          <Button type="button" variant="ghost" size="icon" className="h-10 w-10 shrink-0 text-destructive" onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label={removeLabel}>
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      ))}
      {items.length < 20 && (
        <Button type="button" variant="outline" size="sm" className="max-w-full whitespace-normal" onClick={() => onChange([...items, ""])}>
          <Plus className="h-4 w-4 mr-1" /> {addLabel}
        </Button>
      )}
    </div>
  );
}

function LinksEditor({ links, onChange }: { links: ExtraLink[]; onChange: (v: ExtraLink[]) => void }) {
  return (
    <div className="space-y-2">
      {links.map((l, i) => (
        <div key={i} className="grid grid-cols-1 sm:grid-cols-[1fr_1.4fr_auto] gap-2">
          <Input aria-label={t("admin.admissionSettings.linkLabel", { n: i + 1 })} maxLength={100} placeholder={t("admin.admissionSettings.linkLabelPlaceholder")} value={l.label} onChange={(e) => onChange(links.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
          <Input aria-label={t("admin.admissionSettings.linkAddress", { n: i + 1 })} type="url" maxLength={500} placeholder="https://…" value={l.url} onChange={(e) => onChange(links.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))} />
          <Button type="button" variant="ghost" size="icon" className="h-10 w-10 text-destructive" onClick={() => onChange(links.filter((_, j) => j !== i))} aria-label={t("admin.admissionSettings.removeLink")}>
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      ))}
      {links.length < 10 && (
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...links, { label: "", url: "" }])}>
          <Plus className="h-4 w-4 mr-1" /> {t("admin.admissionSettings.addLink")}
        </Button>
      )}
    </div>
  );
}

/** Server-rendered preview of the exact email, in a sandboxed iframe (no scripts). */
function EmailPreview({ body }: { body: Record<string, unknown> }) {
  const debounced = useDebounced(JSON.stringify(body), 400);
  const [html, setHtml] = useState<string>("");
  const [subject, setSubject] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    const n = ++seq.current;
    setLoading(true);
    api<{ subject: string; html: string }>("/admissions/settings/preview", { method: "POST", body: debounced })
      .then((r) => {
        if (n !== seq.current) return;
        setHtml(r.html);
        setSubject(r.subject);
        setFailed(false);
      })
      .catch(() => n === seq.current && setFailed(true))
      .finally(() => n === seq.current && setLoading(false));
  }, [debounced, attempt]);

  return (
    <div className="rounded-xl border bg-muted/30 overflow-hidden" data-testid="email-preview">
      <div className="px-3 py-2 border-b bg-card text-xs flex items-center gap-2">
        <Mail className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="truncate"><span className="text-muted-foreground">{t("admin.admissionSettings.subject")}</span> {subject || "…"}</span>
        {loading && <Loader2 className="h-3 w-3 animate-spin ml-auto" />}
      </div>
      {failed ? <LoadFailed className="m-3" onRetry={() => setAttempt((n) => n + 1)} /> : <iframe title={t("admin.admissionSettings.emailPreview")} sandbox="" srcDoc={html} className="w-full h-[640px] bg-white" />}
    </div>
  );
}

// ─── Admission details (school-wide) ────────────────────────────────────────
function DetailsSettings({ data, onSaved }: { data: SettingsResponse; onSaved: () => void }) {
  const [d, setD] = useState<AdmissionDetails>(data.details);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [previewProgram, setPreviewProgram] = useState<string>("");
  const set = <K extends keyof AdmissionDetails>(k: K, v: AdmissionDetails[K]) => setD((x) => ({ ...x, [k]: v }));
  const messageRef = useRef<HTMLTextAreaElement>(null);

  const insertPlaceholder = (ph: string) => {
    const el = messageRef.current;
    if (!el) return set("message", `${d.message}${ph}`);
    const start = el.selectionStart ?? d.message.length;
    const end = el.selectionEnd ?? start;
    set("message", d.message.slice(0, start) + ph + d.message.slice(end));
  };

  const save = async () => {
    setSaving(true);
    try {
      const r = await api<{ details: AdmissionDetails }>("/admissions/settings/details", { method: "PUT", body: JSON.stringify(d) });
      // Unless something was typed while it was on its way.
      setD((now) => (now === d ? r.details : now));
      toast.success(t("admin.admissionSettings.detailsSaved"));
      onSaved();
    } catch (err) {
      toast.error((err as Error).message || t("admin.admissionSettings.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const sendTest = async () => {
    setTesting(true);
    try {
      const r = await api<{ to: string }>("/admissions/settings/test-email", {
        method: "POST",
        body: JSON.stringify({ details: d, programId: previewProgram || null }),
      });
      toast.success(t("admin.admissionSettings.testSent", { to: r.to }));
    } catch (err) {
      toast.error((err as Error).message || t("admin.admissionSettings.testFailed"));
    } finally {
      setTesting(false);
    }
  };

  const previewBody = useMemo(() => ({ details: d, programId: previewProgram || null }), [d, previewProgram]);

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <div className="space-y-6 min-w-0">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("admin.admissionSettings.congratsMessage")}</CardTitle>
            <CardDescription>
              {t("admin.admissionSettings.congratsDesc")}
              {data.isDefaultDetails && ` ${t("admin.admissionSettings.usingDefault")}`}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="adm-headline">{t("admin.admissionSettings.headline")}</Label>
              <Input id="adm-headline" maxLength={150} value={d.headline} onChange={(e) => set("headline", e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="adm-message">{t("admin.admissionSettings.message")}</Label>
              <Textarea id="adm-message" ref={messageRef} rows={6} maxLength={3000} value={d.message} onChange={(e) => set("message", e.target.value)} />
              <div className="flex flex-wrap gap-1.5" aria-label={t("admin.admissionSettings.insertPlaceholder")}>
                {data.placeholders.map((ph) => (
                  <button key={ph} type="button" onClick={() => insertPlaceholder(ph)} title={PLACEHOLDER_HELP[ph] ? t(PLACEHOLDER_HELP[ph]) : undefined} className="rounded-full border bg-muted/50 px-2 py-0.5 text-xs font-mono hover:bg-muted">
                    {ph}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">{t("admin.admissionSettings.placeholdersHelp")}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="adm-start">{t("admin.admissionSettings.startDate")}</Label>
              <Input id="adm-start" type="date" className="max-w-[200px]" value={d.startDate ?? ""} onChange={(e) => set("startDate", e.target.value || null)} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("admin.admissionSettings.nextSteps")}</CardTitle>
            <CardDescription>{t("admin.admissionSettings.nextStepsDesc")}</CardDescription>
          </CardHeader>
          <CardContent>
            <StepsEditor steps={d.nextSteps} onChange={(v) => set("nextSteps", v)} idPrefix="adm-step" />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("admin.admissionSettings.requiredDocuments")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ListEditor
              items={d.requiredDocuments}
              onChange={(v) => set("requiredDocuments", v)}
              placeholder={t("admin.admissionSettings.documentPlaceholder")}
              itemLabel={(n) => t("admin.admissionSettings.documentN", { n })}
              removeLabel={t("admin.admissionSettings.removeDocument")}
              addLabel={t("admin.admissionSettings.addDocument")}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("admin.admissionSettings.contactPerson")}</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="adm-cname">{t("admin.admissionSettings.name")}</Label>
              <Input id="adm-cname" maxLength={120} value={d.contactName} onChange={(e) => set("contactName", e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="adm-cemail">{t("admin.admissionSettings.email")}</Label>
              <Input id="adm-cemail" type="email" maxLength={200} value={d.contactEmail} onChange={(e) => set("contactEmail", e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="adm-cphone">{t("admin.admissionSettings.phone")}</Label>
              <PhoneInput id="adm-cphone" maxLength={50} value={d.contactPhone} onChange={(v) => set("contactPhone", v)} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("admin.admissionSettings.extraLinks")}</CardTitle>
            <CardDescription>{t("admin.admissionSettings.extraLinksDesc")}</CardDescription>
          </CardHeader>
          <CardContent>
            <LinksEditor links={d.extraLinks} onChange={(v) => set("extraLinks", v)} />
          </CardContent>
        </Card>

        <div className="flex flex-wrap gap-2 sticky bottom-0 bg-background/95 py-3 border-t">
          <Button onClick={save} disabled={saving} className="h-auto min-h-9 max-w-full whitespace-normal py-1.5 text-left">
            {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {t("admin.admissionSettings.saveDetails")}
          </Button>
          <Button variant="outline" onClick={sendTest} disabled={testing} className="h-auto min-h-9 max-w-full whitespace-normal py-1.5 text-left">
            {testing ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Send className="h-4 w-4 mr-2" />}
            {t("admin.admissionSettings.sendTest")}
          </Button>
          <Button variant="ghost" onClick={() => setD(data.defaults)} className="h-auto min-h-9 max-w-full whitespace-normal py-1.5 text-left">{t("admin.admissionSettings.resetDefault")}</Button>
        </div>
      </div>

      <div className="space-y-2 min-w-0 xl:sticky xl:top-4 self-start">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold">{t("admin.admissionSettings.livePreview")}</p>
          {data.programs.length > 0 && (
            <select aria-label={t("admin.admissionSettings.previewAsProgram")} className="h-8 min-w-0 max-w-full rounded-md border border-input bg-background px-2 text-xs" value={previewProgram} onChange={(e) => setPreviewProgram(e.target.value)}>
              <option value="">{t("admin.admissionSettings.sampleProgram")}</option>
              {data.programs.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          )}
        </div>
        <EmailPreview body={previewBody} />
      </div>
    </div>
  );
}

// ─── Per-program overrides ──────────────────────────────────────────────────
function ProgramOverrides({ data, onSaved }: { data: SettingsResponse; onSaved: () => void }) {
  const [programId, setProgramId] = useState<string>(data.programs[0]?.id ?? "");
  const program = data.programs.find((p) => p.id === programId);
  const [feeMode, setFeeMode] = useState<"default" | "free" | "custom">("default");
  const [fee, setFee] = useState("");
  const [message, setMessage] = useState("");
  const [useOwnSteps, setUseOwnSteps] = useState(false);
  const [steps, setSteps] = useState<NextStep[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const o = program?.override;
    const f = o?.applicationFeeCents;
    setFeeMode(f === null || f === undefined ? "default" : f === 0 ? "free" : "custom");
    setFee(f ? (f / 100).toFixed(2) : "");
    setMessage(o?.congratsMessage ?? "");
    setUseOwnSteps(!!o?.nextSteps?.length);
    setSteps(o?.nextSteps?.length ? o.nextSteps : data.details.nextSteps);
  }, [programId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (data.programs.length === 0) {
    return (
      <Card>
        <CardContent className="p-6 text-sm text-muted-foreground">
          <Rich
            text={t("admin.admissionSettings.noPrograms")}
            tags={{ link: (s) => <Link href="/dashboard/admin/programs" className="text-primary hover:underline">{s}</Link> }}
          />
        </CardContent>
      </Card>
    );
  }

  const save = async () => {
    const cents = feeMode === "default" ? null : feeMode === "free" ? 0 : Math.round(parseFloat(fee || "0") * 100);
    // "Its own amount" with nothing typed was saved as 0: free, without a word.
    if (feeMode === "custom" && !(cents !== null && cents >= data.minFeeCents)) {
      toast.error(t("admin.admissionSettings.minFee", { amount: formatMoney(data.minFeeCents, data.fee.currency) }));
      return;
    }
    setSaving(true);
    try {
      await api(`/admissions/programs/${programId}`, {
        method: "PUT",
        body: JSON.stringify({ applicationFeeCents: cents, congratsMessage: message.trim() || null, nextSteps: useOwnSteps ? steps : null }),
      });
      toast.success(t("admin.admissionSettings.programSaved", { name: program?.name }));
      onSaved();
    } catch (err) {
      toast.error((err as Error).message || t("admin.admissionSettings.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const schoolFee = data.fee.enabled ? formatMoney(data.fee.amountCents, data.fee.currency) : t("admin.admissionSettings.free");

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="text-base">{t("admin.admissionSettings.programOverrides")}</CardTitle>
          <CardDescription>{t("admin.admissionSettings.programOverridesDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-1.5">
            <Label htmlFor="ovr-program">{t("admin.admissionSettings.program")}</Label>
            <select id="ovr-program" className="h-10 w-full rounded-md border border-input bg-background px-2 text-sm" value={programId} onChange={(e) => setProgramId(e.target.value)}>
              {data.programs.map((p) => (
                <option key={p.id} value={p.id}>{p.name} · {priceText(p.price)}</option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">
              {t("admin.admissionSettings.price", { price: priceText(program?.price) })}{" "}
              <Link href="/dashboard/admin/programs" className="text-primary hover:underline">{t("admin.admissionSettings.changeInPrograms")}</Link>
            </p>
          </div>

          <div className="space-y-2">
            <Label>{t("admin.admissionSettings.feeForProgram")}</Label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-label={t("admin.admissionSettings.feeForProgram")}>
              {(
                [
                  ["default", t("admin.admissionSettings.schoolDefault", { fee: schoolFee })],
                  ["free", t("admin.admissionSettings.freeOption")],
                  ["custom", t("admin.admissionSettings.ownAmount")],
                ] as const
              ).map(([v, label]) => (
                <button key={v} type="button" role="radio" aria-checked={feeMode === v} onClick={() => setFeeMode(v)} className={`rounded-lg border p-2.5 text-left text-sm ${feeMode === v ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:border-primary/40"}`}>
                  {label}
                </button>
              ))}
            </div>
            {feeMode === "custom" && (
              <div className="flex items-center gap-2 max-w-xs">
                <Input aria-label={t("admin.admissionSettings.programFee")} type="number" min="0.5" step="0.01" value={fee} onChange={(e) => setFee(e.target.value)} placeholder="25.00" />
                <span className="text-sm text-muted-foreground">{data.fee.currency.toUpperCase()}</span>
              </div>
            )}
            {!data.fee.enabled && feeMode !== "default" && (
              <p className="text-xs text-muted-foreground">{t("admin.admissionSettings.schoolFeeOff")}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ovr-message">{t("admin.admissionSettings.programMessage")}</Label>
            <Textarea id="ovr-message" rows={4} maxLength={3000} value={message} placeholder={t("admin.admissionSettings.programMessagePlaceholder")} onChange={(e) => setMessage(e.target.value)} />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">{t("admin.admissionSettings.ownSteps")}</p>
                <p className="text-xs text-muted-foreground">{t("admin.admissionSettings.ownStepsOff")}</p>
              </div>
              <Switch checked={useOwnSteps} onCheckedChange={setUseOwnSteps} aria-label={t("admin.admissionSettings.ownSteps")} />
            </div>
            {useOwnSteps && <StepsEditor steps={steps} onChange={setSteps} idPrefix="ovr-step" />}
          </div>

          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {t("admin.admissionSettings.saveProgram")}
          </Button>
        </CardContent>
      </Card>
      <div className="space-y-2 min-w-0">
        <p className="text-sm font-semibold">{t("admin.admissionSettings.previewFor", { name: program?.name })}</p>
        <EmailPreview body={{ programId, programOverride: { congratsMessage: message.trim() || null, nextSteps: useOwnSteps ? steps : null } }} />
      </div>
    </div>
  );
}

export default function AdminAdmissionSettings() {
  const queryClient = useQueryClient();
  const { data, isLoading, refetch } = useQuery<SettingsResponse>({
    queryKey: ["admission-settings"],
    queryFn: () => api<SettingsResponse>("/admissions/settings"),
  });
  // A tab opened once stays in the page: what was typed in it is still there on coming back.
  const [opened, setOpened] = useState<string[]>([]);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admission-settings"] });

  return (
    <AdminLayout>
      <BackLink href="/dashboard/admin/admissions" label={t("admin.admissionSettings.backToAdmissions")} />
      <div className="space-y-6">
        <div>
          <h1>{t("admin.admissionSettings.title")}</h1>
          <p className="text-muted-foreground mt-0.5">{t("admin.admissionSettings.subtitle")}</p>
        </div>
        {isLoading ? (
          <Skeleton className="h-64 w-full" />
        ) : !data ? (
          <LoadFailed onRetry={() => void refetch()} />
        ) : (
          <Tabs defaultValue="details" onValueChange={(v) => setOpened((o) => (o.includes(v) ? o : [...o, v]))}>
            <TabsList className="flex-wrap h-auto">
              <TabsTrigger value="details">{t("admin.admissionSettings.tabDetails")}</TabsTrigger>
              <TabsTrigger value="fee">{t("admin.admissionSettings.applicationFee")}</TabsTrigger>
              <TabsTrigger value="programs">{t("admin.admissionSettings.tabPrograms")}</TabsTrigger>
            </TabsList>
            <TabsContent value="details" forceMount className="mt-4 data-[state=inactive]:hidden">
              <DetailsSettings data={data} onSaved={refresh} />
            </TabsContent>
            <TabsContent value="fee" forceMount={opened.includes("fee") || undefined} className="mt-4 max-w-2xl data-[state=inactive]:hidden">
              <FeeSettings data={data} onSaved={refresh} />
            </TabsContent>
            <TabsContent value="programs" forceMount={opened.includes("programs") || undefined} className="mt-4 data-[state=inactive]:hidden">
              <ProgramOverrides data={data} onSaved={refresh} />
            </TabsContent>
          </Tabs>
        )}
      </div>
    </AdminLayout>
  );
}
