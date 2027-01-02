import { loadStudentLedger, recordLedgerEntry, LedgerUnavailableError, type LedgerRow } from "./tuitionLedger";
import { sendPaymentConfirmation } from "./paymentConfirmation";

/**
 * Small hooks the existing tuition paths (simulate-pay, Stripe checkout and
 * webhook) call so every payment lands in the ledger. If the ledger isn't set
 * up yet (tuition-ledger.sql not run) the old behaviour carries on unchanged.
 * Any other failure THROWS: swallowing it answered Stripe "received" for card
 * money that was in no book, and Stripe never sent it again.
 */

/**
 * What's still owed on one installment, per the ledger (`fallbackCents` when
 * there is no ledger yet). Throws when the ledger can't be read: the fallback
 * is the full price, and part of it may have been paid already.
 */
export async function remainingForInstallment(
  schoolId: string,
  studentId: string,
  installmentId: string,
  fallbackCents: number
): Promise<number> {
  const l = await loadStudentLedger(schoolId, studentId);
  if (l.legacy) return fallbackCents;
  const a = l.statement.items.find((x) => x.item.id === installmentId);
  return a ? a.remainingCents : fallbackCents;
}

/**
 * Record money received against one installment. `amountCents` defaults to
 * whatever the ledger says is still owed on it; nothing is written when that
 * is zero (already covered). Returns the ledger row, null when nothing was
 * recorded (nothing owed, or no ledger yet); throws when it couldn't be.
 */
export async function recordInstallmentPayment(input: {
  schoolId: string;
  studentId: string;
  paymentId: string;
  /** Null only with an amount: a charge whose installments were never written. */
  installmentId: string | null;
  currency?: string | null;
  amountCents?: number | null;
  source: "manual" | "stripe" | "simulated";
  method: "online" | "other";
  reference?: string | null;
  note?: string | null;
  recordedBy?: string | null;
  /** See RecordLedgerInput.id. */
  id?: string;
}): Promise<LedgerRow | null> {
  try {
    let amount = input.amountCents ?? null;
    if (amount === null) {
      const l = await loadStudentLedger(input.schoolId, input.studentId);
      if (l.legacy) return null;
      amount = l.statement.items.find((x) => x.item.id === input.installmentId)?.remainingCents ?? 0;
    }
    if (!amount || amount <= 0) return null;
    const entry = await recordLedgerEntry({
      id: input.id,
      schoolId: input.schoolId,
      studentId: input.studentId,
      kind: "payment",
      amountCents: amount,
      currency: input.currency,
      paymentId: input.paymentId,
      installmentId: input.installmentId,
      method: input.method,
      reference: input.reference ?? null,
      note: input.note ?? null,
      source: input.source,
      recordedBy: input.recordedBy ?? null,
      receipt: true,
    });
    // Stripe / test payments get the same email + in-app receipt as manual ones.
    void sendPaymentConfirmation(entry);
    return entry;
  } catch (err) {
    if (err instanceof LedgerUnavailableError) return null;
    throw err;
  }
}
