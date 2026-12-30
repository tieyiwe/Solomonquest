import { useEffect, useRef, useState, type ReactNode } from "react";
import { StillConfirming } from "@/components/payments/StillConfirming";
import { dropReturnParam } from "@/lib/returnParam";
import { useSearch } from "wouter";
import { AlertTriangle, CheckCircle2, CreditCard, Landmark, Loader2, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { RecipientBlock } from "@/components/payments/zelle/ZellePayPanel";
import { admissionPaymentError, paymentLines, type AdmissionPayment, type PayerPayment, type PaymentQuote } from "@/lib/admissionPayments";
import { t } from "@/i18n";
import { formatMoneyCents } from "@/i18n/format";

type Call = (what: "terms" | "checkout" | "confirm") => Promise<{ ok: boolean; body: { url?: string | null; code?: string; error?: string; applicationStatus?: string; payment?: AdmissionPayment | null } }>;

function Lines({ payment }: { payment: Pick<PaymentQuote, "registrationCents" | "tuitionCents" | "tuitionPercent" | "currency"> }) {
  const lines = paymentLines(payment);
  return (
    <dl className="space-y-1.5 text-sm">
      {lines.map((l) => (
        <div key={l.key} className="flex items-baseline justify-between gap-3">
          <dt className="min-w-0 text-muted-foreground">{l.label}</dt>
          <dd className="shrink-0 font-medium">{l.amount}</dd>
        </div>
      ))}
      {lines.length > 1 && (
        <div className="flex items-baseline justify-between gap-3 border-t border-border/70 pt-1.5 font-semibold">
          <dt>{t("admissionPayments.total")}</dt>
          <dd className="shrink-0">{formatMoneyCents(payment.registrationCents + payment.tuitionCents, payment.currency)}</dd>
        </div>
      )}
    </dl>
  );
}

/** "Not refundable", in plain sight: never only in small print. */
function NotRefundable({ payment, children }: { payment: Pick<PaymentQuote, "registrationCents" | "tuitionCents" | "currency">; children?: ReactNode }) {
  return (
    <div className="space-y-3 rounded-xl border-2 border-warning/60 bg-warning/10 p-4" data-testid="not-refundable">
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
        <div className="min-w-0 space-y-1">
          <p className="font-semibold text-foreground">{t("admissionPayments.notRefundable.title")}</p>
          <p className="text-sm text-foreground">{t("admissionPayments.notRefundable.body", { amount: formatMoneyCents(payment.registrationCents, payment.currency) })}</p>
          {payment.tuitionCents > 0 && <p className="text-sm text-foreground">{t("admissionPayments.notRefundable.tuitionBack")}</p>}
        </div>
      </div>
      {children}
    </div>
  );
}

/** While applying: what will be asked for, when, and what happens to it. */
export function AdmissionPaymentNotice({ quote, sponsoring, testId = "admission-payment-notice" }: { quote: PaymentQuote | null | undefined; sponsoring: boolean; testId?: string }) {
  if (!quote) return null;
  const who = sponsoring ? "sponsor" : "applicant";
  return (
    <Card className="border-primary/30" data-testid={testId}>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Wallet className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          {t(`admissionPayments.notice.${quote.when}.title`)}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 pt-0">
        <p className="text-sm text-muted-foreground">{t(`admissionPayments.notice.${quote.when}.${who}`)}</p>
        <Lines payment={quote} />
        {quote.registrationCents > 0 && !quote.registrationRefundable
          ? <NotRefundable payment={quote} />
          : quote.when === "application" && <p className="text-xs text-muted-foreground">{t("admissionPayments.refundable")}</p>}
      </CardContent>
    </Card>
  );
}

/**
 * On the page of an application: what must be paid to complete it. A fee that
 * isn't refundable says so and has to be agreed to before any way to pay
 * shows (the server refuses a checkout without it too). Stripe returns to
 * this page with ?paid=success|cancelled.
 */
export function AdmissionPaymentPanel({ payment, applicationStatus, school, student, call, refresh, onBusy, onLeave }: {
  payment: PayerPayment;
  applicationStatus: string;
  school: string;
  student: string;
  call: Call;
  refresh: () => Promise<unknown>;
  /** A payment is being started or checked. */
  onBusy?: (busy: boolean) => void;
  /** Just before leaving for the payment page. */
  onLeave?: () => void;
}) {
  const search = useSearch();
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const handledReturn = useRef(false);
  const working = busy || checking;
  useEffect(() => { onBusy?.(working); }, [working, onBusy]);
  const amount = formatMoneyCents(payment.amountCents, payment.currency);

  useEffect(() => {
    const paid = new URLSearchParams(search).get("paid");
    if (handledReturn.current || !paid) return;
    handledReturn.current = true;
    if (paid === "cancelled") {
      toast.info(t("admissionPayments.cancelled"));
      dropReturnParam("paid");
      return;
    }
    if (paid !== "success") return;
    setChecking(true);
    let tries = 0;
    const tick = async (): Promise<void> => {
      tries++;
      const r = await call("confirm").catch(() => null);
      const now = r?.ok ? r.body.payment : null;
      await refresh();
      // Paid; and when only this was missing, enrolled too.
      if (now && now.status !== "due" && (!now.accepted || r?.body.applicationStatus === "approved" || tries >= 5)) {
        setChecking(false);
        toast.success(t("admissionPayments.paidToast"));
        dropReturnParam("paid");
        return;
      }
      if (tries >= 5) {
        setUnconfirmed(true);
        return setChecking(false);
      }
      setTimeout(() => void tick(), 2000);
    };
    void tick();
  }, [search, call, refresh]);

  const run = async (what: "terms" | "checkout") => {
    setBusy(true);
    try {
      const r = await call(what);
      if (r.ok && what === "checkout" && r.body.url) {
        onLeave?.();
        window.location.href = r.body.url;
        return;
      }
      if (!r.ok) toast.error(admissionPaymentError(r.body.code, r.body.error));
      await refresh();
    } catch {
      toast.error(t("admissionPayments.errors.unknown"));
    } finally {
      setBusy(false);
    }
  };

  const sponsor = payment.payer === "sponsor";
  const rejected = applicationStatus === "rejected";
  if (payment.status === "due" && rejected) return null;
  const vars = { school, student, amount };

  // Settled, or money going back: one clear sentence.
  if (payment.status !== "due") {
    const back = formatMoneyCents(payment.refundCents, payment.currency);
    const line =
      payment.status === "paid" ? (applicationStatus === "approved" ? "paidEnrolled" : payment.accepted ? "paidWaiting" : "paidHeld")
      : payment.status === "waived" ? "waived"
      : payment.status === "refunding" || payment.status === "refund_owed" ? "refunding"
      : payment.status === "refunded" ? "refunded"
      : "kept";
    return (
      <Card data-testid="admission-payment" data-status={payment.status}>
        <CardContent className="flex items-start gap-3 p-5">
          {payment.status === "paid" ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" /> : <Wallet className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          <div className="min-w-0 space-y-1 text-sm">
            <p className="font-medium text-foreground">{t(`admissionPayments.state.${line}.title`, vars)}</p>
            <p className="text-muted-foreground">{t(`admissionPayments.state.${line}.body`, { ...vars, amount: line === "refunding" || line === "refunded" ? back : amount })}</p>
            {payment.status === "kept" && payment.refundedCents > 0 && <p className="text-muted-foreground">{t("admissionPayments.state.keptShare", { amount: formatMoneyCents(payment.refundedCents, payment.currency) })}</p>}
          </div>
        </CardContent>
      </Card>
    );
  }

  // Due once the school approves: known in advance, nothing to do yet.
  if (!payment.payable) {
    return (
      <Card data-testid="admission-payment" data-status="later">
        <CardContent className="space-y-3 p-5">
          <p className="text-sm text-muted-foreground">{t(sponsor ? "admissionPayments.later.sponsor" : "admissionPayments.later.applicant", vars)}</p>
          <Lines payment={payment} />
        </CardContent>
      </Card>
    );
  }

  const ways = payment.ways;
  const notRefundable = payment.registrationCents > 0 && !payment.registrationRefundable;
  return (
    <Card className="border-warning/50" data-testid="admission-payment" data-status="due">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <Wallet className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          {t(payment.accepted ? (sponsor ? "admissionPayments.due.sponsorTitle" : "admissionPayments.due.approvedTitle") : "admissionPayments.due.applyTitle", vars)}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 pt-0">
        <p className="text-sm text-muted-foreground">{t(`admissionPayments.due.${payment.accepted ? "approved" : "apply"}${sponsor ? "Sponsor" : "Applicant"}`, vars)}</p>
        <Lines payment={payment} />
        {notRefundable && (
          <NotRefundable payment={payment}>
            {payment.needsTerms ? (
              <>
                <label htmlFor="admission-terms" className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-background p-3">
                  <Checkbox id="admission-terms" className="mt-0.5" checked={agreed} onCheckedChange={(v) => setAgreed(v === true)} data-testid="admission-terms" />
                  <span className="text-sm text-foreground">{t("admissionPayments.notRefundable.agree")}</span>
                </label>
                <Button className="w-full sm:w-auto" disabled={!agreed || busy} onClick={() => void run("terms")} data-testid="admission-terms-continue">
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                  {t("admissionPayments.notRefundable.continue")}
                </Button>
              </>
            ) : (
              <p className="flex items-center gap-1.5 text-xs font-medium text-foreground"><CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden="true" />{t("admissionPayments.notRefundable.agreed")}</p>
            )}
          </NotRefundable>
        )}
        {!notRefundable && !payment.accepted && <p className="text-xs text-muted-foreground">{t("admissionPayments.refundable")}</p>}

        {!payment.needsTerms && (
          <div className="space-y-4" data-testid="admission-ways">
            {unconfirmed && <StillConfirming />}
            {ways?.card && (
              <div className="space-y-1.5">
                <Button className="w-full sm:w-auto" onClick={() => void run("checkout")} disabled={busy || checking} data-testid="admission-pay-card">
                  {busy || checking ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <CreditCard className="mr-2 h-4 w-4" aria-hidden="true" />}
                  {checking ? t("schoolSite.status.checking") : t("admissionPayments.payCard", vars)}
                </Button>
                <p className="text-xs text-muted-foreground">{t("schoolSite.status.stripeNote")}</p>
              </div>
            )}
            {ways?.zelle && (
              <div className="space-y-3 rounded-xl border border-border/70 p-3 sm:p-4" data-testid="admission-zelle">
                <p className="text-sm font-semibold text-foreground">{t("zelle.pay.title")}</p>
                <RecipientBlock zelle={ways.zelle} amountCents={payment.amountCents} memoCode={ways.reference} />
                {ways.zelle.instructions && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{t("zelle.pay.schoolNote", { school })} {ways.zelle.instructions}</p>}
                <p className="text-xs text-muted-foreground">{t("admissionPayments.confirmedBySchool", vars)}</p>
              </div>
            )}
            {ways?.instructions && (
              <div className="space-y-1 rounded-xl border border-border/70 p-3 sm:p-4" data-testid="admission-instructions">
                <p className="flex items-center gap-2 text-sm font-semibold text-foreground"><Landmark className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />{t("schoolSite.guestStatus.howToPay", { school })}</p>
                <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{ways.instructions}</p>
                <p className="text-xs text-muted-foreground">{t("schoolSite.guestStatus.quoteReference", { reference: ways.reference })}</p>
              </div>
            )}
            {ways && !ways.card && !ways.zelle && !ways.instructions && <p className="text-sm text-muted-foreground">{t("schoolSite.guestStatus.contactToPay", { school })}</p>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
