import type { Response } from "express";
import { supabaseAdmin } from "./supabase";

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

/** The database refused: they became the owner between the check and the write. */
export const becameOwner = (err: unknown): boolean => /owns_school/.test((err as Error | undefined)?.message ?? "");

/**
 * Answers 409 (and returns true) when `role` would take the owner of a live
 * school off admin: a school role in the school they own (`schoolId`, where
 * the change applies), or platform supervisor, who belongs to no school, when
 * they own any. An archived school doesn't hold its owner back.
 */
export async function refuseOwnerDemotion(res: Response, userId: string, role: string, schoolId: string | null): Promise<boolean> {
  if (role === "admin" || role === "super_admin") return false;
  if (role !== "platform_supervisor" && !schoolId) return false;
  let query = supabaseAdmin.from("schools").select("id, name").eq("owner_id", userId).is("deleted_at", null);
  if (role !== "platform_supervisor") query = query.eq("id", schoolId as string);
  const { data, error } = await query;
  if (error) {
    res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
    return true;
  }
  if (!data?.length) return false;
  res.status(409).json({ ...OWNS_SCHOOL, schools: data.map((s) => ({ id: s.id, name: s.name })) });
  return true;
}
