import { dayIn, schoolZones } from "./schoolDay";
import { appendAll } from "./appendAll";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { computeStatement, normCurrency, type BillItem, type LedgerEntryLite } from "./tuitionLedgerCore";
import { toLite, type LedgerRow } from "./tuitionLedger";
import { attendancePercentOf } from "./attendanceStats";

/**
 * PLATFORM ANALYTICS (console → Analytics, GET /super-admin/analytics/schools)
 * ============================================================================
 * Figures per school and for a selection of schools together, over a date
 * range. Counts come from platform-analytics.sql (one query each, in the
 * database). Tuition comes from the ledger, computed with the same code as
 * each school's own accounting (tuitionLedgerCore.computeStatement, per
 * student, over the same rows loadStudentLedgers reads), so the numbers
 * match the school's Student balances and P&L:
 *   billed / collected / outstanding / overdue = the balances page, today
 *     (collected = payments minus refunds);
 *   collected in range = the P&L's tuition revenue for the range (payments
 *     minus refunds dated in the range, voided entries left out).
 * Every school's rows are read in a few paged queries for all schools at
 * once (lib/restFetch.ts pages past 1000 rows and splits long id lists), not
 * once per school or per student.
 */

export interface Money {
  currency: string;
  cents: number;
}

export interface TuitionFigures {
  currency: string;
  billedCents: number;
  collectedCents: number;
  outstandingCents: number;
  overdueCents: number;
  collectedInRangeCents: number;
}

export interface SchoolCounts {
  people: { total: number; admin: number; teacher: number; staff: number; student: number; parent: number };
  newMembers: number;
  activePeople: number;
  active7d: number;
  courses: { total: number; published: number };
  enrollments: { active: number; new: number };
  applications: { submitted: number; approved: number; rejected: number; pending: number };
  attendance: { present: number; late: number; absent: number; excused: number; ratePercent: number | null };
}

export interface MonthRow {
  month: string;
  newMembers: number;
  activePeople: number;
  newEnrollments: number;
  applications: number;
  approved: number;
  rejected: number;
  present: number;
  late: number;
  absent: number;
  excused: number;
  attendanceRatePercent: number | null;
  collected: Money[];
  billedDue: Money[];
}

const n = (v: unknown) => Number(v) || 0;
const round1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);

function isMissingFunction(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === "PGRST202" || err.code === "42883" || /platform_school_(figures|monthly)/.test(err.message ?? "");
}

export class AnalyticsSetupMissing extends Error {
  constructor() {
    super("Platform analytics need platform-analytics.sql to be run in the Supabase SQL editor.");
  }
}

function countsFromRow(r: Record<string, unknown> | undefined): SchoolCounts {
  const present = n(r?.att_present);
  const late = n(r?.att_late);
  const absent = n(r?.att_absent);
  return {
    people: { total: n(r?.people), admin: n(r?.admins), teacher: n(r?.teachers), staff: n(r?.staff), student: n(r?.students), parent: n(r?.parents) },
    newMembers: n(r?.new_members),
    activePeople: n(r?.active_people),
    active7d: n(r?.active_7d),
    courses: { total: n(r?.courses), published: n(r?.published_courses) },
    enrollments: { active: n(r?.active_enrollments), new: n(r?.new_enrollments) },
    applications: { submitted: n(r?.apps_submitted), approved: n(r?.apps_approved), rejected: n(r?.apps_rejected), pending: n(r?.apps_pending) },
    attendance: {
      present,
      late,
      absent,
      excused: n(r?.att_excused),
      ratePercent: round1(attendancePercentOf({ present, late, total: present + late + absent })),
    },
  };
}

/** Counts per school (map by id) and for the selection together (distinct people), from platform_school_figures(). */
export async function loadSchoolCounts(
  schoolIds: string[],
  from: string,
  to: string,
  today: string,
): Promise<{ bySchool: Map<string, SchoolCounts>; total: SchoolCounts }> {
  const { data, error } = await supabaseAdmin.rpc("platform_school_figures", { p_school_ids: schoolIds, p_from: from, p_to: to, p_today: today });
  if (error) {
    if (isMissingFunction(error)) throw new AnalyticsSetupMissing();
    throw new Error(error.message);
  }
  const rows = (data ?? []) as Record<string, unknown>[];
  const bySchool = new Map<string, SchoolCounts>();
  let total: SchoolCounts = countsFromRow(undefined);
  for (const r of rows) {
    if (r.school_id === null || r.school_id === undefined) total = countsFromRow(r);
    else bySchool.set(r.school_id as string, countsFromRow(r));
  }
  return { bySchool, total };
}

/** Monthly events for the selection together, from platform_school_monthly(). */
export async function loadMonthlyCounts(schoolIds: string[], from: string, to: string): Promise<Omit<MonthRow, "collected" | "billedDue">[]> {
  const { data, error } = await supabaseAdmin.rpc("platform_school_monthly", { p_school_ids: schoolIds, p_from: from, p_to: to });
  if (error) {
    if (isMissingFunction(error)) throw new AnalyticsSetupMissing();
    throw new Error(error.message);
  }
  return ((data ?? []) as Record<string, unknown>[]).map((r) => {
    const present = n(r.att_present);
    const late = n(r.att_late);
    const absent = n(r.att_absent);
    return {
      month: String(r.month).slice(0, 7),
      newMembers: n(r.new_members),
      activePeople: n(r.active_people),
      newEnrollments: n(r.new_enrollments),
      applications: n(r.apps_submitted),
      approved: n(r.apps_approved),
      rejected: n(r.apps_rejected),
      present,
      late,
      absent,
      excused: n(r.att_excused),
      attendanceRatePercent: round1(attendancePercentOf({ present, late, total: present + late + absent })),
    };
  });
}

// ─── Tuition ────────────────────────────────────────────────────────────────

interface PaymentRow {
  id: string;
  student_id: string;
  school_id: string;
  amount_cents: number;
  currency: string | null;
  status: string;
  created_at: string;
}
interface InstallmentRow {
  id: string;
  payment_id: string;
  installment_number: number;
  amount_cents: number;
  due_date: string | null;
  status: string;
  paid_at: string | null;
}

function isMissingRelation(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === "42P01" || err.code === "PGRST205" || err.code === "42703" || /does not exist|schema cache/i.test(err.message ?? "");
}

function addMoney(into: Map<string, number>, currency: string | null | undefined, cents: number): void {
  if (!cents) return;
  const c = normCurrency(currency);
  into.set(c, (into.get(c) ?? 0) + cents);
}
export const moneyList = (m: Map<string, number> | undefined): Money[] =>
  Array.from(m ?? new Map<string, number>(), ([currency, cents]) => ({ currency, cents }))
    .filter((x) => x.cents !== 0)
    .sort((a, b) => a.currency.localeCompare(b.currency));

export interface TuitionResult {
  bySchool: Map<string, TuitionFigures[]>;
  total: TuitionFigures[];
  collectedByMonth: Map<string, Map<string, number>>;
  billedDueByMonth: Map<string, Map<string, number>>;
  /** false: the ledger table is missing (pre-ledger meaning: an installment marked paid is fully covered). */
  ledger: boolean;
}

/**
 * Tuition for many schools at once, as each school's Student balances and P&L
 * compute it (same rows as loadStudentLedgers, same computeStatement).
 */
export async function loadTuitionFigures(schoolIds: string[], from: string, to: string, now = new Date()): Promise<TuitionResult> {
  const empty: TuitionResult = { bySchool: new Map(), total: [], collectedByMonth: new Map(), billedDueByMonth: new Map(), ledger: true };
  if (schoolIds.length === 0) return empty;
  // Overdue by each school's own day, as its own pages say it.
  const zones = await schoolZones(schoolIds);

  const { data: payData, error: payErr } = await supabaseAdmin
    .from("tuition_payments")
    .select("id, student_id, school_id, amount_cents, currency, status, created_at")
    .in("school_id", schoolIds)
    .order("id", { ascending: true });
  if (payErr) {
    if (isMissingRelation(payErr)) return empty;
    throw new Error(payErr.message);
  }
  const payments = ((payData ?? []) as PaymentRow[]).filter((p) => p.status !== "failed");

  const installments: InstallmentRow[] = [];
  if (payments.length) {
    const { data, error } = await supabaseAdmin
      .from("tuition_installments")
      .select("id, payment_id, installment_number, amount_cents, due_date, status, paid_at")
      .in("payment_id", payments.map((p) => p.id))
      .order("id", { ascending: true });
    if (error) throw new Error(error.message);
    appendAll(installments, (data ?? []) as InstallmentRow[]);
  }

  let entries: LedgerRow[] = [];
  let legacy = false;
  {
    const { data, error } = await supabaseAdmin
      .from("tuition_ledger_entries")
      .select("id, school_id, student_id, payment_id, installment_id, amount_cents, currency, kind, paid_on, recorded_at, voided_at")
      .in("school_id", schoolIds)
      .order("id", { ascending: true });
    if (error) {
      if (!isMissingRelation(error)) throw new Error(error.message);
      legacy = true;
    } else {
      entries = (data ?? []) as LedgerRow[];
    }
  }

  const instByPayment = new Map<string, InstallmentRow[]>();
  for (const i of installments) {
    const list = instByPayment.get(i.payment_id) ?? [];
    list.push(i);
    instByPayment.set(i.payment_id, list);
  }

  // One statement per (school, student), exactly as the school computes it.
  const key = (school: string, student: string) => `${school}|${student}`;
  const items = new Map<string, BillItem[]>();
  const lites = new Map<string, LedgerEntryLite[]>();
  const pushLite = (k: string, e: LedgerEntryLite) => {
    const l = lites.get(k) ?? [];
    l.push(e);
    lites.set(k, l);
  };
  const billedDueByMonth = new Map<string, Map<string, number>>();
  const addDue = (day: string | null, currency: string, cents: number) => {
    if (!day || day < from || day > to) return;
    const m = day.slice(0, 7);
    const map = billedDueByMonth.get(m) ?? new Map<string, number>();
    addMoney(map, currency, cents);
    billedDueByMonth.set(m, map);
  };
  for (const p of payments) {
    const k = key(p.school_id, p.student_id);
    const list = items.get(k) ?? [];
    const currency = normCurrency(p.currency);
    const insts = (instByPayment.get(p.id) ?? []).sort((a, b) => a.installment_number - b.installment_number);
    const count = insts.length || 1;
    if (insts.length === 0) {
      const due = p.created_at ? dayIn(zones.get(p.school_id) ?? null, p.created_at) : null;
      list.push({ id: `payment:${p.id}`, paymentId: p.id, installmentNumber: 1, installmentCount: 1, amountCents: p.amount_cents, dueDate: due, currency, planLabel: "", paymentCreatedAt: p.created_at });
      addDue(due, currency, p.amount_cents);
      if (legacy && p.status === "paid") {
        pushLite(k, { id: `legacy-${p.id}`, paymentId: p.id, installmentId: null, amountCents: p.amount_cents, currency, kind: "payment", paidOn: p.created_at.slice(0, 10), recordedAt: p.created_at, voidedAt: null });
      }
    }
    for (const i of insts) {
      list.push({ id: i.id, paymentId: p.id, installmentNumber: i.installment_number, installmentCount: count, amountCents: i.amount_cents, dueDate: i.due_date, currency, planLabel: "", paymentCreatedAt: p.created_at });
      addDue(i.due_date, currency, i.amount_cents);
      if (legacy && i.status === "paid") {
        const at = i.paid_at ?? p.created_at;
        pushLite(k, { id: `legacy-${i.id}`, paymentId: p.id, installmentId: i.id, amountCents: i.amount_cents, currency, kind: "payment", paidOn: at.slice(0, 10), recordedAt: at, voidedAt: null });
      }
    }
    items.set(k, list);
  }
  for (const e of entries) pushLite(key(e.school_id, e.student_id), toLite(e));

  // Cash received in the range (the P&L): payments minus refunds, by paid_on.
  const collectedInRange = new Map<string, Map<string, number>>();
  const collectedByMonth = new Map<string, Map<string, number>>();
  const liveInRange = legacy
    ? Array.from(lites.entries()).flatMap(([k, list]) => list.map((e) => ({ school: k.split("|")[0], e })))
    : entries.map((e) => ({ school: e.school_id, e: toLite(e) }));
  for (const { school, e } of liveInRange) {
    if (e.voidedAt || (e.kind !== "payment" && e.kind !== "refund")) continue;
    if (e.paidOn < from || e.paidOn > to) continue;
    const signed = e.kind === "refund" ? -Math.abs(e.amountCents) : e.amountCents;
    const s = collectedInRange.get(school) ?? new Map<string, number>();
    addMoney(s, e.currency, signed);
    collectedInRange.set(school, s);
    const m = e.paidOn.slice(0, 7);
    const mm = collectedByMonth.get(m) ?? new Map<string, number>();
    addMoney(mm, e.currency, signed);
    collectedByMonth.set(m, mm);
  }

  type Acc = { billed: number; collected: number; outstanding: number; overdue: number };
  const perSchool = new Map<string, Map<string, Acc>>();
  const keys = new Set<string>([...items.keys(), ...lites.keys()]);
  for (const k of keys) {
    const school = k.split("|")[0];
    const st = computeStatement(items.get(k) ?? [], lites.get(k) ?? [], { today: dayIn(zones.get(school) ?? null, now) });
    const bucket = perSchool.get(school) ?? new Map<string, Acc>();
    for (const t of st.totals) {
      const a = bucket.get(t.currency) ?? { billed: 0, collected: 0, outstanding: 0, overdue: 0 };
      a.billed += t.billedCents;
      a.collected += t.paidCents;
      a.outstanding += t.outstandingCents;
      a.overdue += t.overdueCents;
      bucket.set(t.currency, a);
    }
    perSchool.set(school, bucket);
  }

  const toFigures = (accs: Map<string, Acc> | undefined, inRange: Map<string, number> | undefined): TuitionFigures[] => {
    const currencies = new Set<string>([...(accs?.keys() ?? []), ...(inRange?.keys() ?? [])]);
    return Array.from(currencies)
      .map((currency) => {
        const a = accs?.get(currency) ?? { billed: 0, collected: 0, outstanding: 0, overdue: 0 };
        return {
          currency,
          billedCents: a.billed,
          collectedCents: a.collected,
          outstandingCents: a.outstanding,
          overdueCents: a.overdue,
          collectedInRangeCents: inRange?.get(currency) ?? 0,
        };
      })
      .filter((f) => f.billedCents || f.collectedCents || f.outstandingCents || f.collectedInRangeCents)
      .sort((x, y) => x.currency.localeCompare(y.currency));
  };

  const bySchool = new Map<string, TuitionFigures[]>();
  const totalAcc = new Map<string, Acc>();
  const totalRange = new Map<string, number>();
  for (const id of schoolIds) {
    const accs = perSchool.get(id);
    const range = collectedInRange.get(id);
    bySchool.set(id, toFigures(accs, range));
    for (const [c, a] of accs ?? []) {
      const t = totalAcc.get(c) ?? { billed: 0, collected: 0, outstanding: 0, overdue: 0 };
      t.billed += a.billed;
      t.collected += a.collected;
      t.outstanding += a.outstanding;
      t.overdue += a.overdue;
      totalAcc.set(c, t);
    }
    for (const [c, v] of range ?? []) totalRange.set(c, (totalRange.get(c) ?? 0) + v);
  }
  if (legacy) logger.info("[platform-analytics] tuition ledger table missing; using paid installments");
  return { bySchool, total: toFigures(totalAcc, totalRange), collectedByMonth, billedDueByMonth, ledger: !legacy };
}

/** Runs `fn` over `items`, at most `limit` at a time. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Help sessions, sponsorships, donations, admission payments, disputes… (platform-feature-analytics.sql). */
export interface FeatureFigures {
  help: { requests: number; offers: number; held: number; solved: number; pending: number; minutes: number };
  helpCategories: Record<string, number>;
  support: { assists: number; views: number };
  sponsorships: { new: number; active: number };
  donations: (Money & { count: number })[];
  admissionPayments: (Money & { count: number })[];
  refundsOwed: number;
  disputes: { opened: number; open: number };
  suspended: number;
}

function featuresOf(rows: Record<string, unknown>[]): FeatureFigures {
  const sum = (k: string, f?: string) => rows.reduce((a, r) => a + n(f ? (r[k] as Record<string, unknown> | undefined)?.[f] : r[k]), 0);
  const cash = (k: string) => {
    const by = new Map<string, Money & { count: number }>();
    for (const r of rows) {
      for (const m of (r[k] as (Money & { count: number })[] | undefined) ?? []) {
        const cur = by.get(m.currency) ?? { currency: m.currency, cents: 0, count: 0 };
        by.set(m.currency, { currency: m.currency, cents: cur.cents + n(m.cents), count: cur.count + n(m.count) });
      }
    }
    return [...by.values()].sort((a, b) => b.cents - a.cents || a.currency.localeCompare(b.currency));
  };
  const helpCategories: Record<string, number> = {};
  for (const r of rows) for (const [c, v] of Object.entries((r.helpCategories as Record<string, number> | undefined) ?? {})) helpCategories[c] = (helpCategories[c] ?? 0) + n(v);
  return {
    help: { requests: sum("help", "requests"), offers: sum("help", "offers"), held: sum("help", "held"), solved: sum("help", "solved"), pending: sum("help", "pending"), minutes: sum("help", "minutes") },
    helpCategories,
    support: { assists: sum("support", "assists"), views: sum("support", "views") },
    sponsorships: { new: sum("sponsorships", "new"), active: sum("sponsorships", "active") },
    donations: cash("donations"),
    admissionPayments: cash("admissionPayments"),
    refundsOwed: sum("refundsOwed"),
    disputes: { opened: sum("disputes", "opened"), open: sum("disputes", "open") },
    suspended: sum("suspended"),
  };
}

/** Per school and added up; null while platform-feature-analytics.sql hasn't been run (the page shows the rest). */
export async function loadFeatureFigures(schoolIds: string[], from: string, to: string): Promise<{ bySchool: Map<string, FeatureFigures>; total: FeatureFigures } | null> {
  const { data, error } = await supabaseAdmin.rpc("platform_feature_figures", { p_school_ids: schoolIds, p_from: from, p_to: to });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883" || error.code === "42P01") return null;
    throw new Error(error.message);
  }
  const rows = (data ?? []) as { school_id: string; figures: Record<string, unknown> }[];
  return { bySchool: new Map(rows.map((r) => [r.school_id, featuresOf([r.figures])])), total: featuresOf(rows.map((r) => r.figures)) };
}
