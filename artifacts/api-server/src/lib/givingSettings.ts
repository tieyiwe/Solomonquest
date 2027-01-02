import { supabaseAdmin } from "./supabase";
import { isSupportedCurrency } from "./admissions";

/**
 * Giving (sponsorship-donations.sql): a school may let people sponsor a
 * student's tuition and/or donate. Both are off until the school turns them
 * on, and stay hidden while the migration hasn't run.
 */

export const PERCENT_STEP = 5;
export const MIN_PERCENT = 5;
export const MAX_PERCENT = 100;
export const DEFAULT_MIN_PERCENT = 50;
export const MAX_SUGGESTED_AMOUNTS = 6;
export const MIN_DONATION_CENTS = 100;
export const MAX_DONATION_CENTS = 100_000_00;
export const MESSAGE_MAX = 1000;
export const DEFAULT_AMOUNTS = [2500, 5000, 10000, 25000];

export const GIVING_SETUP_ERROR = {
  code: "giving_unavailable",
  error: "Sponsorships and donations aren't set up on this platform yet.",
};

export interface GivingSettings {
  sponsorshipEnabled: boolean;
  minPercent: number;
  sponsorshipMessage: string | null;
  donationsEnabled: boolean;
  donationMessage: string | null;
  donationInstructions: string | null;
  amounts: number[];
  currency: string;
  /** Smallest share by program id, for the programs that set their own. */
  programMinimums: Map<string, number>;
  /** sponsorship-donations.sql hasn't run. */
  tableMissing: boolean;
}

export function givingTableMissing(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (["42P01", "PGRST205", "42703", "PGRST204"].includes(err.code ?? "")) return true;
  return /school_giving_settings|program_sponsor_minimums|application_sponsors|donations|sponsored/.test(err.message ?? "") && /does not exist|schema cache|Could not find/i.test(err.message ?? "");
}

/** A share a sponsor may promise or a school may set: 5 to 100, in steps of 5. */
export function validPercent(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= MIN_PERCENT && value <= MAX_PERCENT && value % PERCENT_STEP === 0;
}

const OFF: GivingSettings = {
  sponsorshipEnabled: false,
  minPercent: DEFAULT_MIN_PERCENT,
  sponsorshipMessage: null,
  donationsEnabled: false,
  donationMessage: null,
  donationInstructions: null,
  amounts: DEFAULT_AMOUNTS,
  currency: "usd",
  programMinimums: new Map(),
  tableMissing: false,
};

export async function loadGivingSettings(schoolId: string): Promise<GivingSettings> {
  const [{ data, error }, { data: own, error: ownError }] = await Promise.all([
    supabaseAdmin.from("school_giving_settings").select("*").eq("school_id", schoolId).maybeSingle(),
    supabaseAdmin.from("program_sponsor_minimums").select("program_id, min_percent").eq("school_id", schoolId),
  ]);
  const failed = error ?? ownError;
  if (failed) {
    if (givingTableMissing(failed)) return { ...OFF, programMinimums: new Map(), tableMissing: true };
    throw new Error(failed.message);
  }
  const programMinimums = new Map((own ?? []).map((r) => [r.program_id as string, Number(r.min_percent)]));
  if (!data) return { ...OFF, programMinimums };
  const amounts = Array.isArray(data.donation_amounts) ? (data.donation_amounts as unknown[]).map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  return {
    sponsorshipEnabled: data.sponsorship_enabled === true,
    minPercent: validPercent(data.sponsor_min_percent) ? data.sponsor_min_percent : DEFAULT_MIN_PERCENT,
    sponsorshipMessage: (data.sponsorship_message as string | null) ?? null,
    donationsEnabled: data.donations_enabled === true,
    donationMessage: (data.donation_message as string | null) ?? null,
    donationInstructions: (data.donation_instructions as string | null) ?? null,
    amounts,
    currency: String(data.donation_currency || "usd").toLowerCase(),
    programMinimums,
    tableMissing: false,
  };
}

/** The smallest share for this program: its own, else the school's. */
export function minPercentFor(s: GivingSettings, programId: string | null | undefined): number {
  return (programId ? s.programMinimums.get(programId) : undefined) ?? s.minPercent;
}

const text = (v: unknown): string | null | false => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.length > MESSAGE_MAX) return false;
  return v.trim() || null;
};

/** Checks the settings page's form. Every field is required, so a partial save can't switch something off by accident. */
export function parseGivingSettings(raw: unknown): { ok: true; row: Record<string, unknown>; programMinimums: { programId: string; minPercent: number }[] } | { ok: false; field: string; error: string } {
  const b = (raw ?? {}) as Record<string, unknown>;
  const bad = (field: string, error: string) => ({ ok: false as const, field, error });
  if (typeof b.sponsorshipEnabled !== "boolean") return bad("sponsorshipEnabled", "Say whether sponsorships are on");
  if (typeof b.donationsEnabled !== "boolean") return bad("donationsEnabled", "Say whether donations are on");
  if (!validPercent(b.minPercent)) return bad("minPercent", "Choose a share from 5% to 100%, in steps of 5");
  const sponsorshipMessage = text(b.sponsorshipMessage);
  if (sponsorshipMessage === false) return bad("sponsorshipMessage", `The message can have at most ${MESSAGE_MAX} characters`);
  const donationMessage = text(b.donationMessage);
  if (donationMessage === false) return bad("donationMessage", `The message can have at most ${MESSAGE_MAX} characters`);
  const donationInstructions = text(b.donationInstructions);
  if (donationInstructions === false) return bad("donationInstructions", `The instructions can have at most ${MESSAGE_MAX} characters`);
  if (!Array.isArray(b.amounts) || b.amounts.length > MAX_SUGGESTED_AMOUNTS || b.amounts.some((n) => typeof n !== "number" || !Number.isInteger(n) || n < MIN_DONATION_CENTS || n > MAX_DONATION_CENTS)) {
    return bad("amounts", `Give at most ${MAX_SUGGESTED_AMOUNTS} amounts, each from 1.00 to 100,000.00`);
  }
  if (!isSupportedCurrency(b.currency)) return bad("currency", "Unsupported currency");
  if (!Array.isArray(b.programMinimums) || b.programMinimums.length > 500) return bad("programMinimums", "programMinimums must be a list");
  const programMinimums: { programId: string; minPercent: number }[] = [];
  for (const p of b.programMinimums as Record<string, unknown>[]) {
    if (!p || typeof p.programId !== "string" || !validPercent(p.minPercent)) return bad("programMinimums", "Choose a share from 5% to 100%, in steps of 5");
    programMinimums.push({ programId: p.programId, minPercent: p.minPercent });
  }
  return {
    ok: true,
    row: {
      sponsorship_enabled: b.sponsorshipEnabled,
      sponsor_min_percent: b.minPercent,
      sponsorship_message: sponsorshipMessage,
      donations_enabled: b.donationsEnabled,
      donation_message: donationMessage,
      donation_instructions: donationInstructions,
      donation_amounts: Array.from(new Set(b.amounts as number[])).sort((x, y) => x - y),
      donation_currency: (b.currency as string).toLowerCase(),
    },
    programMinimums,
  };
}

/** A phone number someone can be called on: 7 to 15 digits, written any usual way. */
export function cleanPhone(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const phone = value.replace(/\s+/g, " ").trim();
  if (phone.length > 40 || !/^\+?[\d\s().\-/]+(\s?(x|ext\.?)\s?\d{1,6})?$/i.test(phone)) return null;
  const digits = phone.replace(/(x|ext\.?).*$/i, "").replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15 ? phone : null;
}
