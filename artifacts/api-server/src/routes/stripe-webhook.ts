import { saveStripeAccountState } from "../lib/stripeAccountState";
import { Router, type IRouter } from "express";
import express from "express";
import { noteHealth } from "../lib/healthLog";
import type Stripe from "stripe";
import { supabaseAdmin } from "../lib/supabase";
import { getStripe, getStripeWebhookSecret, isStripeConfigured } from "../lib/stripe";
import { logger } from "../lib/logger";
import { handleApplicationFeeSession } from "../lib/admissionApproval";
import { recordInstallmentPayment } from "../lib/tuitionLedgerHooks";
import { applicationKind, onEnrollmentFeeSession } from "../lib/standaloneEnrollment";
import { catchUpStatuses, isMissingRelation, loadStudentLedger, type LedgerRow } from "../lib/tuitionLedger";
import { must } from "../lib/must";
import { moneyFor } from "../lib/zellePayments";
import { alertAdmissions } from "../lib/admissionsAlerts";
import { tellStrayPayment } from "../lib/strayPayments";
import { onAdmissionPaymentSession } from "../lib/admissionPayments";
import { handleDonationSession } from "../lib/donations";
import { inTurn } from "../lib/checkoutGuard";
import { applyStripeDispute } from "../lib/stripeDisputes";
import { applyStripeRefund, catchUpLatePayment, refundsOfCharge, type RefundLike } from "../lib/stripeRefunds";

const router: IRouter = Router();

/** A Stripe payment's entry in the ledger. Throws when that can't be read (no ledger yet: there is none). */
async function recordedInLedger(reference: string): Promise<LedgerRow | null> {
  const { data, error } = await supabaseAdmin.from("tuition_ledger_entries").select("*").eq("source", "stripe").eq("reference", reference).maybeSingle();
  if (error && !isMissingRelation(error)) throw new Error(error.message);
  return (data as LedgerRow | null) ?? null;
}

/**
 * An event Stripe sends again long after it happened (we answered 500, or
 * were down): a refund or dispute of that payment may have come in between,
 * when it was in no book yet, and been ignored. They are looked up again.
 */
const LATE_SECONDS = 300;
async function catchUpIfLate(event: Stripe.Event): Promise<void> {
  if (!event.account || !event.created || Date.now() / 1000 - event.created < LATE_SECONDS) return;
  const session = event.data.object as Stripe.Checkout.Session;
  const pi = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  if (pi && session.payment_status === "paid") await catchUpLatePayment(event.account, pi);
}

// Mounted in app.ts BEFORE express.json() — Stripe's signature verification
// needs the exact raw request bytes, and a JSON-parsed-then-restringified
// body will not match the signature Stripe sent.
router.post(
  "/stripe/webhook",
  express.raw({ type: "application/json" }),
  async (req, res): Promise<void> => {
    // Without the key or the webhook secret nothing can be checked: refused
    // (Stripe retries later), without telling the caller which setting is
    // missing. A missing secret used to answer 400 naming STRIPE_WEBHOOK_SECRET.
    if (!isStripeConfigured() || !process.env.STRIPE_WEBHOOK_SECRET) {
      if (isStripeConfigured()) logger.error("Stripe webhook received but STRIPE_WEBHOOK_SECRET is not set: payments can't be recorded");
      res.status(503).json({ error: "Stripe is not connected" });
      return;
    }

    const signature = req.headers["stripe-signature"];
    if (!signature || typeof signature !== "string") {
      res.status(400).json({ error: "Missing Stripe-Signature header" });
      return;
    }

    let event: Stripe.Event;
    try {
      const stripe = getStripe();
      event = stripe.webhooks.constructEvent(req.body, signature, getStripeWebhookSecret());
    } catch (err: any) {
      // The detail stays in the log: it told any caller whether the
      // webhook secret was configured ("STRIPE_WEBHOOK_SECRET is not set").
      noteHealth("stripe", "refused");
      logger.warn({ err }, "Stripe webhook signature verification failed");
      res.status(400).json({ error: "Webhook signature verification failed" });
      return;
    }
    noteHealth("stripe", "heard");

    try {
      // The school's Stripe account changed on Stripe's side: card payments
      // switched off there (missing details, a review), or the school
      // disconnected this platform in its Stripe settings. Only the admin
      // opening the payment settings used to notice; until then every pay
      // page offered a card payment that failed.
      if (event.type === "account.updated" || event.type === "account.application.deauthorized") {
        const account = event.account ?? (event.type === "account.updated" ? (event.data.object as { id?: string }).id : null);
        if (account) {
          const a = event.data.object as { charges_enabled?: boolean; details_submitted?: boolean; requirements?: { currently_due?: string[] | null } | null };
          const gone = event.type === "account.application.deauthorized";
          const chargesEnabled = !gone && a.charges_enabled === true;
          const detailsSubmitted = !gone && a.details_submitted === true;
          const status = chargesEnabled && detailsSubmitted ? "connected" : gone || (detailsSubmitted && (a.requirements?.currently_due?.length ?? 0) > 0) ? "restricted" : "pending";
          await saveStripeAccountState({ account }, { status, detailsSubmitted, chargesEnabled });
        }
        res.json({ received: true });
        return;
      }

      // Refunds made in the school's Stripe dashboard become ledger refunds,
      // once each (lib/stripeRefunds.ts), partial refunds included.
      if (event.type === "charge.refunded") {
        const charge = event.data.object as unknown as Parameters<typeof refundsOfCharge>[0];
        for (const r of await refundsOfCharge(charge, event.account)) await applyStripeRefund(event.account, r);
        res.json({ received: true });
        return;
      }
      if (event.type === "refund.created" || event.type === "refund.updated" || event.type === "refund.failed" || (event.type as string) === "charge.refund.updated") {
        await applyStripeRefund(event.account, event.data.object as unknown as RefundLike);
        res.json({ received: true });
        return;
      }

      // Payments disputed with the bank (lib/stripeDisputes.ts): created, updated, closed, funds taken or given back.
      if (event.type.startsWith("charge.dispute.")) {
        await applyStripeDispute(event.account, event.data.object as Stripe.Dispute);
        res.json({ received: true });
        return;
      }

      // Application fees (routes/admissions.ts). Validated against our own
      // rows -- account, amount, currency, paid status, replay -- in
      // lib/admissions.ts evaluateApplicationFeeSession. Async payment
      // methods finish with async_payment_succeeded instead of completed.
      if (
        (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") &&
        (event.data.object as Stripe.Checkout.Session).metadata?.type === "application_fee"
      ) {
        const feeSession = event.data.object as Stripe.Checkout.Session;
        // A stand-alone course enrollment pays through the same checkout; which
        // one it is comes from our own row, never from the metadata.
        const outcome = (await applicationKind(feeSession.metadata?.applicationId)) === "enrollment"
          ? await onEnrollmentFeeSession(event.account, feeSession)
          : await handleApplicationFeeSession(event.account, feeSession);
        await tellStrayPayment(event.account, feeSession, outcome);
        await catchUpIfLate(event);
        res.json({ received: true });
        return;
      }

      // Payments that complete an admission (lib/admissionPayments.ts).
      if (
        (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") &&
        (event.data.object as Stripe.Checkout.Session).metadata?.type === "admission_payment"
      ) {
        const outcome = await onAdmissionPaymentSession(event.account, event.data.object as Stripe.Checkout.Session);
        await tellStrayPayment(event.account, event.data.object as Stripe.Checkout.Session, outcome);
        await catchUpIfLate(event);
        res.json({ received: true });
        return;
      }

      // Donations (lib/donations.ts), checked against our own row the same way.
      if (
        (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") &&
        (event.data.object as Stripe.Checkout.Session).metadata?.type === "donation"
      ) {
        const outcome = await handleDonationSession(event.account, event.data.object as Stripe.Checkout.Session);
        await tellStrayPayment(event.account, event.data.object as Stripe.Checkout.Session, outcome);
        await catchUpIfLate(event);
        res.json({ received: true });
        return;
      }

      // Tuition. A bank debit or another delayed method completes the
      // checkout unpaid and pays days later with async_payment_succeeded:
      // only listening to `completed` took that money and never recorded it.
      if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
        const session = event.data.object as Stripe.Checkout.Session;
        const installmentId = session.metadata?.tuition_installment_id;
        const paymentId = session.metadata?.tuition_payment_id;

        if (installmentId && paymentId) {
          // `checkout.session.completed` also fires for sessions whose payment
          // hasn't actually settled (delayed/async payment methods). Only a
          // session Stripe reports as paid may credit an installment.
          if (session.payment_status !== "paid") {
            logger.info({ sessionId: session.id }, "Stripe checkout session completed but not paid — ignoring");
            res.json({ received: true });
            return;
          }

          // The installment must really belong to the payment named in the
          // metadata — metadata is attacker-influenceable on any connected
          // account, so never trust the pairing.
          // Every read and write here throws when the database can't answer:
          // the webhook then answers 500 and Stripe sends the event again.
          // Safe to repeat: the ledger takes a PaymentIntent once.
          const installment = must(await supabaseAdmin
            .from("tuition_installments")
            .select("id, status, payment_id, amount_cents, tuition_payments!inner(id, school_id)")
            .eq("id", installmentId)
            .eq("payment_id", paymentId)
            .maybeSingle());

          if (!installment) {
            await tellStrayPayment(event.account, session, "ignored: unknown installment");
            res.json({ received: true });
            return;
          }

          // Checkout sessions for tuition are always created on the school's
          // OWN connected account, so the event must have arrived from that
          // account. Without this, any school admin who connected their own
          // Stripe account could create a $0.50 session on it carrying another
          // school's installment id in the metadata and have the platform mark
          // that student's tuition paid.
          const schoolId = (installment as Record<string, any>).tuition_payments?.school_id as string | undefined;
          const school = schoolId
            ? must(await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", schoolId).maybeSingle())
            : null;
          const expectedAccount = school?.stripe_connect_account_id as string | null | undefined;

          if (!expectedAccount || event.account !== expectedAccount) {
            logger.warn(
              { paymentId, installmentId, eventAccount: event.account },
              "Stripe webhook account does not match the school's connected account — ignoring"
            );
            res.json({ received: true });
            return;
          }

          // Every card payment is a ledger entry, recorded once per
          // PaymentIntent (the unique Stripe reference): a retried event is a
          // no-op, a second, real payment never is. Keying the replay check on
          // the installment ("already paid") dropped a second payment of the
          // same installment (two tabs): money taken, never recorded. Now it
          // is recorded; the ledger applies it to what is still owed and keeps
          // the rest as credit, and the school is told so it can refund it.
          const reference =
            (typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id) ?? session.id;
          const recorded = await recordedInLedger(reference);
          if (recorded) {
            // The server may have stopped right after writing it: the installment still said "pending".
            await catchUpStatuses(recorded);
            await catchUpIfLate(event);
            logger.info({ paymentId, installmentId }, "Stripe webhook replay for a tuition payment already recorded — ignoring");
            res.json({ received: true });
            return;
          }
          const chargeRow = must(await supabaseAdmin
            .from("tuition_payments")
            .select("student_id, currency, payment_method")
            .eq("id", paymentId)
            .maybeSingle());
          if (!chargeRow || !schoolId) {
            res.json({ received: true });
            return;
          }
          const studentId = chargeRow.student_id as string;
          const currency = ((session.currency as string | null) ?? (chargeRow.currency as string) ?? "usd").toLowerCase();
          const amount = typeof session.amount_total === "number" ? session.amount_total : (installment.amount_cents as number);
          // One student's card payments are recorded one after the other, so
          // "what was owed before this one" is right when two arrive at once.
          await inTurn(`stripe-tuition:${studentId}`, async () => {
          // The same event delivered twice at once: the second waits, then finds the first.
          if (await recordedInLedger(reference)) return;
          // What the student owed in this currency before this payment.
          const before = await loadStudentLedger(schoolId, studentId);
          const owedBefore = before.legacy ? null : before.statement.totals.find((x) => x.currency === currency)?.outstandingCents ?? 0;

          // A fixed installment's own status (the ledger then keeps every
          // status in step; a flexible charge's statuses come from the ledger alone).
          if (chargeRow.payment_method !== "flexible" && installment.status !== "paid") {
            must(await supabaseAdmin
              .from("tuition_installments")
              .update({ status: "paid", paid_at: new Date().toISOString(), stripe_payment_intent_id: reference })
              .eq("id", installmentId)
              .neq("status", "paid"));
          }
          if (chargeRow.payment_method !== "flexible") {
            // Also when the installment was marked by an earlier try that failed after it.
            const installments = must(await supabaseAdmin.from("tuition_installments").select("status").eq("payment_id", paymentId));
            const allPaid = (installments ?? []).every((i) => i.status === "paid");
            must(await supabaseAdmin
              .from("tuition_payments")
              .update({ status: allPaid ? "paid" : "partial", provider: "stripe", updated_at: new Date().toISOString() })
              .eq("id", paymentId));
          } else {
            must(await supabaseAdmin.from("tuition_payments").update({ provider: "stripe", updated_at: new Date().toISOString() }).eq("id", paymentId));
          }

          const entry = await recordInstallmentPayment({
            schoolId,
            studentId,
            paymentId,
            installmentId,
            currency,
            amountCents: amount,
            source: "stripe",
            method: "online",
            reference,
            note: "Paid online (Stripe Checkout)",
          });

          // More than was owed (two checkouts paid at once, or the same
          // installment twice): kept as credit; the school decides.
          if (entry && owedBefore !== null && amount > owedBefore) {
            const extra = amount - owedBefore;
            const { data: who } = await supabaseAdmin.from("profiles").select("first_name, last_name").eq("id", studentId).maybeSingle();
            const name = [who?.first_name, who?.last_name].filter(Boolean).join(" ");
            // The school's admins and owner, through the shared delivery: once per payment.
            void alertAdmissions({
              schoolId,
              type: "tuition_overpaid",
              titleKey: "notifications.tuition_overpaid.title",
              bodyKey: "notifications.tuition_overpaid.body",
              params: (locale) => ({ name, amount: moneyFor(locale, extra, currency), reference }),
              // The student's statement, where the admin refunds it or keeps it as credit.
              link: `/dashboard/admin/accounting?tab=students&student=${studentId}`,
              category: "tuition",
              transactional: true,
              dedupeKey: `tuition_overpaid:${reference}`,
              about: [studentId],
              metadata: { studentId, paymentId, ledgerEntryId: entry.id },
            });
            logger.warn({ paymentId, installmentId, extra }, "Stripe tuition payment beyond the balance: kept as credit");
          }
          });
          await catchUpIfLate(event);

          logger.info({ paymentId, installmentId }, "Stripe tuition payment recorded");
        } else {
          logger.warn({ sessionId: session.id }, "Stripe checkout.session.completed missing tuition metadata");
        }
      }

      res.json({ received: true });
    } catch (err: any) {
      noteHealth("stripe", "failed");
      logger.error({ err }, "Error handling Stripe webhook");
      res.status(500).json({ error: "Webhook handler error" });
    }
  }
);

export default router;
