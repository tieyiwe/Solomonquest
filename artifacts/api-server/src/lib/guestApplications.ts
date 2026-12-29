import { appUrl } from "./appUrl";
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { likeExact } from "./like";
import { invalidateCachedProfile } from "./profileCache";

/**
 * Applying without an account (apply-first-join.sql).
 *
 * Someone without an account proves they own their email address with a
 * 6-digit code we email them (our own mailer: no Supabase auth user exists
 * until the school approves them). The code is stored only as an HMAC with a
 * server secret, expires, allows a few wrong tries, and a successful check
 * hands out a short-lived, single-use ticket that lets that email submit one
 * application to that school.
 *
 * The application then gets a private status link. Its token is derived from
 * the application id with the server secret (so later status emails can
 * carry the same link) and only its SHA-256 is stored, for the lookup.
 */

export const GUEST_CODE_TTL_MINUTES = 15;
export const GUEST_CODE_MAX_ATTEMPTS = 5;
export const GUEST_CODE_RESEND_SECONDS = 60;
/** Codes per hour for one address asked for from one network address (email-code-limits.sql). */
export const GUEST_CODES_PER_EMAIL_PER_HOUR = 5;
/** Codes per hour for one address from anywhere: stops floods without letting one stranger block it. */
export const GUEST_CODES_PER_ADDRESS_PER_HOUR = 15;
/** Wrong guesses at a code from someone other than who asked for it (their own budget, email-code-limits.sql). */
export const GUEST_CODE_MAX_FOREIGN_ATTEMPTS = 3;
export const GUEST_TICKET_TTL_MINUTES = 60;
export const GUEST_NAME_MAX = 100;

const APP_URL = appUrl();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A plausible email address, trimmed and lower-cased, or null. */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 254 || !EMAIL_RE.test(email)) return null;
  return email;
}

/** A first or last name: trimmed, single-spaced, 1-100 characters, no control characters. */
export function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const name = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!name || name.length > GUEST_NAME_MAX) return null;
  return name;
}

let secretCache: string | null = null;
function secret(): string {
  if (!secretCache) {
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SVC_KEY;
    secretCache =
      process.env.APPLICATION_CODE_SECRET ||
      (serviceKey ? `apply-first-join:${serviceKey}` : "") ||
      randomBytes(32).toString("hex");
  }
  return secretCache;
}

const hmacHex = (msg: string) => createHmac("sha256", secret()).update(msg).digest("hex");
export const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");

/**
 * Who asked for a code: an HMAC of their network address (never stored in
 * the clear). The limits are per address AND requester, so a stranger can't
 * use up someone else's codes or tries (email-code-limits.sql).
 */
export function requesterKey(ip: string | null | undefined): string {
  return hmacHex(`requester|${String(ip ?? "").trim().toLowerCase() || "unknown"}`);
}

let limitsKnown: { ok: boolean; at: number } | null = null;
/** Whether email-code-limits.sql has run. A "yes" sticks; a "no" is re-checked after a minute. */
export async function hasRequesterLimits(): Promise<boolean> {
  if (limitsKnown && (limitsKnown.ok || Date.now() - limitsKnown.at < 60_000)) return limitsKnown.ok;
  const { error } = await supabaseAdmin.from("application_email_codes").select("requester_hash, foreign_attempts").limit(0);
  limitsKnown = { ok: !error, at: Date.now() };
  return !error;
}

let schoolCodesKnown: { ok: boolean; at: number } | null = null;
/** Whether school-request-email-codes.sql has run. A "yes" sticks; a "no" is re-checked after a minute. */
export async function hasSchoolRequestCodes(): Promise<boolean> {
  if (schoolCodesKnown && (schoolCodesKnown.ok || Date.now() - schoolCodesKnown.at < 60_000)) return schoolCodesKnown.ok;
  const [a, b] = await Promise.all([
    supabaseAdmin.from("application_email_codes").select("purpose, account_id").limit(0),
    supabaseAdmin.from("school_creation_requests").select("email_verified_at").limit(0),
  ]);
  const ok = !a.error && !b.error;
  schoolCodesKnown = { ok, at: Date.now() };
  return ok;
}

/** A fresh 6-digit code ("000000"-"999999"). */
export function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** What is stored for a code: an HMAC bound to the email, never the code. */
export function hashCode(email: string, code: string): string {
  return hmacHex(`apply-code|${email}|${code}`);
}

/** Constant-time comparison of two hex digests. */
export function sameDigest(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/** The single-use ticket handed out once the code is verified. */
export function newTicket(): string {
  return randomBytes(32).toString("base64url");
}

/** The private status-link token for an application (43 characters). */
export function statusTokenFor(applicationId: string): string {
  return createHmac("sha256", secret()).update(`apply-status|${applicationId}`).digest("base64url");
}

/** A token as it may arrive: 32-128 URL-safe characters. */
export function isTokenShaped(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(value);
}

/** The status page for a guest application. The token sits in the URL fragment, so it never reaches a server log. */
export function statusUrlFor(applicationId: string): string {
  return `${APP_URL}/applications/status#${statusTokenFor(applicationId)}`;
}

/** The short reference shown to the applicant and the school (the first 8 characters of the application id). */
export function applicationReference(applicationId: string): string {
  return String(applicationId).slice(0, 8).toUpperCase();
}

/** apply-first-join.sql hasn't run: the table or a guest column is missing. */
export function guestSetupMissing(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (["42P01", "PGRST205", "42703", "PGRST204"].includes(err.code ?? "")) return true;
  return /application_email_codes|applicant_email|applicant_first_name|applicant_last_name|applicant_locale|email_verified_at|status_token_hash/.test(err.message ?? "") &&
    /does not exist|schema cache|Could not find/i.test(err.message ?? "");
}

export const GUEST_SETUP_ERROR = {
  code: "guest_applications_unavailable",
  error: "Applying without an account isn't set up on this platform yet. Sign in to apply, or ask the school for an invitation.",
};

export interface AccountMatch {
  id: string;
  role: string | null;
  school_id: string | null;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
}

/**
 * Whether two names are plainly two people: a mother applies for each of her
 * children with her own address, and the second child was put into the first
 * one's account without a word. Letter case, accents, the order and a middle
 * name don't matter; a missing name says nothing.
 */
export function namesDiffer(a: string | null | undefined, b: string | null | undefined): boolean {
  const words = (v: string | null | undefined) =>
    String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  const [short, long] = [words(a), words(b)].sort((x, y) => x.length - y.length);
  return short.length > 0 && !short.every((w) => long.includes(w));
}

export const ACCOUNT_OTHER_NAME = "This email address already has an account in another person's name. Approving puts this applicant's courses, grades and bills in that account. For a brother or sister, ask the family to apply with another email address.";

export const fullName = (p: { first_name?: unknown; last_name?: unknown } | null | undefined): string => [p?.first_name, p?.last_name].filter(Boolean).join(" ");

/** The account (profile) with this email address, compared case-insensitively, if any. */
export async function findAccountByEmail(email: string): Promise<AccountMatch | null> {
  const wanted = email.trim().toLowerCase();
  // "_" and "%" are LIKE wildcards: unescaped, twenty addresses that looked
  // like this one hid it. Candidates are still compared exactly below.
  const { data, error } = await supabaseAdmin
    .from("profiles")
    .select("id, role, school_id, email, first_name, last_name")
    .ilike("email", likeExact(wanted))
    .limit(20);
  if (error) throw new Error(error.message);
  const match = (data ?? []).find((p) => String(p.email ?? "").trim().toLowerCase() === wanted);
  return (match as AccountMatch | undefined) ?? null;
}

/**
 * An account found by its address is about to receive what the person who
 * PROVED that address was given (an admission, an enrolment, a sponsor's
 * access to a student). Anyone can sign up with someone else's address: the
 * account then waits unconfirmed, with a password only the stranger knows,
 * and would work for them the moment the real owner opens the set-up link.
 * So an account whose address was never confirmed loses its password here;
 * its owner chooses one through the set-up link (lib/admissionApproval.ts
 * accountLinkFor sends that link to every unconfirmed account). A confirmed
 * account is left alone. Throws when the account can't be checked or locked:
 * nothing is handed over then.
 */
export async function lockUnprovenAccount(accountId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(accountId);
  if (error) throw new Error(error.message || "The account could not be checked");
  const user = data?.user as { email_confirmed_at?: string | null } | null;
  if (!user || user.email_confirmed_at) return false;
  const { error: lockError } = await supabaseAdmin.auth.admin.updateUserById(accountId, { password: randomBytes(48).toString("base64url") });
  if (lockError) throw new Error(lockError.message || "The account could not be secured");
  logger.info({ accountId }, "[guest-applications] an unconfirmed account's password was reset before it was given an admission");
  return true;
}

/** The account with this proved address, made safe to hand something to (see lockUnprovenAccount). */
export async function accountForProvedEmail(email: string): Promise<AccountMatch | null> {
  const match = await findAccountByEmail(email);
  if (match) await lockUnprovenAccount(match.id);
  return match;
}

/**
 * The applicant's account: creates the Supabase auth user (unconfirmed, no
 * password: the congratulations email's set-up link confirms the email and
 * sets the password) with its profile, or returns the existing account when
 * that email already has one (another approval may have just created it).
 */
export async function ensureApplicantAccount(input: {
  email: string;
  firstName: string | null;
  lastName: string | null;
  locale: string | null;
}): Promise<{ id: string; created: boolean }> {
  const existing = await findAccountByEmail(input.email);
  if (existing) {
    await lockUnprovenAccount(existing.id);
    return { id: existing.id, created: false };
  }

  const firstName = input.firstName ?? "";
  const lastName = input.lastName ?? "";
  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email: input.email,
    email_confirm: false,
    user_metadata: { first_name: firstName, last_name: lastName, full_name: `${firstName} ${lastName}`.trim() },
  });
  let id = data?.user?.id ?? null;
  if (error || !id) {
    if (/already (been )?registered|already exists|email_exists/i.test(`${error?.message ?? ""} ${(error as { code?: string } | null)?.code ?? ""}`)) {
      // Created a moment ago by a concurrent approval: its profile follows the auth user.
      for (let i = 0; i < 5; i++) {
        const again = await findAccountByEmail(input.email);
        if (again) return { id: again.id, created: false };
        await new Promise((r) => setTimeout(r, 200 * (i + 1)));
      }
    }
    throw new Error(typeof error?.message === "string" && error.message ? error.message : "The account could not be created");
  }

  // The sign-up trigger makes the profile; make sure it is there and carries
  // the name and email the applicant gave (and their language, when i18n.sql has run).
  const { data: profile } = await supabaseAdmin.from("profiles").select("id, first_name, last_name, email").eq("id", id).maybeSingle();
  if (!profile) {
    const { error: insertError } = await supabaseAdmin.from("profiles").insert({ id, first_name: firstName, last_name: lastName, email: input.email });
    if (insertError) logger.warn({ err: insertError.message }, "[guest-applications] profile insert after createUser failed");
  } else {
    const patch: Record<string, unknown> = {};
    if (!profile.first_name && firstName) patch.first_name = firstName;
    if (!profile.last_name && lastName) patch.last_name = lastName;
    if (!profile.email) patch.email = input.email;
    if (Object.keys(patch).length) await supabaseAdmin.from("profiles").update(patch).eq("id", id);
  }
  if (input.locale) {
    const { error: localeError } = await supabaseAdmin.from("profiles").update({ locale: input.locale }).eq("id", id);
    if (localeError) logger.info({ err: localeError.message }, "[guest-applications] language not saved on the new profile (run i18n.sql?)");
  }
  invalidateCachedProfile(id);
  return { id, created: true };
}

/** Deletes a just-created account again (the approval it was made for was undone). */
export async function deleteNewAccount(id: string): Promise<void> {
  try {
    await supabaseAdmin.auth.admin.deleteUser(id);
  } catch (err) {
    logger.warn({ err }, "[guest-applications] could not remove an account made for an approval that was undone");
  }
}

/** Old codes are only kept for the hourly limit: drop the ones from before yesterday. */
export async function pruneOldCodes(): Promise<void> {
  const cutoff = new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString();
  const { error } = await supabaseAdmin.from("application_email_codes").delete().lt("created_at", cutoff);
  if (error && !guestSetupMissing(error)) logger.warn({ err: error.message }, "[guest-applications] could not prune old codes");
}

export interface CodeRefusal {
  status: number;
  body: Record<string, unknown>;
  /** Seconds, for a Retry-After header. */
  retryAfter?: number;
}

/**
 * Whether one more 6-digit code may be emailed to `email` for this requester
 * now (every kind of code counts: applying, enrolling, school requests).
 * Per address AND requester: one a minute, GUEST_CODES_PER_EMAIL_PER_HOUR an
 * hour; per address alone, GUEST_CODES_PER_ADDRESS_PER_HOUR. A stranger
 * asking for someone else's address uses up only their own share
 * (email-code-limits.sql; before it has run, per address only).
 */
export async function codeSendLimit(email: string, requester: string): Promise<{ ok: true; perRequester: boolean } | { ok: false; refusal: CodeRefusal }> {
  const perRequester = await hasRequesterLimits();
  const hourAgo = new Date(Date.now() - 3600 * 1000).toISOString();
  const { data: recentRows, error } = await supabaseAdmin
    .from("application_email_codes")
    .select(perRequester ? "id, created_at, requester_hash" : "id, created_at")
    .eq("email", email)
    .gte("created_at", hourAgo)
    .order("created_at", { ascending: false })
    .limit(GUEST_CODES_PER_ADDRESS_PER_HOUR + 1);
  if (error) {
    return {
      ok: false,
      refusal: guestSetupMissing(error)
        ? { status: 503, body: GUEST_SETUP_ERROR }
        : { status: 500, body: { error: "Could not send a code right now. Try again in a moment." } },
    };
  }
  const all = (recentRows ?? []) as unknown as { id: string; created_at: string; requester_hash?: string | null }[];
  const mine = perRequester ? all.filter((r) => r.requester_hash === requester) : all;
  const latest = mine[0]?.created_at ? new Date(mine[0].created_at).getTime() : 0;
  const waitSeconds = Math.ceil((latest + GUEST_CODE_RESEND_SECONDS * 1000 - Date.now()) / 1000);
  if (waitSeconds > 0) {
    return {
      ok: false,
      refusal: { status: 429, retryAfter: waitSeconds, body: { code: "code_cooldown", retryAfterSeconds: waitSeconds, error: `Please wait ${waitSeconds} seconds before asking for another code.` } },
    };
  }
  if (mine.length >= GUEST_CODES_PER_EMAIL_PER_HOUR || (perRequester && all.length >= GUEST_CODES_PER_ADDRESS_PER_HOUR)) {
    return { ok: false, refusal: { status: 429, retryAfter: 3600, body: { code: "too_many_codes", error: "Too many codes were sent to this address. Try again in an hour." } } };
  }
  return { ok: true, perRequester };
}

/**
 * codeSendLimit reads before the new code is stored, so requests sent at the
 * same moment all passed it, and a stranger's inbox got one email for each.
 * Called right after storing: of codes asked for together, the first goes
 * out; this one is dropped and refused when another came just before it.
 */
export async function dropDuplicateCode(id: string, email: string, requester: string, perRequester: boolean): Promise<CodeRefusal | null> {
  let q = supabaseAdmin
    .from("application_email_codes")
    .select("id, created_at")
    .eq("email", email)
    .gte("created_at", new Date(Date.now() - GUEST_CODE_RESEND_SECONDS * 1000).toISOString())
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(1);
  if (perRequester) q = q.eq("requester_hash", requester);
  const { data, error } = await q;
  if (error || !data?.length || data[0].id === id) return null;
  await supabaseAdmin.from("application_email_codes").delete().eq("id", id);
  return { status: 429, retryAfter: GUEST_CODE_RESEND_SECONDS, body: { code: "code_cooldown", retryAfterSeconds: GUEST_CODE_RESEND_SECONDS, error: `Please wait ${GUEST_CODE_RESEND_SECONDS} seconds before asking for another code.` } };
}
