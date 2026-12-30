import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { getStripe } from "./stripe";
import { must } from "./must";
import { inTurn } from "./checkoutGuard";
import { catchUpStatuses, isMissingRelation, recordLedgerEntry, StatusesBehindError, voidLedgerEntry, type LedgerRow } from "./tuitionLedger";
import { alertAdmissions } from "./admissionsAlerts";
import { applyDonationRefund } from "./donations";
import { applyAdmissionPaymentRefund } from "./admissionPayments";
import { moneyFor } from "./zellePayments";

/**
 * Refunds made in the school's own Stripe dashboard (charge.refunded,
 * refund.created / refund.updated / refund.failed). Before this, a refund in
 * Stripe never reached the books: the student's statement, the receipts and
 * the P&L still showed the money as received.
 *
 * Each Stripe refund (re_...) becomes ONE ledger refund, against the card
 * payment it refunds (found by its PaymentIntent), recorded once whoever
 * delivers it first (the unique index on stripe references holds across
 * server instances). Partial refunds are separate refunds. A refund that
 * later fails is voided again. The school's admins are told each time.
 */

export interface RefundLike {
  id: string;
  amount: number;
  currency?: string | null;
  status?: string | null;
  payment_intent?: string | { id: string } | null;
}

const piOf = (r: RefundLike): string | null => (typeof r.payment_intent === "string" ? r.payment_intent : r.payment_intent?.id) ?? null;

/** The refunds of a charge: from the event when Stripe sent them, else asked from Stripe. */
export async function refundsOfCharge(charge: { payment_intent?: string | { id: string } | null; refunds?: { data?: RefundLike[] } | null }, account: string | null | undefined): Promise<RefundLike[]> {
  if (charge.refunds?.data?.length) return charge.refunds.data;
  const pi = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
  if (!pi || !account) return [];
  // Throws when Stripe can't be reached: the webhook answers 500 and Stripe retries.
  const list = await getStripe().refunds.list({ payment_intent: pi, limit: 100 }, { stripeAccount: account });
  return (list.data ?? []) as unknown as RefundLike[];
}

export async function applyStripeRefund(account: string | null | undefined, refund: RefundLike): Promise<string> {
  const pi = piOf(refund);
  if (!refund?.id || !pi || !account) return "ignored: no payment";
  // The card payment it refunds, in our books.
  // Each lookup that fails throws, so Stripe sends the refund again: read as
  // "not one of our payments", the refund was dropped and the books kept the money.
  const { data: original, error: originalError } = await supabaseAdmin
    .from("tuition_ledger_entries")
    .select("*")
    .eq("source", "stripe")
    .eq("reference", pi)
    .eq("kind", "payment")
    .maybeSingle();
  if (originalError && !isMissingRelation(originalError)) throw new Error(originalError.message);
  const paid = original as LedgerRow | null;
  if (!paid) {
    // A deposit paid to complete an admission, not on a tuition account yet.
    if (await applyAdmissionPaymentRefund(account, refund)) return "admission payment refund";
    if (await applyDonationRefund(account, refund)) return "donation refund";
    // An application fee (application-fee-refunds.sql).
    const { applyApplicationFeeRefund } = await import("./admissionApproval");
    return (await applyApplicationFeeRefund(account, refund)) ? "application fee refund" : "ignored: not a tuition payment";
  }
  // Only from the school's own Stripe account.
  const school = must(await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", paid.school_id).maybeSingle());
  if (!school?.stripe_connect_account_id || school.stripe_connect_account_id !== account) return "ignored: account mismatch";

  return inTurn(`stripe-refund:${refund.id}`, async () => {
    const seen = must(await supabaseAdmin.from("tuition_ledger_entries").select("*").eq("source", "stripe").eq("reference", refund.id).maybeSingle());
    const existing = seen as LedgerRow | null;
    const currency = String(refund.currency || paid.currency || "usd").toLowerCase();

    if (refund.status === "failed" || refund.status === "canceled") {
      if (!existing) return "ignored: nothing to undo";
      if (existing.voided_at) {
        if (await catchUpStatuses(existing)) await tell(paid, refund, currency, "failed");
        return "ignored: nothing to undo";
      }
      await voidLedgerEntry(paid.school_id, existing.id, `Stripe refund ${refund.status}`, null, true);
      await tell(paid, refund, currency, "failed");
      return "refund undone";
    }
    if (refund.status !== "succeeded") return `ignored: refund ${refund.status ?? "unknown"}`;
    if (existing) {
      // Said again, perhaps because the first time stopped half-way: what was
      // left (the installments, the school's notice) is done now, once.
      if (!existing.voided_at && (await catchUpStatuses(existing))) await tell(paid, refund, currency, "refunded");
      return "ignored: replay";
    }
    // The event is a picture of the past: sent again after "failed" (which
    // found nothing to undo yet), it booked a refund that never happened.
    const now = ((await getStripe().refunds.list({ payment_intent: pi, limit: 100 }, { stripeAccount: account })).data ?? []).find((r) => r.id === refund.id);
    if (now && now.status !== "succeeded") return `ignored: refund ${now.status ?? "unknown"} by now`;
    const amount = Math.trunc(Number(refund.amount));
    if (!(amount > 0)) return "ignored: no amount";

    try {
      await recordLedgerEntry({
        schoolId: paid.school_id,
        studentId: paid.student_id,
        kind: "refund",
        amountCents: amount,
        currency,
        paymentId: paid.payment_id,
        installmentId: paid.installment_id,
        method: "online",
        reference: refund.id,
        note: `Refunded in Stripe (payment ${pi})`,
        source: "stripe",
        statusesToo: true,
      });
    } catch (err) {
      // It is recorded; what must follow it isn't. Stripe says it again.
      if (err instanceof StatusesBehindError) throw err;
      // Another server recorded it a moment ago (the unique index): done.
      const again = must(await supabaseAdmin.from("tuition_ledger_entries").select("id").eq("source", "stripe").eq("reference", refund.id).maybeSingle());
      if (again) return "ignored: replay";
      throw err;
    }
    await tell(paid, refund, currency, "refunded");
    return "refund recorded";
  });
}

/** The refunds and disputes of a payment recorded late: any that arrived before it found nothing to come off. */
export async function catchUpLatePayment(account: string, paymentIntentId: string): Promise<void> {
  const refunds = await getStripe().refunds.list({ payment_intent: paymentIntentId, limit: 100 }, { stripeAccount: account });
  for (const r of refunds.data ?? []) await applyStripeRefund(account, r as unknown as RefundLike);
  const { applyStripeDispute } = await import("./stripeDisputes");
  const disputes = await getStripe().disputes.list({ payment_intent: paymentIntentId, limit: 100 }, { stripeAccount: account });
  for (const d of disputes.data ?? []) await applyStripeDispute(account, d);
}

async function tell(paid: LedgerRow, refund: RefundLike, currency: string, what: "refunded" | "failed"): Promise<void> {
  const who = must(await supabaseAdmin.from("profiles").select("first_name, last_name").eq("id", paid.student_id).maybeSingle());
  const name = [who?.first_name, who?.last_name].filter(Boolean).join(" ");
  // Throws when nobody could be told: Stripe says it again, and the claim makes it once.
  await alertAdmissions({
    orThrow: true,
    schoolId: paid.school_id,
    type: what === "refunded" ? "tuition_refunded" : "tuition_refund_failed",
    titleKey: `notifications.${what === "refunded" ? "tuition_refunded" : "tuition_refund_failed"}.title`,
    bodyKey: `notifications.${what === "refunded" ? "tuition_refunded" : "tuition_refund_failed"}.body`,
    params: (locale) => ({ name, amount: moneyFor(locale, Number(refund.amount), currency), reference: refund.id }),
    link: `/dashboard/admin/accounting?tab=students&student=${paid.student_id}`,
    category: "tuition",
    transactional: true,
    dedupeKey: `tuition_${what}:${refund.id}`,
    about: [paid.student_id],
    metadata: { studentId: paid.student_id, refundId: refund.id },
  });
  logger.info({ refundId: refund.id, studentId: paid.student_id, what }, "[stripe] tuition refund");
}
