import { must } from "../lib/must";
import { peopleExported } from "../lib/peopleWatch";
import { rowIdFor } from "../lib/namedUuid";
import { admissionDepositsInRange } from "../lib/admissionPayments";
import { donationsInRange } from "../lib/donations";
import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { requireSchoolFeature } from "../lib/featureFlags";
import { tuitionRevenueForRange, ledgerEntriesInRange, isMissingRelation, profileNames } from "../lib/tuitionLedger";
import { buildBalanceRows } from "../lib/tuitionBalances";
import { sendReminders } from "../lib/tuitionReminders";
import { isCalendarDate, MAX_MONEY_CENTS, METHOD_LABEL, toCsvCell, type PaymentMethod } from "../lib/tuitionLedgerCore";
import { logger } from "../lib/logger";
import { isSupportedCurrency } from "../lib/admissions";

const router: IRouter = Router();

function canManageAccounting(role: string | undefined): boolean {
  return role === "admin" || role === "super_admin";
}

function requireAccountingAccess(req: AuthenticatedRequest, res: import("express").Response): boolean {
  if (!canManageAccounting(req.userRole)) {
    res.status(403).json({ error: "Forbidden" });
    return false;
  }
  // A platform admin with no school would otherwise query school_id = ''
  // (not a uuid: Postgres 22P02 -> 500).
  if (!req.schoolId) {
    res.status(400).json({ error: "Your account isn't linked to a school." });
    return false;
  }
  return true;
}

function parseRange(req: AuthenticatedRequest): { from: string; to: string } {
  const { from, to } = req.query as { from?: string; to?: string };
  const now = new Date();
  // Both ends in UTC. `new Date(y, m, 1)` is LOCAL midnight of the 1st;
  // `.toISOString()` converts to UTC, which on a server ahead of UTC is the
  // last day of the previous month — so the default range silently started
  // one day early while `defaultTo` (already UTC) did not.
  const defaultFrom = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)).toISOString().slice(0, 10);
  const defaultTo = now.toISOString().slice(0, 10);
  // An unreadable date (?from=abc) falls back to the default instead of
  // failing the query (and Invalid Date.toISOString() throwing) with a 500.
  // So does a day that doesn't exist (2026-02-30): the books came back empty.
  return { from: isCalendarDate(from) ? from : defaultFrom, to: isCalendarDate(to) ? to : defaultTo };
}

/**
 * An expense's fields, checked before they reach the database: a wrong type
 * (a number for the description, "abc" for the amount), an amount too big
 * for the column or an impossible date came back as the raw database error
 * (or a 500). `partial` for an edit: only the fields sent.
 */
function cleanExpense(body: unknown, partial: boolean): { ok: true; value: Record<string, unknown> } | { ok: false; error: string; field: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (b.description !== undefined || !partial) {
    if (typeof b.description !== "string" || !b.description.trim()) return { ok: false, error: partial ? "description cannot be empty" : "description is required", field: "description" };
    if (b.description.trim().length > 1000) return { ok: false, error: "Keep the description under 1,000 characters.", field: "description" };
    out.description = b.description.trim();
  }
  if (b.category !== undefined && b.category !== null) {
    if (typeof b.category !== "string" || b.category.length > 100) return { ok: false, error: "category must be text (up to 100 characters)", field: "category" };
    out.category = b.category.trim() || "other";
  } else if (!partial) out.category = "other";
  if (b.amountCents !== undefined || !partial) {
    const n = b.amountCents;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX_MONEY_CENTS) {
      return { ok: false, error: "amountCents must be a whole number of cents from 0 to 10,000,000.00", field: "amountCents" };
    }
    out.amount_cents = n;
  }
  // Each expense is in one currency (the P&L is per currency); default USD as the column does.
  if (b.currency !== undefined && b.currency !== null && b.currency !== "") {
    if (!isSupportedCurrency(b.currency)) return { ok: false, error: "Unsupported currency", field: "currency" };
    out.currency = (b.currency as string).toLowerCase();
  }
  if (b.expenseDate !== undefined && b.expenseDate !== null && b.expenseDate !== "") {
    if (!isCalendarDate(b.expenseDate)) return { ok: false, error: "expenseDate must be a date (YYYY-MM-DD)", field: "expenseDate" };
    out.expense_date = b.expenseDate;
  } else if (!partial) out.expense_date = new Date().toISOString().slice(0, 10);
  return { ok: true, value: out };
}

function mapExpense(e: Record<string, unknown>, creatorName?: string | null) {
  return {
    id: e.id,
    category: e.category,
    description: e.description,
    amountCents: e.amount_cents,
    currency: e.currency,
    expenseDate: e.expense_date,
    createdBy: e.created_by,
    createdByName: creatorName ?? null,
    createdAt: e.created_at,
    updatedAt: e.updated_at,
  };
}

// ─── EXPENSES ─────────────────────────────────────────────────────────────
router.get("/accounting/expenses", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!requireAccountingAccess(req, res)) return;
  const { from, to } = parseRange(req);
  const { category } = req.query as { category?: string };

  let query = supabaseAdmin
    .from("expenses")
    .select("*")
    .eq("school_id", req.schoolId ?? "")
    .gte("expense_date", from)
    .lte("expense_date", to)
    .order("expense_date", { ascending: false });
  if (category) query = query.eq("category", category);

  const { data, error } = await query;
  if (error) {
    logger.error({ err: error }, "accounting: query failed");
    res.status(500).json({ error: "Could not load the figures. Try again in a moment." });
    return;
  }

  const creatorIds = Array.from(new Set((data ?? []).map((e) => e.created_by).filter(Boolean) as string[]));
  const { data: creators } = creatorIds.length
    ? await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", creatorIds)
    : { data: [] as Record<string, unknown>[] };
  const nameById = new Map((creators ?? []).map((c) => [c.id, `${c.first_name ?? ""} ${c.last_name ?? ""}`.trim()]));

  res.json((data ?? []).map((e) => mapExpense(e, e.created_by ? nameById.get(e.created_by as string) : null)));
});

router.post(
  "/accounting/expenses",
  requireAuth,
  requireSchoolFeature("tuition"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    if (!requireAccountingAccess(req, res)) return;

    const v = cleanExpense(req.body, false);
    if (!v.ok) {
      res.status(400).json({ error: v.error, field: v.field });
      return;
    }

    const id = rowIdFor(`expense:${req.schoolId}:${req.userId}`, (req.body as { requestId?: unknown }).requestId);
    const { data: written, error } = await supabaseAdmin
      .from("expenses")
      .insert({ ...v.value, id, school_id: req.schoolId, created_by: req.userId })
      .select()
      .single();
    // Written before, and only the answer lost?
    const data = written ?? must(await supabaseAdmin.from("expenses").select("*").eq("id", id).eq("school_id", req.schoolId ?? "").maybeSingle());

    if (!data) {
      logger.error({ err: error }, "expenses: insert failed");
      res.status(400).json({ error: "Failed to create expense" });
      return;
    }

    res.status(201).json(mapExpense(data));
  }
);

router.put("/accounting/expenses/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!requireAccountingAccess(req, res)) return;
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const v = cleanExpense(req.body, true);
  if (!v.ok) {
    res.status(400).json({ error: v.error, field: v.field });
    return;
  }
  const update: Record<string, unknown> = { ...v.value, updated_at: new Date().toISOString() };

  const { data, error, count } = await supabaseAdmin
    .from("expenses")
    .update(update, { count: "exact" })
    .eq("id", id)
    .eq("school_id", req.schoolId ?? "")
    .select()
    .maybeSingle();

  if (error) {
    logger.error({ err: error }, "expenses: update failed");
    res.status(400).json({ error: "Failed to update the expense" });
    return;
  }
  if (!count || !data) {
    res.status(404).json({ error: "Expense not found" });
    return;
  }

  res.json(mapExpense(data));
});

router.delete("/accounting/expenses/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!requireAccountingAccess(req, res)) return;
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const { error, count } = await supabaseAdmin
    .from("expenses")
    .delete({ count: "exact" })
    .eq("id", id)
    .eq("school_id", req.schoolId ?? "");

  if (error) {
    logger.error({ err: error }, "expenses: delete failed");
    res.status(400).json({ error: "Failed to delete the expense" });
    return;
  }
  if (!count) {
    res.status(404).json({ error: "Expense not found" });
    return;
  }
  res.sendStatus(204);
});

// ─── P&L SUMMARY ────────────────────────────────────────────────────────────
// Cash basis, ONE P&L PER CURRENCY: tuition revenue from the ledger (payments
// minus refunds by the date received, voids excluded; before tuition-ledger.sql,
// the paid installments), paid application fees by the day they were paid,
// and expenses by expense_date, each in its own currency. Adding cents of
// different currencies together (and showing them all as "$") made the
// figures meaningless for a school billing in more than one.
//
// `currencies` lists each currency's P&L (the one with the most activity
// first). The top-level figures are that first currency's, with `currency`
// naming it, so older readers keep working for a one-currency school.
interface CurrencyPL {
  currency: string;
  revenueCents: number;
  expensesCents: number;
  netCents: number;
  tuitionRevenueCents: number;
  applicationFeesCents: number;
  /** Gifts received (sponsorship-donations.sql), less what was refunded. */
  donationsCents: number;
  /** Paid to complete an admission (admission-payments.sql) and not on a tuition account: held, or kept after a decline. */
  admissionDepositsCents: number;
  revenueByCategory: { category: string; amountCents: number }[];
  tuitionCollectedCents: number;
  refundsCents: number;
  discountsCents: number;
  revenueByMethod: { method: string; label: string; amountCents: number }[];
  expensesByCategory: { category: string; amountCents: number }[];
  monthly: { month: string; revenueCents: number; expensesCents: number; netCents: number }[];
}

router.get("/accounting/summary", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!requireAccountingAccess(req, res)) return;
  const { from, to } = parseRange(req);
  const schoolId = req.schoolId ?? "";
  const toExclusive = new Date(`${to}T00:00:00Z`);
  toExclusive.setUTCDate(toExclusive.getUTCDate() + 1);
  const toExcl = toExclusive.toISOString().slice(0, 10) + "T00:00:00.000Z";

  const [paidInstallmentsRes, expensesRes] = await Promise.all([
    supabaseAdmin
      .from("tuition_installments")
      .select("amount_cents, paid_at, payment_id, tuition_payments!inner(school_id, currency)")
      .eq("status", "paid")
      .eq("tuition_payments.school_id", schoolId)
      .gte("paid_at", `${from}T00:00:00.000Z`)
      .lt("paid_at", toExcl),
    supabaseAdmin.from("expenses").select("amount_cents, currency, category, expense_date").eq("school_id", schoolId).gte("expense_date", from).lte("expense_date", to),
  ]);
  if (paidInstallmentsRes.error || expensesRes.error) {
    logger.error({ err: paidInstallmentsRes.error ?? expensesRes.error }, "accounting: query failed");
    res.status(500).json({ error: "Could not load the figures. Try again in a moment." });
    return;
  }

  // Paid application fees (admissions-pricing.sql). What a stand-alone course
  // enrollment cost (standalone-enrollment.sql) is tuition, in the ledger.
  const feeRows = async (): Promise<Record<string, unknown>[]> => {
    const q = (c: string) =>
      supabaseAdmin.from("student_applications").select(c).eq("school_id", schoolId).eq("fee_status", "paid").gte("fee_paid_at", `${from}T00:00:00.000Z`).lt("fee_paid_at", toExcl);
    for (const cols of ["fee_amount_cents, fee_refunded_cents, fee_currency, fee_paid_at, fee_payment_method, kind, status, fee_stripe_payment_intent_id", "fee_amount_cents, fee_currency, fee_paid_at, fee_payment_method, kind, status, fee_stripe_payment_intent_id", "fee_amount_cents, fee_currency, fee_paid_at, kind", "fee_amount_cents, fee_currency, fee_paid_at"]) {
      const r = await q(cols);
      // An enrollment that was paid and couldn't be completed (the course
      // closed meanwhile, an account rule) is in no ledger yet: the school
      // holds that money, so it is counted here until the student is
      // enrolled (then it is tuition) or it is given back. Declined: a card
      // payment stays until its refund in Stripe is seen; money that came
      // another way is given back outside the app and no longer counted.
      if (!r.error) return ((r.data ?? []) as unknown as Record<string, unknown>[]).filter((x) => x.kind !== "enrollment" || (x.status !== undefined && x.status !== "approved" && (x.status !== "rejected" || !!x.fee_stripe_payment_intent_id)));
      // Only a column this database doesn't have yet asks for less. Any other
      // failure (a slow query) made the school's fees disappear from the figures.
      if (!isMissingRelation(r.error)) throw new Error(r.error.message);
    }
    return [];
  };
  const [paidFees, deposits, donations] = await Promise.all([feeRows(), admissionDepositsInRange(schoolId, `${from}T00:00:00.000Z`, toExcl), donationsInRange(schoolId, `${from}T00:00:00.000Z`, toExcl)]);

  // null: no ledger in this database yet. A ledger that can't be read fails:
  // falling back to the installments then left out every cash payment.
  const ledgerRevenue = await tuitionRevenueForRange(schoolId, from, to);
  const ledgerEntries = ledgerRevenue ? await ledgerEntriesInRange(schoolId, from, to) : null;

  const norm = (c: unknown) => String(c || "usd").toLowerCase();
  const by = new Map<string, CurrencyPL>();
  const pl = (cur: unknown): CurrencyPL => {
    const c = norm(cur);
    let v = by.get(c);
    if (!v) {
      v = { currency: c, revenueCents: 0, expensesCents: 0, netCents: 0, tuitionRevenueCents: 0, applicationFeesCents: 0, donationsCents: 0, admissionDepositsCents: 0, revenueByCategory: [], tuitionCollectedCents: 0, refundsCents: 0, discountsCents: 0, revenueByMethod: [], expensesByCategory: [], monthly: [] };
      by.set(c, v);
    }
    return v;
  };
  const methods = new Map<string, Map<string, number>>();
  const cats = new Map<string, Map<string, number>>();
  const months = new Map<string, Map<string, { revenueCents: number; expensesCents: number }>>();
  const bump = (m: Map<string, Map<string, number>>, cur: string, key: string, cents: number) => {
    const inner = m.get(cur) ?? new Map<string, number>();
    inner.set(key, (inner.get(key) ?? 0) + cents);
    m.set(cur, inner);
  };
  const month = (cur: string, day: string, rev: number, exp: number) => {
    const inner = months.get(cur) ?? new Map();
    const k = day.slice(0, 7);
    const e = inner.get(k) ?? { revenueCents: 0, expensesCents: 0 };
    e.revenueCents += rev;
    e.expensesCents += exp;
    inner.set(k, e);
    months.set(cur, inner);
  };

  // Tuition.
  if (ledgerRevenue) {
    for (const r of ledgerRevenue.rows) {
      const p = pl(r.currency);
      p.tuitionRevenueCents += r.amountCents;
      month(p.currency, r.date, r.amountCents, 0);
    }
    for (const e of ledgerEntries ?? []) {
      if (e.voided_at) continue;
      const p = pl(e.currency);
      if (e.kind === "payment") p.tuitionCollectedCents += e.amount_cents;
      else if (e.kind === "refund") p.refundsCents += Math.abs(e.amount_cents);
      else if (e.kind === "discount" || e.kind === "waiver" || (e.kind === "adjustment" && e.amount_cents > 0)) p.discountsCents += e.amount_cents;
      if (e.kind === "payment" || e.kind === "refund") bump(methods, p.currency, e.method || "other", e.kind === "refund" ? -Math.abs(e.amount_cents) : e.amount_cents);
    }
  } else {
    for (const r of (paidInstallmentsRes.data ?? []) as Record<string, unknown>[]) {
      const tp = r.tuition_payments as { currency?: string } | { currency?: string }[] | null;
      const p = pl(Array.isArray(tp) ? tp[0]?.currency : tp?.currency);
      const cents = r.amount_cents as number;
      p.tuitionRevenueCents += cents;
      p.tuitionCollectedCents += cents;
      month(p.currency, r.paid_at as string, cents, 0);
    }
  }
  // Application fees (a fee paid before zelle-payments.sql, or by card, counts as "online").
  for (const f of paidFees) {
    const p = pl(f.fee_currency);
    // Less what was refunded in Stripe (application-fee-refunds.sql).
    const cents = Math.max(0, ((f.fee_amount_cents as number | null) ?? 0) - (Number(f.fee_refunded_cents) || 0));
    if (!cents) continue;
    if (f.kind === "enrollment") p.admissionDepositsCents += cents;
    else p.applicationFeesCents += cents;
    bump(methods, p.currency, f.fee_payment_method === "zelle" ? "zelle" : "online", cents);
    month(p.currency, f.fee_paid_at as string, cents, 0);
  }
  // Deposits of people not enrolled yet, by the day they paid.
  for (const d of deposits) {
    const p = pl(d.currency);
    p.admissionDepositsCents += d.amountCents;
    bump(methods, p.currency, d.method, d.amountCents);
    month(p.currency, d.date, d.amountCents, 0);
  }
  // Donations, by the day the money was confirmed.
  for (const d of donations) {
    const p = pl(d.currency);
    p.donationsCents += d.amountCents;
    bump(methods, p.currency, d.method === "card" ? "online" : d.method, d.amountCents);
    month(p.currency, d.date, d.amountCents, 0);
  }
  // Expenses.
  for (const e of expensesRes.data ?? []) {
    const p = pl(e.currency);
    const cents = e.amount_cents as number;
    p.expensesCents += cents;
    bump(cats, p.currency, (e.category as string) || "other", cents);
    month(p.currency, e.expense_date as string, 0, cents);
  }

  const currencies = Array.from(by.values()).map((p) => {
    p.revenueCents = p.tuitionRevenueCents + p.applicationFeesCents + p.admissionDepositsCents + p.donationsCents;
    p.netCents = p.revenueCents - p.expensesCents;
    p.revenueByCategory = [
      { category: "Tuition", amountCents: p.tuitionRevenueCents },
      { category: "Application fees", amountCents: p.applicationFeesCents },
      ...(p.admissionDepositsCents ? [{ category: "Admission payments", amountCents: p.admissionDepositsCents }] : []),
      ...(p.donationsCents ? [{ category: "Donations", amountCents: p.donationsCents }] : []),
    ];
    p.revenueByMethod = Array.from(methods.get(p.currency) ?? new Map<string, number>())
      .filter(([, cents]) => cents !== 0)
      .map(([method, amountCents]) => ({ method, label: METHOD_LABEL[method as PaymentMethod] ?? method, amountCents }))
      .sort((a, b) => b.amountCents - a.amountCents);
    p.expensesByCategory = Array.from(cats.get(p.currency) ?? new Map<string, number>(), ([category, amountCents]) => ({ category, amountCents }));
    p.monthly = Array.from(months.get(p.currency) ?? new Map(), ([m, v]: [string, { revenueCents: number; expensesCents: number }]) => ({ month: m, ...v, netCents: v.revenueCents - v.expensesCents }))
      .sort((a, b) => a.month.localeCompare(b.month));
    return p;
  });
  const activity = (p: CurrencyPL) => Math.abs(p.revenueCents) + p.expensesCents + p.tuitionCollectedCents + p.discountsCents;
  currencies.sort((a, b) => activity(b) - activity(a) || a.currency.localeCompare(b.currency));
  const first = currencies[0] ?? pl("usd");

  res.json({
    from,
    to,
    ...first,
    revenueSource: ledgerRevenue ? "ledger" : "installments",
    currencies,
  });
});

// GET /accounting/students: removed (the web app lists balances with GET /accounting/balances).

// POST /accounting/students/:studentId/remind: removed (the web app sends reminders with POST /accounting/reminders/send).

// ─── CSV EXPORTS ─────────────────────────────────────────────────────────────
// toCsvCell also neutralises cells starting with = + - @ (spreadsheet
// formulas): student names and expense descriptions are free text.
function toCsv(rows: (string | number | null)[][]): string {
  // The mark at the start: without it Excel garbles the accents in names.
  return "\uFEFF" + rows.map((row) => row.map(toCsvCell).join(",")).join("\n");
}

// Every ledger entry (payments, discounts, waivers, adjustments, refunds,
// including voided ones, marked as such), optionally within ?from=&to=, so
// the file reconciles with the P&L. Before tuition-ledger.sql is run it falls
// back to the old one-row-per-plan export below.
router.get("/accounting/export/payments", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!requireAccountingAccess(req, res)) return;
  const schoolId = req.schoolId ?? "";
  const q = req.query as { from?: string; to?: string };

  // A date that isn't a real day (?from=2026-02-30) failed the query and the
  // export silently fell back to the old one-row-per-plan format: ignore it.
  const ledger = await ledgerEntriesInRange(schoolId, isCalendarDate(q.from) ? q.from : "1900-01-01", isCalendarDate(q.to) ? q.to : "2999-12-31");
  if (ledger) {
    const names = await profileNames([...ledger.map((e) => e.student_id), ...ledger.map((e) => e.recorded_by ?? "")]);
    const ids = Array.from(new Set(ledger.map((e) => e.student_id)));
    const { data: emails } = ids.length
      ? await supabaseAdmin.from("profiles").select("id, email").in("id", ids)
      : { data: [] as Record<string, unknown>[] };
    const emailById = new Map((emails ?? []).map((p) => [p.id, p.email as string]));
    const out: (string | number | null)[][] = [[
      "Date Received", "Receipt", "Student Name", "Student Email", "Type", "Label", "Method", "Reference", "Currency",
      "Amount", "Signed Amount", "Status", "Void Reason", "Note", "Recorded By", "Recorded At", "Source", "Entry ID", "Plan ID", "Installment ID",
    ]];
    for (const e of ledger) {
      const signed = e.kind === "refund" ? -Math.abs(e.amount_cents) : e.kind === "adjustment" ? e.amount_cents : Math.abs(e.amount_cents);
      out.push([
        e.paid_on, e.receipt_number ?? "", names.get(e.student_id) ?? "Unknown", emailById.get(e.student_id) ?? "", e.kind, e.label ?? "",
        e.method ? METHOD_LABEL[e.method as PaymentMethod] ?? e.method : "", e.reference ?? "", (e.currency || "usd").toUpperCase(),
        (Math.abs(e.amount_cents) / 100).toFixed(2), (signed / 100).toFixed(2), e.voided_at ? "void" : "active", e.void_reason ?? "", e.note ?? "",
        e.recorded_by ? names.get(e.recorded_by) ?? "" : "", e.recorded_at, e.source, e.id, e.payment_id ?? "", e.installment_id ?? "",
      ]);
    }
    peopleExported(res, ids);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="tuition-ledger-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(toCsv(out));
    return;
  }

  const { data: payments, error } = await supabaseAdmin
    .from("tuition_payments")
    .select("id, student_id, amount_cents, status, payment_method, created_at")
    .eq("school_id", schoolId)
    .order("created_at", { ascending: false });

  if (error) {
    logger.error({ err: error }, "accounting: query failed");
    res.status(500).json({ error: "Could not load the figures. Try again in a moment." });
    return;
  }

  const studentIds = Array.from(new Set((payments ?? []).map((p) => p.student_id as string)));
  const { data: profiles } = studentIds.length
    ? await supabaseAdmin.from("profiles").select("id, first_name, last_name, email").in("id", studentIds)
    : { data: [] as Record<string, unknown>[] };
  const profileById = new Map((profiles ?? []).map((p) => [p.id, p]));

  const rows: (string | number | null)[][] = [["Student Name", "Student Email", "Amount", "Status", "Method", "Date"]];
  for (const p of payments ?? []) {
    const profile = profileById.get(p.student_id as string) as Record<string, unknown> | undefined;
    rows.push([
      profile ? `${profile.first_name ?? ""} ${profile.last_name ?? ""}`.trim() : "Unknown",
      (profile?.email as string) ?? "",
      ((p.amount_cents as number) / 100).toFixed(2),
      p.status as string,
      p.payment_method as string,
      p.created_at as string,
    ]);
  }

  peopleExported(res, studentIds);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="tuition-payments-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(toCsv(rows));
});

router.get("/accounting/export/expenses", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!requireAccountingAccess(req, res)) return;
  const { from, to } = parseRange(req);

  const { data, error } = await supabaseAdmin
    .from("expenses")
    .select("category, description, amount_cents, currency, expense_date")
    .eq("school_id", req.schoolId ?? "")
    .gte("expense_date", from)
    .lte("expense_date", to)
    .order("expense_date", { ascending: false });

  if (error) {
    logger.error({ err: error }, "accounting: query failed");
    res.status(500).json({ error: "Could not load the figures. Try again in a moment." });
    return;
  }

  const rows: (string | number | null)[][] = [["Category", "Description", "Currency", "Amount", "Date"]];
  for (const e of data ?? []) {
    rows.push([e.category as string, e.description as string, String(e.currency || "usd").toUpperCase(), ((e.amount_cents as number) / 100).toFixed(2), e.expense_date as string]);
  }

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="expenses-${from}-to-${to}.csv"`);
  res.send(toCsv(rows));
});

export default router;
