import type { Response } from "express";
import { supabaseAdmin } from "./supabase";
import { must } from "./must";
import { callerOwnerPowers } from "./ownerPowers";
import { tenantLookupFailed } from "./tenant";
import type { AuthenticatedRequest } from "../middlewares/auth";

/**
 * The owner of a live school stays its admin. Nobody takes that role away
 * directly, not even a super admin (owner's decision, 2026-12-23): a demoted
 * owner is left owning the school with no admin page to hand it over from,
 * and nothing says why. Ownership moves first: the owner's own transfer, or
 * the super admin's recorded override (routes/ownership-transfer.ts). The
 * database refuses the same (sq_set_member_role, "owns_school").
 */
export const OWNS_SCHOOL = {
  code: "owns_school",
  error: "This person owns the school. Transfer the ownership first, then change their role.",
} as const;

/** A one-role change asked for someone who has several (routes/member-roles.ts sets them all). */
export const SEVERAL_ROLES = {
  code: "several_roles",
  error: "This person has several roles in the school. Change them in the school's Users page, with Roles and privileges.",
} as const;

/**
 * Taking the admin role from another admin is the owner's (owner's decision,
 * 2026-12-31): any admin could put the others out. The platform may, through
 * School assist; in a school without an owner its admins may, as before.
 */
export const OWNER_ENDS_ADMINS = {
  code: "owner_ends_admins",
  error: "Only the school's owner can take the admin role away from another admin.",
} as const;

/** Throws when it can't be told. */
export async function mayTakeAdminAway(req: AuthenticatedRequest): Promise<boolean> {
  if ((await callerOwnerPowers(req, req.schoolId)).owner) return true;
  return !must(await supabaseAdmin.from("schools").select("owner_id").eq("id", req.schoolId ?? "").maybeSingle())?.owner_id;
}

/** Answers 403 `owner_ends_admins` (or 503) and returns true when it isn't theirs to do. */
export async function refuseAdminTakenAway(req: AuthenticatedRequest, res: Response): Promise<boolean> {
  try {
    if (await mayTakeAdminAway(req)) return false;
  } catch {
    tenantLookupFailed(res);
    return true;
  }
  res.status(403).json(OWNER_ENDS_ADMINS);
  return true;
}

/** The database refused: they became the owner between the check and the write. */
export const becameOwner = (err: unknown): boolean => /owns_school/.test((err as Error | undefined)?.message ?? "");

/** The database refused: another role was given to them between the check and the write. */
export const gotAnotherRole = (err: unknown): boolean => /several_roles/.test((err as Error | undefined)?.message ?? "");

/**
 * Answers 409 (and returns true) when `role` would take the owner of a live
 * school off admin there (`schoolId`: where the change applies). An archived
 * school doesn't hold its owner back. (Platform supervisors are only made in
 * Platform team, which refuses anyone who owns or belongs to a school.)
 */
export async function refuseOwnerDemotion(res: Response, userId: string, role: string, schoolId: string | null): Promise<boolean> {
  if (role === "admin" || role === "super_admin" || !schoolId) return false;
  const { data, error } = await supabaseAdmin
    .from("schools")
    .select("id, name")
    .eq("id", schoolId)
    .eq("owner_id", userId)
    .is("deleted_at", null);
  if (error) {
    res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
    return true;
  }
  if (!data?.length) return false;
  res.status(409).json({ ...OWNS_SCHOOL, schools: data });
  return true;
}

/**
 * A parent account stays a parent, whoever asks: given a staff or student
 * role it kept its links to the children. Refused for a school's own admins
 * for long; the platform's two ways to change a role still did it. Answers
 * 400 (and returns true) when refused.
 */
export function refuseParentRole(res: Response, roleNow: string | null | undefined, role: string): boolean {
  if (roleNow !== "parent" || role === "super_admin") return false;
  res.status(400).json({ error: "A parent account can't be given a staff or student role" });
  return true;
}
