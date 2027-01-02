import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { requireSchoolFeature } from "../lib/featureFlags";
import { isSupportedCurrency } from "../lib/admissions";
import { FEE_EMPTY, fixedSplit, includedFeeProblem, isNothingTyped, loadRegistrationFees, resolveRegistrationFee, saveRegistrationFee, type RegistrationFeeRow } from "../lib/enrollmentCharges";
import { loadProgramPlan } from "../lib/admissionApproval";
import { hasChargeKind } from "../lib/tuitionLedger";
import { logger } from "../lib/logger";

/**
 * Admin > Tuition > "Fees & tuition": one list of what each program and
 * stand-alone course costs (its tuition plan) and the one-time registration
 * fee (school default + optional per program / per course overrides).
 * Tuition plans themselves are saved with POST /tuition-plans.
 */

const router: IRouter = Router();

const MAX_FEE_CENTS = 1_000_000_000;
/** Stripe's smallest card charge (0.50 in USD and the other supported currencies). */
const MIN_FEE_CENTS = 50;

function requireAdmin(req: AuthenticatedRequest, res: Response): boolean {
  if (req.userRole !== "admin" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Forbidden" });
    return false;
  }
  if (!req.schoolId) {
    res.status(400).json({ error: "Your account isn't linked to a school." });
    return false;
  }
  return true;
}

interface PlanOut {
  id: string;
  amountCents: number;
  currency: string;
  allowFullPayment: boolean;
  allowInstallments: boolean;
  installmentCount: number;
  installmentMode: "fixed" | "flexible";
  balanceDueDate: string | null;
  pricingNote: string | null;
  /** The registration fee is part of this price (registration-in-tuition.sql). */
  registrationIncluded: boolean;
}

function mapPlan(p: Record<string, unknown>): PlanOut {
  return {
    id: p.id as string,
    amountCents: Number(p.amount_cents ?? 0),
    currency: String(p.currency ?? "usd").toLowerCase(),
    allowFullPayment: p.allow_full_payment !== false,
    allowInstallments: p.allow_installments === true,
    installmentCount: Number(p.installment_count ?? 1),
    installmentMode: p.installment_mode === "flexible" ? "flexible" : "fixed",
    balanceDueDate: (p.balance_due_date as string | null | undefined) ?? null,
    pricingNote: (p.pricing_note as string | null) ?? null,
    registrationIncluded: p.registration_included === true,
  };
}

function mapFee(r: RegistrationFeeRow | undefined) {
  return r ? { amountCents: Number(r.amount_cents), currency: (r.currency || "usd").toLowerCase() } : null;
}

// ─── GET /tuition/pricing ────────────────────────────────────────────────────
router.get("/tuition/pricing", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!requireAdmin(req, res)) return;
  const schoolId = req.schoolId as string;
  try {
    const [programsRes, coursesRes, plansRes, fees, admissionRes, chargesRes] = await Promise.all([
      supabaseAdmin.from("programs").select("*").eq("school_id", schoolId).order("name"),
      supabaseAdmin.from("courses").select("id, title, program_id, is_published").eq("school_id", schoolId).order("title"),
      supabaseAdmin.from("tuition_plans").select("*").eq("school_id", schoolId),
      loadRegistrationFees(schoolId),
      supabaseAdmin.from("school_admission_settings").select("application_fee_enabled, application_fee_cents, application_fee_currency").eq("school_id", schoolId).maybeSingle(),
      supabaseAdmin.from("tuition_payments").select("tuition_plan_id, program_id, course_id, student_id").eq("school_id", schoolId).neq("status", "failed"),
    ]);
    if (programsRes.error) throw new Error(programsRes.error.message);
    if (coursesRes.error) throw new Error(coursesRes.error.message);
    if (plansRes.error) throw new Error(plansRes.error.message);

    // Programs being deleted (soft delete, where supported) aren't priced here.
    const programs = (programsRes.data ?? []).filter((p) => !(p as { deleted_at?: string | null }).deleted_at);
    const programIds = new Set(programs.map((p) => p.id as string));
    const plans = plansRes.data ?? [];
    const planByProgram = new Map(plans.filter((p) => p.program_id).map((p) => [p.program_id as string, p]));
    const planByCourse = new Map(plans.filter((p) => p.course_id).map((p) => [p.course_id as string, p]));
    const feeRows = fees ?? [];
    const feeByProgram = new Map(feeRows.filter((f) => f.program_id).map((f) => [f.program_id as string, f]));
    const feeByCourse = new Map(feeRows.filter((f) => f.course_id).map((f) => [f.course_id as string, f]));
    const schoolFee = feeRows.find((f) => !f.program_id && !f.course_id);

    // Students billed per program / course (any plan), for "N students billed".
    const billed = new Map<string, Set<string>>();
    for (const c of chargesRes.data ?? []) {
      const key = (c.program_id as string | null) ?? (c.course_id as string | null);
      if (!key) continue;
      const set = billed.get(key) ?? new Set<string>();
      set.add(c.student_id as string);
      billed.set(key, set);
    }

    const courses = coursesRes.data ?? [];
    const courseCount = new Map<string, number>();
    for (const c of courses) if (c.program_id) courseCount.set(c.program_id as string, (courseCount.get(c.program_id as string) ?? 0) + 1);

    const admission = admissionRes.error ? null : admissionRes.data;
    // The school's currency: the registration fee's, else the application
    // fee's, else the most used tuition plan currency, else USD.
    const planCurrencies = new Map<string, number>();
    for (const p of plans) planCurrencies.set(String(p.currency ?? "usd").toLowerCase(), (planCurrencies.get(String(p.currency ?? "usd").toLowerCase()) ?? 0) + 1);
    const topPlanCurrency = Array.from(planCurrencies.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
    const currency = (schoolFee?.currency || (admission?.application_fee_enabled ? admission.application_fee_currency : null) || topPlanCurrency || "usd").toLowerCase();

    res.json({
      currency,
      registrationAvailable: fees !== null && (await hasChargeKind()),
      registrationDefault: mapFee(schoolFee),
      applicationFee: admission
        ? { enabled: admission.application_fee_enabled === true, amountCents: Number(admission.application_fee_cents ?? 0), currency: String(admission.application_fee_currency ?? "usd") }
        : null,
      programs: programs.map((p) => ({
        id: p.id,
        name: p.name,
        isActive: p.is_active !== false,
        courseCount: courseCount.get(p.id as string) ?? 0,
        plan: planByProgram.has(p.id as string) ? mapPlan(planByProgram.get(p.id as string)!) : null,
        registrationFee: mapFee(feeByProgram.get(p.id as string)),
        studentsBilled: billed.get(p.id as string)?.size ?? 0,
      })),
      courses: courses
        // Not those of a program in Deleted programs: they went with it, and don't stand alone.
        .filter((c) => !c.program_id)
        .map((c) => ({
          id: c.id,
          title: c.title,
          isPublished: c.is_published !== false,
          plan: planByCourse.has(c.id as string) ? mapPlan(planByCourse.get(c.id as string)!) : null,
          registrationFee: mapFee(feeByCourse.get(c.id as string)),
          studentsBilled: billed.get(c.id as string)?.size ?? 0,
        })),
      // Prices set on a course inside a program: not charged on enrolment
      // (the program's tuition is), listed so the admin can see and clear them.
      programCoursePrices: courses
        .filter((c) => c.program_id && programIds.has(c.program_id as string) && planByCourse.has(c.id as string) && Number(planByCourse.get(c.id as string)!.amount_cents) > 0)
        .map((c) => ({ id: c.id, title: c.title, programId: c.program_id, plan: mapPlan(planByCourse.get(c.id as string)!) })),
    });
  } catch (err) {
    logger.error({ err }, "Failed to load tuition pricing");
    res.status(500).json({ error: (err as Error).message || "Failed to load prices" });
  }
});

// ─── PUT /tuition/registration-fee ───────────────────────────────────────────
// { scope: "school" | "program" | "course", id?, amountCents: number | null, currency }
// amountCents null on a program / course removes its override (school default applies).
router.put("/tuition/registration-fee", requireAuth, requireSchoolFeature("tuition"), async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!requireAdmin(req, res)) return;
  const schoolId = req.schoolId as string;
  const body = (req.body ?? {}) as { scope?: string; id?: string; amountCents?: number | null; currency?: string };
  const scope = body.scope;
  if (scope !== "school" && scope !== "program" && scope !== "course") {
    res.status(400).json({ error: "scope must be school, program or course" });
    return;
  }
  const amount = body.amountCents;
  // Nothing typed is neither free nor the school's fee (null says that).
  if (isNothingTyped(amount)) {
    res.status(400).json(FEE_EMPTY);
    return;
  }
  if (amount !== null && (typeof amount !== "number" || !Number.isInteger(amount) || amount < 0 || amount > MAX_FEE_CENTS)) {
    res.status(400).json({ error: "amountCents must be a whole number of cents (0 or more)" });
    return;
  }
  // A card payment can't be less than 0.50 (Stripe): a fee of 1-49 cents
  // could be saved but never paid by card, leaving enrollments stuck.
  if (typeof amount === "number" && amount > 0 && amount < MIN_FEE_CENTS) {
    res.status(400).json({ code: "fee_below_minimum", error: "A fee must be 0 (no fee) or at least 0.50: card payments can't be smaller." });
    return;
  }
  if (amount === null && scope === "school") {
    res.status(400).json({ error: "Set the school's registration fee to 0 to turn it off." });
    return;
  }
  const currency = String(body.currency ?? "usd").toLowerCase();
  if (!isSupportedCurrency(currency)) {
    res.status(400).json({ error: "Unsupported currency" });
    return;
  }

  const fees = await loadRegistrationFees(schoolId);
  if (fees === null || !(await hasChargeKind())) {
    res.status(503).json({ error: "Run fees-and-tuition.sql in the Supabase SQL editor first.", code: "migration_required" });
    return;
  }

  let programId: string | null = null;
  let courseId: string | null = null;
  if (scope !== "school") {
    const id = typeof body.id === "string" ? body.id : "";
    const { data: row } = id
      ? await supabaseAdmin.from(scope === "program" ? "programs" : "courses").select(scope === "program" ? "id, school_id" : "id, school_id, program_id").eq("id", id).maybeSingle()
      : { data: null };
    if (!row || (row as { school_id?: string }).school_id !== schoolId) {
      res.status(404).json({ error: scope === "program" ? "Program not found" : "Course not found" });
      return;
    }
    if (scope === "course" && (row as { program_id?: string | null }).program_id) {
      res.status(400).json({ error: "This course is part of a program: set the fee on the program." });
      return;
    }
    if (scope === "program") programId = id;
    else courseId = id;
  }

  // Part of this program's price: it has to fit in it.
  if (programId) {
    const plan = await loadProgramPlan(schoolId, programId);
    const fee = amount === null ? resolveRegistrationFee(fees.filter((f) => f.program_id !== programId), { programId }) : { amountCents: amount, currency };
    const problem = plan?.registration_included === true ? includedFeeProblem({ amountCents: plan.amount_cents, currency: plan.currency || "usd", installments: fixedSplit(plan) }, fee) : null;
    if (problem) {
      res.status(400).json(problem);
      return;
    }
  }

  const saved = await saveRegistrationFee({ schoolId, rows: fees, programId, courseId, amountCents: amount, currency, userId: req.userId });
  if (saved.error) {
    logger.error({ err: saved.error }, "registration fee: save failed");
    res.status(400).json({ error: "Failed to save the registration fee" });
    return;
  }
  res.json({ scope, id: programId ?? courseId, registrationFee: saved.row ? mapFee(saved.row) : null });
});

export default router;
