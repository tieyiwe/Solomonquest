import { dayIn, schoolZone, type Zone } from "./schoolDay";
import { randomInt } from "node:crypto";
import type Stripe from "stripe";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { must } from "./must";
import { getStripe } from "./stripe";
import { deliver } from "./notifications";
import { admissionsRecipients } from "./admissionsAlerts";
import { givingTableMissing } from "./givingSettings";
import { sendDonationThanks } from "./givingEmails";
import { formatLongDateL, formatMoneyL, schoolLocale, t, toLocale, isLocale } from "../i18n";
import type { RefundLike } from "./stripeRefunds";

/**
 * Donations (sponsorship-donations.sql). A gift is "pending" until the money
 * is known to have arrived: Stripe says so for a card, an admin for Zelle or
 * the school's own way of paying. Only then is the donor thanked: anyone can
 * type any address in the public form, so nothing is emailed before.
 */

export interface DonationRow {
  id: string;
  school_id: string;
  donor_name: string;
  donor_email: string;
  donor_phone: string | null;
  message: string | null;
  locale: string | null;
  amount_cents: number;
  currency: string;
  method: "card" | "zelle" | "other";
  status: "pending" | "received" | "cancelled" | "refunded";
  reference: string;
  stripe_session_id: string | null;
  stripe_payment_intent_id: string | null;
  refunded_cents: number;
  received_at: string | null;
  thanked_at: string | null;
  created_at: string;
}

/** Letters and digits that can't be mistaken for each other on paper. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const newReference = (): string => `GIFT-${Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")}`;

export function mapDonation(d: DonationRow) {
  return {
    id: d.id,
    donorName: d.donor_name,
    donorEmail: d.donor_email,
    donorPhone: d.donor_phone,
    message: d.message,
    amountCents: d.amount_cents,
    refundedCents: d.refunded_cents,
    currency: d.currency,
    method: d.method,
    status: d.status,
    reference: d.reference,
    receivedAt: d.received_at,
    thankedAt: d.thanked_at,
    createdAt: d.created_at,
  };
}

/** Tells the school's admins and owner. A promise is in-app only (anyone can fill in the form); received money is emailed too. */
export async function tellSchoolOfDonation(d: DonationRow, what: "promised" | "received"): Promise<void> {
  try {
    const ids = await admissionsRecipients(d.school_id);
    if (!ids.length) return;
    await deliver({
      recipients: ids.map((userId) => ({ userId })),
      type: `donation_${what}`,
      category: "tuition",
      email: what === "received",
      title: (l) => t(l, `notifications.donation_${what}.title`, { name: d.donor_name, amount: formatMoneyL(d.amount_cents, d.currency, l) }),
      body: (l) => t(l, `notifications.donation_${what}.body`, { name: d.donor_name, amount: formatMoneyL(d.amount_cents, d.currency, l), reference: d.reference }),
      link: "/dashboard/admin/giving?tab=donations",
      schoolId: d.school_id,
      membersOnly: true,
      dedupeKey: `donation_${what}:${d.id}`,
      metadata: { donationId: d.id },
    });
  } catch (err) {
    logger.warn({ err: String((err as Error)?.message ?? err) }, "[donations] could not tell the school");
  }
}

/** Thanks the donor, once: the row is claimed first and released if the email can't be sent. */
export async function thankDonor(d: DonationRow): Promise<boolean> {
  const claim = () => supabaseAdmin
    .from("donations")
    .update({ thanked_at: new Date().toISOString() })
    .eq("id", d.id)
    .eq("status", "received")
    .is("thanked_at", null)
    .select("id")
    .maybeSingle();
  let { data: claimed, error } = await claim();
  if (error) ({ data: claimed, error } = await claim());
  if (!claimed) return false;
  try {
    const { data: school } = await supabaseAdmin.from("schools").select("name").eq("id", d.school_id).maybeSingle();
    const locale = isLocale(d.locale) ? d.locale : toLocale(await schoolLocale(d.school_id));
    await sendDonationThanks({
      to: d.donor_email,
      donorName: d.donor_name,
      schoolName: (school?.name as string | undefined) ?? "",
      amount: formatMoneyL(d.amount_cents, d.currency, locale),
      reference: d.reference,
      date: formatLongDateL(dayIn(await schoolZone(d.school_id), d.received_at ?? new Date()), locale),
      locale,
    });
    return true;
  } catch (err) {
    logger.warn({ err: String((err as Error)?.message ?? err) }, "[donations] thank-you email not sent");
    await supabaseAdmin.from("donations").update({ thanked_at: null }).eq("id", d.id);
    return false;
  }
}

/**
 * The school is told and the donor thanked, once each, before Stripe is
 * answered: after the answer it never asks again. A mail server that doesn't
 * answer (minutes) isn't waited for: Stripe gives up sooner, and so does the
 * donor on the page that says thank you. It goes on by itself then.
 */
const TELL_WAIT_MS = 6000;
const tellOfGift = async (d: DonationRow): Promise<void> => {
  await Promise.race([Promise.all([tellSchoolOfDonation(d, "received"), thankDonor(d)]), new Promise((r) => setTimeout(r, TELL_WAIT_MS))]);
};

/**
 * A Checkout Session tagged `type: donation`. The metadata can be written by
 * anyone with a connected Stripe account, so everything is checked against
 * our own row: the school's account, this very session, amount and currency.
 */
export async function handleDonationSession(eventAccount: string | null | undefined, session: Stripe.Checkout.Session): Promise<string> {
  const id = session.metadata?.donationId;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return "ignored: missing donationId";
  // A failed read throws (Stripe asks again); it isn't "no such gift".
  const d = must(await supabaseAdmin.from("donations").select("*").eq("id", id).maybeSingle()) as DonationRow | null;
  if (!d) return "ignored: unknown donation";
  const school = must(await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", d.school_id).maybeSingle());
  const account = (school?.stripe_connect_account_id as string | null) ?? null;
  const why =
    !eventAccount || !account || eventAccount !== account ? "account mismatch"
    : d.stripe_session_id !== session.id ? "another session"
    : session.payment_status !== "paid" ? "not paid"
    : session.amount_total !== d.amount_cents || String(session.currency ?? "").toLowerCase() !== d.currency ? "amount mismatch"
    : null;
  if (why) {
    logger.warn({ donationId: id, sessionId: session.id, reason: why }, "[donations] checkout session ignored");
    return `ignored: ${why}`;
  }
  const pi = (typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id) ?? session.id;
  const { data: updated, error } = await supabaseAdmin
    .from("donations")
    .update({ status: "received", received_at: new Date().toISOString(), stripe_payment_intent_id: pi, updated_at: new Date().toISOString() })
    .eq("id", id)
    // A gift the school had marked "not received" but that was paid after all still counts.
    .in("status", ["pending", "cancelled"])
    .is("stripe_payment_intent_id", null)
    .select()
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!updated) {
    // Received, and the server stopped before anybody was told: Stripe sends it again.
    if (d.stripe_payment_intent_id === pi && d.status === "received" && !d.thanked_at) await tellOfGift(d);
    return "ignored: replay";
  }
  await tellOfGift(updated as DonationRow);
  return "received";
}

/** After the return from Stripe, in case the webhook hasn't arrived: asks Stripe about our own session. */
export async function confirmDonationSession(d: DonationRow): Promise<string> {
  if (d.status !== "pending" || !d.stripe_session_id) return d.status;
  const { data: school } = await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", d.school_id).maybeSingle();
  const account = (school?.stripe_connect_account_id as string | null) ?? null;
  if (!account) return d.status;
  try {
    const session = await getStripe().checkout.sessions.retrieve(d.stripe_session_id, undefined, { stripeAccount: account });
    const out = await handleDonationSession(account, session);
    return out === "received" || out === "ignored: replay" ? "received" : d.status;
  } catch (err) {
    logger.warn({ err: String((err as Error)?.message ?? err) }, "[donations] could not confirm the checkout");
    return d.status;
  }
}

/** A card gift refunded in the school's Stripe dashboard. True when the refund was a donation's. */
export async function applyDonationRefund(account: string | null | undefined, refund: RefundLike): Promise<boolean> {
  const pi = (typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id) ?? null;
  if (!pi || !account) return false;
  const { data, error } = await supabaseAdmin.from("donations").select("*").eq("stripe_payment_intent_id", pi).maybeSingle();
  if (error) {
    if (givingTableMissing(error)) return false;
    throw new Error(error.message);
  }
  const d = data as DonationRow | null;
  if (!d) return false;
  const school = must(await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", d.school_id).maybeSingle());
  if (!school?.stripe_connect_account_id || school.stripe_connect_account_id !== account) return true;
  // The total from Stripe itself: partial refunds, retries and a refund that later fails all end up right.
  const list = await getStripe().refunds.list({ payment_intent: pi, limit: 100 }, { stripeAccount: account });
  const { disputedCents } = await import("./stripeDisputes");
  const total = Math.min(d.amount_cents, (list.data ?? []).filter((r) => r.status === "succeeded").reduce((n, r) => n + r.amount, 0) + (await disputedCents(pi)));
  must(await supabaseAdmin
    .from("donations")
    .update({ refunded_cents: total, status: total >= d.amount_cents ? "refunded" : "received", updated_at: new Date().toISOString() })
    .eq("id", d.id));
  return true;
}

/** Gifts received in a period, for the accounting summary: what stayed, by the day it arrived. */
export async function donationsInRange(schoolId: string, from: string, toExclusive: string, zone: Zone = null): Promise<{ amountCents: number; currency: string; date: string; method: DonationRow["method"] }[]> {
  const { data, error } = await supabaseAdmin
    .from("donations")
    .select("amount_cents, refunded_cents, currency, received_at, method")
    .eq("school_id", schoolId)
    .in("status", ["received", "refunded"])
    .gte("received_at", from)
    .lt("received_at", toExclusive);
  if (error) {
    if (!givingTableMissing(error)) throw new Error(error.message);
    return [];
  }
  return (data ?? [])
    .map((d) => ({ amountCents: Number(d.amount_cents) - Number(d.refunded_cents ?? 0), currency: String(d.currency), date: dayIn(zone, String(d.received_at)), method: d.method as DonationRow["method"] }))
    .filter((d) => d.amountCents > 0);
}
