import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { isFeatureEnabled } from "./featureFlags";
import { buildInstallmentRows, ensureCourseTuitionPayment, ensureProgramTuitionPayment, type EnsureTuitionResult } from "./programTuition";
import { supabaseTuitionRepo } from "./admissionApproval";
import { hasChargeKind } from "./tuitionLedger";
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

/** The school's registration fee rows, or null when fees-and-tuition.sql hasn't run. */
export async function loadRegistrationFees(schoolId: string): Promise<RegistrationFeeRow[] | null> {
  const { data, error } = await supabaseAdmin
    .from("registration_fees")
    .select("id, school_id, program_id, course_id, amount_cents, currency, updated_at")
    .eq("school_id", schoolId);
  if (error) return null;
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

/** Charge the registration fee once (per student, per school). */
export async function ensureRegistrationCharge(args: {
  schoolId: string;
  studentId: string;
  programId?: string | null;
  courseId?: string | null;
  now?: Date;
}): Promise<RegistrationResult> {
  if (!(await hasChargeKind())) return { outcome: "unavailable" };
  const rows = await loadRegistrationFees(args.schoolId);
  if (!rows) return { outcome: "unavailable" };

  const { data: existing } = await supabaseAdmin
    .from("tuition_payments")
    .select("id, amount_cents, currency")
    .eq("school_id", args.schoolId)
    .eq("student_id", args.studentId)
    .eq("charge_kind", "registration")
    .limit(1)
    .maybeSingle();
  if (existing) {
    return { outcome: "existing", paymentId: existing.id as string, amountCents: existing.amount_cents as number, currency: (existing.currency as string) || "usd" };
  }

  const fee = resolveRegistrationFee(rows, { programId: args.programId, courseId: args.courseId });
  if (fee.amountCents <= 0) return { outcome: "free" };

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
    .insert(buildInstallmentRows(payment.id as string, fee.amountCents, 1, args.now));
  if (instError) {
    await supabaseAdmin.from("tuition_payments").delete().eq("id", payment.id as string);
    logger.error({ err: instError }, "[fees] failed to create the registration fee installment");
    return { outcome: "error", message: instError.message };
  }
  return { outcome: "created", paymentId: payment.id as string, amountCents: fee.amountCents, currency: fee.currency };
}

export interface EnrollmentChargesResult {
  tuition: EnsureTuitionResult;
  registration: RegistrationResult;
}

/**
 * Charges for a student who just joined a program or a stand-alone course.
 * `registration: false` skips the registration fee (the student already
 * studied at this school before it existed).
 */
export async function ensureEnrollmentCharges(args: {
  schoolId: string;
  studentId: string;
  programId?: string | null;
  courseId?: string | null;
  registration?: boolean;
}): Promise<EnrollmentChargesResult> {
  const none: EnrollmentChargesResult = { tuition: { outcome: "free" }, registration: { outcome: "free" } };
  try {
    if (!(await isFeatureEnabled(args.schoolId, "tuition"))) return none;
    const tuition = args.programId
      ? await ensureProgramTuitionPayment(supabaseTuitionRepo, { schoolId: args.schoolId, studentId: args.studentId, programId: args.programId })
      : await ensureCourseTuitionPayment(supabaseTuitionRepo, { schoolId: args.schoolId, studentId: args.studentId, courseId: args.courseId });
    const registration: RegistrationResult =
      args.registration === false
        ? { outcome: "free" }
        : await ensureRegistrationCharge({ schoolId: args.schoolId, studentId: args.studentId, programId: args.programId, courseId: args.programId ? null : args.courseId });
    // A student with credit on file (e.g. a deposit) has it applied at once.
    if (tuition.outcome === "created" || registration.outcome === "created") {
      await syncStudentStatuses(args.schoolId, args.studentId);
    }
    return { tuition, registration };
  } catch (err) {
    logger.error({ err, studentId: args.studentId }, "[fees] enrolment charges failed");
    return none;
  }
}
