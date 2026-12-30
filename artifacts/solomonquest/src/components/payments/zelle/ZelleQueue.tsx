import { schoolToday } from "@/lib/schoolDay";
import { useCallback, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { CheckCircle2, Download, FileText, Inbox, Loader2, RotateCcw, XCircle } from "lucide-react";
import { apiFetch, apiJson, money, toCents } from "@/components/accounting/shared";
import { cn } from "@/lib/utils";
import { useLatest } from "@/lib/latest";
import { t } from "@/i18n";
import { formatDateTime, formatRelative } from "@/i18n/format";
import { LIMITS, plainAmount, type ZelleReport } from "./zelleApi";

interface QueueResponse {
  reports: ZelleReport[];
  pendingCount: number;
  setUp: boolean;
}

/** Pending Zelle reports for the admin dashboard ("Needs you today"). */
export function useZellePending() {
  return useQuery<QueueResponse>({
    queryKey: ["zelle-queue", "pending"],
    queryFn: () => apiJson<QueueResponse>("/api/accounting/zelle/reports?status=pending"),
    retry: false,
    staleTime: 30_000,
  });
}

const FILTERS = ["pending", "confirmed", "rejected", "all"] as const;

/**
 * Accounting > Zelle: payments people say they sent. The school checks its
 * bank, then confirms (records the payment, sends the receipt) or marks it
 * not received (the payer is told why).
 */
export function ZelleQueue({ onChanged }: { onChanged?: () => void }) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("pending");
  const [data, setData] = useState<QueueResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<ZelleReport | null>(null);
  const [rejecting, setRejecting] = useState<ZelleReport | null>(null);
  const [reopening, setReopening] = useState<ZelleReport | null>(null);

  const latest = useLatest();
  const load = useCallback(async () => {
    const stillWanted = latest();
    try {
      const answer = await apiJson<QueueResponse>(`/api/accounting/zelle/reports?status=${filter}`);
      if (!stillWanted()) return;
      setData(answer);
      setError(null);
    } catch (e: any) {
      if (stillWanted()) setError(e.message);
    }
  }, [filter, latest]);
  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  const done = async () => {
    setConfirming(null);
    setRejecting(null);
    setReopening(null);
    await load();
    onChanged?.();
  };

  const exportCsv = async () => {
    const res = await apiFetch("/api/accounting/export/zelle");
    if (!res.ok) {
      toast.error(t("zelle.queue.exportFailed"));
      return;
    }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = `zelle-payments-${schoolToday()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="space-y-4" data-testid="zelle-queue">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h2 className="sq-section-title text-foreground">
            {t("zelle.queue.title", { count: data?.pendingCount ?? 0 })}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{t("zelle.queue.lead")}</p>
        </div>
        <Button variant="outline" size="sm" className="self-start rounded-full" onClick={exportCsv}>
          <Download className="mr-1.5 h-4 w-4" /> {t("zelle.queue.export")}
        </Button>
      </div>
      <div className="flex flex-wrap gap-2" role="tablist" aria-label={t("zelle.queue.filter")}>
        {FILTERS.map((f) => (
          <Button key={f} size="sm" variant={filter === f ? "default" : "outline"} className="rounded-full" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}>
            {t(`zelle.queue.filters.${f}`)}
          </Button>
        ))}
      </div>

      {error ? (
        <p className="sq-card p-6 text-sm text-muted-foreground">{error}</p>
      ) : !data ? (
        <div className="space-y-3"><Skeleton className="h-28 rounded-2xl" /><Skeleton className="h-28 rounded-2xl" /></div>
      ) : data.reports.length === 0 ? (
        <div className="sq-card flex flex-col items-center gap-2 px-6 py-12 text-center">
          <Inbox className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
          <p className="font-medium text-foreground">{filter === "pending" ? t("zelle.queue.emptyPending") : t("zelle.queue.empty")}</p>
          {filter === "pending" && <p className="max-w-md text-sm text-muted-foreground">{t("zelle.queue.emptyPendingBody")}</p>}
        </div>
      ) : (
        <ul className="space-y-3">
          {data.reports.map((r) => (
            <li key={r.id} className="sq-card px-5 py-4 sm:px-6" data-testid="zelle-queue-row">
              <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="sq-numeral text-[1.9rem] leading-none text-foreground">{money(r.receivedAmountCents ?? r.amountCents, r.currency)}</span>
                    <span className="rounded-full border border-gold/50 bg-gold/10 px-2.5 py-0.5 font-mono text-xs tracking-wider text-foreground" data-testid="zelle-queue-memo">{r.memoCode}</span>
                    <span className="text-xs text-muted-foreground">{r.purpose === "application_fee" ? t("zelle.queue.purposeFee") : t("zelle.queue.purposeTuition")}</span>
                  </div>
                  <dl className="grid grid-cols-[fit-content(50%)_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm [&>dt]:min-w-0 [&>dt]:break-words">
                    <dt className="text-muted-foreground">{t("zelle.queue.payer")}</dt>
                    <dd className="min-w-0 break-words text-foreground">
                      {r.payerName || "—"}
                      {!r.payerIsStudent && r.purpose === "tuition" && <span className="text-muted-foreground"> · {t("zelle.queue.parent")}</span>}
                    </dd>
                    {(r.payerIsStudent || r.purpose === "application_fee") ? null : (
                      <>
                        <dt className="text-muted-foreground">{t("zelle.queue.student")}</dt>
                        <dd className="min-w-0 break-words text-foreground">{r.studentName || "—"}</dd>
                      </>
                    )}
                    <dt className="text-muted-foreground">{t("zelle.queue.confirmation")}</dt>
                    <dd className="min-w-0 break-all text-foreground">{r.confirmationRef || <span className="break-normal text-muted-foreground">{t("zelle.queue.none")}</span>}</dd>
                    <dt className="text-muted-foreground">{t("zelle.queue.reported")}</dt>
                    <dd className="text-foreground" title={formatDateTime(r.createdAt)}>{formatRelative(r.createdAt)}</dd>
                    {r.note && (
                      <>
                        <dt className="text-muted-foreground">{t("zelle.queue.payerNote")}</dt>
                        <dd className="min-w-0 whitespace-pre-wrap break-words text-foreground">{r.note}</dd>
                      </>
                    )}
                    {r.status !== "pending" && (
                      <>
                        <dt className="text-muted-foreground">{t("zelle.queue.outcome")}</dt>
                        <dd className="min-w-0 break-words text-foreground">
                          {t(`zelle.status.${r.status}`)}
                          {r.reviewedByName ? ` · ${r.reviewedByName}` : ""}
                          {r.reviewNote ? ` · ${r.reviewNote}` : ""}
                        </dd>
                      </>
                    )}
                  </dl>
                </div>
                <div className="flex shrink-0 flex-col gap-2 sm:flex-row md:flex-col lg:flex-row">
                  {r.status === "pending" ? (
                    <>
                      <Button className="h-11 rounded-full px-5" onClick={() => setConfirming(r)} data-testid="zelle-confirm-open">
                        <CheckCircle2 className="mr-1.5 h-4 w-4" aria-hidden="true" /> {t("zelle.queue.confirm")}
                      </Button>
                      <Button variant="outline" className="h-11 rounded-full px-5" onClick={() => setRejecting(r)} data-testid="zelle-reject-open">
                        <XCircle className="mr-1.5 h-4 w-4" aria-hidden="true" /> {t("zelle.queue.reject")}
                      </Button>
                    </>
                  ) : r.status === "confirmed" || r.status === "rejected" ? (
                    <>
                      {r.receiptPath && (
                        <Button asChild variant="ghost" size="sm">
                          <a href={r.receiptPath}><FileText className="mr-1 h-3.5 w-3.5" /> {t("zelle.queue.receipt")}</a>
                        </Button>
                      )}
                      <Button variant="outline" size="sm" className="rounded-full" onClick={() => setReopening(r)} data-testid="zelle-reopen-open">
                        <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                        {r.status === "confirmed" ? t("zelle.queue.undoConfirm") : t("zelle.queue.undoReject")}
                      </Button>
                    </>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      {confirming && <ConfirmDialog report={confirming} onClose={() => setConfirming(null)} onDone={done} />}
      {rejecting && <RejectDialog report={rejecting} onClose={() => setRejecting(null)} onDone={done} />}
      {reopening && <ReopenDialog report={reopening} onClose={() => setReopening(null)} onDone={done} />}
    </section>
  );
}

function ConfirmDialog({ report, onClose, onDone }: { report: ZelleReport; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(plainAmount(report.amountCents));
  const [date, setDate] = useState(schoolToday());
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const cents = toCents(amount);
  const fee = report.purpose === "application_fee";
  const amountBad = !fee && (cents === null || cents <= 0);

  const submit = async () => {
    setBusy(true);
    try {
      const r = await apiJson<{ receiptPath: string | null }>(`/api/accounting/zelle/reports/${report.id}/confirm`, {
        method: "POST",
        body: JSON.stringify({ receivedAmountCents: fee ? undefined : cents, receivedOn: date, note: note.trim() || undefined }),
      });
      toast.success(fee ? t("zelle.queue.confirmedFeeToast") : t("zelle.queue.confirmedToast"), {
        action: r.receiptPath ? { label: t("zelle.queue.receipt"), onClick: () => window.open(r.receiptPath!, "_self") } : undefined,
      });
      onDone();
    } catch (e: any) {
      toast.error(e?.message || t("zelle.queue.confirmFailed"));
      if ((e?.body as { code?: string } | undefined)?.code === "not_pending") onDone();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-[min(94vw,32rem)]">
        <DialogHeader>
          <DialogTitle>{t("zelle.queue.confirmTitle")}</DialogTitle>
          <DialogDescription>
            {t("zelle.queue.confirmBody", { amount: money(report.amountCents, report.currency), memo: report.memoCode, name: report.payerName ?? "" })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {!fee && (
            <div className="space-y-1.5">
              <Label htmlFor="zelle-received">{t("zelle.queue.receivedAmount")}</Label>
              <Input id="zelle-received" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={amountBad} />
              <p className={cn("text-xs", amountBad ? "text-destructive" : "text-muted-foreground")}>
                {amountBad ? t("zelle.queue.receivedInvalid") : cents !== null && cents !== report.amountCents ? t("zelle.queue.receivedDiffers", { amount: money(report.amountCents, report.currency) }) : t("zelle.queue.receivedHelp")}
              </p>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="zelle-received-on">{t("zelle.queue.receivedOn")}</Label>
            <Input id="zelle-received-on" type="date" value={date} max={schoolToday()} onChange={(e) => setDate(e.target.value)} className="w-[180px]" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="zelle-confirm-note">{t("zelle.queue.noteOptional")}</Label>
            <Textarea id="zelle-confirm-note" rows={2} maxLength={LIMITS.reason} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <p className="text-xs text-muted-foreground">{fee ? t("zelle.queue.confirmFeeWhat") : t("zelle.queue.confirmWhat")}</p>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose}>{t("zelle.queue.back")}</Button>
          <Button onClick={submit} disabled={busy || amountBad || !date} data-testid="zelle-confirm-submit">
            {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            {t("zelle.queue.confirmSubmit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RejectDialog({ report, onClose, onDone }: { report: ZelleReport; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const ok = reason.trim().length >= 3;
  const submit = async () => {
    setBusy(true);
    try {
      await apiJson(`/api/accounting/zelle/reports/${report.id}/reject`, { method: "POST", body: JSON.stringify({ reason }) });
      toast.success(t("zelle.queue.rejectedToast"));
      onDone();
    } catch (e: any) {
      toast.error(e?.message || t("zelle.queue.rejectFailed"));
      if ((e?.body as { code?: string } | undefined)?.code === "not_pending") onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-[min(94vw,32rem)]">
        <DialogHeader>
          <DialogTitle>{t("zelle.queue.rejectTitle")}</DialogTitle>
          <DialogDescription>{t("zelle.queue.rejectBody", { amount: money(report.amountCents, report.currency), memo: report.memoCode })}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="zelle-reject-reason">{t("zelle.queue.reasonLabel")}</Label>
          <Textarea id="zelle-reject-reason" rows={3} maxLength={LIMITS.reason} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("zelle.queue.reasonPlaceholder")} />
          <p className="text-xs text-muted-foreground">{t("zelle.queue.reasonHelp")}</p>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose}>{t("zelle.queue.back")}</Button>
          <Button variant="destructive" onClick={submit} disabled={busy || !ok} data-testid="zelle-reject-submit">
            {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            {t("zelle.queue.rejectSubmit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Undo a review made by mistake: the payment goes back to "waiting". */
function ReopenDialog({ report, onClose, onDone }: { report: ZelleReport; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const ok = reason.trim().length >= 3;
  const wasConfirmed = report.status === "confirmed";
  const fee = report.purpose === "application_fee";
  const submit = async () => {
    setBusy(true);
    try {
      await apiJson(`/api/accounting/zelle/reports/${report.id}/reopen`, { method: "POST", body: JSON.stringify({ reason }) });
      toast.success(t("zelle.queue.reopenedToast"));
      onDone();
    } catch (e: any) {
      toast.error(e?.message || t("zelle.queue.reopenFailed"));
      if ((e?.body as { code?: string } | undefined)?.code === "changed") onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-[min(94vw,32rem)]">
        <DialogHeader>
          <DialogTitle>{wasConfirmed ? t("zelle.queue.undoConfirmTitle") : t("zelle.queue.undoRejectTitle")}</DialogTitle>
          <DialogDescription>
            {t("zelle.queue.undoBody", { amount: money(report.receivedAmountCents ?? report.amountCents, report.currency), memo: report.memoCode })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {wasConfirmed && (
            <p className="rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm text-foreground">
              {fee ? t("zelle.queue.undoConfirmFeeWhat") : t("zelle.queue.undoConfirmWhat")}
            </p>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="zelle-reopen-reason">{t("zelle.queue.undoReasonLabel")}</Label>
            <Textarea id="zelle-reopen-reason" rows={2} maxLength={LIMITS.reason} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("zelle.queue.undoReasonPlaceholder")} />
            <p className="text-xs text-muted-foreground">{t("zelle.queue.undoReasonHelp")}</p>
          </div>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose}>{t("zelle.queue.back")}</Button>
          <Button onClick={submit} disabled={busy || !ok} data-testid="zelle-reopen-submit">
            {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            {t("zelle.queue.undoSubmit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
