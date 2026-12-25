/**
 * The web app's address, for links in emails and for the pages Stripe sends
 * people back to. One place: every sender used to have its own fallback, and
 * most named an address that doesn't exist (or none, which makes a link
 * nobody can open).
 *
 * APP_URL (or FRONTEND_URL) when it is a real web address, else the live site.
 */
export const LIVE_SITE = "https://solomonquest.com";

/** Every address the live app itself answers on. People use the first; the
 *  second is the one Replit gives it. Saving works from both, also when
 *  ALLOWED_ORIGINS was never set or leaves one out. */
export const OWN_ORIGINS = [LIVE_SITE, "https://solomonquest.replit.app"];

export function appUrl(): string {
  for (const v of [process.env.APP_URL, process.env.FRONTEND_URL]) {
    const url = (v ?? "").trim().replace(/\/+$/, "");
    if (/^https?:\/\/[^\s/]+/i.test(url)) return url;
  }
  return LIVE_SITE;
}
