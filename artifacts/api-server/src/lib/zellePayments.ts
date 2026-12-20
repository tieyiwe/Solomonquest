import { randomBytes } from "node:crypto";
import { supabaseAdmin, supabaseUrl } from "./supabase";
import { logger } from "./logger";
import { schoolMemberIds } from "./notifications";
import { isSmtpConfigured, sendGenericNotificationEmail } from "./email";
import { formatMoneyL, recipientLocales, t, type Locale } from "../i18n";
import { displayHandle, generateMemoCode } from "./zelleCore";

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

export async function schoolAdminIds(schoolId: string): Promise<string[]> {
  // By membership: an admin working in another of their schools right now
  // is still this school's admin (profiles.school_id/role alone missed them).
  return schoolMemberIds(schoolId, ["admin"]).catch(() => [] as string[]);
}

const APP_URL = (process.env.APP_URL ?? process.env.FRONTEND_URL ?? "https://app.solomonquest.com").replace(/\/+$/, "");

/**
 * In-app notification + email for each recipient, in their own language.
 * Payment notices are transactional: they go out whatever the person's
 * notification preferences. User-entered text in `params` is plain text:
 * sendGenericNotificationEmail escapes everything it puts in the email.
 */
export async function notifyPeople(opts: {
  userIds: string[];
  type: string;
  titleKey: string;
  bodyKey: string;
  params: (locale: Locale) => Record<string, string | number | null | undefined>;
  link: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const ids = Array.from(new Set(opts.userIds.filter(Boolean)));
  if (!ids.length) return;
  try {
    const [locales, { data: profiles }] = await Promise.all([
      recipientLocales(ids),
      supabaseAdmin.from("profiles").select("id, first_name, last_name, email").in("id", ids),
    ]);
    const rows = ids.map((id) => {
      const locale = locales.get(id) ?? "en";
      const p = opts.params(locale);
      return {
        user_id: id,
        type: opts.type,
        title: t(locale, opts.titleKey, p),
        body: t(locale, opts.bodyKey, p),
        link: opts.link,
        metadata: opts.metadata ?? {},
        is_read: false,
      };
    });
    const { error } = await supabaseAdmin.from("notifications").insert(rows);
    if (error) logger.error({ err: error }, "zelle: notification insert failed");
    if (!isSmtpConfigured()) return;
    await Promise.all(
      (profiles ?? []).map(async (pr) => {
        if (!pr.email) return;
        const row = rows.find((r) => r.user_id === pr.id);
        if (!row) return;
        try {
          await sendGenericNotificationEmail({
            to: pr.email as string,
            recipientName: [pr.first_name, pr.last_name].filter(Boolean).join(" "),
            title: row.title,
            body: row.body,
            link: opts.link,
            appUrl: APP_URL,
            locale: locales.get(pr.id as string) ?? "en",
          });
        } catch (err) {
          logger.error({ err }, "zelle: notification email failed");
        }
      })
    );
  } catch (err) {
    logger.error({ err }, "zelle: notify failed");
  }
}

export function moneyFor(locale: Locale, cents: number, currency: string): string {
  return formatMoneyL(cents, currency, locale);
}
