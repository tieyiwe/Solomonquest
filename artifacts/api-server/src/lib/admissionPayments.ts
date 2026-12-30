import { dayIn, schoolZone, type Zone } from "./schoolDay";
import type Stripe from "stripe";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { again, must } from "./must";
import { getStripe, isStripeConfigured } from "./stripe";
import { closeOpenCheckout, inTurn } from "./checkoutGuard";
import { isFeatureEnabled } from "./featureFlags";
import { fixedSplit, includedFeeProblem, loadRegistrationFees, MIN_FEE_CENTS, resolveRegistrationFee, type RegistrationFeeRow } from "./enrollmentCharges";
import { catchUpStatuses, getSchoolPaymentInfo, hasChargeKind, recordLedgerEntry, type LedgerRow } from "./tuitionLedger";
import { loadProgramPlan } from "./admissionApproval";
import type { PlanRow } from "./programTuition";
import { loadGivingSettings, minPercentFor } from "./givingSettings";
import { loadSponsor, shareOf, sponsorLocale, sponsorName, tuitionWithoutRegistration } from "./sponsorship";
import { alertAdmissions } from "./admissionsAlerts";
import { applicationReference, statusUrlFor } from "./guestApplications";
import { loadZelleSettings, publicZelle } from "./zellePayments";
import { deliver } from "./notifications";
import { linkWithSchool } from "./notificationSchool";
import { sendPaymentConfirmation } from "./paymentConfirmation";
import { DUE, noLetter, noMailColumn, takeLetter } from "./moneyLetters";
import { sendAdmissionPaymentDue, sendAdmissionPaymentReceived, sendAdmissionPaymentReturned } from "./admissionPaymentEmails";
import { formatMoneyL, isLocale, recipientLocale, schoolLocale, t, toLocale, type Locale } from "../i18n";
import { translateError } from "../i18n/errors";
import type { RefundLike } from "./stripeRefunds";

/**
 * PAYMENTS THAT COMPLETE AN ADMISSION (admission-payments.sql)
 * ===========================================================
 * A school may ask an applicant for the registration fee, and a sponsor for
 * the registration fee and/or the smallest tuition share, either with the
 * application or once it has approved it.
 *
 * One row per application (admission_payments), its amount and terms fixed
 * when the person applies:
 *   due      nothing paid yet. "application": blocks approval.
 *            "approval": the school's approval is noted (accepted_at) and the
 *            student is enrolled when the money arrives.
 *   paid     a deposit: the school has the money, nothing is billed with it
 *            yet. applied_at: moved to the student's tuition account, on
 *            enrolment, exactly once. From then on the ledger owns it.
 *   waived   an admin went ahead without it (the fee stays on the bill).
 *   refunding / refund_owed / refunded / kept   after the school declined.
 *
 * Every change of state is a compare-and-set on the row, so a webhook, the
 * return from Stripe and an admin at the same moment act once. Moving the
 * deposit and refunding it both claim the row from the same state: money is
 * never both credited and given back.
 */

export type PayWhen = "billed" | "application" | "approval";
export const PAY_WHENS: PayWhen[] = ["billed", "application", "approval"];

export interface PaymentRules {
  applicantWhen: PayWhen;
  sponsorWhen: PayWhen;
  sponsorRegistration: boolean;
  sponsorTuition: boolean;
  registrationRefundable: boolean;
}

export const DEFAULT_RULES: PaymentRules = { applicantWhen: "billed", sponsorWhen: "billed", sponsorRegistration: true, sponsorTuition: false, registrationRefundable: true };

export interface AdmissionPaymentRow {
  id: string;
  school_id: string;
  application_id: string | null;
  payer_kind: "applicant" | "sponsor";
  payer_name: string;
  payer_email: string | null;
  student_name: string;
  due_when: "application" | "approval";
  registration_cents: number;
  tuition_cents: number;
  tuition_percent: number | null;
  currency: string;
  registration_refundable: boolean;
  terms_accepted_at: string | null;
  status: "due" | "paid" | "waived" | "refunding" | "refund_owed" | "refunded" | "kept";
  accepted_at: string | null;
  accepted_by: string | null;
  accepted_options: Record<string, unknown> | null;
  method: "stripe" | "zelle" | "other" | null;
  reference: string | null;
  stripe_session_id: string | null;
  stripe_payment_intent_id: string | null;
  paid_at: string | null;
  waived_at: string | null;
  waiver_reason: string | null;
  refund_cents: number;
  refunded_cents: number;
  refund_error: string | null;
  refund_reference: string | null;
  refunded_at: string | null;
  applied_at: string | null;
  reminded_at: string | null;
  created_at: string;
  updated_at: string;
  /** Their letters: lib/moneyLetters.ts (absent before receipt-emails.sql). */
  received_mail?: string | null;
  returned_mail?: string | null;
}

export const PAYMENTS_SETUP_ERROR = { code: "admission_payments_unavailable", error: "Admission payments aren't set up on this platform yet." };

/** admission-payments.sql hasn't run. */
export function paymentsTableMissing(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (["42P01", "PGRST205", "42703", "PGRST204"].includes(err.code ?? "")) return true;
  return /admission_payment/.test(err.message ?? "") && /does not exist|schema cache|Could not find/i.test(err.message ?? "");
}

export const totalOf = (p: Pick<AdmissionPaymentRow, "registration_cents" | "tuition_cents">): number => p.registration_cents + p.tuition_cents;
/** The money is in (or was let go): approval may go ahead. */
export const isSettled = (p: AdmissionPaymentRow): boolean => p.status === "paid" || p.status === "waived" || p.status === "kept";
/** The person can pay now. */
export const isPayable = (p: AdmissionPaymentRow, applicationStatus: unknown): boolean =>
  p.status === "due" && applicationStatus !== "rejected" && applicationStatus !== "approved" && (p.due_when === "application" || !!p.accepted_at);
/** They must agree that the registration fee isn't given back before they can pay. */
export const needsTerms = (p: AdmissionPaymentRow): boolean => p.status === "due" && p.registration_cents > 0 && !p.registration_refundable && !p.terms_accepted_at;

// ─── Rules ──────────────────────────────────────────────────────────────────

const ruleOf = (r: Record<string, unknown>): PaymentRules => ({
  applicantWhen: PAY_WHENS.includes(r.applicant_when as PayWhen) ? (r.applicant_when as PayWhen) : "billed",
  sponsorWhen: PAY_WHENS.includes(r.sponsor_when as PayWhen) ? (r.sponsor_when as PayWhen) : "billed",
  sponsorRegistration: r.sponsor_registration !== false,
  sponsorTuition: r.sponsor_tuition === true,
  registrationRefundable: r.registration_refundable !== false,
});

export interface SchoolPaymentRules {
  school: PaymentRules;
  programs: Map<string, PaymentRules>;
  tableMissing: boolean;
}

export async function loadPaymentRules(schoolId: string): Promise<SchoolPaymentRules> {
  const { data, error } = await supabaseAdmin.from("admission_payment_settings").select("*").eq("school_id", schoolId);
  if (error) {
    if (paymentsTableMissing(error)) return { school: DEFAULT_RULES, programs: new Map(), tableMissing: true };
    throw new Error(error.message);
  }
  const rows = (data ?? []) as Record<string, unknown>[];
  const own = rows.find((r) => !r.program_id);
  return {
    school: own ? ruleOf(own) : DEFAULT_RULES,
    programs: new Map(rows.filter((r) => r.program_id).map((r) => [r.program_id as string, ruleOf(r)])),
    tableMissing: false,
  };
}

export const rulesFor = (r: SchoolPaymentRules, programId: string | null | undefined): PaymentRules => (programId ? r.programs.get(programId) : undefined) ?? r.school;

export interface PaymentQuote {
  when: "application" | "approval";
  registrationCents: number;
  tuitionCents: number;
  tuitionPercent: number | null;
  currency: string;
  registrationRefundable: boolean;
}

/** What one person would owe under these rules, or null when nothing. The same maths as the bill at approval. */
export function quotePayment(input: {
  rules: PaymentRules;
  payer: "applicant" | "sponsor";
  plan: PlanRow | null;
  fees: RegistrationFeeRow[] | null;
  programId: string | null;
  minPercent: number;
  /** Already registered at this school: the fee is charged once. */
  registered?: boolean;
}): PaymentQuote | null {
  const { rules, payer, plan, fees, programId } = input;
  const when = payer === "sponsor" ? rules.sponsorWhen : rules.applicantWhen;
  if (when === "billed") return null;

  const fee = resolveRegistrationFee(fees ?? [], { programId });
  let registrationCents = (payer === "applicant" || rules.sponsorRegistration) && !input.registered ? fee.amountCents : 0;
  // Part of a price it no longer fits in: it isn't billed on its own (ensureRegistrationCharge).
  if (registrationCents && plan?.registration_included && plan.amount_cents > 0 && includedFeeProblem({ amountCents: plan.amount_cents, currency: plan.currency || "usd", installments: fixedSplit(plan, true) }, fee)) registrationCents = 0;

  let tuitionCents = 0;
  let currency = fee.currency;
  if (payer === "sponsor" && rules.sponsorTuition && plan && plan.amount_cents > 0 && programId) {
    const tuition = tuitionWithoutRegistration(plan, fees, programId);
    // One payment has one currency: with two, the fee is asked for and the tuition stays on the bill.
    if (!registrationCents || tuition.currency === fee.currency) {
      tuitionCents = shareOf(tuition.amountCents, input.minPercent);
      currency = tuition.currency;
    }
  }
  if (registrationCents + tuitionCents < MIN_FEE_CENTS) return null;
  return {
    when,
    registrationCents,
    tuitionCents,
    tuitionPercent: tuitionCents ? input.minPercent : null,
    currency,
    // Once approved, paying enrols the student: there is nothing left to decline.
    registrationRefundable: when === "approval" || !registrationCents ? true : rules.registrationRefundable,
  };
}

/** Everything needed to quote for a school's programs. */
export async function loadQuoteBasis(schoolId: string) {
  const [rules, giving, fees, tuitionOn, kinds] = await Promise.all([
    loadPaymentRules(schoolId),
    loadGivingSettings(schoolId),
    loadRegistrationFees(schoolId),
    isFeatureEnabled(schoolId, "tuition"),
    hasChargeKind(),
  ]);
  const quote = (payer: "applicant" | "sponsor", programId: string | null, plan: PlanRow | null, registered = false): PaymentQuote | null =>
    // Without tuition, nothing would be billed at approval either.
    !tuitionOn || !kinds || !fees ? null : quotePayment({ rules: rulesFor(rules, programId), payer, plan, fees, programId, minPercent: minPercentFor(giving, programId), registered });
  return { rules, giving, fees, tuitionOn, quote };
}

async function registeredHere(schoolId: string, studentId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.from("tuition_payments").select("id").eq("school_id", schoolId).eq("student_id", studentId).eq("charge_kind", "registration").limit(1);
  // A lookup that failed is not "never registered": the quote would add the
  // registration fee a second time. Only a database without the column
  // (registration-fees.sql not run) has no registrations to find.
  if (error && error.code !== "42703" && error.code !== "PGRST204") throw new Error(error.message);
  return !error && !!data?.length;
}

/** The payment a new application owes (not stored yet). Throws when it can't be worked out. */
export async function quoteForApplication(input: { schoolId: string; programId: string | null; payer: "applicant" | "sponsor"; studentId?: string | null }): Promise<PaymentQuote | null> {
  const rules = await loadPaymentRules(input.schoolId);
  const own = rulesFor(rules, input.programId);
  if ((input.payer === "sponsor" ? own.sponsorWhen : own.applicantWhen) === "billed") return null;
  const [basis, plan, registered] = await Promise.all([
    loadQuoteBasis(input.schoolId),
    input.programId ? loadProgramPlan(input.schoolId, input.programId) : null,
    input.studentId ? registeredHere(input.schoolId, input.studentId) : false,
  ]);
  return basis.quote(input.payer, input.programId, plan, registered);
}

export function paymentRowFor(q: PaymentQuote, who: { schoolId: string; applicationId: string; payer: "applicant" | "sponsor"; payerName: string; payerEmail: string | null; studentName: string }): Record<string, unknown> {
  return {
    school_id: who.schoolId,
    application_id: who.applicationId,
    payer_kind: who.payer,
    payer_name: who.payerName,
    payer_email: who.payerEmail,
    student_name: who.studentName,
    due_when: q.when,
    registration_cents: q.registrationCents,
    tuition_cents: q.tuitionCents,
    tuition_percent: q.tuitionPercent,
    currency: q.currency,
    registration_refundable: q.registrationRefundable,
  };
}

// ─── Reading ────────────────────────────────────────────────────────────────

/** The payment of one application, or null. Throws when the lookup fails (never "nothing is owed"). */
export async function loadAdmissionPayment(applicationId: string): Promise<AdmissionPaymentRow | null> {
  const { data, error } = await supabaseAdmin.from("admission_payments").select("*").eq("application_id", applicationId).maybeSingle();
  if (error) {
    if (paymentsTableMissing(error)) return null;
    throw new Error(error.message);
  }
  return (data as AdmissionPaymentRow | null) ?? null;
}

export async function admissionPaymentsBySchool(schoolId: string): Promise<Map<string, AdmissionPaymentRow>> {
  const { data, error } = await supabaseAdmin.from("admission_payments").select("*").eq("school_id", schoolId).not("application_id", "is", null);
  if (error) {
    if (!paymentsTableMissing(error)) logger.error({ err: error.message }, "[admission-payments] list not loaded");
    return new Map();
  }
  return new Map(((data ?? []) as AdmissionPaymentRow[]).map((p) => [p.application_id as string, p]));
}

/** What the person who pays sees. */
export function publicPayment(p: AdmissionPaymentRow, applicationStatus: unknown) {
  return {
    payer: p.payer_kind,
    when: p.due_when,
    registrationCents: p.registration_cents,
    tuitionCents: p.tuition_cents,
    tuitionPercent: p.tuition_percent,
    amountCents: totalOf(p),
    currency: p.currency,
    registrationRefundable: p.registration_refundable,
    needsTerms: needsTerms(p),
    status: p.status,
    accepted: !!p.accepted_at,
    payable: isPayable(p, applicationStatus),
    paidAt: p.paid_at,
    refundCents: p.refund_cents,
    refundedCents: p.refunded_cents,
  };
}

/** How a school can be paid in this currency: card, its Zelle (USD), its own instructions. */
export async function waysToPay(schoolId: string, currency: string) {
  const [info, zelleSettings] = await Promise.all([getSchoolPaymentInfo(schoolId), loadZelleSettings(schoolId).catch(() => null)]);
  return {
    card: info.onlinePayments,
    zelle: zelleSettings && currency === "usd" ? publicZelle(zelleSettings) : null,
    instructions: info.paymentInstructions ?? null,
  };
}

/** The ways to pay THIS payment. Where to send money is only shown once the terms are accepted. */
export async function paymentWays(p: AdmissionPaymentRow) {
  const ways = await waysToPay(p.school_id, p.currency);
  return { ...ways, ...(needsTerms(p) ? { zelle: null, instructions: null } : {}), reference: applicationReference(p.application_id as string) };
}

/** What the school's admins see. */
export function adminPayment(p: AdmissionPaymentRow, applicationStatus: unknown) {
  return {
    ...publicPayment(p, applicationStatus),
    id: p.id,
    payerName: p.payer_name,
    payerEmail: p.payer_email,
    studentName: p.student_name,
    applicationId: p.application_id,
    termsAcceptedAt: p.terms_accepted_at,
    acceptedAt: p.accepted_at,
    method: p.method,
    reference: p.reference,
    waivedAt: p.waived_at,
    waiverReason: p.waiver_reason,
    refundError: p.refund_error,
    refundReference: p.refund_reference,
    refundedAt: p.refunded_at,
    applied: !!p.applied_at,
    remindedAt: p.reminded_at,
  };
}

// ─── Changing (compare-and-set) ─────────────────────────────────────────────

const stamp = () => new Date().toISOString();

/** Updates the row only while it is in one of `from`; null when it had moved on. */
async function move(id: string, from: AdmissionPaymentRow["status"][], values: Record<string, unknown>, opts: { unapplied?: boolean } = {}): Promise<AdmissionPaymentRow | null> {
  const write = (v: Record<string, unknown>) => {
    let q = supabaseAdmin.from("admission_payments").update({ ...v, updated_at: stamp() }).eq("id", id).in("status", from);
    if (opts.unapplied) q = q.is("applied_at", null);
    return q.select().maybeSingle();
  };
  let { data, error } = await write(values);
  if (noMailColumn(error)) ({ data, error } = await write(Object.fromEntries(Object.entries(values).filter(([k]) => !k.endsWith("_mail")))));
  if (error) throw new Error(error.message);
  return (data as AdmissionPaymentRow | null) ?? null;
}

export async function schoolAccount(schoolId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin.from("schools").select("stripe_connect_account_id").eq("id", schoolId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data?.stripe_connect_account_id as string | null | undefined) ?? null;
}

async function closeCheckoutOf(p: AdmissionPaymentRow): Promise<void> {
  if (!p.stripe_session_id || !isStripeConfigured()) return;
  await closeOpenCheckout(p.stripe_session_id, await schoolAccount(p.school_id).catch(() => null));
}

export async function acceptTerms(p: AdmissionPaymentRow): Promise<AdmissionPaymentRow> {
  if (!needsTerms(p)) return p;
  return (await move(p.id, ["due"], { terms_accepted_at: stamp() })) ?? p;
}

/** The school approved: note it, and ask for the money. Null when the payment had moved on. */
export async function acceptPendingPayment(p: AdmissionPaymentRow, actorId: string | null, options: Record<string, unknown>): Promise<AdmissionPaymentRow | null> {
  if (p.accepted_at) return p;
  const { data, error } = await supabaseAdmin
    .from("admission_payments")
    .update({ accepted_at: stamp(), accepted_by: actorId, accepted_options: options, updated_at: stamp() })
    .eq("id", p.id)
    .eq("status", "due")
    .is("accepted_at", null)
    .select()
    .maybeSingle();
  if (error) throw new Error(error.message);
  const accepted = (data as AdmissionPaymentRow | null) ?? null;
  if (accepted) await askForPayment(accepted);
  return accepted;
}

/** The school took its approval back before anything was paid. */
export async function withdrawAcceptance(p: AdmissionPaymentRow): Promise<void> {
  if (!p.accepted_at || p.status !== "due") return;
  await closeCheckoutOf(p);
  await move(p.id, ["due"], { accepted_at: null, accepted_by: null, accepted_options: null });
}

/** Goes ahead without the payment. The registration fee and tuition are still billed at enrolment. */
export async function waivePayment(p: AdmissionPaymentRow, actorId: string | null, reason: string | null): Promise<AdmissionPaymentRow | null> {
  const waived = await move(p.id, ["due", "refunded"], { status: "waived", waived_at: stamp(), waived_by: actorId, waiver_reason: reason });
  if (waived) await closeCheckoutOf(p);
  return waived;
}

/**
 * The registration fee is charged once per person and school. Someone with
 * two applications open was asked for it on each (only a person already
 * registered when they applied was let off), so the second one stayed blocked,
 * or was paid twice. Called when the person is billed the fee: their other
 * open applications here that only waited for that fee go ahead without it.
 * A sponsor's payment is left as it is (it was agreed with the sponsor).
 */
export async function releaseRegistrationDeposits(schoolId: string, studentId: string): Promise<void> {
  const me = await again(async () => must(await supabaseAdmin.from("profiles").select("email").eq("id", studentId).maybeSingle()));
  const email = String(me?.email ?? "").trim().toLowerCase();
  const open = () => supabaseAdmin.from("student_applications").select("*").eq("school_id", schoolId).not("status", "in", "(approved,rejected)");
  const [own, guest] = await Promise.all([
    open().eq("applicant_id", studentId),
    // Applied without an account, with the address that is now theirs.
    email ? open().is("applicant_id", null).eq("applicant_email", email) : Promise.resolve({ data: [], error: null }),
  ]);
  if (own.error || guest.error) {
    if (paymentsTableMissing(own.error ?? guest.error)) return;
    throw new Error((own.error ?? guest.error)!.message);
  }
  for (const app of [...(own.data ?? []), ...(guest.data ?? [])] as Record<string, unknown>[]) {
    if (app.sponsored === true) continue;
    const p = await loadAdmissionPayment(app.id as string);
    if (!p || p.status !== "due" || p.payer_kind !== "applicant" || p.registration_cents <= 0 || p.tuition_cents > 0) continue;
    const waived = await move(p.id, ["due"], { status: "waived", waived_at: stamp(), waiver_reason: "Already registered at this school" });
    if (!waived) continue;
    await closeCheckoutOf(p);
    logger.info({ applicationId: app.id, paymentId: p.id }, "[admission-payments] registration fee no longer asked: the person is registered");
    // Approved and only waiting for this payment: enrolled now.
    if (p.accepted_at) {
      const { finishAcceptedApplication } = await import("../routes/applications");
      const done = await finishAcceptedApplication(app, waived);
      if (!done.ok) logger.warn({ applicationId: app.id, code: done.code }, "[admission-payments] released, but the student could not be enrolled");
    }
  }
}

/** Puts back a waiver whose approval didn't go through. */
export async function undoWaiver(before: AdmissionPaymentRow): Promise<void> {
  await move(before.id, ["waived"], { status: before.status, waived_at: null, waived_by: null, waiver_reason: null });
}

/** Records the money, once. Null when it wasn't due any more. */
export async function markPaymentReceived(
  p: AdmissionPaymentRow,
  opts: { method: "stripe" | "zelle" | "other"; reference?: string | null; sessionId?: string | null; paymentIntentId?: string | null; actorId?: string | null }
): Promise<AdmissionPaymentRow | null> {
  // A card payment that was already under way when an admin waived it is still the school's money.
  const paid = await move(p.id, opts.method === "stripe" ? ["due", "waived"] : ["due"], {
    status: "paid",
    paid_at: stamp(),
    received_mail: DUE,
    method: opts.method,
    reference: opts.reference ?? null,
    received_by: opts.actorId ?? null,
    ...(opts.sessionId ? { stripe_session_id: opts.sessionId } : {}),
    ...(opts.paymentIntentId ? { stripe_payment_intent_id: opts.paymentIntentId } : {}),
  });
  if (paid && opts.method !== "stripe") await closeCheckoutOf(p);
  return paid;
}

const SCHOOL_NOT_OPEN = "The school is suspended or archived at the moment.";

export type AfterPaid = "enrolled" | "waiting_review" | "declined" | "blocked" | "credited" | "nothing";

/**
 * What a payment sets off. Safe to run again (a webhook Stripe retries, the
 * return from Stripe, an admin): each step claims its own work.
 */
export function afterPaymentReceived(paymentId: string, opts: { first?: boolean; byAdmin?: boolean } = {}): Promise<AfterPaid> {
  return inTurn(`admission-paid:${paymentId}`, async () => {
    const p = must(await supabaseAdmin.from("admission_payments").select("*").eq("id", paymentId).maybeSingle()) as AdmissionPaymentRow | null;
    if (!p || p.status !== "paid" || !p.application_id) return "nothing";
    const { data: app, error } = await supabaseAdmin.from("student_applications").select("*").eq("id", p.application_id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!app) return "nothing";

    // Declined while they were paying: all of it goes back, whatever the terms.
    if (app.status === "rejected") {
      await returnPayment(p, { late: true });
      return "declined";
    }
    if (app.status === "approved") {
      const credited = await creditAdmissionPayment(app as Record<string, unknown>);
      // Stripe is told "not yet" and sends the event again.
      if (!credited && !opts.byAdmin) throw new Error("the deposit is not on the tuition account yet");
      if (p.received_mail === DUE) await emailReceived(p, true);
      return "credited";
    }
    if (p.accepted_at) {
      const { finishAcceptedApplication } = await import("../routes/applications");
      // Paid on a page opened before the school was suspended or archived: the
      // money is kept, nobody is enrolled in (or welcomed to) a closed school.
      const school = must(await supabaseAdmin.from("schools").select("is_active, deleted_at").eq("id", p.school_id).maybeSingle());
      const done = !school || school.is_active === false || school.deleted_at
        ? { ok: false as const, code: "school_closed", error: SCHOOL_NOT_OPEN, again: false }
        : await finishAcceptedApplication(app as Record<string, unknown>, p);
      if (done.ok) {
        // A try before this one may have stopped before the letter.
        if (opts.first || p.received_mail === DUE) await emailReceived(p, true);
        return "enrolled";
      }
      logger.error({ applicationId: app.id, code: done.code }, "[admission-payments] paid, but the student could not be enrolled");
      await alertAdmissions({
        schoolId: p.school_id,
        applicationId: app.id as string,
        type: "admission_payment_stuck",
        titleKey: "notifications.admission_payment_stuck.title",
        bodyKey: "notifications.admission_payment_stuck.body",
        params: (l) => ({ name: p.student_name, amount: formatMoneyL(totalOf(p), p.currency, l), reason: translateError(done.error, l) ?? done.error }),
        category: "tuition",
        transactional: true,
        // Once, however often Stripe tries again.
        ...(done.again ? { dedupeKey: `admissions:admission_payment_stuck:${p.id}` } : {}),
      });
      if (done.again && !opts.byAdmin) throw new Error("paid, but the student could not be enrolled yet");
      if (opts.first || p.received_mail === DUE) await emailReceived(p, false);
      return "blocked";
    }
    if (!opts.first && p.received_mail === DUE) await emailReceived(p, false);
    if (opts.first) {
      await emailReceived(p, false);
      if (!opts.byAdmin) {
        await alertAdmissions({
          schoolId: p.school_id,
          applicationId: app.id as string,
          type: "admission_payment_received",
          titleKey: "notifications.admission_payment_received.title",
          bodyKey: "notifications.admission_payment_received.body",
          params: (l) => ({ name: p.student_name, payer: p.payer_name, amount: formatMoneyL(totalOf(p), p.currency, l) }),
        });
      }
    }
    return "waiting_review";
  });
}

// ─── Stripe ─────────────────────────────────────────────────────────────────

const intentOf = (s: { payment_intent?: string | { id: string } | null }): string | null => (typeof s.payment_intent === "string" ? s.payment_intent : s.payment_intent?.id) ?? null;

/** A checkout tagged `type: admission_payment`, from the webhook or the return from Stripe. Checked against our own row only. */
export async function onAdmissionPaymentSession(eventAccount: string | null | undefined, session: Stripe.Checkout.Session): Promise<string> {
  const id = session.metadata?.admissionPaymentId;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return "ignored: no payment id";
  const { data, error } = await supabaseAdmin.from("admission_payments").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  const p = data as AdmissionPaymentRow | null;
  if (!p) return "ignored: unknown payment";
  const account = await schoolAccount(p.school_id);
  if (!eventAccount || !account || account !== eventAccount) return "ignored: account mismatch";
  if (session.payment_status !== "paid") return "ignored: not paid";
  if (session.amount_total !== totalOf(p) || String(session.currency ?? "").toLowerCase() !== p.currency) {
    logger.warn({ paymentId: p.id, sessionId: session.id }, "[admission-payments] amount or currency mismatch");
    return "ignored: amount mismatch";
  }
  const pi = intentOf(session);
  if (!pi) return "ignored: no payment intent";
  if (p.stripe_payment_intent_id === pi) {
    // The same payment again: finish anything a crash left undone.
    await afterPaymentReceived(p.id);
    return "ignored: replay";
  }
  const paid = await markPaymentReceived(p, { method: "stripe", sessionId: session.id, paymentIntentId: pi });
  if (paid) {
    await afterPaymentReceived(p.id, { first: true });
    return "paid";
  }
  const now = must(await supabaseAdmin.from("admission_payments").select("stripe_payment_intent_id").eq("id", p.id).maybeSingle());
  if (now?.stripe_payment_intent_id === pi) return "ignored: replay";
  // Real money for something already paid another way: the school gives it back.
  await alertAdmissions({
    schoolId: p.school_id,
    applicationId: p.application_id,
    type: "admission_payment_twice",
    titleKey: "notifications.admission_payment_twice.title",
    bodyKey: "notifications.admission_payment_twice.body",
    params: (l) => ({ name: p.student_name, amount: formatMoneyL(totalOf(p), p.currency, l), reference: pi }),
    category: "tuition",
    transactional: true,
    dedupeKey: `admissions:admission_payment_twice:${pi}`,
  });
  return "ignored: second payment, admins told to refund";
}

/** Back from Stripe before the webhook: ask Stripe, then the same checks. */
export async function confirmAdmissionCheckout(p: AdmissionPaymentRow): Promise<void> {
  if (!p.stripe_session_id || !isStripeConfigured()) return;
  if (p.status !== "due" && !(p.status === "paid" && !p.applied_at && p.accepted_at)) return;
  try {
    const account = await schoolAccount(p.school_id);
    if (!account) return;
    await onAdmissionPaymentSession(account, await getStripe().checkout.sessions.retrieve(p.stripe_session_id, undefined, { stripeAccount: account }));
  } catch (err) {
    logger.warn({ err: String((err as Error)?.message ?? err) }, "[admission-payments] could not confirm the checkout");
  }
}

// ─── Onto the student's tuition account ─────────────────────────────────────

/**
 * Moves a deposit to the student's tuition account when they are enrolled:
 * one payment, dated the day the money came, against the registration fee
 * first and then the tuition. Never throws; safe to run again. False when it
 * is paid and is not (or not known to be) on the account yet.
 */
export async function creditAdmissionPayment(app: Record<string, unknown>): Promise<boolean> {
  const studentId = app.applicant_id as string | null;
  let claimed: AdmissionPaymentRow | null = null;
  try {
    const p = await loadAdmissionPayment(app.id as string);
    if (!p || !studentId || (p.status !== "paid" && p.status !== "kept")) return true;
    // By card, refunds made since are recorded as refunds of this payment (below).
    const byCard = p.method === "stripe" && !!p.stripe_payment_intent_id;
    const amount = byCard ? totalOf(p) : totalOf(p) - p.refunded_cents;
    // The day at the school. Asked before anything is marked as moved.
    const paidOn = p.paid_at ? dayIn(await schoolZone(p.school_id), p.paid_at) : null;
    if (p.applied_at) {
      // Marked as moved: by card, is it really there? (The database stopped
      // answering between the mark and the entry, and the undo failed too, or
      // the server was stopped there.) Money in hand has no reference of its
      // own: any payment noted for them since counts, and so does a voided one.
      if (!byCard) {
        if (Date.now() - Date.parse(p.applied_at) < 2 * 60_000) return true;
        const since = must(await supabaseAdmin.from("tuition_ledger_entries").select("id").eq("school_id", p.school_id).eq("student_id", studentId).eq("kind", "payment").gte("recorded_at", p.applied_at).limit(1));
        if (since?.length) return true;
      } else {
        const there = must(await supabaseAdmin.from("tuition_ledger_entries").select("*").eq("source", "stripe").eq("reference", p.stripe_payment_intent_id as string).limit(1));
        if (there?.length) {
          await catchUpStatuses(there[0] as LedgerRow);
          return true;
        }
      }
      claimed = p;
    } else {
      claimed = await move(p.id, ["paid", "kept"], { applied_at: stamp(), status: "paid" }, { unapplied: true });
    }
    if (!claimed || amount <= 0) return true;
    let target: string | null = (app.tuition_payment_id as string | null) ?? null;
    if (p.registration_cents > 0) {
      const reg = must(await supabaseAdmin.from("tuition_payments").select("id").eq("school_id", p.school_id).eq("student_id", studentId).eq("charge_kind", "registration").limit(1));
      if (reg?.[0]) target = reg[0].id as string;
    }
    const entry = await recordLedgerEntry({
      schoolId: p.school_id,
      studentId,
      kind: "payment",
      amountCents: amount,
      currency: p.currency,
      paymentId: target,
      method: byCard ? "online" : p.method === "zelle" ? "zelle" : "other",
      reference: byCard ? p.stripe_payment_intent_id : p.reference,
      note: p.payer_kind === "sponsor" ? `Paid by the sponsor, ${p.payer_name}` : "Paid to complete the admission",
      paidOn,
      source: byCard ? "stripe" : "manual",
      receipt: p.payer_kind === "applicant",
    });
    // A sponsor gets their own receipt; the student hears of it in their letter.
    if (p.payer_kind === "applicant") void sendPaymentConfirmation(entry);
    // Always asked, not only when a refund was already known: one Stripe
    // reported between the claim above and the entry just written found
    // neither a deposit to take it off nor a payment to refund, and was lost.
    if (byCard) {
      const { applyStripeRefund } = await import("./stripeRefunds");
      const account = await schoolAccount(p.school_id);
      const list = await getStripe().refunds.list({ payment_intent: p.stripe_payment_intent_id as string, limit: 100 }, { stripeAccount: account as string });
      for (const r of list.data ?? []) await applyStripeRefund(account, r as unknown as RefundLike);
      const { carryDisputesToLedger } = await import("./stripeDisputes");
      await carryDisputesToLedger(entry);
    }
    return true;
  } catch (err) {
    logger.error({ err: String((err as Error)?.message ?? err), applicationId: app.id }, "[admission-payments] the deposit could not be moved to the tuition account");
    if (!claimed) return false;
    // Recorded after all? Then it stays claimed; else (or not known: a card
    // payment is only ever recorded once) it can be tried again.
    if (claimed.method === "stripe") {
      const { data: seen } = await supabaseAdmin.from("tuition_ledger_entries").select("id").eq("source", "stripe").eq("reference", claimed.stripe_payment_intent_id as string).maybeSingle();
      if (seen) return false;
    }
    await supabaseAdmin.from("admission_payments").update({ applied_at: null, updated_at: stamp() }).eq("id", claimed.id);
    await alertAdmissions({
      schoolId: claimed.school_id,
      applicationId: claimed.application_id,
      type: "admission_payment_not_credited",
      titleKey: "notifications.admission_payment_not_credited.title",
      bodyKey: "notifications.admission_payment_not_credited.body",
      params: (l) => ({ name: claimed!.student_name, amount: formatMoneyL(totalOf(claimed!), claimed!.currency, l) }),
      category: "tuition",
      transactional: true,
      // Once, however often Stripe tries again.
      dedupeKey: `admissions:admission_payment_not_credited:${claimed.id}`,
    });
    return false;
  }
}

// ─── Giving money back ──────────────────────────────────────────────────────

/** The part the school may keep when it declines: a registration fee the payer agreed isn't refundable. */
export const keptOnDecline = (p: AdmissionPaymentRow): number => (!p.registration_refundable && p.terms_accepted_at ? p.registration_cents : 0);

/**
 * The school declined: nothing more can be paid, and what was paid goes back
 * (except a registration fee the payer accepted as non-refundable). By card
 * at once; other ways become "refund owed" until an admin says it was sent.
 */
export async function onApplicationDeclined(applicationId: string): Promise<AdmissionPaymentRow | null> {
  try {
    const p = await loadAdmissionPayment(applicationId);
    if (!p) return null;
    if (p.status === "due") {
      await closeCheckoutOf(p);
      if (p.accepted_at) await move(p.id, ["due"], { accepted_at: null, accepted_by: null, accepted_options: null });
      return loadAdmissionPayment(applicationId);
    }
    if (p.status === "paid" && !p.applied_at) return await returnPayment(p);
    return p;
  } catch (err) {
    logger.error({ err: String((err as Error)?.message ?? err), applicationId }, "[admission-payments] the refund after a decline could not be started");
    await alertAdmissions({
      schoolId: ((await supabaseAdmin.from("student_applications").select("school_id").eq("id", applicationId).maybeSingle()).data?.school_id as string) ?? "",
      applicationId,
      type: "admission_refund_check",
      titleKey: "notifications.admission_refund_check.title",
      bodyKey: "notifications.admission_refund_check.body",
      params: () => ({}),
      category: "tuition",
      transactional: true,
    });
    return null;
  }
}

async function returnPayment(p: AdmissionPaymentRow, opts: { late?: boolean } = {}): Promise<AdmissionPaymentRow | null> {
  const keep = opts.late ? 0 : keptOnDecline(p);
  const target = Math.max(p.refunded_cents, totalOf(p) - keep);
  const back = target - p.refunded_cents;
  if (back <= 0) {
    const kept = await move(p.id, ["paid"], { status: "kept", refund_cents: target, returned_mail: DUE }, { unapplied: true });
    if (kept) await emailReturned(kept);
    return kept;
  }
  const byCard = p.method === "stripe" && !!p.stripe_payment_intent_id;
  const claimed = await move(p.id, ["paid"], { status: byCard ? "refunding" : "refund_owed", refund_cents: target, refund_error: null, returned_mail: DUE }, { unapplied: true });
  if (!claimed) return null;
  if (byCard) {
    const after = await sendCardRefund(claimed);
    await emailReturned(after);
    return after;
  }
  await emailReturned(claimed);
  await tellRefundOwed(claimed);
  return claimed;
}

/** Asks Stripe to give back what is still owed. `p` is this caller's claim (status refunding). */
async function sendCardRefund(p: AdmissionPaymentRow): Promise<AdmissionPaymentRow> {
  try {
    const account = await schoolAccount(p.school_id);
    if (!account) throw new Error("The school's Stripe account is no longer connected");
    const list = await getStripe().refunds.list({ payment_intent: p.stripe_payment_intent_id as string, limit: 100 }, { stripeAccount: account });
    // Already given back or on its way (made in Stripe, or by a try that lost its answer).
    const sent = (list.data ?? []).filter((r) => r.status !== "failed" && r.status !== "canceled").reduce((n, r) => n + r.amount, 0);
    // What the bank already took back in a dispute has left the school too.
    const { disputedCents } = await import("./stripeDisputes");
    const amount = p.refund_cents - sent - (await disputedCents(p.stripe_payment_intent_id as string));
    if (amount > 0) {
      await getStripe().refunds.create(
        { payment_intent: p.stripe_payment_intent_id as string, amount, reason: "requested_by_customer", metadata: { type: "admission_payment", admissionPaymentId: p.id } },
        // One refund per claim, however often the call is repeated.
        { stripeAccount: account, idempotencyKey: `admission-refund:${p.id}:${p.updated_at}` }
      );
    }
    return await syncCardRefund(p, account);
  } catch (err) {
    const message = String((err as Error)?.message ?? err).slice(0, 300);
    logger.error({ err: message, paymentId: p.id }, "[admission-payments] card refund failed");
    const owed = await move(p.id, ["refunding"], { status: "refund_owed", refund_error: message });
    if (owed) await tellRefundOwed(owed);
    return owed ?? p;
  }
}

/** Sets the row to what Stripe says was given back. */
async function syncCardRefund(p: AdmissionPaymentRow, account: string): Promise<AdmissionPaymentRow> {
  const list = await getStripe().refunds.list({ payment_intent: p.stripe_payment_intent_id as string, limit: 100 }, { stripeAccount: account });
  const all = list.data ?? [];
  const total = totalOf(p);
  // Given back by the school, or taken back by the payer's bank in a dispute.
  const { disputedCents } = await import("./stripeDisputes");
  const done = Math.min(total, all.filter((r) => r.status === "succeeded").reduce((n, r) => n + r.amount, 0) + (await disputedCents(p.stripe_payment_intent_id as string)));
  const pending = all.some((r) => r.status === "pending" || r.status === "requires_action");
  let status: AdmissionPaymentRow["status"] = p.status;
  if (done >= total) status = "refunded";
  else if (p.status === "refunding" || p.status === "refund_owed" || p.status === "kept" || p.status === "refunded") {
    if (p.refund_cents > 0 && done >= p.refund_cents) status = "kept";
    else if (pending) status = "refunding";
    else status = p.refund_cents > 0 ? "refund_owed" : "paid";
  }
  const failed = status === "refund_owed" ? (all.find((r) => r.status === "failed") as { failure_reason?: string } | undefined) : undefined;
  const saved = await move(p.id, ["paid", "refunding", "refund_owed", "refunded", "kept"], {
    status,
    refunded_cents: done,
    refund_error: failed ? `Stripe refund failed${failed.failure_reason ? ` (${failed.failure_reason})` : ""}` : status === "refund_owed" ? p.refund_error : null,
    ...(done > p.refunded_cents ? { refunded_at: stamp() } : {}),
  }, { unapplied: true });
  if (saved && status === "refund_owed" && p.status !== "refund_owed") await tellRefundOwed(saved);
  return saved ?? p;
}

/** A refund Stripe reports for a deposit that isn't on a tuition account. True when it was one of ours. */
export async function applyAdmissionPaymentRefund(account: string | null | undefined, refund: RefundLike): Promise<boolean> {
  const pi = intentOf(refund);
  if (!pi || !account) return false;
  const { data, error } = await supabaseAdmin.from("admission_payments").select("*").eq("stripe_payment_intent_id", pi).maybeSingle();
  if (error) {
    if (paymentsTableMissing(error)) return false;
    throw new Error(error.message);
  }
  const p = data as AdmissionPaymentRow | null;
  if (!p) return false;
  if (p.applied_at || (await schoolAccount(p.school_id)) !== account) return true;
  await syncCardRefund(p, account);
  return true;
}

/** A deposit's dispute was opened, lost or won (lib/stripeDisputes.ts): the row follows. */
export async function onDepositDispute(account: string, paymentIntentId: string, taken: boolean): Promise<void> {
  const { data, error } = await supabaseAdmin.from("admission_payments").select("*").eq("stripe_payment_intent_id", paymentIntentId).maybeSingle();
  if (error) throw new Error(error.message);
  let p = data as AdmissionPaymentRow | null;
  if (!p || p.applied_at) return;
  // The school let them go ahead without it during the dispute, and then won:
  // the money is there after all, so it counts as the payment it is.
  if (p.status === "waived" && !taken) p = (await move(p.id, ["waived"], { status: "paid", waived_at: null, waived_by: null, waiver_reason: null }, { unapplied: true })) ?? p;
  const after = await syncCardRefund(p, account);
  if (after.status !== "paid" || !after.application_id) return;
  const app = must(await supabaseAdmin.from("student_applications").select("*").eq("id", after.application_id).maybeSingle());
  if (app?.status === "approved") await creditAdmissionPayment(app as Record<string, unknown>);
}

/** A deposit whose application is gone (the account was deleted): all of it is owed back. */
export async function owedWithoutApplication(p: AdmissionPaymentRow): Promise<AdmissionPaymentRow> {
  if (p.status !== "paid" || p.application_id || p.applied_at) return p;
  return (await move(p.id, ["paid"], { status: "refund_owed", refund_cents: totalOf(p) }, { unapplied: true })) ?? p;
}

/** No answer from Stripe takes this long: the server stopped between the claim and the answer. */
const REFUND_STUCK_MS = 5 * 60_000;

/**
 * A card refund left "on its way" (the server or the database stopped before
 * Stripe's answer was written): set to what Stripe says now, so one that was
 * never sent becomes "owed", the admins are told and can try again. Nothing
 * else moved it, and the payer was promised money that never left. The row
 * itself when it isn't stuck, or when Stripe can't say.
 */
export async function unstickCardRefund(p: AdmissionPaymentRow): Promise<AdmissionPaymentRow> {
  if (p.status !== "refunding" || !p.stripe_payment_intent_id || !(Date.now() - Date.parse(p.updated_at) > REFUND_STUCK_MS)) return p;
  try {
    const account = await schoolAccount(p.school_id);
    return account ? await syncCardRefund(p, account) : (await move(p.id, ["refunding"], { status: "refund_owed" }, { unapplied: true })) ?? p;
  } catch (err) {
    logger.warn({ err: String((err as Error)?.message ?? err), paymentId: p.id }, "[admission-payments] a refund under way could not be checked");
    return p;
  }
}

/**
 * The hourly job: an application declined just before the server stopped. It
 * said "declined", so nobody declined it again, and the deposit stayed where
 * it was: "paid" on no list anybody reads, or "on its way" without Stripe ever
 * having been asked. Three days, like the other repairs; older ones an admin sees.
 */
export async function finishCutRefunds(now = Date.now()): Promise<number> {
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const [kept, sending] = await Promise.all([
    supabaseAdmin.from("admission_payments").select("*, student_applications!inner(status, updated_at)").is("applied_at", null).eq("status", "paid")
      // One that came in just now is still being dealt with (Stripe's own message).
      .lte("updated_at", ago(10 * 60_000))
      .eq("student_applications.status", "rejected").gte("student_applications.updated_at", ago(3 * 86_400_000)).lte("student_applications.updated_at", ago(10 * 60_000)).limit(50),
    supabaseAdmin.from("admission_payments").select("*").is("applied_at", null).eq("status", "refunding").gte("updated_at", ago(3 * 86_400_000)).lte("updated_at", ago(10 * 60_000)).limit(50),
  ]);
  if (paymentsTableMissing(kept.error ?? sending.error)) return 0;
  let finished = 0;
  for (const p of (must(kept) ?? []) as AdmissionPaymentRow[]) {
    try {
      // Asked again: an admin may have re-opened it while the ones before were sent.
      const app = must(await supabaseAdmin.from("student_applications").select("status, updated_at").eq("id", p.application_id as string).maybeSingle());
      if (app?.status !== "rejected") continue;
      // Paid after the decision: all of it goes back, whatever the terms, as when it isn't cut off.
      if (Date.parse(p.paid_at ?? "") > Date.parse(app.updated_at as string) ? (await afterPaymentReceived(p.id)) === "declined" : await onApplicationDeclined(p.application_id as string)) finished++;
    } catch (err) {
      logger.warn({ err: String((err as Error)?.message ?? err), paymentId: p.id }, "[admission-payments] a refund after a decline could not be finished");
    }
  }
  for (const cut of (must(sending) ?? []) as AdmissionPaymentRow[]) {
    let p = cut;
    try {
      // One server only, and never beside an admin who tries again: a second
      // refund of part of a payment is one Stripe would send too.
      const mine = must(await supabaseAdmin.from("admission_payments").update({ updated_at: stamp() }).eq("id", cut.id).eq("status", "refunding").eq("updated_at", cut.updated_at).select().maybeSingle());
      if (!mine) continue;
      p = mine as AdmissionPaymentRow;
      const account = await schoolAccount(p.school_id);
      // One the bank is still working on is in Stripe already: only looked up.
      const asked = account ? ((await getStripe().refunds.list({ payment_intent: p.stripe_payment_intent_id as string, limit: 100 }, { stripeAccount: account })).data ?? []).length > 0 : false;
      if (!asked) await emailReturned(await sendCardRefund(p));
      // Asked for, and the server stopped before the letter.
      else if (p.returned_mail) await emailReturned(await syncCardRefund(p, account as string));
      else await syncCardRefund(p, account as string);
      finished++;
    } catch (err) {
      logger.warn({ err: String((err as Error)?.message ?? err), paymentId: p.id }, "[admission-payments] a refund under way could not be finished");
    }
  }
  return finished;
}

/** An admin tries the card refund again. Null when it isn't owed any more. */
export async function retryCardRefund(p: AdmissionPaymentRow): Promise<AdmissionPaymentRow | null> {
  if (p.method !== "stripe" || !p.stripe_payment_intent_id) return null;
  const claimed = await move(p.id, ["refund_owed"], { status: "refunding", refund_error: null }, { unapplied: true });
  return claimed ? sendCardRefund(claimed) : null;
}

/** An admin sent the money back (Zelle, bank, cash). Null when it isn't owed any more. */
export async function markRefundSent(p: AdmissionPaymentRow, actorId: string | null, reference: string | null): Promise<AdmissionPaymentRow | null> {
  return move(p.id, ["refund_owed"], {
    status: p.refund_cents >= totalOf(p) ? "refunded" : "kept",
    refunded_cents: p.refund_cents,
    refund_reference: reference,
    refund_error: null,
    refunded_at: stamp(),
    refunded_by: actorId,
  }, { unapplied: true });
}

/** A declined application is looked at again: a refund that was never sent isn't owed any more. */
export async function onApplicationReopened(applicationId: string): Promise<void> {
  const p = await loadAdmissionPayment(applicationId);
  if (p?.status === "refund_owed" && p.method !== "stripe") await move(p.id, ["refund_owed"], { status: "paid", refund_cents: 0, refund_error: null }, { unapplied: true });
}

// ─── Telling people ─────────────────────────────────────────────────────────

async function tellRefundOwed(p: AdmissionPaymentRow): Promise<void> {
  await alertAdmissions({
    schoolId: p.school_id,
    applicationId: p.application_id,
    type: "admission_refund_owed",
    titleKey: "notifications.admission_refund_owed.title",
    bodyKey: p.refund_error ? "notifications.admission_refund_owed.body_card" : "notifications.admission_refund_owed.body",
    params: (l) => ({ payer: p.payer_name, name: p.student_name, amount: formatMoneyL(p.refund_cents - p.refunded_cents, p.currency, l) }),
    link: "/dashboard/admin/admissions",
    category: "tuition",
    transactional: true,
    dedupeKey: `admissions:admission_refund_owed:${p.id}:${p.updated_at}`,
  });
}

interface Payer { to: string; locale: Locale; url: string; schoolName: string; programName: string | null; userId: string | null }

/** Who pays, their language and the page where they do. */
async function payerOf(p: AdmissionPaymentRow): Promise<Payer | null> {
  if (!p.application_id) return null;
  // Not read isn't "nobody to write to".
  const app = must(await supabaseAdmin.from("student_applications").select("*").eq("id", p.application_id).maybeSingle());
  if (!app) return null;
  const [school, program] = await Promise.all([
    supabaseAdmin.from("schools").select("name").eq("id", p.school_id).maybeSingle().then(must),
    app.program_id ? supabaseAdmin.from("programs").select("name").eq("id", app.program_id as string).maybeSingle().then(must) : null,
  ]);
  const base = { schoolName: (school?.name as string | undefined) ?? "", programName: (program?.name as string | undefined) ?? null };
  if (p.payer_kind === "sponsor") {
    const s = await loadSponsor(p.application_id);
    return s ? { ...base, to: s.email, locale: await sponsorLocale(s), url: statusUrlFor(p.application_id), userId: null } : null;
  }
  if (app.applicant_email) {
    return {
      ...base,
      to: app.applicant_email as string,
      locale: isLocale(app.applicant_locale) ? (app.applicant_locale as Locale) : toLocale(await schoolLocale(p.school_id)),
      url: statusUrlFor(p.application_id),
      userId: null,
    };
  }
  const userId = app.applicant_id as string;
  const profile = must(await supabaseAdmin.from("profiles").select("email").eq("id", userId).maybeSingle());
  const to = ((profile?.email as string | null) ?? p.payer_email ?? "").trim();
  const { APP_URL } = await import("./admissionApproval");
  return { ...base, to, locale: await recipientLocale(userId), url: `${APP_URL}${linkWithSchool(`/applications/${p.application_id}`, p.school_id)}`, userId };
}

/** "You're approved: pay to complete it" (or, for a payment due with the application, "still to pay"). True when sent. */
export async function askForPayment(p: AdmissionPaymentRow): Promise<boolean> {
  try {
    const who = await payerOf(p);
    if (!who) return false;
    if (who.userId) {
      await deliver({
        recipients: [{ userId: who.userId }],
        type: "admission_payment_due",
        category: "applications",
        transactional: true,
        email: false,
        title: (l) => t(l, `notifications.admission_payment_due.${p.accepted_at ? "title" : "title_apply"}`, { school: who.schoolName }),
        body: (l) => t(l, `notifications.admission_payment_due.${p.accepted_at ? "body" : "body_apply"}`, { amount: formatMoneyL(totalOf(p), p.currency, l) }),
        link: `/applications/${p.application_id}`,
        schoolId: p.school_id,
        metadata: { applicationId: p.application_id },
      }).catch((err) => logger.warn({ err: String(err?.message ?? err) }, "[admission-payments] in-app notice not stored"));
    }
    if (!who.to) return false;
    await sendAdmissionPaymentDue({ ...who, payment: p, amountCents: totalOf(p) });
    await supabaseAdmin.from("admission_payments").update({ reminded_at: stamp() }).eq("id", p.id);
    return true;
  } catch (err) {
    logger.error({ err: String((err as Error)?.message ?? err), paymentId: p.id }, "[admission-payments] payment request not sent");
    return false;
  }
}

/** True when it went out: once (lib/moneyLetters.ts). `enrolled` applicants get the receipt of their tuition account instead. */
async function emailReceived(p: AdmissionPaymentRow, enrolled: boolean): Promise<boolean> {
  const letter = { table: "admission_payments", column: "received_mail", id: p.id } as const;
  try {
    const who = enrolled && p.payer_kind === "applicant" ? null : await payerOf(p);
    if (!who?.to) {
      if (p.received_mail) await noLetter(letter);
      return false;
    }
    if (!(await takeLetter(letter, p.received_mail))) return false;
    await sendAdmissionPaymentReceived({ ...who, payment: p, amountCents: totalOf(p), enrolled });
    return true;
  } catch (err) {
    logger.error({ err: String((err as Error)?.message ?? err), paymentId: p.id }, "[admission-payments] receipt not sent");
    return false;
  }
}

async function emailReturned(p: AdmissionPaymentRow): Promise<boolean> {
  const letter = { table: "admission_payments", column: "returned_mail", id: p.id } as const;
  try {
    const who = await payerOf(p);
    if (!who?.to) {
      if (p.returned_mail) await noLetter(letter);
      return false;
    }
    if (!(await takeLetter(letter, p.returned_mail))) return false;
    await sendAdmissionPaymentReturned({ ...who, payment: p, backCents: p.refund_cents, keptCents: totalOf(p) - p.refund_cents, byCard: p.method === "stripe" && p.status !== "refund_owed" });
    return true;
  } catch (err) {
    logger.error({ err: String((err as Error)?.message ?? err), paymentId: p.id }, "[admission-payments] refund notice not sent");
    return false;
  }
}

/**
 * The letters of a deposit that a restart cut off (lib/moneyLetters.ts), as
 * things stand now: nobody is thanked for money that is on its way back, or
 * told of a refund that was called off. One still being sent by card is
 * finished, and told, by finishCutRefunds.
 */
export async function sendDepositLetters(p: AdmissionPaymentRow): Promise<number> {
  let sent = 0;
  if (p.returned_mail === DUE && ["refund_owed", "refunded", "kept"].includes(p.status) && (await emailReturned(p))) sent++;
  if (p.received_mail === DUE && p.status === "paid") {
    const app = p.application_id ? must(await supabaseAdmin.from("student_applications").select("status").eq("id", p.application_id).maybeSingle()) : null;
    // Accepted, and about to be admitted by this very payment (Stripe tells us again): one letter then, not two. A day at most.
    const admittedSoon = !!p.accepted_at && app?.status !== "approved" && Date.now() - Date.parse(p.paid_at ?? "") < 86_400_000;
    if (app?.status !== "rejected" && !admittedSoon && (await emailReceived(p, app?.status === "approved"))) sent++;
  }
  return sent;
}

/** Deposits received in a period that are not on a tuition account, less what was given back, for the accounting summary. */
export async function admissionDepositsInRange(schoolId: string, from: string, toExclusive: string, zone: Zone = null): Promise<{ amountCents: number; currency: string; date: string; method: string }[]> {
  const { data, error } = await supabaseAdmin
    .from("admission_payments")
    .select("registration_cents, tuition_cents, refunded_cents, currency, paid_at, method")
    .eq("school_id", schoolId)
    .is("applied_at", null)
    .gte("paid_at", from)
    .lt("paid_at", toExclusive);
  if (error) {
    if (!paymentsTableMissing(error)) throw new Error(error.message);
    return [];
  }
  return (data ?? [])
    .map((d) => ({ amountCents: Number(d.registration_cents) + Number(d.tuition_cents) - Number(d.refunded_cents), currency: String(d.currency), date: dayIn(zone, String(d.paid_at)), method: d.method === "stripe" ? "online" : d.method === "zelle" ? "zelle" : "other" }))
    .filter((d) => d.amountCents > 0);
}
