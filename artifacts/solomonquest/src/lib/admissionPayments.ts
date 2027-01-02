import type { ZelleRecipient } from "@/components/payments/zelle/zelleApi";
import { t } from "@/i18n";
import { formatMoneyCents } from "@/i18n/format";
import { paymentCodeMessage } from "@/lib/paymentErrors";

/** Payments that complete an admission (api-server lib/admissionPayments.ts). */
export type PayWhen = "billed" | "application" | "approval";

/** What an applicant or a sponsor will be asked for, before they apply. */
export interface PaymentQuote {
  when: PayWhen;
  registrationCents: number;
  tuitionCents: number;
  tuitionPercent: number | null;
  currency: string;
  registrationRefundable: boolean;
}
export interface PaymentQuotes {
  applicant: PaymentQuote | null;
  sponsor: PaymentQuote | null;
}

export interface AdmissionPayment extends PaymentQuote {
  payer: "applicant" | "sponsor";
  amountCents: number;
  needsTerms: boolean;
  status: "due" | "paid" | "waived" | "refunding" | "refund_owed" | "refunded" | "kept";
  /** The school approved the application and waits for this. */
  accepted: boolean;
  payable: boolean;
  paidAt: string | null;
  refundCents: number;
  refundedCents: number;
}

/** On the payer's own page: how to pay it. */
export interface PayerPayment extends AdmissionPayment {
  ways: { card: boolean; zelle: ZelleRecipient | null; instructions: string | null; reference: string } | null;
}

export interface AdminPayment extends AdmissionPayment {
  id: string;
  applicationId: string | null;
  payerName: string | null;
  payerEmail: string | null;
  studentName: string | null;
  termsAcceptedAt: string | null;
  acceptedAt: string | null;
  method: "stripe" | "zelle" | "other" | null;
  reference: string | null;
  waivedAt: string | null;
  waiverReason: string | null;
  refundError: string | null;
  refundReference: string | null;
  refundedAt: string | null;
  applied: boolean;
}
export interface OwedRefund extends AdminPayment {
  owedCents: number;
}

export interface PaymentRules {
  applicantWhen: PayWhen;
  sponsorWhen: PayWhen;
  sponsorRegistration: boolean;
  sponsorTuition: boolean;
  registrationRefundable: boolean;
}
export interface PaymentAmounts {
  registration: { amountCents: number; currency: string } | null;
  share: { amountCents: number; currency: string; percent: number } | null;
}
export interface PaymentSettings {
  available: boolean;
  tuitionOn: boolean;
  canEdit: boolean;
  sponsorshipEnabled: boolean;
  ways: { card: boolean; zelle: boolean; instructions: boolean };
  school: PaymentRules & { amounts: PaymentAmounts };
  programs: { id: string; name: string; isActive: boolean; own: PaymentRules | null; amounts: PaymentAmounts }[];
}

const CODES = ["terms_required", "not_yet", "nothing_due", "declined", "card_unavailable", "not_due", "reminded_recently", "email_failed", "no_way_to_pay", "payment_unpaid", "payment_returned", "payment_refund_open", "paid_by_card", "admission_payments_unavailable"];

/** A refusal in the reader's language; the server's own text only for a code we don't know. */
export function admissionPaymentError(code: unknown, fallback?: string): string {
  if (typeof code === "string" && CODES.includes(code)) return t(`admissionPayments.errors.${code}`);
  return paymentCodeMessage(code) ?? (fallback || t("admissionPayments.errors.unknown"));
}

/** The parts of a payment, as lines with their amounts. */
export function paymentLines(p: Pick<PaymentQuote, "registrationCents" | "tuitionCents" | "tuitionPercent" | "currency">): { key: string; label: string; amount: string }[] {
  return [
    ...(p.registrationCents ? [{ key: "registration", label: t("admissionPayments.registration"), amount: formatMoneyCents(p.registrationCents, p.currency) }] : []),
    ...(p.tuitionCents ? [{ key: "tuition", label: t("admissionPayments.tuitionShare", { percent: p.tuitionPercent ?? 0 }), amount: formatMoneyCents(p.tuitionCents, p.currency) }] : []),
  ];
}
