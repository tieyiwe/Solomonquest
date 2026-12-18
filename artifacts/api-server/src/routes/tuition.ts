import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { getStripe, isStripeConfigured } from "../lib/stripe";
import { requireSchoolFeature } from "../lib/featureFlags";
import { buildInstallmentRows } from "../lib/programTuition";
import { isSupportedCurrency } from "../lib/admissions";
import { recordInstallmentPayment, remainingForInstallment } from "../lib/tuitionLedgerHooks";
import { hasChargeKind, loadStudentLedgers } from "../lib/tuitionLedger";
import { logger } from "../lib/logger";

const router: IRouter = Router();

function canManageTuition(role: string | undefined): boolean {
  return role === "admin" || role === "super_admin" || role === "teacher";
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
    pricingNote: p.pricing_note ?? null,
    createdAt: p.created_at,
  };
}

// ─── GET /tuition-plans?courseId=&programId= ─────────────────────────────────
router.get("/tuition-plans", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const { courseId, programId } = req.query as { courseId?: string; programId?: string };

  let query = supabaseAdmin.from("tuition_plans").select("*").eq("school_id", req.schoolId ?? "");
  if (courseId) query = query.eq("course_id", courseId);
  if (programId) query = query.eq("program_id", programId);

  const { data, error } = await query;
  if (error) {
    res.status(500).json({ error: error.message });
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

  const { courseId, programId, amountCents, allowFullPayment, allowInstallments, installmentCount, currency, pricingNote } = req.body as {
    courseId?: string;
    programId?: string;
    amountCents?: number;
    allowFullPayment?: boolean;
    allowInstallments?: boolean;
    installmentCount?: number;
    currency?: string;
    pricingNote?: string | null;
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
  if (!Number.isInteger(amountCents) || amountCents > 100_000_000_00) {
    res.status(400).json({ error: "amountCents must be a whole number of cents" });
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

  const { data: existing } = await supabaseAdmin
    .from("tuition_plans")
    .select("id")
    .eq(scopeColumn, scopeId as string)
    .eq("school_id", req.schoolId ?? "")
    .maybeSingle();

  const row: Record<string, unknown> = {
    school_id: req.schoolId,
    course_id: courseId ?? null,
    program_id: programId ?? null,
    amount_cents: amountCents,
    allow_full_payment: allowFullPayment ?? true,
    allow_installments: allowInstallments ?? false,
    installment_count: allowInstallments ? Math.max(2, installmentCount ?? 2) : 1,
    created_by: req.userId,
    updated_at: new Date().toISOString(),
  };
  // Only sent when the caller set them, so older clients (course tuition
  // dialog) keep working on a database without the pricing_note column.
  if (currency !== undefined) row.currency = currency.toLowerCase();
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

  if (error || !data) {
    res.status(400).json({ error: error?.message ?? "Failed to save tuition plan" });
    return;
  }

  res.status(201).json(mapPlan(data));
});

// ─── DELETE /tuition-plans/:id ────────────────────────────────────────────────
router.delete("/tuition-plans/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!canManageTuition(req.userRole)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  // Before fees-and-tuition.sql, deleting a plan cascaded to every student's
  // tuition record (their charges). Refuse while students are billed on it.
  if (!(await hasChargeKind())) {
    const { count: billed } = await supabaseAdmin
      .from("tuition_payments")
      .select("id", { count: "exact", head: true })
      .eq("tuition_plan_id", id)
      .eq("school_id", req.schoolId ?? "");
    if (billed) {
      res.status(409).json({ error: "Students are already billed on this plan. Set the price to Free instead, or run fees-and-tuition.sql first." });
      return;
    }
  }

  const { error, count } = await supabaseAdmin
    .from("tuition_plans")
    .delete({ count: "exact" })
    .eq("id", id)
    .eq("school_id", req.schoolId ?? "");
  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  if (!count) {
    res.status(404).json({ error: "Tuition plan not found" });
    return;
  }
  res.sendStatus(204);
});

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
router.post("/tuition-payments", requireAuth, requireSchoolFeature("tuition"), async (req: AuthenticatedRequest, res): Promise<void> => {
  const { tuitionPlanId, paymentMethod } = req.body as { tuitionPlanId?: string; paymentMethod?: "full" | "installments" };

  if (!tuitionPlanId || (paymentMethod !== "full" && paymentMethod !== "installments")) {
    res.status(400).json({ error: "tuitionPlanId and paymentMethod ('full' or 'installments') are required" });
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
  if (plan.school_id !== req.schoolId) {
    res.status(403).json({ error: "This tuition plan does not belong to your school" });
    return;
  }
  if (paymentMethod === "full" && !plan.allow_full_payment) {
    res.status(400).json({ error: "Full payment is not offered for this plan" });
    return;
  }
  if (paymentMethod === "installments" && !plan.allow_installments) {
    res.status(400).json({ error: "Installment payment is not offered for this plan" });
    return;
  }

  const installmentCount = paymentMethod === "installments" ? plan.installment_count : 1;

  // Idempotent per (student, plan): the apply page only remembers the
  // payment it created in React state, so a reload (which is exactly what
  // a Stripe redirect back to the page is) followed by clicking Pay again
  // created a brand-new tuition_payments row + installments for the same
  // plan. The student could then be charged twice for one course, and the
  // accounting/balances view double-counted what they owed. Hand back the
  // existing payment instead — the caller already handles "next unpaid
  // installment" / "already fully paid" from there.
  const { data: existingPayment } = await supabaseAdmin
    .from("tuition_payments")
    .select("*")
    .eq("student_id", req.userId ?? "")
    .eq("tuition_plan_id", plan.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existingPayment) {
    const { data: existingInstallments } = await supabaseAdmin
      .from("tuition_installments")
      .select("*")
      .eq("payment_id", existingPayment.id)
      .order("installment_number", { ascending: true });
    res.status(200).json(mapPayment(existingPayment, existingInstallments ?? []));
    return;
  }

  const { data: payment, error: paymentError } = await supabaseAdmin
    .from("tuition_payments")
    .insert({
      school_id: plan.school_id,
      student_id: req.userId,
      tuition_plan_id: plan.id,
      course_id: plan.course_id,
      program_id: plan.program_id,
      amount_cents: plan.amount_cents,
      currency: plan.currency,
      payment_method: paymentMethod,
      installment_count: installmentCount,
      status: "pending",
      provider: "manual",
    })
    .select()
    .single();

  if (paymentError || !payment) {
    res.status(400).json({ error: paymentError?.message ?? "Failed to start payment" });
    return;
  }

  // Even split, remainder on the last one, due monthly from today (UTC,
  // day-of-month clamped) -- see buildInstallmentRows.
  const installmentRows = buildInstallmentRows(payment.id as string, plan.amount_cents as number, installmentCount);

  const { data: installments, error: installmentsError } = await supabaseAdmin
    .from("tuition_installments")
    .insert(installmentRows)
    .select();

  if (installmentsError) {
    // No transaction spans the two inserts, so a failed installments insert
    // left an orphan tuition_payments row with zero installments — which
    // then read as "Already fully paid" on checkout (no unpaid installment
    // to find) and, with the idempotency check above, would be returned
    // forever. Compensate by removing the payment row.
    await supabaseAdmin.from("tuition_payments").delete().eq("id", payment.id);
    res.status(400).json({ error: installmentsError.message });
    return;
  }

  res.status(201).json(mapPayment(payment, installments ?? []));
});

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
    if (!isOwnPayment && !isSchoolStaff) {
      res.status(403).json({ error: "Not authorized to modify this payment" });
      return;
    }

    // A student "paying" their own tuition here moves no money but credits
    // the ledger. In production (where STRIPE_SECRET_KEY may simply not be
    // set yet) that let any student clear their balance from the apply
    // page's test-mode fallback. Only school staff recording money they
    // received ("Mark paid") stay allowed there; the test path needs
    // ALLOW_SIMULATED_PAYMENTS=true.
    const simulationAllowed =
      process.env.NODE_ENV !== "production" || process.env.ALLOW_SIMULATED_PAYMENTS === "true";
    if (!(isSchoolStaff && !isOwnPayment) && !simulationAllowed) {
      res.status(503).json({ error: "Online payment isn't available yet. Contact your school to pay." });
      return;
    }

    const { data: installments, error: instError } = await supabaseAdmin
      .from("tuition_installments")
      .select("*")
      .eq("payment_id", id)
      .order("installment_number", { ascending: true });

    if (instError) {
      res.status(500).json({ error: instError.message });
      return;
    }

    const nextUnpaid = (installments ?? []).find((i) => i.status !== "paid");
    if (!nextUnpaid) {
      res.status(400).json({ error: "Already fully paid" });
      return;
    }

    await supabaseAdmin
      .from("tuition_installments")
      .update({ status: "paid", paid_at: new Date().toISOString() })
      .eq("id", nextUnpaid.id);

    const allPaid = (installments ?? []).every((i) => i.id === nextUnpaid.id || i.status === "paid");
    const newStatus = allPaid ? "paid" : "partial";

    const { data: updatedPayment, error: updateError } = await supabaseAdmin
      .from("tuition_payments")
      .update({ status: newStatus, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select()
      .single();

    if (updateError || !updatedPayment) {
      res.status(500).json({ error: updateError?.message ?? "Failed to update payment" });
      return;
    }

    // Balances are computed from the tuition ledger, so the amount this
    // marks as received must be in it too (what was still owed on the
    // installment). Staff use this as "Mark paid" for offline money.
    await recordInstallmentPayment({
      schoolId: payment.school_id as string,
      studentId: payment.student_id as string,
      paymentId: payment.id as string,
      installmentId: nextUnpaid.id as string,
      currency: payment.currency as string,
      source: isSchoolStaff && !isOwnPayment ? "manual" : "simulated",
      method: "other",
      note: isSchoolStaff && !isOwnPayment ? "Marked paid from the Tuition page" : "Test payment (simulated, no money moved)",
      recordedBy: req.userId ?? null,
    });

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
// to redirect to. The actual "mark as paid" happens in the webhook handler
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
      res.status(500).json({ error: instError.message });
      return;
    }

    const nextUnpaid = (installments ?? []).find((i) => i.status !== "paid");
    if (!nextUnpaid) {
      res.status(400).json({ error: "Already fully paid" });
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
    const amountDue = await remainingForInstallment(
      payment.school_id as string,
      payment.student_id as string,
      nextUnpaid.id as string,
      nextUnpaid.amount_cents as number
    );
    if (amountDue <= 0) {
      res.status(400).json({ error: "This installment is already covered." });
      return;
    }

    const appUrl = process.env.APP_URL ?? "";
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
      const session = await stripe.checkout.sessions.create(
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
                unit_amount: amountDue,
              },
              quantity: 1,
            },
          ],
          client_reference_id: nextUnpaid.id as string,
          metadata: {
            tuition_payment_id: payment.id as string,
            tuition_installment_id: nextUnpaid.id as string,
          },
          success_url: `${appUrl}${returnPath}?checkout=success`,
          cancel_url: `${appUrl}${returnPath}?checkout=cancelled`,
        },
        { stripeAccount: school.stripe_connect_account_id as string }
      );

      await supabaseAdmin
        .from("tuition_installments")
        .update({ stripe_checkout_session_id: session.id })
        .eq("id", nextUnpaid.id);

      res.json({ url: session.url });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? "Failed to start checkout" });
    }
  }
);

// ─── GET /tuition-payments/me ─────────────────────────────────────────────────
router.get("/tuition-payments/me", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const { data: payments, error } = await supabaseAdmin
    .from("tuition_payments")
    .select("*")
    .eq("student_id", req.userId ?? "")
    .order("created_at", { ascending: false });

  if (error) {
    res.status(500).json({ error: error.message });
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
    res.status(500).json({ error: instError.message });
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
    res.status(500).json({ error: error.message });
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
