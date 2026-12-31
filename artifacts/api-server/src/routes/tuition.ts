import { learnerIdOf } from "../lib/assistContext";
import { refuseOwnRecord } from "../lib/ownRecords";
import { schoolToday } from "../lib/schoolDay";
import { appUrl } from "../lib/appUrl";
import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { getStripe, isStripeConfigured } from "../lib/stripe";
import { isFeatureEnabled, requireSchoolFeature } from "../lib/featureFlags";
import { schoolRoleOf, tenantLookupFailed } from "../lib/tenant";
import { buildFlexibleInstallmentRow, buildInstallmentRows, isFlexiblePlan } from "../lib/programTuition";
import { isSupportedCurrency } from "../lib/admissions";
import { recordInstallmentPayment, remainingForInstallment } from "../lib/tuitionLedgerHooks";
import { EntryExistsError, hasChargeKind, hasFlexibleInstallments, loadStudentLedger, loadStudentLedgers, syncStudentStatuses } from "../lib/tuitionLedger";
import { must } from "../lib/must";
import { namedUuid } from "../lib/namedUuid";
import { formatMoney, MAX_MONEY_CENTS } from "../lib/tuitionLedgerCore";
import { FEE_EMPTY, includedFeeProblem, isNothingTyped, loadRegistrationFees, MIN_FEE_CENTS, resolveRegistrationFee, saveRegistrationFee } from "../lib/enrollmentCharges";
import { supabaseTuitionRepo } from "../lib/admissionApproval";
import { logger } from "../lib/logger";
import { inTurn, withSingleCheckout } from "../lib/checkoutGuard";
import { isDevelopment } from "../lib/runMode";
import { finishCharge } from "../lib/chargeInstallments";

const router: IRouter = Router();

// Prices, the school-wide charge list and "Mark paid" are accounting: school
// admins (and super admin) only, like every Accounting route. Teachers used
// to pass here too, although no teacher screen uses these routes: a teacher
// could change their school's prices, list every student's tuition, and mark
// a student's tuition paid (a manual payment in the books).
const isPlatformStaff = (role: string | null | undefined) => role === "super_admin" || role === "platform_supervisor";

function canManageTuition(role: string | undefined): boolean {
  return role === "admin" || role === "super_admin";
}

/** Largest number of fixed installments a plan may have (monthly: 10 years). */
const MAX_INSTALLMENTS = 120;
/** Smallest card payment toward a flexible balance (or the rest, when less is left). */
const MIN_FLEXIBLE_CARD_CENTS = 100;
/**
 * Smallest installment a plan may produce (Stripe's card minimum is about
 * 0.50 in every supported currency). A plan of 1.00 in 3, or 5.00 in 120,
 * made installments nobody could pay by card.
 */
export const MIN_INSTALLMENT_CENTS = 50;

/** The smallest installment a priced plan would bill (0 for a free plan). */
function smallestInstallment(amountCents: number, opts: { flexible: boolean; allowFull: boolean; allowInstallments: boolean; count: number }): number {
  if (amountCents <= 0) return 0;
  if (!opts.flexible && opts.allowInstallments) return Math.floor(amountCents / Math.max(2, opts.count));
  return amountCents;
}

function tooSmallError(amountCents: number, count: number | null) {
  return {
    code: "installment_too_small",
    minCents: MIN_INSTALLMENT_CENTS,
    error: count
      ? `Each installment would be less than 0.50 (${amountCents / 100} in ${count}). Use fewer installments or a higher price.`
      : "A price must be at least 0.50.",
  };
}

/**
 * The live program a course belongs to (same school, not being deleted), or
 * null for a stand-alone course. Its tuition is the program's: a price of
 * its own would never be charged on enrolment (lib/enrollment.ts) and, where
 * a student could still start it, would bill them on top of the program.
 */
async function liveProgramOfCourse(courseId: string, schoolId: string): Promise<string | null> {
  const course = must(await supabaseAdmin.from("courses").select("program_id, school_id").eq("id", courseId).maybeSingle());
  const programId = (course?.program_id as string | null | undefined) ?? null;
  if (!course || course.school_id !== schoolId || !programId) return null;
  const read = await supabaseAdmin.from("programs").select("id, school_id, deleted_at").eq("id", programId).maybeSingle();
  // program-soft-delete.sql not run yet: no deleted_at column.
  const program = read.error && /deleted_at/.test(read.error.message ?? "")
    ? must(await supabaseAdmin.from("programs").select("id, school_id").eq("id", programId).maybeSingle())
    : must(read);
  const row = program as { id: string; school_id: string; deleted_at?: string | null } | null;
  if (!row || row.school_id !== schoolId || row.deleted_at) return null;
  return row.id;
}

function mapPlan(p: Record<string, unknown>) {
  return {
    id: p.id,
    schoolId: p.school_id,
    courseId: p.course_id,
    programId: p.program_id,
    amountCents: p.amount_cents,
    currency: p.currency,
    allowFullPayment: p.allow_full_payment,
    allowInstallments: p.allow_installments,
    installmentCount: p.installment_count,
    // Before flexible-installments.sql every plan is fixed.
    installmentMode: p.installment_mode === "flexible" ? "flexible" : "fixed",
    balanceDueDate: (p.balance_due_date as string | null | undefined) ?? null,
    pricingNote: p.pricing_note ?? null,
    registrationIncluded: p.registration_included === true,
    createdAt: p.created_at,
  };
}

// ─── GET /tuition-plans?courseId=&programId= ─────────────────────────────────
router.get("/tuition-plans", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  // Only the fee setup screens read plans (staff, the same roles that save
  // them). Any student or parent could read every course's and program's
  // price, installment terms and internal pricing note. A student's own
  // charges come from GET /tuition/me/statement.
  const { courseId, programId } = req.query as { courseId?: string; programId?: string };
  if (!canManageTuition(req.userRole)) {
    // Everyone else (applicants on the apply page's tuition step) may read
    // the PUBLIC price of one published stand-alone course at a time — the
    // same price the school's public page shows. Never a whole listing, never
    // a draft course, a program course (priced by its program) or a deleted
    // or suspended school. Listing every plan stays staff-only.
    if (!courseId || programId || !/^[0-9a-f-]{36}$/i.test(String(courseId))) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const { data: course } = await supabaseAdmin
      .from("courses")
      .select("id, school_id, program_id, is_published")
      .eq("id", courseId)
      .maybeSingle();
    const c = course as { id: string; school_id: string; program_id: string | null; is_published: boolean | null } | null;
    if (!c || !c.is_published || c.program_id) {
      res.json([]);
      return;
    }
    const { data: school } = await supabaseAdmin
      .from("schools").select("is_active, deleted_at").eq("id", c.school_id).maybeSingle();
    const sch = school as { is_active: boolean | null; deleted_at: string | null } | null;
    if (!sch || sch.deleted_at || sch.is_active === false) {
      res.json([]);
      return;
    }
    const { data: plans, error: plansErr } = await supabaseAdmin
      .from("tuition_plans").select("*").eq("school_id", c.school_id).eq("course_id", c.id);
    if (plansErr) {
      res.status(500).json({ error: "Could not load the price." });
      return;
    }
    res.json((plans ?? []).map((p) => {
      const { schoolId: _s, createdAt: _c, ...pub } = mapPlan(p);
      return pub;
    }));
    return;
  }
  // No school, no prices.
  if (!req.schoolId) {
    res.json([]);
    return;
  }

  let query = supabaseAdmin.from("tuition_plans").select("*").eq("school_id", req.schoolId ?? "");
  if (courseId) query = query.eq("course_id", courseId);
  if (programId) query = query.eq("program_id", programId);

  const { data, error } = await query;
  if (error) {
    logger.error({ err: error }, "accounting: query failed");
    res.status(500).json({ error: "Could not load the figures. Try again in a moment." });
    return;
  }

  res.json((data ?? []).map(mapPlan));
});

// ─── POST /tuition-plans — create or update the plan for a course/program ───
router.post("/tuition-plans", requireAuth, requireSchoolFeature("tuition"), async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!canManageTuition(req.userRole)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const { courseId, programId, amountCents, allowFullPayment, allowInstallments, installmentCount, currency, pricingNote, installmentMode, balanceDueDate, registrationIncluded, registrationFee } = req.body as {
    courseId?: string;
    programId?: string;
    amountCents?: number;
    allowFullPayment?: boolean;
    allowInstallments?: boolean;
    installmentCount?: number;
    currency?: string;
    pricingNote?: string | null;
    /** "fixed" (default: a set number of equal monthly payments) or "flexible" (any amounts, any number of times). */
    installmentMode?: string;
    /** Flexible only: optional "pay the whole balance by" date (YYYY-MM-DD). */
    balanceDueDate?: string | null;
    /** Programs only: the registration fee is part of this price, not on top. */
    registrationIncluded?: boolean;
    /** Programs only: this program's own registration fee, saved with the price (amountCents null = the school's). */
    registrationFee?: { amountCents?: number | null; currency?: string };
  };

  if ((!courseId && !programId) || (courseId && programId)) {
    res.status(400).json({ error: "Provide exactly one of courseId or programId" });
    return;
  }
  if (amountCents === undefined || amountCents < 0) {
    res.status(400).json({ error: "amountCents is required and must be >= 0" });
    return;
  }
  if (!allowFullPayment && !allowInstallments) {
    res.status(400).json({ error: "At least one payment option (full or installments) must be enabled" });
    return;
  }
  if (!Number.isInteger(amountCents) || amountCents > MAX_MONEY_CENTS) {
    res.status(400).json({ error: "amountCents must be a whole number of cents, at most 10,000,000.00", code: "invalid_amount" });
    return;
  }
  if (currency !== undefined && !isSupportedCurrency(currency)) {
    res.status(400).json({ error: "Unsupported currency" });
    return;
  }
  if (pricingNote !== undefined && pricingNote !== null && (typeof pricingNote !== "string" || pricingNote.length > 200)) {
    res.status(400).json({ error: "Pricing note must be 200 characters or fewer" });
    return;
  }
  if (installmentMode !== undefined && installmentMode !== "fixed" && installmentMode !== "flexible") {
    res.status(400).json({ error: "installmentMode must be fixed or flexible" });
    return;
  }
  const flexible = installmentMode === "flexible";
  if (flexible && !allowInstallments) {
    res.status(400).json({ error: "Flexible payments are a kind of installments: turn installments on.", code: "flexible_needs_installments" });
    return;
  }
  // A fixed count is a whole number (fewer than 2 still becomes 2, as before);
  // a huge one would create that many rows for every student billed.
  if (allowInstallments && !flexible && installmentCount !== undefined && installmentCount !== null) {
    if (typeof installmentCount !== "number" || !Number.isInteger(installmentCount) || installmentCount > MAX_INSTALLMENTS) {
      res.status(400).json({ error: `The number of installments must be a whole number from 2 to ${MAX_INSTALLMENTS}.`, code: "installment_count" });
      return;
    }
  }
  let dueBy: string | null = null;
  if (balanceDueDate !== undefined && balanceDueDate !== null && balanceDueDate !== "") {
    if (!flexible) {
      res.status(400).json({ error: "A pay-by date is only for flexible installments.", code: "due_date_fixed" });
      return;
    }
    // A real calendar day (Date.parse would roll 2027-02-30 over to March).
    const realDay = typeof balanceDueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(balanceDueDate) && !Number.isNaN(Date.parse(balanceDueDate)) && new Date(`${balanceDueDate}T00:00:00Z`).toISOString().slice(0, 10) === balanceDueDate;
    if (!realDay || balanceDueDate < "2000-01-01" || balanceDueDate > "2100-12-31") {
      res.status(400).json({ error: "The pay-by date must be a date (YYYY-MM-DD).", code: "due_date_invalid" });
      return;
    }
    dueBy = balanceDueDate;
  }

  const scopeColumn = courseId ? "course_id" : "program_id";
  const scopeId = courseId ?? programId;

  // Verify the course/program actually belongs to the caller's own school —
  // otherwise a caller could target another school's course/program id
  // (discoverable via the public GET /courses/public endpoint) and hijack
  // or overwrite that school's tuition plan.
  const { data: scopeRow } = await supabaseAdmin
    .from(courseId ? "courses" : "programs")
    .select("school_id")
    .eq("id", scopeId as string)
    .maybeSingle();

  if (!scopeRow || scopeRow.school_id !== req.schoolId) {
    res.status(404).json({ error: courseId ? "Course not found" : "Program not found" });
    return;
  }
  // No installment below 0.50 (fixed: the even split; flexible or one payment: the whole price).
  {
    const count = allowInstallments && !flexible ? Math.max(2, (installmentCount as number | undefined) ?? 2) : 1;
    const least = smallestInstallment(amountCents, { flexible, allowFull: !!allowFullPayment, allowInstallments: !!allowInstallments, count });
    if (amountCents > 0 && least < MIN_INSTALLMENT_CENTS) {
      res.status(400).json(tooSmallError(amountCents, count > 1 ? count : null));
      return;
    }
  }

  // The program's registration fee, on the same form as its price.
  let fees: Awaited<ReturnType<typeof loadRegistrationFees>> = null;
  let feeToSave: { amountCents: number | null; currency: string } | null = null;
  if (registrationIncluded !== undefined || registrationFee !== undefined) {
    const own = registrationFee?.amountCents;
    const ownCurrency = String(registrationFee?.currency ?? currency ?? "usd").toLowerCase();
    if (!programId || (registrationIncluded !== undefined && typeof registrationIncluded !== "boolean") || (registrationFee !== undefined && (registrationFee === null || typeof registrationFee !== "object"))) {
      res.status(400).json({ error: "registrationIncluded and registrationFee are for programs" });
      return;
    }
    if (registrationFee !== undefined && isNothingTyped(own)) {
      res.status(400).json(FEE_EMPTY);
      return;
    }
    if (registrationFee !== undefined && own !== null && (typeof own !== "number" || !Number.isInteger(own) || own < 0 || own > MAX_MONEY_CENTS || !isSupportedCurrency(ownCurrency))) {
      res.status(400).json({ error: "The registration fee must be a whole number of cents (0 or more) in a supported currency.", code: "invalid_amount" });
      return;
    }
    if (typeof own === "number" && own > 0 && own < MIN_FEE_CENTS) {
      res.status(400).json({ code: "fee_below_minimum", error: "A fee must be 0 (no fee) or at least 0.50: card payments can't be smaller." });
      return;
    }
    fees = await loadRegistrationFees(req.schoolId ?? "");
    if ((fees === null || !(await hasChargeKind())) && (registrationFee !== undefined || registrationIncluded)) {
      res.status(503).json({ error: "Run fees-and-tuition.sql in the Supabase SQL editor first.", code: "migration_required" });
      return;
    }
    if (registrationFee !== undefined) feeToSave = { amountCents: own ?? null, currency: ownCurrency };
  }

  // School > program > course: a price saved on a course inside a program is
  // kept (as it always was) but never charged: enrolment bills the program
  // (lib/enrollment.ts) and POST /tuition-payments refuses it. The course
  // editor no longer offers one (it explains the program's price is used).

  // installment_mode / balance_due_date exist once flexible-installments.sql has run.
  const modeColumns = await hasFlexibleInstallments();
  if (flexible && !modeColumns) {
    res.status(503).json({ error: "Run flexible-installments.sql in the Supabase SQL editor first.", code: "migration_required" });
    return;
  }

  const existing = must(await supabaseAdmin
    .from("tuition_plans")
    .select("*")
    .eq(scopeColumn, scopeId as string)
    .eq("school_id", req.schoolId ?? "")
    .maybeSingle());

  // Part of the price: the fee must fit in it, and what's left must still split into payable installments.
  const included = !!programId && amountCents > 0 && (registrationIncluded ?? (existing?.registration_included === true));
  if (included) {
    const rows = (fees ?? (await loadRegistrationFees(req.schoolId ?? "")) ?? []).filter((f) => !feeToSave || f.program_id !== programId);
    const fee = feeToSave && feeToSave.amountCents !== null ? { amountCents: feeToSave.amountCents, currency: feeToSave.currency } : resolveRegistrationFee(rows, { programId });
    const problem = includedFeeProblem({ amountCents, currency: currency ?? (existing?.currency as string | undefined) ?? "usd" }, fee);
    if (problem) {
      res.status(400).json(problem);
      return;
    }
    const count = allowInstallments && !flexible ? Math.max(2, installmentCount ?? 2) : 1;
    if (smallestInstallment(amountCents - fee.amountCents, { flexible, allowFull: !!allowFullPayment, allowInstallments: !!allowInstallments, count }) < MIN_INSTALLMENT_CENTS) {
      res.status(400).json(tooSmallError(amountCents - fee.amountCents, count > 1 ? count : null));
      return;
    }
  }

  const row: Record<string, unknown> = {
    school_id: req.schoolId,
    course_id: courseId ?? null,
    program_id: programId ?? null,
    amount_cents: amountCents,
    // Flexible includes paying it all at once, and has no fixed count.
    allow_full_payment: flexible ? true : allowFullPayment ?? true,
    allow_installments: allowInstallments ?? false,
    installment_count: flexible ? 1 : allowInstallments ? Math.max(2, installmentCount ?? 2) : 1,
    created_by: req.userId,
    updated_at: new Date().toISOString(),
  };
  // Saving a plan replaces it in place (same id): students already billed
  // keep their charge and schedule, whichever mode they were billed under.
  if (modeColumns) {
    row.installment_mode = flexible ? "flexible" : "fixed";
    row.balance_due_date = flexible ? dueBy : null;
  }
  // Only sent when the caller set them, so older clients (course tuition
  // dialog) keep working on a database without the pricing_note column.
  if (currency !== undefined) row.currency = currency.toLowerCase();
  // Sent only by the program price form (registration-in-tuition.sql).
  if (programId && (registrationIncluded !== undefined || included)) row.registration_included = included;
  if (pricingNote !== undefined) row.pricing_note = pricingNote?.trim() ? pricingNote.trim() : null;

  const { data, error } = existing
    ? await supabaseAdmin
        .from("tuition_plans")
        .update(row)
        .eq("id", existing.id)
        .eq("school_id", req.schoolId ?? "")
        .select()
        .single()
    : await supabaseAdmin.from("tuition_plans").insert(row).select().single();

  if (error && /registration_included/.test(error.message ?? "")) {
    res.status(503).json({ error: "Run registration-in-tuition.sql in the Supabase SQL editor first.", code: "migration_required" });
    return;
  }
  if (error || !data) {
    logger.error({ err: error }, "tuition-plans: save failed");
    res.status(400).json({ error: "Failed to save tuition plan" });
    return;
  }

  if (feeToSave && fees) {
    const saved = await saveRegistrationFee({ schoolId: req.schoolId as string, rows: fees, programId, ...feeToSave, userId: req.userId });
    if (saved.error) {
      logger.error({ err: saved.error }, "tuition-plans: registration fee save failed");
      res.status(500).json({ error: "The price was saved, but not the registration fee. Try again." });
      return;
    }
  }

  res.status(201).json(mapPlan(data));
});

// DELETE /tuition-plans/:id: removed (never called by the web app).

function mapPayment(p: Record<string, unknown>, installments: Record<string, unknown>[]) {
  return {
    id: p.id,
    studentId: p.student_id,
    tuitionPlanId: p.tuition_plan_id,
    courseId: p.course_id,
    programId: p.program_id,
    amountCents: p.amount_cents,
    currency: p.currency,
    paymentMethod: p.payment_method,
    installmentCount: p.installment_count,
    status: p.status,
    provider: p.provider,
    createdAt: p.created_at,
    installments: installments.map((i) => ({
      id: i.id,
      installmentNumber: i.installment_number,
      amountCents: i.amount_cents,
      dueDate: i.due_date,
      status: i.status,
      paidAt: i.paid_at,
    })),
  };
}

// ─── POST /tuition-payments — student starts a payment for a plan ───────────
// Not enforced anywhere yet (doesn't gate enrollment/applications) -- this
// only records intent so the flow can be tested end-to-end before a real
// payment processor and the "must pay to enroll" condition are turned on.
router.post("/tuition-payments", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const { tuitionPlanId, paymentMethod } = req.body as { tuitionPlanId?: string; paymentMethod?: "full" | "installments" | "flexible" };

  if (!tuitionPlanId || (paymentMethod !== "full" && paymentMethod !== "installments" && paymentMethod !== "flexible")) {
    res.status(400).json({ error: "tuitionPlanId and paymentMethod ('full', 'installments' or 'flexible') are required" });
    return;
  }

  const { data: plan, error: planError } = await supabaseAdmin
    .from("tuition_plans")
    .select("*")
    .eq("id", tuitionPlanId)
    .single();

  if (planError || !plan) {
    res.status(404).json({ error: "Tuition plan not found" });
    return;
  }
  // A student could otherwise pass another school's plan id and create a
  // tuition_payments row scoped to that school with themselves as the
  // student — cross-tenant data pollution (and, once Stripe is wired up,
  // a real charge tied to someone else's tuition plan).
  // Only a student of the school, or an applicant to it, starts a charge on
  // their own account. A parent, teacher, staff member or admin clicking Pay
  // on the apply page used to put a tuition debt on their own account.
  // In the school they are working in, the role they are using is the one that counts.
  const callerRole = plan.school_id === req.schoolId && req.userRole
    ? req.userRole
    : await schoolRoleOf(req.userId, plan.school_id as string, ["student"]).catch(() => undefined);
  if (callerRole === undefined) {
    tenantLookupFailed(res);
    return;
  }
  let applicant = false;
  if (!callerRole && !isPlatformStaff(req.userRole)) {
    const { data: apps } = await supabaseAdmin
      .from("student_applications")
      .select("id")
      .eq("school_id", plan.school_id as string)
      .eq("applicant_id", req.userId ?? "")
      .neq("status", "rejected")
      .limit(1);
    applicant = (apps ?? []).length > 0;
  }
  if (callerRole !== "student" && !applicant) {
    res.status(403).json({
      code: callerRole || isPlatformStaff(req.userRole) ? "not_a_student" : "not_your_school",
      error: callerRole || isPlatformStaff(req.userRole) ? "Only a student (or an applicant) can start a tuition payment." : "This tuition plan does not belong to your school",
    });
    return;
  }
  // The plan's school, whichever school the caller is working in (an applicant may have none yet).
  if (!(await isFeatureEnabled(plan.school_id as string, "tuition"))) {
    res.status(403).json({ error: "This feature has been turned off for this school by the platform administrator." });
    return;
  }
  // A course inside a program is billed the program's tuition: a price left
  // on the course itself must not become a second charge.
  if (plan.course_id && (await liveProgramOfCourse(plan.course_id as string, plan.school_id as string))) {
    res.status(400).json({ error: "This course is part of a program: its tuition is the program's.", code: "program_course" });
    return;
  }
  // A flexible plan is always one charge for the whole amount, paid in any
  // amounts (paying it all at once included), whichever option was picked.
  const flexible = isFlexiblePlan(plan as { installment_mode?: string | null; allow_installments: boolean });
  if (paymentMethod === "flexible" && !flexible) {
    res.status(400).json({ error: "Flexible payment is not offered for this plan" });
    return;
  }
  if (!flexible && paymentMethod === "full" && !plan.allow_full_payment) {
    res.status(400).json({ error: "Full payment is not offered for this plan" });
    return;
  }
  if (!flexible && paymentMethod === "installments" && !plan.allow_installments) {
    res.status(400).json({ error: "Installment payment is not offered for this plan" });
    return;
  }

  const method = flexible ? "flexible" : paymentMethod;
  const installmentCount = method === "installments" ? plan.installment_count : 1;
  // A plan saved before the 0.50 rule: refuse the split rather than bill installments nobody can pay by card.
  if (method === "installments" && (plan.amount_cents as number) > 0 && Math.floor((plan.amount_cents as number) / Math.max(2, installmentCount as number)) < MIN_INSTALLMENT_CENTS) {
    res.status(400).json(tooSmallError(plan.amount_cents as number, installmentCount as number));
    return;
  }

  // Idempotent per (student, plan): the apply page only remembers the
  // payment it created in React state, so a reload (which is exactly what
  // a Stripe redirect back to the page is) followed by clicking Pay again
  // created a brand-new tuition_payments row + installments for the same
  // plan. The student could then be charged twice for one course, and the
  // accounting/balances view double-counted what they owed. Hand back the
  // existing payment instead — the caller already handles "next unpaid
  // installment" / "already fully paid" from there.
  const existingCharge = async () => {
    const existingPayment = must(await supabaseAdmin
      .from("tuition_payments")
      .select("*")
      .eq("student_id", req.userId ?? "")
      .eq("tuition_plan_id", plan.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle());
    if (!existingPayment) return null;
    await finishCharge(existingPayment.id as string);
    const existingInstallments = must(await supabaseAdmin
      .from("tuition_installments")
      .select("*")
      .eq("payment_id", existingPayment.id)
      .order("installment_number", { ascending: true }));
    return mapPayment(existingPayment, existingInstallments ?? []);
  };

  // Two tabs (or a double click) at once: one creates the charge, the others
  // get it back. The second insert used to hit the one-charge-per-plan index
  // (final-fixes.sql) and answer the raw database error.
  const result = await inTurn(`tuition-start:${req.userId}:${plan.id}`, async (): Promise<{ status: number; body: unknown }> => {
    const found = await existingCharge();
    if (found) return { status: 200, body: found };
    // A registration fee already billed as part of this price: the rest is the tuition.
    const billedFee = plan.program_id && "registration_included" in plan ? ((await supabaseTuitionRepo.findIncludedRegistration?.(req.userId as string, plan.program_id as string)) ?? 0) : 0;
    const amountCents = (plan.amount_cents as number) - billedFee;
    if (billedFee > 0 && amountCents <= 0) return { status: 400, body: { error: "Your registration fee already covers this price.", code: "nothing_to_pay" } };
    // The 0.50 rule again, on what is really split.
    if (method === "installments" && Math.floor(amountCents / Math.max(2, installmentCount as number)) < MIN_INSTALLMENT_CENTS) {
      return { status: 400, body: tooSmallError(amountCents, installmentCount as number) };
    }

    const today = await schoolToday(plan.school_id as string);
    const { data: payment, error: paymentError } = await supabaseAdmin
      .from("tuition_payments")
      .insert({
        school_id: plan.school_id,
        student_id: req.userId,
        tuition_plan_id: plan.id,
        course_id: plan.course_id,
        program_id: plan.program_id,
        amount_cents: amountCents,
        currency: plan.currency,
        payment_method: method,
        installment_count: installmentCount,
        status: "pending",
        provider: "manual",
      })
      .select()
      .single();

    if (paymentError || !payment) {
      // Another server created it a moment ago (the one-charge-per-plan index).
      if (paymentError?.code === "23505") {
        const again = await existingCharge();
        if (again) return { status: 200, body: again };
      }
      logger.error({ err: paymentError }, "tuition-payments: charge insert failed");
      return { status: 400, body: { error: "Failed to start payment" } };
    }

    // Even split, remainder on the last one, due monthly from today at the
    // school (day-of-month clamped) -- see buildInstallmentRows.
    const installmentRows = flexible
      ? [buildFlexibleInstallmentRow(payment.id as string, amountCents, plan.balance_due_date as string | null | undefined)]
      : buildInstallmentRows(payment.id as string, amountCents, installmentCount, today);

    const { data: installments, error: installmentsError } = await supabaseAdmin
      .from("tuition_installments")
      .insert(installmentRows)
      .select();

    if (installmentsError?.code === "23505") {
      // Another request found the charge without them and wrote them (finishCharge).
      const theirs = await existingCharge();
      if (theirs) return { status: 200, body: theirs };
    }
    if (installmentsError) {
      // No transaction spans the two inserts, so a failed installments insert
      // left an orphan tuition_payments row with zero installments — which
      // then read as "Already fully paid" on checkout (no unpaid installment
      // to find) and, with the idempotency check above, would be returned
      // forever. Compensate by removing the payment row.
      await supabaseAdmin.from("tuition_payments").delete().eq("id", payment.id);
      logger.error({ err: installmentsError }, "tuition-payments: installments insert failed");
      return { status: 400, body: { error: "Failed to start payment" } };
    }

    return { status: 201, body: mapPayment(payment, installments ?? []) };
  });
  res.status(result.status).json(result.body);
});

/** "Mark paid" before tuition-ledger.sql has run: the next installment's own status is all there is. */
async function markPaidWithoutLedger(payment: Record<string, unknown>): Promise<{ status: number; error: string } | { updatedPayment: Record<string, unknown> }> {
  const installments = must(await supabaseAdmin.from("tuition_installments").select("id, status").eq("payment_id", payment.id as string).order("installment_number", { ascending: true })) ?? [];
  const next = installments.find((i) => i.status !== "paid");
  if (!next) return { status: 400, error: "Already fully paid" };
  const now = new Date().toISOString();
  must(await supabaseAdmin.from("tuition_installments").update({ status: "paid", paid_at: now }).eq("id", next.id as string));
  const allPaid = installments.every((i) => i === next || i.status === "paid");
  const updated = must(await supabaseAdmin.from("tuition_payments").update({ status: allPaid ? "paid" : "partial", updated_at: now }).eq("id", payment.id as string).select().single());
  return { updatedPayment: updated as Record<string, unknown> };
}

// ─── POST /tuition-payments/:id/simulate-pay — test-only stub ───────────────
// Marks the next unpaid installment (or the whole payment, for "full") as
// paid without any real money moving. Stands in until a real processor is
// wired up so the checkout UX can be built and tested now.
router.post(
  "/tuition-payments/:id/simulate-pay",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    // A stand-in for real payment while Stripe isn't connected — once it is,
    // this must never be reachable, or any student could mark their own
    // tuition "paid" for free. See isStripeConfigured()'s doc comment.
    if (isStripeConfigured()) {
      res.status(403).json({ error: "Simulated payments are disabled — Stripe is connected." });
      return;
    }

    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

    const { data: payment, error: paymentError } = await supabaseAdmin
      .from("tuition_payments")
      .select("*")
      .eq("id", id)
      .single();

    if (paymentError || !payment) {
      res.status(404).json({ error: "Payment not found" });
      return;
    }

    const isOwnPayment = payment.student_id === req.userId;
    const isSchoolStaff = canManageTuition(req.userRole) && payment.school_id === req.schoolId;
    // One's own bill too is settled from inside its school (someone who is
    // only applying has none yet).
    const elsewhere = !!req.schoolId && payment.school_id !== req.schoolId;
    if ((!isOwnPayment && !isSchoolStaff) || elsewhere) {
      res.status(403).json({ error: "Not authorized to modify this payment" });
      return;
    }

    // A student "paying" their own tuition here moves no money but credits
    // the ledger. In production (where STRIPE_SECRET_KEY may simply not be
    // set yet) that let any student clear their balance from the apply
    // page's test-mode fallback. Only school staff recording money they
    // received ("Mark paid") stay allowed there; the test path needs
    // ALLOW_SIMULATED_PAYMENTS=true.
    if (isSchoolStaff && (await refuseOwnRecord(req, res, payment.student_id as string))) return;
    const simulationAllowed =
      isDevelopment || process.env.ALLOW_SIMULATED_PAYMENTS === "true";
    if (!(isSchoolStaff && !isOwnPayment) && !simulationAllowed) {
      res.status(503).json({ error: "Online payment isn't available yet. Contact your school to pay." });
      return;
    }

    // One "Mark paid" at a time per charge: a double click (or two admins)
    // each found the same unpaid installment and each recorded it, so the
    // student was credited the installment several times over.
    const outcome = await inTurn(`tuition:${id}`, async (): Promise<{ status: number; error: string } | { updatedPayment: Record<string, unknown> }> => {
      // The ledger says what is still owed, and the entry comes first: its id
      // is made of the installment and of how many entries it has had, so two
      // clicks on two servers write one row and the loser looks again. The
      // installment used to be marked first, and when what followed failed it
      // stayed "paid" with no money in the books, and could not be marked again.
      try {
        for (let attempt = 0; attempt < 5; attempt++) {
          const ledger = await loadStudentLedger(payment.school_id as string, payment.student_id as string);
          if (ledger.legacy) return await markPaidWithoutLedger(payment);
          const next = ledger.statement.items
            .filter((x) => x.item.paymentId === id && x.remainingCents > 0)
            .sort((a, b) => a.item.installmentNumber - b.item.installmentNumber)[0];
          if (!next) {
            // Paid in the books; the installments may not say so yet.
            await syncStudentStatuses(payment.school_id as string, payment.student_id as string);
            return { status: 400, error: "Already fully paid" };
          }
          // A charge whose installments were never written is one item, with no installment to name.
          const installmentId = next.item.id.startsWith("payment:") ? null : next.item.id;
          const nth = ledger.entries.filter((e) => (installmentId ? e.installment_id === installmentId : e.payment_id === id && !e.installment_id)).length;
          try {
            await recordInstallmentPayment({
              id: namedUuid(`mark-paid:${next.item.id}:${nth}`),
              schoolId: payment.school_id as string,
              studentId: payment.student_id as string,
              paymentId: payment.id as string,
              installmentId,
              amountCents: next.remainingCents,
              currency: payment.currency as string,
              source: isSchoolStaff && !isOwnPayment ? "manual" : "simulated",
              method: "other",
              note: isSchoolStaff && !isOwnPayment ? "Marked paid from the Tuition page" : "Test payment (simulated, no money moved)",
              recordedBy: req.userId ?? null,
            });
          } catch (err) {
            if (err instanceof EntryExistsError) continue;
            throw err;
          }
          // The charge as the ledger left it; as it was read before when it can't be read again.
          const { data: now } = await supabaseAdmin.from("tuition_payments").select("*").eq("id", id).maybeSingle();
          return { updatedPayment: (now as Record<string, unknown> | null) ?? payment };
        }
      } catch (err) {
        logger.error({ err, paymentId: id }, "simulate-pay: the payment could not be recorded");
        return { status: 500, error: "The payment could not be recorded. Nothing was changed. Try again in a moment." };
      }
      return { status: 409, error: "This payment was just changed by someone else. Refresh to see it." };
    });
    if ("error" in outcome) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    const updatedPayment = outcome.updatedPayment;

    const { data: refreshedInstallments } = await supabaseAdmin
      .from("tuition_installments")
      .select("*")
      .eq("payment_id", id)
      .order("installment_number", { ascending: true });

    res.json(mapPayment(updatedPayment, refreshedInstallments ?? []));
  }
);

// ─── POST /tuition-payments/:id/checkout-session — real Stripe checkout ────
// Creates a Stripe Checkout Session for the next unpaid installment (or the
// full amount, for a one-shot payment) and returns its URL for the client
// to redirect to. A flexible charge takes { amountCents }: any amount from
// 1.00 (or what's left, when less) up to the remaining balance; without it,
// the whole remaining balance. The actual "mark as paid" happens in the webhook handler
// once Stripe confirms the payment — this route only starts the session.
// Returns 503 with a clear message if Stripe isn't connected yet, so the
// frontend can fall back to (or just disable) real checkout until it is,
// without the rest of tuition ever breaking.
router.post(
  "/tuition-payments/:id/checkout-session",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    if (!isStripeConfigured()) {
      res.status(503).json({ error: "Online payment isn't connected yet. Contact your school administrator." });
      return;
    }

    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

    const { data: payment, error: paymentError } = await supabaseAdmin
      .from("tuition_payments")
      .select("*")
      .eq("id", id)
      .single();

    if (paymentError || !payment) {
      res.status(404).json({ error: "Payment not found" });
      return;
    }

    // Only the student who owns this payment can start a checkout for it —
    // unlike simulate-pay, school staff never need to pay on a student's
    // behalf through Stripe.
    if (payment.student_id !== req.userId) {
      res.status(403).json({ error: "Not authorized to pay this" });
      return;
    }

    const { data: installments, error: instError } = await supabaseAdmin
      .from("tuition_installments")
      .select("*")
      .eq("payment_id", id)
      .order("installment_number", { ascending: true });

    if (instError) {
      logger.error({ err: instError }, "accounting: query failed");
      res.status(500).json({ error: "Could not load the figures. Try again in a moment." });
      return;
    }

    // Which installment is next comes from the ledger; the stored status is
    // only a hint. One that lagged behind (its update failed) was picked
    // although it was covered, and the student was refused for the next ones.
    const flexible = payment.payment_method === "flexible";
    let left: (i: Record<string, unknown>) => number;
    try {
      const ledger = await loadStudentLedger(payment.school_id as string, payment.student_id as string);
      left = (i) => (ledger.legacy ? undefined : ledger.statement.items.find((x) => x.item.id === i.id)?.remainingCents) ?? (i.status === "paid" ? 0 : (i.amount_cents as number));
    } catch (err) {
      // Not known: never charged as if nothing had been paid.
      logger.error({ err }, "tuition checkout: the balance could not be read");
      res.status(500).json({ error: "Could not load the figures. Try again in a moment." });
      return;
    }
    const nextUnpaid = (installments ?? []).find((i) => left(i) > 0);
    if (!nextUnpaid) {
      res.status(400).json({ error: flexible ? "This balance is already paid." : "Already fully paid" });
      return;
    }

    // Payments run directly on the school's own connected Stripe account
    // (Stripe Connect), not the platform's — funds land in the school's
    // account, never the platform's balance. A school that hasn't finished
    // connecting can't take real payments yet.
    const { data: school } = await supabaseAdmin
      .from("schools")
      .select("slug, stripe_connect_account_id, stripe_connect_charges_enabled")
      .eq("id", payment.school_id)
      .single();

    if (!school?.stripe_connect_account_id || !school.stripe_connect_charges_enabled) {
      res.status(503).json({
        error: "This school hasn't finished connecting its Stripe account yet. Contact your school administrator.",
      });
      return;
    }

    // Charge what's still owed on the installment: an admin may already have
    // recorded part of it (cash, bank transfer) in the ledger.
    const amountDue = left(nextUnpaid);
    let chargeCents = amountDue;
    if (flexible) {
      const raw = (req.body as { amountCents?: unknown } | undefined)?.amountCents;
      if (raw !== undefined && raw !== null && raw !== "") {
        const n = Number(raw);
        const cur = (payment.currency as string) || "usd";
        if (!Number.isInteger(n) || n <= 0) {
          res.status(400).json({ error: "Enter the amount you want to pay.", code: "invalid_amount" });
          return;
        }
        const min = Math.min(MIN_FLEXIBLE_CARD_CENTS, amountDue);
        if (n < min) {
          res.status(400).json({ error: `Pay at least ${formatMoney(min, cur)}.`, code: "too_small", minCents: min });
          return;
        }
        if (n > amountDue) {
          res.status(400).json({ error: `That's more than the remaining balance of ${formatMoney(amountDue, cur)}.`, code: "over_balance", remainingCents: amountDue });
          return;
        }
        chargeCents = n;
      }
    }

    const site = appUrl();
    // Checkout starts either from the school's public apply page
    // (SchoolApply) or from the student's own Tuition page
    // (/dashboard/student/tuition, which pays later installments). Only
    // those two fixed return targets are allowed — never a client URL.
    const returnTo = (req.body as { returnTo?: string } | undefined)?.returnTo;
    const returnPath =
      returnTo === "dashboard"
        ? "/dashboard/student/tuition"
        : school.slug ? `/schools/${school.slug}/apply` : "/";

    try {
      const stripe = getStripe();
      // One open checkout per charge: two tabs each paying the same
      // installment (or the whole flexible balance) overshot the balance;
      // the earlier session is closed first (lib/checkoutGuard.ts).
      const lockKey = `tuition:${flexible ? payment.id : nextUnpaid.id}`;
      const made = await withSingleCheckout({
        lockKey,
        stripeAccount: school.stripe_connect_account_id as string,
        currentSessionId: async () => {
          // Not known isn't "none open": two open checkouts can both be paid.
          const data = must(await supabaseAdmin.from("tuition_installments").select("stripe_checkout_session_id").eq("id", nextUnpaid.id).maybeSingle());
          return (data?.stripe_checkout_session_id as string | null) ?? null;
        },
        isRecorded: async (pi) => {
          return !!must(await supabaseAdmin.from("tuition_ledger_entries").select("id").eq("source", "stripe").eq("reference", pi).maybeSingle());
        },
        // Re-read inside the turn: the payment before this one may have just been recorded.
        stillDue: async () => (await remainingForInstallment(payment.school_id as string, payment.student_id as string, nextUnpaid.id as string, nextUnpaid.amount_cents as number)) >= chargeCents,
        store: async (created) => {
          must(await supabaseAdmin.from("tuition_installments").update({ stripe_checkout_session_id: created.id }).eq("id", nextUnpaid.id));
        },
        create: () => stripe.checkout.sessions.create(
        {
          mode: "payment",
          line_items: [
            {
              price_data: {
                currency: (payment.currency as string) ?? "usd",
                product_data: {
                  name:
                    payment.payment_method === "installments"
                      ? `Tuition installment ${nextUnpaid.installment_number} of ${payment.installment_count}`
                      : "Tuition payment",
                },
                unit_amount: chargeCents,
              },
              quantity: 1,
            },
          ],
          client_reference_id: nextUnpaid.id as string,
          metadata: {
            tuition_payment_id: payment.id as string,
            tuition_installment_id: nextUnpaid.id as string,
            ...(flexible ? { tuition_flexible: "true" } : {}),
          },
          success_url: `${site}${returnPath}?checkout=success`,
          cancel_url: `${site}${returnPath}?checkout=cancelled`,
        },
        { stripeAccount: school.stripe_connect_account_id as string }
      ),
      });
      if (!made.ok) {
        res.status(made.code === "nothing_due" ? 400 : 409).json(
          made.code === "nothing_due"
            ? { code: "nothing_due", error: "That's more than is still owed now. Refresh to see the balance." }
            : made.code === "payment_pending"
            ? { code: "payment_pending", error: "A bank payment for this is still being processed (this can take a few days). You can pay again only if it fails." }
            : { code: "payment_processing", error: "A card payment for this is already going through. Refresh this page in a minute." }
        );
        return;
      }

      res.json({ url: made.session.url });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? "Failed to start checkout" });
    }
  }
);

// ─── GET /tuition-payments/me ─────────────────────────────────────────────────
router.get("/tuition-payments/me", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  // The active school's charges only, like the statement on the same page
  // (GET /tuition/me/statement). A student of two schools saw both schools'
  // charges here, next to one school's balance.
  if (!req.schoolId) {
    res.json([]);
    return;
  }
  const { data: payments, error } = await supabaseAdmin
    .from("tuition_payments")
    .select("*")
    .eq("student_id", learnerIdOf(req.userId))
    .eq("school_id", req.schoolId)
    .order("created_at", { ascending: false });

  if (error) {
    logger.error({ err: error }, "accounting: query failed");
    res.status(500).json({ error: "Could not load the figures. Try again in a moment." });
    return;
  }

  // All installments in one query (was one query per payment).
  const paymentIds = (payments ?? []).map((p) => p.id as string);
  const { data: allInstallments, error: instError } = paymentIds.length
    ? await supabaseAdmin
        .from("tuition_installments")
        .select("*")
        .in("payment_id", paymentIds)
        .order("installment_number", { ascending: true })
    : { data: [] as Record<string, unknown>[], error: null };
  if (instError) {
    logger.error({ err: instError }, "accounting: query failed");
    res.status(500).json({ error: "Could not load the figures. Try again in a moment." });
    return;
  }
  const byPayment = new Map<string, Record<string, unknown>[]>();
  for (const i of allInstallments ?? []) {
    const k = i.payment_id as string;
    if (!byPayment.has(k)) byPayment.set(k, []);
    byPayment.get(k)!.push(i);
  }
  const enriched = (payments ?? []).map((p) => mapPayment(p, (byPayment.get(p.id as string) ?? []) as any));

  res.json(enriched);
});

// ─── GET /tuition-payments — school-wide list (admin/teacher) ───────────────
router.get("/tuition-payments", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!canManageTuition(req.userRole)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const { data: payments, error } = await supabaseAdmin
    .from("tuition_payments")
    .select("*")
    .eq("school_id", req.schoolId ?? "")
    .order("created_at", { ascending: false });

  if (error) {
    logger.error({ err: error }, "accounting: query failed");
    res.status(500).json({ error: "Could not load the figures. Try again in a moment." });
    return;
  }

  const studentIds = Array.from(new Set((payments ?? []).map((p) => p.student_id as string)));
  const { data: students } = studentIds.length
    ? await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", studentIds)
    : { data: [] as Record<string, unknown>[] };
  const studentNameById = new Map((students ?? []).map((s) => [s.id, `${s.first_name ?? ""} ${s.last_name ?? ""}`.trim()]));

  // Each charge's figures from the tuition ledger (payments, Zelle, discounts,
  // voids...), so the status here always matches Accounting and the
  // student's statement. Older fields are kept; `status` is the ledger's.
  type Figures = { planLabel: string; chargeKind: string; billedCents: number; paidCents: number; remainingCents: number; status: string; overdue: boolean; nextDueDate: string | null };
  const figures = new Map<string, Figures>();
  try {
    const ledgers = await loadStudentLedgers(req.schoolId ?? "");
    for (const l of ledgers.values()) {
      for (const a of l.statement.items) {
        const f = figures.get(a.item.paymentId) ?? { planLabel: a.item.planLabel, chargeKind: a.item.chargeKind ?? "tuition", billedCents: 0, paidCents: 0, remainingCents: 0, status: "pending", overdue: false, nextDueDate: null };
        f.billedCents += a.item.amountCents;
        f.paidCents += a.appliedCents;
        f.remainingCents += a.remainingCents;
        if (a.overdue) f.overdue = true;
        if (a.remainingCents > 0 && a.item.dueDate && (!f.nextDueDate || a.item.dueDate < f.nextDueDate)) f.nextDueDate = a.item.dueDate;
        figures.set(a.item.paymentId, f);
      }
    }
    for (const f of figures.values()) f.status = f.remainingCents <= 0 ? "paid" : f.paidCents > 0 ? "partial" : "pending";
  } catch (err) {
    logger.warn({ err }, "tuition-payments: ledger figures unavailable, using stored statuses");
  }

  res.json(
    (payments ?? []).map((p) => {
      const f = figures.get(p.id as string);
      return {
        id: p.id,
        studentId: p.student_id,
        studentName: studentNameById.get(p.student_id as string) ?? "Unknown",
        courseId: p.course_id,
        programId: p.program_id,
        amountCents: p.amount_cents,
        currency: p.currency ?? "usd",
        paymentMethod: p.payment_method,
        installmentCount: p.installment_count,
        status: p.status === "failed" ? "failed" : f?.status ?? p.status,
        storedStatus: p.status,
        createdAt: p.created_at,
        chargeKind: f?.chargeKind ?? ((p as { charge_kind?: string }).charge_kind ?? "tuition"),
        planLabel: f?.planLabel ?? null,
        billedCents: f?.billedCents ?? p.amount_cents,
        paidCents: f?.paidCents ?? (p.status === "paid" ? p.amount_cents : 0),
        remainingCents: f?.remainingCents ?? (p.status === "paid" ? 0 : p.amount_cents),
        overdue: f?.overdue ?? false,
        nextDueDate: f?.nextDueDate ?? null,
      };
    })
  );
});

export default router;
