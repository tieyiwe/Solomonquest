import { schoolToday } from "@/lib/schoolDay";
import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { apiJson, itemLabel, paymentMethods, planName, money, toCents, type LedgerEntry, type Statement, type StatementPayload } from "./shared";
import { t } from "@/i18n";
import { loadFailed } from "@/lib/okJson";

export type EntryMode = "payment" | "discount" | "waiver" | "refund";

function modeTitle(mode: EntryMode): string {
  if (mode === "discount") return t("accounting.record.titleDiscount");
  if (mode === "waiver") return t("accounting.record.titleWaiver");
  if (mode === "refund") return t("accounting.record.titleRefund");
  return t("accounting.record.titlePayment");
}

export interface RecordResult {
  entry: LedgerEntry;
  appliedTo: { itemId: string; label: string; amountCents: number }[];
  creditCents: number;
  statement: Statement;
  receiptPath: string | null;
}

/**
 * Record money received (or a discount, waiver or refund) against one
 * student's balance. The server applies it oldest-due-first unless a plan or
 * installment is picked, and refuses an overpayment unless the admin ticks
 * "Keep the extra as credit".
 */
export function RecordPaymentDialog({
  open,
  onOpenChange,
  studentId,
  studentName,
  initialMode = "payment",
  initialPaymentId,
  onRecorded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  studentId: string | null;
  studentName?: string;
  initialMode?: EntryMode;
  initialPaymentId?: string | null;
  onRecorded?: (r: RecordResult) => void;
}) {
  const [data, setData] = useState<StatementPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<EntryMode>(initialMode);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(schoolToday());
  const [method, setMethod] = useState("cash");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [label, setLabel] = useState(() => t("accounting.record.defaultScholarship"));
  const [applyTo, setApplyTo] = useState("auto");
  const [allowCredit, setAllowCredit] = useState(false);
  const [outsideStripe, setOutsideStripe] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** An answer got lost: the books are read before anything is sent again, so nothing is recorded twice. */
  const unsure = useRef(false);

  useEffect(() => {
    if (!open || !studentId) return;
    setMode(initialMode);
    setAmount("");
    setDate(schoolToday());
    setMethod("cash");
    setReference("");
    setNote("");
    setLabel(t("accounting.record.defaultScholarship"));
    setApplyTo(initialPaymentId ? `plan:${initialPaymentId}` : "auto");
    setAllowCredit(false);
    setOutsideStripe(false);
    setError(null);
    unsure.current = false;
    // Never the balance and the charges of the student opened before, under this one's name.
    let wanted = true;
    setData(null);
    setLoading(true);
    apiJson<StatementPayload>(`/api/accounting/students/${studentId}/statement`)
      .then((d) => { if (wanted) setData(d); })
      .catch((e) => { if (wanted) setError(e.message); })
      .finally(() => { if (wanted) setLoading(false); });
    return () => { wanted = false; };
  }, [open, studentId, initialMode, initialPaymentId]);

  const st = data?.statement;
  const target = useMemo(() => {
    if (!st) return null;
    if (applyTo.startsWith("inst:")) return { kind: "inst" as const, item: st.items.find((i) => i.id === applyTo.slice(5)) };
    if (applyTo.startsWith("plan:")) return { kind: "plan" as const, paymentId: applyTo.slice(5) };
    return null;
  }, [applyTo, st]);
  const currency = useMemo(() => {
    if (!st) return "usd";
    if (target?.kind === "inst" && target.item) return target.item.currency;
    if (target?.kind === "plan") return st.items.find((i) => i.paymentId === target.paymentId)?.currency ?? st.primaryCurrency;
    return st.primaryCurrency;
  }, [st, target]);
  const totals = st?.totals.find((x) => x.currency === currency);
  const outstanding = totals?.outstandingCents ?? 0;
  const cents = toCents(amount);
  const over = mode === "payment" && cents !== null && cents > outstanding;
  const openItems = (st?.items ?? []).filter((i) => i.remainingCents > 0);

  const submit = async () => {
    if (!studentId) return;
    if (cents === null || cents <= 0) {
      setError(t("accounting.record.enterAmount"));
      return;
    }
    if (over && !allowCredit) {
      setError(t("accounting.record.overError", { extra: money(cents - outstanding, currency), owed: money(outstanding, currency) }));
      return;
    }
    setSaving(true);
    setError(null);
    /** The entry sent before its answer was lost, when the books have it now. */
    const alreadyThere = async (): Promise<RecordResult | null> => {
      const now = await apiJson<StatementPayload>(`/api/accounting/students/${studentId}/statement`);
      const known = new Set(data?.entries.map((e) => e.id));
      const entry = now.entries.find((e) => !known.has(e.id) && !e.voidedAt && e.source === "manual" && e.kind === mode && Math.abs(e.amountCents) === cents && e.currency.toLowerCase() === currency.toLowerCase() && e.paidOn === date && (e.reference ?? "") === reference.trim() && (e.note ?? "") === note.trim());
      return entry ? { entry, appliedTo: [], creditCents: 0, statement: now.statement, receiptPath: entry.receiptNumber ? `/receipts/${entry.id}` : null } : null;
    };
    try {
      const body: Record<string, unknown> = {
        kind: mode,
        amountCents: cents,
        currency,
        paidOn: date,
        reference: reference || undefined,
        note: note || undefined,
        allowCredit,
        ...(outsideStripe ? { outsideStripe: true } : {}),
      };
      if (mode === "payment" || mode === "refund") body.method = method;
      if (mode === "discount") body.label = label || t("accounting.record.discountDefault");
      if (target?.kind === "inst" && target.item) {
        body.installmentId = target.item.installmentId ?? undefined;
        body.paymentId = target.item.paymentId;
      } else if (target?.kind === "plan") body.paymentId = target.paymentId;
      const send = async (): Promise<RecordResult> => {
        try {
          return await apiJson<RecordResult>(`/api/accounting/students/${studentId}/ledger`, { method: "POST", body: JSON.stringify(body) });
        } catch (e) {
          if (!loadFailed(e)) throw e;
          unsure.current = true;
          const there = await alreadyThere().catch(() => { throw new Error(t("accounting.record.unsure")); });
          if (!there) throw e;
          return there;
        }
      };
      const before = unsure.current ? await alreadyThere().catch(() => { throw new Error(t("accounting.record.unsure")); }) : null;
      const res = before ?? (await send());
      const verb =
        mode === "payment"
          ? t("accounting.record.paymentRecorded")
          : mode === "refund"
            ? t("accounting.record.refundRecorded")
            : mode === "waiver"
              ? t("accounting.record.waiverApplied")
              : t("accounting.record.labelApplied", { label: label || t("accounting.record.discountDefault") });
      toast.success(t("accounting.record.toastTitle", { verb, amount: money(cents, currency) }), {
        description:
          res.creditCents > 0
            ? t("accounting.record.keptCredit", { amount: money(res.creditCents, currency) })
            : res.appliedTo.length
              ? t("accounting.record.appliedTo", { items: res.appliedTo.map((a) => a.label).join("; ") })
              : undefined,
        action: res.receiptPath ? { label: t("accounting.record.viewReceipt"), onClick: () => window.open(res.receiptPath as string, "_blank") } : undefined,
      });
      onRecorded?.(res);
      onOpenChange(false);
    } catch (e: any) {
      const code = (e?.body as { code?: string } | undefined)?.code;
      // The student paid by card: asked once, then recorded if they press again.
      if (code === "card_payment_refund") {
        setOutsideStripe(true);
        setError(t("accounting.record.cardRefundAsk"));
      } else if (code === "card_refund_in_stripe") setError(t("accounting.record.cardRefundInStripe"));
      else setError(e.message || t("accounting.record.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const remainingAfter = cents !== null ? (mode === "refund" ? outstanding + cents : Math.max(0, outstanding - cents)) : outstanding;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" data-testid="record-payment-dialog">
        <DialogHeader>
          <DialogTitle>{modeTitle(mode)}</DialogTitle>
          <DialogDescription>{studentName ?? data?.student?.name ?? t("accounting.record.student")}</DialogDescription>
        </DialogHeader>
        {loading || !st ? (
          error ? <p className="text-sm text-destructive" role="alert">{error}</p> : <Skeleton className="h-48" />
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 rounded-md border p-3 text-sm">
              <div>
                <p className="text-xs text-muted-foreground">{t("accounting.record.outstandingNow")}</p>
                <p className="font-semibold tabular-nums" data-testid="rp-outstanding">{money(outstanding, currency)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">{t("accounting.record.afterThis")}</p>
                <p className="font-semibold tabular-nums">{money(remainingAfter, currency)}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="rp-type">{t("accounting.record.type")}</Label>
                <Select value={mode} onValueChange={(v) => setMode(v as EntryMode)}>
                  <SelectTrigger id="rp-type"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="payment">{t("accounting.record.optPayment")}</SelectItem>
                    <SelectItem value="discount">{t("accounting.record.optDiscount")}</SelectItem>
                    <SelectItem value="waiver">{t("accounting.kind.waiver")}</SelectItem>
                    <SelectItem value="refund">{t("accounting.kind.refund")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="rp-amount">{t("accounting.record.amount", { currency: currency.toUpperCase() })}</Label>
                <Input id="rp-amount" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => { setAmount(e.target.value); setError(null); }} />
              </div>
              <div>
                <Label htmlFor="rp-date">{mode === "payment" ? t("accounting.record.dateReceived") : t("accounting.record.date")}</Label>
                <Input id="rp-date" type="date" max={schoolToday()} value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
              {(mode === "payment" || mode === "refund") ? (
                <div>
                  <Label htmlFor="rp-method">{t("accounting.record.method")}</Label>
                  <Select value={method} onValueChange={setMethod}>
                    <SelectTrigger id="rp-method"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {paymentMethods().map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              ) : mode === "discount" ? (
                <div>
                  <Label htmlFor="rp-label">{t("accounting.record.name")}</Label>
                  <Input id="rp-label" maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t("accounting.record.namePlaceholder")} />
                </div>
              ) : <div />}
            </div>

            {(mode === "payment" || mode === "refund") && (
              <div>
                <Label htmlFor="rp-ref">{t("accounting.record.reference")} <span className="text-muted-foreground font-normal">{t("accounting.remind.optionalParen")}</span></Label>
                <Input id="rp-ref" maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} placeholder={t("accounting.record.referencePlaceholder")} />
              </div>
            )}

            {mode !== "refund" && (
              <div>
                <Label htmlFor="rp-apply">{t("accounting.record.applyTo")}</Label>
                <Select value={applyTo} onValueChange={setApplyTo}>
                  <SelectTrigger id="rp-apply"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">{t("accounting.record.oldestFirst")}</SelectItem>
                    {(data?.plans ?? []).map((p) => (
                      <SelectItem key={p.paymentId} value={`plan:${p.paymentId}`}>{t("accounting.record.plan", { label: planName({ planLabel: p.label }) })}</SelectItem>
                    ))}
                    {openItems.filter((i) => i.installmentId).map((i) => (
                      <SelectItem key={i.id} value={`inst:${i.id}`}>
                        {itemLabel(i)} · {t("accounting.ledger.left", { amount: money(i.remainingCents, i.currency) })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="mt-1 text-xs text-muted-foreground">{t("accounting.record.beyond")}</p>
              </div>
            )}

            <div>
              <Label htmlFor="rp-note">{t("accounting.record.note")} <span className="text-muted-foreground font-normal">{t("accounting.remind.optionalParen")}</span></Label>
              <Textarea id="rp-note" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
            </div>

            {over && (
              <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm space-y-2" role="alert">
                <p>
                  {t("accounting.record.overWarning", { extra: money((cents ?? 0) - outstanding, currency), owed: money(outstanding, currency) })}
                </p>
                <label className="flex items-center gap-2 cursor-pointer">
                  <Checkbox checked={allowCredit} onCheckedChange={(v) => setAllowCredit(v === true)} aria-label={t("accounting.record.keepCredit")} />
                  <span>{t("accounting.record.keepCreditLong")}</span>
                </label>
              </div>
            )}

            {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          </div>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
          <Button onClick={submit} disabled={saving || loading || !st}>
            {saving && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
            {mode === "payment" ? t("accounting.ledger.recordPayment") : mode === "refund" ? t("accounting.record.recordRefund") : t("accounting.record.apply")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
