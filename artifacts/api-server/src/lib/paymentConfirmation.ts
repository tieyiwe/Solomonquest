import { deliver } from "./notifications";
import { logger } from "./logger";
import { isSmtpConfigured, sendEmailStrict } from "./email";
import { getSchoolPaymentInfo, type LedgerRow } from "./tuitionLedger";
import { buildReceipt } from "./tuitionBalances";
import { receiptEmailHtml } from "./tuitionEmails";
import { linkWithSchool } from "./notificationSchool";
import { DUE, noLetter, takeLetter } from "./moneyLetters";
import { formatMoneyL, recipientLocale, t } from "../i18n";

/**
 * Tell the student a tuition payment was received, every time one is
 * recorded (full or partial; by an admin, by Stripe, or a test payment).
 *
 * - Email: the school-branded receipt, which lists what the payment covered
 *   and the remaining balance. Payment receipts are transactional, so they go
 *   out regardless of the "Tuition & balances" notification preference (that
 *   preference still controls balance *reminders*).
 * - In-app: "Payment received" with the amount and remaining balance, linking
 *   to the receipt.
 *
 * Fire-and-forget: never throws, so a failed email can't undo or block the
 * payment itself. The admin can still resend from the receipt. Once: whoever
 * takes the letter sends it (lib/moneyLetters.ts), now or, after a restart, in
 * the hourly work. True when the e-mail went out.
 */
export async function sendPaymentConfirmation(entry: LedgerRow): Promise<boolean> {
  if (entry.kind !== "payment" || entry.voided_at || (entry.receipt_mail && entry.receipt_mail !== DUE)) return false;
  const letter = { table: "tuition_ledger_entries", column: "receipt_mail", id: entry.id } as const;
  try {
    const school = await getSchoolPaymentInfo(entry.school_id);
    const receipt = await buildReceipt(entry, school.name);
    const path = `/receipts/${entry.id}`;
    const locale = await recipientLocale(entry.student_id);
    const paid = formatMoneyL(receipt.amountCents, receipt.currency, locale);
    const owing = receipt.remaining.filter((r) => r.outstandingCents > 0);
    const remainingText = owing.length
      ? t(locale, "notifications.payment_received.remaining", { amounts: owing.map((r) => formatMoneyL(r.outstandingCents, r.currency, locale)).join(" + ") })
      : t(locale, "notifications.payment_received.paid_in_full");

    // In-app through the shared delivery: it names the school and its link
    // opens in it (a student of two schools landed in the other one). The
    // e-mail is the school-branded receipt below.
    await deliver({
      recipients: [{ userId: entry.student_id }],
      type: "tuition_payment_received",
      category: "tuition",
      title: (l) => t(l, "notifications.payment_received.title", { amount: formatMoneyL(receipt.amountCents, receipt.currency, l) }),
      body: t(locale, "notifications.payment_received.body", { school: school.name, amount: paid, remaining: remainingText }),
      link: path,
      schoolId: entry.school_id,
      metadata: { ledgerEntryId: entry.id, receiptNumber: entry.receipt_number },
      transactional: true,
      email: false,
      ...(entry.receipt_mail ? { dedupeKey: `receipt:${entry.id}` } : {}),
    }).catch((err) => logger.error({ err }, "payment confirmation: notification failed"));

    if (!receipt.studentEmail && entry.receipt_mail) await noLetter(letter);
    if (receipt.studentEmail && isSmtpConfigured()) {
      const subject = receipt.receiptNumber
        ? t(locale, "tuition.receipt.subject_received_numbered", { school: school.name, amount: paid, number: receipt.receiptNumber })
        : t(locale, "tuition.receipt.subject_received", { school: school.name, amount: paid });
      // Opens in the school that issued it (?school=), like the bell's link.
      const html = receiptEmailHtml(receipt, { name: school.name, logoUrl: school.logoUrl }, linkWithSchool(path, entry.school_id) ?? path, locale);
      if (!(await takeLetter(letter, entry.receipt_mail))) return false;
      await sendEmailStrict(receipt.studentEmail, subject, html);
      return true;
    }
  } catch (err) {
    logger.error({ err, entryId: entry.id }, "payment confirmation failed");
  }
  return false;
}
