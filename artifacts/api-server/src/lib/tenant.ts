import type { Response } from "express";
import { supabaseAdmin } from "./supabase";
import { getMembership, heldRolesTable, isMembershipRole, listMemberships, sortRoles, type MembershipRole } from "./memberships";
import type { AuthenticatedRequest } from "../middlewares/auth";

/**
 * THE SHARED TENANT CHECK
 * =======================
 * One account can belong to several schools (school_memberships, one row per
 * account and school, with the role the person has THERE). profiles.school_id
 * and profiles.role are only the person's ACTIVE school and role: the school
 * every request of theirs is scoped to until they switch.
 *
 * So there are two different questions, and each has one answer here:
 *
 *  1. The CALLER: "may this request act as a <role> of school X?"
 *     The caller acts in their active school only (req.schoolId / req.userRole,
 *     set by requireAuth, which already refused a suspended account and a
 *     suspended school). A super admin may act in any school; a platform
 *     supervisor in none (their powers come from requirePlatformPermission).
 *        callerHasSchoolRole(req, schoolId, roles)   -> boolean
 *        requireSchoolRole(req, res, schoolId, roles) -> boolean, answers 403 itself
 *        assertSameSchool(req, objectSchoolId)        -> the object is in the caller's school
 *
 *  2. ANOTHER PERSON: "is user U a <role> of school X?"
 *     Answered from their membership in X (their active school counts as one),
 *     never from their profile row alone: someone working in another of their
 *     schools right now is still a member here, and someone active here may
 *     also belong elsewhere.
 *        hasSchoolRole(userId, schoolId, roles) -> do they hold one of these roles in X?
 *        rolesHeldIn(userId, schoolId)    -> every role they hold in X (none: not a member)
 *        schoolRoleOf(userId, schoolId)   -> the HIGHEST of them, or null. For "are they a
 *                                            member?", for a label, and for rules that protect the
 *                                            higher roles; never `=== "student"` (use hasSchoolRole).
 *        otherSchoolsOf(userId, schoolId) -> the other schools they belong to
 *
 * One person can hold several roles in one school (several-roles.sql). The
 * caller only ever acts in the one they are USING (req.userRole): an admin
 * working as a student has a student's rights, nothing more.
 *
 * Consistent rules:
 *  - Platform staff (super_admin, platform_supervisor) belong to no school:
 *    schoolRoleOf() is null for them.
 *  - A suspended ACCOUNT keeps its role: its school can still see, demote or
 *    remove it (requireAuth keeps the account itself out of every route).
 *  - Suspended or archived SCHOOLS still count in otherSchoolsOf(): an account
 *    another school relies on is never handed to this school's admin.
 *  - Lookups that fail throw: callers answer 503 rather than guess "not a
 *    member" (which, for a delete, would purge an account another school
 *    relies on).
 *
 * scripts/tenant-check.mjs flags code that answers question 2 from a profile
 * row instead of these helpers.
 */

export type SchoolRole = MembershipRole;

const PLATFORM_ROLES = new Set(["super_admin", "platform_supervisor"]);

/** A malformed id (not a uuid): no such person or school, not a failed lookup. */
function invalidId(err: { code?: string; message?: string } | null | undefined): boolean {
  return !!err && (err.code === "22P02" || /invalid input syntax for type uuid/i.test(err.message ?? ""));
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function missingMembershipsTable(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === "42P01" || err.code === "PGRST205" || (/school_memberships/.test(err.message ?? "") && /does not exist|schema cache|Could not find/i.test(err.message ?? ""));
}

type DbError = { code?: string; message?: string } | null;
async function lookupChunk(
  chunk: string[],
  schoolId: string,
): Promise<[{ data: unknown[] | null; error: DbError }, { data: unknown[] | null; error: DbError }]> {
  const table = await heldRolesTable();
  const [p, m] = await Promise.all([
    supabaseAdmin.from("profiles").select("id, role, school_id").in("id", chunk),
    supabaseAdmin.from(table).select("user_id, role").eq("school_id", schoolId).in("user_id", chunk),
  ]);
  return [{ data: p.data, error: p.error }, { data: m.data, error: m.error }];
}

/**
 * Every role each of `userIds` holds in `schoolId` (highest first), for those
 * who belong to it (platform staff never do). Someone working there without a
 * membership row (older data) has their profile's role.
 */
export async function rolesHeldInBy(userIds: readonly string[], schoolId: string | null | undefined): Promise<Map<string, SchoolRole[]>> {
  const out = new Map<string, SchoolRole[]>();
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!schoolId || ids.length === 0) return out;
  // 150 people hold at most 750 roles: one page.
  for (let i = 0; i < ids.length; i += 150) {
    let chunk = ids.slice(i, i + 150);
    let [profileRes, rolesRes] = await lookupChunk(chunk, schoolId);
    if (invalidId(profileRes.error) || invalidId(rolesRes.error)) {
      // A malformed id in the list: nobody by that id; look up the rest.
      chunk = chunk.filter((id) => UUID_SHAPE.test(id));
      if (!chunk.length) continue;
      [profileRes, rolesRes] = await lookupChunk(chunk, schoolId);
      if (invalidId(rolesRes.error)) continue; // the school's id is not one
    }
    if (profileRes.error) throw new Error(profileRes.error.message);
    if (rolesRes.error && !missingMembershipsTable(rolesRes.error)) throw new Error(rolesRes.error.message);
    const held = new Map<string, SchoolRole[]>();
    for (const m of (rolesRes.error ? [] : rolesRes.data ?? []) as { user_id: string; role?: string }[]) {
      if (isMembershipRole(m.role)) held.set(m.user_id, [...(held.get(m.user_id) ?? []), m.role]);
    }
    for (const p of (profileRes.data ?? []) as { id: string; role?: string | null; school_id?: string | null }[]) {
      if (PLATFORM_ROLES.has(String(p.role ?? ""))) continue;
      const roles = held.get(p.id) ?? (p.school_id === schoolId && isMembershipRole(p.role) ? [p.role] : []);
      if (roles.length) out.set(p.id, sortRoles(roles));
    }
  }
  return out;
}

/** Every role the person holds in `schoolId`, highest first; none when they don't belong to it. */
export async function rolesHeldIn(userId: string | null | undefined, schoolId: string | null | undefined): Promise<SchoolRole[]> {
  if (!userId || !schoolId) return [];
  return (await rolesHeldInBy([userId], schoolId)).get(userId) ?? [];
}

const asOneOf = (held: readonly SchoolRole[], as: readonly SchoolRole[]): SchoolRole | undefined => as.find((r) => held.includes(r)) ?? held[0];

/**
 * A person's role in `schoolId`, or null when they don't belong to it (or the
 * account doesn't exist, or is platform staff).
 *
 * Someone can hold several (several-roles.sql): say in `as` which one the
 * question is about. `schoolRoleOf(id, school, ["student"]) === "student"` is
 * true for a student who also helps as staff. Without `as`, or when they hold
 * none of those, it is the HIGHEST one they hold: right for "are they a member"
 * and "is this an admin's account", wrong for "is this a student".
 */
export async function schoolRoleOf(userId: string | null | undefined, schoolId: string | null | undefined, as: readonly SchoolRole[] = []): Promise<SchoolRole | null> {
  return asOneOf(await rolesHeldIn(userId, schoolId), as) ?? null;
}

/** schoolRoleOf for many people at once: user id -> their role in `schoolId` (`as`: the one the question is about). */
export async function schoolRolesOf(userIds: readonly string[], schoolId: string | null | undefined, as: readonly SchoolRole[] = []): Promise<Map<string, SchoolRole>> {
  return new Map([...(await rolesHeldInBy(userIds, schoolId))].map(([id, held]) => [id, asOneOf(held, as)!]));
}

/**
 * The role the person is USING in `schoolId` (the one of their membership):
 * for something that acts with it, like a help session. Null when they don't
 * belong to it.
 */
export async function roleInUse(userId: string | null | undefined, schoolId: string | null | undefined): Promise<SchoolRole | null> {
  if (!userId || !schoolId) return null;
  const [held, membership] = await Promise.all([rolesHeldIn(userId, schoolId), getMembership(userId, schoolId)]);
  if (!held.length) return null;
  return membership && held.includes(membership.role) ? membership.role : held[0];
}

/** Those of `userIds` who hold one of `roles` in `schoolId`. */
export async function whoHasSchoolRole(userIds: readonly string[], schoolId: string | null | undefined, roles: readonly SchoolRole[]): Promise<Set<string>> {
  return new Set([...(await rolesHeldInBy(userIds, schoolId))].filter(([, held]) => held.some((r) => roles.includes(r))).map(([id]) => id));
}

/** True when the person holds one of `roles` in `schoolId`. */
export async function hasSchoolRole(userId: string | null | undefined, schoolId: string | null | undefined, roles: readonly SchoolRole[]): Promise<boolean> {
  return (await rolesHeldIn(userId, schoolId)).some((r) => roles.includes(r));
}

/** For platform staff looking at anyone: do they hold this role where they work now, whichever of their roles they are using? */
export async function holdsNow(person: { id?: unknown; role?: unknown; school_id?: unknown }, role: SchoolRole): Promise<boolean> {
  return person.role === role || (await hasSchoolRole(person.id as string, person.school_id as string | null, [role]).catch(() => false));
}

/**
 * The schools other than `schoolId` the person belongs to (memberships plus
 * their active school), whatever state those schools are in. Empty for a
 * one-school account. Throws when the lookup fails.
 */
export async function otherSchoolsOf(userId: string, schoolId: string | null | undefined): Promise<string[]> {
  if (!userId) return [];
  const profileRes = await supabaseAdmin.from("profiles").select("role, school_id").eq("id", userId).maybeSingle();
  if (profileRes.error) {
    if (invalidId(profileRes.error)) return [];
    throw new Error(profileRes.error.message);
  }
  const profile = profileRes.data as { role?: string | null; school_id?: string | null } | null;
  // No account, no memberships (they are removed with it).
  if (!profile) return [];
  const memberships = await listMemberships(userId);
  const out = new Set(memberships.map((m) => m.schoolId));
  if (profile.school_id && !PLATFORM_ROLES.has(String(profile.role ?? ""))) out.add(profile.school_id);
  if (schoolId) out.delete(schoolId);
  return [...out];
}

/**
 * True when `userId` owns `schoolId` (schools.owner_id). The owner's account
 * is not another admin's to change: their role, profile, Test Mode and
 * password reset are the owner's own (or a super admin's). Throws when the
 * lookup fails.
 */
export async function isSchoolOwner(userId: string | null | undefined, schoolId: string | null | undefined): Promise<boolean> {
  if (!userId || !schoolId) return false;
  const { data, error } = await supabaseAdmin.from("schools").select("owner_id").eq("id", schoolId).maybeSingle();
  if (error) {
    if (invalidId(error)) return false;
    throw new Error(error.message);
  }
  return !!data?.owner_id && data.owner_id === userId;
}

/**
 * For a school admin acting on another member's ACCOUNT (profile, Test Mode,
 * password reset): refused when that member is the school's owner. Answers
 * the request itself (403 `school_owner`, or 503) and returns false.
 */
export async function refuseIfOwnerAccount(req: AuthenticatedRequest, res: Response, targetId: string): Promise<boolean> {
  // assistSession: a super admin helping this school (lib/viewSession.ts).
  if (req.userRole === "super_admin" || req.assistSession || req.userId === targetId) return true;
  let owner: boolean;
  try {
    owner = await isSchoolOwner(targetId, req.schoolId);
  } catch {
    tenantLookupFailed(res);
    return false;
  }
  if (!owner) return true;
  res.status(403).json({ error: "This is the school owner's account. Only the owner (or a platform administrator) can change it.", code: "school_owner" });
  return false;
}

export interface CallerCheckOptions {
  /** A super admin passes (default true). */
  superAdmin?: boolean;
}

/**
 * The caller may act as one of `roles` in `schoolId`: it is their active
 * school and their role there is one of `roles` (or they are a super admin).
 */
export function callerHasSchoolRole(
  req: AuthenticatedRequest,
  schoolId: string | null | undefined,
  roles: readonly SchoolRole[],
  opts: CallerCheckOptions = {},
): boolean {
  if (req.userRole === "super_admin") return opts.superAdmin !== false;
  if (!schoolId || !req.schoolId || req.schoolId !== schoolId) return false;
  return isMembershipRole(req.userRole) && roles.includes(req.userRole);
}

/** callerHasSchoolRole, answering the request itself (403 by default) when it fails. */
export function requireSchoolRole(
  req: AuthenticatedRequest,
  res: Response,
  schoolId: string | null | undefined,
  roles: readonly SchoolRole[],
  opts: CallerCheckOptions & { status?: number; error?: string } = {},
): boolean {
  if (callerHasSchoolRole(req, schoolId, roles, opts)) return true;
  res.status(opts.status ?? 403).json({ error: opts.error ?? "Forbidden" });
  return false;
}

/** The object (course, share, application...) belongs to the caller's active school, or the caller is a super admin. */
export function assertSameSchool(req: AuthenticatedRequest, objectSchoolId: string | null | undefined, opts: CallerCheckOptions = {}): boolean {
  if (req.userRole === "super_admin") return opts.superAdmin !== false;
  return !!req.schoolId && !!objectSchoolId && objectSchoolId === req.schoolId;
}

/** Answers 503 for a failed tenant lookup (never guess "not a member"). */
export function tenantLookupFailed(res: Response): void {
  res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
}
