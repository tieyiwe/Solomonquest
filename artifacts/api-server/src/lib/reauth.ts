import { supabaseAdmin, newAnonAuthClient } from "./supabase";
import { logger } from "./logger";

/**
 * Re-checks the signed-in person's password before a destructive action
 * (deleting a program, or a course with records in it).
 *
 * The password is checked with Supabase Auth (a sign-in on a throwaway anon
 * client; the session it creates is revoked straight away). It is never
 * stored or logged: request bodies are not logged (app.ts pino serializers)
 * and nothing here logs it.
 *
 * Wrong passwords are limited to MAX_FAILURES per WINDOW_MS per account
 * (per server instance; Supabase Auth adds its own per-IP limits). A correct
 * password clears the count.
 *
 * Accounts that sign in without a password (e.g. only through Google) have
 * no email identity; for them the caller asks for another confirmation
 * (typing the program's name) instead: "no_password".
 */

const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 5;
const failures = new Map<string, number[]>();

export type ReauthResult = "ok" | "incorrect" | "rate_limited" | "no_password" | "unavailable";

function recentFailures(userId: string, now = Date.now()): number[] {
  const list = (failures.get(userId) ?? []).filter((t) => now - t < WINDOW_MS);
  if (list.length) failures.set(userId, list);
  else failures.delete(userId);
  return list;
}

/** Seconds until another attempt is allowed (0 when allowed now). */
export function reauthRetryAfterSeconds(userId: string): number {
  const list = recentFailures(userId);
  if (list.length < MAX_FAILURES) return 0;
  return Math.max(1, Math.ceil((list[0] + WINDOW_MS - Date.now()) / 1000));
}

/** Test hook: the scenario runner resets this between scenarios. */
(globalThis as { __resetReauth?: () => void }).__resetReauth = () => failures.clear();

/** Whether this account can sign in with a password (has an email identity). */
export async function accountHasPassword(userId: string): Promise<{ email: string | null; hasPassword: boolean }> {
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId);
  if (error || !data?.user) return { email: null, hasPassword: true };
  const user = data.user as { email?: string | null; identities?: { provider?: string }[] | null };
  const identities = user.identities ?? null;
  // No identity list (older projects): assume a password, the normal case here.
  const hasPassword = !identities || identities.length === 0 || identities.some((i) => i.provider === "email");
  return { email: user.email ?? null, hasPassword };
}

export async function verifyCurrentPassword(userId: string, password: unknown): Promise<ReauthResult> {
  // Every attempt takes its slot BEFORE the (slow) password check and gives
  // it back only when the check didn't count. Counting after the check let
  // 20 guesses sent at once all pass the "fewer than 5 failures" test
  // first, so the limit didn't hold against parallel requests.
  const list = recentFailures(userId);
  if (list.length >= MAX_FAILURES) return "rate_limited";
  const slot = Date.now();
  list.push(slot);
  failures.set(userId, list);
  const release = () => {
    const now = recentFailures(userId);
    const i = now.indexOf(slot);
    if (i >= 0) now.splice(i, 1);
    if (now.length) failures.set(userId, now);
    else failures.delete(userId);
  };
  const { email, hasPassword } = await accountHasPassword(userId);
  if (!hasPassword) { release(); return "no_password"; }
  if (!email) { release(); return "unavailable"; }
  // Nothing typed isn't a guess: it doesn't use up one of the tries.
  if (typeof password !== "string" || password.length === 0) { release(); return "incorrect"; }
  if (password.length > 1024) return "incorrect";
  try {
    const client = newAnonAuthClient();
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error || !data?.session) {
      const status = (error as { status?: number } | null)?.status;
      // 400 = wrong email/password; anything else (GoTrue down, its own
      // rate limit) isn't the person's fault and doesn't count.
      if (status !== undefined && status !== 400) {
        logger.warn({ status }, "[reauth] password check unavailable");
        release();
        return "unavailable";
      }
      return "incorrect";
    }
    failures.delete(userId);
    // Don't leave an extra signed-in session behind.
    supabaseAdmin.auth.admin
      .signOut(data.session.access_token, "local")
      .catch(() => undefined);
    return "ok";
  } catch (err) {
    logger.warn({ err: (err as { message?: string })?.message ?? String(err) }, "[reauth] password check failed");
    release();
    return "unavailable";
  }
}
