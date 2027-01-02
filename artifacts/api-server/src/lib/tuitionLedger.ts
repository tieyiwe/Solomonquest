import { appendAll } from "./appendAll";
import { DUE, noMailColumn } from "./moneyLetters";
import { randomUUID } from "node:crypto";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { must } from "./must";
import { dayIn, schoolToday, schoolZone } from "./schoolDay";
import { isStripeConfigured } from "./stripe";
import {
  allocationDiff,
  computeStatement,
  normCurrency,
  receiptNumberFor,
  statusUpdates,
  type BillItem,
  type LedgerEntryLite,
  type LedgerKind,
  type Statement,
} from "./tuitionLedgerCore";

/**
 * Database side of the tuition ledger. The arithmetic lives in
 * tuitionLedgerCore.ts; this file loads the rows, writes ledger entries and
 * keeps the installment/payment status columns in step.
 *
 * Every path that takes money for tuition (an admin recording a payment, the
 * Stripe webhook, the test-only simulate-pay route) must call
 * recordLedgerEntry(), or the computed balance won't include it.
 */

const ID_CHUNK = 200;

export class LedgerUnavailableError extends Error {
  constructor() {
    super("The tuition ledger isn't set up yet. Run tuition-ledger.sql in the Supabase SQL editor.");
  }
}

/** The entry is in the ledger, but the installments and charges could not be brought in line with it. */
export class StatusesBehindError extends Error {}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The table or column isn't there (a migration not run yet), not "the database can't answer right now". */
export function isMissingRelation(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  // PostgREST restarting ("Could not query the database for the schema cache. Retrying."):
  // the ledger is there, so this must fail and be tried again.
  if (/^PGRST00\d$/.test(err.code ?? "") || /could not query the database/i.test(err.message ?? "")) return false;
  return err.code === "42P01" || err.code === "PGRST205" || err.code === "42703" || /does not exist|schema cache/i.test(err.message ?? "");
}

export interface LedgerRow {
  id: string;
  school_id: string;
  student_id: string;
  payment_id: string | null;
  installment_id: string | null;
  amount_cents: number;
  currency: string;
  kind: LedgerKind;
  method: string | null;
  reference: string | null;
  note: string | null;
  label: string | null;
  paid_on: string;
  receipt_number: string | null;
  source: string;
  recorded_by: string | null;
  recorded_at: string;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  /** Its receipt: lib/moneyLetters.ts (absent before receipt-emails.sql). */
  receipt_mail?: string | null;
}

export function toLite(r: LedgerRow): LedgerEntryLite {
  return {
    id: r.id,
    paymentId: r.payment_id,
    installmentId: r.installment_id,
    amountCents: r.amount_cents,
    currency: normCurrency(r.currency),
    kind: r.kind,
    paidOn: r.paid_on,
    recordedAt: r.recorded_at,
    voidedAt: r.voided_at,
  };
}

export function mapLedgerRow(r: LedgerRow, names?: Map<string, string>) {
  return {
    id: r.id,
    schoolId: r.school_id,
    studentId: r.student_id,
    paymentId: r.payment_id,
    installmentId: r.installment_id,
    amountCents: r.amount_cents,
    currency: normCurrency(r.currency),
    kind: r.kind,
    method: r.method,
    reference: r.reference,
    note: r.note,
    label: r.label,
    paidOn: r.paid_on,
    receiptNumber: r.receipt_number,
    source: r.source,
    recordedBy: r.recorded_by,
    recordedByName: r.recorded_by ? names?.get(r.recorded_by) ?? null : null,
    recordedAt: r.recorded_at,
    voidedAt: r.voided_at,
    voidedBy: r.voided_by,
    voidedByName: r.voided_by ? names?.get(r.voided_by) ?? null : null,
    voidReason: r.void_reason,
  };
}

export interface StudentLedger {
  studentId: string;
  items: BillItem[];
  entries: LedgerRow[];
  statement: Statement;
  /** The school's day the statement was worked out for (what is overdue). */
  today: string;
  /** True when the ledger table is missing and balances come from installment statuses. */
  legacy: boolean;
}

const PAYMENT_COLS = "id, student_id, school_id, tuition_plan_id, course_id, program_id, amount_cents, currency, payment_method, installment_count, status, created_at";
const PAYMENT_COLS_WITH_KIND = `${PAYMENT_COLS}, charge_kind`;

/**
 * Whether fees-and-tuition.sql has run (tuition_payments.charge_kind and
 * registration_fees exist). Once true it stays true; a "no" is re-checked
 * after a minute so running the migration takes effect without a restart.
 */
let chargeKindKnown: { ok: boolean; at: number } | null = null;
export async function hasChargeKind(): Promise<boolean> {
  if (chargeKindKnown && (chargeKindKnown.ok || Date.now() - chargeKindKnown.at < 60_000)) return chargeKindKnown.ok;
  const { error } = await supabaseAdmin.from("tuition_payments").select("charge_kind").limit(0);
  const ok = !error || !/charge_kind|column/i.test(error.message);
  chargeKindKnown = { ok, at: Date.now() };
  return ok;
}

/**
 * Whether flexible-installments.sql has run (tuition_plans.installment_mode
 * exists). Cached like hasChargeKind: a "yes" sticks, a "no" is re-checked
 * after a minute.
 */
let installmentModeKnown: { ok: boolean; at: number } | null = null;
export async function hasFlexibleInstallments(): Promise<boolean> {
  if (installmentModeKnown && (installmentModeKnown.ok || Date.now() - installmentModeKnown.at < 60_000)) return installmentModeKnown.ok;
  const { error } = await supabaseAdmin.from("tuition_plans").select("installment_mode, balance_due_date").limit(0);
  const ok = !error || !/installment_mode|balance_due_date|column/i.test(error.message);
  installmentModeKnown = { ok, at: Date.now() };
  return ok;
}

/** English fallback names; the apps translate by chargeKind. */
export const REGISTRATION_FEE_LABEL = "Registration fee";

interface PaymentRow {
  charge_kind?: string | null;
  id: string;
  student_id: string;
  school_id: string;
  tuition_plan_id: string | null;
  course_id: string | null;
  program_id: string | null;
  amount_cents: number;
  currency: string | null;
  payment_method: string | null;
  installment_count: number | null;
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

/**
 * Load billing + ledger for one school (optionally limited to some students)
 * and compute each student's statement.
 */
export async function loadStudentLedgers(
  schoolId: string,
  opts: { studentIds?: string[]; today?: string } = {}
): Promise<Map<string, StudentLedger>> {
  const zone = await schoolZone(schoolId);
  const today = opts.today ?? dayIn(zone);
  let payments: PaymentRow[] = [];
  const cols: string = (await hasChargeKind()) ? PAYMENT_COLS_WITH_KIND : PAYMENT_COLS;
  if (opts.studentIds) {
    for (const part of chunk(Array.from(new Set(opts.studentIds)), ID_CHUNK)) {
      const { data, error } = await supabaseAdmin
        .from("tuition_payments")
        .select(cols)
        .eq("school_id", schoolId)
        .in("student_id", part);
      if (error) throw new Error(error.message);
      appendAll(payments, (data ?? []) as unknown as PaymentRow[]);
    }
  } else {
    const { data, error } = await supabaseAdmin
      .from("tuition_payments")
      .select(cols)
      .eq("school_id", schoolId);
    if (error) throw new Error(error.message);
    payments = (data ?? []) as unknown as PaymentRow[];
  }
  payments = payments.filter((p) => p.status !== "failed");

  const installments: InstallmentRow[] = [];
  for (const part of chunk(payments.map((p) => p.id), ID_CHUNK)) {
    const { data, error } = await supabaseAdmin
      .from("tuition_installments")
      .select("id, payment_id, installment_number, amount_cents, due_date, status, paid_at")
      .in("payment_id", part);
    if (error) throw new Error(error.message);
    appendAll(installments, (data ?? []) as InstallmentRow[]);
  }

  // Ledger rows. A missing table (migration not run yet) falls back to the
  // pre-ledger meaning: an installment marked paid is fully covered.
  let entries: LedgerRow[] = [];
  let legacy = false;
  {
    let q = supabaseAdmin.from("tuition_ledger_entries").select("*").eq("school_id", schoolId);
    if (opts.studentIds) q = q.in("student_id", Array.from(new Set(opts.studentIds)));
    const { data, error } = await q.order("recorded_at", { ascending: true });
    if (error) {
      if (!isMissingRelation(error)) throw new Error(error.message);
      legacy = true;
    } else {
      entries = (data ?? []) as LedgerRow[];
    }
  }

  // Plan names.
  const courseIds = Array.from(new Set(payments.map((p) => p.course_id).filter(Boolean) as string[]));
  const programIds = Array.from(new Set(payments.map((p) => p.program_id).filter(Boolean) as string[]));
  const titles = new Map<string, string>();
  for (const part of chunk(courseIds, ID_CHUNK)) {
    const data = must(await supabaseAdmin.from("courses").select("id, title").in("id", part));
    for (const c of data ?? []) titles.set(c.id as string, (c.title as string) || "Course");
  }
  for (const part of chunk(programIds, ID_CHUNK)) {
    const data = must(await supabaseAdmin.from("programs").select("id, name").in("id", part));
    for (const p of data ?? []) titles.set(p.id as string, (p.name as string) || "Program");
  }

  const instByPayment = new Map<string, InstallmentRow[]>();
  for (const i of installments) {
    const list = instByPayment.get(i.payment_id) ?? [];
    list.push(i);
    instByPayment.set(i.payment_id, list);
  }

  const itemsByStudent = new Map<string, BillItem[]>();
  const legacyEntries = new Map<string, LedgerRow[]>();
  for (const p of payments) {
    const chargeKind: "tuition" | "registration" = p.charge_kind === "registration" ? "registration" : "tuition";
    // Flexible charge: pay any amount, any time (flexible-installments.sql).
    const flexible = p.payment_method === "flexible";
    const planLabel = chargeKind === "registration" ? REGISTRATION_FEE_LABEL : titles.get((p.program_id ?? p.course_id) as string) ?? "Tuition";
    const list = itemsByStudent.get(p.student_id) ?? [];
    const insts = (instByPayment.get(p.id) ?? []).sort((a, b) => a.installment_number - b.installment_number);
    const count = insts.length || 1;
    if (insts.length === 0) {
      list.push({
        id: `payment:${p.id}`, paymentId: p.id, installmentNumber: 1, installmentCount: 1, amountCents: p.amount_cents,
        dueDate: p.created_at ? dayIn(zone, p.created_at) : null, currency: normCurrency(p.currency), planLabel,
        programId: p.program_id, courseId: p.course_id, storedStatus: p.status === "paid" ? "paid" : "pending", paymentCreatedAt: p.created_at, chargeKind,
        ...(flexible ? { flexible: true } : {}),
      });
      if (legacy && p.status === "paid") {
        const l = legacyEntries.get(p.student_id) ?? [];
        l.push(syntheticRow(p, null, p.amount_cents, p.created_at));
        legacyEntries.set(p.student_id, l);
      }
    }
    for (const i of insts) {
      list.push({
        id: i.id, paymentId: p.id, installmentNumber: i.installment_number, installmentCount: count, amountCents: i.amount_cents,
        dueDate: i.due_date, currency: normCurrency(p.currency), planLabel, programId: p.program_id, courseId: p.course_id,
        storedStatus: i.status, paymentCreatedAt: p.created_at, chargeKind,
        ...(flexible ? { flexible: true } : {}),
      });
      if (legacy && i.status === "paid") {
        const l = legacyEntries.get(p.student_id) ?? [];
        l.push(syntheticRow(p, i.id, i.amount_cents, i.paid_at ?? p.created_at));
        legacyEntries.set(p.student_id, l);
      }
    }
    itemsByStudent.set(p.student_id, list);
  }

  const entriesByStudent = new Map<string, LedgerRow[]>();
  for (const e of legacy ? Array.from(legacyEntries.values()).flat() : entries) {
    const list = entriesByStudent.get(e.student_id) ?? [];
    list.push(e);
    entriesByStudent.set(e.student_id, list);
  }

  const out = new Map<string, StudentLedger>();
  const ids = new Set<string>([...itemsByStudent.keys(), ...entriesByStudent.keys()]);
  for (const sid of ids) {
    if (opts.studentIds && !opts.studentIds.includes(sid)) continue;
    const items = itemsByStudent.get(sid) ?? [];
    const rows = entriesByStudent.get(sid) ?? [];
    out.set(sid, { studentId: sid, items, entries: rows, statement: computeStatement(items, rows.map(toLite), { today }), today, legacy });
  }
  return out;
}

function syntheticRow(p: PaymentRow, installmentId: string | null, amount: number, at: string): LedgerRow {
  return {
    id: `legacy-${installmentId ?? p.id}`, school_id: p.school_id, student_id: p.student_id, payment_id: p.id, installment_id: installmentId,
    amount_cents: amount, currency: normCurrency(p.currency), kind: "payment", method: "other", reference: null, note: null, label: null,
    paid_on: at.slice(0, 10), receipt_number: null, source: "backfill", recorded_by: null, recorded_at: at, voided_at: null, voided_by: null, void_reason: null,
  };
}

export async function loadStudentLedger(schoolId: string, studentId: string): Promise<StudentLedger> {
  const map = await loadStudentLedgers(schoolId, { studentIds: [studentId] });
  return (
    map.get(studentId) ?? {
      studentId,
      items: [],
      entries: [],
      statement: computeStatement([], []),
      today: await schoolToday(schoolId),
      legacy: false,
    }
  );
}

/** Another request recorded this very entry (RecordLedgerInput.id). */
export class EntryExistsError extends Error {}

export interface RecordLedgerInput {
  /** The entry's own id, when the caller can name what it records: the same one twice is one entry. */
  id?: string;
  schoolId: string;
  studentId: string;
  kind: LedgerKind;
  amountCents: number;
  currency?: string | null;
  paymentId?: string | null;
  installmentId?: string | null;
  method?: string | null;
  reference?: string | null;
  note?: string | null;
  label?: string | null;
  paidOn?: string | null;
  source?: "manual" | "stripe" | "simulated" | "backfill";
  recordedBy?: string | null;
  /** A payment whose receipt the caller sends (lib/moneyLetters.ts): sent later if the server stops first. */
  receipt?: boolean;
  /** Throw StatusesBehindError when the statuses can't follow: for callers that are asked again (Stripe). */
  statusesToo?: boolean;
}

/**
 * Insert one ledger row and bring the installment/payment status columns in
 * line with the new balance. Idempotent for Stripe: a second call with the
 * same Stripe reference returns the existing row instead of inserting.
 */
export async function recordLedgerEntry(input: RecordLedgerInput): Promise<LedgerRow> {
  const id = input.id ?? randomUUID();
  const paidOn = input.paidOn && /^\d{4}-\d{2}-\d{2}$/.test(input.paidOn) ? input.paidOn : await schoolToday(input.schoolId);
  const kind = input.kind;

  if (input.source === "stripe" && input.reference) {
    const { data: existing, error } = await supabaseAdmin
      .from("tuition_ledger_entries")
      .select("*")
      .eq("source", "stripe")
      .eq("reference", input.reference)
      .maybeSingle();
    if (error) {
      if (isMissingRelation(error)) throw new LedgerUnavailableError();
      throw new Error(error.message);
    }
    if (existing) {
      // Written by a try that stopped before the installments said so.
      await catchUpStatuses(existing as LedgerRow);
      return existing as LedgerRow;
    }
  }

  const row = {
    id,
    school_id: input.schoolId,
    student_id: input.studentId,
    payment_id: input.paymentId ?? null,
    installment_id: input.installmentId ?? null,
    amount_cents: input.amountCents,
    currency: normCurrency(input.currency),
    kind,
    method: input.method ?? null,
    reference: input.reference?.trim() || null,
    note: input.note?.trim() || null,
    label: input.label?.trim() || null,
    paid_on: paidOn,
    receipt_number: kind === "payment" || kind === "refund" ? receiptNumberFor(id, paidOn) : null,
    source: input.source ?? "manual",
    recorded_by: input.recordedBy ?? null,
  };

  const insert = (more: Record<string, unknown>) => supabaseAdmin.from("tuition_ledger_entries").insert({ ...row, ...more }).select().single();
  let { data, error } = await insert(input.receipt ? { receipt_mail: DUE } : {});
  if (noMailColumn(error)) ({ data, error } = await insert({}));
  if (error || !data) {
    if (isMissingRelation(error)) throw new LedgerUnavailableError();
    if (error?.code === "23505" && input.id) throw new EntryExistsError();
    // The entry can be written and only the answer lost on its way back.
    // "Not recorded" was then said, and recording it again counted it twice:
    // look for it by its own id before believing that.
    ({ data } = await supabaseAdmin.from("tuition_ledger_entries").select("*").eq("id", id).maybeSingle());
  }
  if (!data) {
    if (error?.code === "23505" && row.source === "stripe" && row.reference) {
      // Another server recorded this very payment a moment ago.
      const { data: theirs } = await supabaseAdmin.from("tuition_ledger_entries").select("*").eq("source", "stripe").eq("reference", row.reference).maybeSingle();
      if (theirs) return theirs as LedgerRow;
    }
    throw new Error(error?.message ?? "Failed to record the entry");
  }

  // Refunds and charges can reopen installments; let them.
  const reduces = kind === "refund" || (kind === "adjustment" && input.amountCents < 0);
  await syncStudentStatuses(input.schoolId, input.studentId, { downgradeFor: reduces ? { entryId: id, removed: false } : undefined, paidOn, orThrow: input.statusesToo });
  return data as LedgerRow;
}

/**
 * Removes an entry recorded moments ago that lost a race with another one
 * for the same student (see POST /accounting/students/:id/ledger), and puts
 * the installment statuses back. False: it is still in the books.
 */
export async function withdrawLedgerEntry(schoolId: string, studentId: string, entryId: string): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { error } = await supabaseAdmin.from("tuition_ledger_entries").delete().eq("id", entryId).eq("school_id", schoolId);
    if (!error) {
      await syncStudentStatuses(schoolId, studentId, { downgradeFor: { entryId, removed: true } });
      return true;
    }
    if (attempt) logger.error({ err: error, entryId }, "[ledger] could not withdraw a conflicting entry");
  }
  return false;
}

/**
 * Recompute a student's allocation and write installment/payment statuses
 * that changed. Downgrades (paid → partial/pending) are only written for the
 * installments the given entry change affected.
 */
export async function syncStudentStatuses(
  schoolId: string,
  studentId: string,
  opts: { downgradeFor?: { entryId: string; removed: boolean }; paidOn?: string; orThrow?: boolean } = {}
): Promise<void> {
  // Tried a few times: a voided payment's installment that stayed "paid" is
  // never looked at again (only the entry that changed may lower a status).
  for (let attempt = 0; ; attempt++) {
    try {
      return await syncStatusesOnce(schoolId, studentId, opts);
    } catch (err) {
      if (attempt >= 2) {
        logger.error({ err, studentId }, "tuition ledger: status sync failed");
        if (opts.orThrow) throw new StatusesBehindError((err as Error)?.message);
        return;
      }
      await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
    }
  }
}

async function syncStatusesOnce(schoolId: string, studentId: string, opts: { downgradeFor?: { entryId: string; removed: boolean }; paidOn?: string }): Promise<void> {
  const ledger = await loadStudentLedger(schoolId, studentId);
  if (ledger.legacy) return;
  const allow = new Set<string>();
  if (opts.downgradeFor) {
    const lites = ledger.entries.map(toLite);
    const without = computeStatement(ledger.items, lites.filter((e) => e.id !== opts.downgradeFor!.entryId));
    const withIt = computeStatement(
      ledger.items,
      lites.map((e) => (e.id === opts.downgradeFor!.entryId ? { ...e, voidedAt: null } : e))
    );
    // A void: the entry used to count (withIt) and now doesn't (without).
    // A new debit: it didn't count before (without) and does now (withIt).
    const diff = opts.downgradeFor.removed ? allocationDiff(withIt, without) : allocationDiff(without, withIt);
    for (const d of diff) if (d.deltaCents < 0) allow.add(d.itemId);
  }
  const { installments, payments } = statusUpdates(ledger.statement, allow);
  const paidAt = opts.paidOn ? `${opts.paidOn}T12:00:00.000Z` : new Date().toISOString();
  for (const u of installments) {
    must(await supabaseAdmin
      .from("tuition_installments")
      .update({ status: u.status, paid_at: u.status === "paid" ? paidAt : null })
      .eq("id", u.id));
  }
  const ids = Array.from(new Set(ledger.items.map((i) => i.paymentId)));
  if (ids.length) {
    const current = must(await supabaseAdmin.from("tuition_payments").select("id, status").in("id", ids));
    const now = new Date().toISOString();
    for (const p of payments) {
      const cur = (current ?? []).find((c) => c.id === p.id);
      if (cur && cur.status !== p.status && cur.status !== "failed") {
        must(await supabaseAdmin.from("tuition_payments").update({ status: p.status, updated_at: now }).eq("id", p.id));
      }
    }
  }
}

/**
 * Stripe says again what is in the ledger already. When the first time was
 * moments ago (Stripe asks again for up to three days after an error), the
 * statuses may still be behind it: they are brought in line now, or this
 * throws and Stripe asks once more. An old entry is left alone: a status set
 * by hand since then stays.
 */
export async function catchUpStatuses(entry: LedgerRow): Promise<boolean> {
  const at = Date.parse(String(entry.voided_at ?? entry.recorded_at ?? ""));
  if (!(Date.now() - at < 4 * 86_400_000)) return false;
  await syncStudentStatuses(entry.school_id, entry.student_id, { downgradeFor: { entryId: entry.id, removed: !!entry.voided_at }, orThrow: true });
  return true;
}

/**
 * The hourly job: payments, refunds and voids written just before the server
 * stopped. The money was right, but the installment went on reading "pending"
 * to the student and their parents (or "paid" after a refund), and nothing
 * looked at it again. Each is looked at once per server.
 */
const settledEntries = new Set<string>();
export async function finishCutStatuses(now = Date.now()): Promise<number> {
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const between = (column: "recorded_at" | "voided_at") => supabaseAdmin.from("tuition_ledger_entries").select("*").gte(column, ago(6 * 3_600_000)).lte(column, ago(10 * 60_000));
  const [made, voided] = await Promise.all([between("recorded_at"), between("voided_at")]);
  const error = made.error ?? voided.error;
  if (isMissingRelation(error)) return 0;
  if (error) throw new Error(error.message);
  const seen = new Set<string>();
  let looked = 0;
  for (const e of [...(voided.data ?? []), ...(made.data ?? [])] as LedgerRow[]) {
    const key = `${e.id}:${e.voided_at ?? ""}`;
    // One look per student, except for what may lower a status: that is asked entry by entry.
    const lowers = !!e.voided_at || e.kind === "refund" || (e.kind === "adjustment" && e.amount_cents < 0);
    const student = `${e.school_id}:${e.student_id}`;
    if (settledEntries.has(key)) continue;
    if (lowers || !seen.has(student)) {
      await catchUpStatuses(e);
      looked++;
    }
    seen.add(student);
    if (settledEntries.size > 20_000) settledEntries.clear();
    settledEntries.add(key);
  }
  return looked;
}

export async function voidLedgerEntry(
  schoolId: string,
  entryId: string,
  reason: string,
  voidedBy: string | null,
  /** See RecordLedgerInput.statusesToo. */
  statusesToo = false
): Promise<LedgerRow | null> {
  const at = new Date();
  let { data, error } = await supabaseAdmin
    .from("tuition_ledger_entries")
    .update({ voided_at: at.toISOString(), voided_by: voidedBy, void_reason: reason })
    .eq("id", entryId)
    .eq("school_id", schoolId)
    .is("voided_at", null)
    .select()
    .maybeSingle();
  if (error) {
    if (isMissingRelation(error)) throw new LedgerUnavailableError();
    // Voided, and only the answer lost: this very void, by its own time.
    ({ data } = await supabaseAdmin.from("tuition_ledger_entries").select("*").eq("id", entryId).eq("school_id", schoolId).maybeSingle());
    if (!data?.voided_at || new Date(data.voided_at as string).getTime() !== at.getTime()) throw new Error(error.message);
  }
  if (!data) return null;
  const row = data as LedgerRow;
  // Voiding a credit can reopen installments; voiding a debit only closes them.
  await syncStudentStatuses(schoolId, row.student_id, { downgradeFor: { entryId: row.id, removed: true }, orThrow: statusesToo });
  return row;
}

export async function getLedgerRow(entryId: string): Promise<LedgerRow | null> {
  const { data, error } = await supabaseAdmin.from("tuition_ledger_entries").select("*").eq("id", entryId).maybeSingle();
  if (error) {
    if (isMissingRelation(error)) throw new LedgerUnavailableError();
    throw new Error(error.message);
  }
  return (data as LedgerRow) ?? null;
}

/** Most recent reminder per student, from tuition_reminders. */
export async function lastRemindedMap(schoolId: string, studentIds?: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let q = supabaseAdmin.from("tuition_reminders").select("student_id, sent_at").eq("school_id", schoolId);
  if (studentIds) q = q.in("student_id", studentIds);
  const { data, error } = await q.order("sent_at", { ascending: false }).limit(5000);
  if (error) {
    // "Never reminded" would send everybody the same reminder again.
    if (!isMissingRelation(error)) throw new Error(error.message);
    return out;
  }
  for (const r of data ?? []) {
    const sid = r.student_id as string;
    if (!out.has(sid)) out.set(sid, r.sent_at as string);
  }
  return out;
}

export interface SchoolPaymentInfo {
  id: string;
  name: string;
  logoUrl: string | null;
  paymentInstructions: string | null;
  onlinePayments: boolean;
}

export async function getSchoolPaymentInfo(schoolId: string): Promise<SchoolPaymentInfo> {
  const { data, error } = await supabaseAdmin
    .from("schools")
    .select("id, name, logo_url, payment_instructions, stripe_connect_account_id, stripe_connect_charges_enabled")
    .eq("id", schoolId)
    .maybeSingle();
  let row = data as Record<string, unknown> | null;
  if (error) {
    // Columns from a migration that hasn't been run: retry with the basics.
    const { data: basic } = await supabaseAdmin.from("schools").select("id, name, logo_url").eq("id", schoolId).maybeSingle();
    row = basic as Record<string, unknown> | null;
  }
  return {
    id: schoolId,
    name: (row?.name as string) || "Your school",
    logoUrl: (row?.logo_url as string) || null,
    paymentInstructions: (row?.payment_instructions as string) || null,
    onlinePayments: Boolean(isStripeConfigured() && row?.stripe_connect_account_id && row?.stripe_connect_charges_enabled),
  };
}

export async function profileNames(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const part of chunk(Array.from(new Set(ids.filter(Boolean))), ID_CHUNK)) {
    const { data } = await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", part);
    for (const p of data ?? []) out.set(p.id as string, `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim() || "Unknown");
  }
  return out;
}

/** Map a statement + items for the API (camelCase). */
export function mapStatement(st: Statement) {
  return {
    status: st.status,
    paymentStatus: st.paymentStatus,
    isOverdue: st.isOverdue,
    primaryCurrency: st.primaryCurrency,
    totals: st.totals,
    nextDue: st.nextDue,
    lastPaymentOn: st.lastPaymentOn,
    outstandingItemCount: st.outstandingItemCount,
    items: st.items.map((a) => ({
      id: a.item.id,
      paymentId: a.item.paymentId,
      installmentId: a.item.id.startsWith("payment:") ? null : a.item.id,
      installmentNumber: a.item.installmentNumber,
      installmentCount: a.item.installmentCount,
      planLabel: a.item.planLabel,
      programId: a.item.programId ?? null,
      courseId: a.item.courseId ?? null,
      chargeKind: a.item.chargeKind ?? "tuition",
      flexible: a.item.flexible === true,
      amountCents: a.item.amountCents,
      currency: a.item.currency,
      dueDate: a.item.dueDate,
      appliedCents: a.appliedCents,
      remainingCents: a.remainingCents,
      status: a.status,
      overdue: a.overdue,
    })),
  };
}

/** Non-voided and voided ledger rows dated (paid_on) within [from, to]; null if the ledger table is missing. */
export async function ledgerEntriesInRange(schoolId: string, from: string, to: string): Promise<LedgerRow[] | null> {
  const out: LedgerRow[] = [];
  const PAGE = 1000;
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await supabaseAdmin
      .from("tuition_ledger_entries")
      .select("*")
      .eq("school_id", schoolId)
      .gte("paid_on", from)
      .lte("paid_on", to)
      .order("paid_on", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) {
      if (isMissingRelation(error)) return null;
      throw new Error(error.message);
    }
    out.push(...((data ?? []) as LedgerRow[]));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

/**
 * Tuition revenue for the P&L (cash basis, by the date money was received):
 * payments minus refunds, voided rows excluded. `rows` carries signed amounts
 * so callers can bucket them by month. Null when the ledger isn't set up.
 */
export async function tuitionRevenueForRange(schoolId: string, from: string, to: string) {
  const entries = await ledgerEntriesInRange(schoolId, from, to);
  if (!entries) return null;
  const live = entries.filter((e) => !e.voided_at);
  const rows = live
    .filter((e) => e.kind === "payment" || e.kind === "refund")
    .map((e) => ({ amountCents: e.kind === "refund" ? -Math.abs(e.amount_cents) : e.amount_cents, date: e.paid_on, currency: normCurrency(e.currency) }));
  const grossCents = live.filter((e) => e.kind === "payment").reduce((s, e) => s + e.amount_cents, 0);
  const refundsCents = live.filter((e) => e.kind === "refund").reduce((s, e) => s + e.amount_cents, 0);
  const discountsCents = live
    .filter((e) => e.kind === "discount" || e.kind === "waiver" || (e.kind === "adjustment" && e.amount_cents > 0))
    .reduce((s, e) => s + e.amount_cents, 0);
  return { rows, grossCents, refundsCents, discountsCents, netCents: grossCents - refundsCents };
}
