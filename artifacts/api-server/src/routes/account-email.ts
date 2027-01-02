import { heldRolesTable } from "../lib/memberships";
import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { logger } from "../lib/logger";
import { must } from "../lib/must";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { requireSuperAdmin } from "../lib/platformPermissions";
import { logPlatformAction } from "../lib/auditLog";
import { requesterKey } from "../lib/guestApplications";
import {
  CODE_TTL_MINUTES,
  RESEND_SECONDS,
  claimAccountCode,
  hasAccountEmailCodes,
  hasPendingOwnershipTransfer,
  hasUnverifiedPendingRequest,
  isAccountVerified,
  markAccountVerified,
  releaseAccountCode,
  runsLiveSchool,
  sendAccountCode,
  signInEmailOf,
  verifiedFor,
  type SendResult,
} from "../lib/accountEmail";

/**
 * Confirming a signed-in account's email with a 6-digit code
 * (school-request-email-codes.sql, lib/accountEmail.ts):
 *
 *   GET  /me/email-verification            the banner / status: { email, verified, required }
 *   POST /me/email-verification/send-code  { auto?, locale? } a code to the sign-in email ("Resend")
 *   POST /me/email-verification/verify     { code }
 *   POST /super-admin/email-verification/send-owner-codes   super admin: one code to every
 *        unverified owner and admin of a live school
 *
 * Owners and admins of live schools, and the requester of a pending school
 * request made before codes existed, are asked to confirm (`required`).
 * Nobody is locked out: the banner and the email ask until they do.
 */

const router: IRouter = Router();

function refuse(res: Response, refusal: Extract<SendResult, { ok: false }>["refusal"]): void {
  if (refusal.retryAfter) res.setHeader("Retry-After", String(refusal.retryAfter));
  res.status(refusal.status).json(refusal.body);
}

/** Platform accounts never join a school, so they are never asked (and can't send themselves codes). */
function platformRefusal(req: AuthenticatedRequest, res: Response): boolean {
  if (req.userRole === "super_admin" || req.userRole === "platform_supervisor") {
    res.status(403).json({ code: "platform_account", error: "Platform accounts don't confirm their email here." });
    return true;
  }
  return false;
}

async function required(userId: string): Promise<boolean> {
  const [runs, pending, transfer] = await Promise.all([runsLiveSchool(userId), hasUnverifiedPendingRequest(userId), hasPendingOwnershipTransfer(userId)]);
  return runs || pending || transfer;
}

router.get("/me/email-verification", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  try {
    res.setHeader("Cache-Control", "no-store");
    if (!(await hasAccountEmailCodes())) {
      res.json({ available: false, email: null, verified: false, required: false });
      return;
    }
    const email = await signInEmailOf(req.userId!);
    const verified = email ? await isAccountVerified(req.userId!, email) : false;
    res.json({ available: true, email, verified, required: !verified && !!email && (await required(req.userId!)) });
  } catch (err) {
    logger.error({ err }, "[account-email] status failed");
    res.status(500).json({ error: "Could not check your email right now." });
  }
});

router.post("/me/email-verification/send-code", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (platformRefusal(req, res)) return;
  try {
    const body = (req.body ?? {}) as { auto?: unknown; locale?: unknown };
    const auto = body.auto === true;
    if (await isAccountVerified(req.userId!).catch(() => false)) {
      res.json({ sent: false, verified: true });
      return;
    }
    if (auto) {
      // The automatic code on sign-in: only for someone asked to confirm, and
      // once (claimed: twenty sign-ins at once send one email).
      if (!(await required(req.userId!))) {
        res.json({ sent: false, required: false });
        return;
      }
    }
    const sent = await sendAccountCode(req.userId!, requesterKey(req.ip), {
      kind: "account",
      locale: body.locale,
      ...(auto ? { onceKey: `account_email:auto:${req.userId}` } : {}),
    });
    if (!sent.ok) {
      // An automatic send that hits a limit isn't an error for the page.
      if (auto) {
        res.json({ sent: false, email: sent.refusal.body.email ?? null, code: sent.refusal.body.code ?? null });
        return;
      }
      refuse(res, sent.refusal);
      return;
    }
    res.json({ sent: sent.sent, email: sent.email, expiresInMinutes: CODE_TTL_MINUTES, resendAfterSeconds: RESEND_SECONDS });
  } catch (err) {
    logger.error({ err }, "[account-email] send failed");
    res.status(500).json({ error: "Could not send a code right now. Try again in a moment." });
  }
});

router.post("/me/email-verification/verify", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (platformRefusal(req, res)) return;
  try {
    const raw = (req.body as { code?: unknown } | undefined)?.code;
    const code = typeof raw === "string" ? raw.replace(/\s+/g, "") : "";
    if (!(await hasAccountEmailCodes())) {
      res.status(503).json({ error: "Confirming email addresses isn't set up on this platform yet." });
      return;
    }
    const email = await signInEmailOf(req.userId!);
    if (!email) {
      res.status(400).json({ code: "no_email", error: "Your account has no email address to confirm." });
      return;
    }
    const claim = await claimAccountCode(req.userId!, email, code, requesterKey(req.ip));
    if (!claim.ok) {
      res.status(claim.status).json(claim.body);
      return;
    }
    if (!(await markAccountVerified(req.userId!, email, claim.verifiedAt))) {
      await releaseAccountCode(claim.codeId);
      res.status(500).json({ error: "Could not check the code right now. Try again in a moment." });
      return;
    }
    res.json({ verified: true, email });
  } catch (err) {
    logger.error({ err }, "[account-email] verify failed");
    res.status(500).json({ error: "Could not check the code right now. Try again in a moment." });
  }
});

/** Owners and admins (by membership) of live schools, with their profile's verification. */
async function liveSchoolLeaders(): Promise<{ id: string; email: string | null; verified: boolean }[]> {
  const schools = must(await supabaseAdmin.from("schools").select("id, owner_id").eq("is_active", true).is("deleted_at", null));
  const schoolIds = (schools ?? []).map((s) => s.id as string);
  const ids = new Set((schools ?? []).map((s) => s.owner_id as string | null).filter(Boolean) as string[]);
  for (let i = 0; i < schoolIds.length; i += 200) {
    const admins = must(await supabaseAdmin.from(await heldRolesTable()).select("user_id").eq("role", "admin").in("school_id", schoolIds.slice(i, i + 200)));
    for (const a of admins ?? []) ids.add(a.user_id as string);
  }
  const all = Array.from(ids);
  const out: { id: string; email: string | null; verified: boolean }[] = [];
  for (let i = 0; i < all.length; i += 200) {
    const profiles = must(await supabaseAdmin
      .from("profiles")
      .select("id, email, role, email_verified_at, email_verified_address")
      .in("id", all.slice(i, i + 200)));
    for (const p of profiles ?? []) {
      if (p.role === "super_admin" || p.role === "platform_supervisor") continue;
      out.push({ id: p.id as string, email: (p.email as string | null) ?? null, verified: verifiedFor(p as Record<string, string | null>, p.email as string | null) });
    }
  }
  return out;
}

router.post("/super-admin/email-verification/send-owner-codes", requireAuth, requireSuperAdmin, async (req: AuthenticatedRequest, res): Promise<void> => {
  try {
    if (!(await hasAccountEmailCodes())) {
      res.status(503).json({ error: "Run school-request-email-codes.sql first." });
      return;
    }
    const leaders = await liveSchoolLeaders();
    const unverified = leaders.filter((l) => !l.verified);
    const requester = requesterKey(req.ip);
    let sent = 0;
    let skipped = 0;
    let failed = 0;
    for (const person of unverified) {
      // Once per person per hour: a double click (or two super admins) sends one.
      const r = await sendAccountCode(person.id, requester, { kind: "account", onceKey: `account_email:bulk:${person.id}`, onceWindowSeconds: 3600 });
      if (r.ok && r.sent) sent++;
      else if (r.ok || r.refusal.status === 429) skipped++;
      else failed++;
    }
    logPlatformAction({
      action: "platform.owner_email_codes_sent",
      performedBy: req.userId,
      targetType: "platform",
      targetId: "owners",
      metadata: { sent, skipped, failed, unverified: unverified.length, verified: leaders.length - unverified.length },
    });
    res.json({ sent, skipped, failed, unverified: unverified.length, alreadyVerified: leaders.length - unverified.length });
  } catch (err) {
    logger.error({ err }, "[account-email] bulk send failed");
    res.status(500).json({ error: "Could not send the codes right now." });
  }
});

export default router;
