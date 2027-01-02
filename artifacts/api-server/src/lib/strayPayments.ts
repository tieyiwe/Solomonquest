import type Stripe from "stripe";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { must } from "./must";
import { formatMoneyL } from "../i18n";
import { alertAdmissions } from "./admissionsAlerts";

/** What a handler answers when a paid checkout can't be put in any book of the school it was paid to. */
const NOWHERE = /^ignored: (unknown|gone|amount mismatch|currency mismatch|another session|fee status)/;

/**
 * A card payment that reached a school's Stripe account and belongs to
 * nothing here: the person, application, charge or gift was deleted while
 * they were paying (a bank debit takes days), or it is no longer the amount
 * due. It was only logged: the money sat in Stripe, the payer had paid, and
 * neither the books nor anyone at the school said so. The admins and owner of
 * the school whose own account it is are told, once per payment, to refund it
 * or keep it. Which school comes from Stripe's `account`, never from the
 * metadata: that is written by whoever made the checkout.
 */
export async function tellStrayPayment(account: string | null | undefined, session: Stripe.Checkout.Session, outcome: string): Promise<void> {
  if (!account || session.payment_status !== "paid" || !(Number(session.amount_total) > 0) || !NOWHERE.test(outcome)) return;
  const reference = (typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id) ?? session.id;
  const schools = must(await supabaseAdmin.from("schools").select("id").eq("stripe_connect_account_id", account).limit(5)) ?? [];
  logger.error({ account, sessionId: session.id, reference, outcome, schools: schools.length }, "[stripe] a card payment that belongs to nothing here");
  const payer = session.customer_details?.email ?? session.customer_email ?? "";
  for (const s of schools) {
    void alertAdmissions({
      schoolId: s.id as string,
      type: "stray_card_payment",
      titleKey: "notifications.stray_card_payment.title",
      bodyKey: payer ? "notifications.stray_card_payment.body" : "notifications.stray_card_payment.body_no_payer",
      params: (locale) => ({ amount: formatMoneyL(Number(session.amount_total), (session.currency as string | null) ?? "usd", locale), payer, reference }),
      link: "/dashboard/admin/accounting",
      category: "tuition",
      transactional: true,
      dedupeKey: `stray_card_payment:${reference}`,
    });
  }
}
