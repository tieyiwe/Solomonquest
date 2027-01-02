/**
 * Pure Zelle helpers (no database), so they can be unit-tested directly.
 *
 * Zelle has no merchant API: the platform never sees the money. These
 * helpers only validate what the school publishes (recipient name, email or
 * US mobile number), make memo codes that payers put in the Zelle memo, and
 * check what a payer reports against what they actually owe.
 */
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

export const ZELLE_CURRENCY = "usd";
export const MEMO_PREFIX = "SQ-";
/** No 0/O, 1/I/L: easy to read aloud and to type into a bank app. */
export const MEMO_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const MEMO_LENGTH = 5;
export const LIMITS = {
  recipientName: 120,
  handle: 254,
  instructions: 500,
  confirmationRef: 64,
  note: 500,
  reviewNote: 500,
} as const;
/** A report for the same thing and amount within this window asks "report another?". */
export const DUPLICATE_WINDOW_HOURS = 24;
/** Reports one payer can create per hour. */
export const MAX_REPORTS_PER_HOUR = 10;
export const MIN_CUSTOM_CENTS = 100;

export type ReportPurpose = "tuition" | "application_fee";
export type ReportStatus = "pending" | "confirmed" | "rejected" | "cancelled";

export function generateMemoCode(rand: (max: number) => number = randomInt): string {
  let s = "";
  for (let i = 0; i < MEMO_LENGTH; i++) s += MEMO_ALPHABET[rand(MEMO_ALPHABET.length)];
  return MEMO_PREFIX + s;
}

export function isMemoCode(code: unknown): code is string {
  return typeof code === "string" && new RegExp(`^${MEMO_PREFIX}[${MEMO_ALPHABET}]{${MEMO_LENGTH}}$`).test(code);
}

/**
 * Memo codes are issued before the payer sends the money (it goes in the
 * Zelle memo) and the report is created afterwards. The token binds a code
 * to who it was issued for, so a payer can't submit someone else's code or
 * make one up.
 */
export function memoToken(secret: string, memo: string, scope: string): string {
  return createHmac("sha256", secret).update(`${memo}|${scope}`).digest("base64url").slice(0, 32);
}

export function checkMemoToken(secret: string, memo: string, scope: string, token: unknown): boolean {
  if (typeof token !== "string" || token.length !== 32) return false;
  const want = Buffer.from(memoToken(secret, memo, scope));
  const got = Buffer.from(token);
  return want.length === got.length && timingSafeEqual(want, got);
}

// ─── Recipient (what the school publishes) ──────────────────────────────────

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[A-Za-z]{2,}$/;

/**
 * An email address (lower-cased) or a US mobile number, normalised to
 * +1XXXXXXXXXX. Returns null when it's neither.
 */
export function normalizeZelleHandle(raw: unknown): { handle: string; type: "email" | "phone" } | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length > LIMITS.handle) return null;
  if (s.includes("@")) return EMAIL_RE.test(s) ? { handle: s.toLowerCase(), type: "email" } : null;
  if (!/^[+\d\s().-]+$/.test(s)) return null;
  let digits = s.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  if (digits.length !== 10) return null;
  // NANP: area code and exchange can't start with 0 or 1.
  if (/^[01]/.test(digits) || /^[01]/.test(digits.slice(3))) return null;
  return { handle: `+1${digits}`, type: "phone" };
}

/** "+15551234567" -> "(555) 123-4567"; emails unchanged. */
export function displayHandle(handle: string, type: string | null | undefined): string {
  if (type === "phone") {
    const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(handle);
    if (m) return `(${m[1]}) ${m[2]}-${m[3]}`;
  }
  return handle;
}

/** Strip control characters, collapse blank lines, trim and cap. */
export function cleanText(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  const s = v.replace(/\r\n/g, "\n").replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return s.length > max ? s.slice(0, max).trimEnd() : s;
}

export interface ZelleSettingsInput {
  enabled?: unknown;
  recipientName?: unknown;
  handle?: unknown;
  instructions?: unknown;
}

export interface ZelleSettingsClean {
  enabled: boolean;
  recipientName: string | null;
  handle: string | null;
  handleType: "email" | "phone" | null;
  instructions: string | null;
}

/** Validate an admin's Zelle settings. `field` names what's wrong for the form. */
export function validateZelleSettings(input: ZelleSettingsInput): { ok: true; value: ZelleSettingsClean } | { ok: false; error: string; field: string } {
  if (typeof input.enabled !== "boolean") return { ok: false, error: "enabled must be true or false", field: "enabled" };
  const name = cleanText(input.recipientName, 1000).replace(/\s+/g, " ");
  if (name.length > LIMITS.recipientName) return { ok: false, error: `Keep the recipient name under ${LIMITS.recipientName} characters.`, field: "recipientName" };
  const rawHandle = typeof input.handle === "string" ? input.handle.trim() : "";
  const norm = rawHandle ? normalizeZelleHandle(rawHandle) : null;
  if (rawHandle && !norm) return { ok: false, error: "Enter the email address or US mobile number registered with Zelle.", field: "handle" };
  const instructions = cleanText(input.instructions, 2000);
  if (instructions.length > LIMITS.instructions) return { ok: false, error: `Keep the note under ${LIMITS.instructions} characters.`, field: "instructions" };
  if (input.enabled) {
    if (!name) return { ok: false, error: "Enter the recipient name exactly as it appears in Zelle.", field: "recipientName" };
    if (!norm) return { ok: false, error: "Enter the email address or US mobile number registered with Zelle.", field: "handle" };
  }
  return {
    ok: true,
    value: { enabled: input.enabled, recipientName: name || null, handle: norm?.handle ?? null, handleType: norm?.type ?? null, instructions: instructions || null },
  };
}

// ─── What a payer may report ────────────────────────────────────────────────

export type AmountOption = "next" | "full" | "custom";

export interface TuitionAmountCheck {
  ok: boolean;
  error?: string;
  code?: string;
  amountCents?: number;
}

/**
 * Check a tuition amount against what's owed (in USD) minus what the payer's
 * side has already reported and is still waiting on.
 */
export function checkTuitionAmount(input: {
  option: unknown;
  amountCents: unknown;
  outstandingCents: number;
  nextDueCents: number | null;
  pendingCents: number;
}): TuitionAmountCheck {
  const { outstandingCents, pendingCents } = input;
  if (outstandingCents <= 0) return { ok: false, code: "nothing_owed", error: "Nothing is owed right now." };
  // What's left once the payments already reported (and not yet confirmed) arrive.
  const reportable = outstandingCents - pendingCents;
  if (reportable <= 0) {
    return { ok: false, code: "all_reported", error: "Everything owed has already been reported and is waiting for the school to confirm." };
  }
  const option = input.option === "next" || input.option === "full" ? input.option : "custom";
  let amount: number;
  if (option === "next") amount = Math.min(input.nextDueCents ?? reportable, reportable);
  else if (option === "full") amount = reportable;
  else {
    const raw = Number(input.amountCents);
    if (!Number.isInteger(raw) || raw <= 0) return { ok: false, code: "invalid_amount", error: "Enter the amount you sent." };
    amount = raw;
    const min = Math.min(MIN_CUSTOM_CENTS, reportable);
    if (amount < min) return { ok: false, code: "too_small", error: "Enter at least 1.00." };
  }
  if (amount > outstandingCents) return { ok: false, code: "over_balance", error: "That's more than the balance owed." };
  if (amount + pendingCents > outstandingCents) {
    return { ok: false, code: "over_balance_pending", error: "With the payments already waiting for the school to confirm, that's more than the balance owed." };
  }
  return { ok: true, amountCents: amount };
}

export interface PendingLite {
  id: string;
  purpose: string;
  student_id: string;
  application_id: string | null;
  amount_cents: number;
  created_at: string;
  status: string;
}

/** A pending report for the same thing (and, for tuition, the same amount) made recently. */
export function findDuplicate(
  reports: PendingLite[],
  want: { purpose: ReportPurpose; studentId: string; applicationId: string | null; amountCents: number },
  now: Date = new Date(),
  windowHours = DUPLICATE_WINDOW_HOURS
): PendingLite | null {
  const since = now.getTime() - windowHours * 3600_000;
  return (
    reports.find(
      (r) =>
        r.status === "pending" &&
        r.purpose === want.purpose &&
        r.student_id === want.studentId &&
        (want.purpose === "application_fee" ? r.application_id === want.applicationId : r.amount_cents === want.amountCents) &&
        new Date(r.created_at).getTime() >= since
    ) ?? null
  );
}

/** Ledger reference for a confirmed report: "Zelle SQ-7K2F9 / conf 12345". */
export function ledgerReference(memo: string, confirmationRef: string | null | undefined): string {
  const conf = (confirmationRef ?? "").trim();
  return (conf ? `${memo} / ${conf}` : memo).slice(0, 120);
}
