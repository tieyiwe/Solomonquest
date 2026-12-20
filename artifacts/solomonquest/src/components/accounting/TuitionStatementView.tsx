import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FileText, Landmark, Wallet } from "lucide-react";
import { day, entryEffect, entryTitle, money, planName, statusLabel, STATUS_STYLE, type StatementPayload } from "./shared";
import { t } from "@/i18n";

/**
 * Read-only balance summary, how-to-pay instructions and payment history with
 * receipts. Used on the student Tuition page and the parent Tuition page.
 */
export function BalanceSummary({ data, who = "your" }: { data: StatementPayload; who?: string }) {
  const st = data.statement;
  // The next thing owed is a flexible balance: no "next payment", just what's
  // left and its pay-by date if the school set one.
  const nextItem = st.nextDue ? st.items.find((i) => i.id === st.nextDue!.itemId) : undefined;
  const flexibleNext = nextItem?.flexible === true;
  return (
    <div className="space-y-3" data-testid="balance-summary">
      {st.totals.map((tot) => (
        <div key={tot.currency} className="grid gap-3 grid-cols-2 lg:grid-cols-4">
          <Tile label={t("accounting.statement.totalBilled")} value={money(tot.billedCents, tot.currency)} />
          <Tile label={t("accounting.statement.paid")} value={money(tot.paidCents, tot.currency)} tone="text-success" />
          <Tile label={t("accounting.statement.discounts")} value={money(tot.discountCents, tot.currency)} />
          <Tile
            label={tot.creditCents > 0 ? t("accounting.statement.credit") : t("accounting.statement.outstanding")}
            value={money(tot.creditCents > 0 ? tot.creditCents : tot.outstandingCents, tot.currency)}
            tone={tot.outstandingCents > 0 ? "text-destructive" : "text-success"}
            testId="student-outstanding"
          />
        </div>
      ))}
      {st.totals.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant="outline" className={STATUS_STYLE[st.status]}>{statusLabel(st.status)}</Badge>
          {st.nextDue && flexibleNext ? (
            <span className={st.isOverdue ? "text-destructive" : "text-muted-foreground"} data-testid="flexible-next">
              {st.nextDue.dueDate
                ? t(st.isOverdue ? "accounting.statement.flexibleWasDueBy" : "accounting.statement.flexibleDueBy", {
                    amount: money(st.nextDue.amountCents, st.nextDue.currency),
                    date: day(st.nextDue.dueDate),
                  })
                : t("accounting.statement.flexibleRemaining", { amount: money(st.nextDue.amountCents, st.nextDue.currency) })}
            </span>
          ) : st.nextDue ? (
            <span className={st.isOverdue ? "text-destructive" : "text-muted-foreground"}>
              {st.nextDue.dueDate
                ? t(st.isOverdue ? "accounting.statement.nextPaymentWasDue" : "accounting.statement.nextPaymentDue", {
                    amount: money(st.nextDue.amountCents, st.nextDue.currency),
                    date: day(st.nextDue.dueDate),
                  })
                : t("accounting.statement.nextPayment", { amount: money(st.nextDue.amountCents, st.nextDue.currency) })}
            </span>
          ) : (
            <span className="text-muted-foreground">{t("accounting.statement.nothingDue")}</span>
          )}
          {who !== "your" && <span className="text-muted-foreground">({who})</span>}
        </div>
      )}
    </div>
  );
}

/**
 * "Pay any amount, any time, until your balance is paid", with what's left on
 * each flexible balance. Shown when the student has one (a plan whose
 * installments are flexible).
 */
export function FlexibleBalanceNote({ data, parent = false }: { data: StatementPayload; parent?: boolean }) {
  const flex = data.statement.items.filter((i) => i.flexible);
  if (!flex.length) return null;
  return (
    <Card className="border-primary/30 bg-primary/5" data-testid="flexible-balance-note">
      <CardContent className="p-4 space-y-2">
        <p className="text-sm font-semibold flex items-center gap-2">
          <Wallet className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
          {t(parent ? "accounting.statement.flexibleBannerParent" : "accounting.statement.flexibleBanner")}
        </p>
        <ul className="space-y-1 text-sm">
          {flex.map((i) => (
            <li key={i.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <span className="min-w-0 break-words">{planName(i)}</span>
              <span className="tabular-nums">
                <span className="text-muted-foreground">{t("accounting.statement.remainingLabel")} </span>
                <span className={`font-semibold ${i.remainingCents > 0 ? "" : "text-success"}`} data-testid="flexible-remaining">{money(i.remainingCents, i.currency)}</span>
              </span>
              {i.dueDate && i.remainingCents > 0 && (
                <span className={`basis-full text-xs ${i.overdue ? "text-destructive" : "text-muted-foreground"}`}>
                  {t(i.overdue ? "accounting.statement.flexibleItemWasDue" : "accounting.statement.flexibleItemDue", { date: day(i.dueDate) })}
                </span>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

export function PaymentInstructions({ data }: { data: StatementPayload }) {
  if (data.onlinePayments || !data.paymentInstructions) return null;
  return (
    <Card className="border-primary/30" data-testid="payment-instructions">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2"><Landmark className="h-4 w-4 text-primary" />{t("accounting.statement.howToPay", { school: data.schoolName })}</CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-sm whitespace-pre-wrap break-words">{data.paymentInstructions}</p>
        <p className="mt-2 text-xs text-muted-foreground">{t("accounting.statement.onceRecorded")}</p>
      </CardContent>
    </Card>
  );
}

export function PaymentHistory({ data }: { data: StatementPayload }) {
  const entries = data.entries;
  return (
    <Card data-testid="payment-history">
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{t("accounting.statement.history")}</CardTitle>
      </CardHeader>
      <CardContent>
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("accounting.statement.noPayments")}</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {entries.map((e) => (
              <li key={e.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm ${e.voidedAt ? "opacity-60" : ""}`}>
                <div className="min-w-0 flex-1 basis-40">
                  <p className={`font-medium ${e.voidedAt ? "line-through" : ""}`}>{entryTitle(e)}</p>
                  <p className="text-xs text-muted-foreground">
                    {day(e.paidOn)}{e.receiptNumber ? ` · ${e.receiptNumber}` : ""}{e.voidedAt ? ` · ${t("accounting.statement.void")}` : ""}
                  </p>
                </div>
                <span className={`tabular-nums font-medium ${entryEffect(e) < 0 ? "text-success" : ""}`}>{money(Math.abs(e.amountCents), e.currency)}</span>
                {e.receiptNumber && (
                  <Button size="sm" variant="ghost" asChild>
                    <a href={`/receipts/${e.id}`}><FileText className="h-3.5 w-3.5 mr-1" />{t("accounting.statement.receipt")}</a>
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function Tile({ label, value, tone, testId }: { label: string; value: string; tone?: string; testId?: string }) {
  return (
    <Card>
      <CardContent className="px-4 pt-4 pb-3 sm:px-6 sm:pt-5 sm:pb-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className={`text-lg sm:text-2xl font-semibold tabular-nums break-words ${tone ?? ""}`} data-testid={testId}>{value}</p>
      </CardContent>
    </Card>
  );
}
