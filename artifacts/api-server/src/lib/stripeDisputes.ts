import type Stripe from "stripe";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { getStripe } from "./stripe";
import { must } from "./must";
import { inTurn } from "./checkoutGuard";
import { catchUpStatuses, recordLedgerEntry, syncStudentStatuses, voidLedgerEntry, type LedgerRow } from "./tuitionLedger";
import { alertAdmissions } from "./admissionsAlerts";
import { applyDonationRefund } from "./donations";
import { formatMoneyL, formatShortDateTzL, t } from "../i18n";

/**
 * Card payments disputed with the bank (chargebacks), payment-disputes.sql.
 *
 * Stripe takes a disputed payment back from the school at once, and gives it
 * back only if the school wins. Before this the books kept counting it. Now
 * a disputed payment comes off the books like a refund, and goes back on
 * when the school wins. The school's admins are told each time, with the
 * bank's reason and the last day to answer.
 *
 * Every event only says "look at this dispute again": what is recorded comes
 * from Stripe's current answer, so events that arrive twice, late or in the
 * wrong order all end in the same books.
 */

export type DisputeKind = "tuition" | "admission_payment" | "application_fee" | "donation";
export interface DisputeRow {
  id: string;
  school_id: string;
  stripe_dispute_id: string;
  stripe_payment_intent_id: string;
  kind: DisputeKind;
  student_id: string | null;
  person_name: string;
  application_id: string | null;
  amount_cents: number;
  currency: string;
  reason: string;
  status: string;
  money_taken: boolean;
  respond_by: string | null;
  opened_at: string;
  closed_at: string | null;
}

/** The bank holds the money: a real dispute, open or lost (not a question before one, not a won one). */
const TAKEN = new Set(["needs_response", "under_review", "lost"]);
const CLOSED = new Set(["won", "lost", "warning_closed", "prevented"]);

export const DISPUTE_REASONS = [
  "bank_cannot_process", "check_returned", "credit_not_processed", "customer_initiated", "debit_not_authorized", "duplicate", "fraudulent", "general",
  "incorrect_account_details", "insufficient_funds", "noncompliant", "product_not_received", "product_unacceptable", "subscription_canceled", "unrecognized",
];
export const reasonKey = (reason: string): string => (DISPUTE_REASONS.includes(reason) ? reason : "general");

export const disputesTableMissing = (e: { code?: string } | null | undefined): boolean => !!e && (e.code === "42P01" || e.code === "PGRST205");

const idOf = (x: string | { id: string } | null | undefined): string | null => (typeof x === "string" ? x : x?.id) ?? null;
const nameOf = (p: { first_name?: unknown; last_name?: unknown } | null | undefined): string => [p?.first_name, p?.last_name].filter(Boolean).join(" ").trim();

/** What banks are holding of a payment now. Throws when it can't be read: "nothing" would put disputed money back on the books. */
export async function disputedCents(paymentIntentId: string): Promise<number> {
  const { data, error } = await supabaseAdmin.from("payment_disputes").select("amount_cents").eq("stripe_payment_intent_id", paymentIntentId).eq("money_taken", true);
  if (error) {
    if (disputesTableMissing(error)) return 0;
    throw new Error(error.message);
  }
  return (data ?? []).reduce((n, d) => n + Number(d.amount_cents), 0);
}

interface Paid {
  schoolId: string;
  kind: DisputeKind;
  studentId: string | null;
  personName: string;
  applicationId: string | null;
  entry?: LedgerRow;
}

/** One row by its PaymentIntent. A table that isn't there yet has none; any other failure throws (Stripe asks again). */
async function byIntent(table: string, column: string, pi: string): Promise<Record<string, unknown> | null> {
  let q = supabaseAdmin.from(table).select("*").eq(column, pi);
  if (table === "tuition_ledger_entries") q = q.eq("source", "stripe").eq("kind", "payment");
  const { data, error } = await q.limit(1).maybeSingle();
  if (error && !disputesTableMissing(error)) throw new Error(error.message);
  return (data as Record<string, unknown> | null) ?? null;
}

/** The payment a dispute is about, in our books (a deposit already on a tuition account is tuition). */
async function findPaid(pi: string): Promise<Paid | null> {
  const entry = (await byIntent("tuition_ledger_entries", "reference", pi)) as unknown as LedgerRow | null;
  if (entry) {
    // Throws: unread, the dispute was kept for good without the student's name.
    const who = must(await supabaseAdmin.from("profiles").select("first_name, last_name").eq("id", entry.student_id).maybeSingle());
    return { schoolId: entry.school_id, kind: "tuition", studentId: entry.student_id, personName: nameOf(who), applicationId: null, entry };
  }
  const deposit = await byIntent("admission_payments", "stripe_payment_intent_id", pi);
  if (deposit) {
    // A sponsor's payment: the student didn't dispute it.
    let studentId: string | null = null;
    if (deposit.payer_kind === "applicant" && deposit.application_id) {
      const app = must(await supabaseAdmin.from("student_applications").select("applicant_id").eq("id", deposit.application_id as string).maybeSingle());
      studentId = (app?.applicant_id as string | null) ?? null;
    }
    return { schoolId: deposit.school_id as string, kind: "admission_payment", studentId, personName: String(deposit.payer_name ?? ""), applicationId: (deposit.application_id as string | null) ?? null };
  }
  const gift = await byIntent("donations", "stripe_payment_intent_id", pi);
  if (gift) return { schoolId: gift.school_id as string, kind: "donation", studentId: null, personName: String(gift.donor_name ?? ""), applicationId: null };
  const app = await byIntent("student_applications", "fee_stripe_payment_intent_id", pi);
  // Also an enrolment paid for and not enrolled yet (held like a fee): left
  // out, the school never heard of the dispute and its days to answer ran out.
  if (app) {
    return { schoolId: app.school_id as string, kind: "application_fee", studentId: (app.applicant_id as string | null) ?? null, personName: nameOf({ first_name: app.applicant_first_name, last_name: app.applicant_last_name }), applicationId: app.id as string };
  }
  return null;
}

/** A dispute's part in the student's ledger: a refund entry while the bank holds the money. */
async function syncTuition(d: DisputeRow, entry: LedgerRow): Promise<void> {
  const { data, error } = await supabaseAdmin.from("tuition_ledger_entries").select("*").eq("source", "stripe").eq("reference", d.stripe_dispute_id).maybeSingle();
  if (error) throw new Error(error.message);
  const mine = data as LedgerRow | null;
  if (!d.money_taken) {
    if (mine && !mine.voided_at) await voidLedgerEntry(d.school_id, mine.id, "The school won the dispute", null, true);
    else if (mine) await catchUpStatuses(mine);
    return;
  }
  if (!mine) {
    await recordLedgerEntry({
      schoolId: d.school_id,
      studentId: entry.student_id,
      kind: "refund",
      amountCents: d.amount_cents,
      currency: d.currency,
      paymentId: entry.payment_id,
      installmentId: entry.installment_id,
      method: "online",
      reference: d.stripe_dispute_id,
      note: `Disputed with the bank: ${t("en", `disputes.reason.${reasonKey(d.reason)}`)}`,
      source: "stripe",
      statusesToo: true,
    });
  } else if (mine.voided_at) {
    // Won, then taken again by the bank.
    const { error: again } = await supabaseAdmin.from("tuition_ledger_entries").update({ voided_at: null, voided_by: null, void_reason: null }).eq("id", mine.id);
    if (again) throw new Error(again.message);
    await syncStudentStatuses(d.school_id, entry.student_id, { downgradeFor: { entryId: mine.id, removed: false }, orThrow: true });
  } else await catchUpStatuses(mine);
}

async function syncBooks(d: DisputeRow, paid: Paid, account: string): Promise<void> {
  const pi = d.stripe_payment_intent_id;
  if (paid.kind === "tuition") await syncTuition(d, paid.entry!);
  else if (paid.kind === "donation") await applyDonationRefund(account, { id: d.stripe_dispute_id, amount: 0, payment_intent: pi });
  else if (paid.kind === "application_fee") {
    const { applyApplicationFeeRefund } = await import("./admissionApproval");
    await applyApplicationFeeRefund(account, { payment_intent: pi });
  } else {
    const { onDepositDispute } = await import("./admissionPayments");
    await onDepositDispute(account, pi, d.money_taken);
  }
}

/** Puts on a student's ledger the disputes of a deposit that has just moved there. */
export async function carryDisputesToLedger(entry: LedgerRow): Promise<void> {
  const { data, error } = await supabaseAdmin.from("payment_disputes").select("*").eq("stripe_payment_intent_id", entry.reference as string);
  if (error) {
    if (disputesTableMissing(error)) return;
    throw new Error(error.message);
  }
  for (const d of (data ?? []) as DisputeRow[]) {
    must(await supabaseAdmin.from("payment_disputes").update({ kind: "tuition", student_id: d.student_id ?? entry.student_id }).eq("id", d.id));
    await syncTuition(d, entry);
  }
}

export async function applyStripeDispute(account: string | null | undefined, event: { id?: string }): Promise<string> {
  if (!event?.id || !account) return "ignored: no dispute";
  const id = event.id;
  return inTurn(`stripe-dispute:${id}`, async () => {
    const now = (await getStripe().disputes.retrieve(id, {}, { stripeAccount: account })) as Stripe.Dispute;
    const pi = idOf(now.payment_intent);
    if (!pi) return "ignored: no payment";
    const paid = await findPaid(pi);
    if (!paid) return "ignored: not a payment made here";
    const { data: school, error: schoolError } = await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", paid.schoolId).maybeSingle();
    if (schoolError) throw new Error(schoolError.message);
    if (school?.stripe_connect_account_id !== account) return "ignored: account mismatch";

    const { data: seen, error: seenError } = await supabaseAdmin.from("payment_disputes").select("*").eq("stripe_dispute_id", id).maybeSingle();
    if (seenError) {
      if (disputesTableMissing(seenError)) {
        logger.error({ disputeId: id }, "[stripe] a payment was disputed but payment-disputes.sql has not been run: the books still count it");
        return "ignored: payment-disputes.sql not run";
      }
      throw new Error(seenError.message);
    }
    const before = seen as DisputeRow | null;
    const due = now.evidence_details?.due_by;
    const values = {
      amount_cents: Math.max(0, Math.trunc(Number(now.amount) || 0)),
      currency: String(now.currency || "usd").toLowerCase(),
      reason: String(now.reason || "general").slice(0, 60),
      status: String(now.status),
      money_taken: TAKEN.has(now.status),
      respond_by: due ? new Date(due * 1000).toISOString() : null,
      closed_at: CLOSED.has(now.status) ? before?.closed_at ?? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    };
    // Two servers told at once: one makes the row, both then set it to what Stripe says.
    if (!before) {
      const { error } = await supabaseAdmin.from("payment_disputes").upsert(
        {
          ...values,
          stripe_dispute_id: id,
          stripe_payment_intent_id: pi,
          school_id: paid.schoolId,
          kind: paid.kind,
          student_id: paid.studentId,
          person_name: paid.personName,
          application_id: paid.applicationId,
          opened_at: now.created ? new Date(now.created * 1000).toISOString() : new Date().toISOString(),
        },
        { onConflict: "stripe_dispute_id", ignoreDuplicates: true },
      );
      if (error) throw new Error(error.message);
    }
    const { data: saved, error } = await supabaseAdmin.from("payment_disputes").update(values).eq("stripe_dispute_id", id).select("*").single();
    if (error) throw new Error(error.message);
    const d = saved as DisputeRow;
    await syncBooks(d, paid, account);
    await tell(d);
    logger.info({ disputeId: id, status: d.status, kind: d.kind }, "[stripe] payment dispute");
    return "dispute recorded";
  });
}

/** The school's admins and owner, once for each step of a dispute. */
async function tell(d: DisputeRow): Promise<void> {
  const step = d.status === "won" || d.status === "lost" ? d.status : d.status === "warning_closed" || d.status === "prevented" ? null : d.money_taken ? "opened" : "question";
  if (!step) return;
  await alertAdmissions({
    orThrow: true, // nobody told: Stripe says it again
    schoolId: d.school_id,
    type: `payment_dispute_${step}`,
    titleKey: `notifications.payment_dispute_${step}.title`,
    bodyKey: `notifications.payment_dispute_${step}.body${d.respond_by && (step === "opened" || step === "question") ? "_by" : ""}`,
    params: (l) => ({
      name: d.person_name || t(l, "disputes.someone"),
      amount: formatMoneyL(d.amount_cents, d.currency, l),
      reason: t(l, `disputes.reason.${reasonKey(d.reason)}`),
      date: d.respond_by ? formatShortDateTzL(d.respond_by, "UTC", l) : "",
    }),
    link: "/dashboard/admin/accounting?tab=disputes",
    category: "tuition",
    transactional: true,
    dedupeKey: `payment_dispute:${d.stripe_dispute_id}:${step}`,
    about: [d.student_id],
    metadata: { disputeId: d.id, ...(d.student_id ? { studentId: d.student_id } : {}) },
  });
}
