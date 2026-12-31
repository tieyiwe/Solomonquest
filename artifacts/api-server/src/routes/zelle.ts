import { refuseOwnRecord } from "../lib/ownRecords";
import { addDays, dayIn, dayNoon, latestPaidOn, schoolToday, schoolZone } from "../lib/schoolDay";
import { nothingToPayFor } from "../lib/closedPrograms";
import { peopleExported } from "../lib/peopleWatch";
import { Router, type IRouter, type Response } from "express";
import rateLimit from "express-rate-limit";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { logger } from "../lib/logger";
import { must } from "../lib/must";
import { namedUuid } from "../lib/namedUuid";
import { isSmtpConfigured } from "../lib/email";
import { requireConfirmedEmail } from "../lib/emailGate";
import { logPlatformAction } from "../lib/auditLog";
import { requireOwnerPower } from "../lib/ownerPowers";
import { tellOwnerPayoutChanged } from "../lib/payoutNotice";
import { EntryExistsError, LedgerUnavailableError, getSchoolPaymentInfo, loadStudentLedger, profileNames, recordLedgerEntry, voidLedgerEntry } from "../lib/tuitionLedger";
import { isCalendarDate, MAX_MONEY_CENTS, normCurrency, toCsvCell } from "../lib/tuitionLedgerCore";
import { sendPaymentConfirmation } from "../lib/paymentConfirmation";
import { markApplicationFeePaid } from "../lib/admissionApproval";
import { confirmFeeCheckout } from "./admissions";
import { afterEnrollmentFeePaid } from "../lib/standaloneEnrollment";
import { isStripeConfigured } from "../lib/stripe";
import { schoolRoleOf, tenantLookupFailed } from "../lib/tenant";
import {
  LIMITS,
  MAX_REPORTS_PER_HOUR,
  ZELLE_CURRENCY,
  checkMemoToken,
  checkTuitionAmount,
  cleanText,
  displayHandle,
  findDuplicate,
  isMemoCode,
  ledgerReference,
  memoToken,
  validateZelleSettings,
  type PendingLite,
  type ReportPurpose,
} from "../lib/zelleCore";
import {
  ZelleUnavailableError,
  freshMemoCode,
  isMissingRelation,
  loadZelleSettings,
  memoSecret,
  moneyFor,
  notifyPeople,
  publicZelle,
  schoolAdminIds,
  validQrUrl,
} from "../lib/zellePayments";

/**
 * Zelle payments (tuition and application fees).
 *
 * Zelle has no merchant API, so nothing here moves or verifies money. The
 * payer sends it from their own bank app with a memo code, reports "I've
 * sent it", and a school admin confirms once it shows in the school's bank.
 * Only then is the ledger payment recorded / the application fee marked paid.
 *
 * Payer
 *   GET  /zelle/pay-info?studentId=|applicationId=   recipient, a memo code, amounts, reports
 *   POST /zelle/reports                              "I've sent it" (pending report)
 *   POST /zelle/reports/:id/cancel                   payer withdraws a pending report
 * School admin
 *   GET  /accounting/zelle/settings                  Zelle setup
 *   PUT  /accounting/zelle/settings
 *   GET  /accounting/zelle/reports?status=           the confirmation queue
 *   POST /accounting/zelle/reports/:id/confirm       received: record the payment
 *   POST /accounting/zelle/reports/:id/reject        not received: tell the payer why
 *   GET  /accounting/export/zelle                    CSV of every report
 *
 * The service-role client bypasses RLS, so every route checks who is asking
 * and scopes every query to their school / their own (or linked child's) money.
 */

const router: IRouter = Router();

/** Ties a confirmed report to its ledger entry (undo voids that entry). Checked, tried twice, and loud when it fails. */
async function linkLedgerEntry(reportId: string, ledgerEntryId: string): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { error } = await supabaseAdmin.from("manual_payment_reports").update({ ledger_entry_id: ledgerEntryId }).eq("id", reportId);
    if (!error) return;
    if (attempt === 1) logger.error({ err: error.message, reportId, ledgerEntryId }, "[zelle] couldn't link the report to its ledger entry");
  }
}

// Per-IP cap on report creation on top of the per-payer hourly cap below.
const reportLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: "Too many requests. Please wait a few minutes and try again." },
});

function param(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

function isAccountingAdmin(req: AuthenticatedRequest): boolean {
  return req.userRole === "admin" || req.userRole === "super_admin";
}

function requireSchoolAdmin(req: AuthenticatedRequest, res: Response): string | null {
  if (!isAccountingAdmin(req)) {
    res.status(403).json({ error: "Forbidden" });
    return null;
  }
  if (!req.schoolId) {
    res.status(400).json({ error: "Your account isn't linked to a school." });
    return null;
  }
  return req.schoolId;
}

function fail(res: Response, err: unknown, fallback: string): void {
  if (err instanceof ZelleUnavailableError || err instanceof LedgerUnavailableError) {
    res.status(503).json({ error: err.message });
    return;
  }
  logger.error({ err }, fallback);
  res.status(500).json({ error: fallback });
}

const fullName = (p: { first_name?: unknown; last_name?: unknown } | null | undefined) =>
  `${(p?.first_name as string) ?? ""} ${(p?.last_name as string) ?? ""}`.trim();

// ─── Who is paying for what ─────────────────────────────────────────────────

interface Target {
  purpose: ReportPurpose;
  schoolId: string;
  studentId: string;
  applicationId: string | null;
  application?: Record<string, unknown>;
  /** The payer is a parent paying for a linked child. */
  forChild: boolean;
}

async function isParentOf(parentId: string, studentId: string): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from("parent_student_links")
    .select("id")
    .eq("parent_id", parentId)
    .eq("student_id", studentId)
    .maybeSingle();
  return !!data;
}

/**
 * Tuition: the caller's own balance (a student of a school), or a linked
 * child's (a parent). Application fee: the caller's own application.
 */
async function resolveTarget(req: AuthenticatedRequest, res: Response, q: { studentId?: unknown; applicationId?: unknown }): Promise<Target | null> {
  const userId = req.userId as string;
  const applicationId = typeof q.applicationId === "string" && q.applicationId ? q.applicationId : null;
  if (applicationId) {
    const { data: app } = await supabaseAdmin.from("student_applications").select("*").eq("id", applicationId).maybeSingle();
    if (!app || app.applicant_id !== userId) {
      res.status(404).json({ error: "Application not found" });
      return null;
    }
    return { purpose: "application_fee", schoolId: app.school_id as string, studentId: userId, applicationId, application: app as Record<string, unknown>, forChild: false };
  }
  const studentId = typeof q.studentId === "string" && q.studentId ? q.studentId : userId;
  if (studentId === userId) {
    if (req.userRole !== "student" || !req.schoolId) {
      res.status(403).json({ error: "Only students can pay their own tuition here." });
      return null;
    }
    return { purpose: "tuition", schoolId: req.schoolId, studentId, applicationId: null, forChild: false };
  }
  if (req.userRole !== "parent" || !(await isParentOf(userId, studentId))) {
    res.status(403).json({ error: "You can only pay your own (or your linked student's) tuition." });
    return null;
  }
  const { data: student } = await supabaseAdmin.from("profiles").select("id, school_id").eq("id", studentId).maybeSingle();
  // Whose books, the same rule as the parent's statement page (GET
  // /tuition/students/:id/statement in tuition-ledger.ts): a parent who works
  // in a school pays toward THAT school's balance, for a child who belongs
  // to it; a parent with no school, toward the child's active school. Using
  // the child's active school here let a parent of another school read that
  // school's balance and report payments to it, and showed a parent the
  // amounts of a different school than the statement on the same page.
  let schoolId = (student?.school_id as string | null | undefined) ?? null;
  if (student && req.schoolId) {
    try {
      schoolId = (await schoolRoleOf(studentId, req.schoolId)) ? req.schoolId : null;
    } catch {
      tenantLookupFailed(res);
      return null;
    }
  }
  if (!student || !schoolId) {
    res.status(404).json({ error: "Student not found" });
    return null;
  }
  return { purpose: "tuition", schoolId, studentId, applicationId: null, forChild: true };
}

const memoScope = (tg: Target, payerId: string) => `${tg.schoolId}|${payerId}|${tg.studentId}|${tg.purpose}|${tg.applicationId ?? ""}`;

type ReportRow = Record<string, unknown> & {
  id: string; school_id: string; payer_id: string; student_id: string; purpose: ReportPurpose; status: string;
  amount_cents: number; currency: string; memo_code: string; application_id: string | null;
};

function mapReport(r: ReportRow, names?: Map<string, string>) {
  return {
    id: r.id,
    method: r.method ?? "zelle",
    purpose: r.purpose,
    status: r.status,
    payerId: r.payer_id,
    payerName: names?.get(r.payer_id) ?? null,
    studentId: r.student_id,
    studentName: names?.get(r.student_id) ?? null,
    applicationId: r.application_id ?? null,
    amountCents: r.amount_cents,
    currency: r.currency,
    memoCode: r.memo_code,
    confirmationRef: (r.confirmation_ref as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    reviewNote: (r.review_note as string | null) ?? null,
    reviewedAt: (r.reviewed_at as string | null) ?? null,
    reviewedByName: r.reviewed_by ? names?.get(r.reviewed_by as string) ?? null : null,
    receivedAmountCents: (r.received_amount_cents as number | null) ?? null,
    receivedOn: (r.received_on as string | null) ?? null,
    ledgerEntryId: (r.ledger_entry_id as string | null) ?? null,
    receiptPath: r.ledger_entry_id ? `/receipts/${r.ledger_entry_id}` : null,
    createdAt: r.created_at as string,
  };
}

async function reportsFor(tg: Target): Promise<ReportRow[]> {
  let q = supabaseAdmin.from("manual_payment_reports").select("*").eq("school_id", tg.schoolId).eq("purpose", tg.purpose);
  q = tg.applicationId ? q.eq("application_id", tg.applicationId) : q.eq("student_id", tg.studentId);
  const { data, error } = await q.order("created_at", { ascending: false }).limit(50);
  if (error) {
    if (isMissingRelation(error)) throw new ZelleUnavailableError();
    throw new Error(error.message);
  }
  return (data ?? []) as ReportRow[];
}

/** What the payer may report: USD outstanding / next installment, or the fee. */
async function amountsFor(tg: Target, pending: ReportRow[]) {
  if (tg.purpose === "application_fee") {
    const app = tg.application!;
    return {
      currency: normCurrency(app.fee_currency as string),
      feeCents: (app.fee_amount_cents as number | null) ?? 0,
      feeStatus: (app.fee_status as string) ?? "not_required",
      outstandingCents: app.fee_status === "awaiting_payment" ? ((app.fee_amount_cents as number | null) ?? 0) : 0,
      nextCents: null as number | null,
      pendingCents: pending.filter((r) => r.status === "pending").reduce((s, r) => s + r.amount_cents, 0),
      otherCurrencyOwed: false,
    };
  }
  const ledger = await loadStudentLedger(tg.schoolId, tg.studentId);
  const st = ledger.statement;
  const usd = st.totals.find((x) => x.currency === ZELLE_CURRENCY);
  const nextUsd = st.items.find((i) => i.remainingCents > 0 && i.item.currency === ZELLE_CURRENCY);
  return {
    currency: ZELLE_CURRENCY,
    feeCents: null as number | null,
    feeStatus: null as string | null,
    outstandingCents: usd?.outstandingCents ?? 0,
    nextCents: nextUsd ? nextUsd.remainingCents : null,
    pendingCents: pending.filter((r) => r.status === "pending" && normCurrency(r.currency) === ZELLE_CURRENCY).reduce((s, r) => s + r.amount_cents, 0),
    otherCurrencyOwed: st.totals.some((x) => x.currency !== ZELLE_CURRENCY && x.outstandingCents > 0),
    legacy: ledger.legacy,
  };
}

// ─── Payer: what to send, and to whom ───────────────────────────────────────
router.get("/zelle/pay-info", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const tg = await resolveTarget(req, res, req.query as Record<string, unknown>);
  if (!tg) return;
  try {
    const [settings, school] = await Promise.all([loadZelleSettings(tg.schoolId), getSchoolPaymentInfo(tg.schoolId)]);
    const zelle = publicZelle(settings);
    const base = {
      purpose: tg.purpose,
      studentId: tg.studentId,
      applicationId: tg.applicationId,
      schoolName: school.name,
      paymentInstructions: school.paymentInstructions,
      onlinePayments: tg.purpose === "tuition" ? school.onlinePayments : await feeCardReady(tg.schoolId),
    };
    if (!zelle) {
      res.json({ ...base, available: false, reason: settings.tableMissing ? "not_set_up" : "not_enabled", zelle: null, reports: [] });
      return;
    }
    const rows = await reportsFor(tg);
    const names = await profileNames(rows.flatMap((r) => [r.payer_id, r.student_id]));
    const amounts = await amountsFor(tg, rows);
    // Closed since they applied and not decided: don't ask for the fee now. (Money already sent can still be reported.)
    const closed = !!tg.application && !!(await nothingToPayFor(tg.application));
    const reason =
      amounts.currency !== ZELLE_CURRENCY
        ? "currency"
        : amounts.outstandingCents <= 0
        ? "nothing_owed"
        : tg.purpose === "tuition" && amounts.outstandingCents - amounts.pendingCents <= 0
        ? "all_reported"
        : closed
        ? "program_closed"
        : null;
    const memo = reason ? null : await freshMemoCode(tg.schoolId);
    res.json({
      ...base,
      available: !reason,
      reason,
      zelle,
      memoCode: memo,
      memoToken: memo ? memoToken(memoSecret(), memo, memoScope(tg, req.userId as string)) : null,
      amounts,
      reports: rows.map((r) => ({ ...mapReport(r, names), mine: r.payer_id === req.userId })),
    });
  } catch (err) {
    fail(res, err, "Failed to load Zelle details");
  }
});

async function feeCardReady(schoolId: string): Promise<boolean> {
  if (!isStripeConfigured()) return false;
  const { data } = await supabaseAdmin
    .from("schools")
    .select("stripe_connect_account_id, stripe_connect_charges_enabled")
    .eq("id", schoolId)
    .maybeSingle();
  return !!(data?.stripe_connect_account_id && data?.stripe_connect_charges_enabled);
}

// ─── Payer: "I've sent it" ──────────────────────────────────────────────────
router.post("/zelle/reports", reportLimiter, requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const purpose = body.purpose === "application_fee" ? "application_fee" : body.purpose === "tuition" ? "tuition" : null;
  if (!purpose) {
    res.status(400).json({ error: "purpose must be tuition or application_fee" });
    return;
  }
  if (purpose === "application_fee" && (typeof body.applicationId !== "string" || !body.applicationId)) {
    res.status(400).json({ error: "applicationId is required for an application fee" });
    return;
  }
  const tg = await resolveTarget(req, res, purpose === "application_fee" ? { applicationId: body.applicationId } : { studentId: body.studentId ?? req.userId });
  if (!tg) return;
  const payerId = req.userId as string;
  const confirmationRef = cleanText(body.confirmationRef, 200).replace(/\s+/g, " ");
  if (confirmationRef.length > LIMITS.confirmationRef) {
    res.status(400).json({ error: `Keep the confirmation number under ${LIMITS.confirmationRef} characters.`, field: "confirmationRef" });
    return;
  }
  const note = cleanText(body.note, 2000);
  if (note.length > LIMITS.note) {
    res.status(400).json({ error: `Keep the note under ${LIMITS.note} characters.`, field: "note" });
    return;
  }
  const memo = body.memoCode;
  if (!isMemoCode(memo) || !checkMemoToken(memoSecret(), memo, memoScope(tg, payerId), body.memoToken)) {
    res.status(400).json({ code: "memo_invalid", error: "This payment code has expired. Reload the page to get a new one." });
    return;
  }

  try {
    const settings = await loadZelleSettings(tg.schoolId);
    if (!settings.enabled) {
      res.status(409).json({ code: "zelle_off", error: "This school isn't taking Zelle payments right now." });
      return;
    }

    // Per payer: at most MAX_REPORTS_PER_HOUR reports an hour.
    const { count: recent, error: countErr } = await supabaseAdmin
      .from("manual_payment_reports")
      .select("id", { count: "exact", head: true })
      .eq("payer_id", payerId)
      .gte("created_at", new Date(Date.now() - 3600_000).toISOString());
    if (countErr && isMissingRelation(countErr)) throw new ZelleUnavailableError();
    if ((recent ?? 0) >= MAX_REPORTS_PER_HOUR) {
      res.status(429).json({ code: "rate_limited", error: "You've reported a lot of payments in the last hour. Please try again later." });
      return;
    }

    const rows = await reportsFor(tg);
    const amounts = await amountsFor(tg, rows);
    if (amounts.currency !== ZELLE_CURRENCY) {
      res.status(400).json({ code: "currency", error: "Zelle payments are in US dollars only; this balance is billed in another currency." });
      return;
    }
    let amountCents: number;
    if (tg.purpose === "application_fee") {
      if (amounts.feeStatus !== "awaiting_payment") {
        res.status(409).json({ code: "nothing_owed", error: amounts.feeStatus === "paid" ? "This application fee is already paid." : "No application fee is due." });
        return;
      }
      amountCents = amounts.feeCents ?? 0;
      if (amountCents <= 0) {
        res.status(409).json({ code: "nothing_owed", error: "No application fee is due." });
        return;
      }
      // (A second report for the same fee is the duplicate question below.)
    } else {
      const check = checkTuitionAmount({
        option: body.option,
        amountCents: body.amountCents,
        outstandingCents: amounts.outstandingCents,
        nextDueCents: amounts.nextCents,
        pendingCents: amounts.pendingCents,
      });
      if (!check.ok) {
        res.status(400).json({ code: check.code, error: check.error, outstandingCents: amounts.outstandingCents, pendingCents: amounts.pendingCents });
        return;
      }
      amountCents = check.amountCents!;
    }

    const dup = findDuplicate(rows as unknown as PendingLite[], { purpose: tg.purpose, studentId: tg.studentId, applicationId: tg.applicationId, amountCents });
    if (dup && body.confirmDuplicate !== true) {
      res.status(409).json({
        code: "duplicate",
        error: "You already reported this payment. Report another one?",
        existing: mapReport(dup as unknown as ReportRow),
      });
      return;
    }

    const { data: created, error } = await supabaseAdmin
      .from("manual_payment_reports")
      .insert({
        school_id: tg.schoolId,
        method: "zelle",
        payer_id: payerId,
        student_id: tg.studentId,
        purpose: tg.purpose,
        tuition_payment_id: null,
        application_id: tg.applicationId,
        amount_cents: amountCents,
        currency: ZELLE_CURRENCY,
        memo_code: memo,
        confirmation_ref: confirmationRef || null,
        note: note || null,
        status: "pending",
      })
      .select()
      .single();
    if (error || !created) {
      if (error?.code === "23505") {
        res.status(409).json({ code: "memo_used", error: "This payment code was already used. Reload the page to get a new one." });
        return;
      }
      if (isMissingRelation(error)) throw new ZelleUnavailableError();
      throw new Error(error?.message ?? "insert failed");
    }
    const report = created as ReportRow;

    // Tell the school's admins there's a Zelle payment to look for.
    const names = await profileNames([payerId, tg.studentId]);
    const payerName = names.get(payerId) ?? "";
    const studentName = names.get(tg.studentId) ?? "";
    void notifyPeople({
      schoolId: tg.schoolId,
      userIds: await schoolAdminIds(tg.schoolId),
      type: "zelle_payment_reported",
      titleKey: "zelle.admin_reported.title",
      bodyKey: tg.purpose === "application_fee" ? "zelle.admin_reported.body_fee" : tg.forChild ? "zelle.admin_reported.body_parent" : "zelle.admin_reported.body",
      params: (locale) => ({ payer: payerName, student: studentName, amount: moneyFor(locale, amountCents, ZELLE_CURRENCY), memo }),
      link: "/dashboard/admin/accounting?tab=zelle",
      about: [payerId, tg.studentId],
      metadata: { reportId: report.id },
    });

    res.status(201).json({ report: { ...mapReport(report, names), mine: true } });
  } catch (err) {
    fail(res, err, "Failed to report the payment");
  }
});

router.post("/zelle/reports/:id/cancel", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  try {
    const { data, error } = await supabaseAdmin
      .from("manual_payment_reports")
      .update({ status: "cancelled", updated_at: new Date().toISOString() })
      .eq("id", param(req.params.id))
      .eq("payer_id", req.userId as string)
      .eq("status", "pending")
      .select()
      .maybeSingle();
    if (error) {
      if (isMissingRelation(error)) throw new ZelleUnavailableError();
      throw new Error(error.message);
    }
    if (!data) {
      const { data: existing } = await supabaseAdmin.from("manual_payment_reports").select("id, payer_id, status").eq("id", param(req.params.id)).maybeSingle();
      if (!existing || existing.payer_id !== req.userId) res.status(404).json({ error: "Report not found" });
      else res.status(409).json({ code: "not_pending", error: "The school has already reviewed this payment.", status: existing.status });
      return;
    }
    res.json({ report: { ...mapReport(data as ReportRow), mine: true } });
  } catch (err) {
    fail(res, err, "Failed to cancel the report");
  }
});

// ─── Admin: setup ───────────────────────────────────────────────────────────
async function pendingCount(schoolId: string): Promise<number> {
  const { count, error } = await supabaseAdmin
    .from("manual_payment_reports")
    .select("id", { count: "exact", head: true })
    .eq("school_id", schoolId)
    .eq("status", "pending");
  // Unknown isn't none: the recipient was changed without the warning that
  // payments sent to the old one are still waiting to be checked.
  if (error && !isMissingRelation(error)) throw new Error(error.message);
  return error ? 0 : count ?? 0;
}

function settingsView(s: Awaited<ReturnType<typeof loadZelleSettings>>) {
  return {
    enabled: s.enabled,
    recipientName: s.recipientName ?? "",
    handle: s.handle ?? "",
    handleDisplay: s.handle ? displayHandle(s.handle, s.handleType) : "",
    handleType: s.handleType,
    instructions: s.instructions ?? "",
    qrUrl: s.qrUrl,
    updatedAt: s.updatedAt,
    setUp: !s.tableMissing,
  };
}

router.get("/accounting/zelle/settings", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  try {
    const [s, pending, school] = await Promise.all([loadZelleSettings(schoolId), pendingCount(schoolId), getSchoolPaymentInfo(schoolId)]);
    res.json({ ...settingsView(s), schoolId, pendingCount: pending, schoolName: school.name, emailEnabled: isSmtpConfigured() });
  } catch (err) {
    fail(res, err, "Failed to load Zelle settings");
  }
});

router.put("/accounting/zelle/settings", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  // Where families send money is the owner's to set (or an admin they allow).
  if (!(await requireOwnerPower(req, res, schoolId, "payouts"))) return;
  // Where payers send money: only once the person confirmed their email (lib/emailGate.ts).
  if (!(await requireConfirmedEmail(req, res))) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const v = validateZelleSettings(body);
  if (!v.ok) {
    res.status(400).json({ error: v.error, field: v.field });
    return;
  }
  const qr = validQrUrl(body.qrUrl, schoolId);
  if (qr === false) {
    res.status(400).json({ error: "Upload the QR code image here; links to other sites aren't accepted.", field: "qrUrl" });
    return;
  }
  try {
    const before = await loadZelleSettings(schoolId);
    if (before.tableMissing) throw new ZelleUnavailableError();
    const recipientChanged = (before.handle ?? null) !== v.value.handle || (before.recipientName ?? null) !== v.value.recipientName;
    const turningOff = before.enabled && !v.value.enabled;
    if ((recipientChanged && before.handle) || turningOff) {
      const pending = await pendingCount(schoolId);
      if (pending > 0 && body.confirmPending !== true) {
        res.status(409).json({
          code: "pending_reports",
          pendingCount: pending,
          error: `${pending} Zelle payment${pending === 1 ? " is" : "s are"} still waiting for you to confirm. Payers sent ${pending === 1 ? "it" : "them"} to the current recipient: check your bank before changing it.`,
        });
        return;
      }
    }
    const now = new Date().toISOString();
    const { error } = await supabaseAdmin.from("school_payment_methods").upsert(
      {
        school_id: schoolId,
        zelle_enabled: v.value.enabled,
        zelle_recipient_name: v.value.recipientName,
        zelle_handle: v.value.handle,
        zelle_handle_type: v.value.handleType,
        zelle_instructions: v.value.instructions,
        zelle_qr_url: qr,
        zelle_updated_at: now,
        zelle_updated_by: req.userId ?? null,
      },
      { onConflict: "school_id" }
    );
    if (error) {
      if (isMissingRelation(error)) throw new ZelleUnavailableError();
      throw new Error(error.message);
    }
    void logPlatformAction({
      action: "zelle_settings_updated",
      performedBy: req.userId,
      targetType: "school",
      targetId: schoolId,
      metadata: {
        enabled: { from: before.enabled, to: v.value.enabled },
        recipientName: { from: before.recipientName, to: v.value.recipientName },
        handle: { from: before.handle, to: v.value.handle },
        instructionsChanged: (before.instructions ?? null) !== v.value.instructions,
        qrCode: { from: !!before.qrUrl, to: !!qr },
      },
    });
    // Where families send money changed, by someone other than the owner: the owner is told.
    const goesTo = v.value.enabled && v.value.handle ? [v.value.recipientName, v.value.handle].filter(Boolean).join(", ") : null;
    const wentTo = before.enabled && before.handle ? [before.recipientName, before.handle].filter(Boolean).join(", ") : null;
    // The picture families scan, and the note beside it ("send it to someone
    // else"), say where to pay as much as the name does.
    const note = !!goesTo && (before.instructions ?? null) !== v.value.instructions;
    if (goesTo !== wentTo) tellOwnerPayoutChanged({ schoolId, actorId: req.userId, kind: "zelle", recipient: goesTo, note });
    else if (goesTo && (before.qrUrl ?? null) !== qr) tellOwnerPayoutChanged({ schoolId, actorId: req.userId, kind: "zelle_details", note });
    else if (note) tellOwnerPayoutChanged({ schoolId, actorId: req.userId, kind: "zelle_note" });
    const after = await loadZelleSettings(schoolId);
    res.json({ ...settingsView(after), pendingCount: await pendingCount(schoolId).catch(() => 0) });
  } catch (err) {
    fail(res, err, "Failed to save Zelle settings");
  }
});

// ─── Admin: the confirmation queue ──────────────────────────────────────────
const STATUSES = ["pending", "confirmed", "rejected", "cancelled"];

router.get("/accounting/zelle/reports", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  const status = String((req.query as Record<string, unknown>).status ?? "pending");
  try {
    let q = supabaseAdmin.from("manual_payment_reports").select("*").eq("school_id", schoolId);
    if (STATUSES.includes(status)) q = q.eq("status", status);
    const { data, error } = await q.order("created_at", { ascending: status === "pending" }).limit(200);
    if (error) {
      if (isMissingRelation(error)) {
        res.json({ reports: [], pendingCount: 0, setUp: false });
        return;
      }
      throw new Error(error.message);
    }
    const rows = (data ?? []) as ReportRow[];
    const names = await profileNames(rows.flatMap((r) => [r.payer_id, r.student_id, (r.reviewed_by as string) ?? ""]));
    const { data: emails } = rows.length
      ? await supabaseAdmin.from("profiles").select("id, email").in("id", Array.from(new Set(rows.flatMap((r) => [r.payer_id, r.student_id]))))
      : { data: [] as Record<string, unknown>[] };
    const emailById = new Map((emails ?? []).map((p) => [p.id as string, (p.email as string) ?? null]));
    res.json({
      reports: rows.map((r) => ({ ...mapReport(r, names), payerEmail: emailById.get(r.payer_id) ?? null, payerIsStudent: r.payer_id === r.student_id })),
      pendingCount: rows.length < 200 && status === "pending" ? rows.length : await pendingCount(schoolId),
      setUp: true,
    });
  } catch (err) {
    fail(res, err, "Failed to load Zelle payments");
  }
});

async function loadOwnReport(req: AuthenticatedRequest, res: Response, schoolId: string): Promise<ReportRow | null> {
  const { data, error } = await supabaseAdmin.from("manual_payment_reports").select("*").eq("id", param(req.params.id)).maybeSingle();
  if (error && isMissingRelation(error)) throw new ZelleUnavailableError();
  if (!data || data.school_id !== schoolId) {
    res.status(404).json({ error: "Report not found" });
    return null;
  }
  return data as ReportRow;
}

const alreadyReviewed = (res: Response, status: string) =>
  res.status(409).json({ code: "not_pending", status, error: status === "cancelled" ? "The payer cancelled this report." : "This payment was already reviewed. Refresh to see it." });

/** A confirmed report whose money is in no book: no payment under its code, or an application still waiting for its fee. */
async function stillUnpaid(report: ReportRow): Promise<boolean> {
  if (report.purpose !== "tuition") {
    const app = must(await supabaseAdmin.from("student_applications").select("fee_status").eq("id", report.application_id as string).maybeSingle());
    return app?.fee_status === "awaiting_payment";
  }
  return !must(await supabaseAdmin
    .from("tuition_ledger_entries")
    .select("id")
    .eq("school_id", report.school_id as string)
    .eq("student_id", report.student_id)
    .eq("kind", "payment")
    .eq("method", "zelle")
    .eq("reference", ledgerReference(report.memo_code, report.confirmation_ref as string | null))
    .limit(1))?.length;
}

/** The payment of whoever is at the keyboard (also in an account opened with View as or in a help session), as the student or as the one who paid. */
async function refuseOwnReport(req: AuthenticatedRequest, res: Response, report: Record<string, unknown>): Promise<boolean> {
  for (const id of new Set([report.student_id, report.payer_id])) if (await refuseOwnRecord(req, res, id as string | null)) return true;
  return false;
}

router.post("/accounting/zelle/reports/:id/confirm", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  try {
    const report = await loadOwnReport(req, res, schoolId);
    if (!report) return;
    if (await refuseOwnReport(req, res, report)) return;
    // Claimed by an earlier try that couldn't write the payment, nor put the
    // report back (the database was gone): this one finishes it, as it was
    // confirmed then. The entry's id is the claim's own, so should that try
    // still be running, the two write one payment.
    const unfinished = report.status === "confirmed" && !report.ledger_entry_id && !!report.reviewed_at && (await stillUnpaid(report));
    if (report.status !== "pending" && !unfinished) {
      alreadyReviewed(res, report.status);
      return;
    }
    let received = report.amount_cents;
    if (body.receivedAmountCents !== undefined && body.receivedAmountCents !== null && body.receivedAmountCents !== "") {
      const n = Number(body.receivedAmountCents);
      if (!Number.isInteger(n) || n <= 0 || n > MAX_MONEY_CENTS) {
        res.status(400).json({ error: "Enter the amount that arrived in your bank.", field: "receivedAmountCents" });
        return;
      }
      if (report.purpose === "application_fee" && n !== report.amount_cents) {
        res.status(400).json({ error: "An application fee is confirmed at its full amount. If a different amount arrived, mark it not received and explain.", field: "receivedAmountCents" });
        return;
      }
      received = n;
    }
    const zone = await schoolZone(schoolId);
    const receivedOn = typeof body.receivedOn === "string" && body.receivedOn ? body.receivedOn : dayIn(zone);
    if (!isCalendarDate(receivedOn)) {
      res.status(400).json({ error: "The date received must be a date (YYYY-MM-DD).", field: "receivedOn" });
      return;
    }
    if (receivedOn > latestPaidOn(zone)) {
      res.status(400).json({ error: "The date received can't be in the future.", field: "receivedOn" });
      return;
    }
    // Money can arrive a little before the payer reports it, not weeks before.
    if (receivedOn < addDays(dayIn(zone, String(report.created_at)), -7)) {
      res.status(400).json({ error: "The date received is long before the payment was reported.", field: "receivedOn" });
      return;
    }
    const reviewNote = cleanText(body.note, 2000);
    if (reviewNote.length > LIMITS.reviewNote) {
      res.status(400).json({ error: `Keep the note under ${LIMITS.reviewNote} characters.`, field: "note" });
      return;
    }

    // Claim it: only one request (double click, two admins) gets past here.
    const now = (unfinished ? new Date(String(report.reviewed_at)) : new Date()).toISOString();
    if (unfinished) received = Number(report.received_amount_cents ?? received);
    const { data: claimed, error: claimErr } = unfinished ? { data: report, error: null } : await supabaseAdmin
      .from("manual_payment_reports")
      .update({
        status: "confirmed",
        reviewed_by: req.userId ?? null,
        reviewed_at: now,
        review_note: reviewNote || null,
        received_amount_cents: received,
        received_on: receivedOn,
        updated_at: now,
      })
      .eq("id", report.id)
      .eq("school_id", schoolId)
      .eq("status", "pending")
      .select()
      .maybeSingle();
    // Back to waiting when what comes after the claim fails: only this
    // request's own claim. What two tries can't put back, the scheduled work
    // does (repairConfirmedWithoutEntry).
    const release = async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const { error } = await supabaseAdmin
          .from("manual_payment_reports")
          .update({ status: "pending", reviewed_by: null, reviewed_at: null, review_note: null, received_amount_cents: null, received_on: null, updated_at: new Date().toISOString() })
          .eq("id", report.id)
          .eq("status", "confirmed")
          .eq("reviewed_at", now)
          .is("ledger_entry_id", null);
        if (!error) return;
        if (attempt) logger.error({ err: error.message, reportId: report.id }, "[zelle] a confirmation that failed could not be put back");
      }
    };
    if (claimErr) {
      // It can be done, and only the answer lost.
      await release();
      throw new Error(claimErr.message);
    }
    if (!claimed) {
      const { data: cur } = await supabaseAdmin.from("manual_payment_reports").select("status").eq("id", report.id).maybeSingle();
      alreadyReviewed(res, (cur?.status as string) ?? "confirmed");
      return;
    }

    const reference = ledgerReference(report.memo_code, report.confirmation_ref as string | null);
    const names = await profileNames([report.payer_id, report.student_id]);

    if (report.purpose === "tuition") {
      let entry;
      try {
        const ledger = await loadStudentLedger(schoolId, report.student_id);
        if (ledger.legacy) throw new LedgerUnavailableError();
        // Recorded by an earlier try that failed after it (the code is this
        // report's alone): never a second time.
        const id = namedUuid(`zelle:${report.id}:${now}`);
        const already = ledger.entries.find((e) => e.kind === "payment" && e.method === "zelle" && !e.voided_at && e.reference === reference);
        // For this very claim: another request is finishing it, and sends the receipt.
        if (already?.id === id) throw new EntryExistsError();
        entry = already ?? await recordLedgerEntry({
          id,
          schoolId,
          studentId: report.student_id,
          kind: "payment",
          amountCents: received,
          currency: report.currency,
          method: "zelle",
          reference,
          // Anything beyond what's owed (e.g. another payment was recorded
          // meanwhile) stays as credit: the money did arrive.
          note: report.payer_id !== report.student_id ? `Zelle from ${names.get(report.payer_id) ?? "parent"}` : null,
          paidOn: unfinished ? String(report.received_on ?? receivedOn) : receivedOn,
          source: "manual",
          recordedBy: req.userId ?? null,
          receipt: true,
        });
      } catch (err) {
        if (err instanceof EntryExistsError) {
          alreadyReviewed(res, "confirmed");
          return;
        }
        await release();
        throw err;
      }
      await linkLedgerEntry(report.id as string, entry.id);
      // The usual receipt email + "Payment received" notification to the student.
      void sendPaymentConfirmation(entry);
      if (report.payer_id !== report.student_id) {
        void notifyPeople({
          schoolId: schoolId,
          userIds: [report.payer_id],
          type: "zelle_payment_confirmed",
          titleKey: "zelle.payer_confirmed.title",
          bodyKey: "zelle.payer_confirmed.body_child",
          params: (locale) => ({ amount: moneyFor(locale, received, report.currency), student: names.get(report.student_id) ?? "", memo: report.memo_code }),
          link: `/receipts/${entry.id}`,
          about: [report.student_id],
          metadata: { reportId: report.id, ledgerEntryId: entry.id },
        });
      }
      void logPlatformAction({
        action: "zelle_payment_confirmed",
        performedBy: req.userId,
        targetType: "manual_payment_report",
        targetId: report.id,
        targetName: report.memo_code,
        metadata: { schoolId, studentId: report.student_id, purpose: report.purpose, reportedCents: report.amount_cents, receivedCents: received, receivedOn, ledgerEntryId: entry.id },
      });
      const { data: fresh } = await supabaseAdmin.from("manual_payment_reports").select("*").eq("id", report.id).maybeSingle();
      res.json({ report: mapReport((fresh ?? claimed) as ReportRow, names), receiptPath: entry.receipt_number ? `/receipts/${entry.id}` : null, ledgerEntryId: entry.id });
      return;
    }

    // Application fee: the same "paid" path as Stripe, so approval rules hold.
    let paid;
    try {
      // Paid by card meanwhile, and Stripe hasn't told us yet: recorded as the
      // card payment it is (this report is then answered "no longer awaiting").
      const { data: feeApp } = await supabaseAdmin.from("student_applications").select("*").eq("id", report.application_id as string).eq("school_id", schoolId).maybeSingle();
      if (feeApp?.fee_status === "awaiting_payment" && feeApp.fee_stripe_session_id) await confirmFeeCheckout(feeApp as Record<string, unknown>);
      paid = await markApplicationFeePaid(report.application_id as string, {
        method: "zelle",
        paidAt: dayNoon(zone, receivedOn),
        reference,
        notifyAdmins: false,
      });
    } catch (err) {
      await release();
      throw err;
    }
    if (!paid) {
      // Paid by this very report: another request is finishing the same claim.
      const now = must(await supabaseAdmin.from("student_applications").select("fee_status, fee_payment_reference").eq("id", report.application_id as string).maybeSingle());
      if (now?.fee_status === "paid" && now.fee_payment_reference === reference) {
        alreadyReviewed(res, "confirmed");
        return;
      }
      await release();
      res.status(409).json({ code: "fee_not_due", error: "This application fee is no longer awaiting payment (it was paid or waived). Mark this report not received if the money didn't arrive, or refund it from your bank." });
      return;
    }
    // A stand-alone course enrollment (standalone-enrollment.sql): the money
    // goes in the ledger and the student is enrolled in the course.
    const enrollment = await afterEnrollmentFeePaid(report.application_id as string, {
      amountCents: received,
      currency: report.currency,
      method: "zelle",
      reference,
      paidOn: receivedOn,
      recordedBy: req.userId ?? null,
    }, req.userId ?? null);
    if (enrollment?.outcome === "enrolled" && enrollment.ledgerEntryId) {
      await linkLedgerEntry(report.id as string, enrollment.ledgerEntryId);
    }
    void notifyPeople({
      schoolId: schoolId,
      userIds: [report.payer_id],
      type: "application_fee_received",
      titleKey: "zelle.payer_confirmed.title",
      bodyKey: "zelle.payer_confirmed.body_fee",
      params: (locale) => ({ amount: moneyFor(locale, received, report.currency), memo: report.memo_code }),
      link: `/applications/${report.application_id}`,
      metadata: { reportId: report.id, applicationId: report.application_id },
    });
    void logPlatformAction({
      action: "zelle_payment_confirmed",
      performedBy: req.userId,
      targetType: "manual_payment_report",
      targetId: report.id,
      targetName: report.memo_code,
      metadata: { schoolId, applicationId: report.application_id, purpose: report.purpose, receivedCents: received, receivedOn },
    });
    res.json({ report: mapReport(claimed as ReportRow, names), receiptPath: null, applicationId: report.application_id });
  } catch (err) {
    fail(res, err, "Failed to confirm the payment");
  }
});

router.post("/accounting/zelle/reports/:id/reject", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  const reason = cleanText((req.body ?? {}).reason, 2000);
  if (reason.length < 3) {
    res.status(400).json({ error: "Tell the payer why (for example, nothing arrived with this code).", field: "reason" });
    return;
  }
  if (reason.length > LIMITS.reviewNote) {
    res.status(400).json({ error: `Keep the reason under ${LIMITS.reviewNote} characters.`, field: "reason" });
    return;
  }
  try {
    const report = await loadOwnReport(req, res, schoolId);
    if (!report) return;
    if (await refuseOwnReport(req, res, report)) return;
    const now = new Date().toISOString();
    const { data, error } = await supabaseAdmin
      .from("manual_payment_reports")
      .update({ status: "rejected", reviewed_by: req.userId ?? null, reviewed_at: now, review_note: reason, updated_at: now })
      .eq("id", report.id)
      .eq("school_id", schoolId)
      .eq("status", "pending")
      .select()
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) {
      const { data: cur } = await supabaseAdmin.from("manual_payment_reports").select("status").eq("id", report.id).maybeSingle();
      alreadyReviewed(res, (cur?.status as string) ?? report.status);
      return;
    }
    const school = await getSchoolPaymentInfo(schoolId);
    const names = await profileNames([report.payer_id, report.student_id]);
    void notifyPeople({
      schoolId: schoolId,
      userIds: [report.payer_id],
      type: "zelle_payment_not_received",
      titleKey: "zelle.payer_rejected.title",
      bodyKey: "zelle.payer_rejected.body",
      params: (locale) => ({ school: school.name, amount: moneyFor(locale, report.amount_cents, report.currency), memo: report.memo_code, reason }),
      link:
        report.purpose === "application_fee"
          ? `/applications/${report.application_id}`
          : report.payer_id === report.student_id
          ? "/dashboard/student/tuition"
          : `/dashboard/parent/tuition?student=${report.student_id}`,
      metadata: { reportId: report.id },
    });
    void logPlatformAction({
      action: "zelle_payment_rejected",
      performedBy: req.userId,
      targetType: "manual_payment_report",
      targetId: report.id,
      targetName: report.memo_code,
      metadata: { schoolId, studentId: report.student_id, purpose: report.purpose, amountCents: report.amount_cents, reason },
    });
    res.json({ report: mapReport(data as ReportRow, names) });
  } catch (err) {
    fail(res, err, "Failed to update the payment");
  }
});

// ─── Admin: undo a review (confirmed or "not received" by mistake) ──────────
// Puts the report back to pending. A tuition payment's ledger entry is voided
// (kept on record, receipt shows it as void) so it can be confirmed again; an
// application fee goes back to awaiting payment while no decision was made.
router.post("/accounting/zelle/reports/:id/reopen", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  const reason = cleanText((req.body ?? {}).reason, 2000);
  if (reason.length < 3) {
    res.status(400).json({ error: "Give a short reason (for example, confirmed by mistake).", field: "reason" });
    return;
  }
  if (reason.length > LIMITS.reviewNote) {
    res.status(400).json({ error: `Keep the reason under ${LIMITS.reviewNote} characters.`, field: "reason" });
    return;
  }
  try {
    const report = await loadOwnReport(req, res, schoolId);
    if (!report) return;
    if (await refuseOwnReport(req, res, report)) return;
    if (report.status !== "confirmed" && report.status !== "rejected") {
      res.status(409).json({ code: "not_reviewed", status: report.status, error: "Only a confirmed or not-received payment can be moved back to waiting." });
      return;
    }
    const wasConfirmed = report.status === "confirmed";
    let ledgerEntryId = (report.ledger_entry_id as string | null) ?? null;
    // A confirmed tuition payment always has a ledger entry. Without the link
    // (its write failed), undoing used to leave the payment in the books, and
    // confirming again counted it twice: find it by its reference, or stop.
    if (wasConfirmed && report.purpose === "tuition" && !ledgerEntryId) {
      const { data: found, error: findErr } = await supabaseAdmin
        .from("tuition_ledger_entries")
        .select("id")
        .eq("school_id", schoolId)
        .eq("student_id", report.student_id)
        .eq("kind", "payment")
        .eq("method", "zelle")
        .eq("reference", ledgerReference(report.memo_code, report.confirmation_ref as string | null))
        .is("voided_at", null)
        .order("recorded_at", { ascending: false })
        .limit(2);
      if (findErr) throw new Error(findErr.message);
      // None at all: the confirmation stopped before its payment was written,
      // so there is nothing to void (one still being confirmed gets a minute).
      const settled = Date.now() - new Date(String(report.reviewed_at ?? 0)).getTime() > 60_000;
      if ((found ?? []).length > 1 || ((found ?? []).length === 0 && !settled)) {
        res.status(409).json({
          code: "payment_record_not_found",
          error: "This payment's entry in Accounting couldn't be matched from here. Void it in Accounting first, then try again.",
        });
        return;
      }
      ledgerEntryId = (found![0]?.id as string | undefined) ?? null;
    }

    if (wasConfirmed && report.purpose === "application_fee") {
      const { data: app, error: appErr } = await supabaseAdmin
        .from("student_applications")
        .select("id, status, fee_status, fee_payment_method")
        .eq("id", report.application_id as string)
        .eq("school_id", schoolId)
        .maybeSingle();
      if (appErr) throw new Error(appErr.message);
      if (app && (app.status === "approved" || app.status === "rejected")) {
        res.status(409).json({ code: "application_decided", error: "This application has already been decided, so its fee can't be marked unpaid. Record a refund from your bank if needed." });
        return;
      }
      if (app && app.fee_status === "paid" && app.fee_payment_method === "zelle") {
        const { error: feeErr } = await supabaseAdmin
          .from("student_applications")
          .update({ fee_status: "awaiting_payment", fee_paid_at: null, fee_payment_method: null, fee_payment_reference: null })
          .eq("id", app.id as string)
          .eq("fee_status", "paid");
        if (feeErr) throw new Error(feeErr.message);
      }
    }

    // The payment goes out of the books first (voiding twice does nothing):
    // when the report can't be put back after that, undoing again finishes
    // it. The other way round left a waiting report with its payment still
    // counted, and nothing to undo any more.
    if (wasConfirmed && ledgerEntryId) await voidLedgerEntry(schoolId, ledgerEntryId, `Zelle confirmation undone: ${reason}`, req.userId ?? null);

    const now = new Date().toISOString();
    let claim = supabaseAdmin
      .from("manual_payment_reports")
      .update({
        status: "pending",
        reviewed_by: null,
        reviewed_at: null,
        review_note: null,
        received_amount_cents: null,
        received_on: null,
        ledger_entry_id: null,
        updated_at: now,
      })
      .eq("id", report.id)
      .eq("school_id", schoolId)
      .eq("status", report.status);
    // Not a newer review of the same report.
    if (report.reviewed_at) claim = claim.eq("reviewed_at", report.reviewed_at as string);
    const { data: reopened, error } = await claim.select().maybeSingle();
    if (error) throw new Error(error.message);
    if (!reopened) {
      res.status(409).json({ code: "changed", error: "This payment was just changed by someone else. Refresh to see it." });
      return;
    }

    const school = await getSchoolPaymentInfo(schoolId);
    const names = await profileNames([report.payer_id, report.student_id]);
    const notifyIds = [...new Set([report.payer_id, ...(report.purpose === "tuition" && wasConfirmed ? [report.student_id] : [])])];
    void notifyPeople({
      schoolId: schoolId,
      userIds: notifyIds,
      type: "zelle_payment_reopened",
      titleKey: "zelle.payer_reopened.title",
      bodyKey: "zelle.payer_reopened.body",
      params: (locale) => ({ school: school.name, amount: moneyFor(locale, report.amount_cents, report.currency), memo: report.memo_code, reason }),
      link:
        report.purpose === "application_fee"
          ? `/applications/${report.application_id}`
          : report.payer_id === report.student_id
          ? "/dashboard/student/tuition"
          : `/dashboard/parent/tuition?student=${report.student_id}`,
      metadata: { reportId: report.id },
    });
    void logPlatformAction({
      action: wasConfirmed ? "zelle_payment_unconfirmed" : "zelle_payment_reopened",
      performedBy: req.userId,
      targetType: "manual_payment_report",
      targetId: report.id,
      targetName: report.memo_code,
      metadata: { schoolId, studentId: report.student_id, purpose: report.purpose, previousStatus: report.status, voidedLedgerEntryId: ledgerEntryId, reason },
    });
    res.json({ report: mapReport(reopened as ReportRow, names), voidedLedgerEntryId: wasConfirmed ? ledgerEntryId : null });
  } catch (err) {
    fail(res, err, "Failed to undo the review");
  }
});

// ─── Admin: CSV of every Zelle report ───────────────────────────────────────
router.get("/accounting/export/zelle", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = requireSchoolAdmin(req, res);
  if (!schoolId) return;
  try {
    const { data, error } = await supabaseAdmin
      .from("manual_payment_reports")
      .select("*")
      .eq("school_id", schoolId)
      .order("created_at", { ascending: false })
      .limit(10000);
    if (error) {
      if (isMissingRelation(error)) throw new ZelleUnavailableError();
      throw new Error(error.message);
    }
    const rows = (data ?? []) as ReportRow[];
    const names = await profileNames(rows.flatMap((r) => [r.payer_id, r.student_id, (r.reviewed_by as string) ?? ""]));
    const ledgerIds = rows.map((r) => r.ledger_entry_id as string | null).filter(Boolean) as string[];
    const receipts = new Map<string, string>();
    if (ledgerIds.length) {
      const { data: entries } = await supabaseAdmin.from("tuition_ledger_entries").select("id, receipt_number").in("id", ledgerIds);
      for (const e of entries ?? []) receipts.set(e.id as string, (e.receipt_number as string) ?? "");
    }
    const m = (c: number | null | undefined) => (c === null || c === undefined ? "" : (c / 100).toFixed(2));
    const out: (string | number | null)[][] = [[
      "Reported At", "Method", "Purpose", "Status", "Payer", "Student", "Memo Code", "Zelle Confirmation", "Currency",
      "Reported Amount", "Received Amount", "Date Received", "Reference", "Receipt", "Reviewed By", "Reviewed At", "Review Note", "Payer Note", "Report ID",
    ]];
    for (const r of rows) {
      out.push([
        r.created_at as string, "Zelle", r.purpose === "application_fee" ? "Application fee" : "Tuition", r.status,
        names.get(r.payer_id) ?? "", names.get(r.student_id) ?? "", r.memo_code, (r.confirmation_ref as string) ?? "", r.currency.toUpperCase(),
        m(r.amount_cents), m(r.received_amount_cents as number | null), (r.received_on as string) ?? "",
        r.status === "confirmed" ? ledgerReference(r.memo_code, r.confirmation_ref as string | null) : "",
        r.ledger_entry_id ? receipts.get(r.ledger_entry_id as string) ?? "" : "",
        r.reviewed_by ? names.get(r.reviewed_by as string) ?? "" : "", (r.reviewed_at as string) ?? "", (r.review_note as string) ?? "", (r.note as string) ?? "", r.id,
      ]);
    }
    peopleExported(res, rows.flatMap((r) => [r.payer_id, r.student_id]));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="zelle-payments-${await schoolToday(req.schoolId)}.csv"`);
    // The mark at the start: without it Excel garbles the accents in names.
    res.send("\uFEFF" + out.map((row) => row.map(toCsvCell).join(",")).join("\n"));
  } catch (err) {
    fail(res, err, "Failed to export Zelle payments");
  }
});

export default router;
