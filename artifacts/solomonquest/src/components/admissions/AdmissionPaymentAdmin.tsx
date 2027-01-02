import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Undo2, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, ApiError } from "@/lib/admissions";
import { admissionPaymentError, paymentLines, type AdminPayment, type OwedRefund } from "@/lib/admissionPayments";
import { t } from "@/i18n";
import { formatDistance, formatMoneyCents } from "@/i18n/format";

const errorText = (err: unknown) => (err instanceof ApiError ? admissionPaymentError(err.code, err.message) : t("admissionPayments.errors.unknown"));

/** due, but only once it's approved / approved and waiting / wanted with the application. */
const stateOf = (p: AdminPayment) => (p.status !== "due" ? p.status : p.accepted ? "accepted" : p.payable ? "due" : "later");

export function AdmissionPaymentBadge({ payment, applicationStatus }: { payment?: AdminPayment | null; applicationStatus?: string }) {
  if (!payment || (payment.status === "due" && applicationStatus === "rejected")) return null;
  const s = stateOf(payment);
  const cls = s === "paid" ? "border-success/30 bg-success/10 text-success" : s === "accepted" || s === "due" || s === "refund_owed" ? "border-warning/40 bg-warning/10 text-warning" : "border-border bg-muted text-muted-foreground";
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${cls}`} data-testid="admission-payment-badge" data-state={s}>
      <Wallet className="h-3 w-3 shrink-0" aria-hidden="true" />
      {t(`admissionPayments.badge.${s}`)} · {formatMoneyCents(payment.amountCents, payment.currency)}
    </span>
  );
}

/** In an application: what is due, and what the school can do about it. */
export function AdmissionPaymentAdmin({ applicationId, applicationStatus, payment, onChanged }: {
  applicationId: string;
  applicationStatus: string;
  payment: AdminPayment;
  onChanged: (r: { applicationStatus: string | null; payment: AdminPayment | null }) => void;
}) {
  const [open, setOpen] = useState<null | "received" | "waive">(null);
  const [method, setMethod] = useState("zelle");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (what: "received" | "waive" | "remind", body: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const r = await api<{ applicationStatus: string | null; payment: AdminPayment | null }>(`/applications/${applicationId}/admission-payment/${what}`, { method: "POST", body: JSON.stringify(body) });
      toast.success(t(r.applicationStatus === "approved" ? "admissionPayments.admin.enrolledNow" : `admissionPayments.admin.done.${what}`));
      setOpen(null);
      setText("");
      onChanged(r);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const rejected = applicationStatus === "rejected";
  const s = stateOf(payment);
  const act = payment.status === "due" && !rejected;
  const money = (c: number) => formatMoneyCents(c, payment.currency);
  return (
    <div className={`space-y-3 rounded-lg border p-3 ${act && payment.payable ? "border-warning/50 bg-warning/5" : ""}`} data-testid="admission-payment-admin">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm font-medium"><Wallet className="h-4 w-4 text-muted-foreground" aria-hidden="true" />{t("admissionPayments.admin.title")}</p>
        <AdmissionPaymentBadge payment={payment} applicationStatus={applicationStatus} />
      </div>
      <dl className="space-y-1 text-sm">
        {paymentLines(payment).map((l) => (
          <div key={l.key} className="flex justify-between gap-3"><dt className="text-muted-foreground">{l.label}</dt><dd className="shrink-0">{l.amount}</dd></div>
        ))}
      </dl>
      {act && <p className="text-xs text-muted-foreground">{t(`admissionPayments.admin.hint.${s}`, { name: payment.payerName ?? "" })}</p>}
      {payment.status === "paid" && payment.paidAt && (
        <p className="text-xs text-muted-foreground">
          {t(payment.applied ? "admissionPayments.admin.credited" : "admissionPayments.admin.held", { when: formatDistance(payment.paidAt, { addSuffix: true }), method: t(`admissionPayments.method.${payment.method ?? "other"}`) })}
          {payment.reference && payment.method !== "stripe" ? ` · ${payment.reference}` : ""}
        </p>
      )}
      {payment.status === "waived" && <p className="text-xs text-muted-foreground break-words">{t("admissionPayments.admin.waived")}{payment.waiverReason ? ` ${t("admissionPayments.admin.reasonIs", { reason: payment.waiverReason })}` : ""}</p>}
      {(payment.status === "refund_owed" || payment.status === "refunding") && <p className="text-xs text-muted-foreground">{t(`admissionPayments.admin.${payment.status}`, { amount: money(payment.refundCents - payment.refundedCents) })}</p>}
      {payment.status === "refunded" && <p className="text-xs text-muted-foreground">{t("admissionPayments.admin.refunded", { amount: money(payment.refundedCents) })}</p>}
      {payment.status === "kept" && <p className="text-xs text-muted-foreground">{t("admissionPayments.admin.kept", { amount: money(payment.registrationCents) })}</p>}
      {payment.registrationCents > 0 && !payment.registrationRefundable && payment.status !== "kept" && (
        <p className="text-xs text-muted-foreground">{payment.termsAcceptedAt ? t("admissionPayments.admin.termsAgreed", { when: formatDistance(payment.termsAcceptedAt, { addSuffix: true }) }) : t("admissionPayments.admin.termsNotAgreed")}</p>
      )}

      {act && !open && (
        <div className="flex flex-wrap gap-2">
          {payment.payable && <Button size="sm" variant="outline" disabled={busy} onClick={() => { setText(""); setOpen("received"); }} data-testid="admission-received">{t("admissionPayments.admin.received")}</Button>}
          {payment.payable && <Button size="sm" variant="outline" disabled={busy} onClick={() => void run("remind")} data-testid="admission-remind">{t("admissionPayments.admin.remind")}</Button>}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setText(""); setOpen("waive"); }} data-testid="admission-waive">{t("admissionPayments.admin.waive")}</Button>
        </div>
      )}
      {act && open === "received" && (
        <div className="space-y-3" data-testid="admission-received-form">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="admission-method" className="text-xs">{t("admissionPayments.admin.how")}</Label>
              <Select value={method} onValueChange={setMethod}>
                <SelectTrigger id="admission-method"><SelectValue /></SelectTrigger>
                <SelectContent>{["zelle", "other"].map((m) => <SelectItem key={m} value={m}>{t(`admissionPayments.method.${m}`)}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="admission-reference" className="text-xs">{t("admissionPayments.admin.reference")}</Label>
              <Input id="admission-reference" maxLength={64} value={text} onChange={(e) => setText(e.target.value)} />
            </div>
          </div>
          <Row busy={busy} onCancel={() => setOpen(null)} onConfirm={() => void run("received", { method, reference: text.trim() || undefined })} label={t("admissionPayments.admin.receivedConfirm", { amount: money(payment.amountCents) })} testId="admission-received-confirm" />
        </div>
      )}
      {act && open === "waive" && (
        <div className="space-y-3" data-testid="admission-waive-form">
          <p className="text-xs text-muted-foreground">{t("admissionPayments.admin.waiveHint")}</p>
          <div className="space-y-1.5">
            <Label htmlFor="admission-waive-reason" className="text-xs">{t("admissionPayments.admin.reason")}</Label>
            <Input id="admission-waive-reason" maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <Row busy={busy} onCancel={() => setOpen(null)} onConfirm={() => void run("waive", { reason: text.trim() || undefined })} label={t("admissionPayments.admin.waive")} testId="admission-waive-confirm" />
        </div>
      )}
    </div>
  );
}

function Row({ busy, onCancel, onConfirm, label, testId }: { busy: boolean; onCancel: () => void; onConfirm: () => void; label: string; testId: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={busy} onClick={onConfirm} data-testid={testId}>{busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />}{label}</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>{t("common.cancel")}</Button>
    </div>
  );
}

/** Above the applications: money of declined people that has not gone back yet. */
export function RefundsOwed() {
  const qc = useQueryClient();
  const { data, isError, refetch } = useQuery({ queryKey: ["admission-refunds"], queryFn: () => api<{ refunds: OwedRefund[] }>("/admissions/refunds"), retry: false });
  const [busy, setBusy] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [reference, setReference] = useState("");
  const owed = data?.refunds ?? [];
  // "Couldn't read it" is not "nobody is owed money": say so, with a way to ask again.
  if (isError && !data) {
    return (
      <Card className="border-warning/50" data-testid="refunds-failed">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
          <p className="min-w-0 flex-1 basis-56 text-sm" role="alert">{t("admissionPayments.refunds.loadFailed")}</p>
          <Button size="sm" variant="outline" onClick={() => void refetch()}>{t("common.retry")}</Button>
        </CardContent>
      </Card>
    );
  }
  if (!owed.length) return null;
  const run = async (id: string, what: "sent" | "retry") => {
    setBusy(id);
    try {
      if (what === "sent") await api(`/admissions/refunds/${id}/sent`, { method: "POST", body: JSON.stringify({ reference: reference.trim() || undefined }) });
      else await api(`/admissions/refunds/${id}/retry`, { method: "POST" });
      toast.success(t(`admissionPayments.refunds.done.${what}`));
      setSending(null);
      setReference("");
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(null);
      void qc.invalidateQueries({ queryKey: ["admission-refunds"] });
    }
  };
  return (
    <Card className="border-warning/50" data-testid="refunds-owed">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><Undo2 className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />{t("admissionPayments.refunds.title")}</CardTitle>
        <CardDescription>{t("admissionPayments.refunds.desc")}</CardDescription>
      </CardHeader>
      <CardContent className="pt-0">
        <ul className="divide-y divide-border/70">
          {owed.map((p) => (
            <li key={p.id} className="space-y-2 py-3" data-testid="refund-owed">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 text-sm">
                  <p className="font-medium text-foreground break-words">{p.payerName || p.payerEmail}</p>
                  {p.payerEmail && <p className="text-muted-foreground break-all">{p.payerEmail}</p>}
                  <p className="text-xs text-muted-foreground">
                    {t(`admissionPayments.method.${p.method ?? "other"}`)}{p.reference && p.method !== "stripe" ? ` · ${p.reference}` : ""}
                    {p.studentName && p.studentName !== p.payerName ? ` · ${t("admissionPayments.refunds.for", { name: p.studentName })}` : ""}
                  </p>
                </div>
                <p className="font-semibold">{formatMoneyCents(p.owedCents, p.currency)}</p>
              </div>
              {p.status === "refunding" ? (
                <p className="text-xs text-muted-foreground">{t("admissionPayments.refunds.underWay")}</p>
              ) : sending === p.id ? (
                <div className="space-y-2">
                  <Label htmlFor={`refund-ref-${p.id}`} className="text-xs">{t("admissionPayments.admin.reference")}</Label>
                  <Input id={`refund-ref-${p.id}`} className="sm:max-w-xs" maxLength={64} value={reference} onChange={(e) => setReference(e.target.value)} />
                  <Row busy={busy === p.id} onCancel={() => setSending(null)} onConfirm={() => void run(p.id, "sent")} label={t("admissionPayments.refunds.sentConfirm")} testId="refund-sent-confirm" />
                </div>
              ) : (
                <>
                  {p.method === "stripe" && <p className="text-xs text-muted-foreground">{t("admissionPayments.refunds.failed")}</p>}
                  <div className="flex flex-wrap gap-2">
                    {p.method === "stripe" && <Button size="sm" disabled={busy !== null} onClick={() => void run(p.id, "retry")} data-testid="refund-retry">{busy === p.id && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />}{t("admissionPayments.refunds.retry")}</Button>}
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => { setReference(""); setSending(p.id); }} data-testid="refund-sent">{t("admissionPayments.refunds.sent")}</Button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
