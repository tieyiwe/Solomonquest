import { Router, type IRouter } from "express";
import { appUrl } from "../lib/appUrl";
import { sendAlreadyRegisteredEmail } from "../lib/email";
import { findAccountByEmail, normalizeEmail, requesterKey } from "../lib/guestApplications";
import { logger } from "../lib/logger";
import { claimNotificationEvent, releaseEvents } from "../lib/notifications";
import { supabaseAdmin } from "../lib/supabase";
import { isLocale, recipientLocale } from "../i18n";

const router: IRouter = Router();

/**
 * Someone signed up with an address that has an account already. The sign-in
 * service sends nothing then, the page says "check your e-mail" as it does for
 * everyone, and nothing ever came. The page now tells us after EVERY sign-up
 * that waits for an e-mail, and the owner of an existing account is written to:
 * you already have one, sign in or choose a new password.
 *
 * Nobody learns whether an account exists: the answer is the same and leaves
 * before anything is looked up. Nobody's inbox is flooded: one an hour for an
 * address, and few from one place, counted in the database for all servers
 * (app.ts limits the requests themselves).
 *
 * Only an account whose address was confirmed. One still waiting for that (also
 * the one this very sign-up made) gets the service's own confirmation e-mail. A
 * suspended account is written to like any other: signing in says why it is
 * closed. A deleted one is a new address.
 */
const HOUR = 3600;
const PER_PLACE_AN_HOUR = 10;

// Without the count in the database (its SQL not run, no answer), this server's own.
const lately = new Map<string, number>();
function lateHere(key: string): boolean {
  const now = Date.now();
  if (now - (lately.get(key) ?? 0) < HOUR * 1000) return true;
  lately.delete(key);
  lately.set(key, now);
  if (lately.size > 5_000) lately.delete(lately.keys().next().value as string);
  return false;
}

async function freeFrom(place: string): Promise<boolean> {
  for (let slot = 1; slot <= PER_PLACE_AN_HOUR; slot++) {
    if (await claimNotificationEvent(`sign_up_notice_from:${place}:${slot}`, HOUR)) return true;
  }
  return false;
}

async function tell(email: string, ip: string | undefined, asked: unknown): Promise<void> {
  const account = await findAccountByEmail(email);
  if (!account) return;
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(account.id);
  if (error) throw new Error(error.message);
  const user = data.user;
  if (!user?.email_confirmed_at || user.email?.toLowerCase() !== email) return;
  // Neither the address nor the place is kept in the clear.
  const key = `sign_up_notice:${requesterKey(email)}`;
  if (lateHere(key) || !(await claimNotificationEvent(key, HOUR))) return;
  try {
    if (!(await freeFrom(requesterKey(ip)))) throw new Error("too many from one place");
    // Their own language; the page's is only the guess for someone who never chose one.
    const { data: mine } = await supabaseAdmin.from("profiles").select("locale").eq("id", account.id).maybeSingle();
    const locale = isLocale(mine?.locale) ? mine.locale : account.school_id || !isLocale(asked) ? await recipientLocale(account.id) : asked;
    await sendAlreadyRegisteredEmail({ to: email, loginUrl: `${appUrl()}/auth/login`, resetUrl: `${appUrl()}/auth/login?reset=1`, locale });
  } catch (err) {
    // It never left: the next one may.
    lately.delete(key);
    await releaseEvents([key]).catch(() => {});
    throw err;
  }
}

router.post("/auth/sign-up-notice", (req, res): void => {
  const body = (req.body ?? {}) as { email?: unknown; locale?: unknown };
  const email = normalizeEmail(body.email);
  if (!email) {
    res.status(400).json({ code: "invalid_email", error: "Enter a valid email address." });
    return;
  }
  res.json({ ok: true });
  tell(email, req.ip, body.locale).catch((err) => {
    logger.warn({ err: (err as Error).message.replace(/[^\s<>"']+@[^\s<>"']+/g, "<address>") }, "[sign-up-notice] not sent");
  });
});

export default router;
