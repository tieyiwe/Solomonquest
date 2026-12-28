import { t } from "@/i18n";
import { formatMoneyCents } from "@/i18n/format";

/** Smallest installment a price may produce (the server's MIN_INSTALLMENT_CENTS, routes/tuition.ts). */
export const MIN_INSTALLMENT_CENTS = 50;

/**
 * The translated message for a money refusal the API sends with a code
 * (its own `error` text is English), or null when the code isn't one of them.
 */
export function paymentCodeMessage(code: unknown, currency = "usd"): string | null {
  switch (code) {
    case "payment_pending":
      return t("accounting.payErrors.paymentPending");
    case "payment_processing":
      return t("accounting.payErrors.paymentProcessing");
    case "program_closed":
      return t("schoolSite.status.programClosed");
    case "no_longer_available":
      return t("schoolSite.status.noLongerAvailable");
    case "not_a_student":
      return t("accounting.payErrors.notAStudent");
    case "registration_over_price":
      return t("accounting.fees.regOverPrice");
    case "registration_currency":
      return t("accounting.fees.regCurrency");
    case "installment_too_small":
      return t("accounting.fees.installmentTooSmall", { min: formatMoneyCents(MIN_INSTALLMENT_CENTS, currency) });
    default:
      return null;
  }
}

/**
 * The problem with a price before it is saved: no installment (fixed: the
 * even split; flexible or one payment: the whole price) may be below 0.50.
 * Null when it is fine (a free price is fine).
 */
export function installmentProblem(amountCents: number | null | undefined, opts: { flexible: boolean; allowInstallments: boolean; count: string | number; currency?: string }): string | null {
  const amount = amountCents ?? 0;
  if (!(amount > 0)) return null;
  const n = Math.max(2, parseInt(String(opts.count), 10) || 2);
  const least = !opts.flexible && opts.allowInstallments ? Math.floor(amount / n) : amount;
  return least < MIN_INSTALLMENT_CENTS ? paymentCodeMessage("installment_too_small", opts.currency) : null;
}
