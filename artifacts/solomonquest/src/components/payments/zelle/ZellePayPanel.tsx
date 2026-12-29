import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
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
import { toast } from "sonner";
import { Check, CheckCircle2, Clock, Copy, Download, FileText, Loader2, QrCode, Send, XCircle } from "lucide-react";
import { apiJson, money, toCents } from "@/components/accounting/shared";
import { LoadFailed } from "@/components/common/States";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { formatDateTime } from "@/i18n/format";
import {
  LIMITS,
  clearDraft,
  copyText,
  draftKey,
  loadDraft,
  plainAmount,
  saveDraft,
  type PayInfo,
  type ZellePurpose,
  type ZelleRecipient,
  type ZelleReport,
} from "./zelleApi";

/**
 * "Pay with Zelle (US bank accounts only)" for a student's or a parent's
 * tuition, or an applicant's application fee.
 *
 * The platform never sees Zelle money. The payer copies the school's Zelle
 * email/phone, the amount and a memo code into their own bank app, sends it,
 * then comes back and reports "I've sent it"; the school confirms once the
 * money shows in its bank. The in-progress payment survives a trip to the
 * bank app (reload / app switch) via sessionStorage.
 */
export function ZellePayPanel({
  purpose,
  studentId,
  applicationId,
  onChanged,
  className,
}: {
  purpose: ZellePurpose;
  /** A parent's linked child; omit for the signed-in student. */
  studentId?: string | null;
  applicationId?: string | null;
  onChanged?: () => void;
  className?: string;
}) {
  const query = applicationId ? `?applicationId=${encodeURIComponent(applicationId)}` : studentId ? `?studentId=${encodeURIComponent(studentId)}` : "";
  const key = draftKey(purpose, studentId ?? null, applicationId ?? null);
  const [info, setInfo] = useState<PayInfo | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [memo, setMemo] = useState<{ code: string; token: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [option, setOption] = useState<"next" | "full" | "custom">("next");
  const [custom, setCustom] = useState("");
  const [confirmationRef, setConfirmationRef] = useState("");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [dupAsk, setDupAsk] = useState<ZelleReport | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const restored = useRef(false);

  const load = useCallback(async () => {
    try {
      const d = await apiJson<PayInfo>(`/api/zelle/pay-info${query}`);
      setInfo(d);
      setLoadError(false);
      // Back from the bank app: keep the memo code they already typed in.
      const draft = loadDraft(key);
      const used = new Set(d.reports.map((r) => r.memoCode));
      if (draft && d.available && !used.has(draft.memoCode)) {
        setMemo({ code: draft.memoCode, token: draft.memoToken });
        if (!restored.current) {
          setOption(draft.option);
          setCustom(draft.custom);
          setOpen(draft.open);
          restored.current = true;
        }
      } else {
        if (draft) clearDraft(key);
        setMemo(d.memoCode && d.memoToken ? { code: d.memoCode, token: d.memoToken } : null);
      }
    } catch {
      setLoadError(true);
    }
  }, [query, key]);

  useEffect(() => {
    load();
  }, [load]);

  const amounts = info?.amounts;
  const available = !!(info?.available && info.zelle && memo && amounts);
  // What's left to report once payments already reported (and not yet confirmed) arrive.
  const outstanding = amounts ? Math.max(0, amounts.outstandingCents - amounts.pendingCents) : 0;
  const nextCents = amounts?.nextCents != null ? Math.min(amounts.nextCents, outstanding) : null;
  // "Next installment" only when it's a real choice.
  const showNext = purpose === "tuition" && nextCents !== null && nextCents > 0 && nextCents < outstanding;
  const effectiveOption = option === "next" && !showNext ? "full" : option;
  const amountCents = useMemo(() => {
    if (!amounts) return null;
    if (purpose === "application_fee") return amounts.feeCents ?? null;
    if (effectiveOption === "next") return nextCents;
    if (effectiveOption === "full") return outstanding;
    return toCents(custom);
  }, [amounts, purpose, effectiveOption, nextCents, custom]);
  const customError =
    purpose === "tuition" && effectiveOption === "custom" && custom.trim() !== ""
      ? amountCents === null || amountCents <= 0
        ? t("zelle.pay.amountInvalid")
        : amountCents < Math.min(100, outstanding)
        ? t("zelle.pay.amountMin", { amount: money(Math.min(100, outstanding), "usd") })
        : amountCents > outstanding
        ? t("zelle.pay.amountMax", { amount: money(outstanding, "usd") })
        : null
      : null;
  const amountOk = amountCents !== null && amountCents > 0 && !customError;

  // Remember the in-progress payment while they're in their bank app.
  useEffect(() => {
    if (!memo || !open) return;
    saveDraft(key, { memoCode: memo.code, memoToken: memo.token, option, custom, open });
  }, [memo, open, option, custom, key]);

  const submit = async (confirmDuplicate = false) => {
    if (!memo || !amountOk) return;
    setSending(true);
    try {
      await apiJson<{ report: ZelleReport }>("/api/zelle/reports", {
        method: "POST",
        body: JSON.stringify({
          purpose,
          studentId: studentId ?? undefined,
          applicationId: applicationId ?? undefined,
          option: purpose === "tuition" ? effectiveOption : undefined,
          amountCents: purpose === "tuition" && effectiveOption === "custom" ? amountCents : undefined,
          memoCode: memo.code,
          memoToken: memo.token,
          confirmationRef: confirmationRef.trim() || undefined,
          note: note.trim() || undefined,
          confirmDuplicate,
        }),
      });
      clearDraft(key);
      toast.success(t("zelle.pay.reportedToast"));
      setOpen(false);
      setConfirmationRef("");
      setNote("");
      setCustom("");
      setDupAsk(null);
      await load();
      onChanged?.();
    } catch (e: any) {
      const body = e?.body as { code?: string; existing?: ZelleReport } | undefined;
      if (body?.code === "duplicate" && body.existing) {
        setDupAsk(body.existing);
      } else if (body?.code === "memo_invalid" || body?.code === "memo_used") {
        clearDraft(key);
        toast.error(t("zelle.pay.memoExpired"));
        await load();
      } else {
        toast.error(e?.message || t("zelle.pay.reportFailed"));
      }
    } finally {
      setSending(false);
    }
  };

  const cancelReport = async (id: string) => {
    setCancelling(id);
    try {
      await apiJson(`/api/zelle/reports/${id}/cancel`, { method: "POST" });
      toast.success(t("zelle.pay.cancelledToast"));
      await load();
      onChanged?.();
    } catch (e: any) {
      toast.error(e?.message || t("zelle.pay.cancelFailed"));
    } finally {
      setCancelling(null);
    }
  };

  // What is on screen stays when reading it again fails: right after "I've sent it", the whole panel used to vanish.
  if (!info) return loadError ? <LoadFailed onRetry={() => void load()} /> : null;
  if (!info.zelle) return null;
  const reports = info.reports;
  if (!available && reports.length === 0) return null;
  const zelle = info.zelle;

  return (
    <section className={cn("sq-card overflow-hidden", className)} data-testid="zelle-panel" aria-labelledby="zelle-title">
      <div className="px-5 pt-5 sm:px-6 sm:pt-6">
        <p className="sq-label flex items-center gap-2 text-muted-foreground">
          <span aria-hidden="true" className="h-px w-5 bg-gold" />
          {t("zelle.pay.eyebrow")}
        </p>
        <h2 id="zelle-title" className="mt-2 text-lg font-semibold text-foreground">
          {t("zelle.pay.title")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground" data-testid="zelle-us-only">
          {info.onlinePayments ? t("zelle.pay.usOnlyCard") : t("zelle.pay.usOnly")}
        </p>
      </div>

      {available && !open && (
        <div className="px-5 pb-5 pt-4 sm:px-6">
          <Button className="w-full sm:w-auto rounded-full" onClick={() => setOpen(true)} data-testid="zelle-open">
            <Send className="mr-2 h-4 w-4" aria-hidden="true" />
            {t("zelle.pay.open")}
          </Button>
        </div>
      )}

      {available && open && amounts && memo && (
        <div className="space-y-6 px-5 pb-6 pt-5 sm:px-6" data-testid="zelle-form">
          {/* Amount */}
          {purpose === "tuition" ? (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-foreground">{t("zelle.pay.howMuch")}</legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup">
                {showNext && (
                  <AmountChoice
                    selected={effectiveOption === "next"}
                    onSelect={() => setOption("next")}
                    label={t("zelle.pay.optionNext")}
                    value={money(nextCents ?? 0, "usd")}
                    testId="zelle-option-next"
                  />
                )}
                <AmountChoice
                  selected={effectiveOption === "full"}
                  onSelect={() => setOption("full")}
                  label={amounts.pendingCents > 0 ? t("zelle.pay.optionRest") : t("zelle.pay.optionFull")}
                  value={money(outstanding, "usd")}
                  testId="zelle-option-full"
                />
                <AmountChoice
                  selected={effectiveOption === "custom"}
                  onSelect={() => setOption("custom")}
                  label={t("zelle.pay.optionCustom")}
                  value={t("zelle.pay.optionCustomHint")}
                  testId="zelle-option-custom"
                />
              </div>
              {effectiveOption === "custom" && (
                <div className="max-w-xs space-y-1 pt-1">
                  <Label htmlFor="zelle-custom">{t("zelle.pay.customLabel")}</Label>
                  <Input
                    id="zelle-custom"
                    inputMode="decimal"
                    placeholder="0.00"
                    value={custom}
                    onChange={(e) => setCustom(e.target.value)}
                    aria-invalid={!!customError}
                    aria-describedby="zelle-custom-help"
                  />
                  <p id="zelle-custom-help" className={cn("text-xs", customError ? "text-destructive" : "text-muted-foreground")}>
                    {customError ?? t("zelle.pay.customHelp", { amount: money(outstanding, "usd") })}
                  </p>
                </div>
              )}
              {amounts.pendingCents > 0 && (
                <p className="text-xs text-muted-foreground">{t("zelle.pay.pendingNote", { amount: money(amounts.pendingCents, "usd") })}</p>
              )}
            </fieldset>
          ) : (
            <p className="text-sm text-foreground">
              {t("zelle.pay.feeAmount", { amount: money(amounts.feeCents ?? 0, "usd") })}
            </p>
          )}

          <RecipientBlock zelle={zelle} amountCents={amountOk ? amountCents : null} memoCode={memo.code} />

          <Steps handle={zelle.handleDisplay} />

          {zelle.instructions && (
            <p className="rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-sm text-foreground whitespace-pre-wrap break-words">
              <span className="font-medium">{t("zelle.pay.schoolNote", { school: info.schoolName })}</span> {zelle.instructions}
            </p>
          )}

          {/* I've sent it */}
          <div className="space-y-3 rounded-xl border border-border/70 p-4">
            <p className="text-sm font-medium text-foreground">{t("zelle.pay.afterSending")}</p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="zelle-conf">{t("zelle.pay.confLabel")}</Label>
                <Input id="zelle-conf" value={confirmationRef} maxLength={LIMITS.confirmationRef} onChange={(e) => setConfirmationRef(e.target.value)} autoComplete="off" />
                <p className="text-xs text-muted-foreground">{t("zelle.pay.confHelp")}</p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="zelle-note">{t("zelle.pay.noteLabel")}</Label>
                <Textarea id="zelle-note" rows={2} value={note} maxLength={LIMITS.note} onChange={(e) => setNote(e.target.value)} />
              </div>
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
              <Button variant="ghost" onClick={() => { setOpen(false); clearDraft(key); }} className="rounded-full">
                {t("zelle.pay.notNow")}
              </Button>
              <Button onClick={() => submit(false)} disabled={sending || !amountOk} className="h-11 rounded-full px-6" data-testid="zelle-sent">
                {sending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" aria-hidden="true" />}
                {amountOk ? t("zelle.pay.sentAmount", { amount: money(amountCents ?? 0, "usd") }) : t("zelle.pay.sent")}
              </Button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t("zelle.pay.disclaimer", { school: info.schoolName })}</p>
        </div>
      )}

      {!available && (info.reason === "nothing_owed" || info.reason === "all_reported") && reports.length > 0 && (
        <p className="px-5 pt-3 text-sm text-muted-foreground sm:px-6" data-testid="zelle-unavailable">
          {info.reason === "all_reported" ? t("zelle.pay.allReported") : t("zelle.pay.nothingOwed")}
        </p>
      )}

      {reports.length > 0 && (
        <div className="border-t border-border/70 px-5 py-4 sm:px-6" data-testid="zelle-reports">
          <h3 className="text-sm font-medium text-foreground">{t("zelle.pay.yourReports")}</h3>
          <ul className="mt-2 divide-y divide-border/70">
            {reports.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-3" data-testid="zelle-report">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium tabular-nums text-foreground">
                    {money(r.receivedAmountCents ?? r.amountCents, r.currency)} · <span className="font-mono text-xs">{r.memoCode}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatDateTime(r.createdAt)}
                    {r.mine === false && r.payerName ? ` · ${t("zelle.pay.reportedBy", { name: r.payerName })}` : ""}
                  </p>
                  {r.status === "rejected" && r.reviewNote && (
                    <p className="mt-1 text-xs text-destructive break-words">{t("zelle.pay.reason", { reason: r.reviewNote })}</p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <ReportStatus status={r.status} />
                  {r.status === "confirmed" && r.receiptPath && (
                    <Button asChild size="sm" variant="ghost" className="h-8 px-2">
                      <a href={r.receiptPath}><FileText className="mr-1 h-3.5 w-3.5" />{t("zelle.pay.receipt")}</a>
                    </Button>
                  )}
                  {r.status === "pending" && r.mine && (
                    <Button size="sm" variant="ghost" className="h-8 px-2 text-muted-foreground" disabled={cancelling === r.id} onClick={() => cancelReport(r.id)}>
                      {cancelling === r.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t("zelle.pay.cancel")}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <AlertDialog open={!!dupAsk} onOpenChange={(o) => !o && setDupAsk(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("zelle.pay.dupTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {dupAsk ? t("zelle.pay.dupBody", { amount: money(dupAsk.amountCents, dupAsk.currency), date: formatDateTime(dupAsk.createdAt), memo: dupAsk.memoCode }) : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("zelle.pay.dupNo")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => submit(true)} data-testid="zelle-dup-yes">{t("zelle.pay.dupYes")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function AmountChoice({ selected, onSelect, label, value, testId }: { selected: boolean; onSelect: () => void; label: string; value: string; testId: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      data-testid={testId}
      className={cn(
        "min-h-[64px] rounded-xl border px-3.5 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border hover:border-foreground/30"
      )}
    >
      <span className="block text-xs text-muted-foreground">{label}</span>
      <span className="mt-0.5 block text-base font-semibold tabular-nums text-foreground">{value}</span>
    </button>
  );
}

function ReportStatus({ status }: { status: ZelleReport["status"] }) {
  const map = {
    pending: { icon: Clock, cls: "border-warning/30 bg-warning/10 text-warning", key: "zelle.status.pending" },
    confirmed: { icon: CheckCircle2, cls: "border-success/30 bg-success/10 text-success", key: "zelle.status.confirmed" },
    rejected: { icon: XCircle, cls: "border-destructive/30 bg-destructive/10 text-destructive", key: "zelle.status.rejected" },
    cancelled: { icon: XCircle, cls: "border-border bg-muted text-muted-foreground", key: "zelle.status.cancelled" },
  }[status];
  const Icon = map.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium", map.cls)} data-testid="zelle-report-status">
      <Icon className="h-3 w-3" aria-hidden="true" />
      {t(map.key)}
    </span>
  );
}

/** One-tap copy with a visible "Copied" confirmation. */
export function CopyButton({ text, label, testId }: { text: string; label: string; testId?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(id);
  }, [copied]);
  return (
    <Button
      type="button"
      variant={copied ? "default" : "outline"}
      className="h-11 min-w-[104px] shrink-0 rounded-full px-4"
      onClick={async () => {
        if (await copyText(text)) setCopied(true);
        else toast.error(t("zelle.pay.copyFailed"));
      }}
      aria-label={copied ? t("zelle.pay.copied") : label}
      data-testid={testId}
    >
      {copied ? <Check className="mr-1.5 h-4 w-4" aria-hidden="true" /> : <Copy className="mr-1.5 h-4 w-4" aria-hidden="true" />}
      <span aria-live="polite">{copied ? t("zelle.pay.copied") : t("zelle.pay.copy")}</span>
    </Button>
  );
}

function CopyRow({ label, value, display, copyLabel, highlight, testId, hint }: { label: string; value: string | null; display?: string; copyLabel: string; highlight?: boolean; testId: string; hint?: string }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-3 rounded-xl border px-3.5 py-3", highlight ? "border-gold/60 bg-gold/10" : "border-border/70 bg-background")}>
      <div className="min-w-[8rem] flex-1">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className={cn("break-all text-[1.05rem] font-semibold text-foreground", highlight && "font-mono tracking-wider")} data-testid={`${testId}-value`}>
          {display ?? value ?? "—"}
        </p>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      {value && <CopyButton text={value} label={copyLabel} testId={`${testId}-copy`} />}
    </div>
  );
}

/**
 * The recipient, amount and memo with copy buttons, plus the school's QR
 * code. Also used as the live preview on the admin setup screen.
 */
export function RecipientBlock({ zelle, amountCents, memoCode, preview }: { zelle: ZelleRecipient; amountCents: number | null; memoCode: string; preview?: boolean }) {
  const [qrOpen, setQrOpen] = useState(false);
  return (
    <div className={cn("grid grid-cols-1 gap-5", zelle.qrUrl && !preview && "md:grid-cols-[minmax(0,1fr)_220px]")}>
      <div className="min-w-0 space-y-2.5 sq-wrap-buttons">
        {zelle.recipientName && (
          <div className="px-1">
            <p className="text-xs text-muted-foreground">{t("zelle.pay.recipientName")}</p>
            <p className="text-[1.05rem] font-semibold text-foreground break-words" data-testid="zelle-recipient-name">{zelle.recipientName}</p>
            <p className="text-xs text-muted-foreground">{t("zelle.pay.recipientNameHint")}</p>
          </div>
        )}
        <CopyRow
          label={zelle.handleType === "phone" ? t("zelle.pay.handlePhone") : t("zelle.pay.handleEmail")}
          value={zelle.handleType === "phone" ? zelle.handle : zelle.handleDisplay}
          display={zelle.handleDisplay}
          copyLabel={t("zelle.pay.copyHandle")}
          testId="zelle-handle"
        />
        <CopyRow
          label={t("zelle.pay.amount")}
          value={amountCents ? plainAmount(amountCents) : null}
          display={amountCents ? money(amountCents, "usd") : t("zelle.pay.chooseAmount")}
          copyLabel={t("zelle.pay.copyAmount")}
          testId="zelle-amount"
        />
        <CopyRow
          label={t("zelle.pay.memo")}
          value={memoCode}
          copyLabel={t("zelle.pay.copyMemo")}
          highlight
          testId="zelle-memo"
          hint={t("zelle.pay.memoHint")}
        />
        {zelle.qrUrl && !preview && (
          <div className="md:hidden">
            <Button type="button" variant="ghost" size="sm" className="h-10 px-2" onClick={() => setQrOpen(true)} data-testid="zelle-qr-show">
              <QrCode className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {t("zelle.pay.qrShow")}
            </Button>
          </div>
        )}
      </div>
      {zelle.qrUrl && (
        <figure className={cn(preview ? "flex" : "hidden md:flex", "flex-col items-center gap-2 rounded-xl border border-border/70 bg-white p-4 text-center")} data-testid="zelle-qr">
          <img src={zelle.qrUrl} alt={t("zelle.pay.qrAlt", { name: zelle.recipientName ?? "" })} className="h-[180px] w-[180px] object-contain [image-rendering:pixelated]" />
          <figcaption className="space-y-1">
            <span className="block text-sm font-medium text-neutral-900">{t("zelle.pay.qrScan")}</span>
            <span className="block text-xs text-neutral-600">{t("zelle.pay.qrOnlyRecipient")}</span>
          </figcaption>
        </figure>
      )}
      {zelle.qrUrl && !preview && (
        <Dialog open={qrOpen} onOpenChange={setQrOpen}>
          <DialogContent className="max-w-[min(92vw,28rem)]">
            <DialogHeader>
              <DialogTitle>{t("zelle.pay.qrTitle")}</DialogTitle>
              <DialogDescription>{t("zelle.pay.qrOnlyRecipient")}</DialogDescription>
            </DialogHeader>
            <div className="rounded-xl bg-white p-3">
              <img src={zelle.qrUrl} alt={t("zelle.pay.qrAlt", { name: zelle.recipientName ?? "" })} className="mx-auto w-full max-w-[22rem] object-contain" data-testid="zelle-qr-full" />
            </div>
            <p className="text-sm text-muted-foreground">{t("zelle.pay.qrSaveHint")}</p>
            <p className="text-sm text-muted-foreground">{t("zelle.pay.qrFromPhoto")}</p>
            <Button asChild variant="outline" className="rounded-full">
              <a href={zelle.qrUrl} download="zelle-qr" target="_blank" rel="noopener noreferrer" data-testid="zelle-qr-download">
                <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {t("zelle.pay.qrDownload")}
              </a>
            </Button>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

export function Steps({ handle }: { handle: string }) {
  const steps = [
    t("zelle.pay.step1", { handle }),
    t("zelle.pay.step2"),
    t("zelle.pay.step3"),
    t("zelle.pay.step4"),
  ];
  return (
    <ol className="space-y-2.5" data-testid="zelle-steps">
      {steps.map((s, i) => (
        <li key={i} className="flex gap-3 text-sm text-foreground">
          <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
            {i + 1}
          </span>
          <span className="min-w-0 break-words pt-0.5">{s}</span>
        </li>
      ))}
    </ol>
  );
}
