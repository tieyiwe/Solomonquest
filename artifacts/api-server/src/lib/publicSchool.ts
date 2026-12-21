import type { Response } from "express";
import type { AuthenticatedRequest } from "../middlewares/auth";
import { PLATFORM_STAFF_ROLES, platformPermissionsFor } from "./platformPermissions";

/**
 * A suspended school (schools.is_active = false) is hidden from the public:
 * its page (/:slug, a custom domain), its course list, its apply and enroll
 * pages answer "This school is temporarily unavailable." Platform staff who
 * may look at schools (super admin, or a supervisor with `schools.view`) can
 * still preview it. Archived schools (deleted_at) stay a plain 404.
 * The route needs `optionalAuth` so a signed-in staff member is recognised.
 */
export const SCHOOL_UNAVAILABLE = {
  code: "school_unavailable",
  error: "This school is temporarily unavailable.",
} as const;

export async function mayPreviewSuspendedSchool(req: AuthenticatedRequest): Promise<boolean> {
  if (!req.userId || !req.userRole || !PLATFORM_STAFF_ROLES.has(req.userRole)) return false;
  return (await platformPermissionsFor(req.userId, req.userRole)).includes("schools.view");
}

/**
 * True when the school may be shown to this caller. Otherwise answers
 * 403 school_unavailable (with the slug, so a custom domain can still open
 * the school's own address and show the notice there) and returns false.
 */
export async function publicSchoolVisible(
  req: AuthenticatedRequest,
  res: Response,
  school: { is_active?: unknown; slug?: unknown },
): Promise<boolean> {
  if (school.is_active !== false) return true;
  if (await mayPreviewSuspendedSchool(req)) return true;
  res.status(403).json({ ...SCHOOL_UNAVAILABLE, ...(typeof school.slug === "string" ? { slug: school.slug } : {}) });
  return false;
}
