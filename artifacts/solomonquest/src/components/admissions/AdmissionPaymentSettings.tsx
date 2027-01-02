import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { OwnerOnlyNote } from "@/components/ownerPowers/ownerPowers";
import { api, ApiError } from "@/lib/admissions";
import { admissionPaymentError, type PaymentAmounts, type PaymentRules, type PaymentSettings, type PayWhen } from "@/lib/admissionPayments";
import { t } from "@/i18n";
import { formatMoneyCents } from "@/i18n/format";

const KEY = ["admission-payment-settings"];
const WHENS: PayWhen[] = ["billed", "application", "approval"];
const rulesOf = (r: PaymentRules): PaymentRules => ({ applicantWhen: r.applicantWhen, sponsorWhen: r.sponsorWhen, sponsorRegistration: r.sponsorRegistration, sponsorTuition: r.sponsorTuition, registrationRefundable: r.registrationRefundable });

/** What applicants and sponsors pay to complete an admission, and when (the owner's, or an admin they allow). */
export function AdmissionPaymentSettings() {
  const q = useQuery({ queryKey: KEY, queryFn: () => api<PaymentSettings>("/admissions/payment-settings") });
  // What is being typed stays through a refresh that fails, or that only brings something the form doesn't hold (a way to pay just connected).
  if (q.isError && !q.data) return <Card><CardContent className="space-y-3 py-8 text-center text-muted-foreground"><p role="alert">{t("admissionPayments.settings.loadFailed")}</p><Button variant="outline" onClick={() => void q.refetch()}>{t("common.retry")}</Button></CardContent></Card>;
  if (!q.data) return <Skeleton className="h-64 w-full rounded-xl" />;
  if (!q.data.available) return <p className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm" role="alert">{t("admissionPayments.errors.admission_payments_unavailable")}</p>;
  return <Editor key={JSON.stringify([q.data.canEdit, rulesOf(q.data.school), q.data.programs.map((p) => [p.id, p.own && rulesOf(p.own)])])} saved={q.data} />;
}

function Editor({ saved }: { saved: PaymentSettings }) {
  const qc = useQueryClient();
  const start = () => ({ school: rulesOf(saved.school), own: Object.fromEntries(saved.programs.filter((p) => p.own).map((p) => [p.id, rulesOf(p.own!)])) as Record<string, PaymentRules> });
  const [d, setD] = useState(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  const dirty = JSON.stringify(d) !== JSON.stringify(start());
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const all = [d.school, ...Object.values(d.own)];
  const asks = all.some((r) => r.applicantWhen !== "billed" || r.sponsorWhen !== "billed");
  const noWay = asks && !saved.ways.card && !saved.ways.zelle && !saved.ways.instructions;
  const save = async () => {
    setError(null);
    if (all.some((r) => r.sponsorWhen !== "billed" && !r.sponsorRegistration && !r.sponsorTuition)) return setError(t("admissionPayments.settings.chooseWhat"));
    setBusy(true);
    try {
      const next = await api<PaymentSettings>("/admissions/payment-settings", { method: "PUT", body: JSON.stringify({ school: d.school, programs: Object.entries(d.own).map(([programId, r]) => ({ programId, ...r })) }) });
      toast.success(t("admissionPayments.settings.saved"));
      qc.setQueryData(KEY, next);
    } catch (err) {
      setError(err instanceof ApiError ? (err.code === "owner_power_required" ? t("admin.ownerPowers.locked") : admissionPaymentError(err.code, err.message)) : t("admissionPayments.errors.unknown"));
    } finally {
      setBusy(false);
    }
  };
  const nameOf = (id: string) => saved.programs.find((p) => p.id === id)?.name ?? "";
  const without = saved.programs.filter((p) => p.isActive && !d.own[p.id]);
  return (
    <div className="space-y-4" data-testid="admission-payment-settings">
      {!saved.canEdit && <OwnerOnlyNote />}
      <fieldset disabled={!saved.canEdit || busy} className="m-0 min-w-0 space-y-4 border-0 p-0">
        {noWay && (
          <p className="flex items-start gap-2 rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm" role="alert">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            <span>{t("admissionPayments.errors.no_way_to_pay")} <Link href="/dashboard/admin/accounting?tab=settings" className="font-medium underline underline-offset-4">{t("admissionPayments.settings.setUpWays")}</Link></span>
          </p>
        )}
        <Rules id="school" title={t("admissionPayments.settings.wholeSchool")} rules={d.school} amounts={saved.school.amounts} sponsorship={saved.sponsorshipEnabled} disabled={!saved.canEdit || busy} onChange={(school) => setD((v) => ({ ...v, school }))} />
        {Object.keys(d.own).map((id) => (
          <Rules
            key={id}
            id={id}
            title={nameOf(id)}
            rules={d.own[id]}
            amounts={saved.programs.find((p) => p.id === id)!.amounts}
            sponsorship={saved.sponsorshipEnabled}
            disabled={!saved.canEdit || busy}
            onChange={(r) => setD((v) => ({ ...v, own: { ...v.own, [id]: r } }))}
            onRemove={() => setD((v) => { const own = { ...v.own }; delete own[id]; return { ...v, own }; })}
          />
        ))}
        {without.length > 0 && (
          <div className="flex flex-col gap-2 rounded-xl border border-dashed border-border p-4 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1 space-y-1.5">
              <Label htmlFor="admission-own-program">{t("admissionPayments.settings.ownFor")}</Label>
              <Select value={adding} onValueChange={setAdding} disabled={!saved.canEdit || busy}>
                <SelectTrigger id="admission-own-program"><SelectValue placeholder={t("admissionPayments.settings.chooseProgram")} /></SelectTrigger>
                <SelectContent>{without.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <Button type="button" variant="outline" disabled={!adding} onClick={() => { setD((v) => ({ ...v, own: { ...v.own, [adding]: { ...v.school } } })); setAdding(""); }} data-testid="admission-own-add">
              <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />{t("admissionPayments.settings.add")}
            </Button>
          </div>
        )}
        <p className="text-xs text-muted-foreground">{t("admissionPayments.settings.laterOnly")}</p>
        {error && <p className="text-sm text-destructive" role="alert" data-testid="admission-payment-error">{error}</p>}
        <div className="flex justify-end">
          <Button type="button" onClick={() => void save()} disabled={!dirty || busy || !saved.canEdit} data-testid="admission-payment-save">{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}{t("common.save")}</Button>
        </div>
      </fieldset>
    </div>
  );
}

function When({ id, value, onChange, disabled }: { id: string; value: PayWhen; onChange: (v: PayWhen) => void; disabled: boolean }) {
  return (
    <RadioGroup value={value} onValueChange={(v) => onChange(v as PayWhen)} disabled={disabled} className="grid-cols-1 gap-2" aria-labelledby={`${id}-label`}>
      {WHENS.map((w) => (
        <label key={w} htmlFor={`${id}-${w}`} className={`flex min-w-0 cursor-pointer items-start gap-3 rounded-lg border p-3 ${value === w ? "border-primary/50 bg-primary/5" : "border-border"}`}>
          <RadioGroupItem id={`${id}-${w}`} value={w} className="h-6 w-6 shrink-0" data-testid={`${id}-${w}`} />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <span className="block text-sm font-medium text-foreground">{t(`admissionPayments.settings.when.${w}.label`)}{w === "approval" && <> <span className="font-normal text-muted-foreground">{t("admissionPayments.settings.recommended")}</span></>}</span>
            <span className="block text-xs text-muted-foreground">{t(`admissionPayments.settings.when.${w}.desc`)}</span>
          </span>
        </label>
      ))}
    </RadioGroup>
  );
}

function Rules({ id, title, rules, amounts, sponsorship, disabled, onChange, onRemove }: {
  id: string;
  title: string;
  rules: PaymentRules;
  amounts: PaymentAmounts;
  sponsorship: boolean;
  disabled: boolean;
  onChange: (r: PaymentRules) => void;
  onRemove?: () => void;
}) {
  const set = (patch: Partial<PaymentRules>) => onChange({ ...rules, ...patch });
  const reg = amounts.registration;
  const share = amounts.share;
  const withApplication = rules.applicantWhen === "application" || (rules.sponsorWhen === "application" && rules.sponsorRegistration);
  const asked = rules.applicantWhen !== "billed" || (rules.sponsorWhen !== "billed" && rules.sponsorRegistration);
  return (
    <Card data-testid={`admission-rules-${id}`}>
      <CardContent className="space-y-6 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="min-w-0 font-semibold text-foreground break-words">{title}</h3>
          {onRemove && <Button type="button" size="sm" variant="ghost" onClick={onRemove}><Trash2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />{t("admissionPayments.settings.useSchool")}</Button>}
        </div>
        <p className="text-sm text-muted-foreground">
          {reg ? t("admissionPayments.settings.feeIs", { amount: formatMoneyCents(reg.amountCents, reg.currency) }) : t("admissionPayments.settings.noFee")}{" "}
          <a href="#fees-heading" className="font-medium text-foreground underline underline-offset-4">{t("admissionPayments.settings.changeFee")}</a>
        </p>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="min-w-0 space-y-3">
            <p id={`applicant-${id}-label`} className="text-sm font-semibold">{t("admissionPayments.settings.applicantWhen")}</p>
            <When id={`applicant-${id}`} value={rules.applicantWhen} disabled={disabled} onChange={(applicantWhen) => set({ applicantWhen })} />
          </div>
          <div className="space-y-3">
            <p id={`sponsor-${id}-label`} className="text-sm font-semibold">{t("admissionPayments.settings.sponsorWhen")}</p>
            {!sponsorship && <p className="text-xs text-muted-foreground">{t("admissionPayments.settings.sponsorshipOff")} <Link href="/dashboard/admin/giving?tab=settings" className="font-medium text-foreground underline underline-offset-4">{t("nav.giving")}</Link></p>}
            <When id={`sponsor-${id}`} value={rules.sponsorWhen} disabled={disabled} onChange={(sponsorWhen) => set({ sponsorWhen })} />
            {rules.sponsorWhen !== "billed" && (
              <div className="space-y-2 rounded-lg bg-muted/40 p-3">
                <p className="text-sm font-medium">{t("admissionPayments.settings.sponsorPays")}</p>
                <label htmlFor={`sp-reg-${id}`} className="flex cursor-pointer items-start gap-2.5 text-sm">
                  <Checkbox id={`sp-reg-${id}`} className="mt-0.5" checked={rules.sponsorRegistration} disabled={disabled} onCheckedChange={(v) => set({ sponsorRegistration: v === true })} />
                  <span>{t("admissionPayments.registration")}{reg ? ` · ${formatMoneyCents(reg.amountCents, reg.currency)}` : ""}</span>
                </label>
                <label htmlFor={`sp-tuition-${id}`} className="flex cursor-pointer items-start gap-2.5 text-sm">
                  <Checkbox id={`sp-tuition-${id}`} className="mt-0.5" checked={rules.sponsorTuition} disabled={disabled} onCheckedChange={(v) => set({ sponsorTuition: v === true })} />
                  <span>{t("admissionPayments.settings.smallestShare")}{share ? ` · ${share.percent}% = ${formatMoneyCents(share.amountCents, share.currency)}` : ""}</span>
                </label>
                <p className="text-xs text-muted-foreground">{t("admissionPayments.settings.shareWhere")} <Link href="/dashboard/admin/giving?tab=settings" className="font-medium text-foreground underline underline-offset-4">{t("nav.giving")}</Link></p>
              </div>
            )}
          </div>
        </div>
        {withApplication && (
          <div className="space-y-2 rounded-lg border border-border p-3" data-testid={`refundable-${id}`}>
            <div className="flex items-start justify-between gap-4">
              <label htmlFor={`refundable-switch-${id}`} className="min-w-0 cursor-pointer">
                <span className="block text-sm font-medium text-foreground">{t("admissionPayments.settings.refundable")}</span>
                <span className="block text-xs text-muted-foreground">{t(rules.registrationRefundable ? "admissionPayments.settings.refundableOn" : "admissionPayments.settings.refundableOff")}</span>
              </label>
              <Switch id={`refundable-switch-${id}`} data-testid={`refundable-switch-${id}`} checked={rules.registrationRefundable} disabled={disabled} onCheckedChange={(registrationRefundable) => set({ registrationRefundable })} />
            </div>
          </div>
        )}
        {asked && !reg && <p className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm" role="note">{t("admissionPayments.settings.noFeeAsked")}</p>}
      </CardContent>
    </Card>
  );
}
