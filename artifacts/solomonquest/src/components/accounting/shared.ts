import { supabase } from "@/lib/supabase";
import type { StatementSponsorship } from "@/lib/giving";
import { getLocale, t } from "@/i18n";
import { formatDate, formatMoneyCents } from "@/i18n/format";

/**
 * Shared types + helpers for the tuition ledger screens (admin Accounting,
 * receipts, student/parent Tuition). Field names mirror the API's camelCase
 * mappers in api-server/src/lib/tuitionLedger.ts and tuitionBalances.ts.
 */

export async function apiFetch(path: string, options: RequestInit = {}) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
      ...(options.headers ?? {}),
    },
  });
}

export async function apiJson<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await apiFetch(path, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((body as { error?: string }).error || t("accounting.requestFailed", { status: res.status })) as Error & { status?: number; body?: unknown };
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body as T;
}

export function money(cents: number | null | undefined, currency?: string | null): string {
  if (getLocale() !== "en") return formatMoneyCents(cents, currency || "usd");
  const cur = (currency || "usd").toUpperCase();
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: cur }).format((cents ?? 0) / 100);
  } catch {
    return `${((cents ?? 0) / 100).toFixed(2)} ${cur}`;
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-01" (or an ISO timestamp) → "1 Dec 2026", without timezone shifts for plain dates. */
export function day(value: string | null | undefined): string {
  if (!value) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const en = getLocale() === "en";
  if (m) {
    if (!en) return formatDate(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  if (!en) return formatDate(d);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * "12.50" → 1250; null when not a valid non-negative amount. A decimal comma
 * is a decimal: the app itself shows "12,50 $US" in French, Portuguese and
 * Spanish, and "12,50" used to be read as 1,250.00. Thousands separators are
 * accepted only where they can't be mistaken ("1,250.50", "1.250,50",
 * "1 250,50"); "1,250" stays one thousand two hundred and fifty, and anything
 * else unclear ("1.250", "1,2,3") is refused rather than guessed.
 */
export function toCents(input: string): number | null {
  const s = input.trim().replace(/[\s\u00a0\u202f]/g, "");
  let plain: string;
  if (/^\d+(\.\d{0,2})?$/.test(s)) plain = s;
  else if (/^\d{1,3}(,\d{3})+(\.\d{0,2})?$/.test(s)) plain = s.replace(/,/g, "");
  else if (/^\d+,\d{1,2}$/.test(s)) plain = s.replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s)) plain = s.replace(/\./g, "").replace(",", ".");
  else return null;
  return Math.round(parseFloat(plain) * 100);
}

const METHOD_VALUES = ["cash", "bank_transfer", "cheque", "mobile_money", "card_in_person", "other"] as const;
/** Payment methods an admin can record, labelled in the current language. */
export function paymentMethods(): { value: string; label: string }[] {
  return METHOD_VALUES.map((value) => ({ value, label: t(`accounting.methods.${value}`) }));
}
const KNOWN_METHODS = new Set<string>([...METHOD_VALUES, "online", "zelle"]);
export function methodLabel(method: string): string {
  return KNOWN_METHODS.has(method) ? t(`accounting.methods.${method}`) : method;
}

export type BalanceStatus = "paid" | "partial" | "owing" | "overdue";

export function statusLabel(status: BalanceStatus): string {
  return t(`accounting.status.${status}`);
}
export const STATUS_STYLE: Record<BalanceStatus, string> = {
  paid: "bg-success/10 text-success border-success/30",
  partial: "bg-warning/10 text-warning border-warning/30",
  owing: "bg-muted text-foreground border-border",
  overdue: "bg-destructive/10 text-destructive border-destructive/30",
};

const KINDS = new Set(["payment", "discount", "waiver", "refund", "adjustment"]);
export function kindLabel(kind: string): string {
  return KINDS.has(kind) ? t(`accounting.kind.${kind}`) : kind;
}

export interface CurrencyTotals {
  currency: string;
  billedCents: number;
  paidCents: number;
  discountCents: number;
  refundCents: number;
  outstandingCents: number;
  creditCents: number;
  overdueCents: number;
}

export interface StatementItem {
  id: string;
  paymentId: string;
  installmentId: string | null;
  installmentNumber: number;
  installmentCount: number;
  planLabel: string;
  /** 'registration' = the one-time registration fee (newer servers). */
  chargeKind?: "tuition" | "registration";
  /** A flexible balance: pay any amount, any time, until it's paid (newer servers). */
  flexible?: boolean;
  amountCents: number;
  currency: string;
  dueDate: string | null;
  appliedCents: number;
  remainingCents: number;
  status: "paid" | "partial" | "pending";
  overdue: boolean;
}

export interface Statement {
  status: BalanceStatus;
  paymentStatus: "paid" | "partial" | "owing";
  isOverdue: boolean;
  primaryCurrency: string;
  totals: CurrencyTotals[];
  nextDue: { dueDate: string | null; amountCents: number; currency: string; itemId: string } | null;
  lastPaymentOn: string | null;
  outstandingItemCount: number;
  items: StatementItem[];
}

export interface LedgerEntry {
  id: string;
  studentId: string;
  paymentId: string | null;
  installmentId: string | null;
  amountCents: number;
  currency: string;
  kind: "payment" | "discount" | "waiver" | "refund" | "adjustment";
  method: string | null;
  reference: string | null;
  note: string | null;
  label: string | null;
  paidOn: string;
  receiptNumber: string | null;
  source: string;
  recordedByName: string | null;
  recordedAt: string;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
}

export interface ReminderHistory {
  id: string;
  sentAt: string;
  sentByName: string | null;
  channels: string[];
  emailStatus: string | null;
  parentsNotified: number;
  balanceCents: number;
  overdueCents: number;
  currency: string;
  customNote: string | null;
}

export interface StatementPayload {
  student?: { id: string; name: string; email?: string | null };
  statement: Statement;
  entries: LedgerEntry[];
  plans: { paymentId: string; label: string; currency: string; amountCents: number }[];
  reminders: ReminderHistory[];
  onlinePayments: boolean;
  paymentInstructions: string | null;
  schoolName: string;
  legacy: boolean;
  /** Sponsors who promised a share of the tuition (newer servers). */
  sponsorships?: StatementSponsorship[];
}

/** The charge's name in the reader's language (the server sends English fallbacks). */
export function planName(i: Pick<StatementItem, "planLabel"> & { chargeKind?: string }): string {
  if (i.chargeKind === "registration" || i.planLabel === "Registration fee") return t("accounting.registrationFee");
  if (!i.planLabel || i.planLabel === "Tuition") return t("accounting.tuitionCharge");
  return i.planLabel;
}

export function itemLabel(i: Pick<StatementItem, "planLabel" | "installmentNumber" | "installmentCount" | "chargeKind">): string {
  const plan = planName(i);
  return i.installmentCount > 1
    ? t("accounting.itemInstallment", { plan, n: i.installmentNumber, total: i.installmentCount })
    : plan;
}

export function entryTitle(e: LedgerEntry): string {
  if (e.kind === "payment" || e.kind === "refund") {
    return e.method ? t("accounting.entryWithMethod", { kind: kindLabel(e.kind), method: methodLabel(e.method) }) : kindLabel(e.kind);
  }
  return e.label || kindLabel(e.kind);
}

/** Signed effect on what's owed: negative lowers the balance. */
export function entryEffect(e: LedgerEntry): number {
  if (e.kind === "refund") return Math.abs(e.amountCents);
  if (e.kind === "adjustment") return -e.amountCents;
  return -Math.abs(e.amountCents);
}
