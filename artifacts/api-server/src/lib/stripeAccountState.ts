import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { notifyPeople, schoolAdminIds } from "./zellePayments";

export interface StripeAccountState {
  status: "pending" | "connected" | "restricted";
  detailsSubmitted: boolean;
  chargesEnabled: boolean;
}

/**
 * Stores what Stripe says about a school's account. When card payments go
 * from on to off (Stripe switched them off, or the school disconnected this
 * platform in its Stripe settings) the school's admins are told, once: until
 * now every pay page went on offering a card payment that failed, and only
 * an admin opening the payment settings could notice.
 */
export async function saveStripeAccountState(by: { schoolId: string } | { account: string }, state: StripeAccountState): Promise<void> {
  const values = { stripe_connect_status: state.status, stripe_connect_details_submitted: state.detailsSubmitted, stripe_connect_charges_enabled: state.chargesEnabled };
  const scoped = <Q extends { eq(column: string, value: string): Q }>(q: Q): Q => ("schoolId" in by ? q.eq("id", by.schoolId) : q.eq("stripe_connect_account_id", by.account));
  let switchedOff: { id: string }[] = [];
  if (!state.chargesEnabled) {
    // The rows that were on: claimed here, so two events at once tell the admins once.
    const { data, error } = await scoped(supabaseAdmin.from("schools").update(values)).eq("stripe_connect_charges_enabled", true).select("id");
    if (error) throw new Error(error.message);
    switchedOff = (data ?? []) as { id: string }[];
  }
  const { error } = await scoped(supabaseAdmin.from("schools").update(values));
  if (error) throw new Error(error.message);
  for (const s of switchedOff) {
    logger.warn({ schoolId: s.id }, "[stripe-connect] card payments are off for this school's Stripe account");
    void notifyPeople({
      schoolId: s.id,
      userIds: await schoolAdminIds(s.id),
      type: "stripe_account_off",
      titleKey: "notifications.stripe_account_off.title",
      bodyKey: "notifications.stripe_account_off.body",
      params: () => ({}),
      link: "/dashboard/admin/accounting?tab=settings",
    });
  }
}
