import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { CURRENCIES } from "@/lib/admissions";
import { t } from "@/i18n";
import { money, toCents } from "./shared";

/** Card payments can't be below 0.50 (Stripe): a fee is 0 or at least this (the API refuses less too). */
export const MIN_FEE_CENTS = 50;

export interface RegistrationFeeValue {
  mode: "default" | "custom";
  amount: string;
  currency: string;
  /** Taken out of the tuition instead of added on top (programs only). */
  included: boolean;
}

interface Fee {
  amountCents: number;
  currency: string;
}

/** Nothing typed for an own fee: neither free nor the school's, so it isn't saved. */
const isEmpty = (v: RegistrationFeeValue) => v.mode === "custom" && v.amount.trim() === "";

/** The own fee typed here in cents: null = the school's, undefined = not an amount (empty too: free is a typed 0). */
export function ownFeeCents(v: RegistrationFeeValue): number | null | undefined {
  if (v.mode === "default") return null;
  return isEmpty(v) ? undefined : toCents(v.amount) ?? undefined;
}

/** What to tell the admin before saving, or null. */
export function registrationFeeProblem(v: RegistrationFeeValue, schoolFee: Fee | null, price: Fee | null): string | null {
  if (isEmpty(v)) return t("accounting.fees.feeEmpty");
  const own = ownFeeCents(v);
  if (own === undefined) return t("accounting.fees.badAmount");
  if (own !== null && own > 0 && own < MIN_FEE_CENTS) return t("accounting.fees.feeMinimum");
  if (!v.included || !price || price.amountCents <= 0) return null;
  const fee = own === null ? schoolFee : { amountCents: own, currency: v.currency };
  if (!fee || fee.amountCents <= 0) return null;
  if (fee.currency.toLowerCase() !== price.currency.toLowerCase()) return t("accounting.fees.regCurrency");
  if (price.amountCents - fee.amountCents < MIN_FEE_CENTS) return t("accounting.fees.regOverPrice");
  return null;
}

/**
 * A program's (or stand-alone course's) registration fee, right under its
 * price: the school's or its own, and for a program whether it is part of
 * the tuition, with what a new student pays worked out.
 */
export function RegistrationFeeFields({
  idPrefix,
  value,
  onChange,
  schoolFee,
  price,
}: {
  idPrefix: string;
  value: RegistrationFeeValue;
  onChange: (v: RegistrationFeeValue) => void;
  schoolFee: Fee | null;
  /** The program's price as typed; null = free, or a course (no "part of the tuition"). */
  price: Fee | null;
}) {
  const set = (patch: Partial<RegistrationFeeValue>) => onChange({ ...value, ...patch });
  const own = ownFeeCents(value);
  const fee = own === null ? schoolFee : own === undefined ? null : { amountCents: own, currency: value.currency };
  const priced = !!price && price.amountCents > 0 && !!fee && fee.amountCents > 0;
  const problem = priced ? registrationFeeProblem(value, schoolFee, price) : null;
  const sameCurrency = priced && fee!.currency.toLowerCase() === price!.currency.toLowerCase();
  const rest = priced ? price!.amountCents - (value.included ? fee!.amountCents : 0) : 0;

  return (
    <section className="space-y-3 border-t pt-4" data-testid="registration-fields">
      <h3 className="text-sm font-semibold">{t("accounting.fees.colRegistration")}</h3>
      <div className="grid gap-2" role="radiogroup" aria-label={t("accounting.fees.colRegistration")}>
        {[
          { v: "default" as const, label: t("accounting.fees.useDefault"), hint: schoolFee && schoolFee.amountCents > 0 ? money(schoolFee.amountCents, schoolFee.currency) : t("accounting.fees.none") },
          { v: "custom" as const, label: t("accounting.fees.customFee"), hint: t("accounting.fees.customFeeHint") },
        ].map((o) => (
          <button
            key={o.v}
            type="button"
            role="radio"
            aria-checked={value.mode === o.v}
            onClick={() => set({ mode: o.v })}
            className={`rounded-lg border p-3 text-left transition-colors ${value.mode === o.v ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:border-primary/40"}`}
          >
            <p className="text-sm font-medium">{o.label}</p>
            <p className="text-xs text-muted-foreground">{o.hint}</p>
          </button>
        ))}
      </div>
      {value.mode === "custom" && (
        <div className="grid grid-cols-[1fr_100px] gap-2">
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-own`}>{t("accounting.fees.amount")}</Label>
            <Input id={`${idPrefix}-own`} type="number" inputMode="decimal" min="0" step="0.01" value={value.amount} onChange={(e) => set({ amount: e.target.value })} aria-describedby={isEmpty(value) ? `${idPrefix}-own-empty` : undefined} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-own-currency`}>{t("accounting.fees.currency")}</Label>
            <select
              id={`${idPrefix}-own-currency`}
              className="h-10 w-full rounded-md border border-input bg-background px-2 text-sm"
              value={value.currency}
              onChange={(e) => set({ currency: e.target.value })}
            >
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>{c.toUpperCase()}</option>
              ))}
            </select>
          </div>
          {isEmpty(value) && <p id={`${idPrefix}-own-empty`} className="col-span-2 text-xs text-muted-foreground" data-testid="registration-empty">{t("accounting.fees.feeEmpty")}</p>}
        </div>
      )}
      {priced && (
        <>
          <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">{t("accounting.fees.regPart")}</p>
              <p className="text-xs text-muted-foreground">{t("accounting.fees.regPartHint")}</p>
            </div>
            <Switch checked={value.included} onCheckedChange={(included) => set({ included })} aria-label={t("accounting.fees.regPart")} data-testid="registration-included" />
          </div>
          {problem ? (
            <p className="text-xs text-destructive" role="alert" data-testid="registration-problem">{problem}</p>
          ) : sameCurrency ? (
            <p className="rounded-md bg-muted px-3 py-2 text-sm" data-testid="registration-total">
              {t("accounting.fees.regTotal", { total: money(rest + fee!.amountCents, price!.currency), fee: money(fee!.amountCents, fee!.currency), rest: money(rest, price!.currency) })}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
