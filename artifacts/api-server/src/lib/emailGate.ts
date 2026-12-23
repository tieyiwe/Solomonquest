import type { Response } from "express";
import type { AuthenticatedRequest } from "../middlewares/auth";
import { hasAccountEmailCodes, isAccountVerified, VERIFY_EMAIL_PATH } from "./accountEmail";
import { recipientLocale, t } from "../i18n";
import { logger } from "./logger";

/**
 * Actions that hand someone the school's money or the school itself wait
 * until the person has confirmed their sign-in email with our 6-digit code
 * (profiles.email_verified_at for the CURRENT sign-in address,
 * lib/accountEmail.ts): changing the payout details (Stripe Connect,
 * Zelle) and transferring ownership (starting one, and accepting one as the
 * new owner). Everything else keeps working; the "Confirm your email" banner
 * and /verify-email take them through it.
 *
 * Verification belongs to the account, not to a school: an owner of two
 * schools who confirmed once is confirmed in both. Super admins are never
 * blocked (they don't confirm their email here at all).
 *
 * When school-request-email-codes.sql hasn't run there is no way to
 * confirm, so nobody can be asked to: the gate is open (as before).
 */
export const EMAIL_UNVERIFIED_CODE = "email_unverified";

export async function requireConfirmedEmail(req: AuthenticatedRequest, res: Response): Promise<boolean> {
  if ((req.userRole === "super_admin" && !req.viewSession) || req.assistSession) return true;
  const userId = req.userId;
  if (!userId) {
    res.status(401).json({ error: "Sign in first." });
    return false;
  }
  try {
    if (!(await hasAccountEmailCodes())) return true;
    if (await isAccountVerified(userId)) return true;
  } catch (err) {
    logger.error({ err: (err as Error)?.message }, "[email-gate] verification lookup failed");
    res.status(503).json({ code: "verification_unavailable", error: "Couldn't check your email confirmation right now. Try again in a minute." });
    return false;
  }
  const locale = await recipientLocale(userId).catch(() => "en" as const);
  res.status(403).json({
    code: EMAIL_UNVERIFIED_CODE,
    error: t(locale, "errors.email_unverified"),
    verifyPath: VERIFY_EMAIL_PATH,
  });
  return false;
}
