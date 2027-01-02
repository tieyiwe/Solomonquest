import { appUrl } from "../lib/appUrl";
import { lockUnprovenAccount } from "../lib/guestApplications";
import { Router, type IRouter, type Response } from "express";
import { likeExact } from "../lib/like";
import { must } from "../lib/must";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { logger } from "../lib/logger";
import { invalidateCachedProfile } from "../lib/profileCache";
import { sendPlatformSupervisorInvite } from "../lib/email";
import { localeForEmail, t } from "../i18n";
import { ACCOUNT_LINK_EXPIRY_HOURS } from "../lib/admissionApproval";
import {
  DEFAULT_SUPERVISOR_PERMISSIONS,
  PLATFORM_PERMISSIONS,
  effectivePermissions,
  invalidateSupervisorPermissions,
  isMissingSupervisorTable,
  normalizePermissions,
  requireSuperAdmin,
} from "../lib/platformPermissions";

/**
 * PLATFORM TEAM — super admin only (never grantable). Platform supervisors
 * ("platform admins") are invited, given permissions, suspended, reinstated
 * and removed here. See lib/platformPermissions.ts for the catalogue.
 *
 *   GET    /super-admin/platform-team                    list + catalogue
 *   POST   /super-admin/platform-team/invite             { email, firstName?, lastName?, permissions? }
 *   PATCH  /super-admin/platform-team/:id/permissions    { permissions: string[] }
 *   PATCH  /super-admin/platform-team/:id/suspend        { suspended: boolean }
 *   POST   /super-admin/platform-team/:id/resend         new account link + email
 *   DELETE /super-admin/platform-team/:id                remove the role and permissions (account kept)
 *
 * Suspending keeps the permissions, so reinstating gives the same access
 * back. Removing clears the role (no role, no school) and the permissions;
 * the account itself can then be deleted from All users.
 */

const router: IRouter = Router();
const APP_URL = appUrl();
const CONSOLE = "/super_admin";
const EMAIL_RX = /^[^\s@,;<>%]+@[^\s@,;<>%]+\.[^\s@,;<>%]+$/;
const SETUP_ERROR = { error: "Run platform-supervisor.sql in the Supabase SQL editor first.", code: "setup_required" };

function idParam(req: AuthenticatedRequest): string {
  const raw = req.params.id;
  return Array.isArray(raw) ? raw[0] : String(raw ?? "");
}

async function audit(req: AuthenticatedRequest, action: string, targetId: string, targetName: string, details: Record<string, unknown> = {}) {
  await supabaseAdmin.from("platform_audit_log").insert({
    actor_id: req.userId ?? null,
    action,
    target_type: "platform_supervisor",
    target_id: targetId,
    target_name: targetName,
    details: { ...details, actor_role: req.userRole },
    ip_address: req.ip ?? null,
  });
}

/** True when platform-supervisor.sql hasn't been run yet. */
async function setupMissing(): Promise<boolean> {
  const { error } = await supabaseAdmin.from("platform_supervisor_permissions").select("user_id").limit(1);
  return isMissingSupervisorTable(error);
}

const nameOf = (p: { first_name?: string | null; last_name?: string | null; email?: string | null }) =>
  `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim() || p.email || "";

/** A one-time password set-up link for an account that never signed in; else the sign-in page. */
async function accountLink(userId: string, email: string): Promise<{ kind: "set_up" | "sign_in"; url: string }> {
  const signIn = { kind: "sign_in" as const, url: `${APP_URL}/auth/login?redirect=${encodeURIComponent(CONSOLE)}` };
  try {
    const { data } = await supabaseAdmin.auth.admin.getUserById(userId);
    const u = data?.user as { email_confirmed_at?: string | null; last_sign_in_at?: string | null } | undefined;
    if (u && u.email_confirmed_at && u.last_sign_in_at) return signIn;
    const { data: link, error } = await supabaseAdmin.auth.admin.generateLink({
      type: "recovery",
      email,
      options: { redirectTo: `${APP_URL}/auth/reset-password?next=${encodeURIComponent(CONSOLE)}` },
    });
    const url = link?.properties?.action_link;
    if (error || !url) throw error ?? new Error("no link");
    return { kind: "set_up", url };
  } catch (err) {
    logger.warn({ err: (err as { message?: string })?.message }, "[platform-team] set-up link failed; sending the sign-in link");
    return signIn;
  }
}

async function sendInvite(req: AuthenticatedRequest, to: string, userId: string) {
  const link = await accountLink(userId, to);
  const { data: me } = await supabaseAdmin.from("profiles").select("first_name, last_name, email").eq("id", req.userId ?? "").maybeSingle();
  let emailSent = true;
  let emailError: string | null = null;
  try {
    const locale = await localeForEmail(to, null);
    await sendPlatformSupervisorInvite({
      to,
      inviterName: (me && nameOf(me)) || t(locale, "email.platform_invite.a_super_admin"),
      url: link.url,
      kind: link.kind,
      expiresInHours: ACCOUNT_LINK_EXPIRY_HOURS,
      locale,
    });
  } catch (err) {
    emailSent = false;
    emailError = (err as { message?: string })?.message ?? "Email could not be sent";
  }
  // The link is returned so the super admin can pass it on if the email didn't arrive.
  return { emailSent, emailError, link };
}

// ─── List ──────────────────────────────────────────────────────────────────
router.get("/super-admin/platform-team", requireAuth, requireSuperAdmin, async (_req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const catalogue = PLATFORM_PERMISSIONS.map((p) => ({ id: p.id, area: p.area, risk: p.risk, implies: p.implies ?? [] }));
    if (await setupMissing()) {
      res.json({ setupRequired: true, catalogue, defaults: DEFAULT_SUPERVISOR_PERMISSIONS, supervisors: [] });
      return;
    }
    type Person = { id: string; first_name: string | null; last_name: string | null; email: string | null; created_at: string | null; is_suspended?: boolean | null; online_at?: string | null };
    let people: Person[] | null;
    let error: { message?: string } | null;
    ({ data: people, error } = await supabaseAdmin
      .from("profiles")
      .select("id, first_name, last_name, email, is_suspended, online_at, created_at")
      .eq("role", "platform_supervisor")
      .order("created_at", { ascending: true }));
    if (error && /online_at|is_suspended/.test(error.message ?? "")) {
      ({ data: people, error } = await supabaseAdmin
        .from("profiles")
        .select("id, first_name, last_name, email, created_at")
        .eq("role", "platform_supervisor")
        .order("created_at", { ascending: true }));
    }
    if (error) throw error;
    const ids = (people ?? []).map((p) => p.id as string);
    const { data: rows } = ids.length
      ? await supabaseAdmin.from("platform_supervisor_permissions").select("user_id, permissions, granted_by, updated_at").in("user_id", ids)
      : { data: [] as { user_id: string; permissions: string[]; granted_by: string | null; updated_at: string }[] };
    const byUser = new Map((rows ?? []).map((r) => [r.user_id as string, r]));
    res.json({
      setupRequired: false,
      catalogue,
      defaults: DEFAULT_SUPERVISOR_PERMISSIONS,
      supervisors: (people ?? []).map((p) => {
        const row = byUser.get(p.id as string) as { permissions?: unknown; updated_at?: string } | undefined;
        const granted = normalizePermissions(row?.permissions);
        const rec = p as { is_suspended?: boolean | null; online_at?: string | null };
        return {
          id: p.id,
          name: nameOf(p),
          email: p.email ?? null,
          permissions: granted,
          effectivePermissions: effectivePermissions(granted),
          suspended: rec.is_suspended === true,
          lastActive: rec.online_at ?? null,
          invitedAt: p.created_at ?? null,
          permissionsUpdatedAt: row?.updated_at ?? null,
        };
      }),
    });
  } catch (err) {
    logger.error({ err: (err as { message?: string })?.message }, "[platform-team] list failed");
    res.status(500).json({ error: "Could not load the platform team" });
  }
});

// ─── Invite ────────────────────────────────────────────────────────────────
router.post("/super-admin/platform-team/invite", requireAuth, requireSuperAdmin, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const body = (req.body ?? {}) as { email?: unknown; firstName?: unknown; lastName?: unknown; permissions?: unknown };
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const firstName = typeof body.firstName === "string" ? body.firstName.trim().slice(0, 80) : "";
    const lastName = typeof body.lastName === "string" ? body.lastName.trim().slice(0, 80) : "";
    if (!email || email.length > 254 || !EMAIL_RX.test(email)) {
      res.status(400).json({ error: "Enter one valid email address." });
      return;
    }
    const permissions = body.permissions === undefined ? [...DEFAULT_SUPERVISOR_PERMISSIONS] : normalizePermissions(body.permissions);
    if (await setupMissing()) {
      res.status(503).json(SETUP_ERROR);
      return;
    }

    // Case-insensitive lookup ("_" in an address is a LIKE wildcard, so the
    // candidates are compared exactly afterwards).
    const matches = must(await supabaseAdmin
      .from("profiles")
      .select("id, role, school_id, first_name, last_name, email")
      .ilike("email", likeExact(email))
      .limit(20));
    const existing = (matches ?? []).find((m) => String(m.email ?? "").toLowerCase() === email) as
      | { id: string; role: string | null; school_id: string | null; first_name: string | null; last_name: string | null; email: string | null }
      | undefined;

    let userId: string;
    let created = false;
    if (existing) {
      // A supervisor is platform staff only: never someone who is also in a
      // school (their school roles would mix with platform access).
      if (existing.role === "super_admin") {
        res.status(409).json({ error: "This person is already a super admin.", code: "already_super_admin" });
        return;
      }
      if (existing.role === "platform_supervisor") {
        res.status(409).json({ error: "This person is already a platform supervisor.", code: "already_supervisor" });
        return;
      }
      // Unread isn't "in no school": thrown, and nobody is let in.
      const memberships = must(await supabaseAdmin.from("school_memberships").select("school_id").eq("user_id", existing.id).limit(1));
      const owned = must(await supabaseAdmin.from("schools").select("id").eq("owner_id", existing.id).limit(1));
      if (existing.role || existing.school_id || memberships?.length || owned?.length) {
        res.status(409).json({
          error: "This email belongs to a school account. Invite a separate email address for platform work.",
          code: "school_account",
        });
        return;
      }
      userId = existing.id as string;
      // Anyone can sign up with someone else's address and wait. Unconfirmed,
      // the account keeps a password only the stranger knows, and it would open
      // the platform console for them once the invited person clicked the link
      // (lib/guestApplications.ts, lockUnprovenAccount). Refused if it can't be told.
      try {
        await lockUnprovenAccount(userId);
      } catch (err) {
        logger.error({ err: (err as { message?: string })?.message }, "[platform-team] the existing account couldn't be checked");
        res.status(500).json({ error: "Could not invite this supervisor." });
        return;
      }
    } else {
      const { data: made, error: createErr } = await supabaseAdmin.auth.admin.createUser({
        email,
        email_confirm: false,
        user_metadata: { first_name: firstName, last_name: lastName, full_name: `${firstName} ${lastName}`.trim() },
      });
      const newId = made?.user?.id;
      if (createErr || !newId) {
        logger.error({ err: createErr?.message }, "[platform-team] createUser failed");
        const taken = /already (been )?registered|already exists/i.test(createErr?.message ?? "");
        res.status(taken ? 409 : 500).json(
          taken
            ? { error: "An account with this email already exists but has no profile yet. Ask them to sign in once, then invite again.", code: "account_exists" }
            : { error: "Could not create the account. Nothing was changed." },
        );
        return;
      }
      userId = newId;
      created = true;
    }

    const profileUpdate: Record<string, unknown> = { id: userId, role: "platform_supervisor", school_id: null, email };
    if (firstName) profileUpdate.first_name = firstName;
    if (lastName) profileUpdate.last_name = lastName;
    const { error: profErr } = await supabaseAdmin.from("profiles").upsert(profileUpdate);
    if (profErr) {
      logger.error({ err: profErr.message }, "[platform-team] profile update failed");
      if (created) await supabaseAdmin.auth.admin.deleteUser(userId).catch(() => {});
      const constraint = /profiles_role_check|check constraint/i.test(profErr.message ?? "");
      res.status(constraint ? 503 : 500).json(constraint ? SETUP_ERROR : { error: "Could not save the supervisor. Nothing was changed." });
      return;
    }
    const { error: permErr } = await supabaseAdmin
      .from("platform_supervisor_permissions")
      .upsert({ user_id: userId, permissions, granted_by: req.userId ?? null, updated_at: new Date().toISOString() });
    if (permErr) {
      logger.error({ err: permErr.message }, "[platform-team] permissions save failed");
      res.status(500).json({ error: "The supervisor was added but their permissions could not be saved. Edit them from Platform team." });
      return;
    }
    invalidateCachedProfile(userId);
    invalidateSupervisorPermissions(userId);

    const sent = await sendInvite(req, email, userId);
    await audit(req, "platform_supervisor_invited", userId, `${firstName} ${lastName}`.trim() || email, {
      email,
      permissions,
      new_account: created,
      email_sent: sent.emailSent,
    });
    res.status(201).json({ id: userId, email, permissions, newAccount: created, ...sent });
  } catch (err) {
    logger.error({ err: (err as { message?: string })?.message }, "[platform-team] invite failed");
    res.status(500).json({ error: "Could not invite this supervisor." });
  }
});

/** The supervisor row for :id, or a response already sent. */
async function loadSupervisor(req: AuthenticatedRequest, res: Response) {
  const id = idParam(req);
  if (await setupMissing()) {
    res.status(503).json(SETUP_ERROR);
    return null;
  }
  const { data: p } = await supabaseAdmin
    .from("profiles")
    .select("id, role, first_name, last_name, email")
    .eq("id", id)
    .maybeSingle();
  if (!p || p.role !== "platform_supervisor") {
    res.status(404).json({ error: "Platform supervisor not found" });
    return null;
  }
  return p as { id: string; role: string; first_name: string | null; last_name: string | null; email: string | null };
}

// ─── Permissions ───────────────────────────────────────────────────────────
router.patch("/super-admin/platform-team/:id/permissions", requireAuth, requireSuperAdmin, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const raw = (req.body ?? {}) as { permissions?: unknown };
    if (!Array.isArray(raw.permissions)) {
      res.status(400).json({ error: "permissions (array) is required" });
      return;
    }
    const unknown = raw.permissions.filter((p) => !normalizePermissions([p]).length);
    if (unknown.length) {
      res.status(400).json({ error: `Unknown permission: ${unknown.map(String).join(", ")}`, code: "unknown_permission" });
      return;
    }
    const sup = await loadSupervisor(req, res);
    if (!sup) return;
    const permissions = normalizePermissions(raw.permissions);
    const before = must(await supabaseAdmin.from("platform_supervisor_permissions").select("permissions").eq("user_id", sup.id).maybeSingle());
    const { error } = await supabaseAdmin
      .from("platform_supervisor_permissions")
      .upsert({ user_id: sup.id, permissions, granted_by: req.userId ?? null, updated_at: new Date().toISOString() });
    if (error) throw error;
    invalidateSupervisorPermissions(sup.id);
    const old = normalizePermissions((before as { permissions?: unknown } | null)?.permissions);
    await audit(req, "platform_supervisor_permissions_changed", sup.id, nameOf(sup), {
      granted: permissions.filter((p) => !old.includes(p)),
      revoked: old.filter((p) => !permissions.includes(p)),
      permissions,
    });
    res.json({ id: sup.id, permissions, effectivePermissions: effectivePermissions(permissions) });
  } catch (err) {
    logger.error({ err: (err as { message?: string })?.message }, "[platform-team] permissions failed");
    res.status(500).json({ error: "Could not save the permissions. Nothing was changed." });
  }
});

// ─── Suspend / reinstate (permissions are kept) ─────────────────────────────
router.patch("/super-admin/platform-team/:id/suspend", requireAuth, requireSuperAdmin, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const { suspended } = (req.body ?? {}) as { suspended?: unknown };
    if (typeof suspended !== "boolean") {
      res.status(400).json({ error: "suspended (boolean) is required" });
      return;
    }
    const sup = await loadSupervisor(req, res);
    if (!sup) return;
    const { error } = await supabaseAdmin.from("profiles").update({ is_suspended: suspended }).eq("id", sup.id);
    if (error) throw error;
    // requireAuth checks is_suspended: drop the cached profile so it applies now.
    invalidateCachedProfile(sup.id);
    invalidateSupervisorPermissions(sup.id);
    await audit(req, suspended ? "platform_supervisor_suspended" : "platform_supervisor_reinstated", sup.id, nameOf(sup));
    res.json({ id: sup.id, suspended });
  } catch (err) {
    logger.error({ err: (err as { message?: string })?.message }, "[platform-team] suspend failed");
    res.status(500).json({ error: "Could not change the suspension. Nothing was changed." });
  }
});

// ─── Resend the invitation ─────────────────────────────────────────────────
router.post("/super-admin/platform-team/:id/resend", requireAuth, requireSuperAdmin, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const sup = await loadSupervisor(req, res);
    if (!sup) return;
    if (!sup.email) {
      res.status(400).json({ error: "This account has no email address." });
      return;
    }
    const sent = await sendInvite(req, sup.email, sup.id);
    await audit(req, "platform_supervisor_invite_resent", sup.id, nameOf(sup), { email_sent: sent.emailSent });
    res.json({ id: sup.id, ...sent });
  } catch (err) {
    logger.error({ err: (err as { message?: string })?.message }, "[platform-team] resend failed");
    res.status(500).json({ error: "Could not resend the invitation." });
  }
});

// ─── Remove from the platform team (account kept) ───────────────────────────
router.delete("/super-admin/platform-team/:id", requireAuth, requireSuperAdmin, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const sup = await loadSupervisor(req, res);
    if (!sup) return;
    const { error } = await supabaseAdmin.from("profiles").update({ role: null, school_id: null }).eq("id", sup.id);
    if (error) throw error;
    await supabaseAdmin.from("platform_supervisor_permissions").delete().eq("user_id", sup.id);
    invalidateCachedProfile(sup.id);
    invalidateSupervisorPermissions(sup.id);
    await audit(req, "platform_supervisor_removed", sup.id, nameOf(sup));
    res.json({ id: sup.id, removed: true });
  } catch (err) {
    logger.error({ err: (err as { message?: string })?.message }, "[platform-team] remove failed");
    res.status(500).json({ error: "Could not remove this supervisor. Nothing was changed." });
  }
});

export default router;
