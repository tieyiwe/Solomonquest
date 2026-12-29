import { useEffect, useState } from "react";
import { dropReturnParam } from "@/lib/returnParam";
import { paymentCodeMessage } from "@/lib/paymentErrors";
import { useSearch } from "wouter";
import { okJson } from "@/lib/okJson";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { StudentLayout } from "@/components/layout/StudentLayout";
import PageHeader from "@/components/layout/PageHeader";
import { supabase } from "@/lib/supabase";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { CreditCard, Loader2, Wallet } from "lucide-react";
import { t, hasKey, getLocale } from "@/i18n";
import { formatDate, formatMoneyCents } from "@/i18n/format";
import { SponsorshipNote } from "@/components/giving/SponsorshipNote";
import { BalanceSummary, FlexibleBalanceNote, PaymentHistory, PaymentInstructions } from "@/components/accounting/TuitionStatementView";
import { planName, toCents, type StatementPayload } from "@/components/accounting/shared";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ZellePayPanel } from "@/components/payments/zelle/ZellePayPanel";

// Shape of GET /tuition-payments/me (mapPayment in routes/tuition.ts).
interface Installment {
  id: string;
  installmentNumber: number;
  amountCents: number;
  dueDate: string | null;
  status: string;
  paidAt: string | null;
}
interface TuitionPayment {
  id: string;
  amountCents: number;
  currency: string | null;
  paymentMethod: string | null;
  installmentCount: number | null;
  status: string;
  createdAt: string;
  installments: Installment[];
}

async function authHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {};
}

function money(cents: number, currency?: string | null) {
  return formatMoneyCents(cents, currency || "usd");
}

function safeDate(d: string | null) {
  if (!d) return "—";
  return formatDate(d) || d;
}

const capFirst = (s: string) => s.charAt(0).toLocaleUpperCase() + s.slice(1);

/** Smallest card payment toward a flexible balance (the server's rule: 1.00, or what's left). */
const MIN_FLEXIBLE_CENTS = 100;

/**
 * The student's own tuition: what's owed, what's paid, and a button to pay
 * the next installment through the school's Stripe account. GET
 * /tuition-payments/me and the checkout route existed, but no student page
 * used them — a student could only pay once, at application time.
 */
export default function StudentTuition() {
  const search = useSearch();
  const queryClient = useQueryClient();
  const [payingId, setPayingId] = useState<string | null>(null);
  // Flexible balances: the amount the student chose to pay now, per charge.
  const [flexAmount, setFlexAmount] = useState<Record<string, string>>({});

  const { data: payments, isLoading, isError } = useQuery<TuitionPayment[]>({
    queryKey: ["tuition-payments-me"],
    // Always fresh: a payment recorded or a Zelle report confirmed by the
    // school must show up as soon as the student comes back to the page.
    staleTime: 0,
    queryFn: async () => {
      const res = await fetch("/api/tuition-payments/me", { headers: await authHeaders() });
      if (!res.ok) throw new Error(t("student.tuition.loadFailed"));
      return res.json();
    },
  });

  // Ledger-based balance (billed, paid, discounts, outstanding), payment
  // history with receipts and the school's payment instructions. Optional:
  // if it can't load, the page still shows the plans below.
  const { data: statement } = useQuery<StatementPayload>({
    queryKey: ["tuition-statement-me"],
    queryFn: async () => {
      const res = await fetch("/api/tuition/me/statement", { headers: await authHeaders() });
      // An error, not null: a refresh that fails keeps the balance and the pay buttons on screen.
      return okJson(res);
    },
    retry: false,
    staleTime: 0,
  });
  // Ledger allocation per installment: what's applied / left, partial, overdue.
  const remainingById = new Map((statement?.statement.items ?? []).map((i) => [i.id, i]));
  // Card payments only when the school has them (Stripe is optional).
  const canPayOnline = statement?.onlinePayments === true;

  useEffect(() => {
    const checkout = new URLSearchParams(search).get("checkout");
    if (checkout === "success") {
      toast.success(t("student.tuition.paymentReceived"));
      // Stripe tells the server a moment later: read again, or the balance still asks for what was just paid.
      for (const wait of [0, 4000, 12000]) setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: ["tuition-payments-me"] });
        queryClient.invalidateQueries({ queryKey: ["tuition-statement-me"] });
      }, wait);
    } else if (checkout === "cancelled") {
      toast.info(t("student.tuition.paymentCancelled"));
    }
    // Said once: a reload or a bookmark of this address isn't another payment.
    if (checkout) dropReturnParam("checkout");
  }, [search, queryClient]);

  const payNext = async (paymentId: string, amountCents?: number) => {
    setPayingId(paymentId);
    try {
      const res = await fetch(`/api/tuition-payments/${paymentId}/checkout-session`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify(amountCents ? { returnTo: "dashboard", amountCents } : { returnTo: "dashboard" }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.url) throw new Error(paymentCodeMessage(body.code) ?? body.error ?? t("student.tuition.startFailed"));
      window.location.href = body.url;
    } catch (err: any) {
      toast.error(err.message || t("student.tuition.startFailed"));
      setPayingId(null);
    }
  };

  const all = payments ?? [];
  const totalOwed = all.reduce((s, p) => s + (p.amountCents ?? 0), 0);
  const totalPaid = all.reduce(
    (s, p) =>
      s +
      (p.installments.length
        ? p.installments.filter((i) => i.status === "paid").reduce((t, i) => t + i.amountCents, 0)
        : p.status === "paid" ? p.amountCents : 0),
    0
  );
  const currency = all[0]?.currency ?? "usd";

  return (
    <StudentLayout>
      <div className="space-y-6 sq-wrap-buttons">
        <PageHeader title={t("student.tuition.title")} icon={Wallet} description={t("student.tuition.description")} />

        {isLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
        ) : isError && !payments ? (
          <Card>
            <CardContent className="py-10 text-center text-muted-foreground">{t("student.tuition.loadError")}</CardContent>
          </Card>
        ) : all.length === 0 && statement?.sponsorships?.length && !statement.statement.items.length && !statement.entries.length ? (
          <SponsorshipNote sponsorships={statement.sponsorships} />
        ) : all.length === 0 && !(statement && (statement.statement.items.length > 0 || statement.entries.length > 0)) ? (
          <Card>
            <CardContent className="py-12 text-center space-y-2">
              <Wallet className="h-8 w-8 mx-auto text-muted-foreground" aria-hidden="true" />
              <p className="font-medium text-foreground">{t("student.tuition.emptyTitle")}</p>
              <p className="text-sm text-muted-foreground">{t("student.tuition.emptyDesc")}</p>
            </CardContent>
          </Card>
        ) : (
          <>
            {statement ? (
              <>
                <SponsorshipNote sponsorships={statement.sponsorships} />
                <BalanceSummary data={statement} />
                <FlexibleBalanceNote data={statement} />
                <PaymentInstructions data={statement} />
                <ZellePayPanel
                  purpose="tuition"
                  onChanged={() => {
                    queryClient.invalidateQueries({ queryKey: ["tuition-statement-me"] });
                    queryClient.invalidateQueries({ queryKey: ["tuition-payments-me"] });
                  }}
                />
              </>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <Card><CardContent className="pt-6"><p className="text-xs text-muted-foreground">{t("student.tuition.total")}</p><p className="text-2xl font-semibold">{money(totalOwed, currency)}</p></CardContent></Card>
                <Card><CardContent className="pt-6"><p className="text-xs text-muted-foreground">{t("student.tuition.paid")}</p><p className="text-2xl font-semibold text-success">{money(totalPaid, currency)}</p></CardContent></Card>
                <Card><CardContent className="pt-6"><p className="text-xs text-muted-foreground">{t("student.tuition.balance")}</p><p className="text-2xl font-semibold">{money(Math.max(totalOwed - totalPaid, 0), currency)}</p></CardContent></Card>
              </div>
            )}

            {all.map((p) => {
              // Ledger status wins over the stored one (Zelle, discounts, voids...).
              const statusOf = (i: Installment) => remainingById.get(i.id)?.status ?? i.status;
              const nextUnpaid = p.installments.find((i) => statusOf(i) !== "paid");
              const fullyPaid = p.installments.length ? !nextUnpaid : p.status === "paid";
              const item = p.installments.length ? remainingById.get(p.installments[0].id) : remainingById.get(`payment:${p.id}`);
              const name = item ? planName(item) : t("student.tuition.title");
              if (p.paymentMethod === "flexible") {
                return (
                  <FlexibleChargeCard
                    key={p.id}
                    name={name}
                    payment={p}
                    remainingCents={item ? item.remainingCents : fullyPaid ? 0 : p.amountCents}
                    dueDate={item?.dueDate ?? null}
                    overdue={item?.overdue === true}
                    canPayOnline={canPayOnline}
                    paying={payingId === p.id}
                    busy={payingId !== null}
                    value={flexAmount[p.id]}
                    onValue={(v) => setFlexAmount((m) => ({ ...m, [p.id]: v }))}
                    onPay={(cents) => payNext(p.id, cents)}
                  />
                );
              }
              return (
                <Card key={p.id}>
                  <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 space-y-0 p-4 sm:p-6">
                    <div className="min-w-0">
                      <CardTitle className="text-base break-words">{name}</CardTitle>
                      {p.paymentMethod === "installments" && (
                        <p className="text-xs text-muted-foreground">{t("student.tuition.installmentPlan", { count: p.installmentCount ?? p.installments.length })}</p>
                      )}
                      <p className="text-sm text-muted-foreground">{t("student.tuition.amountStarted", { amount: money(p.amountCents, p.currency), date: safeDate(p.createdAt) })}</p>
                    </div>
                    {fullyPaid ? (
                      <Badge className="bg-success/10 text-success self-start sm:self-auto">{t("student.tuition.paidInFull")}</Badge>
                    ) : !canPayOnline ? (
                      <Badge variant="outline" className="shrink-0 self-start sm:self-auto">{t("student.tuition.payDirectly")}</Badge>
                    ) : (
                      <Button onClick={() => payNext(p.id)} disabled={payingId !== null} className="gap-2 shrink-0 w-full sm:w-auto min-h-11 sm:min-h-9">
                        {payingId === p.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <CreditCard className="h-4 w-4" />}
                        {nextUnpaid ? t("student.tuition.payAmount", { amount: money(remainingById.get(nextUnpaid.id)?.remainingCents ?? nextUnpaid.amountCents, p.currency) }) : t("student.tuition.payNow")}
                      </Button>
                    )}
                  </CardHeader>
                  {p.installments.length > 0 && (
                    <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
                      <div className="divide-y rounded-md border">
                        {p.installments.map((i) => (
                          <div key={i.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-sm">
                            <span>{t("student.tuition.paymentN", { n: i.installmentNumber })}</span>
                            <span className="text-muted-foreground">{t("student.tuition.due", { date: safeDate(i.dueDate) })}</span>
                            <span>{money(i.amountCents, p.currency)}</span>
                            {/* Title-casing every word is an English convention; other languages only capitalize the first letter. */}
                            <Badge variant={statusOf(i) === "paid" ? "default" : "outline"} className={getLocale() === "en" ? "capitalize" : undefined}>
                              {capFirst(
                                statusOf(i) === "paid"
                                ? i.paidAt ? t("student.tuition.paidOn", { date: safeDate(i.paidAt) }) : t("student.tuition.status.paid")
                                : statusOf(i) === "partial"
                                ? t("student.tuition.partPaid", { amount: money(remainingById.get(i.id)?.remainingCents ?? 0, p.currency) })
                                : remainingById.get(i.id)?.overdue
                                ? t("student.tuition.overdue")
                                : hasKey(`student.tuition.status.${statusOf(i)}`) ? t(`student.tuition.status.${statusOf(i)}`) : statusOf(i))}
                            </Badge>
                          </div>
                        ))}
                      </div>
                    </CardContent>
                  )}
                </Card>
              );
            })}
            {statement && <PaymentHistory data={statement} />}
          </>
        )}
      </div>
    </StudentLayout>
  );
}

/**
 * A flexible charge: one balance, paid in any amounts, any time. The student
 * picks how much to pay by card now (from 1.00, or what's left when less, up
 * to the remaining balance); Zelle and paying the school directly work for
 * any amount too.
 */
function FlexibleChargeCard({
  name,
  payment,
  remainingCents,
  dueDate,
  overdue,
  canPayOnline,
  paying,
  busy,
  value,
  onValue,
  onPay,
}: {
  name: string;
  payment: TuitionPayment;
  remainingCents: number;
  dueDate: string | null;
  overdue: boolean;
  canPayOnline: boolean;
  paying: boolean;
  busy: boolean;
  value: string | undefined;
  onValue: (v: string) => void;
  onPay: (cents: number) => void;
}) {
  const currency = payment.currency;
  const min = Math.min(MIN_FLEXIBLE_CENTS, remainingCents);
  const text = value ?? (remainingCents > 0 ? (remainingCents / 100).toFixed(2) : "");
  const cents = toCents(text);
  const invalid = cents === null || cents < min || cents > remainingCents;
  const inputId = `flex-amount-${payment.id}`;
  return (
    <Card data-testid="flexible-charge">
      <CardHeader className="space-y-1 p-4 sm:p-6">
        <CardTitle className="text-base break-words">{name}</CardTitle>
        <p className="text-xs text-muted-foreground">{t("student.tuition.flexiblePlan")}</p>
        <p className="text-sm text-muted-foreground">{t("student.tuition.amountStarted", { amount: money(payment.amountCents, currency), date: safeDate(payment.createdAt) })}</p>
      </CardHeader>
      <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0 space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-md border px-3 py-2">
          <span className="text-sm text-muted-foreground">{t("student.tuition.remainingBalance")}</span>
          <span className={`text-lg font-semibold tabular-nums ${remainingCents > 0 ? "" : "text-success"}`} data-testid="flexible-charge-remaining">{money(remainingCents, currency)}</span>
          {dueDate && remainingCents > 0 && (
            <span className={`basis-full text-xs ${overdue ? "text-destructive" : "text-muted-foreground"}`}>
              {t(overdue ? "student.tuition.flexibleWasDueBy" : "student.tuition.flexibleDueBy", { date: safeDate(dueDate) })}
            </span>
          )}
        </div>
        {remainingCents <= 0 ? (
          <Badge className="bg-success/10 text-success">{t("student.tuition.paidInFull")}</Badge>
        ) : !canPayOnline ? (
          <Badge variant="outline">{t("student.tuition.payDirectly")}</Badge>
        ) : (
          <form
            className="flex flex-col sm:flex-row sm:flex-wrap sm:items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (invalid || cents === null) {
                toast.error(t("student.tuition.flexibleAmountRange", { min: money(min, currency), max: money(remainingCents, currency) }));
                return;
              }
              onPay(cents);
            }}
          >
            <div className="space-y-1.5 sm:w-48">
              <Label htmlFor={inputId}>{t("student.tuition.flexibleAmountLabel")}</Label>
              <Input
                id={inputId}
                type="number"
                inputMode="decimal"
                min={(min / 100).toFixed(2)}
                max={(remainingCents / 100).toFixed(2)}
                step="0.01"
                value={text}
                onChange={(e) => onValue(e.target.value)}
                aria-invalid={invalid}
                aria-describedby={`${inputId}-help`}
                data-testid="flexible-amount"
              />
            </div>
            <Button type="submit" disabled={busy} className="gap-2 w-full sm:w-auto min-h-11 sm:min-h-10" data-testid="flexible-pay">
              {paying ? <Loader2 className="h-4 w-4 animate-spin" /> : <CreditCard className="h-4 w-4" />}
              {t("student.tuition.payAmount", { amount: money(!invalid && cents !== null ? cents : remainingCents, currency) })}
            </Button>
            <p id={`${inputId}-help`} className={`text-xs sm:basis-full ${invalid && text.trim() !== "" ? "text-destructive" : "text-muted-foreground"}`}>
              {t("student.tuition.flexibleAmountRange", { min: money(min, currency), max: money(remainingCents, currency) })}
            </p>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
