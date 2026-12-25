import type { Response } from "express";
import { supabaseAdmin } from "./supabase";
import { isMembershipRole, listMemberships, type MembershipRole } from "./memberships";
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
 *        schoolRoleOf(userId, schoolId)   -> their role in X, or null
 *        otherSchoolsOf(userId, schoolId) -> the other schools they belong to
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

/**
 * The person's role in `schoolId`, or null when they don't belong to it (or
 * the account doesn't exist, or is platform staff). Their active school's role
 * comes from the profile (what their own requests use); any other school's
 * from the membership row.
 */
export async function schoolRoleOf(userId: string | null | undefined, schoolId: string | null | undefined): Promise<SchoolRole | null> {
  if (!userId || !schoolId) return null;
  const [profileRes, membershipRes] = await Promise.all([
    supabaseAdmin.from("profiles").select("role, school_id").eq("id", userId).maybeSingle(),
    supabaseAdmin.from("school_memberships").select("role").eq("user_id", userId).eq("school_id", schoolId).maybeSingle(),
  ]);
  if (profileRes.error) {
    if (invalidId(profileRes.error)) return null;
    throw new Error(profileRes.error.message);
  }
  const profile = profileRes.data as { role?: string | null; school_id?: string | null } | null;
  if (!profile || PLATFORM_ROLES.has(String(profile.role ?? ""))) return null;
  if (profile.school_id === schoolId && isMembershipRole(profile.role)) return profile.role;
  if (membershipRes.error) {
    if (missingMembershipsTable(membershipRes.error) || invalidId(membershipRes.error)) return null;
    throw new Error(membershipRes.error.message);
  }
  const role = (membershipRes.data as { role?: string } | null)?.role;
  return isMembershipRole(role) ? role : null;
}

type DbError = { code?: string; message?: string } | null;
async function lookupChunk(
  chunk: string[],
  schoolId: string,
): Promise<[{ data: unknown[] | null; error: DbError }, { data: unknown[] | null; error: DbError }]> {
  const [p, m] = await Promise.all([
    supabaseAdmin.from("profiles").select("id, role, school_id").in("id", chunk),
    supabaseAdmin.from("school_memberships").select("user_id, role").eq("school_id", schoolId).in("user_id", chunk),
  ]);
  return [{ data: p.data, error: p.error }, { data: m.data, error: m.error }];
}

/**
 * schoolRoleOf for many people at once: user id -> their role in `schoolId`,
 * for those of `userIds` who belong to it (platform staff never do).
 */
export async function schoolRolesOf(userIds: readonly string[], schoolId: string | null | undefined): Promise<Map<string, SchoolRole>> {
  const out = new Map<string, SchoolRole>();
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!schoolId || ids.length === 0) return out;
  const active = new Set<string>();
  const excluded = new Set<string>();
  const seen = new Set<string>();
  for (let i = 0; i < ids.length; i += 150) {
    let chunk = ids.slice(i, i + 150);
    let [profileRes, membershipRes] = await lookupChunk(chunk, schoolId);
    if (invalidId(profileRes.error) || invalidId(membershipRes.error)) {
      // A malformed id in the list: nobody by that id; look up the rest.
      chunk = chunk.filter((id) => UUID_SHAPE.test(id));
      if (!chunk.length) continue;
      [profileRes, membershipRes] = await lookupChunk(chunk, schoolId);
    }
    if (profileRes.error) throw new Error(profileRes.error.message);
    if (membershipRes.error && !missingMembershipsTable(membershipRes.error)) throw new Error(membershipRes.error.message);
    for (const p of (profileRes.data ?? []) as { id: string; role?: string | null; school_id?: string | null }[]) {
      seen.add(p.id);
      if (PLATFORM_ROLES.has(String(p.role ?? ""))) excluded.add(p.id);
      else if (p.school_id === schoolId && isMembershipRole(p.role)) {
        out.set(p.id, p.role);
        active.add(p.id);
      }
    }
    for (const m of (membershipRes.error ? [] : membershipRes.data ?? []) as { user_id: string; role?: string }[]) {
      if (!seen.has(m.user_id) || active.has(m.user_id) || excluded.has(m.user_id) || !isMembershipRole(m.role)) continue;
      out.set(m.user_id, m.role);
    }
  }
  return out;
}

/** True when the person is one of `roles` in `schoolId` (see schoolRoleOf). */
export async function hasSchoolRole(userId: string | null | undefined, schoolId: string | null | undefined, roles: readonly SchoolRole[]): Promise<boolean> {
  const role = await schoolRoleOf(userId, schoolId);
  return role !== null && roles.includes(role);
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
