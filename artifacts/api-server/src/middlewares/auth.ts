import { logger } from "../lib/logger";
import { type Request, type Response, type NextFunction } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { getCachedProfile, setCachedProfile } from "../lib/profileCache";
import { verifyAccessToken } from "../lib/verifyToken";
import { recordUserActivity } from "../lib/userActivity";
import { staleSchoolRefusal } from "../lib/activeSchoolGuard";

export interface AuthenticatedRequest extends Request {
  userId?: string;
  userRole?: string;
  schoolId?: string;
  user?: { id: string; role: string; school_id: string | null; email?: string };
}

type CachedProfile = NonNullable<ReturnType<typeof getCachedProfile>>;

const isPlatformStaff = (role: string | null | undefined) => role === "super_admin" || role === "platform_supervisor";

/**
 * The caller's role, school, school-active flag and suspension flag, from the
 * short-lived cache or the database. requireAuth and optionalAuth share this
 * so the cache only ever holds complete entries: optionalAuth used to cache
 * an entry without the school's is_active flag, which requireAuth then
 * trusted, letting a user of a suspended school back in for 30 seconds at a
 * time by first hitting a public route.
 */
async function loadAuthProfile(userId: string): Promise<CachedProfile | null> {
  const cached = getCachedProfile(userId);
  if (cached) return cached;

  let { data: profile, error } = await supabaseAdmin
    .from("profiles")
    .select("role, school_id, is_suspended")
    .eq("id", userId)
    .maybeSingle();
  // profile-suspension.sql not applied yet: read without the column rather
  // than treating every user as having no profile.
  if (error && /is_suspended/.test(error.message ?? "")) {
    ({ data: profile, error } = await supabaseAdmin
      .from("profiles")
      .select("role, school_id")
      .eq("id", userId)
      .maybeSingle());
  }
  if (error) throw error;

  const row = profile as
    | { role?: string | null; school_id?: string | null; is_suspended?: boolean | null; schools?: unknown }
    | null;
  // Read the school separately: since school-memberships.sql there are two
  // links between profiles and schools, so an embedded schools(...) select is
  // ambiguous and PostgREST rejects it (which locked everyone out).
  let school: { is_active: boolean; deleted_at?: string | null } | null = null;
  let schoolId = row?.school_id ?? null;
  if (schoolId) {
    const { data: s } = await supabaseAdmin.from("schools").select("is_active, deleted_at").eq("id", schoolId).maybeSingle();
    school = (s as { is_active: boolean; deleted_at?: string | null } | null) ?? null;
    // Platform staff pass the suspended-school lock (to lift suspensions), so
    // a deleted (archived) or missing school must not stay "their" school:
    // after deleting every school, the super admin could still open the
    // archived school's dashboard. Treat it as no school at all.
    if (isPlatformStaff(row?.role) && (!school || school.deleted_at)) {
      schoolId = null;
      school = null;
    }
  }
  const schoolActive = schoolId
    ? ((Array.isArray(school) ? school[0]?.is_active : school?.is_active) ?? true)
    : null;
  setCachedProfile(userId, row?.role ?? null, schoolId, schoolActive, row?.is_suspended === true);
  return getCachedProfile(userId);
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  return authenticate(req, res, next, false);
}

/**
 * Like requireAuth, but lets in a member of a suspended school. Only for the
 * routes that list the caller's schools and switch the active one (routes/
 * me-schools.ts), so someone whose active school was suspended can still
 * move to another school they belong to; every other route stays locked.
 */
export function requireAuthAnySchool(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  return authenticate(req, res, next, true);
}

async function authenticate(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
  allowSuspendedSchool: boolean
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const token = authHeader.substring(7);
    const verified = await verifyAccessToken(token);

    if (!verified) {
      res.status(401).json({ error: "Invalid token" });
      return;
    }

    let cached: CachedProfile | null;
    try {
      cached = await loadAuthProfile(verified.id);
    } catch (err) {
      // Log the real cause (e.g. a database/PostgREST error) so a login
      // lockout shows up in the deployment logs instead of a silent 503.
      logger.error({ err: (err as { message?: string })?.message ?? String(err), code: (err as { code?: string })?.code }, "[auth] profile lookup failed");
      res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
      return;
    }

    // A suspended account (super admin "Suspend user") is locked out of
    // every API route. This flag used to be written but never checked.
    if (cached?.suspended) {
      res.status(403).json({ error: "This account has been suspended. Contact the platform administrator." });
      return;
    }

    // A suspended school locks out everyone in it except platform staff
    // (super_admin / platform_supervisor), who aren't scoped to any school
    // and need access to lift the suspension.
    if (!allowSuspendedSchool && !isPlatformStaff(cached?.role) && cached?.schoolActive === false) {
      res.status(403).json({ error: "This school has been suspended. Contact the platform administrator." });
      return;
    }

    // A tab still showing a school the account has since left (switched in
    // another tab or device): refused, never run in the new school.
    const stale = allowSuspendedSchool ? null : staleSchoolRefusal(req, cached?.schoolId ?? null);
    if (stale) {
      res.status(409).json(stale);
      return;
    }

    // Set typed user object
    req.user = {
      id: verified.id,
      role: cached?.role ?? "",
      school_id: cached?.schoolId ?? null,
    };

    // Keep legacy fields for backward compat
    req.userId = verified.id;
    req.userRole = cached?.role ?? undefined;
    req.schoolId = cached?.schoolId ?? undefined;

    // Presence + daily activity (throttled, fire-and-forget; see lib/userActivity.ts).
    recordUserActivity(verified.id, cached?.schoolId ?? null, cached?.role ?? null);

    next();
  } catch (_err) {
    res.status(401).json({ error: "Unauthorized" });
  }
}

export async function optionalAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.substring(7);
      const verified = await verifyAccessToken(token);
      if (verified) {
        req.userId = verified.id;
        const cached = await loadAuthProfile(verified.id);
        // A suspended account or school is treated as anonymous here.
        const locked = cached?.suspended || (!isPlatformStaff(cached?.role) && cached?.schoolActive === false);
        if (cached && !locked) {
          req.userRole = cached.role ?? undefined;
          req.schoolId = cached.schoolId ?? undefined;
          req.user = {
            id: verified.id,
            role: cached.role ?? "",
            school_id: cached.schoolId ?? null,
          };
        } else if (locked) {
          req.userId = undefined;
        }
      }
    }
  } catch (_err) {
    // Ignore errors in optional auth — just proceed unauthenticated
  }
  next();
}
