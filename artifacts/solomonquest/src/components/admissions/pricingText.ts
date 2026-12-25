import { t } from "@/i18n";
import { formatMoneyCents } from "@/i18n/format";
import type { ProgramPrice } from "@/lib/admissions";

/**
 * Translated versions of lib/admissions' priceLabel / installmentHint for the
 * public pages (same rules; money in the reader's language, currency the school's).
 */
export function priceText(price: ProgramPrice | null | undefined): string {
  if (!price || !(price.amountCents > 0)) return t("schoolSite.pricing.free");
  return formatMoneyCents(price.amountCents, price.currency);
}

export function installmentText(price: ProgramPrice | null | undefined): string | null {
  if (price && price.amountCents > 0 && price.allowInstallments && price.installmentMode === "flexible") return t("schoolSite.pricing.flexible");
  if (!price || !(price.amountCents > 0) || !price.allowInstallments || price.installmentCount < 2) return null;
  const each = formatMoneyCents(Math.ceil(price.amountCents / price.installmentCount), price.currency);
  const n = price.installmentCount;
  return price.allowFullPayment
    ? t("schoolSite.pricing.orInstallments", { count: n, amount: each })
    : t("schoolSite.pricing.installments", { count: n, amount: each });
}
