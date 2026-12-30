import { refuseOwnRecord } from "../lib/ownRecords";
import { must } from "../lib/must";
import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { logger } from "../lib/logger";
import { logPlatformAction } from "../lib/auditLog";
import { getStripe, isStripeConfigured } from "../lib/stripe";
import { withSingleCheckout } from "../lib/checkoutGuard";
import { callerOwnerPowers, requireOwnerPower, tellOwnerPowerUsed } from "../lib/ownerPowers";
import { hiddenIndex } from "../lib/deletedPrograms";
import { nothingToPayFor } from "../lib/closedPrograms";
import { APP_URL } from "../lib/admissionApproval";
import type { PlanRow } from "../lib/programTuition";
import { loadApplicationFor, loadGuestApplication } from "./admissions";
import { finishAcceptedApplication } from "./applications";
import {
  PAY_WHENS,
  PAYMENTS_SETUP_ERROR,
  acceptTerms,
  adminPayment,
  afterPaymentReceived,
  askForPayment,
  confirmAdmissionCheckout,
  isPayable,
  loadAdmissionPayment,
  loadPaymentRules,
  loadQuoteBasis,
  markPaymentReceived,
  markRefundSent,
  needsTerms,
  owedWithoutApplication,
  paymentsTableMissing,
  publicPayment,
  quotePayment,
  retryCardRefund,
  unstickCardRefund,
  schoolAccount,
  totalOf,
  undoWaiver,
  waivePayment,
  waysToPay,
  type AdmissionPaymentRow,
  type PaymentRules,
  type PayWhen,
} from "../lib/admissionPayments";
import { minPercentFor } from "../lib/givingSettings";

/**
 * Payments that complete an admission (lib/admissionPayments.ts).
 *
 *   GET  /admissions/payment-settings                    admin
 *   PUT  /admissions/payment-settings                    the owner, and admins they allow
 *   GET  /admissions/refunds                             admin: money to give back
 *   POST /admissions/refunds/:id/sent                    admin: "I sent it back"
 *   POST /admissions/refunds/:id/retry                   admin: try the card refund again
 *   POST /applications/:id/admission-payment/received    admin: arrived by Zelle or another way
 *   POST /applications/:id/admission-payment/waive       admin: go ahead without it
 *   POST /applications/:id/admission-payment/remind      admin: send the payment request again
 *   POST /applications/:id/admission-payment/(terms|checkout|confirm)   the signed-in applicant
 *   POST /guest-applications/admission-payment/(terms|checkout|confirm) an applicant or sponsor, with their private link
 */

const router: IRouter = Router();
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REMIND_EVERY_MINUTES = 10;
const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] : v) ?? "";
const text = (v: unknown, max: number): string | null => (typeof v === "string" ? v.trim().slice(0, max) || null : null);

function requireSchoolAdmin(req: AuthenticatedRequest, res: Response): string | null {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return null;
  }
  if (!req.schoolId) {
    res.status(400).json({ error: "You are not associated with a school" });
    return null;
  }
  return req.schoolId;
}

function fail(res: Response, err: unknown, what: string): void {
  if (paymentsTableMissing(err as { code?: string; message?: string })) {
    res.status(503).json(PAYMENTS_SETUP_ERROR);
    return;
  }
  logger.error({ err: String((err as Error)?.message ?? err) }, `[admission-payments] ${what}`);
  res.status(500).json({ error: "Something went wrong. Try again in a moment." });
}

// ─── Settings ───────────────────────────────────────────────────────────────

const rulesView = (r: PaymentRules) => ({ ...r });

async function settingsView(req: AuthenticatedRequest, schoolId: string) {
  const [basis, { data: programs }, { data: plans }, hidden, powers] = await Promise.all([
    loadQuoteBasis(schoolId),
    supabaseAdmin.from("programs").select("id, name, is_active").eq("school_id", schoolId).order("name"),
    supabaseAdmin.from("tuition_plans").select("*").eq("school_id", schoolId).not("program_id", "is", null),
    hiddenIndex().then((h) => h.programIds),
    callerOwnerPowers(req, schoolId),
  ]);
  const planOf = new Map(((plans ?? []) as unknown as PlanRow[]).map((p) => [p.program_id as string, p]));
  const everything: PaymentRules = { applicantWhen: "approval", sponsorWhen: "approval", sponsorRegistration: true, sponsorTuition: true, registrationRefundable: true };
  // What each part comes to, whatever is switched on: the page previews it.
  const amounts = (programId: string | null) => {
    const plan = programId ? (planOf.get(programId) ?? null) : null;
    const minPercent = minPercentFor(basis.giving, programId);
    const ask = (rules: PaymentRules) => quotePayment({ rules, payer: "sponsor", plan, fees: basis.fees, programId, minPercent });
    const reg = ask({ ...everything, sponsorTuition: false });
    const share = ask({ ...everything, sponsorRegistration: false });
    return {
      registration: reg ? { amountCents: reg.registrationCents, currency: reg.currency } : null,
      share: share ? { amountCents: share.tuitionCents, currency: share.currency, percent: minPercent } : null,
    };
  };
  const ways = await waysToPay(schoolId, "usd");
  return {
    available: !basis.rules.tableMissing,
    tuitionOn: basis.tuitionOn,
    canEdit: powers.powers.admission_payments,
    sponsorshipEnabled: basis.giving.sponsorshipEnabled,
    ways: { card: ways.card, zelle: !!ways.zelle, instructions: !!ways.instructions },
    school: { ...rulesView(basis.rules.school), amounts: amounts(null) },
    programs: (programs ?? [])
      .filter((p) => !hidden.has(p.id as string))
      .map((p) => ({
        id: p.id as string,
        name: p.name as string,
        isActive: p.is_active !== false,
        own: basis.rules.programs.has(p.id as string) ? rulesView(basis.rules.programs.get(p.id as string)!) : null,
        amounts: amounts(p.id as string),
      })),
  };
}

function parseRules(raw: unknown): { ok: true; row: Record<string, unknown>; asks: boolean } | { ok: false; field: string; error: string } {
  const b = (raw ?? {}) as Record<string, unknown>;
  for (const f of ["applicantWhen", "sponsorWhen"]) if (!PAY_WHENS.includes(b[f] as PayWhen)) return { ok: false, field: f, error: "Choose when this is paid" };
  for (const f of ["sponsorRegistration", "sponsorTuition", "registrationRefundable"]) if (typeof b[f] !== "boolean") return { ok: false, field: f, error: `${f} must be true or false` };
  if (b.sponsorWhen !== "billed" && !b.sponsorRegistration && !b.sponsorTuition) return { ok: false, field: "sponsorWhen", error: "Choose what a sponsor pays: the registration fee, the smallest share of the tuition, or both." };
  return {
    ok: true,
    asks: b.applicantWhen !== "billed" || b.sponsorWhen !== "billed",
    row: {
      applicant_when: b.applicantWhen,
      sponsor_when: b.sponsorWhen,
      sponsor_registration: b.sponsorRegistration,
      sponsor_tuition: b.sponsorTuition,
      registration_refundable: b.registrationRefundable,
    },
  };
}

router.get("/admissions/payment-settings", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  try {
    res.json(await settingsView(req, schoolId));
  } catch (err) {
    fail(res, err, "settings not loaded");
  }
});

// Every rule is sent each time (the school's and each program's own), so a
// partial save can't change something by accident. Applications already made
// keep the amount and terms they were made with.
router.put("/admissions/payment-settings", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  if (!(await requireOwnerPower(req, res, schoolId, "admission_payments"))) return;
  const b = (req.body ?? {}) as { school?: unknown; programs?: unknown };
  const school = parseRules(b.school);
  if (!school.ok) {
    res.status(400).json({ error: school.error, field: school.field });
    return;
  }
  if (!Array.isArray(b.programs) || b.programs.length > 500) {
    res.status(400).json({ error: "programs must be a list", field: "programs" });
    return;
  }
  const own = new Map<string, Record<string, unknown>>();
  let asks = school.asks;
  for (const p of b.programs as Record<string, unknown>[]) {
    const parsed = parseRules(p);
    if (!p || typeof p.programId !== "string" || !parsed.ok) {
      res.status(400).json({ error: parsed.ok ? "programId is required" : parsed.error, field: parsed.ok ? "programs" : parsed.field, programId: p?.programId ?? null });
      return;
    }
    own.set(p.programId, parsed.row);
    asks ||= parsed.asks;
  }
  try {
    const before = await loadPaymentRules(schoolId);
    if (before.tableMissing) {
      res.status(503).json(PAYMENTS_SETUP_ERROR);
      return;
    }
    const { data: programs, error: programsError } = await supabaseAdmin.from("programs").select("id").eq("school_id", schoolId);
    if (programsError) throw programsError;
    const mine = new Set((programs ?? []).map((p) => p.id as string));
    if (Array.from(own.keys()).some((id) => !mine.has(id))) {
      res.status(400).json({ error: "One of the programs isn't in your school", field: "programs" });
      return;
    }
    if (asks) {
      const ways = await waysToPay(schoolId, "usd");
      if (!ways.card && !ways.zelle && !ways.instructions) {
        res.status(409).json({ code: "no_way_to_pay", error: "People need a way to pay. Connect Stripe, turn on Zelle or write payment instructions in Accounting > Settings first." });
        return;
      }
    }
    const stamp = { updated_by: req.userId ?? null, updated_at: new Date().toISOString() };
    const { data: have, error: haveError } = await supabaseAdmin.from("admission_payment_settings").select("id, program_id").eq("school_id", schoolId);
    if (haveError) throw haveError;
    const idOf = new Map((have ?? []).map((r) => [(r.program_id as string | null) ?? "", r.id as string]));
    for (const [programId, row] of [["", school.row] as const, ...own]) {
      const id = idOf.get(programId);
      const { error } = id
        ? await supabaseAdmin.from("admission_payment_settings").update({ ...row, ...stamp }).eq("id", id).eq("school_id", schoolId)
        : await supabaseAdmin.from("admission_payment_settings").insert({ ...row, ...stamp, school_id: schoolId, program_id: programId || null });
      if (error) throw error;
    }
    const gone = (have ?? []).filter((r) => r.program_id && !own.has(r.program_id as string)).map((r) => r.id as string);
    if (gone.length) {
      const { error } = await supabaseAdmin.from("admission_payment_settings").delete().eq("school_id", schoolId).in("id", gone);
      if (error) throw error;
    }
    logPlatformAction({ action: "admission_payment_rules_changed", performedBy: req.userId, targetType: "school", targetId: schoolId, metadata: { schoolId, school: school.row, programs: own.size } });
    tellOwnerPowerUsed({ schoolId, actorId: req.userId, kind: "admission_payments" });
    res.json(await settingsView(req, schoolId));
  } catch (err) {
    fail(res, err, "settings not saved");
  }
});

// ─── Paying: the applicant or the sponsor ───────────────────────────────────

const DECLINED = { code: "declined", error: "This was declined, so there is nothing to pay. Contact the school if you think this is a mistake." };

/** The payment of `app` when it can be paid now; answers the request itself otherwise. */
async function payable(app: Record<string, unknown>, res: Response): Promise<AdmissionPaymentRow | null> {
  let p: AdmissionPaymentRow | null;
  try {
    p = await loadAdmissionPayment(app.id as string);
  } catch (err) {
    fail(res, err, "payment not loaded");
    return null;
  }
  if (!p) {
    res.status(400).json({ code: "nothing_due", error: "Nothing is due for this application." });
    return null;
  }
  if (app.status === "rejected") {
    res.status(409).json(DECLINED);
    return null;
  }
  if (!isPayable(p, app.status)) {
    res.status(409).json({ code: p.status === "due" ? "not_yet" : "nothing_due", error: p.status === "due" ? "There is nothing to pay yet. The school will tell you when it has made its decision." : "This is already paid." });
    return null;
  }
  // Closed since they applied (once the school has said yes, it is owed as usual), or gone altogether.
  const closed = await nothingToPayFor(app, !!p.accepted_at);
  if (closed) {
    res.status(409).json(closed);
    return null;
  }
  return p;
}

async function terms(app: Record<string, unknown>, res: Response): Promise<void> {
  const p = await payable(app, res);
  if (!p) return;
  try {
    res.json(publicPayment(await acceptTerms(p), app.status));
  } catch (err) {
    fail(res, err, "terms not saved");
  }
}

async function checkout(app: Record<string, unknown>, res: Response, urls: { success: string; cancel: string }): Promise<void> {
  const p = await payable(app, res);
  if (!p) return;
  if (needsTerms(p)) {
    res.status(409).json({ code: "terms_required", error: "Confirm that you understand the registration fee is not refundable before you pay." });
    return;
  }
  try {
    const { data: school } = await supabaseAdmin.from("schools").select("name, stripe_connect_account_id, stripe_connect_charges_enabled").eq("id", p.school_id).maybeSingle();
    const account = school?.stripe_connect_account_id as string | undefined;
    if (!isStripeConfigured() || !account || !school?.stripe_connect_charges_enabled) {
      res.status(503).json({ code: "card_unavailable", error: "This school can't take online payments right now. Contact the school." });
      return;
    }
    const fresh = async () => {
      const [now, { data: a }] = await Promise.all([loadAdmissionPayment(app.id as string), supabaseAdmin.from("student_applications").select("status").eq("id", app.id as string).maybeSingle()]);
      return { now, status: a?.status };
    };
    const meta = { type: "admission_payment", admissionPaymentId: p.id, schoolId: p.school_id };
    const name = String(school.name ?? "School").slice(0, 150);
    const item = (label: string, cents: number) => ({ price_data: { currency: p.currency, product_data: { name: `${label} - ${name}` }, unit_amount: cents }, quantity: 1 });
    const made = await withSingleCheckout({
      lockKey: `admission-payment:${p.id}`,
      stripeAccount: account,
      stillDue: async () => {
        const f = await fresh();
        return !!f.now && isPayable(f.now, f.status);
      },
      currentSessionId: async () => (await fresh()).now?.stripe_session_id ?? null,
      isRecorded: async (pi) => (await fresh()).now?.stripe_payment_intent_id === pi,
      create: () =>
        getStripe().checkout.sessions.create(
          {
            mode: "payment",
            ...(p.payer_email ? { customer_email: p.payer_email } : {}),
            line_items: [
              ...(p.registration_cents ? [item(p.registration_refundable ? "Registration fee" : "Registration fee (non-refundable)", p.registration_cents)] : []),
              ...(p.tuition_cents ? [item(`Tuition (${p.tuition_percent}%)`, p.tuition_cents)] : []),
            ],
            client_reference_id: p.id,
            metadata: meta,
            payment_intent_data: { metadata: meta },
            success_url: urls.success,
            cancel_url: urls.cancel,
          },
          { stripeAccount: account }
        ),
      store: async (session) => {
        const { error } = await supabaseAdmin.from("admission_payments").update({ stripe_session_id: session.id }).eq("id", p.id);
        if (error) throw new Error(error.message);
      },
    });
    if (!made.ok) {
      const body = {
        nothing_due: { code: "nothing_due", error: "This is already paid." },
        payment_pending: { code: "payment_pending", error: "A bank payment for this is still being processed (this can take a few days). You can pay again only if it fails." },
        payment_processing: { code: "payment_processing", error: "A payment for this is already going through. Refresh this page in a minute." },
      }[made.code];
      res.status(409).json(body);
      return;
    }
    res.json({ url: made.session.url });
  } catch (err) {
    fail(res, err, "checkout not started");
  }
}

async function confirm(app: Record<string, unknown>, res: Response): Promise<void> {
  try {
    const p = await loadAdmissionPayment(app.id as string);
    if (p) await confirmAdmissionCheckout(p);
    const [now, { data: a }] = await Promise.all([loadAdmissionPayment(app.id as string), supabaseAdmin.from("student_applications").select("status").eq("id", app.id as string).maybeSingle()]);
    res.json({ applicationStatus: a?.status ?? app.status, payment: now ? publicPayment(now, a?.status) : null });
  } catch (err) {
    fail(res, err, "checkout not confirmed");
  }
}

const ownPage = (app: Record<string, unknown>) => ({ success: `${APP_URL}/applications/${app.id}?paid=success`, cancel: `${APP_URL}/applications/${app.id}?paid=cancelled` });
const GUEST_PAGE = { success: `${APP_URL}/applications/status?paid=success`, cancel: `${APP_URL}/applications/status?paid=cancelled` };

router.post("/applications/:id/admission-payment/terms", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const loaded = await loadApplicationFor(req, res, "applicant");
  if (loaded) await terms(loaded.app, res);
});
router.post("/applications/:id/admission-payment/checkout", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const loaded = await loadApplicationFor(req, res, "applicant");
  if (loaded) await checkout(loaded.app, res, ownPage(loaded.app));
});
router.post("/applications/:id/admission-payment/confirm", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const loaded = await loadApplicationFor(req, res, "applicant");
  if (loaded) await confirm(loaded.app, res);
});
router.post("/guest-applications/admission-payment/terms", async (req: AuthenticatedRequest, res): Promise<void> => {
  const app = await loadGuestApplication(req, res);
  if (app) await terms(app, res);
});
router.post("/guest-applications/admission-payment/checkout", async (req: AuthenticatedRequest, res): Promise<void> => {
  const app = await loadGuestApplication(req, res);
  if (app) await checkout(app, res, GUEST_PAGE);
});
router.post("/guest-applications/admission-payment/confirm", async (req: AuthenticatedRequest, res): Promise<void> => {
  const app = await loadGuestApplication(req, res);
  if (app) await confirm(app, res);
});

// ─── Admin: one application's payment ───────────────────────────────────────

async function forAdmin(req: AuthenticatedRequest, res: Response): Promise<{ app: Record<string, unknown>; p: AdmissionPaymentRow } | null> {
  const loaded = await loadApplicationFor(req, res, "admin");
  if (!loaded) return null;
  try {
    const p = await loadAdmissionPayment(loaded.app.id as string);
    if (p) return { app: loaded.app, p };
    res.status(404).json({ code: "no_payment", error: "Nothing is due to complete this application." });
  } catch (err) {
    fail(res, err, "payment not loaded");
  }
  return null;
}

/** The payment and the application as they are now. */
async function answer(res: Response, applicationId: string, extra: Record<string, unknown> = {}): Promise<void> {
  const [p, { data: app }] = await Promise.all([loadAdmissionPayment(applicationId), supabaseAdmin.from("student_applications").select("status").eq("id", applicationId).maybeSingle()]);
  res.json({ applicationStatus: app?.status ?? null, payment: p ? adminPayment(p, app?.status) : null, ...extra });
}

const CHANGED = { error: "This payment changed in the meantime. Refresh to see it." };

/**
 * Before an admin marks the payment received another way, or waives it: a
 * card payment Stripe hasn't told us of yet (a late or lost webhook, a payer
 * who closed the page) is recorded first, as what it is. Without this the
 * card money was booked as cash and the school was later told of a "second"
 * payment that never was.
 */
async function paidByCardMeanwhile(p: AdmissionPaymentRow, res: Response): Promise<boolean> {
  if (p.status !== "due" || !p.stripe_session_id || !p.application_id) return false;
  await confirmAdmissionCheckout(p);
  const now = await loadAdmissionPayment(p.application_id);
  if (!now || now.status === "due") return false;
  res.status(409).json({ code: "paid_by_card", error: "This was paid by card a moment ago, and is now recorded as paid. Refresh to see it. If money also arrived another way, send it back." });
  return true;
}

router.post("/applications/:id/admission-payment/received", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const found = await forAdmin(req, res);
  if (!found) return;
  const { app, p } = found;
  if (await refuseOwnRecord(req, res, app.applicant_id as string | null)) return;
  const b = (req.body ?? {}) as { method?: unknown; reference?: unknown };
  if (b.method !== "zelle" && b.method !== "other") {
    res.status(400).json({ error: "Say how it was paid: zelle or other" });
    return;
  }
  if (app.status === "rejected") {
    res.status(409).json({ code: "declined", error: "This was declined, so its payment can't be marked as received. If money arrived, send it back." });
    return;
  }
  if (!isPayable(p, app.status)) {
    res.status(409).json({ code: "not_due", error: p.status === "due" ? "Approve the application first: this payment is due once it is approved." : "There is no unpaid amount to mark as received." });
    return;
  }
  try {
    if (await paidByCardMeanwhile(p, res)) return;
    const paid = await markPaymentReceived(p, { method: b.method, reference: text(b.reference, 64), actorId: req.userId ?? null });
    if (!paid) {
      res.status(409).json(CHANGED);
      return;
    }
    logPlatformAction({ action: "applications.admission_payment_received", performedBy: req.userId, targetType: "application", targetId: app.id as string, metadata: { schoolId: p.school_id, method: b.method, amountCents: totalOf(p), currency: p.currency } });
    const result = await afterPaymentReceived(p.id, { first: true, byAdmin: true });
    await answer(res, app.id as string, { result });
  } catch (err) {
    fail(res, err, "payment not marked received");
  }
});

router.post("/applications/:id/admission-payment/waive", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const found = await forAdmin(req, res);
  if (!found) return;
  const { app, p } = found;
  if (await refuseOwnRecord(req, res, app.applicant_id as string | null)) return;
  if (app.status === "rejected") {
    res.status(409).json({ code: "declined", error: "This was declined. Re-open it first." });
    return;
  }
  try {
    if (await paidByCardMeanwhile(p, res)) return;
    const waived = p.status === "due" || p.status === "refunded" ? await waivePayment(p, req.userId ?? null, text((req.body as { reason?: unknown })?.reason, 500)) : null;
    if (!waived) {
      res.status(409).json(CHANGED);
      return;
    }
    logPlatformAction({ action: "applications.admission_payment_waived", performedBy: req.userId, targetType: "application", targetId: app.id as string, metadata: { schoolId: p.school_id, amountCents: totalOf(p), currency: p.currency, reason: waived.waiver_reason } });
    // Already approved and only waiting for this: the student is enrolled now.
    if (p.accepted_at) {
      const done = await finishAcceptedApplication(app, { ...waived, accepted_by: req.userId ?? waived.accepted_by });
      if (!done.ok) {
        await undoWaiver(p);
        res.status(409).json({ code: done.code, error: done.error });
        return;
      }
    }
    await answer(res, app.id as string);
  } catch (err) {
    fail(res, err, "payment not waived");
  }
});

router.post("/applications/:id/admission-payment/remind", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const found = await forAdmin(req, res);
  if (!found) return;
  const { app, p } = found;
  if (!isPayable(p, app.status)) {
    res.status(409).json({ code: "not_due", error: "There is nothing to pay right now." });
    return;
  }
  if (p.reminded_at && Date.now() - new Date(p.reminded_at).getTime() < REMIND_EVERY_MINUTES * 60_000) {
    res.status(429).json({ code: "reminded_recently", error: `The payment request was sent less than ${REMIND_EVERY_MINUTES} minutes ago.` });
    return;
  }
  if (!(await askForPayment(p))) {
    res.status(502).json({ code: "email_failed", error: "The email couldn't be sent. Try again in a moment." });
    return;
  }
  await answer(res, app.id as string);
});

// ─── Admin: money to give back ──────────────────────────────────────────────

router.get("/admissions/refunds", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  try {
    const { data, error } = await supabaseAdmin
      .from("admission_payments")
      .select("*")
      .eq("school_id", schoolId)
      .is("applied_at", null)
      // Also a deposit whose application is gone: nobody will be enrolled with it.
      .or("status.in.(refunding,refund_owed),and(status.eq.paid,application_id.is.null)")
      .order("updated_at", { ascending: false })
      .limit(500);
    if (error) {
      if (paymentsTableMissing(error)) {
        res.json({ refunds: [] });
        return;
      }
      throw error;
    }
    // One the server never finished: what Stripe says now (lib/admissionPayments.ts).
    const rows: AdmissionPaymentRow[] = [];
    for (const p of (data ?? []) as AdmissionPaymentRow[]) rows.push(await unstickCardRefund(p));
    res.json({ refunds: rows.filter((p) => p.status !== "refunded" && p.status !== "kept").map((p) => ({ ...adminPayment(p, null), owedCents: (p.status === "paid" ? totalOf(p) : p.refund_cents) - p.refunded_cents })) });
  } catch (err) {
    fail(res, err, "refunds not loaded");
  }
});

async function refundForAdmin(req: AuthenticatedRequest, res: Response): Promise<AdmissionPaymentRow | null> {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return null;
  const id = one(req.params.id);
  const { data, error } = UUID_RX.test(id) ? await supabaseAdmin.from("admission_payments").select("*").eq("id", id).eq("school_id", schoolId).maybeSingle() : { data: null, error: null };
  if (error) {
    fail(res, error, "refund not loaded");
    return null;
  }
  if (!data) {
    res.status(404).json({ error: "Refund not found" });
    return null;
  }
  try {
    return await owedWithoutApplication(data as AdmissionPaymentRow);
  } catch (err) {
    fail(res, err, "refund not loaded");
    return null;
  }
}

router.post("/admissions/refunds/:id/sent", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const p = await refundForAdmin(req, res);
  if (!p) return;
  try {
    // An admin who applied here too doesn't write down that their own refund was sent.
    const app = p.application_id ? must(await supabaseAdmin.from("student_applications").select("applicant_id").eq("id", p.application_id).maybeSingle()) : null;
    if (await refuseOwnRecord(req, res, app?.applicant_id as string | null | undefined)) return;
    const done = await markRefundSent(p, req.userId ?? null, text((req.body as { reference?: unknown })?.reference, 64));
    if (!done) {
      res.status(409).json(CHANGED);
      return;
    }
    logPlatformAction({ action: "applications.admission_refund_sent", performedBy: req.userId, targetType: "admission_payment", targetId: p.id, metadata: { schoolId: p.school_id, amountCents: p.refund_cents - p.refunded_cents, currency: p.currency, reference: done.refund_reference } });
    res.json({ payment: adminPayment(done, null) });
  } catch (err) {
    fail(res, err, "refund not saved");
  }
});

router.post("/admissions/refunds/:id/retry", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const p = await refundForAdmin(req, res);
  if (!p) return;
  try {
    if (!(await schoolAccount(p.school_id))) {
      res.status(409).json({ code: "card_unavailable", error: "The school's Stripe account isn't connected. Refund it in Stripe or another way, then mark it as sent." });
      return;
    }
    const done = await retryCardRefund(p);
    if (!done) {
      res.status(409).json(CHANGED);
      return;
    }
    res.json({ payment: adminPayment(done, null) });
  } catch (err) {
    fail(res, err, "refund not retried");
  }
});

export default router;
