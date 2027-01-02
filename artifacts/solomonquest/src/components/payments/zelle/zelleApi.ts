/**
 * Zelle payments: shapes of routes/zelle.ts (camelCase over the wire) and
 * small helpers shared by the payer panel, the admin setup and the queue.
 *
 * Zelle has no merchant API: the platform never sees the money. Payers send
 * it from their bank app with a memo code and report it; the school confirms.
 */

export type ZellePurpose = "tuition" | "application_fee";
export type ZelleReportStatus = "pending" | "confirmed" | "rejected" | "cancelled";

export interface ZelleRecipient {
  recipientName: string | null;
  handle: string;
  handleDisplay: string;
  handleType: "email" | "phone" | null;
  instructions: string | null;
  qrUrl: string | null;
}

export interface ZelleReport {
  id: string;
  purpose: ZellePurpose;
  status: ZelleReportStatus;
  payerId: string;
  payerName: string | null;
  payerEmail?: string | null;
  payerIsStudent?: boolean;
  studentId: string;
  studentName: string | null;
  applicationId: string | null;
  amountCents: number;
  currency: string;
  memoCode: string;
  confirmationRef: string | null;
  note: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  reviewedByName: string | null;
  receivedAmountCents: number | null;
  receivedOn: string | null;
  ledgerEntryId: string | null;
  receiptPath: string | null;
  createdAt: string;
  mine?: boolean;
}

export interface PayInfo {
  purpose: ZellePurpose;
  studentId: string;
  applicationId: string | null;
  schoolName: string;
  paymentInstructions: string | null;
  onlinePayments: boolean;
  available: boolean;
  reason: "not_enabled" | "not_set_up" | "currency" | "nothing_owed" | "all_reported" | "program_closed" | null;
  zelle: ZelleRecipient | null;
  memoCode?: string | null;
  memoToken?: string | null;
  amounts?: {
    currency: string;
    feeCents: number | null;
    feeStatus: string | null;
    outstandingCents: number;
    nextCents: number | null;
    pendingCents: number;
    otherCurrencyOwed: boolean;
  };
  reports: ZelleReport[];
}

export interface ZelleSettingsView {
  enabled: boolean;
  recipientName: string;
  handle: string;
  handleDisplay: string;
  handleType: "email" | "phone" | null;
  instructions: string;
  qrUrl: string | null;
  updatedAt: string | null;
  setUp: boolean;
  schoolId?: string;
  schoolName?: string;
  pendingCount: number;
}

/** "250.00": what a bank app's amount field accepts. */
export function plainAmount(cents: number): string {
  return (cents / 100).toFixed(2);
}

export const QR_TYPES = ["image/png", "image/jpeg", "image/webp"];
export const LIMITS = { recipientName: 120, handle: 254, instructions: 500, confirmationRef: 64, note: 500, reason: 500 };

/** Same rule as the server (lib/zelleCore.ts): an email, or a US mobile number. */
export function looksLikeZelleHandle(raw: string): boolean {
  const s = raw.trim();
  if (!s) return false;
  if (s.includes("@")) return /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[A-Za-z]{2,}$/.test(s);
  if (!/^[+\d\s().-]+$/.test(s)) return false;
  let d = s.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  return d.length === 10 && !/^[01]/.test(d) && !/^[01]/.test(d.slice(3));
}

/**
 * The payment in progress (amount choice + memo code), kept while the payer
 * is away in their bank app: a reload or an app switch reopens the panel
 * where they left it. sessionStorage when available, else memory.
 */
export interface Draft {
  memoCode: string;
  memoToken: string;
  option: "next" | "full" | "custom";
  custom: string;
  open: boolean;
  savedAt: number;
}

const memory = new Map<string, string>();
const DRAFT_TTL_MS = 24 * 3600_000;

export function draftKey(purpose: ZellePurpose, studentId: string | null | undefined, applicationId: string | null | undefined): string {
  return `sq-zelle:${purpose}:${studentId ?? ""}:${applicationId ?? ""}`;
}

export function loadDraft(key: string): Draft | null {
  let raw: string | null = null;
  try {
    raw = window.sessionStorage.getItem(key);
  } catch {
    /* storage blocked */
  }
  raw = raw ?? memory.get(key) ?? null;
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Draft;
    if (!d || typeof d.memoCode !== "string" || typeof d.memoToken !== "string") return null;
    if (Date.now() - (d.savedAt ?? 0) > DRAFT_TTL_MS) return null;
    return d;
  } catch {
    return null;
  }
}

export function saveDraft(key: string, d: Omit<Draft, "savedAt">): void {
  const raw = JSON.stringify({ ...d, savedAt: Date.now() });
  memory.set(key, raw);
  try {
    window.sessionStorage.setItem(key, raw);
  } catch {
    /* memory only */
  }
}

export function clearDraft(key: string): void {
  memory.delete(key);
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/** Copy text; falls back to a hidden textarea where the async API isn't allowed. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
