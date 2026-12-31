import { Router, type IRouter } from "express";
import { must } from "../lib/must";
import { supabaseAdmin } from "../lib/supabase";
import { insertAuditRow } from "../lib/auditLog";
import { requireAuth, requireAuthAnySchool, type AuthenticatedRequest } from "../middlewares/auth";
import { logger } from "../lib/logger";
import { grantedPowers } from "../lib/ownerPowers";
import { isClosedOutAs } from "../lib/memberSuspensions";
import { endView, endViewsOf, openViewAs, signInBefore, viewedBy, type ViewAsSession } from "../lib/viewAs";
import { otherSchoolsOf, schoolRoleOf, tenantLookupFailed, rolesHeldIn, roleInUse } from "../lib/tenant";

const router: IRouter = Router();

// Admins can preview the app as a teacher/student/staff account to check
// what they'd see after a change. "admin" is also allowed as a target for
// a super_admin caller, or for a non-admin test_mode account an admin has
// specifically flagged with test_mode_admin_access (known testers helping
// exercise every role) — see the checks below. A regular (non-super) admin
// can never view as another admin. super_admin itself is never a valid
// target, for anyone, ever.
const IMPERSONATABLE_ROLES = new Set(["teacher", "staff", "student", "admin"]);

// Self-service test_mode switching is meant for previewing same-or-lower
// privilege accounts (e.g. a teacher checking what a student sees), not for
// a low-privilege account to hop into a higher one. Without this, granting
// test_mode_enabled to any single student/staff account handed them a real
// session as any teacher or staff member in the school — full grading and
// roster access, well beyond "preview" — since the only checks were
// same-school and not-admin.
const ROLE_RANK: Record<string, number> = { student: 0, staff: 0, teacher: 1, admin: 2, super_admin: 3 };

// ─── POST /admin/impersonate/:userId ─────────────────────────────────────────
// Mints a one-time login link for the target user via the Supabase admin API
// and redeems it (lib/viewAs.ts, which remembers that this sign-in is a
// view). The client puts the *real* session as that user in place, so every
// existing fetch/query in the app "just works" with no per-page changes.
//
// Two kinds of caller are allowed: an admin/super_admin using "View As", or
// any user an admin has explicitly flagged with test_mode_enabled — lets a
// team member self-switch between accounts for pre-launch testing without
// needing an admin to trigger it every time. Both are still restricted to
// teacher/staff/student targets in their own school (never another admin).

interface Caller {
  id: string;
  role: string | undefined;
  schoolId: string | undefined;
}
interface Target {
  id: string;
  school_id: string | null;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}
type Decision = { target: Target; targetRole: string } | { status: number; body: { error: string; code?: string } };
const no = (status: number, error: string, code?: string): Decision => ({ status, body: { error, ...(code ? { code } : {}) } });

/** May this caller view as this person, as things are now? Throws when it can't be told. */
async function mayView(caller: Caller, userId: string): Promise<Decision> {
  const isAdmin = caller.role === "admin" || caller.role === "super_admin";
  let callerHasAdminTestAccess = false;

  if (!isAdmin) {
    const own = must(await supabaseAdmin
      .from("profiles")
      .select("test_mode_enabled, test_mode_admin_access")
      .eq("id", caller.id)
      .maybeSingle());
    if (!own?.test_mode_enabled) return no(403, "Forbidden");
    // Test Mode is granted by ONE school's admin but sits on the account.
    // Someone who belongs to several schools could otherwise switch to
    // another school and open real sessions of its people there, where
    // nobody granted it. Test Mode works only for a one-school account.
    if ((await otherSchoolsOf(caller.id, caller.schoolId)).length > 0) {
      return no(403, "Test Mode only works for an account that belongs to one school.", "test_mode_multi_school");
    }
    // Nor for someone with several roles in it: it was given for one of them.
    if ((await rolesHeldIn(caller.id, caller.schoolId)).length > 1) {
      return no(403, "Test Mode is only for someone with one role in the school.", "test_mode_several_roles");
    }
    callerHasAdminTestAccess = own.test_mode_admin_access === true;
  }

  const callerRank = ROLE_RANK[caller.role ?? ""] ?? -1;

  const { data: found, error } = await supabaseAdmin
    .from("profiles")
    .select("*")
    .eq("id", userId)
    .maybeSingle();
  if (error || !found) return no(404, "User not found");
  const target = found as Target & { role: string | null; is_suspended?: boolean | null };

  // The target's role in the caller's school (a super admin isn't scoped to
  // one: the target's active role). Not a member of the caller's school ->
  // nothing to view.
  let targetRole = target.role ?? "";
  if (caller.role !== "super_admin") {
    const roleHere = await schoolRoleOf(userId, caller.schoolId);
    if (!roleHere) return no(403, "Forbidden");
    targetRole = roleHere;
    // The view opens in the role they are using, and ends when they change it.
    if ((await roleInUse(userId, caller.schoolId)) === "parent") return no(403, "You can only view as a teacher, staff member, student, or admin");
  }

  if (!IMPERSONATABLE_ROLES.has(targetRole)) return no(403, "You can only view as a teacher, staff member, student, or admin");

  if (targetRole === "admin" && !(caller.role === "super_admin" || callerHasAdminTestAccess)) {
    return no(403, "Only a super admin — or a tester with admin test access — can view as an admin");
  }

  if (
    !isAdmin &&
    !(targetRole === "admin" && callerHasAdminTestAccess) &&
    (ROLE_RANK[targetRole] ?? 99) > callerRank
  ) {
    return no(403, "Test Mode can only preview accounts at or below your own role");
  }

  // View-as hands out a REAL session as the target. Someone who also
  // belongs to another school can switch to it (POST /me/active-school)
  // with that session, so this school's admin would act in a school they
  // have no say in, possibly with the target's admin role there. Only a
  // super admin may view as them.
  if (caller.role !== "super_admin") {
    if ((await otherSchoolsOf(userId, caller.schoolId)).length > 0) {
      return no(403, "This person also belongs to another school, so only a platform administrator can view as them.", "other_school_member");
    }
    // Nor the school's owner: a tester with admin test access (a student
    // account any admin can set up) would otherwise get the owner's real
    // session, with the powers only the owner has (handing over or
    // deleting the school).
    const school = must(await supabaseAdmin.from("schools").select("owner_id").eq("id", caller.schoolId ?? "").maybeSingle());
    if (school?.owner_id && school.owner_id === userId) {
      return no(403, "Only a platform administrator can view as the school owner.", "school_owner");
    }
    // Nor an admin the owner has allowed one of the owner's powers
    // (payouts, web address, deletion): the session would carry it.
    if ((await grantedPowers(userId, caller.schoolId ?? "")).length > 0) {
      return no(403, "Only a platform administrator can view as an admin the owner has given owner's powers.", "owner_power_holder");
    }
  }

  // Someone locked out sees only the sign-in page, and so would the viewer:
  // that page signs a locked-out account out, and the viewer with it, on all
  // the viewer's own devices.
  let closed = target.is_suspended === true;
  if (!closed && target.school_id) {
    const at = must(await supabaseAdmin.from("schools").select("is_active").eq("id", target.school_id).maybeSingle());
    closed = at?.is_active === false || (await isClosedOutAs(targetRole, userId, target.school_id));
  }
  if (closed) return no(409, "This person can't use the app right now (their account or their school is suspended), so there is nothing to view.", "view_as_locked");

  return { target, targetRole };
}

/** The caller as they are now, not as they were when the request came in. */
async function callerNow(was: Caller): Promise<Caller | null> {
  const p = must(await supabaseAdmin.from("profiles").select("role, school_id, is_suspended").eq("id", was.id).maybeSingle());
  if (!p || p.is_suspended === true || p.role !== was.role) return null;
  if (was.role === "super_admin") return was;
  if ((p.school_id ?? undefined) !== was.schoolId || (await isClosedOutAs(was.role, was.id, was.schoolId ?? ""))) return null;
  return was;
}

router.post(
  "/admin/impersonate/:userId",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const isAdmin = req.userRole === "admin" || req.userRole === "super_admin";
    const userId = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;
    const caller: Caller = { id: req.userId ?? "", role: req.userRole, schoolId: req.schoolId };
    let decision: Decision;
    try {
      // One view at a time. From inside a view the next one would be opened in
      // the viewed person's name: it would go on after the viewer lost the
      // right to it, and the logs would name the wrong person. (On screen it
      // also lost the way back to one's own account.)
      if (await viewedBy(req)) {
        res.status(403).json({ error: "You are already viewing someone's account. Go back to your own account first.", code: "view_as_nested" });
        return;
      }
      decision = await mayView(caller, userId);
    } catch {
      tenantLookupFailed(res);
      return;
    }
    if (!("target" in decision)) {
      res.status(decision.status).json(decision.body);
      return;
    }
    const { target, targetRole } = decision;

    // email is denormalized onto profiles (kept in sync by a DB trigger —
    // see supabase-perf-denormalize-email.sql), so this avoids a separate
    // Auth Admin API call (billed/rate-limited independently of Postgres)
    // just to look up an email we already have.
    const targetEmail = target.email;
    if (!targetEmail) {
      res.status(404).json({ error: "This user has no login email on file" });
      return;
    }

    const before = await signInBefore(userId);
    const { data: link, error: linkError } = await supabaseAdmin.auth.admin.generateLink({
      type: "magiclink",
      email: targetEmail,
    });

    if (linkError || !link) {
      res.status(500).json({ error: linkError?.message ?? "Failed to start view-as session" });
      return;
    }

    const hashedToken = (link.properties as { hashed_token?: string } | undefined)?.hashed_token;
    if (!hashedToken) {
      res.status(500).json({ error: "Failed to start view-as session" });
      return;
    }

    // Redeemed here and marked as someone else's view (lib/viewAs.ts).
    let session: ViewAsSession;
    try {
      session = await openViewAs(hashedToken, { id: req.userId ?? "", superAdmin: req.userRole === "super_admin" }, before);
      // Asked again now that the view is written down: a change from here on
      // ends it (view-as-standing.sql), one that came in between is seen here.
      const now = await callerNow(caller);
      const again = now ? await mayView(now, userId) : no(403, "Forbidden");
      if (!("target" in again)) {
        await endView(session);
        res.status(again.status).json(again.body);
        return;
      }
    } catch (err) {
      logger.error({ err: (err as Error)?.message }, "View-as session failed");
      res.status(500).json({ error: "Failed to start view-as session" });
      return;
    }

    await insertAuditRow({
      action: isAdmin ? "admin_impersonate_start" : "test_mode_switch_start",
      performed_by: req.userId,
      target_type: "user",
      target_id: userId,
      target_name: `${target.first_name ?? ""} ${target.last_name ?? ""}`.trim() || targetEmail,
      metadata: { targetRole },
      school_id: req.userRole === "super_admin" ? null : (req.schoolId ?? null),
    });

    logger.info(
      { callerId: req.userId, targetUserId: userId, targetRole, isAdmin },
      "View-as session started"
    );

    res.setHeader("Cache-Control", "no-store");
    res.json({
      session,
      email: targetEmail,
      targetUser: {
        id: target.id,
        name: `${target.first_name ?? ""} ${target.last_name ?? ""}`.trim() || targetEmail,
        role: targetRole,
      },
    });
  }
);

// ─── POST /me/end-views ──────────────────────────────────────────────────────
// The profile page calls it just before the person changes their own e-mail:
// the database refuses a new address while someone is viewing the account
// (view-as-credentials.sql). Never from a view itself, nor from a tab that
// acts as someone else (School assist, View school, a help session).
router.post("/me/end-views", requireAuthAnySchool, async (req: AuthenticatedRequest, res): Promise<void> => {
  try {
    if (req.assistSession || req.viewSession || req.helpSession || (await viewedBy(req))) {
      res.status(403).json({ error: "Only the person themself can do this.", code: "view_as" });
      return;
    }
    res.json({ ended: await endViewsOf(req.userId ?? "") });
  } catch (err) {
    logger.error({ err: (err as Error)?.message }, "ending the views of an account failed");
    res.status(503).json({ error: "Something went wrong. Try again in a moment." });
  }
});

export default router;
