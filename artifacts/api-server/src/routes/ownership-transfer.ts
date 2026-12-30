import { randomUUID } from "node:crypto";
import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { logger } from "../lib/logger";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { isViewOnly } from "../lib/viewSession";
import { logPlatformAction } from "../lib/auditLog";
import { deliver, schoolMemberIds } from "../lib/notifications";
import { invalidateCachedProfile } from "../lib/profileCache";
import { reauthRetryAfterSeconds, verifyCurrentPassword } from "../lib/reauth";
import { schoolRoleOf, schoolRolesOf, tenantLookupFailed } from "../lib/tenant";
import { isAccountVerified, verifiedFor } from "../lib/accountEmail";
import { requireConfirmedEmail } from "../lib/emailGate";
import { msg } from "../i18n";
import {
  TRANSFER_KEY_MISSING,
  TransferKeyMissing,
  checkCode,
  codeInfo,
  currentOrNewCode,
  markRevealed,
  regenerateCode,
  transferKey,
} from "../lib/transferCode";

/**
 * Handing a school to a new owner (ownership-transfer.sql, lib/transferCode.ts).
 *
 *   GET  /schools/:id/ownership-transfer             the owner's card: code status, pending transfer, who can take over
 *   POST /schools/:id/transfer-code/reveal           { password } -> the code, shown for 60 seconds
 *   POST /schools/:id/transfer-code/regenerate       { password } -> a new code; the old one stops working
 *   POST /schools/:id/ownership-transfer             { newOwnerId, password } -> a pending transfer (72 hours)
 *   POST /schools/:id/ownership-transfer/cancel      the owner (or a super admin) cancels the pending one
 *   POST /schools/:id/ownership-transfer/override    super admin: { newOwnerId, password, reason } support transfer
 *   GET  /ownership-transfers/:id                    the future owner's page
 *   POST /ownership-transfers/:id/accept             { password, code } -> they own the school
 *
 * Who: the school's OWNER (schools.owner_id, while working in that school)
 * and platform super admins. Nobody else, not the school's other admins, not
 * a supervisor, not a "View school (read only)" tab: 403 on every route.
 * The future owner reaches only their own transfer.
 *
 * Starting and accepting need a confirmed email (lib/emailGate.ts) and the
 * person's own password; accepting also needs the school's transfer code,
 * which the owner hands over in person. Five wrong codes cancel the
 * transfer and tell the owner. Every reveal, new code, start, cancel and
 * completion writes an audit row; reveals and new codes e-mail the owner.
 *
 * A super admin's transfer (support, when the owner can't be reached) is an
 * audited override: their password and a written reason, the new owner
 * still an admin or teacher of the school with a confirmed email; both
 * people are e-mailed and the code is replaced.
 */

const router: IRouter = Router();

export const TRANSFER_TTL_HOURS = 72;
export const MAX_WRONG_CODES = 5;
export const REVEAL_SECONDS = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Access = { as: "owner" | "super_admin"; school: SchoolRow };
interface SchoolRow { id: string; name: string; owner_id: string | null; deleted_at: string | null }

function param(req: AuthenticatedRequest, name: string): string {
  const v = req.params[name];
  return String(Array.isArray(v) ? v[0] : v ?? "");
}

function viewOnlyRefusal(req: AuthenticatedRequest, res: Response): boolean {
  if (!isViewOnly(req)) return false;
  res.status(403).json({ code: "view_only", error: "This tab is a read-only view of the school." });
  return true;
}

async function loadSchool(id: string): Promise<SchoolRow | null> {
  if (!UUID.test(id)) return null;
  const { data } = await supabaseAdmin.from("schools").select("id, name, owner_id, deleted_at").eq("id", id).maybeSingle();
  return (data as SchoolRow | null) ?? null;
}

/**
 * The school's owner, working in it, or a super admin. Answers the request
 * (403/404) and returns null otherwise. Every other role gets the same 403,
 * whether or not the school exists.
 */
async function ownerAccess(req: AuthenticatedRequest, res: Response, opts: { superAdmin?: boolean } = {}): Promise<Access | null> {
  if (viewOnlyRefusal(req, res)) return null;
  const allowSuper = opts.superAdmin !== false;
  const isSuper = req.userRole === "super_admin";
  const school = await loadSchool(param(req, "id"));
  const deny = () => res.status(403).json({ code: "owner_only", error: "Only the school's owner can do this." });
  if (isSuper && allowSuper) {
    if (!school || school.deleted_at) {
      res.status(404).json({ error: "School not found" });
      return null;
    }
    return { as: "super_admin", school };
  }
  if (!school || school.deleted_at || !req.userId || school.owner_id !== req.userId || req.schoolId !== school.id || req.userRole !== "admin") {
    deny();
    return null;
  }
  return { as: "owner", school };
}

function keyRefusal(res: Response): boolean {
  if (transferKey()) return false;
  res.status(503).json(TRANSFER_KEY_MISSING);
  return true;
}

/** The password re-check, answered here when it fails. */
async function passwordOk(req: AuthenticatedRequest, res: Response, password: unknown): Promise<boolean> {
  // An empty box isn't a guess: it doesn't use up one of the five tries.
  if (typeof password !== "string" || password.length === 0) {
    res.status(401).json({ code: "password_required", error: "Enter your password." });
    return false;
  }
  const check = await verifyCurrentPassword(req.userId ?? "", password);
  if (check === "ok") return true;
  if (check === "rate_limited") {
    res.setHeader("Retry-After", String(reauthRetryAfterSeconds(req.userId ?? "")));
    res.status(429).json({ code: "too_many_attempts", error: "Too many wrong passwords. Wait 15 minutes and try again." });
  } else if (check === "unavailable") {
    res.status(503).json({ code: "password_check_unavailable", error: "Couldn't check your password right now. Try again in a minute." });
  } else if (check === "no_password") {
    res.status(403).json({ code: "password_needed", error: "Your account signs in without a password. Set a password in your profile first." });
  } else {
    const missing = typeof password !== "string" || password.length === 0;
    res.status(missing ? 401 : 403).json({
      code: missing ? "password_required" : "password_incorrect",
      error: missing ? "Enter your password." : "Password incorrect.",
    });
  }
  return false;
}

async function nameOf(userId: string | null | undefined): Promise<string> {
  if (!userId) return "";
  const { data } = await supabaseAdmin.from("profiles").select("first_name, last_name, email").eq("id", userId).maybeSingle();
  const p = data as { first_name?: string | null; last_name?: string | null; email?: string | null } | null;
  return [p?.first_name, p?.last_name].filter(Boolean).join(" ") || p?.email || "";
}

interface TransferRow {
  id: string;
  school_id: string;
  from_user_id: string | null;
  to_user_id: string;
  started_by: string | null;
  status: "pending" | "accepted" | "cancelled" | "expired";
  cancel_reason: string | null;
  wrong_attempts: number;
  expires_at: string;
  created_at: string;
  decided_at: string | null;
}

const TRANSFER_COLUMNS = "id, school_id, from_user_id, to_user_id, started_by, status, cancel_reason, wrong_attempts, expires_at, created_at, decided_at";

/** Pending transfers past their 72 hours become expired (so a new one can start). */
async function expireStale(schoolId: string): Promise<void> {
  await supabaseAdmin
    .from("school_ownership_transfers")
    .update({ status: "expired", decided_at: new Date().toISOString() })
    .eq("school_id", schoolId)
    .eq("status", "pending")
    .lte("expires_at", new Date().toISOString());
}

async function pendingOf(schoolId: string): Promise<TransferRow | null> {
  await expireStale(schoolId);
  const { data } = await supabaseAdmin
    .from("school_ownership_transfers")
    .select(TRANSFER_COLUMNS)
    .eq("school_id", schoolId)
    .eq("status", "pending")
    .maybeSingle();
  return (data as TransferRow | null) ?? null;
}

function effectiveStatus(t: TransferRow): TransferRow["status"] {
  return t.status === "pending" && new Date(t.expires_at).getTime() <= Date.now() ? "expired" : t.status;
}

async function transferView(t: TransferRow) {
  return {
    id: t.id,
    schoolId: t.school_id,
    status: effectiveStatus(t),
    cancelReason: t.cancel_reason,
    toUserId: t.to_user_id,
    toName: await nameOf(t.to_user_id),
    fromUserId: t.from_user_id,
    fromName: await nameOf(t.from_user_id),
    expiresAt: t.expires_at,
    createdAt: t.created_at,
    attemptsLeft: Math.max(0, MAX_WRONG_CODES - t.wrong_attempts),
  };
}

/** Admins and teachers of the school (by membership), not the owner: who may be offered the school. */
async function candidates(schoolId: string, ownerId: string | null) {
  const ids = (await schoolMemberIds(schoolId, ["admin", "teacher"])).filter((id) => id !== ownerId);
  if (!ids.length) return [];
  const roles = await schoolRolesOf(ids, schoolId);
  const { data } = await supabaseAdmin
    .from("profiles")
    .select("id, first_name, last_name, email, role, is_suspended, email_verified_at, email_verified_address")
    .in("id", ids);
  return ((data ?? []) as Record<string, unknown>[])
    .filter((p) => p.role !== "super_admin" && p.role !== "platform_supervisor" && p.is_suspended !== true)
    .map((p) => ({
      id: p.id as string,
      firstName: (p.first_name as string | null) ?? null,
      lastName: (p.last_name as string | null) ?? null,
      email: (p.email as string | null) ?? null,
      role: roles.get(p.id as string) ?? null,
      emailVerified: verifiedFor(p as { email_verified_at?: string | null; email_verified_address?: string | null }, p.email as string | null),
    }))
    .sort((a, b) => `${a.firstName ?? ""} ${a.lastName ?? ""}`.localeCompare(`${b.firstName ?? ""} ${b.lastName ?? ""}`));
}

/** E-mail + in-app notice to the school's owner (whatever their settings: a security notice). */
function tellOwner(school: SchoolRow, type: string, title: ReturnType<typeof msg>, body: ReturnType<typeof msg>, about: string | null | undefined, link = "/dashboard/admin/settings?tab=school"): void {
  if (!school.owner_id) return;
  deliver({
    recipients: [{ userId: school.owner_id }],
    type,
    category: "platform",
    transactional: true,
    title,
    body,
    link,
    schoolId: school.id,
    about: [about],
  }).catch((err) => logger.error({ err }, `[ownership] ${type} notice failed`));
}

function failed(res: Response, err: unknown, what: string): void {
  if (err instanceof TransferKeyMissing) {
    res.status(503).json(TRANSFER_KEY_MISSING);
    return;
  }
  logger.error({ err: (err as Error)?.message ?? String(err) }, `[ownership] ${what} failed`);
  res.status(500).json({ error: "Something went wrong. Nothing was changed; try again in a moment." });
}

// ─── The owner's card ───────────────────────────────────────────────────────
router.get("/schools/:id/ownership-transfer", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const access = await ownerAccess(req, res);
  if (!access) return;
  try {
    res.setHeader("Cache-Control", "private, no-store");
    const { school } = access;
    const [info, pending, people, verified] = await Promise.all([
      codeInfo(school.id),
      pendingOf(school.id),
      candidates(school.id, school.owner_id),
      access.as === "super_admin" ? Promise.resolve(true) : isAccountVerified(req.userId!),
    ]);
    res.json({
      as: access.as,
      school: { id: school.id, name: school.name, ownerId: school.owner_id, ownerName: await nameOf(school.owner_id) },
      keyConfigured: !!transferKey(),
      emailVerified: verified,
      code: info,
      pending: pending ? await transferView(pending) : null,
      candidates: people,
      revealSeconds: REVEAL_SECONDS,
      ttlHours: TRANSFER_TTL_HOURS,
    });
  } catch (err) {
    failed(res, err, "status");
  }
});

// ─── Reveal / regenerate the code ───────────────────────────────────────────
router.post("/schools/:id/transfer-code/reveal", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const access = await ownerAccess(req, res);
  if (!access) return;
  if (keyRefusal(res)) return;
  if (!(await passwordOk(req, res, (req.body as { password?: unknown } | undefined)?.password))) return;
  try {
    const { school } = access;
    const { code, version, created } = await currentOrNewCode(school.id, req.userId ?? null);
    await markRevealed(school.id, version);
    const viewer = await nameOf(req.userId);
    void logPlatformAction({
      action: "school.transfer_code.revealed",
      performedBy: req.userId,
      targetType: "school",
      targetId: school.id,
      targetName: school.name,
      metadata: { as: access.as, version, firstUse: created },
    });
    tellOwner(school, "transfer_code_viewed", msg("notifications.ownership.code_viewed_title"), msg("notifications.ownership.code_viewed_body", { school: school.name, name: viewer }), req.userId);
    res.setHeader("Cache-Control", "no-store");
    res.json({ code, hideAfterSeconds: REVEAL_SECONDS });
  } catch (err) {
    failed(res, err, "reveal");
  }
});

router.post("/schools/:id/transfer-code/regenerate", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const access = await ownerAccess(req, res);
  if (!access) return;
  if (keyRefusal(res)) return;
  if (!(await passwordOk(req, res, (req.body as { password?: unknown } | undefined)?.password))) return;
  try {
    const { school } = access;
    const { code, version } = await regenerateCode(school.id, req.userId ?? null);
    await markRevealed(school.id, version);
    const actor = await nameOf(req.userId);
    void logPlatformAction({
      action: "school.transfer_code.regenerated",
      performedBy: req.userId,
      targetType: "school",
      targetId: school.id,
      targetName: school.name,
      metadata: { as: access.as, version },
    });
    tellOwner(school, "transfer_code_changed", msg("notifications.ownership.code_changed_title"), msg("notifications.ownership.code_changed_body", { school: school.name, name: actor }), req.userId);
    res.setHeader("Cache-Control", "no-store");
    res.json({ code, hideAfterSeconds: REVEAL_SECONDS });
  } catch (err) {
    failed(res, err, "regenerate");
  }
});

// ─── Start / cancel ─────────────────────────────────────────────────────────
/** The person offered the school: an admin or teacher of it (by membership), not suspended, not platform staff. */
async function eligibleTarget(res: Response, schoolId: string, ownerId: string | null, targetId: unknown): Promise<string | null> {
  if (typeof targetId !== "string" || !UUID.test(targetId)) {
    res.status(400).json({ code: "new_owner_required", error: "Choose who will own the school." });
    return null;
  }
  if (targetId === ownerId) {
    res.status(400).json({ code: "already_owner", error: "This person already owns the school." });
    return null;
  }
  let role;
  try {
    role = await schoolRoleOf(targetId, schoolId);
  } catch {
    tenantLookupFailed(res);
    return null;
  }
  const { data: p } = await supabaseAdmin.from("profiles").select("role, is_suspended").eq("id", targetId).maybeSingle();
  const profile = p as { role?: string | null; is_suspended?: boolean | null } | null;
  if (!profile || (role !== "admin" && role !== "teacher") || profile.role === "super_admin" || profile.role === "platform_supervisor" || profile.is_suspended === true) {
    res.status(400).json({ code: "not_eligible", error: "The new owner must be a current admin or teacher of this school." });
    return null;
  }
  return targetId;
}

router.post("/schools/:id/ownership-transfer", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  // The owner hands over their own school; a super admin uses the support override.
  const access = await ownerAccess(req, res, { superAdmin: false });
  if (!access) return;
  const body = (req.body ?? {}) as { newOwnerId?: unknown; password?: unknown };
  if (!(await requireConfirmedEmail(req, res))) return;
  if (keyRefusal(res)) return;
  const { school } = access;
  const target = await eligibleTarget(res, school.id, school.owner_id, body.newOwnerId);
  if (!target) return;
  if (!(await passwordOk(req, res, body.password))) return;
  try {
    await expireStale(school.id);
    // The code exists from now on, so the owner can reveal it and hand it
    // over. Before the transfer: when it failed after it, the answer was
    // "nothing was changed" while a transfer nobody was told of was waiting.
    await currentOrNewCode(school.id, req.userId ?? null);
    const id = randomUUID();
    const { data: inserted, error } = await supabaseAdmin
      .from("school_ownership_transfers")
      .insert({
        id,
        school_id: school.id,
        from_user_id: school.owner_id,
        to_user_id: target,
        started_by: req.userId,
        status: "pending",
        expires_at: new Date(Date.now() + TRANSFER_TTL_HOURS * 3600_000).toISOString(),
      })
      .select(TRANSFER_COLUMNS)
      .single();
    if (error?.code === "23505") {
      res.status(409).json({ code: "transfer_pending", error: "A transfer is already waiting. Cancel it first to start another." });
      return;
    }
    // Written, and only the answer lost?
    const t = (inserted as TransferRow | null) ?? (await loadTransfer(id));
    if (!t) throw new Error(error?.message ?? "insert failed");
    const ownerName = await nameOf(req.userId);
    void logPlatformAction({
      action: "school.ownership_transfer.started",
      performedBy: req.userId,
      targetType: "school",
      targetId: school.id,
      targetName: school.name,
      metadata: { transferId: t.id, to: target, expiresAt: t.expires_at },
    });
    deliver({
      recipients: [{ userId: target }],
      type: "ownership_transfer_request",
      category: "platform",
      transactional: true,
      title: msg("notifications.ownership.request_title", { school: school.name }),
      body: msg("notifications.ownership.request_body", { school: school.name, name: ownerName, hours: TRANSFER_TTL_HOURS }),
      link: `/ownership-transfer/${t.id}`,
      schoolId: school.id,
      about: [req.userId],
    }).catch((err) => logger.error({ err }, "[ownership] request notice failed"));
    res.status(201).json({ pending: await transferView(t) });
  } catch (err) {
    failed(res, err, "start");
  }
});

router.post("/schools/:id/ownership-transfer/cancel", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const access = await ownerAccess(req, res);
  if (!access) return;
  const { school } = access;
  try {
    const { data } = await supabaseAdmin
      .from("school_ownership_transfers")
      .update({
        status: "cancelled",
        cancel_reason: access.as === "owner" ? "owner_cancelled" : "support_cancelled",
        decided_at: new Date().toISOString(),
        decided_by: req.userId,
      })
      .eq("school_id", school.id)
      .eq("status", "pending")
      .select(TRANSFER_COLUMNS)
      .maybeSingle();
    if (!data) {
      res.status(404).json({ code: "no_pending_transfer", error: "There is no transfer waiting." });
      return;
    }
    const t = data as TransferRow;
    void logPlatformAction({
      action: "school.ownership_transfer.cancelled",
      performedBy: req.userId,
      targetType: "school",
      targetId: school.id,
      targetName: school.name,
      metadata: { transferId: t.id, to: t.to_user_id, as: access.as },
    });
    deliver({
      recipients: [{ userId: t.to_user_id }],
      type: "ownership_transfer_cancelled",
      category: "platform",
      transactional: true,
      title: msg("notifications.ownership.cancelled_title"),
      body: msg("notifications.ownership.cancelled_body", { school: school.name }),
      link: `/ownership-transfer/${t.id}`,
      schoolId: school.id,
    }).catch((err) => logger.error({ err }, "[ownership] cancel notice failed"));
    res.json({ cancelled: true });
  } catch (err) {
    failed(res, err, "cancel");
  }
});

// ─── The future owner ───────────────────────────────────────────────────────
async function loadTransfer(id: string): Promise<TransferRow | null> {
  if (!UUID.test(id)) return null;
  const { data } = await supabaseAdmin.from("school_ownership_transfers").select(TRANSFER_COLUMNS).eq("id", id).maybeSingle();
  return (data as TransferRow | null) ?? null;
}

router.get("/ownership-transfers/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (viewOnlyRefusal(req, res)) return;
  try {
    const t = await loadTransfer(param(req, "id"));
    // Only the person it is for: everyone else gets the same 404.
    if (!t || t.to_user_id !== req.userId) {
      res.status(404).json({ code: "transfer_not_found", error: "This transfer doesn't exist or isn't for you." });
      return;
    }
    const school = await loadSchool(t.school_id);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      ...(await transferView(t)),
      schoolName: school?.name ?? "",
      emailVerified: await isAccountVerified(req.userId!),
      inThisSchool: req.schoolId === t.school_id,
    });
  } catch (err) {
    failed(res, err, "transfer view");
  }
});

router.post("/ownership-transfers/:id/accept", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (viewOnlyRefusal(req, res)) return;
  const body = (req.body ?? {}) as { password?: unknown; code?: unknown };
  const t = await loadTransfer(param(req, "id"));
  if (!t || t.to_user_id !== req.userId) {
    res.status(404).json({ code: "transfer_not_found", error: "This transfer doesn't exist or isn't for you." });
    return;
  }
  const status = effectiveStatus(t);
  if (status !== "pending") {
    res.status(410).json({ code: `transfer_${status}`, status, cancelReason: t.cancel_reason, error: status === "expired" ? "This transfer has expired. Ask the owner to start a new one." : "This transfer is no longer open." });
    return;
  }
  // Accepted from the school it is about (the link opens it there).
  if (req.schoolId !== t.school_id) {
    res.status(409).json({ code: "wrong_school", schoolId: t.school_id, error: "Open this transfer in the school it is for." });
    return;
  }
  if (!(await requireConfirmedEmail(req, res))) return;
  if (keyRefusal(res)) return;
  if (!(await passwordOk(req, res, body.password))) return;
  const school = await loadSchool(t.school_id);
  if (!school || school.deleted_at) {
    res.status(410).json({ code: "transfer_cancelled", error: "This school is no longer available." });
    return;
  }
  try {
    const check = await checkCode(t.school_id, body.code);
    if (!check.ok) {
      const { data } = await supabaseAdmin.rpc("transfer_wrong_code", { p_transfer: t.id, p_user: req.userId, p_max: MAX_WRONG_CODES });
      const r = (data ?? {}) as { counted?: boolean; attempts?: number; cancelled?: boolean };
      if (r.cancelled) {
        if (r.counted) {
          const name = await nameOf(req.userId);
          void logPlatformAction({
            action: "school.ownership_transfer.cancelled",
            performedBy: req.userId,
            targetType: "school",
            targetId: school.id,
            targetName: school.name,
            metadata: { transferId: t.id, reason: "too_many_wrong_codes", attempts: r.attempts },
          });
          tellOwner(school, "ownership_transfer_wrong_codes", msg("notifications.ownership.wrong_codes_title"), msg("notifications.ownership.wrong_codes_body", { school: school.name, name, count: MAX_WRONG_CODES }), req.userId, "/dashboard/admin/danger-zone");
        }
        res.status(403).json({ code: "too_many_wrong_codes", error: "Too many wrong codes: this transfer was cancelled. The owner has been told." });
        return;
      }
      if (!r.counted) {
        res.status(410).json({ code: "transfer_closed", error: "This transfer is no longer open." });
        return;
      }
      const left = Math.max(0, MAX_WRONG_CODES - Number(r.attempts ?? 0));
      res.status(403).json({ code: "wrong_transfer_code", attemptsLeft: left, error: `That transfer code isn't right. ${left} ${left === 1 ? "try" : "tries"} left.` });
      return;
    }
    const { data: done, error } = await supabaseAdmin.rpc("complete_ownership_transfer", { p_transfer: t.id, p_user: req.userId, p_code_version: check.version });
    let data: unknown = done;
    if (error) {
      // Done, and only the answer lost? The school is theirs: both are told, and trying again must not say "no longer open".
      if ((await loadTransfer(t.id))?.status !== "accepted") throw new Error(error.message);
      data = { ok: true, from_user_id: t.from_user_id };
    }
    const r = (data ?? {}) as { ok?: boolean; result?: string; status?: string; from_user_id?: string | null; previous_role?: string };
    if (!r.ok) {
      const map: Record<string, [number, string, string]> = {
        not_found: [404, "transfer_not_found", "This transfer doesn't exist or isn't for you."],
        not_recipient: [404, "transfer_not_found", "This transfer doesn't exist or isn't for you."],
        not_pending: [410, "transfer_closed", "This transfer is no longer open."],
        expired: [410, "transfer_expired", "This transfer has expired. Ask the owner to start a new one."],
        owner_changed: [410, "transfer_closed", "The school's owner changed, so this transfer was cancelled."],
        code_changed: [409, "code_changed", "The transfer code was just changed. Ask the owner for the new one."],
        recipient_ineligible: [410, "transfer_closed", "You're no longer an admin or teacher of this school, so this transfer was cancelled."],
      };
      const [st, code, message] = map[r.result ?? ""] ?? [409, "transfer_closed", "This transfer is no longer open."];
      res.status(st).json({ code, error: message });
      return;
    }
    // Done: a fresh code for the new owner, caches, notices, audit.
    invalidateCachedProfile(req.userId!);
    if (r.from_user_id) invalidateCachedProfile(r.from_user_id);
    await regenerateCode(school.id, req.userId ?? null).catch((err) => logger.error({ err: (err as Error)?.message }, "[ownership] new code after transfer failed (made on first use)"));
    await announceDone(school, req.userId!, r.from_user_id ?? null, "accepted", req.userId!, { transferId: t.id, previousRole: r.previous_role ?? null });
    res.json({ accepted: true, schoolId: school.id });
  } catch (err) {
    failed(res, err, "accept");
  }
});

async function announceDone(school: SchoolRow, newOwner: string, oldOwner: string | null, how: "accepted" | "support", actor: string, meta: Record<string, unknown>): Promise<void> {
  const newName = (await nameOf(newOwner)) || "";
  void logPlatformAction({
    action: how === "accepted" ? "school.ownership_transferred" : "school.ownership_transferred_by_support",
    performedBy: actor,
    targetType: "school",
    targetId: school.id,
    targetName: school.name,
    metadata: { from: oldOwner, to: newOwner, ...meta },
  });
  const common = { type: "ownership_transferred", category: "platform" as const, transactional: true, link: "/dashboard/admin", schoolId: school.id };
  deliver({
    ...common,
    recipients: [{ userId: newOwner }],
    title: msg("notifications.ownership.title"),
    body: msg(how === "accepted" ? "notifications.ownership.body_new" : "notifications.ownership.body_new_support", { school: school.name }),
  }).catch((err) => logger.error({ err }, "[ownership] new owner notice failed"));
  if (oldOwner && oldOwner !== newOwner) {
    deliver({
      ...common,
      recipients: [{ userId: oldOwner }],
      about: [newOwner],
      title: msg("notifications.ownership.title"),
      body: msg(how === "accepted" ? "notifications.ownership.body_old" : "notifications.ownership.body_old_support", { school: school.name, name: newName }),
    }).catch((err) => logger.error({ err }, "[ownership] previous owner notice failed"));
  }
}

// ─── Super admin: the support override ─────────────────────────────────────
router.post("/schools/:id/ownership-transfer/override", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (viewOnlyRefusal(req, res)) return;
  if (req.userRole !== "super_admin") {
    res.status(403).json({ code: "super_admin_only", error: "Only a platform super admin can do this." });
    return;
  }
  const school = await loadSchool(param(req, "id"));
  if (!school || school.deleted_at) {
    res.status(404).json({ error: "School not found" });
    return;
  }
  const body = (req.body ?? {}) as { newOwnerId?: unknown; password?: unknown; reason?: unknown };
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length < 10 || reason.length > 1000) {
    res.status(400).json({ code: "reason_required", error: "Write why (10 to 1000 characters): it goes in the audit log and to both people." });
    return;
  }
  if (keyRefusal(res)) return;
  const target = await eligibleTarget(res, school.id, school.owner_id, body.newOwnerId);
  if (!target) return;
  // The new owner controls the payout details from now on: their email must be confirmed.
  if (!(await isAccountVerified(target))) {
    res.status(403).json({ code: "recipient_unverified", error: "The new owner hasn't confirmed their email yet. Ask them to confirm it first." });
    return;
  }
  if (!(await passwordOk(req, res, body.password))) return;
  try {
    const { data: done, error } = await supabaseAdmin.rpc("override_ownership_transfer", { p_school: school.id, p_new_owner: target, p_actor: req.userId });
    let data: unknown = done;
    if (error) {
      // Done, and only the answer lost? Then both people are told.
      if ((await loadSchool(school.id))?.owner_id !== target) throw new Error(error.message);
      data = { ok: true, from_user_id: school.owner_id };
    }
    const r = (data ?? {}) as { ok?: boolean; result?: string; from_user_id?: string | null; previous_role?: string };
    if (!r.ok) {
      res.status(r.result === "not_found" ? 404 : 409).json({ code: r.result ?? "transfer_failed", error: "The school could not be transferred. Nothing was changed." });
      return;
    }
    invalidateCachedProfile(target);
    if (r.from_user_id) invalidateCachedProfile(r.from_user_id);
    await regenerateCode(school.id, req.userId ?? null).catch((err) => logger.error({ err: (err as Error)?.message }, "[ownership] new code after support transfer failed (made on first use)"));
    await announceDone(school, target, r.from_user_id ?? null, "support", req.userId!, { reason, previousRole: r.previous_role ?? null });
    res.json({ transferred: true, schoolId: school.id, ownerId: target });
  } catch (err) {
    failed(res, err, "override");
  }
});

export default router;
