import { randomBytes } from "node:crypto";
import { supabaseAdmin, supabaseUrl } from "./supabase";
import { memberIdsWithRole } from "./memberships";
import { logger } from "./logger";
import { deliver } from "./notifications";
import { formatMoneyL, t, type Locale } from "../i18n";
import { displayHandle, generateMemoCode, ledgerReference } from "./zelleCore";

/**
 * Database side of Zelle payments: the school's published recipient, memo
 * codes, and telling people what happened. The platform never touches the
 * money; see zelle-payments.sql for the flow.
 */

export interface ZelleSettings {
  enabled: boolean;
  recipientName: string | null;
  handle: string | null;
  handleType: "email" | "phone" | null;
  instructions: string | null;
  qrUrl: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export const EMPTY_ZELLE: ZelleSettings = {
  enabled: false, recipientName: null, handle: null, handleType: null, instructions: null, qrUrl: null, updatedAt: null, updatedBy: null,
};

export function isMissingRelation(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === "42P01" || err.code === "PGRST205" || err.code === "42703" || err.code === "PGRST204" || /does not exist|schema cache/i.test(err.message ?? "");
}

export class ZelleUnavailableError extends Error {
  constructor() {
    super("Zelle isn't set up on this platform yet. Run zelle-payments.sql in the Supabase SQL editor.");
  }
}

/** The school's Zelle settings; "off" when never set up (or the migration hasn't run). */
export async function loadZelleSettings(schoolId: string): Promise<ZelleSettings & { tableMissing?: boolean }> {
  const { data, error } = await supabaseAdmin.from("school_payment_methods").select("*").eq("school_id", schoolId).maybeSingle();
  if (error) {
    if (isMissingRelation(error)) return { ...EMPTY_ZELLE, tableMissing: true };
    throw new Error(error.message);
  }
  if (!data) return { ...EMPTY_ZELLE };
  const enabled = data.zelle_enabled === true && !!data.zelle_recipient_name && !!data.zelle_handle;
  return {
    enabled,
    recipientName: (data.zelle_recipient_name as string | null) ?? null,
    handle: (data.zelle_handle as string | null) ?? null,
    handleType: (data.zelle_handle_type as "email" | "phone" | null) ?? null,
    instructions: (data.zelle_instructions as string | null) ?? null,
    qrUrl: (data.zelle_qr_url as string | null) ?? null,
    updatedAt: (data.zelle_updated_at as string | null) ?? null,
    updatedBy: (data.zelle_updated_by as string | null) ?? null,
  };
}

/** What payers see. */
export function publicZelle(s: ZelleSettings) {
  if (!s.enabled || !s.handle) return null;
  return {
    recipientName: s.recipientName,
    handle: s.handle,
    handleDisplay: displayHandle(s.handle, s.handleType),
    handleType: s.handleType,
    instructions: s.instructions,
    qrUrl: s.qrUrl,
  };
}

/**
 * A QR image must be one this school's admins uploaded to the public
 * school-assets bucket: https, our Supabase storage host, under
 * school-logos/<schoolId>/zelle-qr-*.
 */
export function validQrUrl(raw: unknown, schoolId: string, base: string = supabaseUrl): string | null | false {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string" || raw.length > 1024) return false;
  let u: URL;
  let host: URL;
  try {
    u = new URL(raw);
    host = new URL(base);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.host !== host.host || u.username || u.password) return false;
  const prefix = `/storage/v1/object/public/school-assets/school-logos/${schoolId}/zelle-qr-`;
  if (!u.pathname.startsWith(prefix)) return false;
  if (!/^[A-Za-z0-9_-]+\.(png|jpe?g|webp)$/i.test(u.pathname.slice(prefix.length))) return false;
  if (u.hash) return false;
  if ([...u.searchParams.keys()].some((k) => k !== "v")) return false;
  return u.toString();
}

/**
 * Secret that binds an issued memo code to its payer (see memoToken).
 * ZELLE_MEMO_SECRET when set (recommended: its own random value, so rotating
 * the database key doesn't touch it), else derived from the service-role key
 * under either of the names lib/supabase.ts reads, so every autoscale
 * instance agrees. Only with neither is it random per process, and a code
 * issued by one instance would then fail on another.
 */
let memoSecretCache: string | null = null;
export function memoSecret(): string {
  if (!memoSecretCache) {
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SVC_KEY;
    memoSecretCache =
      process.env.ZELLE_MEMO_SECRET ||
      (serviceKey ? `zelle-memo:${serviceKey}` : "") ||
      randomBytes(32).toString("hex");
  }
  return memoSecretCache;
}

/** A memo code not yet used by any report in this school. */
export async function freshMemoCode(schoolId: string): Promise<string> {
  for (let i = 0; i < 8; i++) {
    const code = generateMemoCode();
    const { data, error } = await supabaseAdmin
      .from("manual_payment_reports")
      .select("id")
      .eq("school_id", schoolId)
      .eq("memo_code", code)
      .maybeSingle();
    if (error && isMissingRelation(error)) throw new ZelleUnavailableError();
    if (!data) return code;
  }
  throw new Error("Could not make a payment code. Try again.");
}

/** The school's admins, by membership (also those working in another of their schools right now). */
export async function schoolAdminIds(schoolId: string): Promise<string[]> {
  return memberIdsWithRole(schoolId, "admin").catch(() => []);
}

/**
 * In-app notification + email for each recipient, in their own language,
 * through the shared delivery (lib/notifications.ts): the notice names the
 * school and its link opens in it (`?school=`), like every other notice.
 * These used to be inserted here directly, without the school, so a payer
 * or admin who belongs to several schools landed in whichever one they were
 * working in. Payment notices are transactional: they go out whatever the
 * person's notification preferences. User-entered text in `params` is plain
 * text: the e-mail template escapes everything it puts in.
 */
export async function notifyPeople(opts: {
  userIds: string[];
  /** The school the payment is to. */
  schoolId: string;
  type: string;
  titleKey: string;
  bodyKey: string;
  params: (locale: Locale) => Record<string, string | number | null | undefined>;
  link: string;
  metadata?: Record<string, unknown>;
  /** Who it names or is about: who paid, for which student. */
  about?: readonly (string | null | undefined)[];
}): Promise<void> {
  const ids = Array.from(new Set(opts.userIds.filter(Boolean)));
  if (!ids.length) return;
  try {
    await deliver({
      recipients: ids.map((userId) => ({ userId })),
      type: opts.type,
      category: "tuition",
      title: (locale) => t(locale, opts.titleKey, opts.params(locale)),
      body: (locale) => t(locale, opts.bodyKey, opts.params(locale)),
      link: opts.link,
      schoolId: opts.schoolId,
      metadata: opts.metadata ?? {},
      about: opts.about,
      transactional: true,
    });
  } catch (err) {
    logger.error({ err }, "zelle: notify failed");
  }
}

export function moneyFor(locale: Locale, cents: number, currency: string): string {
  return formatMoneyL(cents, currency, locale);
}

/**
 * A report is claimed as "confirmed" a moment before its payment is written:
 * to the ledger, or for an application fee, on the application. A server that
 * stopped in between left a report that said confirmed with no money in the
 * books (the payer was never told, the balance never moved, the application
 * still waited for its fee), and nobody could see it. The scheduled jobs look
 * for these: the entry is found by its reference and linked, or, when there is
 * none, the report goes back to waiting and the school's admins are told.
 * Ten minutes are left for a confirmation that is simply still running; every
 * write is a compare-and-set, so two runs at once do it once.
 */
export async function repairConfirmedWithoutEntry(): Promise<number> {
  const before = new Date(Date.now() - 10 * 60_000).toISOString();
  const COLS = "id, school_id, student_id, purpose, memo_code, confirmation_ref, amount_cents, currency";
  const [tuition, fees] = await Promise.all([
    supabaseAdmin.from("manual_payment_reports").select(COLS).eq("status", "confirmed").eq("purpose", "tuition").is("ledger_entry_id", null).lt("reviewed_at", before).limit(50),
    supabaseAdmin.from("manual_payment_reports").select(`${COLS}, student_applications!inner(fee_status)`).eq("status", "confirmed").eq("purpose", "application_fee").eq("student_applications.fee_status", "awaiting_payment").is("ledger_entry_id", null).lt("reviewed_at", before).limit(50),
  ]);
  let repaired = 0;
  for (const r of [...(tuition.data ?? []), ...(fees.data ?? [])] as Record<string, unknown>[]) {
    const { data: found, error: findError } = r.purpose !== "tuition" ? { data: [], error: null } : await supabaseAdmin
      .from("tuition_ledger_entries")
      .select("id")
      .eq("school_id", r.school_id as string)
      .eq("student_id", r.student_id as string)
      .eq("kind", "payment")
      .eq("method", "zelle")
      .eq("reference", ledgerReference(r.memo_code as string, (r.confirmation_ref as string | null) ?? null))
      // One voided by an earlier "undo" is not this confirmation's payment.
      .is("voided_at", null)
      .limit(2);
    if (findError) continue;
    if ((found ?? []).length === 1) {
      const { data: linked } = await supabaseAdmin.from("manual_payment_reports").update({ ledger_entry_id: found![0].id }).eq("id", r.id as string).eq("status", "confirmed").is("ledger_entry_id", null).select("id").maybeSingle();
      if (linked) repaired++;
    } else if ((found ?? []).length === 0) {
      const { data: back } = await supabaseAdmin
        .from("manual_payment_reports")
        .update({ status: "pending", reviewed_by: null, reviewed_at: null, review_note: null, received_amount_cents: null, received_on: null, updated_at: new Date().toISOString() })
        .eq("id", r.id as string)
        .eq("status", "confirmed")
        .is("ledger_entry_id", null)
        .select("id")
        .maybeSingle();
      if (!back) continue;
      repaired++;
      logger.warn({ reportId: r.id }, "[zelle] a confirmed report had no payment in the ledger: back to waiting");
      void notifyPeople({
        schoolId: r.school_id as string,
        userIds: await schoolAdminIds(r.school_id as string),
        type: "zelle_payment_reported",
        titleKey: "zelle.confirm_again.title",
        bodyKey: "zelle.confirm_again.body",
        params: (locale) => ({ amount: moneyFor(locale, r.amount_cents as number, r.currency as string), memo: r.memo_code as string }),
        link: "/dashboard/admin/accounting?tab=zelle",
        about: [r.student_id as string],
        metadata: { reportId: r.id },
      });
    }
  }
  return repaired;
}
