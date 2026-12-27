import { Router, type IRouter } from "express";
import { must } from "../lib/must";
import { supabaseAdmin } from "../lib/supabase";
import { insertAuditRow } from "../lib/auditLog";
import { requireAuth, requireAuthAnySchool, type AuthenticatedRequest } from "../middlewares/auth";
import { logger } from "../lib/logger";
import { grantedPowers } from "../lib/ownerPowers";
import { endViewsOf, openViewAs, viewedBy, type ViewAsSession } from "../lib/viewAs";
import { otherSchoolsOf, schoolRoleOf, tenantLookupFailed, type SchoolRole } from "../lib/tenant";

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

router.post(
  "/admin/impersonate/:userId",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const isAdmin = req.userRole === "admin" || req.userRole === "super_admin";
    let callerHasAdminTestAccess = false;

    if (!isAdmin) {
      const { data: caller } = await supabaseAdmin
        .from("profiles")
        .select("test_mode_enabled, test_mode_admin_access")
        .eq("id", req.userId ?? "")
        .single();
      if (!caller?.test_mode_enabled) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }
      // Test Mode is granted by ONE school's admin but sits on the account.
      // Someone who belongs to several schools could otherwise switch to
      // another school and open real sessions of its people there, where
      // nobody granted it. Test Mode works only for a one-school account.
      let callerElsewhere: string[];
      try {
        callerElsewhere = await otherSchoolsOf(req.userId ?? "", req.schoolId);
      } catch {
        tenantLookupFailed(res);
        return;
      }
      if (callerElsewhere.length > 0) {
        res.status(403).json({ error: "Test Mode only works for an account that belongs to one school.", code: "test_mode_multi_school" });
        return;
      }
      callerHasAdminTestAccess = caller.test_mode_admin_access === true;
    }

    const callerRank = ROLE_RANK[req.userRole ?? ""] ?? -1;

    const userId = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;

    const { data: target, error } = await supabaseAdmin
      .from("profiles")
      .select("id, role, school_id, first_name, last_name, email")
      .eq("id", userId)
      .single();

    if (error || !target) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    // The target's role in the caller's school (a super admin isn't scoped to
    // one: the target's active role). Not a member of the caller's school ->
    // nothing to view.
    let targetRole = target.role as string;
    if (req.userRole !== "super_admin") {
      let roleHere: SchoolRole | null;
      try {
        roleHere = await schoolRoleOf(userId, req.schoolId);
      } catch {
        tenantLookupFailed(res);
        return;
      }
      if (!roleHere) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }
      targetRole = roleHere;
    }

    if (!IMPERSONATABLE_ROLES.has(targetRole)) {
      res.status(403).json({ error: "You can only view as a teacher, staff member, student, or admin" });
      return;
    }

    if (targetRole === "admin" && !(req.userRole === "super_admin" || callerHasAdminTestAccess)) {
      res.status(403).json({ error: "Only a super admin — or a tester with admin test access — can view as an admin" });
      return;
    }

    if (
      !isAdmin &&
      !(targetRole === "admin" && callerHasAdminTestAccess) &&
      (ROLE_RANK[targetRole] ?? 99) > callerRank
    ) {
      res.status(403).json({ error: "Test Mode can only preview accounts at or below your own role" });
      return;
    }

    // View-as hands out a REAL session as the target. Someone who also
    // belongs to another school can switch to it (POST /me/active-school)
    // with that session, so this school's admin would act in a school they
    // have no say in, possibly with the target's admin role there. Only a
    // super admin may view as them.
    if (req.userRole !== "super_admin") {
      let targetElsewhere: string[];
      try {
        targetElsewhere = await otherSchoolsOf(userId, req.schoolId);
      } catch {
        tenantLookupFailed(res);
        return;
      }
      if (targetElsewhere.length > 0) {
        res.status(403).json({
          error: "This person also belongs to another school, so only a platform administrator can view as them.",
          code: "other_school_member",
        });
        return;
      }
      // Nor the school's owner: a tester with admin test access (a student
      // account any admin can set up) would otherwise get the owner's real
      // session, with the powers only the owner has (handing over or
      // deleting the school).
      const school = must(await supabaseAdmin.from("schools").select("owner_id").eq("id", req.schoolId ?? "").maybeSingle());
      if (school?.owner_id && school.owner_id === userId) {
        res.status(403).json({ error: "Only a platform administrator can view as the school owner.", code: "school_owner" });
        return;
      }
      // Nor an admin the owner has allowed one of the owner's powers
      // (payouts, web address, deletion): the session would carry it.
      let holdsOwnerPower: boolean;
      try {
        holdsOwnerPower = (await grantedPowers(userId, req.schoolId ?? "")).length > 0;
      } catch {
        tenantLookupFailed(res);
        return;
      }
      if (holdsOwnerPower) {
        res.status(403).json({ error: "Only a platform administrator can view as an admin the owner has given owner's powers.", code: "owner_power_holder" });
        return;
      }
    }

    // email is denormalized onto profiles (kept in sync by a DB trigger —
    // see supabase-perf-denormalize-email.sql), so this avoids a separate
    // Auth Admin API call (billed/rate-limited independently of Postgres)
    // just to look up an email we already have.
    const targetEmail = target.email as string | null;
    if (!targetEmail) {
      res.status(404).json({ error: "This user has no login email on file" });
      return;
    }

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
      session = await openViewAs(hashedToken, { id: req.userId ?? "", superAdmin: req.userRole === "super_admin" });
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
