import { Router, type IRouter, type Response } from "express";
import { requireAuth, requireAuthAnySchool, type AuthenticatedRequest } from "../middlewares/auth";
import { supabaseAdmin } from "../lib/supabase";
import { logger } from "../lib/logger";
import { logPlatformAction } from "../lib/auditLog";
import { must } from "../lib/must";
import { isMembershipRole, setMemberRoles, sortRoles, switchRole, type MembershipRole } from "../lib/memberships";
import { rolesHeldIn, roleInUse, tenantLookupFailed } from "../lib/tenant";
import { callerOwnerPowers, grantedPowers, isOwnerPower } from "../lib/ownerPowers";
import { GATED_ROLES, invalidatePersonalFeatures, privilegesOf, switchExists } from "../lib/roleFeatures";
import { studentLimit } from "../lib/platformLimits";
import { notifyRoleChanged } from "../lib/roleNotices";
import { tellOwnersOfOpenInvites } from "../lib/inviteSenders";
import { actingIds, takesCoursesTheyWouldTeach } from "../lib/ownRecords";
import { mayTakeAdminAway, refuseAdminTakenAway } from "../lib/ownerRole";
import { isClosedOutAs, MEMBER_SUSPENDED, moveToWork } from "../lib/memberSuspensions";

/**
 * One person, several roles in one school (several-roles.sql).
 *
 *   POST /me/active-role   { role, schoolId }  use another of my roles in this school
 *   GET  /users/:id/roles  admin: what someone is here, what they may do in each role, the owner's powers
 *   PUT  /users/:id/roles  admin: all of it at once, after choosing
 *
 * The role in use is the only one that gives anything (req.userRole, and the
 * same in the database's own rules). Nothing carries over from the others.
 */
const router: IRouter = Router();
const ID_RE = /^[\w-]{1,64}$/;
const HOMES: Record<MembershipRole, string> = { admin: "/dashboard/admin", teacher: "/dashboard/teacher", staff: "/dashboard/student", student: "/dashboard/student", parent: "/dashboard/parent" };
const OWNER_ONLY = { error: "The school owner's role can't be changed. The owner can transfer ownership first.", code: "owner_role" } as const;
const CHANGED = { error: "This person's roles changed in the meantime. Look at them again before you confirm.", code: "roles_changed" } as const;
const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] : v) ?? "";

router.post("/me/active-role", requireAuthAnySchool, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const { role, schoolId } = (req.body ?? {}) as { role?: unknown; schoolId?: unknown };
  if (!isMembershipRole(role as string) || typeof schoolId !== "string") {
    res.status(400).json({ error: "role and schoolId are required" });
    return;
  }
  // A view shows one role of someone else; looking at another is another view.
  if (req.viewAs || req.viewSession || req.assistSession || req.helpSession) {
    res.status(403).json({ error: "You can't change profile while viewing someone else's account.", code: "own_account_only" });
    return;
  }
  // The tab may show a school left a moment ago: a role is never used in another one.
  if (!req.schoolId || schoolId !== req.schoolId) {
    res.status(409).json({ error: "You switched to another school in another tab or on another device, so nothing was done here. The page reloads in that school.", code: "school_changed", activeSchoolId: req.schoolId ?? null });
    return;
  }
  try {
    const before = req.userRole;
    // Suspended here as a student or parent: that profile stays closed.
    if (await isClosedOutAs(role as string, req.userId!, req.schoolId)) {
      res.status(403).json(MEMBER_SUSPENDED);
      return;
    }
    const now = await switchRole(req.userId!, req.schoolId, role as MembershipRole);
    if (!now) {
      res.status(404).json({ error: "You don't have that role in this school.", code: "not_your_role" });
      return;
    }
    if (before !== now) {
      logPlatformAction({
        action: "user.role_switched",
        performedBy: req.userId,
        targetType: "user",
        targetId: req.userId,
        metadata: { schoolId: req.schoolId, from: before ?? null, to: now },
      });
    }
    res.json({ schoolId: req.schoolId, role: now, home: HOMES[now] });
  } catch (err) {
    logger.error({ err: (err as Error).message }, "[me/active-role] switch failed");
    res.status(500).json({ error: "Could not change your profile. Try again in a moment." });
  }
});

interface Target { id: string; name: string; held: MembershipRole[]; isOwner: boolean; self: boolean }

/** Someone of the caller's school whose roles this admin may look at; `change`: and set. Answers the refusal itself. */
async function target(req: AuthenticatedRequest, res: Response, change: boolean): Promise<Target | null> {
  const id = one(req.params.id);
  if (req.userRole !== "admin" || !req.schoolId) {
    res.status(403).json({ error: "Forbidden" });
    return null;
  }
  try {
    const held = ID_RE.test(id) ? sortRoles((await rolesHeldIn(id, req.schoolId)).filter(isMembershipRole)) : [];
    const [person, school] = held.length
      ? await Promise.all([
          supabaseAdmin.from("profiles").select("first_name, last_name, role").eq("id", id).maybeSingle().then(must),
          supabaseAdmin.from("schools").select("owner_id").eq("id", req.schoolId).maybeSingle().then(must),
        ])
      : [null, null];
    // Someone of another school looks the same as nobody.
    if (!person || person.role === "super_admin" || person.role === "platform_supervisor") {
      res.status(404).json({ error: "User not found" });
      return null;
    }
    const isOwner = !!school?.owner_id && school.owner_id === id;
    const self = (await actingIds(req)).includes(id);
    if (change && self && !(isOwner && id === req.userId)) {
      res.status(400).json({ error: "You cannot change your own role" });
      return null;
    }
    // The owner's account is the owner's own (and the platform's, through School assist).
    if (change && isOwner && !self && !req.assistSession) {
      res.status(403).json(OWNER_ONLY);
      return null;
    }
    return { id, name: [person.first_name, person.last_name].filter(Boolean).join(" ") || id, held, isOwner, self };
  } catch {
    tenantLookupFailed(res);
    return null;
  }
}

async function answerFor(req: AuthenticatedRequest, p: Target): Promise<Record<string, unknown>> {
  const [using, privileges, caller, powers] = await Promise.all([
    roleInUse(p.id, req.schoolId!),
    privilegesOf(req.schoolId!, p.id),
    callerOwnerPowers(req, req.schoolId),
    grantedPowers(p.id, req.schoolId!),
  ]);
  return { userId: p.id, name: p.name, roles: p.held, using, isOwner: p.isOwner, self: p.self, privileges, mayEndAdmin: !(p.held.includes("admin") && !p.self) || (await mayTakeAdminAway(req)), powers: { canGrant: caller.owner && !p.isOwner, granted: p.held.includes("admin") && !p.isOwner ? powers : [] } };
}

router.get("/users/:id/roles", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const p = await target(req, res, false);
  if (!p) return;
  try {
    res.json(await answerFor(req, p));
  } catch {
    tenantLookupFailed(res);
  }
});

router.put("/users/:id/roles", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const p = await target(req, res, true);
  if (!p) return;
  const b = (req.body ?? {}) as { roles?: unknown; expected?: unknown; expectedPrivileges?: unknown; privileges?: unknown; powers?: unknown };
  const list = (v: unknown): v is MembershipRole[] => Array.isArray(v) && v.length <= 10 && v.every((x) => typeof x === "string" && isMembershipRole(x));
  if (!list(b.roles) || b.roles.length === 0) {
    res.status(400).json({ error: "Choose at least one role." });
    return;
  }
  // What they were when this was chosen: two admins at once must not undo each other unseen.
  if (!list(b.expected)) {
    res.status(400).json({ error: "expected (the roles shown) is required" });
    return;
  }
  const roles = sortRoles([...new Set(b.roles)]);
  if (roles.includes("parent") && !p.held.includes("parent")) {
    res.status(400).json({ error: "The parent role comes with an invitation from the student's page, which links the two.", code: "parent_by_invitation" });
    return;
  }
  if (p.isOwner && !roles.includes("admin")) {
    res.status(403).json(OWNER_ONLY);
    return;
  }
  if (p.held.includes("admin") && !roles.includes("admin") && (await refuseAdminTakenAway(req, res))) return;
  // Privileges: { teacher: { chat: false, … }, … } for roles they will have.
  const chosen: Record<string, Record<string, boolean>> = {};
  if (b.privileges !== undefined && b.privileges !== null) {
    if (typeof b.privileges !== "object" || Array.isArray(b.privileges)) {
      res.status(400).json({ error: "privileges must name each role's switches" });
      return;
    }
    for (const [role, switches] of Object.entries(b.privileges as Record<string, unknown>)) {
      const ok = (GATED_ROLES as readonly string[]).includes(role) && (roles as string[]).includes(role) &&
        !!switches && typeof switches === "object" && !Array.isArray(switches) &&
        Object.entries(switches).every(([f, on]) => switchExists(role, f) && typeof on === "boolean");
      if (!ok) {
        res.status(400).json({ error: "These privileges don't belong to a role this person will have." });
        return;
      }
      chosen[role] = { ...(switches as Record<string, boolean>) };
    }
  }
  try {
    const caller = await callerOwnerPowers(req, req.schoolId);
    let powers: string[] | undefined;
    if (b.powers !== undefined && b.powers !== null) {
      if (!Array.isArray(b.powers) || !b.powers.every(isOwnerPower)) {
        res.status(400).json({ error: "Unknown power" });
        return;
      }
      if (!caller.owner) {
        res.status(403).json({ error: "Only the school's owner can allow this.", code: "owner_only" });
        return;
      }
      if (b.powers.length && (!roles.includes("admin") || p.isOwner)) {
        res.status(400).json({ error: "These are for an admin of the school who isn't its owner." });
        return;
      }
      powers = [...new Set(b.powers)];
    }
    if (roles.includes("student") && !p.held.includes("student")) {
      const full = await studentLimit(req.schoolId!, { accountId: p.id });
      if (full) {
        res.status(full.status).json(full.body);
        return;
      }
    }
    if (roles.includes("student") && (roles.includes("teacher") || roles.includes("admin"))) {
      const both = await takesCoursesTheyWouldTeach(p.id, req.schoolId!);
      if (both.length) {
        res.status(409).json({ error: `This person teaches a course they also take as a student: ${both.join(", ")}. Change its teacher or remove them from it first.`, code: "teaches_course" });
        return;
      }
    }
    // Only what differs from the school's Role Permissions is kept: a later
    // change there reaches everyone nothing was chosen for.
    const now = await privilegesOf(req.schoolId!, p.id);
    // All of a role's switches are sent, also the untouched ones: what another
    // admin chose for them, or for the school, since they were shown is not put back.
    const shown = (b.expectedPrivileges ?? {}) as Record<string, { feature?: unknown; school?: unknown; own?: unknown }[] | undefined>;
    const stale = GATED_ROLES.some((role) => {
      const seen = shown[role];
      return !!chosen[role] && Array.isArray(seen) && now[role].some((f) => {
        const was = seen.find((s) => s?.feature === f.feature);
        return !!was && (was.school !== f.school || was.own !== f.own);
      });
    });
    if (stale) {
      res.status(409).json({ ...CHANGED, roles: p.held });
      return;
    }
    for (const role of GATED_ROLES) {
      if (!chosen[role]) continue;
      for (const f of now[role]) if (chosen[role][f.feature] === f.school) delete chosen[role][f.feature];
    }
    const powersBefore = powers === undefined ? [] : await grantedPowers(p.id, req.schoolId!);
    let done: Awaited<ReturnType<typeof setMemberRoles>>;
    try {
      done = await setMemberRoles(p.id, req.schoolId!, roles, { expected: b.expected, privileges: chosen, powers, by: req.userId ?? null });
    } finally {
      invalidatePersonalFeatures(req.schoolId!, p.id);
    }
    if (done.result === "not_member") {
      res.status(404).json({ error: "User not found" });
      return;
    }
    if (done.result === "changed") {
      res.status(409).json({ ...CHANGED, roles: sortRoles(done.roles) });
      return;
    }
    // Suspended as a student, and works here now: the work is what opens.
    await moveToWork(p.id, req.schoolId!).catch((err: Error) => logger.warn({ err: err.message }, "roles: a suspended person was not moved to their work"));
    const before = Object.fromEntries(GATED_ROLES.map((r) => [r, Object.fromEntries(now[r].filter((f) => f.own !== null).map((f) => [f.feature, f.own]))]));
    logPlatformAction({
      action: "user.roles_changed",
      performedBy: req.userId,
      targetType: "user",
      targetId: p.id,
      targetName: p.name,
      metadata: {
        schoolId: req.schoolId,
        before: sortRoles(done.before),
        after: sortRoles(done.roles),
        ...(Object.keys(chosen).length ? { privileges: chosen, privilegesBefore: before } : {}),
        ...(powers === undefined ? {} : { powers, powersBefore }),
      },
    });
    if (done.removed.includes("admin")) tellOwnersOfOpenInvites(p.id);
    if (done.added.length || done.removed.length) notifyRoleChanged(p.id, req.schoolId!, sortRoles(done.roles), done.removed.length ? [] : done.added);
    res.json(await answerFor(req, { ...p, held: sortRoles(done.roles) }));
  } catch (err) {
    const m = (err as Error).message ?? "";
    if (/owns_school/.test(m)) {
      res.status(403).json(OWNER_ONLY);
      return;
    }
    if (/sq_set_member_roles|school_member_/.test(m) && /schema cache|does not exist/.test(m)) {
      res.status(503).json({ error: "This needs a database update first (run several-roles.sql).", code: "migration_missing" });
      return;
    }
    req.log?.error?.({ err: m }, "roles not changed");
    res.status(500).json({ error: "The roles could not be changed. Try again in a moment." });
  }
});

export default router;
