import { t } from "@/i18n";
import type { PublicPrerequisite } from "@/components/public/PrerequisiteNote";
import { publicFetch } from "@/lib/publicFetch";
import { formatDate, formatMoneyCents } from "@/i18n/format";

/**
 * Enrolling in a stand-alone course from the school's public page
 * (api-server routes/standalone-enrollment.ts, standalone-enrollment.sql).
 */

export type PricingMode = "free" | "price" | "fee";

export interface StandalonePricing {
  mode: PricingMode;
  currency: string;
  priceCents: number;
  feeCents: number;
  feeCurrency: string;
  installments: "none" | "fixed" | "flexible";
  installmentCount: number;
  payByDate: string | null;
  pricingNote: string | null;
}

export interface StandaloneCourse {
  id: string;
  title: string;
  code: string | null;
  description: string | null;
  term: string | null;
  teacherName: string | null;
  pricing: StandalonePricing;
  prerequisite?: PublicPrerequisite | null;
}

export interface StandaloneList {
  enrollmentOpen: boolean;
  paymentOptions: { card: boolean; zelle: boolean };
  courses: StandaloneCourse[];
}

/** GET /schools/:id/standalone-courses (public). */
export async function fetchStandaloneCourses(schoolId: string): Promise<StandaloneList | null> {
  try {
    const res = await publicFetch(`/api/schools/${encodeURIComponent(schoolId)}/standalone-courses`);
    if (!res.ok) return null;
    return (await res.json()) as StandaloneList;
  } catch {
    return null;
  }
}

/** What enrolling costs now, as the card's headline: "Free", "$500.00", "$50.00 to enroll". */
export function enrollPriceText(p: StandalonePricing): string {
  if (p.mode === "free") return t("schoolSite.standalone.free");
  if (p.mode === "fee") return t("schoolSite.standalone.feeToEnroll", { amount: formatMoneyCents(p.feeCents, p.feeCurrency) });
  return formatMoneyCents(p.priceCents, p.currency);
}

/** The line under it: how the rest is paid. Null when there is nothing more to say. */
export function enrollRestText(p: StandalonePricing): string | null {
  if (p.mode === "price") return t("schoolSite.standalone.onePrice");
  if (p.mode !== "fee") return null;
  if (!(p.priceCents > 0)) return t("schoolSite.standalone.feeOnly");
  const total = formatMoneyCents(p.priceCents, p.currency);
  if (p.installments === "fixed" && p.installmentCount > 1) {
    return t("schoolSite.standalone.restFixed", {
      total,
      count: p.installmentCount,
      amount: formatMoneyCents(Math.ceil(p.priceCents / p.installmentCount), p.currency),
    });
  }
  if (p.installments === "flexible") {
    return p.payByDate
      ? t("schoolSite.standalone.restFlexibleBy", { total, date: formatDate(p.payByDate) || p.payByDate })
      : t("schoolSite.standalone.restFlexible", { total });
  }
  return t("schoolSite.standalone.restLater", { total });
}

/** A server answer's error code in the reader's language (falls back to the server's text). */
export function enrollErrorText(code: string | undefined, fallback?: string): string {
  switch (code) {
    case "staff_here":
      return t("schoolSite.enroll.errors.staff_here");
    case "account_other_name":
      return t("schoolSite.enroll.errors.account_other_name");
    case "platform_account":
      return t("schoolSite.enroll.errors.platform_account");
    case "previously_enrolled":
      return t("schoolSite.enroll.errors.previously_enrolled");
    case "not_open":
    case "course_not_found":
    case "program_course":
      return t("schoolSite.enroll.errors.not_open");
    case "enrollment_unavailable":
      return t("schoolSite.enroll.errors.unavailable");
    case "payment_processing":
      return t("schoolSite.enroll.errors.payment_processing");
    default:
      return fallback || t("schoolSite.guest.errors.generic");
  }
}
