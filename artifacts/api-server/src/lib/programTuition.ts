/**
 * Tuition records, shared by POST /tuition-payments and by application
 * approval (a student approved into a priced program gets that program's
 * tuition on their Tuition page without having to start it themselves).
 *
 * The storage calls are passed in, so the rules (which plan, which method,
 * idempotency, installment split) can be unit-tested without a database.
 */

export interface InstallmentRow {
  payment_id: string;
  installment_number: number;
  amount_cents: number;
  /** null only for a flexible charge with no "pay by" date (flexible-installments.sql). */
  due_date: string | null;
  status: "pending";
}

/**
 * Splits a total evenly across installments (remainder on the last one so
 * cents always add up), due monthly from `from`, the day at
 * the school (lib/schoolDay.ts). The day-of-month is clamped, so Jan 31 + 1
 * month is Feb 28, never Mar 3.
 */
export function buildInstallmentRows(paymentId: string, amountCents: number, count: number, from: string): InstallmentRow[] {
  const now = new Date(`${from}T00:00:00Z`);
  const n = Math.max(1, Math.floor(count));
  const base = Math.floor(amountCents / n);
  const remainder = amountCents - base * n;
  return Array.from({ length: n }, (_, i) => {
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth() + i;
    const lastDayOfTargetMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const day = Math.min(now.getUTCDate(), lastDayOfTargetMonth);
    const dueDate = new Date(Date.UTC(year, month, day));
    return {
      payment_id: paymentId,
      installment_number: i + 1,
      amount_cents: base + (i === n - 1 ? remainder : 0),
      due_date: dueDate.toISOString().slice(0, 10),
      status: "pending" as const,
    };
  });
}

export interface PlanRow {
  id: string;
  school_id: string;
  course_id: string | null;
  program_id: string | null;
  amount_cents: number;
  currency: string | null;
  allow_full_payment: boolean;
  allow_installments: boolean;
  installment_count: number;
  /** 'flexible' = pay any amount, any number of times (flexible-installments.sql); missing = 'fixed'. */
  installment_mode?: string | null;
  /** Flexible plans only: the whole balance is due by this date (YYYY-MM-DD). */
  balance_due_date?: string | null;
  /** The registration fee is part of this price, not on top (registration-in-tuition.sql); missing = on top. */
  registration_included?: boolean;
}

/** A plan whose installments are "as many as the family wants" (flexible-installments.sql). */
export function isFlexiblePlan(plan: Pick<PlanRow, "installment_mode" | "allow_installments"> | null | undefined): boolean {
  return !!plan && plan.installment_mode === "flexible" && plan.allow_installments !== false;
}

/**
 * The single installment row of a flexible charge: the whole amount, due by
 * the plan's "pay by" date, or with no due date at all (never overdue).
 */
export function buildFlexibleInstallmentRow(paymentId: string, amountCents: number, balanceDueDate: string | null | undefined): InstallmentRow {
  const due = typeof balanceDueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(balanceDueDate) ? balanceDueDate : null;
  return { payment_id: paymentId, installment_number: 1, amount_cents: amountCents, due_date: due, status: "pending" };
}

export interface TuitionRepo {
  findProgramPlan(schoolId: string, programId: string): Promise<PlanRow | null>;
  /** A stand-alone course's plan (optional: older callers only bill programs). */
  findCoursePlan?(schoolId: string, courseId: string): Promise<PlanRow | null>;
  /**
   * The student's existing tuition record for this plan -- or for the same
   * program/course under an earlier plan, so replacing a price plan never
   * bills an enrolled student a second time.
   */
  findPayment(studentId: string, planId: string, scope?: { programId?: string | null; courseId?: string | null }): Promise<{ id: string; amount_cents: number; currency: string | null } | null>;
  /** What this student was billed as a registration fee that is part of this program's price (0 = nothing). */
  findIncludedRegistration?(studentId: string, programId: string): Promise<number>;
  /** Today at the school: the day the first installment is due. */
  today(schoolId: string): Promise<string>;
  insertPayment(row: Record<string, unknown>): Promise<{ id: string } | null>;
  insertInstallments(rows: InstallmentRow[]): Promise<boolean>;
  deletePayment(id: string): Promise<void>;
}

export type EnsureTuitionResult =
  | { outcome: "free" }
  | { outcome: "existing" | "created"; paymentId: string; amountCents: number; currency: string; installmentCount: number; flexible?: boolean }
  | { outcome: "error"; message: string };

/**
 * Makes sure an approved student has a tuition record for their program's
 * plan. Free programs (no plan, or amount 0) get nothing. Running it twice
 * returns the existing record instead of creating a second one.
 */
export async function ensureProgramTuitionPayment(
  repo: TuitionRepo,
  args: { schoolId: string; studentId: string; programId: string | null | undefined }
): Promise<EnsureTuitionResult> {
  if (!args.programId) return { outcome: "free" };
  const plan = await repo.findProgramPlan(args.schoolId, args.programId);
  return ensurePlanTuitionPayment(repo, { schoolId: args.schoolId, studentId: args.studentId, plan });
}

/** The same for a stand-alone course (a course with no program). */
export async function ensureCourseTuitionPayment(
  repo: TuitionRepo,
  args: { schoolId: string; studentId: string; courseId: string | null | undefined }
): Promise<EnsureTuitionResult> {
  if (!args.courseId || !repo.findCoursePlan) return { outcome: "free" };
  const plan = await repo.findCoursePlan(args.schoolId, args.courseId);
  return ensurePlanTuitionPayment(repo, { schoolId: args.schoolId, studentId: args.studentId, plan });
}

// One tuition record per student and plan / program / course. Two requests
// for the same student at once (a double click on Enroll, parallel bulk
// approvals) both saw "no record yet" and both inserted one: the student was
// billed twice. Calls for the same student run one after the other here
// (per instance); final-fixes.sql adds a unique index for the plan case
// across instances, and a duplicate insert then reads back the winner.
const tuitionLocks = new Map<string, Promise<unknown>>();
function withStudentLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = tuitionLocks.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  const tail = run.catch(() => undefined);
  tuitionLocks.set(key, tail);
  void tail.then(() => {
    if (tuitionLocks.get(key) === tail) tuitionLocks.delete(key);
  });
  return run;
}

export async function ensurePlanTuitionPayment(
  repo: TuitionRepo,
  args: { schoolId: string; studentId: string; plan: PlanRow | null }
): Promise<EnsureTuitionResult> {
  const plan = args.plan;
  if (!plan || plan.school_id !== args.schoolId || !(plan.amount_cents > 0)) return { outcome: "free" };
  return withStudentLock(`${args.studentId}`, () => ensurePlanTuitionPaymentLocked(repo, { ...args, plan }));
}

async function ensurePlanTuitionPaymentLocked(
  repo: TuitionRepo,
  args: { schoolId: string; studentId: string; plan: PlanRow }
): Promise<EnsureTuitionResult> {
  const plan = args.plan;

  const currency = (plan.currency || "usd").toLowerCase();
  // Flexible: one charge for the whole amount, paid in any amounts. Fixed
  // plans are billed exactly as before.
  const flexible = isFlexiblePlan(plan);
  const method: "full" | "installments" | "flexible" = flexible
    ? "flexible"
    : plan.allow_full_payment || !plan.allow_installments ? "full" : "installments";
  const installmentCount = method === "installments" ? Math.max(2, plan.installment_count || 2) : 1;

  // A student already billed for this plan (or this program / course under
  // an earlier plan, or before the plan switched between fixed and flexible)
  // keeps that charge: never a second one.
  const existing = await repo.findPayment(args.studentId, plan.id, { programId: plan.program_id, courseId: plan.course_id });
  if (existing) {
    return {
      outcome: "existing",
      paymentId: existing.id,
      amountCents: existing.amount_cents,
      currency: (existing.currency || currency).toLowerCase(),
      installmentCount,
    };
  }

  // The registration fee already billed as part of this price: the rest is the tuition.
  const included = plan.program_id && plan.registration_included !== undefined ? ((await repo.findIncludedRegistration?.(args.studentId, plan.program_id)) ?? 0) : 0;
  const amountCents = plan.amount_cents - included;
  if (amountCents <= 0) return { outcome: "free" };

  const today = await repo.today(plan.school_id);
  const payment = await repo.insertPayment({
    school_id: plan.school_id,
    student_id: args.studentId,
    tuition_plan_id: plan.id,
    course_id: plan.course_id,
    program_id: plan.program_id,
    amount_cents: amountCents,
    currency,
    payment_method: method,
    installment_count: installmentCount,
    status: "pending",
    provider: "manual",
  });
  if (!payment) {
    // Another instance won the race (unique index): use its record.
    const winner = await repo.findPayment(args.studentId, plan.id, { programId: plan.program_id, courseId: plan.course_id });
    if (winner) {
      return { outcome: "existing", paymentId: winner.id, amountCents: winner.amount_cents, currency: (winner.currency || currency).toLowerCase(), installmentCount };
    }
    return { outcome: "error", message: "Failed to create the tuition record" };
  }

  const rows = flexible
    ? [buildFlexibleInstallmentRow(payment.id, amountCents, plan.balance_due_date)]
    : buildInstallmentRows(payment.id, amountCents, installmentCount, today);
  const ok = await repo.insertInstallments(rows);
  if (!ok) {
    // No transaction spans the two inserts; without this an orphan payment
    // with no installments would read as "already paid".
    await repo.deletePayment(payment.id);
    return { outcome: "error", message: "Failed to create the tuition installments" };
  }

  return { outcome: "created", paymentId: payment.id, amountCents, currency, installmentCount, ...(flexible ? { flexible: true } : {}) };
}
