import { rolesHeldIn } from "../lib/tenant";
import { logger } from "../lib/logger";
import { roleFeatureRefusal } from "../lib/roleFeatures";
import { type Request, type Response, type NextFunction } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { getCachedProfile, invalidateCachedProfile, profileReadMark, setCachedProfile } from "../lib/profileCache";
import { verifyAccessToken } from "../lib/verifyToken";
import { recordUserActivity } from "../lib/userActivity";
import { ASSIST_REFUSED, assistOnOwnAccount, recordAssistChange, resolveViewSession, tabSessionOf, VIEW_PERMISSION, type SessionMode, type ViewSession } from "../lib/viewSession";
import { RECORDED_ROLES, watchSchoolChange } from "../lib/schoolChangeLog";
import { runInAssist, runInHelp, runInViewAs, runAsRole } from "../lib/assistContext";
import { effectivePermissions, getGrantedPermissions, isMissingSupervisorTable, normalizePermissions } from "../lib/platformPermissions";
import { ACCOUNT_SUSPENDED, isClosedOutAs } from "../lib/memberSuspensions";
import { onAnswered } from "../lib/onAnswered";
import { staleSchoolRefusal } from "../lib/activeSchoolGuard";
import { TESTER_LIMIT, testerMayNot } from "../lib/testerLimits";
import { viewedBy, viewIsOver, viewOf } from "../lib/viewAs";
import { helpTokenOf, recordHelpAction, resolveHelp, type HelpContext } from "../lib/helpSessions";

export interface AuthenticatedRequest extends Request {
  userId?: string;
  userRole?: string;
  schoolId?: string;
  user?: { id: string; role: string; school_id: string | null; email?: string };
  /** Set while the request comes from a "View school (read only)" tab (lib/viewSession.ts). */
  viewSession?: ViewSession;
  /** Set while a super admin works in a school through School assist (lib/viewSession.ts); changes are allowed. */
  assistSession?: ViewSession;
  /** Set while a helper works in this account through a help session (lib/helpSessions.ts): userId, userRole and schoolId are the person being helped. */
  helpSession?: HelpContext;
  /** Set while the request comes from a "View as" or Test Mode sign-in (lib/viewAs.ts): the view's id. userId is the person viewed. */
  viewAs?: string;
  /** Every role userId has in schoolId (several-roles.sql). userRole is the one they are using, and the only one that gives them anything. */
  heldRoles?: string[];
}

type CachedProfile = NonNullable<ReturnType<typeof getCachedProfile>>;

const isPlatformStaff = (role: string | null | undefined) => role === "super_admin" || role === "platform_supervisor";

/**
 * May this account view inside schools right now? Super admin always; a
 * supervisor with schools.view_inside. null = couldn't tell (lookup failed):
 * the request is refused for now, but the session isn't ended as revoked.
 */
async function mayViewInside(userId: string, role: string | null | undefined): Promise<boolean | null> {
  if (role === "super_admin") return true;
  if (role !== "platform_supervisor") return false;
  if (effectivePermissions(await getGrantedPermissions(userId)).includes(VIEW_PERMISSION)) return true;
  // The cached lookup answers [] on a failure too: ask once more before calling it a revoke.
  const { data, error } = await supabaseAdmin.from("platform_supervisor_permissions").select("permissions").eq("user_id", userId).maybeSingle();
  if (error) return isMissingSupervisorTable(error) ? false : null;
  return effectivePermissions(normalizePermissions((data as { permissions?: unknown } | null)?.permissions)).includes(VIEW_PERMISSION);
}

/**
 * A request from a "View school (read only)" tab (X-View-Session header):
 * scoped to exactly the viewed school as an admin, the account's own role
 * and school set aside. Answers the request itself (403/503) and returns
 * false when the session doesn't check out: a viewing tab never falls back
 * to the account's own, wider access. Nothing is recorded as the person's
 * activity in that school.
 *
 * School assist (X-Assist-Session header) is the same, for a super admin
 * only and with changes allowed: req.assistSession instead of
 * req.viewSession, and every change is written to the audit log.
 */
async function applyViewSession(
  req: AuthenticatedRequest,
  res: Response | null,
  userId: string,
  cached: CachedProfile | null,
  { mode, token }: { mode: SessionMode; token: string },
): Promise<boolean> {
  const realRole = cached?.role ?? "";
  const isWrite = !["GET", "HEAD", "OPTIONS"].includes(req.method);
  const allowed = mode === "assist" ? realRole === "super_admin" : await mayViewInside(userId, realRole);
  const r = await resolveViewSession(token, userId, realRole, allowed, req.ip, { mode, fresh: mode === "assist" && isWrite });
  if (!r.ok) {
    res?.status(r.failure.status).json({ error: r.failure.error, code: r.failure.code });
    return false;
  }
  const schoolId = r.session.schoolId;
  if (mode === "assist" && assistOnOwnAccount(req, userId)) {
    res?.status(403).json(ASSIST_REFUSED);
    return false;
  }
  req.user = { id: userId, role: "admin", school_id: schoolId };
  req.userId = userId;
  req.userRole = "admin";
  req.schoolId = schoolId;
  if (mode === "assist") {
    const session = r.session;
    req.assistSession = session;
    if (isWrite && res) {
      onAnswered(res, () => recordAssistChange(session, req, res.statusCode));
      watchSchoolChange(req, res, { userId, schoolId, role: "super_admin", via: "assist" });
    }
  } else req.viewSession = r.session;
  return true;
}

/**
 * A request from a helper's tab (X-Help-Session): answered as the person
 * being helped, in the session's school, once every rule of
 * lib/helpSessions.ts holds. Refused otherwise, never answered as the helper.
 */
async function applyHelp(req: AuthenticatedRequest, res: Response | null, helperId: string, token: string): Promise<boolean> {
  const path = apiPathOf(req);
  // Nor from a "View as" of the helper: only they themself may work here.
  if (tabSessionOf(req) || (await viewedBy(req).catch(() => "admin"))) {
    res?.status(403).json({ error: "This help session is over.", code: "help_over" });
    return false;
  }
  const r = await resolveHelp(req, token, helperId, path);
  if (!r.ok) {
    res?.status(r.refusal.status).json(r.refusal.body);
    return false;
  }
  const { ctx } = r;
  // What the school switched off for this person's role is off for their helper too.
  const off = await roleFeatureRefusal(req.method, path, ctx.schoolId, ctx.helpedRole, ctx.helpedId);
  if (off) {
    res?.status(off.status).json(off.body);
    return false;
  }
  req.user = { id: ctx.helpedId, role: ctx.helpedRole, school_id: ctx.schoolId };
  req.userId = ctx.helpedId;
  req.userRole = ctx.helpedRole;
  req.schoolId = ctx.schoolId;
  req.helpSession = ctx;
  req.heldRoles = (await loadAuthProfile(ctx.helpedId))?.roles ?? [];
  if (res) {
    recordHelpAction(ctx, req, res, path);
    if (RECORDED_ROLES.has(ctx.helpedRole)) watchSchoolChange(req, res, { userId: ctx.helpedId, schoolId: ctx.schoolId, role: ctx.helpedRole, via: "school", helpSession: ctx.id });
  }
  return true;
}

/**
 * The caller's role, school, school-active flag and suspension flag, from the
 * short-lived cache or the database. requireAuth and optionalAuth share this
 * so the cache only ever holds complete entries: optionalAuth used to cache
 * an entry without the school's is_active flag, which requireAuth then
 * trusted, letting a user of a suspended school back in for 30 seconds at a
 * time by first hitting a public route.
 */
async function loadAuthProfile(userId: string, fresh = false, again = true): Promise<CachedProfile | null> {
  const cached = fresh ? null : getCachedProfile(userId);
  if (cached) return cached;
  const mark = profileReadMark();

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
  let suspendedHere = false;
  let roles: string[] = row?.role ? [row.role] : [];
  if (schoolId) {
    const [{ data: s, error: schoolError }, closedOut, held] = await Promise.all([
      supabaseAdmin.from("schools").select("is_active, deleted_at").eq("id", schoolId).maybeSingle(),
      isPlatformStaff(row?.role) ? false : isClosedOutAs(row?.role, userId, schoolId),
      isPlatformStaff(row?.role) ? roles : rolesHeldIn(userId, schoolId),
    ]);
    // Not read is not "open": a member of a suspended school was let in, and stayed in for 30 seconds.
    if (schoolError) throw schoolError;
    suspendedHere = closedOut;
    roles = held;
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
  const read = setCachedProfile(userId, row?.role ?? null, schoolId, schoolActive, row?.is_suspended === true, mark, suspendedHere, roles);
  // Someone (maybe this person) switched, or was suspended or removed, while
  // this was being read: go on with what is true now.
  return again && mark !== profileReadMark() ? loadAuthProfile(userId, true, false) : read;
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

    // A "View as" that is over (left, locked, or the viewer or the person
    // viewed changed: view-as-standing.sql) is refused at once, like a token
    // that ran out, not an hour later.
    try {
      if (await viewIsOver(req)) {
        // The code: the app takes the viewer back to their own account (web: lib/viewOnly.ts).
        res.status(401).json({ error: "This view of someone else's account has ended.", code: "view_over" });
        return;
      }
      req.viewAs = (await viewOf(req)) ?? undefined;
    } catch (err) {
      logger.error({ err: (err as { message?: string })?.message ?? String(err) }, "[auth] view lookup failed");
      res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
      return;
    }

    // The profile cache lives in this process only, and the app runs as
    // several (autoscale): a school switch, a removal or a suspension done
    // through another instance isn't known here for up to 30 seconds. So a
    // request that CHANGES something always reads the account afresh (a
    // write never lands in the school the person just left, and someone just
    // removed or suspended can't change anything), and so does a request
    // whose tab names another school than the cached one (below). Plain
    // reads keep the cache.
    const help = helpTokenOf(req);
    const tab = tabSessionOf(req);
    const isWrite = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
    // So does "which schools am I in, and which one is active?"
    // (requireAuthAnySchool): it carries no school of its own to check the
    // memory against, and another instance may have made the switch.
    const ask = isWrite || allowSuspendedSchool;
    let fromCache = !ask && getCachedProfile(verified.id) !== null;
    let cached: CachedProfile | null;
    try {
      cached = await loadAuthProfile(verified.id, ask);
      // The tab says it shows another school than the one cached here: it may
      // be right (the switch went through another instance). Ask the database
      // before refusing, or before answering with the previous school's data.
      if (fromCache && !allowSuspendedSchool && !tab && help === null && staleSchoolRefusal(req, cached?.schoolId ?? null, cached?.role ?? null)) {
        cached = await loadAuthProfile(verified.id, true);
        fromCache = false;
      }
    } catch (err) {
      // Log the real cause (e.g. a database/PostgREST error) so a login
      // lockout shows up in the deployment logs instead of a silent 503.
      logger.error({ err: (err as { message?: string })?.message ?? String(err), code: (err as { code?: string })?.code }, "[auth] profile lookup failed");
      res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
      return;
    }

    // The tab says it shows another school than the one we remember for
    // this account. That memory (lib/profileCache.ts) is this server's own
    // and up to 30 seconds old: when the switch was handled by ANOTHER
    // instance (the app runs on several), the tab that just switched was
    // refused here as "school changed", told to go back to the school it had
    // just left. Ask the database once before deciding who is out of date.
    if (!allowSuspendedSchool && !tab && help === null && staleSchoolRefusal(req, cached?.schoolId ?? null, cached?.role ?? null)) {
      invalidateCachedProfile(verified.id);
      try {
        cached = await loadAuthProfile(verified.id);
      } catch (err) {
        logger.error({ err: (err as { message?: string })?.message ?? String(err) }, "[auth] profile lookup failed");
        res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
        return;
      }
    }

    // A suspended account (super admin "Suspend user") is locked out of
    // every API route. This flag used to be written but never checked.
    if (cached?.suspended) {
      res.status(403).json(ACCOUNT_SUSPENDED);
      return;
    }

    // Helping someone (lib/helpSessions.ts): as that person, or not at all.
    if (help !== null) {
      if (await applyHelp(req, res, verified.id, help)) continueIn(req, next);
      return;
    }

    // "View school (read only)": the viewed school, read-only (an archived or
    // suspended school can be viewed too; writes never get this far).
    // School assist: the same school scope, changes allowed (super admin only).
    if (tab) {
      if (await applyViewSession(req, res, verified.id, cached, tab)) continueIn(req, next);
      return;
    }

    // A suspended school locks out everyone in it except platform staff
    // (super_admin / platform_supervisor), who aren't scoped to any school
    // and need access to lift the suspension.
    if (!allowSuspendedSchool && !isPlatformStaff(cached?.role) && cached?.schoolActive === false) {
      // The code lets the app tell this from a suspended ACCOUNT: someone who
      // also belongs to an open school is moved to it instead of signed out.
      res.status(403).json({ error: "This school has been suspended. Contact the platform administrator.", code: "school_suspended" });
      return;
    }

    // Suspended by this school (lib/memberSuspensions.ts): closed out of it,
    // free to move to another school they belong to.
    if (!allowSuspendedSchool && cached?.suspendedHere) {
      res.status(403).json({ error: "Your access to this school has been suspended. Contact the school.", code: "member_suspended" });
      return;
    }

    // A tab still showing a school the account has since left (switched in
    // another tab or device): refused, never run in the new school.
    const stale = allowSuspendedSchool ? null : staleSchoolRefusal(req, cached?.schoolId ?? null, cached?.role ?? null);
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
    req.heldRoles = cached?.roles ?? [];

    // What the school's admins and staff change (or try to), for School assist.
    if (isWrite && cached?.schoolId && cached.role && RECORDED_ROLES.has(cached.role)) {
      watchSchoolChange(req, res, { userId: verified.id, schoolId: cached.schoolId, role: cached.role, via: "school", viewAs: req.viewAs });
    }

    // Settings → Role Permissions: a feature the school switched off for this
    // role (in the active school) is refused on every route under it.
    const off = await roleFeatureRefusal(req.method, apiPathOf(req), cached?.schoolId ?? null, cached?.role ?? null, verified.id);
    if (off) {
      res.status(off.status).json(off.body);
      return;
    }

    // A tester viewing as an admin (lib/testerLimits.ts). Only a tester or a
    // platform administrator can view as an admin (routes/impersonation.ts).
    if (isWrite && req.viewAs && cached?.role === "admin" && testerMayNot(req.method, apiPathOf(req), req.body)) {
      let viewer: Awaited<ReturnType<typeof viewedBy>>;
      try {
        viewer = await viewedBy(req);
      } catch {
        res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
        return;
      }
      if (viewer !== "super_admin") {
        res.status(403).json(TESTER_LIMIT);
        return;
      }
    }

    // Presence + daily activity (throttled, fire-and-forget; see lib/userActivity.ts).
    // Not from a view: the person themself wasn't here.
    if (!req.viewAs) recordUserActivity(verified.id, cached?.schoolId ?? null, cached?.role ?? null);

    continueIn(req, next);
  } catch (_err) {
    res.status(401).json({ error: "Unauthorized" });
  }
}

export async function optionalAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const tab = tabSessionOf(req);
  const help = helpTokenOf(req);
  try {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.substring(7);
      const verified = await verifyAccessToken(token);
      // A view that is over is nobody (a lookup that fails: nobody, too).
      if (verified && !(await viewIsOver(req))) {
        req.viewAs = (await viewOf(req)) ?? undefined;
        req.userId = verified.id;
        const cached = await loadAuthProfile(verified.id, tab?.mode === "assist");
        // A suspended account or school is treated as anonymous here.
        const locked = cached?.suspended || cached?.suspendedHere || (!isPlatformStaff(cached?.role) && cached?.schoolActive === false);
        if (help !== null) {
          if (cached?.suspended || !(await applyHelp(req, null, verified.id, help))) {
            req.userId = undefined;
            req.userRole = undefined;
            req.schoolId = undefined;
            req.user = undefined;
            req.helpSession = undefined;
          }
        } else if (tab) {
          // A viewing (or School assist) tab: that school, or nobody at all.
          if (cached?.suspended || !(await applyViewSession(req, null, verified.id, cached, tab))) {
            req.userId = undefined;
            req.userRole = undefined;
            req.schoolId = undefined;
            req.user = undefined;
            req.viewSession = undefined;
            req.assistSession = undefined;
          }
        } else if (cached && !locked) {
          req.userRole = cached.role ?? undefined;
          req.schoolId = cached.schoolId ?? undefined;
          req.heldRoles = cached.roles;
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
  continueIn(req, next);
}

/** next(), with the rest of the request marked as School assist when it is (lib/assistContext.ts). */
function continueIn(req: AuthenticatedRequest, next: NextFunction): void {
  const s = req.assistSession;
  const h = req.helpSession;
  const go = (): void => {
    if (h) runInHelp({ sessionId: h.id, helpedId: h.helpedId, helperId: h.helperId, schoolId: h.schoolId }, () => next());
    else if (s) runInAssist({ sessionId: s.id, userId: s.userId, schoolId: s.schoolId }, () => next());
    else if (req.viewAs && req.userId) runInViewAs({ viewId: req.viewAs, viewedId: req.userId }, () => next());
    else next();
  };
  // Someone may have several roles in their school: what they do is recorded with the one they did it in.
  if (!s && req.userId && req.userRole && req.schoolId && !isPlatformStaff(req.userRole)) runAsRole({ userId: req.userId, role: req.userRole, studiesAsStudent: !!req.heldRoles?.includes("student") }, go);
  else go();
}

/** The request's path under /api, as Express read it to find the route (never the raw address: lib/plainUrl.ts). */
function apiPathOf(req: Request): string {
  const url = `${req.baseUrl}${req.path}`;
  return url.replace(/^\/api(?=\/|$)/i, "") || "/";
}
