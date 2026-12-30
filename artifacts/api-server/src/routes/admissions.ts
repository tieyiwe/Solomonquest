import { refuseOwnRecord } from "../lib/ownRecords";
import { schoolToday } from "../lib/schoolDay";
import { findAccountByEmail } from "../lib/guestApplications";
import { comesBack, waitlistText } from "../lib/applicationWaitlist";
import { prerequisitesOf, publicPrerequisite } from "../lib/prerequisites";
import { missingForApplication } from "./applications";
import { linkWithSchool } from "../lib/notificationSchool";
import { nothingToPayFor } from "../lib/closedPrograms";
import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, optionalAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { publicSchoolVisible } from "../lib/publicSchool";
import { otherSchoolsOf, schoolRoleOf, tenantLookupFailed } from "../lib/tenant";
import { getStripe, isStripeConfigured } from "../lib/stripe";
import { logger } from "../lib/logger";
import { must } from "../lib/must";
import { sendEmailOrThrow } from "../lib/email";
import { renderAdmissionEmail } from "../lib/admissionEmail";
import { recipientLocale } from "../i18n";
import {
  DEFAULT_ADMISSION_DETAILS,
  LIMITS,
  PLACEHOLDERS,
  SUPPORTED_CURRENCIES,
  MIN_APPLICATION_FEE_CENTS,
  applyProgramOverride,
  detailsFromRow,
  detailsToRow,
  evaluateApplicationFeeSession,
  resolveApplicationFee,
  sanitizeAdmissionDetails,
  stripeReadyForFees,
  validateFeeSettings,
  validateProgramFeeOverride,
  type NextStep,
} from "../lib/admissions";
import {
  APP_URL,
  accountLinkFor,
  closeApplicationCheckout,
  congratulationsEmailPreview,
  describeAdmission,
  feeConfigFromRow,
  loadSchoolAdmissionSettings,
  markApplicationFeePaid,
  sendCongratulationsEmail,
  signInUrl,
} from "../lib/admissionApproval";
import { logPlatformAction } from "../lib/auditLog";
import { loadZelleSettings, publicZelle } from "../lib/zellePayments";
import { getSchoolPaymentInfo } from "../lib/tuitionLedger";
import { GUEST_SETUP_ERROR, applicationReference, guestSetupMissing, isTokenShaped, sha256Hex } from "../lib/guestApplications";
import { afterEnrollmentFeePaid, completeEnrollment, describeEnrollment, enrollmentLineName, onEnrollmentFeeSession } from "../lib/standaloneEnrollment";
import { adminPayment, isPayable, loadAdmissionPayment, loadQuoteBasis, paymentWays, publicPayment } from "../lib/admissionPayments";
import type { PlanRow } from "../lib/programTuition";
import { loadSponsor } from "../lib/sponsorship";
import { withSingleCheckout } from "../lib/checkoutGuard";

/**
 * Admissions settings and the application-fee flow.
 *
 *   GET  /schools/:id/admissions/public        public: programs + prices + fee, for the school page / apply form
 *   GET  /admissions/settings                  admin: fee, Stripe readiness, admission details, program overrides
 *   PUT  /admissions/settings/fee              admin: turn the application fee on/off (needs Stripe)
 *   PUT  /admissions/settings/details          admin: congratulations email content
 *   PUT  /admissions/programs/:programId       admin: per-program fee / message / next steps
 *   POST /admissions/settings/preview          admin: render the email (unsaved edits allowed)
 *   POST /admissions/settings/test-email       admin: send that rendering to yourself
 *   GET  /applications/:id/summary             applicant or school admin: status page data
 *   POST /applications/:id/fee-checkout        applicant: Stripe Checkout for the fee
 *   POST /applications/:id/fee-checkout/confirm applicant: re-check the session after returning from Stripe
 *   POST /applications/:id/waive-fee           admin: waive an unpaid fee
 *   POST /applications/:id/resend-congratulations admin: resend the approval email (fresh account link)
 *   GET  /applications/:id/admission           admin: what approval did (courses, tuition, email)
 *   GET  /applications/:id/congratulations-email admin: the email as the student got it
 *   POST /applications/:id/account-link        admin: a fresh account link to share by hand
 *   POST /applications/:id/fee-received        admin: mark an unpaid fee as received by Zelle
 *   POST /guest-applications/status            guest applicant (token): status page data
 *   POST /guest-applications/fee-checkout      guest applicant (token): Stripe Checkout for the fee
 *   POST /guest-applications/fee-checkout/confirm guest applicant (token): re-check after Stripe
 */

const router: IRouter = Router();

function isAdmin(req: AuthenticatedRequest): boolean {
  return req.userRole === "admin" || req.userRole === "super_admin";
}

function requireSchoolAdmin(req: AuthenticatedRequest, res: Response): string | null {
  if (!isAdmin(req)) {
    res.status(403).json({ error: "Forbidden" });
    return null;
  }
  if (!req.schoolId) {
    res.status(400).json({ error: "You are not associated with a school" });
    return null;
  }
  return req.schoolId;
}

function paramId(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

function mapPrice(plan: Record<string, unknown> | null | undefined) {
  if (!plan) return null;
  return {
    amountCents: plan.amount_cents as number,
    currency: ((plan.currency as string) || "usd").toLowerCase(),
    allowFullPayment: plan.allow_full_payment as boolean,
    allowInstallments: plan.allow_installments as boolean,
    installmentCount: plan.installment_count as number,
    // Flexible (flexible-installments.sql): pay any amount, any time.
    installmentMode: plan.installment_mode === "flexible" ? "flexible" : "fixed",
    pricingNote: (plan.pricing_note as string | null) ?? null,
  };
}

async function loadStripeReadiness(schoolId: string) {
  const { data: school } = await supabaseAdmin
    .from("schools")
    .select("stripe_connect_account_id, stripe_connect_status, stripe_connect_charges_enabled")
    .eq("id", schoolId)
    .maybeSingle();
  const readiness = {
    platformConfigured: isStripeConfigured(),
    accountId: (school?.stripe_connect_account_id as string | null) ?? null,
    chargesEnabled: (school?.stripe_connect_charges_enabled as boolean | null) ?? false,
  };
  return {
    readiness,
    view: {
      platformConfigured: readiness.platformConfigured,
      connected: !!readiness.accountId,
      chargesEnabled: !!readiness.chargesEnabled,
      status: (school?.stripe_connect_status as string | null) ?? "not_connected",
      ready: stripeReadyForFees(readiness),
    },
  };
}

/** Zelle on for this school (zelle-payments.sql); false when not set up. */
async function zelleOn(schoolId: string): Promise<boolean> {
  try {
    return (await loadZelleSettings(schoolId)).enabled;
  } catch {
    return false;
  }
}

// ─── Public: programs, prices and the application fee ───────────────────────
router.get("/schools/:id/admissions/public", optionalAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = paramId(req.params.id);
  const { data: school } = await supabaseAdmin
    .from("schools")
    .select("id, slug, is_active")
    .eq("id", schoolId)
    .is("deleted_at", null)
    .maybeSingle();
  if (!school) {
    res.status(404).json({ error: "School not found" });
    return;
  }
  // Suspended: hidden from the public, platform staff may preview it.
  if (!(await publicSchoolVisible(req, res, school))) return;

  const [{ data: programs }, { data: plans }, settings, { data: overrides }, stripe, zelle] = await Promise.all([
    // "*": the dates may not be there yet (program-dates.sql).
    supabaseAdmin.from("programs").select("*").eq("school_id", schoolId).order("name"),
    supabaseAdmin.from("tuition_plans").select("*").eq("school_id", schoolId).not("program_id", "is", null),
    loadSchoolAdmissionSettings(schoolId),
    supabaseAdmin.from("program_admission_settings").select("program_id, application_fee_cents").eq("school_id", schoolId),
    loadStripeReadiness(schoolId),
    zelleOn(schoolId),
  ]);

  const planByProgram = new Map((plans ?? []).map((p) => [p.program_id as string, p as Record<string, unknown>]));
  const overrideByProgram = new Map((overrides ?? []).map((o) => [o.program_id as string, o.application_fee_cents as number | null]));
  const feeConfig = feeConfigFromRow(settings);
  const schoolFee = resolveApplicationFee(feeConfig, null);
  // What an applicant or a sponsor must pay to complete an admission, and when.
  const basis = await loadQuoteBasis(schoolId).catch(() => null);
  const admissionPaymentsOf = (programId: string | null) => ({
    applicant: basis?.quote("applicant", programId, programId ? ((planByProgram.get(programId) as unknown as PlanRow) ?? null) : null) ?? null,
    sponsor: basis?.giving.sponsorshipEnabled ? (basis.quote("sponsor", programId, programId ? ((planByProgram.get(programId) as unknown as PlanRow) ?? null) : null) ?? null) : null,
  });

  const needs = await prerequisitesOf("program", programs ?? []).catch(() => new Map());

  // Closed for now, and coming back: shown as "Opening soon", with the list to be told.
  // A closed program somebody has the link of (?program=) is named too, so they can ask for it.
  const asked = typeof req.query.program === "string" ? req.query.program : "";
  const words = waitlistText(settings);
  const today = await schoolToday(schoolId);
  res.json({
    waitlist: { title: words.title, message: words.message },
    opening: (programs ?? [])
      .filter((p) => comesBack(p, today) || (p.id === asked && p.is_active === false && !p.deleted_at))
      .map((p) => ({ id: p.id, name: p.name, code: p.code ?? null, level: p.level ?? null, description: p.description ?? null, startDate: p.start_date ?? null, endDate: p.end_date ?? null, opensAt: p.opens_at ?? null })),
    admissionPayments: admissionPaymentsOf(null),
    applicationFee: { required: schoolFee.required, amountCents: schoolFee.amountCents, currency: schoolFee.currency },
    // How an application fee can be paid: card (Stripe) and/or Zelle (USD only).
    paymentOptions: { card: stripe.view.ready, zelle: zelle && schoolFee.currency === "usd" },
    programs: (programs ?? [])
      .filter((p) => p.is_active !== false)
      .map((p) => {
        const fee = resolveApplicationFee(feeConfig, overrideByProgram.get(p.id as string) ?? null);
        return {
          id: p.id,
          name: p.name,
          code: p.code ?? null,
          description: p.description ?? null,
          level: p.level ?? null,
          startDate: p.start_date ?? null,
          endDate: p.end_date ?? null,
          prerequisite: publicPrerequisite(needs.get(p.id as string)),
          price: mapPrice(planByProgram.get(p.id as string)),
          applicationFee: { required: fee.required, amountCents: fee.amountCents, currency: fee.currency },
          admissionPayments: admissionPaymentsOf(p.id as string),
        };
      }),
  });
});

// ─── Admin: read everything for the settings page ───────────────────────────
router.get("/admissions/settings", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;

  const [settings, stripe, { data: programs }, { data: overrides }, { data: plans }, zelle] = await Promise.all([
    loadSchoolAdmissionSettings(schoolId),
    loadStripeReadiness(schoolId),
    supabaseAdmin.from("programs").select("id, name, is_active").eq("school_id", schoolId).order("name"),
    supabaseAdmin.from("program_admission_settings").select("*").eq("school_id", schoolId),
    supabaseAdmin.from("tuition_plans").select("*").eq("school_id", schoolId).not("program_id", "is", null),
    zelleOn(schoolId),
  ]);

  const overrideByProgram = new Map((overrides ?? []).map((o) => [o.program_id as string, o as Record<string, unknown>]));
  const planByProgram = new Map((plans ?? []).map((p) => [p.program_id as string, p as Record<string, unknown>]));
  const fee = feeConfigFromRow(settings);

  res.json({
    fee: { enabled: fee?.enabled ?? false, amountCents: fee?.amountCents ?? 0, currency: fee?.currency ?? "usd" },
    stripe: stripe.view,
    // A fee can also be collected by Zelle (US dollars only).
    zelle: { enabled: zelle },
    details: detailsFromRow(settings),
    isDefaultDetails: !settings || (settings.congrats_message == null && settings.congrats_headline == null),
    defaults: DEFAULT_ADMISSION_DETAILS,
    placeholders: PLACEHOLDERS,
    limits: LIMITS,
    currencies: SUPPORTED_CURRENCIES,
    minFeeCents: MIN_APPLICATION_FEE_CENTS,
    programs: (programs ?? []).map((p) => {
      const o = overrideByProgram.get(p.id as string);
      return {
        id: p.id,
        name: p.name,
        isActive: p.is_active !== false,
        price: mapPrice(planByProgram.get(p.id as string)),
        override: o
          ? {
              applicationFeeCents: (o.application_fee_cents as number | null) ?? null,
              congratsMessage: (o.congrats_message as string | null) ?? null,
              nextSteps: Array.isArray(o.next_steps) ? (o.next_steps as NextStep[]) : null,
            }
          : null,
      };
    }),
  });
});

async function upsertSettings(schoolId: string, userId: string | undefined, patch: Record<string, unknown>) {
  return supabaseAdmin
    .from("school_admission_settings")
    .upsert({ school_id: schoolId, ...patch, updated_by: userId ?? null, updated_at: new Date().toISOString() }, { onConflict: "school_id" })
    .select()
    .single();
}

// ─── Admin: application fee on/off ──────────────────────────────────────────
router.put("/admissions/settings/fee", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;

  const body = req.body as { enabled?: unknown; amountCents?: unknown; currency?: unknown };
  const currency = typeof body.currency === "string" ? body.currency.toLowerCase() : body.currency;
  const err = validateFeeSettings({ ...body, currency });
  if (err) {
    res.status(400).json({ error: err });
    return;
  }

  if (body.enabled === true) {
    const { readiness, view } = await loadStripeReadiness(schoolId);
    // Zelle (US dollars only) is enough on its own: payers report, the school confirms.
    const zelleReady = currency === "usd" && (await zelleOn(schoolId));
    if (!stripeReadyForFees(readiness) && !zelleReady) {
      res.status(409).json({
        code: "stripe_not_ready",
        stripe: view,
        error: !readiness.platformConfigured
          ? "Online payments aren't available on this platform yet. To charge an application fee in US dollars, turn on Zelle in Accounting > Settings first."
          : "Connect your school's Stripe account (and finish Stripe's setup so it can take card payments), or turn on Zelle in Accounting > Settings for a US dollar fee, before charging an application fee.",
      });
      return;
    }
  }

  const { data, error } = await upsertSettings(schoolId, req.userId, {
    application_fee_enabled: body.enabled === true,
    application_fee_cents: body.enabled === true ? (body.amountCents as number) : Number(body.amountCents) || 0,
    application_fee_currency: currency as string,
  });
  if (error || !data) {
    res.status(500).json({ error: error?.message ?? "Failed to save the application fee" });
    return;
  }
  const fee = feeConfigFromRow(data as Record<string, unknown>)!;
  res.json({ fee });
});

// ─── Admin: admission details (email content) ───────────────────────────────
router.put("/admissions/settings/details", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;

  const { details, errors } = sanitizeAdmissionDetails(req.body);
  if (errors.length) {
    res.status(400).json({ error: errors[0], errors });
    return;
  }
  const { data, error } = await upsertSettings(schoolId, req.userId, detailsToRow(details));
  if (error || !data) {
    res.status(500).json({ error: error?.message ?? "Failed to save admission details" });
    return;
  }
  res.json({ details: detailsFromRow(data as Record<string, unknown>) });
});

// ─── Admin: per-program overrides ───────────────────────────────────────────
router.put("/admissions/programs/:programId", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  const programId = paramId(req.params.programId);

  const { data: program } = await supabaseAdmin.from("programs").select("id").eq("id", programId).eq("school_id", schoolId).maybeSingle();
  if (!program) {
    res.status(404).json({ error: "Program not found" });
    return;
  }

  const body = req.body as { applicationFeeCents?: unknown; congratsMessage?: unknown; nextSteps?: unknown };
  const feeErr = validateProgramFeeOverride(body.applicationFeeCents);
  if (feeErr) {
    res.status(400).json({ error: feeErr });
    return;
  }
  const message = typeof body.congratsMessage === "string" ? body.congratsMessage.trim().slice(0, LIMITS.message) : "";
  let nextSteps: NextStep[] | null = null;
  if (Array.isArray(body.nextSteps) && body.nextSteps.length > 0) {
    const { details, errors } = sanitizeAdmissionDetails({ nextSteps: body.nextSteps });
    if (errors.length) {
      res.status(400).json({ error: errors[0], errors });
      return;
    }
    nextSteps = details.nextSteps;
  }
  const applicationFeeCents = (body.applicationFeeCents as number | null | undefined) ?? null;

  if (applicationFeeCents === null && !message && !nextSteps) {
    must(await supabaseAdmin.from("program_admission_settings").delete().eq("program_id", programId).eq("school_id", schoolId));
    res.json({ override: null });
    return;
  }

  const { data, error } = await supabaseAdmin
    .from("program_admission_settings")
    .upsert(
      {
        program_id: programId,
        school_id: schoolId,
        application_fee_cents: applicationFeeCents,
        congrats_message: message || null,
        next_steps: nextSteps,
        updated_by: req.userId ?? null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "program_id" }
    )
    .select()
    .single();
  if (error || !data) {
    res.status(500).json({ error: error?.message ?? "Failed to save program settings" });
    return;
  }
  res.json({
    override: {
      applicationFeeCents: data.application_fee_cents ?? null,
      congratsMessage: data.congrats_message ?? null,
      nextSteps: data.next_steps ?? null,
    },
  });
});

// ─── Admin: preview + test email ────────────────────────────────────────────
async function renderForAdmin(req: AuthenticatedRequest, schoolId: string) {
  const body = (req.body ?? {}) as { details?: unknown; programId?: string | null; programOverride?: { congratsMessage?: string | null; nextSteps?: NextStep[] | null } };
  const settings = await loadSchoolAdmissionSettings(schoolId);
  const base = body.details ? sanitizeAdmissionDetails(body.details).details : detailsFromRow(settings);

  // Preview and test email are in the admin's own language (they read them).
  const [{ data: school }, { data: me }, locale] = await Promise.all([
    supabaseAdmin.from("schools").select("name, logo_url").eq("id", schoolId).maybeSingle(),
    supabaseAdmin.from("profiles").select("email, first_name, last_name").eq("id", req.userId ?? "").maybeSingle(),
    recipientLocale(req.userId),
  ]);

  let programName: string | null = "Sample Programme";
  let tuition: Parameters<typeof renderAdmissionEmail>[0]["tuition"] = null;
  let details = base;
  if (body.programId) {
    const [{ data: program }, { data: plan }, { data: override }] = await Promise.all([
      supabaseAdmin.from("programs").select("name").eq("id", body.programId).eq("school_id", schoolId).maybeSingle(),
      supabaseAdmin.from("tuition_plans").select("*").eq("program_id", body.programId).eq("school_id", schoolId).maybeSingle(),
      supabaseAdmin.from("program_admission_settings").select("*").eq("program_id", body.programId).eq("school_id", schoolId).maybeSingle(),
    ]);
    if (program) {
      programName = program.name as string;
      const o = body.programOverride ?? (override ? { congratsMessage: override.congrats_message, nextSteps: override.next_steps } : null);
      details = applyProgramOverride(base, o as never);
      if (plan && (plan.amount_cents as number) > 0) {
        tuition = {
          amountCents: plan.amount_cents as number,
          currency: (plan.currency as string) || "usd",
          installmentCount: plan.allow_full_payment || !plan.allow_installments ? 1 : (plan.installment_count as number),
          flexible: plan.installment_mode === "flexible" && plan.allow_installments !== false,
          pricingNote: (plan.pricing_note as string | null) ?? null,
          url: `${APP_URL}${linkWithSchool("/dashboard/student/tuition", schoolId)}`,
        };
      }
    }
  }

  const rendered = renderAdmissionEmail({
    details,
    studentName: me ? [me.first_name, me.last_name].filter(Boolean).join(" ") || "Amara Okafor" : "Amara Okafor",
    programName,
    school: { name: (school?.name as string) ?? "Your school", logoUrl: (school?.logo_url as string | null) ?? null },
    tuition,
    account: { url: signInUrl(), kind: "sign_in", email: (me?.email as string | null) ?? null },
    locale,
  });
  return { rendered, to: (me?.email as string | null) ?? null };
}

router.post("/admissions/settings/preview", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  const { rendered } = await renderForAdmin(req, schoolId);
  res.json({ subject: rendered.subject, html: rendered.html });
});

router.post("/admissions/settings/test-email", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  const { rendered, to } = await renderForAdmin(req, schoolId);
  if (!to) {
    res.status(400).json({ error: "Your account has no email address" });
    return;
  }
  try {
    await sendEmailOrThrow(to, `[Test] ${rendered.subject}`, rendered.html, rendered.text);
    res.json({ sent: true, to });
  } catch (err: any) {
    res.status(502).json({ error: err?.message ?? "Could not send the test email" });
  }
});

// ─── Applicant / admin: application status page ─────────────────────────────
export async function loadApplicationFor(req: AuthenticatedRequest, res: Response, mode: "applicant" | "admin" | "either") {
  const id = paramId(req.params.id);
  const { data: app } = await supabaseAdmin.from("student_applications").select("*").eq("id", id).maybeSingle();
  if (!app) {
    res.status(404).json({ error: "Application not found" });
    return null;
  }
  const isOwner = app.applicant_id === req.userId;
  const isSchoolAdmin = isAdmin(req) && (req.userRole === "super_admin" || app.school_id === req.schoolId);
  const ok = mode === "applicant" ? isOwner : mode === "admin" ? isSchoolAdmin : isOwner || isSchoolAdmin;
  if (!ok) {
    res.status(403).json({ error: "Forbidden" });
    return null;
  }
  return { app: app as Record<string, unknown>, isOwner, isSchoolAdmin };
}

/** What the applicant still has to complete, also when they applied by e-mail with an account of their own. */
async function missingOf(app: Record<string, unknown>) {
  const accountId = (app.applicant_id as string | null) ?? (app.applicant_email ? ((await findAccountByEmail(app.applicant_email as string))?.id ?? null) : null);
  return missingForApplication(app, accountId);
}

async function summarize(app: Record<string, unknown>, includeAdminFields: boolean) {
  const schoolId = app.school_id as string;
  const programId = (app.program_id as string | null) ?? null;
  const [{ data: school }, { data: program }, { data: plan }, { data: selections }] = await Promise.all([
    supabaseAdmin.from("schools").select("name, slug, logo_url").eq("id", schoolId).maybeSingle(),
    programId ? supabaseAdmin.from("programs").select("id, name").eq("id", programId).maybeSingle() : Promise.resolve({ data: null }),
    programId
      ? supabaseAdmin.from("tuition_plans").select("*").eq("program_id", programId).eq("school_id", schoolId).maybeSingle()
      : Promise.resolve({ data: null }),
    supabaseAdmin.from("application_course_selections").select("course_id, courses ( id, title )").eq("application_id", app.id as string),
  ]);
  const [stripe, zelle, payment, closed] = await Promise.all([loadStripeReadiness(schoolId), zelleOn(schoolId), loadAdmissionPayment(app.id as string).catch(() => null), nothingToPayFor(app)]);
  // Closed since they applied, and not decided, or gone altogether: nothing is asked for now.
  const askPayment = !!payment && isPayable(payment, app.status) && !(closed && (!payment.accepted_at || (await nothingToPayFor(app, true))));
  return {
    id: app.id,
    status: app.status,
    createdAt: app.created_at,
    paymentOptions: { card: stripe.view.ready, zelle: zelle && ((app.fee_currency as string | null) ?? "usd").toLowerCase() === "usd" },
    updatedAt: app.updated_at,
    schoolId,
    schoolName: school?.name ?? null,
    schoolSlug: school?.slug ?? null,
    schoolLogoUrl: school?.logo_url ?? null,
    programId,
    programName: (program as { name?: string } | null)?.name ?? null,
    // The program closed and the school hasn't decided: the school still can, but there is nothing to pay.
    programClosed: !!closed && app.kind !== "enrollment" && app.status !== "rejected",
    // The same of a stand-alone course: it is gone, or its school is closed.
    noLongerAvailable: !!closed && app.kind === "enrollment" && app.status !== "rejected",
    price: mapPrice(plan as Record<string, unknown> | null),
    courses: ((selections ?? []) as { course_id: string; courses?: { id: string; title: string } | { id: string; title: string }[] | null }[])
      .map((s) => (Array.isArray(s.courses) ? s.courses[0] : s.courses))
      .filter(Boolean),
    fee: {
      status: (app.fee_status as string | undefined) ?? "not_required",
      amountCents: (app.fee_amount_cents as number | null) ?? null,
      currency: (app.fee_currency as string | null) ?? null,
      paidAt: app.fee_paid_at ?? null,
      waivedAt: app.fee_waived_at ?? null,
    },
    // What completes the admission (admission-payments.sql), and how it can be paid.
    admissionPayment: payment
      ? { ...(includeAdminFields ? adminPayment(payment, app.status) : publicPayment(payment, app.status)), payable: askPayment, ways: askPayment ? await paymentWays(payment) : null }
      : null,
    // A stand-alone course enrollment (standalone-enrollment.sql): its course and how it's paid.
    kind: (app.kind as string | undefined) ?? "application",
    enrollment: await describeEnrollment(app),
    ...(includeAdminFields
      ? {
          feeWaivedBy: app.fee_waived_by ?? null,
          // What they still have to complete first (null: nothing, or it couldn't be read; approving asks again).
          prerequisite: ["approved", "rejected"].includes(String(app.status)) || app.prerequisite_state === "approved" ? null : publicPrerequisite((await missingOf(app).catch(() => []))[0]),
          feeWaiverReason: app.fee_waiver_reason ?? null,
          congratsEmail: {
            status: app.congrats_email_status ?? null,
            sentAt: app.congrats_email_sent_at ?? null,
            error: app.congrats_email_error ?? null,
          },
        }
      : {}),
  };
}

router.get("/applications/:id/summary", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const loaded = await loadApplicationFor(req, res, "either");
  if (!loaded) return;
  res.json(await summarize(loaded.app, loaded.isSchoolAdmin));
});

// ─── Applicant: pay the application fee ─────────────────────────────────────
/**
 * Starts Stripe Checkout for an application's unpaid fee on the school's own
 * Stripe account. Shared by the signed-in applicant and the guest status page.
 */
/** A declined enrollment or rejected application: nothing is paid, marked or waived for it. */
const DECLINED = { code: "declined", error: "This was declined, so there is nothing to pay. Contact the school if you think this is a mistake." };

async function startFeeCheckout(app: Record<string, unknown>, res: Response, urls: { success: string; cancel: string }): Promise<void> {
  if (app.status === "rejected") {
    res.status(409).json(DECLINED);
    return;
  }
  if (app.fee_status !== "awaiting_payment") {
    res.status(400).json({ error: app.fee_status === "paid" ? "This application fee is already paid." : "No application fee is due." });
    return;
  }
  const closed = await nothingToPayFor(app);
  if (closed) {
    res.status(409).json(closed);
    return;
  }
  if (!isStripeConfigured()) {
    res.status(503).json({ code: "card_unavailable", error: "Online payment isn't available yet. Contact the school." });
    return;
  }
  const { data: school } = await supabaseAdmin
    .from("schools")
    .select("name, stripe_connect_account_id, stripe_connect_charges_enabled")
    .eq("id", app.school_id as string)
    .maybeSingle();
  if (!school?.stripe_connect_account_id || !school.stripe_connect_charges_enabled) {
    res.status(503).json({ code: "card_unavailable", error: "This school can't take online payments right now. Contact the school." });
    return;
  }

  const amount = app.fee_amount_cents as number;
  const currency = ((app.fee_currency as string) || "usd").toLowerCase();
  const enrollment = app.kind === "enrollment";
  const meta: Record<string, string> = { type: "application_fee", applicationId: app.id as string, schoolId: app.school_id as string, ...(enrollment ? { kind: "enrollment" } : {}) };
  const productName = enrollment ? await enrollmentLineName(app) : `Application fee - ${String(school.name ?? "School").slice(0, 200)}`;
  const fresh = async () =>
    (must(await supabaseAdmin.from("student_applications").select("status, fee_status, fee_stripe_session_id, fee_stripe_payment_intent_id").eq("id", app.id as string).maybeSingle()) ?? {}) as Record<string, unknown>;
  try {
    // One open checkout per fee: a second tab (or a second click after the
    // first page was left open) closes the earlier one, so it can't be paid
    // twice; a payment already made there is waited for (lib/checkoutGuard.ts).
    const made = await withSingleCheckout({
      lockKey: `fee:${app.id as string}`,
      stripeAccount: school.stripe_connect_account_id as string,
      stillDue: async () => {
        const f = await fresh();
        return f.fee_status === "awaiting_payment" && f.status !== "rejected";
      },
      currentSessionId: async () => ((await fresh()).fee_stripe_session_id as string | null) ?? null,
      isRecorded: async (pi) => (await fresh()).fee_stripe_payment_intent_id === pi,
      create: () =>
        getStripe().checkout.sessions.create(
          {
            mode: "payment",
            line_items: [{ price_data: { currency, product_data: { name: productName }, unit_amount: amount }, quantity: 1 }],
            client_reference_id: app.id as string,
            metadata: meta,
            payment_intent_data: { metadata: meta },
            success_url: urls.success,
            cancel_url: urls.cancel,
          },
          { stripeAccount: school.stripe_connect_account_id as string }
        ),
      store: async (session) => {
        // Not given out unless it is noted: the next one couldn't close it, and both could be paid.
        must(await supabaseAdmin.from("student_applications").update({ fee_stripe_session_id: session.id }).eq("id", app.id as string));
      },
    });
    if (!made.ok) {
      res.status(made.code === "nothing_due" ? 400 : 409).json(
        made.code === "nothing_due"
          ? { error: "This is already paid." }
          : made.code === "payment_pending"
          ? { code: "payment_pending", error: "A bank payment for this is still being processed (this can take a few days). You can pay again only if it fails." }
          : { code: "payment_processing", error: "A payment for this is already going through. Refresh this page in a minute." }
      );
      return;
    }
    const session = made.session;
    res.json({ url: session.url });
  } catch (err: any) {
    logger.error({ err }, "[admissions] failed to start application fee checkout");
    res.status(500).json({ error: err?.message ?? "Failed to start checkout" });
  }
}

router.post("/applications/:id/fee-checkout", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const loaded = await loadApplicationFor(req, res, "applicant");
  if (!loaded) return;
  const { app } = loaded;
  await startFeeCheckout(app, res, {
    success: `${APP_URL}/applications/${app.id}?checkout=success`,
    cancel: `${APP_URL}/applications/${app.id}?checkout=cancelled`,
  });
});

/**
 * After the redirect back from Stripe, the webhook may not have arrived yet.
 * This asks Stripe directly about the session we created (on the school's
 * own account) and applies exactly the same checks as the webhook.
 */
export async function confirmFeeCheckout(app: Record<string, unknown>): Promise<string> {
  if (app.fee_status !== "awaiting_payment" || !app.fee_stripe_session_id || !isStripeConfigured()) {
    return (app.fee_status as string | undefined) ?? "not_required";
  }
  const { data: school } = await supabaseAdmin
    .from("schools")
    .select("stripe_connect_account_id")
    .eq("id", app.school_id as string)
    .maybeSingle();
  const account = (school?.stripe_connect_account_id as string | null) ?? null;
  if (!account) return app.fee_status as string;
  try {
    const session = await getStripe().checkout.sessions.retrieve(app.fee_stripe_session_id as string, undefined, { stripeAccount: account });
    if (app.kind === "enrollment") {
      // The same path as the webhook: marks it paid once and enrols.
      await onEnrollmentFeeSession(account, session);
      const { data: fresh } = await supabaseAdmin.from("student_applications").select("fee_status").eq("id", app.id as string).maybeSingle();
      return (fresh?.fee_status as string | undefined) ?? (app.fee_status as string);
    }
    const decision = evaluateApplicationFeeSession({
      eventAccount: account,
      session: {
        id: session.id,
        payment_status: session.payment_status,
        amount_total: session.amount_total,
        currency: session.currency,
        metadata: (session.metadata as Record<string, string>) ?? null,
      },
      application: app as never,
      schoolAccountId: account,
    });
    if (decision.action === "mark_paid") {
      // The same "paid" path as the webhook (whichever gets here first): it
      // records how it was paid and tells the school's admins once. Writing
      // the row here left the method empty and, since the webhook then took
      // it for a replay, nobody was told a paid application was waiting.
      await markApplicationFeePaid(app.id as string, {
        method: "stripe",
        stripeSessionId: session.id,
        stripePaymentIntentId: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null,
      });
      return "paid";
    }
  } catch (err) {
    logger.warn({ err }, "[admissions] could not confirm application fee session");
  }
  return app.fee_status as string;
}

/**
 * Before an admin records the fee as received outside the app, or waives it:
 * a card payment Stripe hasn't told us of yet (a late or lost webhook, a
 * payer who closed the page) is recorded first, as what it is. Without this
 * the card money was booked as Zelle, or the fee as waived, and a later
 * refund in Stripe had nothing to come off.
 */
async function paidByCardMeanwhile(app: Record<string, unknown>, res: Response): Promise<boolean> {
  if (app.fee_status !== "awaiting_payment" || !app.fee_stripe_session_id) return false;
  if ((await confirmFeeCheckout(app)) !== "paid") return false;
  res.status(409).json({ code: "paid_by_card", error: "This was paid by card a moment ago, and is now recorded as paid. Refresh to see it. If money also arrived another way, send it back." });
  return true;
}

router.post("/applications/:id/fee-checkout/confirm", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const loaded = await loadApplicationFor(req, res, "applicant");
  if (!loaded) return;
  res.json({ feeStatus: await confirmFeeCheckout(loaded.app) });
});

// ─── Guest applicant: the private status page (apply-first-join.sql) ────────
// The token comes from the link in the "application received" email (or the
// submit response); only its SHA-256 is stored. A wrong or malformed token
// answers the same 404 as a missing application. Rate-limited per IP in app.ts.

export async function loadGuestApplication(req: AuthenticatedRequest, res: Response): Promise<Record<string, unknown> | null> {
  const token = (req.body as { token?: unknown } | undefined)?.token;
  if (!isTokenShaped(token)) {
    res.status(404).json({ code: "not_found", error: "This link isn't valid. Use the link from your application email." });
    return null;
  }
  const { data, error } = await supabaseAdmin
    .from("student_applications")
    .select("*")
    .eq("status_token_hash", sha256Hex(token))
    .maybeSingle();
  if (error && guestSetupMissing(error)) {
    res.status(503).json(GUEST_SETUP_ERROR);
    return null;
  }
  if (!data) {
    res.status(404).json({ code: "not_found", error: "This link isn't valid. Use the link from your application email." });
    return null;
  }
  res.setHeader("Cache-Control", "no-store");
  return data as Record<string, unknown>;
}

router.post("/guest-applications/status", async (req: AuthenticatedRequest, res): Promise<void> => {
  const app = await loadGuestApplication(req, res);
  if (!app) return;
  const [summary, sponsor, zelleSettings, payment] = await Promise.all([
    summarize(app, false),
    app.sponsored === true ? loadSponsor(app.id as string).catch(() => null) : null,
    loadZelleSettings(app.school_id as string).catch(() => null),
    getSchoolPaymentInfo(app.school_id as string).catch(() => null),
  ]);
  const zelle = zelleSettings ? publicZelle(zelleSettings) : null;
  const usd = ((app.fee_currency as string | null) ?? "usd").toLowerCase() === "usd";
  res.json({
    ...summary,
    reference: applicationReference(app.id as string),
    applicant: {
      firstName: (app.applicant_first_name as string | null) ?? null,
      lastName: (app.applicant_last_name as string | null) ?? null,
      email: (app.applicant_email as string | null) ?? null,
      emailVerified: !!app.email_verified_at,
    },
    // Made by a sponsor: this page is theirs, not the student's.
    sponsorship: sponsor ? { firstName: sponsor.first_name, lastName: sponsor.last_name, email: sponsor.email, percent: sponsor.percent, confirmed: !!sponsor.contacted_at } : null,
    // Admitted: their account exists and the congratulations email went to this address.
    accountReady: !!app.applicant_id && app.status === "approved",
    // How to pay a fee that is due: card (Stripe), the school's Zelle, and/or its own instructions.
    payment:
      app.fee_status === "awaiting_payment" && app.status !== "rejected" && !summary.programClosed && !summary.noLongerAvailable
        ? {
            zelle: zelle && usd ? zelle : null,
            instructions: payment?.paymentInstructions ?? null,
          }
        : null,
  });
});

router.post("/guest-applications/fee-checkout", async (req: AuthenticatedRequest, res): Promise<void> => {
  const app = await loadGuestApplication(req, res);
  if (!app) return;
  // The token stays out of the return URL: the status page keeps it in this tab.
  await startFeeCheckout(app, res, {
    success: `${APP_URL}/applications/status?checkout=success`,
    cancel: `${APP_URL}/applications/status?checkout=cancelled`,
  });
});

router.post("/guest-applications/fee-checkout/confirm", async (req: AuthenticatedRequest, res): Promise<void> => {
  const app = await loadGuestApplication(req, res);
  if (!app) return;
  res.json({ feeStatus: await confirmFeeCheckout(app) });
});

// ─── Admin: a fee paid outside the app (e.g. Zelle with no report) ──────────
// Marks an unpaid application fee as received by Zelle, with an optional
// reference. Applicants without an account can't file a Zelle report, so
// the school confirms their payment here once it reaches its bank.
router.post("/applications/:id/fee-received", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const loaded = await loadApplicationFor(req, res, "admin");
  if (!loaded) return;
  const { app } = loaded;
  if (await refuseOwnRecord(req, res, app.applicant_id as string | null)) return;
  if (app.status === "rejected") {
    res.status(409).json({ code: "declined", error: "This was declined, so its fee can't be marked as received. If money arrived, refund it from your bank." });
    return;
  }
  if (app.fee_status !== "awaiting_payment") {
    res.status(400).json({ error: "There's no unpaid application fee to mark as received." });
    return;
  }
  if (await paidByCardMeanwhile(app, res)) return;
  const rawRef = (req.body as { reference?: unknown } | undefined)?.reference;
  const reference = typeof rawRef === "string" ? rawRef.trim().slice(0, 64) || null : null;
  let updated: Awaited<ReturnType<typeof markApplicationFeePaid>>;
  try {
    updated = await markApplicationFeePaid(app.id as string, { method: "zelle", reference, notifyAdmins: false });
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Could not record the payment" });
    return;
  }
  if (!updated) {
    res.status(409).json({
      error: app.kind === "enrollment"
        ? "This enrollment was paid (or the payment waived) in the meantime. If Zelle money also arrived, refund it from your bank."
        : "The fee was paid or waived in the meantime. Refresh to see it.",
    });
    return;
  }
  // An enrollment: the money goes in the ledger and the student is enrolled.
  let enrollment: Awaited<ReturnType<typeof afterEnrollmentFeePaid>> = null;
  if (app.kind === "enrollment") {
    enrollment = await afterEnrollmentFeePaid(app.id as string, {
      amountCents: Number(app.fee_amount_cents ?? 0),
      currency: ((app.fee_currency as string | null) ?? "usd").toLowerCase(),
      method: "zelle",
      reference: reference ?? applicationReference(app.id as string),
      recordedBy: req.userId ?? null,
    }, req.userId ?? null);
  }
  logPlatformAction({
    action: "applications.fee_received",
    performedBy: req.userId,
    targetType: "application",
    targetId: app.id as string,
    metadata: { schoolId: app.school_id, method: "zelle", reference },
  });
  const { data: fresh } = await supabaseAdmin.from("student_applications").select("*").eq("id", app.id as string).maybeSingle();
  const summary = await summarize((fresh as Record<string, unknown> | null) ?? app, true);
  if (enrollment && (enrollment.outcome === "blocked" || enrollment.outcome === "error")) {
    // Paid, but not enrolled: the admin sees why (and can decline and refund).
    res.status(409).json({ ...summary, code: enrollment.code, error: enrollment.error });
    return;
  }
  res.json(summary);
});

// ─── Admin: waive the fee ───────────────────────────────────────────────────
router.post("/applications/:id/waive-fee", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const loaded = await loadApplicationFor(req, res, "admin");
  if (!loaded) return;
  const { app } = loaded;
  if (await refuseOwnRecord(req, res, app.applicant_id as string | null)) return;
  if (app.status === "rejected") {
    res.status(409).json({ code: "declined", error: "This was declined. Re-open it before waiving its fee." });
    return;
  }
  if (app.fee_status !== "awaiting_payment") {
    res.status(400).json({ error: "There's no unpaid application fee to waive." });
    return;
  }
  if (await paidByCardMeanwhile(app, res)) return;
  const reason = typeof (req.body as { reason?: unknown })?.reason === "string" ? ((req.body as { reason: string }).reason.trim().slice(0, 500) || null) : null;
  const { data, error } = await supabaseAdmin
    .from("student_applications")
    .update({ fee_status: "waived", fee_waived_by: req.userId, fee_waived_at: new Date().toISOString(), fee_waiver_reason: reason })
    .eq("id", app.id as string)
    .eq("fee_status", "awaiting_payment")
    .select()
    .maybeSingle();
  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }
  if (!data) {
    res.status(409).json({ error: "The fee was paid or waived in the meantime. Refresh to see it." });
    return;
  }
  // A card page left open could still take the money.
  await closeApplicationCheckout(data as Record<string, unknown>);
  // An enrollment with nothing left to pay now: enrolled.
  if (app.kind === "enrollment") {
    const done = await completeEnrollment(app.id as string, { actorId: req.userId ?? null });
    const { data: fresh } = await supabaseAdmin.from("student_applications").select("*").eq("id", app.id as string).maybeSingle();
    const summary = await summarize((fresh as Record<string, unknown> | null) ?? (data as Record<string, unknown>), true);
    if (done.outcome === "blocked" || done.outcome === "error") {
      res.status(409).json({ ...summary, code: done.code, error: done.error });
      return;
    }
    res.json(summary);
    return;
  }
  res.json(await summarize(data as Record<string, unknown>, true));
});

// ─── Admin: resend the congratulations email ────────────────────────────────
router.post("/applications/:id/resend-congratulations", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const loaded = await loadApplicationFor(req, res, "admin");
  if (!loaded) return;
  if (loaded.app.status !== "approved") {
    res.status(400).json({ error: "Only approved applications get a congratulations email." });
    return;
  }
  const result = await sendCongratulationsEmail(loaded.app);
  const { data: refreshed } = await supabaseAdmin.from("student_applications").select("*").eq("id", loaded.app.id as string).maybeSingle();
  const admission = await describeAdmission((refreshed as Record<string, unknown> | null) ?? loaded.app);
  res
    .status(result.status === "sent" ? 200 : 502)
    .json({ congratsEmail: result, admission, ...(result.error ? { error: result.error } : {}) });
});

/** An approved application of the admin's own school (super admins: any). */
async function loadApprovedForAdmin(req: AuthenticatedRequest, res: Response) {
  const loaded = await loadApplicationFor(req, res, "admin");
  if (!loaded) return null;
  if (loaded.app.status !== "approved") {
    res.status(409).json({ code: "not_approved", error: "This application hasn't been approved yet." });
    return null;
  }
  return loaded.app;
}

// ─── Admin: what approval did ───────────────────────────────────────────────
router.get("/applications/:id/admission", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const app = await loadApprovedForAdmin(req, res);
  if (!app) return;
  res.json({ admission: await describeAdmission(app) });
});

// ─── Admin: the congratulations email as sent ───────────────────────────────
router.get("/applications/:id/congratulations-email", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const app = await loadApprovedForAdmin(req, res);
  if (!app) return;
  res.setHeader("Cache-Control", "no-store");
  res.json(await congratulationsEmailPreview(app));
});

// ─── Admin: a fresh account link to share by hand (WhatsApp, SMS) ───────────
// Only for a student of the admin's own school. A password set-up link is
// only ever made for a student account that hasn't set up its sign-in yet;
// anyone else gets the plain sign-in page link, which grants nothing.
// Making a set-up link replaces the one in the email.
router.post("/applications/:id/account-link", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const app = await loadApprovedForAdmin(req, res);
  if (!app) return;
  const { data: applicant } = await supabaseAdmin
    .from("profiles")
    .select("id, email, role, school_id, first_name, last_name")
    .eq("id", app.applicant_id as string)
    .maybeSingle();
  // The link is for the account as it is now: still a member of this school
  // (school_memberships; the profile row is only where they work right now,
  // so a student working in another of their schools was refused). One that
  // has left the school gets nothing.
  let roleHere: string | null;
  let elsewhere: string[];
  try {
    roleHere = applicant ? await schoolRoleOf(applicant.id as string, app.school_id as string) : null;
    elsewhere = applicant && roleHere ? await otherSchoolsOf(applicant.id as string, app.school_id as string) : [];
  } catch {
    tenantLookupFailed(res);
    return;
  }
  if (!applicant || !roleHere) {
    res.status(409).json({ code: "not_in_school", error: "This applicant's account no longer belongs to this school." });
    return;
  }
  // A set-up link signs the account in, so it is only ever made for a
  // student who belongs to no other school (whose admins have a say too).
  const email = ((applicant.email as string | null) ?? "").trim();
  if (!email) {
    res.status(409).json({ code: "no_email", error: "The applicant has no email address on file." });
    return;
  }
  const link = await accountLinkFor(applicant.id as string, email, { allowSetUp: roleHere === "student" && elsewhere.length === 0 });
  logPlatformAction({
    action: "applications.account_link_copied",
    performedBy: req.userId,
    targetType: "user",
    targetId: applicant.id as string,
    targetName: [applicant.first_name, applicant.last_name].filter(Boolean).join(" ") || (applicant.id as string),
    metadata: { applicationId: app.id, schoolId: app.school_id, kind: link.kind },
  });
  res.setHeader("Cache-Control", "no-store");
  res.json({
    kind: link.kind,
    url: link.url,
    fallbackUrl: link.fallbackUrl,
    expiresInHours: link.expiresInHours,
    email,
    ...(link.warning ? { warning: link.warning } : {}),
  });
});

export default router;
