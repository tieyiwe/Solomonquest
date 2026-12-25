import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";
import { installmentProblem } from "@/lib/paymentErrors";

/**
 * How a price's installments work, shown under "Allow installments" in every
 * price editor (Fees & tuition, Programs, stand-alone Courses):
 *
 *   fixed     a set number of equal monthly payments (what every plan was)
 *   flexible  as many payments as the family wants: any amount, any time,
 *             until the balance is paid, with an optional "pay by" date
 *
 * Saved by POST /tuition-plans as installmentMode / installmentCount /
 * balanceDueDate (api-server/src/routes/tuition.ts).
 */

export type InstallmentMode = "fixed" | "flexible";

export const MAX_INSTALLMENTS = 120;

export function InstallmentChoice({
  idPrefix,
  mode,
  onModeChange,
  count,
  onCountChange,
  dueDate,
  onDueDateChange,
  amountCents,
  currency,
}: {
  idPrefix: string;
  mode: InstallmentMode;
  onModeChange: (m: InstallmentMode) => void;
  count: string;
  onCountChange: (v: string) => void;
  dueDate: string;
  onDueDateChange: (v: string) => void;
  /** The price being set: shows, as the count is chosen, when an installment would be below 0.50. */
  amountCents?: number | null;
  currency?: string;
}) {
  const tooSmall = mode === "fixed" ? installmentProblem(amountCents, { flexible: false, allowInstallments: true, count, currency }) : null;
  const options: { v: InstallmentMode; label: string; hint: string }[] = [
    { v: "fixed", label: t("accounting.fees.modeFixed"), hint: t("accounting.fees.modeFixedHint") },
    { v: "flexible", label: t("accounting.fees.modeFlexible"), hint: t("accounting.fees.modeFlexibleHint") },
  ];
  return (
    <div className="space-y-3 pl-3 border-l-2" data-testid="installment-choice">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("accounting.fees.installmentType")}>
        {options.map((o) => (
          <button
            key={o.v}
            type="button"
            role="radio"
            aria-checked={mode === o.v}
            onClick={() => onModeChange(o.v)}
            data-testid={`installment-mode-${o.v}`}
            className={`rounded-lg border p-3 text-left transition-colors ${mode === o.v ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:border-primary/40"}`}
          >
            <p className="text-sm font-medium">{o.label}</p>
            <p className="text-xs text-muted-foreground">{o.hint}</p>
          </button>
        ))}
      </div>
      {mode === "fixed" ? (
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-count`}>{t("accounting.fees.installmentCount")}</Label>
          <Input
            id={`${idPrefix}-count`}
            type="number"
            min="2"
            max={MAX_INSTALLMENTS}
            value={count}
            onChange={(e) => onCountChange(e.target.value)}
            className="max-w-[120px]"
            aria-invalid={tooSmall ? true : undefined}
            aria-describedby={tooSmall ? `${idPrefix}-count-small` : undefined}
          />
          {tooSmall && (
            <p id={`${idPrefix}-count-small`} className="text-xs text-destructive" role="alert" data-testid="installment-too-small">
              {tooSmall}
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-due`}>{t("accounting.fees.payBy")}</Label>
          <Input
            id={`${idPrefix}-due`}
            type="date"
            value={dueDate}
            onChange={(e) => onDueDateChange(e.target.value)}
            className="max-w-[200px]"
            data-testid="installment-pay-by"
          />
          <p className="text-xs text-muted-foreground">{t("accounting.fees.payByHint")}</p>
          <p className="text-xs text-muted-foreground">{t("accounting.fees.flexibleFullNote")}</p>
        </div>
      )}
    </div>
  );
}

/** The fields POST /tuition-plans takes for the installment part of a price. */
export function installmentFields(allowInstallments: boolean, mode: InstallmentMode, count: string, dueDate: string) {
  const flexible = allowInstallments && mode === "flexible";
  const n = parseInt(count, 10);
  return {
    installmentMode: flexible ? ("flexible" as const) : ("fixed" as const),
    installmentCount: flexible ? 1 : Math.min(MAX_INSTALLMENTS, Math.max(2, Number.isFinite(n) ? n : 2)),
    balanceDueDate: flexible && dueDate ? dueDate : null,
  };
}
