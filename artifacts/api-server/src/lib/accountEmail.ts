import { appUrl } from "./appUrl";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { sendApplicationCodeEmail } from "./email";
import { claimNotificationEvent } from "./notifications";
import { isLocale, recipientLocale, t, type Locale } from "../i18n";
import {
  GUEST_CODE_MAX_ATTEMPTS,
  GUEST_CODE_MAX_FOREIGN_ATTEMPTS,
  GUEST_CODE_RESEND_SECONDS,
  GUEST_CODE_TTL_MINUTES,
  GUEST_CODES_PER_ADDRESS_PER_HOUR,
  codeSendLimit,
  dropDuplicateCode,
  hashCode,
  newCode,
  normalizeEmail,
  sameDigest,
  type CodeRefusal,
} from "./guestApplications";

/**
 * A signed-in account confirming its sign-in email with a 6-digit code
 * (school-request-email-codes.sql). The same codes, expiry, tries and
 * per-address-and-requester limits as applying without an account
 * (lib/guestApplications.ts), bound to the account: only it can use them.
 *
 * "Verified" means one thing everywhere: profiles.email_verified_at is set
 * for the account's CURRENT sign-in email (email_verified_address). Supabase's
 * own email_confirmed_at is not used: it is set without any email being sent
 * when the project auto-confirms sign-ups, so it proves nothing.
 *
 * Who must verify: anyone sending a school request (before it is accepted),
 * the requester of a pending request made before codes existed (before it can
 * be approved), the owners and admins of live schools, and someone a school
 * is being handed to (a banner until they do). Nobody is locked out, but
 * payout changes and ownership transfers wait for it (lib/emailGate.ts).
 */

export const ACCOUNT_CODE_PURPOSE = "account_email";

const APP_URL = appUrl();
/** The page where a signed-in person types a code they were emailed. */
export const VERIFY_EMAIL_PATH = "/verify-email";

export const ACCOUNT_CODE_SETUP_ERROR = {
  code: "setup_required",
  error: "Confirming email addresses isn't set up on this platform yet. Ask the platform administrator to run school-request-email-codes.sql.",
};

let setupKnown: { ok: boolean; at: number } | null = null;
/** Whether school-request-email-codes.sql has run. A "yes" sticks; a "no" is re-checked after a minute. */
export async function hasAccountEmailCodes(): Promise<boolean> {
  if (setupKnown && (setupKnown.ok || Date.now() - setupKnown.at < 60_000)) return setupKnown.ok;
  const [a, b, c] = await Promise.all([
    supabaseAdmin.from("application_email_codes").select("purpose, account_id").limit(0),
    supabaseAdmin.from("school_creation_requests").select("email_verified_at").limit(0),
    supabaseAdmin.from("profiles").select("email_verified_at, email_verified_address").limit(0),
  ]);
  const ok = !a.error && !b.error && !c.error;
  setupKnown = { ok, at: Date.now() };
  return ok;
}

/** The account's sign-in email (auth.users), lower-cased, or null. */
export async function signInEmailOf(userId: string): Promise<string | null> {
  const { data } = await supabaseAdmin.auth.admin.getUserById(userId);
  return normalizeEmail(data?.user?.email ?? null);
}

/** Verified for this address (the profile's verified address equals it). */
export function verifiedFor(profile: { email_verified_at?: string | null; email_verified_address?: string | null } | null | undefined, email: string | null | undefined): boolean {
  if (!profile?.email_verified_at || !email) return false;
  return String(profile.email_verified_address ?? "").trim().toLowerCase() === email.trim().toLowerCase();
}

/** Whether the account has confirmed its current sign-in email. */
export async function isAccountVerified(userId: string, email?: string | null): Promise<boolean> {
  const address = email ?? (await signInEmailOf(userId));
  const { data } = await supabaseAdmin.from("profiles").select("email_verified_at, email_verified_address").eq("id", userId).maybeSingle();
  return verifiedFor(data as Record<string, string | null> | null, address);
}

/** Owner or admin (by membership) of a live school: asked to confirm their email. */
export async function runsLiveSchool(userId: string): Promise<boolean> {
  const [{ data: owned }, { data: adminOf }] = await Promise.all([
    supabaseAdmin.from("schools").select("id").eq("owner_id", userId).eq("is_active", true).is("deleted_at", null).limit(1),
    supabaseAdmin.from("school_memberships").select("school_id").eq("user_id", userId).eq("role", "admin"),
  ]);
  if ((owned ?? []).length) return true;
  const ids = (adminOf ?? []).map((m) => m.school_id as string);
  if (!ids.length) return false;
  const { data: live } = await supabaseAdmin.from("schools").select("id").in("id", ids).eq("is_active", true).is("deleted_at", null).limit(1);
  return (live ?? []).length > 0;
}

/** A pending school request of theirs that still waits for the email. */
export async function hasUnverifiedPendingRequest(userId: string): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from("school_creation_requests")
    .select("id")
    .eq("requester_id", userId)
    .eq("status", "pending")
    .is("email_verified_at", null)
    .limit(1);
  return (data ?? []).length > 0;
}

/** Someone a school's owner wants to hand the school to: they must confirm their email to accept. */
export async function hasPendingOwnershipTransfer(userId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("school_ownership_transfers")
    .select("id")
    .eq("to_user_id", userId)
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString())
    .limit(1);
  if (error) return false; // ownership-transfer.sql not run yet
  return (data ?? []).length > 0;
}

export type SendResult = { ok: true; email: string; sent: boolean } | { ok: false; refusal: CodeRefusal & { body: Record<string, unknown> } };

/**
 * Emails a code for the account's sign-in email, under the usual limits.
 * `kind`: "school" for the Create your school form (names the school), or
 * "account" (a link to the page where the code is typed). `onceKey` claims
 * the send first (claim_notification_event): an automatic or bulk send goes
 * out once, however many requests arrive at once; `sent: false` when it was
 * already claimed.
 */
export async function sendAccountCode(
  userId: string,
  requester: string,
  opts: { kind: "school" | "account"; schoolName?: string | null; locale?: unknown; onceKey?: string; onceWindowSeconds?: number },
): Promise<SendResult> {
  if (!(await hasAccountEmailCodes())) return { ok: false, refusal: { status: 503, body: ACCOUNT_CODE_SETUP_ERROR } };
  const email = await signInEmailOf(userId);
  if (!email) return { ok: false, refusal: { status: 400, body: { code: "no_email", error: "Your account has no email address to confirm." } } };
  const limit = await codeSendLimit(email, requester);
  if (!limit.ok) return { ok: false, refusal: { ...limit.refusal, body: { ...limit.refusal.body, email } } };
  if (opts.onceKey && !(await claimNotificationEvent(opts.onceKey, opts.onceWindowSeconds))) return { ok: true, email, sent: false };
  const code = newCode();
  const { data: row, error } = await supabaseAdmin
    .from("application_email_codes")
    .insert({
      email,
      school_id: null,
      code_hash: hashCode(email, code),
      expires_at: new Date(Date.now() + GUEST_CODE_TTL_MINUTES * 60 * 1000).toISOString(),
      purpose: ACCOUNT_CODE_PURPOSE,
      account_id: userId,
      ...(limit.perRequester ? { requester_hash: requester } : {}),
    })
    .select("id")
    .single();
  if (error || !row) {
    logger.error({ err: error }, "[account-email] could not store a code");
    return { ok: false, refusal: { status: 500, body: { error: "Could not send a code right now. Try again in a moment." } } };
  }
  const twice = await dropDuplicateCode(row.id as string, email, requester, limit.perRequester);
  if (twice) return { ok: false, refusal: { ...twice, body: { ...twice.body, email } } };
  const locale: Locale = isLocale(opts.locale) ? opts.locale : await recipientLocale(userId);
  try {
    await sendApplicationCodeEmail({
      to: email,
      code,
      schoolName: opts.kind === "school" && opts.schoolName ? opts.schoolName : t(locale, "notifications.common.your_school"),
      expiresInMinutes: GUEST_CODE_TTL_MINUTES,
      locale,
      purpose: opts.kind,
      linkUrl: opts.kind === "account" ? `${APP_URL}${VERIFY_EMAIL_PATH}` : undefined,
    });
  } catch (err) {
    await supabaseAdmin.from("application_email_codes").delete().eq("id", row.id as string);
    logger.warn({ err: (err as Error)?.message }, "[account-email] code email not sent");
    return { ok: false, refusal: { status: 503, body: { code: "email_unavailable", error: "We couldn't send the email right now. Try again later." } } };
  }
  return { ok: true, email, sent: true };
}

export const RESEND_SECONDS = GUEST_CODE_RESEND_SECONDS;
export const CODE_TTL_MINUTES = GUEST_CODE_TTL_MINUTES;

/**
 * Checks a code for this account and claims it (once). The newest code this
 * requester asked for counts; someone checking from another network is
 * matched to the account's newest code with its own small budget of tries.
 */
export async function claimAccountCode(
  userId: string,
  email: string,
  code: string,
  requester: string,
): Promise<{ ok: true; codeId: string; verifiedAt: string } | { ok: false; status: number; body: Record<string, unknown> }> {
  if (!/^\d{6}$/.test(code)) return { ok: false, status: 400, body: { code: "email_code_required", error: "Enter the 6-digit code from the email." } };
  const { data: rows, error } = await supabaseAdmin
    .from("application_email_codes")
    .select("id, code_hash, attempts, foreign_attempts, requester_hash, expires_at, verified_at")
    .eq("email", email)
    .eq("purpose", ACCOUNT_CODE_PURPOSE)
    .eq("account_id", userId)
    .order("created_at", { ascending: false })
    .limit(GUEST_CODES_PER_ADDRESS_PER_HOUR + 1);
  if (error) return { ok: false, status: 500, body: { error: "Could not check the code right now. Try again in a moment." } };
  type Row = { id: string; code_hash: string; attempts: number; foreign_attempts: number | null; requester_hash: string | null; expires_at: string; verified_at: string | null };
  const list = (rows ?? []) as Row[];
  const own = list.find((x) => x.requester_hash === requester);
  const r = own ?? list[0];
  if (!r || r.verified_at) return { ok: false, status: 400, body: { code: "no_code", error: "Ask for a new code first." } };
  if (new Date(r.expires_at).getTime() <= Date.now()) return { ok: false, status: 400, body: { code: "code_expired", error: "This code has expired. Ask for a new one." } };
  const counter: "attempts" | "foreign_attempts" = r.requester_hash === requester ? "attempts" : "foreign_attempts";
  const maxTries = counter === "attempts" ? GUEST_CODE_MAX_ATTEMPTS : GUEST_CODE_MAX_FOREIGN_ATTEMPTS;
  const tries = Number(r[counter] ?? 0);
  const tooMany = { ok: false as const, status: 429, body: { code: "too_many_attempts", error: "Too many wrong codes. Ask for a new one." } };
  if (tries >= maxTries) return tooMany;
  if (!sameDigest(hashCode(email, code), r.code_hash)) {
    // Counted with a compare-and-set, so parallel guesses can't share one count.
    const { data: counted } = await supabaseAdmin
      .from("application_email_codes")
      .update({ [counter]: tries + 1 })
      .eq("id", r.id)
      .eq(counter, tries)
      .select(counter)
      .maybeSingle();
    if (!counted) return { ok: false, status: 409, body: { code: "try_again", error: "Please try again." } };
    const left = Math.max(0, maxTries - Number((counted as Record<string, unknown>)[counter]));
    if (left === 0) return tooMany;
    return { ok: false, status: 400, body: { code: "wrong_code", attemptsLeft: left, error: `That code isn't right. ${left} ${left === 1 ? "try" : "tries"} left.` } };
  }
  // Single use: only one request claims it, however many arrive at once.
  const now = new Date().toISOString();
  const { data: claimed } = await supabaseAdmin
    .from("application_email_codes")
    .update({ verified_at: now, consumed_at: now })
    .eq("id", r.id)
    .is("verified_at", null)
    .select("id")
    .maybeSingle();
  if (!claimed) return { ok: false, status: 409, body: { code: "code_used", error: "This code was already used. Ask for a new one." } };
  return { ok: true, codeId: r.id, verifiedAt: now };
}

/** Records the confirmed address on the account and on its pending school requests. False: not recorded (logged). */
export async function markAccountVerified(userId: string, email: string, at: string): Promise<boolean> {
  const { error } = await supabaseAdmin.from("profiles").update({ email_verified_at: at, email_verified_address: email }).eq("id", userId);
  if (error) {
    logger.error({ err: error }, "[account-email] could not record the confirmed email");
    return false;
  }
  const { error: requestError } = await supabaseAdmin
    .from("school_creation_requests")
    .update({ email_verified_at: at })
    .eq("requester_id", userId)
    .eq("status", "pending")
    .is("email_verified_at", null);
  if (requestError) logger.error({ err: requestError }, "[account-email] could not record the confirmed email on the school request");
  return !requestError;
}

/** What the code was for couldn't be written: it can be typed again. */
export async function releaseAccountCode(codeId: string): Promise<void> {
  await supabaseAdmin.from("application_email_codes").update({ verified_at: null, consumed_at: null }).eq("id", codeId);
}
