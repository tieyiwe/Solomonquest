import type { Response } from "express";
import type { AuthenticatedRequest } from "../middlewares/auth";
import { reauthRetryAfterSeconds, verifyCurrentPassword } from "./reauth";

/**
 * The person's password before something is deleted (lib/reauth.ts), answering
 * the request itself when it isn't right. An account without a password (it
 * signs in with Google) types the title of what it deletes instead.
 * The same codes as deleting a course (routes/courses.ts).
 */
export async function confirmedWithPassword(req: AuthenticatedRequest, res: Response, title: string): Promise<boolean> {
  // Never log the body: it carries the password.
  const body = (req.body ?? {}) as { password?: unknown; confirmName?: unknown };
  const me = req.userId ?? "";
  const check = await verifyCurrentPassword(me, body.password);
  if (check === "ok") return true;
  if (check === "no_password") {
    const typed = typeof body.confirmName === "string" ? body.confirmName.trim().toLowerCase() : "";
    if (typed && typed === title.trim().toLowerCase()) return true;
    res.status(403).json({ code: "confirm_name_mismatch", error: "Type the title exactly to confirm." });
  } else if (check === "rate_limited") {
    res.setHeader("Retry-After", String(reauthRetryAfterSeconds(me)));
    res.status(429).json({ code: "too_many_attempts", error: "Too many wrong passwords. Wait 15 minutes and try again." });
  } else if (check === "unavailable") {
    res.status(503).json({ code: "password_check_unavailable", error: "Couldn't check your password right now. Try again in a minute." });
  } else {
    const missing = typeof body.password !== "string" || body.password.length === 0;
    res.status(missing ? 401 : 403).json({ code: missing ? "password_required" : "password_incorrect", error: missing ? "Enter your password to delete this." : "Password incorrect." });
  }
  return false;
}
