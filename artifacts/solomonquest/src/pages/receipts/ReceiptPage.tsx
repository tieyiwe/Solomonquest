import { useEffect, useState } from "react";
import { useParams } from "wouter";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { ArrowLeft, Loader2, Mail, Printer } from "lucide-react";
import { apiJson, methodLabel } from "@/components/accounting/shared";
import { t } from "@/i18n";
import { formatMoneyCents, formatPattern } from "@/i18n/format";

/** "12 Mar 2026" in the reader's language; date-only values stay on their calendar day. */
function day(value: string | null | undefined): string {
  if (!value) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return formatPattern(d, "d MMM yyyy");
}
const money = (cents: number | null | undefined, currency?: string | null) => formatMoneyCents(cents, currency || "usd");


interface Receipt {
  entryId: string;
  studentId: string;
  receiptNumber: string | null;
  schoolName: string;
  schoolLogoUrl: string | null;
  studentName: string;
  studentEmail: string | null;
  kind: string;
  amountCents: number;
  currency: string;
  method?: string | null;
  methodLabel: string | null;
  reference: string | null;
  paidOn: string;
  planLabel: string | null;
  appliedTo: { label: string; amountCents: number }[];
  remaining: { currency: string; outstandingCents: number; creditCents: number }[];
  recordedByName: string | null;
  voided: boolean;
  voidReason: string | null;
  note: string | null;
  canEmail: boolean;
}

/**
 * Printable, school-branded receipt for one ledger payment (or refund).
 * Admins of the school, the student and their linked parents can open it;
 * the API enforces that.
 */
export default function ReceiptPage() {
  const { id } = useParams<{ id: string }>();
  const [r, setR] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [includeParents, setIncludeParents] = useState(false);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    apiJson<Receipt>(`/api/tuition/receipts/${id}`)
      .then(setR)
      .catch((e) => setError(e.message || t("receipts.notFound")));
  }, [id]);

  useEffect(() => {
    if (r) document.title = t("receipts.docTitle", { number: r.receiptNumber ?? "", school: r.schoolName });
  }, [r]);

  const email = async () => {
    setSending(true);
    try {
      const res = await apiJson<{ emailed: number; failed: number }>(`/api/tuition/receipts/${id}/email`, {
        method: "POST",
        body: JSON.stringify({ includeParents }),
      });
      if (res.failed) toast.warning(t("receipts.emailedPartial", { emailed: res.emailed, failed: res.failed }));
      else toast.success(t("receipts.emailed", { emailed: res.emailed }));
    } catch (e: any) {
      toast.error(e.message || t("receipts.emailFailed"));
    } finally {
      setSending(false);
    }
  };

  const back = () => (window.history.length > 1 ? window.history.back() : (window.location.href = "/"));

  return (
    <div className="min-h-screen bg-muted/30 print:bg-white py-6 px-4 print:p-0">
      <div className="mx-auto max-w-2xl space-y-4">
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <Button variant="ghost" size="sm" onClick={back}><ArrowLeft className="h-4 w-4 mr-1" />{t("common.back")}</Button>
          <div className="flex-1" />
          {r?.canEmail && (
            <>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={includeParents} onCheckedChange={(v) => setIncludeParents(v === true)} aria-label={t("receipts.alsoParents")} />
                {t("receipts.alsoParents")}
              </label>
              <Button variant="outline" size="sm" onClick={email} disabled={sending}>
                {sending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Mail className="h-4 w-4 mr-1" />}{t("receipts.emailToStudent")}
              </Button>
            </>
          )}
          <Button size="sm" onClick={() => window.print()} disabled={!r}><Printer className="h-4 w-4 mr-1" />{t("common.print")}</Button>
        </div>

        {error ? (
          <div className="rounded-lg border bg-background p-10 text-center text-muted-foreground" role="alert">{error}</div>
        ) : !r ? (
          <Skeleton className="h-[520px] w-full" />
        ) : (
          <article className="relative overflow-hidden rounded-lg border bg-white text-slate-900 shadow-sm print:shadow-none print:border-0" data-testid="receipt">
            {r.voided && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
                <span className="rotate-[-24deg] text-7xl font-black tracking-widest text-red-600/20">{t("receipts.void")}</span>
              </div>
            )}
            <header className="flex items-center gap-3 bg-[#141d33] px-6 py-5 text-white print:[-webkit-print-color-adjust:exact] print:[print-color-adjust:exact]">
              {r.schoolLogoUrl && <img src={r.schoolLogoUrl} alt="" className="h-10 max-w-[120px] object-contain" />}
              <div className="min-w-0">
                <p className="text-lg font-bold truncate">{r.schoolName}</p>
                <h1 className="font-sans text-xs font-normal opacity-80">{r.kind === "refund" ? t("receipts.refundReceipt") : t("receipts.paymentReceipt")}</h1>
              </div>
              <div className="ml-auto text-right">
                <p className="text-xs opacity-80">{t("receipts.receiptNo")}</p>
                <p className="font-mono text-sm" data-testid="receipt-number">{r.receiptNumber ?? "—"}</p>
              </div>
            </header>
            <div className="space-y-6 px-6 py-6">
              {r.voided && (
                <p className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                  {r.voidReason ? t("receipts.voidedReason", { reason: r.voidReason }) : t("receipts.voided")}
                </p>
              )}
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <p className="text-xs uppercase tracking-wide text-slate-500">{r.kind === "refund" ? t("receipts.refundedTo") : t("receipts.receivedFrom")}</p>
                  <p className="text-lg font-semibold">{r.studentName}</p>
                  {r.studentEmail && <p className="text-sm text-slate-500">{r.studentEmail}</p>}
                </div>
                <div className="text-right">
                  <p className="text-xs uppercase tracking-wide text-slate-500">{t("receipts.amount")}</p>
                  <p className="text-3xl font-bold tabular-nums" data-testid="receipt-amount">{money(r.amountCents, r.currency)}</p>
                </div>
              </div>
              <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                <Field label={t("receipts.dateReceived")} value={day(r.paidOn)} />
                <Field label={t("receipts.method")} value={(r.method ? methodLabel(r.method) : r.methodLabel) || "—"} />
                <Field label={t("receipts.reference")} value={r.reference ?? "—"} />
                <Field label={t("receipts.for")} value={r.planLabel ?? t("receipts.tuition")} />
              </dl>
              {r.appliedTo.length > 0 && (
                <div>
                  <p className="mb-1 text-xs uppercase tracking-wide text-slate-500">{t("receipts.appliedTo")}</p>
                  <ul className="divide-y rounded-md border text-sm">
                    {r.appliedTo.map((a, i) => (
                      <li key={i} className="flex justify-between gap-3 px-3 py-2"><span>{a.label}</span><span className="tabular-nums">{money(a.amountCents, r.currency)}</span></li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="flex items-center justify-between rounded-md bg-slate-50 px-4 py-3 print:[-webkit-print-color-adjust:exact]">
                <span className="text-sm font-medium">{t("receipts.remaining")}</span>
                <span className="text-right font-semibold tabular-nums" data-testid="receipt-remaining">
                  {r.remaining.length === 0
                    ? money(0, r.currency)
                    : r.remaining.map((x) => (
                        <span key={x.currency} className="block">
                          {money(x.outstandingCents, x.currency)}{x.creditCents > 0 ? t("receipts.creditSuffix", { amount: money(x.creditCents, x.currency) }) : ""}
                        </span>
                      ))}
                </span>
              </div>
              {r.note && <p className="text-sm text-slate-600">{t("receipts.note", { note: r.note })}</p>}
              <p className="text-xs text-slate-500">
                {r.recordedByName ? t("receipts.recordedBy", { name: r.recordedByName }) + " " : ""}{t("receipts.footer")}
              </p>
            </div>
          </article>
        )}
      </div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="font-medium break-words">{value}</dd>
    </div>
  );
}
