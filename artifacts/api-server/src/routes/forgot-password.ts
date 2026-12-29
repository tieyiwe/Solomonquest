import { Router, type IRouter } from "express";
import { appUrl } from "../lib/appUrl";
import { schoolOfOrigin } from "../lib/customDomainOrigin";
import { mailServerAnswers, sendPasswordResetEmail } from "../lib/email";
import { normalizeEmail } from "../lib/guestApplications";
import { logger } from "../lib/logger";
import { lockResetToken, openResetToken, RESET_LINK_MINUTES } from "../lib/resetLinks";
import { supabaseAdmin } from "../lib/supabase";
import { otherSchoolsOf, schoolRoleOf } from "../lib/tenant";
import { isLocale, recipientLocale } from "../i18n";

const router: IRouter = Router();

/**
 * "Forgot password?" on the sign-in page. It used to be sent by the sign-in
 * service with mail settings of its own (kept in Supabase), so it could fail
 * while every other e-mail of ours arrived. Now it leaves like the others.
 *
 * The answer never tells whether an account exists: the mail server is tried
 * first, whoever asks, and the look-up and the sending come after the answer.
 */
const APART_MS = 60_000;
const HOUR_MS = 60 * 60_000;
const PER_HOUR = 5;
const MAX_KEPT = 5_000;
const sentTo = new Map<string, number[]>();

/** One link a minute and five an hour for an address, so nobody floods it (each new link also ends the last). */
function mayWriteTo(email: string): boolean {
  const now = Date.now();
  const recent = (sentTo.get(email) ?? []).filter((at) => now - at < HOUR_MS);
  if (recent.length >= PER_HOUR || (recent.length > 0 && now - recent[recent.length - 1] < APART_MS)) return false;
  sentTo.delete(email);
  sentTo.set(email, [...recent, now]);
  if (sentTo.size > MAX_KEPT) sentTo.delete(sentTo.keys().next().value as string);
  return true;
}

/** Where to go once the password is set: a page of ours, or nothing. */
function pageOfOurs(next: unknown): string | null {
  return typeof next === "string" && next.length <= 500 && /^\/(?![/\\])[^\s\\]*$/.test(next) ? next : null;
}

/**
 * The address the link opens on. It lets whoever holds it into the account,
 * and a school runs its own address: only for someone who belongs to that
 * school and to no other, never for platform staff. Anyone could ask for
 * anyone's link from there, and it came in our e-mail.
 */
async function siteFor(userId: string, origin: string): Promise<string> {
  const school = origin ? await schoolOfOrigin(origin) : null;
  if (!school || !(await schoolRoleOf(userId, school)) || (await otherSchoolsOf(userId, school)).length) return appUrl();
  return origin;
}

async function sendLink(email: string, origin: string, next: string | null, asked: unknown): Promise<void> {
  const { data, error } = await supabaseAdmin.auth.admin.generateLink({ type: "recovery", email });
  if (error) {
    // Nobody has this address: nothing to send, and nobody is told.
    if (error.status === 404 || error.code === "user_not_found") return;
    throw new Error(error.message);
  }
  const token = data.properties?.hashed_token;
  if (!token || !data.user) throw new Error("no link was made");
  const site = await siteFor(data.user.id, origin).catch(() => appUrl());
  // Never the service's own link: it lasts longer than ours (lib/resetLinks.ts).
  const link = `${site}/auth/reset-password?link=${lockResetToken(token)}${next ? `&next=${encodeURIComponent(next)}` : ""}`;
  const locale = isLocale(asked) ? asked : await recipientLocale(data.user.id);
  await sendPasswordResetEmail({ to: email, resetUrl: link, minutes: RESET_LINK_MINUTES, locale });
}

router.post("/auth/forgot-password", async (req, res): Promise<void> => {
  const body = (req.body ?? {}) as { email?: unknown; next?: unknown; locale?: unknown };
  const email = normalizeEmail(body.email);
  if (!email) {
    res.status(400).json({ code: "invalid_email", error: "Enter a valid email address." });
    return;
  }
  if (!(await mailServerAnswers())) {
    res.status(503).json({ code: "email_unavailable", error: "We can't send emails right now. Try again in a few minutes." });
    return;
  }
  res.json({ ok: true });
  if (!mayWriteTo(email)) return;
  // A school on its own address gets its people back there.
  sendLink(email, req.get("origin") ?? "", pageOfOurs(body.next), body.locale).catch((err) => {
    sentTo.delete(email); // it never left: they may ask again at once
    logger.error({ err: (err as Error).message.replace(/[^\s<>"']+@[^\s<>"']+/g, "<address>") }, "[forgot-password] the link was not sent");
  });
});

/** The page of the link asks for what is locked in it, within its ten minutes. */
router.post("/auth/reset-link", (req, res): void => {
  const token = openResetToken((req.body as { link?: unknown } | undefined)?.link);
  if (!token) {
    res.status(410).json({ code: "link_expired", error: "This link has expired. Ask for a new one." });
    return;
  }
  res.json({ token });
});

export default router;
