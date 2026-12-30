import { schoolToday } from "./schoolDay";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { isFeatureEnabled } from "./featureFlags";
import { buildInstallmentRows, ensureCourseTuitionPayment, ensureProgramTuitionPayment, isFlexiblePlan, type EnsureTuitionResult, type PlanRow } from "./programTuition";
import { loadProgramPlan, supabaseTuitionRepo } from "./admissionApproval";
import { must } from "./must";
import { finishCharge } from "./chargeInstallments";
import { hasChargeKind, isMissingRelation } from "./tuitionLedger";
import { syncStudentStatuses } from "./tuitionLedger";

/**
 * What a student is charged when they join a program or a stand-alone
 * course (fees-and-tuition.sql):
 *
 *  - tuition: the program's plan when the course belongs to a program (its
 *    courses are never billed again on their own), otherwise the stand-alone
 *    course's plan;
 *  - the registration fee: once per student per school, the program's or
 *    course's override if it has one, else the school default; 0 = none.
 *
 * Every step is idempotent (same plan / same program or course / the unique
 * one-registration-per-school index), so approving or enrolling twice never
 * adds a second charge.
 */

/** An own registration fee left empty (owner's decision, 2026-12-30): free is a 0 somebody typed. */
export const FEE_EMPTY = { code: "fee_empty", error: "Type an amount for the registration fee: 0 means no fee, and an empty box is not saved." } as const;
export const isNothingTyped = (amount: unknown): boolean => amount === undefined || (typeof amount === "string" && amount.trim() === "");

export interface RegistrationFeeRow {
  id: string;
  school_id: string;
  program_id: string | null;
  course_id: string | null;
  amount_cents: number;
  currency: string;
  updated_at?: string;
}

export type RegistrationResult =
  | { outcome: "free" | "unavailable" }
  | { outcome: "existing" | "created"; paymentId: string; amountCents: number; currency: string }
  | { outcome: "error"; message: string };

/**
 * The school's registration fee rows, or null when fees-and-tuition.sql
 * hasn't run. Throws when they can't be read: taken for "no fee", the student
 * was never asked for it.
 */
export async function loadRegistrationFees(schoolId: string): Promise<RegistrationFeeRow[] | null> {
  const { data, error } = await supabaseAdmin
    .from("registration_fees")
    .select("id, school_id, program_id, course_id, amount_cents, currency, updated_at")
    .eq("school_id", schoolId);
  if (error) {
    if (isMissingRelation(error)) return null;
    throw new Error(`registration fee lookup failed: ${error.message}`);
  }
  return (data ?? []) as RegistrationFeeRow[];
}

/** The fee that applies to a program / stand-alone course: its override, else the school default. */
export function resolveRegistrationFee(
  rows: RegistrationFeeRow[],
  scope: { programId?: string | null; courseId?: string | null }
): { amountCents: number; currency: string; source: "program" | "course" | "school" | "none" } {
  const def = rows.find((r) => !r.program_id && !r.course_id);
  const own = scope.programId
    ? rows.find((r) => r.program_id === scope.programId)
    : scope.courseId
      ? rows.find((r) => r.course_id === scope.courseId)
      : undefined;
  const pick = own ?? def;
  if (!pick) return { amountCents: 0, currency: "usd", source: "none" };
  return {
    amountCents: Math.max(0, Number(pick.amount_cents) || 0),
    currency: (pick.currency || def?.currency || "usd").toLowerCase(),
    source: own ? (scope.programId ? "program" : "course") : "school",
  };
}

/** Smallest amount left as tuition, and smallest fee (a card payment can't be less). */
export const MIN_FEE_CENTS = 50;

/**
 * Installments a fixed plan's bill is split in (1 = not split). `billed`: only
 * when the split is how enrolment bills it, i.e. paying at once isn't offered.
 */
export function fixedSplit(plan: PlanRow, billed = false): number {
  if (!plan.allow_installments || isFlexiblePlan(plan) || (billed && plan.allow_full_payment)) return 1;
  return Math.max(2, plan.installment_count || 2);
}

/**
 * Why a registration fee can't be part of a program's price, or null when it
 * can. What is left must still split into installments a card can pay: a 9.00
 * fee inside a 10.00 price in 5 left installments of 0.20.
 */
export function includedFeeProblem(
  price: { amountCents: number; currency: string; installments?: number },
  fee: { amountCents: number; currency: string }
): { code: string; error: string } | null {
  if (price.amountCents <= 0 || fee.amountCents <= 0) return null;
  if (price.currency.toLowerCase() !== fee.currency.toLowerCase()) {
    return { code: "registration_currency", error: "To be part of the tuition, the registration fee must be in the tuition's currency." };
  }
  const rest = price.amountCents - fee.amountCents;
  if (rest < MIN_FEE_CENTS) return { code: "registration_over_price", error: "The registration fee must be less than the tuition it is part of, leaving at least 0.50." };
  const count = price.installments ?? 1;
  if (Math.floor(rest / count) < MIN_FEE_CENTS) {
    return { code: "installment_too_small", error: `With this fee inside the price, each of the ${count} installments would be less than 0.50. Use a lower fee or fewer installments.` };
  }
  return null;
}

/** Saves (or, with null, removes) a registration fee row. The caller checked the scope belongs to the school. */
export async function saveRegistrationFee(args: {
  schoolId: string;
  rows: RegistrationFeeRow[];
  programId?: string | null;
  courseId?: string | null;
  amountCents: number | null;
  currency: string;
  userId?: string | null;
}): Promise<{ row: RegistrationFeeRow | null; error: string | null }> {
  const programId = args.programId ?? null;
  const courseId = args.courseId ?? null;
  const existing = args.rows.find((f) => (f.program_id ?? null) === programId && (f.course_id ?? null) === courseId);
  if (args.amountCents === null) {
    if (!existing) return { row: null, error: null };
    const { error } = await supabaseAdmin.from("registration_fees").delete().eq("id", existing.id).eq("school_id", args.schoolId);
    return { row: null, error: error?.message ?? null };
  }
  const row = {
    school_id: args.schoolId,
    program_id: programId,
    course_id: courseId,
    amount_cents: args.amountCents,
    currency: args.currency,
    updated_by: args.userId ?? null,
    updated_at: new Date().toISOString(),
  };
  const { data, error } = existing
    ? await supabaseAdmin.from("registration_fees").update(row).eq("id", existing.id).eq("school_id", args.schoolId).select().single()
    : await supabaseAdmin.from("registration_fees").insert(row).select().single();
  return { row: (data as RegistrationFeeRow | null) ?? null, error: error?.message ?? (data ? null : "Failed to save the registration fee") };
}

/** Charge the registration fee once (per student, per school). */
export async function ensureRegistrationCharge(args: {
  schoolId: string;
  studentId: string;
  programId?: string | null;
  courseId?: string | null;
}): Promise<RegistrationResult> {
  if (!(await hasChargeKind())) return { outcome: "unavailable" };
  const rows = await loadRegistrationFees(args.schoolId);
  if (!rows) return { outcome: "unavailable" };

  const existing = must(await supabaseAdmin
    .from("tuition_payments")
    .select("id, amount_cents, currency")
    .eq("school_id", args.schoolId)
    .eq("student_id", args.studentId)
    .eq("charge_kind", "registration")
    .limit(1)
    .maybeSingle());
  if (existing) {
    await finishCharge(existing.id as string);
    return { outcome: "existing", paymentId: existing.id as string, amountCents: existing.amount_cents as number, currency: (existing.currency as string) || "usd" };
  }

  const fee = resolveRegistrationFee(rows, { programId: args.programId, courseId: args.courseId });
  if (fee.amountCents <= 0) return { outcome: "free" };

  // Part of the program's price (registration-in-tuition.sql): the family
  // never pays more than that price. Billed on its own only while the
  // tuition isn't billed yet (it is then billed for the rest); a fee that no
  // longer fits the price (raised, another currency) stays inside the tuition.
  const plan = args.programId ? await loadProgramPlan(args.schoolId, args.programId) : null;
  const included = !!plan && plan.registration_included === true && plan.amount_cents > 0;
  if (included) {
    if (includedFeeProblem({ amountCents: plan.amount_cents, currency: plan.currency || "usd", installments: fixedSplit(plan, true) }, fee)) return { outcome: "free" };
    if (await supabaseTuitionRepo.findPayment(args.studentId, plan.id, { programId: args.programId })) return { outcome: "free" };
  }

  const today = await schoolToday(args.schoolId);
  const { data: payment, error } = await supabaseAdmin
    .from("tuition_payments")
    .insert({
      school_id: args.schoolId,
      student_id: args.studentId,
      tuition_plan_id: null,
      course_id: null,
      program_id: null,
      amount_cents: fee.amountCents,
      currency: fee.currency,
      payment_method: "full",
      installment_count: 1,
      status: "pending",
      provider: "manual",
      charge_kind: "registration",
      ...(included ? { part_of_program_id: args.programId } : {}),
    })
    .select("id")
    .single();
  if (error || !payment) {
    // Lost a race with another enrolment: the unique index kept it to one.
    if (error?.code === "23505") {
      const { data: winner } = await supabaseAdmin
        .from("tuition_payments")
        .select("id, amount_cents, currency")
        .eq("school_id", args.schoolId)
        .eq("student_id", args.studentId)
        .eq("charge_kind", "registration")
        .maybeSingle();
      if (winner) return { outcome: "existing", paymentId: winner.id as string, amountCents: winner.amount_cents as number, currency: winner.currency as string };
    }
    logger.error({ err: error }, "[fees] failed to create the registration fee charge");
    return { outcome: "error", message: error?.message ?? "Failed to create the registration fee" };
  }
  const { error: instError } = await supabaseAdmin
    .from("tuition_installments")
    .insert(buildInstallmentRows(payment.id as string, fee.amountCents, 1, today));
  // 23505: another request found the charge without them and wrote them (finishCharge).
  if (instError && instError.code !== "23505") {
    await supabaseAdmin.from("tuition_payments").delete().eq("id", payment.id as string);
    logger.error({ err: instError }, "[fees] failed to create the registration fee installment");
    return { outcome: "error", message: instError.message };
  }
  // Registered now: another application of theirs no longer waits for this same fee.
  await import("./admissionPayments")
    .then((m) => m.releaseRegistrationDeposits(args.schoolId, args.studentId))
    .catch((err) => logger.warn({ err: String((err as Error)?.message ?? err) }, "[fees] other applications not released from the registration fee"));
  return { outcome: "created", paymentId: payment.id as string, amountCents: fee.amountCents, currency: fee.currency };
}

export interface EnrollmentChargesResult {
  tuition: EnsureTuitionResult;
  registration: RegistrationResult;
}

/**
 * Charges for a student who just joined a program or a stand-alone course.
 * `registration: false` skips the registration fee (the student already
 * studied at this school before it existed). Throws when a charge could not
 * be made (safe to call again): "nothing owed" is only ever a fact.
 */
export async function ensureEnrollmentCharges(args: {
  schoolId: string;
  studentId: string;
  programId?: string | null;
  courseId?: string | null;
  registration?: boolean;
}): Promise<EnrollmentChargesResult> {
  if (!(await isFeatureEnabled(args.schoolId, "tuition"))) return { tuition: { outcome: "free" }, registration: { outcome: "free" } };
  // First: when the fee is part of the program's price, the tuition is the rest of it.
  const registration: RegistrationResult =
    args.registration === false
      ? { outcome: "free" }
      : await ensureRegistrationCharge({ schoolId: args.schoolId, studentId: args.studentId, programId: args.programId, courseId: args.programId ? null : args.courseId });
  if (registration.outcome === "error") throw new Error(registration.message);
  const tuition = args.programId
    ? await ensureProgramTuitionPayment(supabaseTuitionRepo, { schoolId: args.schoolId, studentId: args.studentId, programId: args.programId })
    : await ensureCourseTuitionPayment(supabaseTuitionRepo, { schoolId: args.schoolId, studentId: args.studentId, courseId: args.courseId });
  if (tuition.outcome === "error") throw new Error(tuition.message);
  // A student with credit on file (e.g. a deposit) has it applied at once.
  if (tuition.outcome === "created" || registration.outcome === "created") {
    await syncStudentStatuses(args.schoolId, args.studentId);
  }
  return { tuition, registration };
}
