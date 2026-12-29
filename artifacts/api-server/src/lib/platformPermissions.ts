import { type Response, type NextFunction } from "express";
import { supabaseAdmin } from "./supabase";
import { TtlCache } from "./ttlCache";
import { logger } from "./logger";
import { again, must } from "./must";
import type { AuthenticatedRequest } from "../middlewares/auth";

/**
 * PLATFORM SUPERVISORS (platform-supervisor.sql)
 * ==============================================
 * Role hierarchy: super_admin > platform_supervisor > school admin.
 *
 * A platform supervisor ("platform admin") belongs to no school. They use the
 * platform console (/super_admin) and can do only what a super admin has
 * granted them, one permission at a time. A super admin always has every
 * permission and can undo anything a supervisor did.
 *
 * GRANTABLE PERMISSIONS (id → the console routes it opens)
 * ---------------------------------------------------------
 *  dashboard.view            low       GET  /super-admin/dashboard
 *  analytics.view            low       GET  /super-admin/analytics, /super-admin/analytics/schools
 *  schools.view              low       GET  /super-admin/schools, /super-admin/schools/:id
 *  schools.toggle_active     medium    PATCH /super-admin/schools/:id/toggle-active   (DEFAULT)
 *  schools.features          medium    PATCH /super-admin/schools/:id/features
 *  schools.archive           critical  POST /super-admin/schools/:id/delete,
 *                                      POST /super-admin/schools/:id/execute-deletion
 *                                      (archive = restorable for 30 days)
 *  schools.view_inside       high      POST /super-admin/schools/:id/view: "View school
 *                                      (read only)", the school's admin pages as its admin
 *                                      sees them, nothing can be changed (lib/viewSession.ts)
 *  school_requests.review    high      GET /school-requests, POST /school-requests/:id/approve|reject
 *  deletion_requests.review  high      GET /super-admin/deletion-requests, POST .../approve|reject
 *  domains.manage            medium    GET /super-admin/domain-requests, POST .../custom-domain/approve
 *  archive.restore           medium    GET /super-admin/archive, POST /super-admin/archive/:id/restore
 *  subscriptions.view        low       GET /super-admin/subscriptions
 *  subscriptions.manage      high      PATCH /super-admin/schools/:id/subscription
 *  usage.view                medium    GET /super-admin/usage, /super-admin/usage/schools/:id/users
 *  users.view                medium    GET /super-admin/users
 *  users.suspend             high      PATCH /super-admin/users/:id/suspend   (never a super admin or supervisor)
 *  users.change_role         critical  PATCH /super-admin/users/:id/role      (never to/from super admin or supervisor)
 *  audit_log.view            medium    GET /super-admin/audit-log
 *  platform_settings.manage  high      GET/PUT /super-admin/platform-settings (only the console's known keys)
 *
 * Some permissions imply a read permission they cannot work without (you
 * can't deactivate a school you can't list): see `implies`.
 *
 * NEVER GRANTABLE (super admin only, requireSuperAdmin)
 * -----------------------------------------------------
 *  - inviting, editing, suspending or removing supervisors and their
 *    permissions (/super-admin/platform-team/*)
 *  - making anyone a super admin or a supervisor; acting on a super admin
 *    or another supervisor
 *  - deleting users permanently (DELETE /super-admin/users/:id)
 *  - permanent school deletes (quick delete, archive delete-permanently)
 *  - advanced settings, integrations and test email (/super-admin/advanced-settings*)
 *  - storage orphan cleanup (permanent file deletes)
 *  - "View as" (impersonation): it would hand out school-admin powers
 *  - creating a school directly, changing a school's active flag outside
 *    the console route (POST /schools/create, PATCH /schools/:id isActive)
 */

export type PlatformRisk = "low" | "medium" | "high" | "critical";
export type PlatformArea = "overview" | "schools" | "billing" | "users" | "system";

export interface PlatformPermissionDef {
  id: string;
  area: PlatformArea;
  risk: PlatformRisk;
  /** Read permissions this one needs to be usable (granted along with it). */
  implies?: string[];
}

export const PLATFORM_PERMISSIONS: readonly PlatformPermissionDef[] = [
  { id: "dashboard.view", area: "overview", risk: "low" },
  { id: "analytics.view", area: "overview", risk: "low" },
  { id: "schools.view", area: "schools", risk: "low" },
  { id: "schools.toggle_active", area: "schools", risk: "medium", implies: ["schools.view"] },
  { id: "schools.features", area: "schools", risk: "medium", implies: ["schools.view"] },
  { id: "schools.archive", area: "schools", risk: "critical", implies: ["schools.view"] },
  { id: "schools.view_inside", area: "schools", risk: "high", implies: ["schools.view"] },
  { id: "school_requests.review", area: "schools", risk: "high" },
  { id: "deletion_requests.review", area: "schools", risk: "high" },
  { id: "domains.manage", area: "schools", risk: "medium" },
  { id: "archive.restore", area: "schools", risk: "medium" },
  { id: "subscriptions.view", area: "billing", risk: "low" },
  { id: "subscriptions.manage", area: "billing", risk: "high", implies: ["subscriptions.view"] },
  { id: "usage.view", area: "billing", risk: "medium" },
  { id: "users.view", area: "users", risk: "medium" },
  { id: "users.suspend", area: "users", risk: "high", implies: ["users.view"] },
  { id: "users.change_role", area: "users", risk: "critical", implies: ["users.view"] },
  { id: "audit_log.view", area: "system", risk: "medium" },
  { id: "platform_settings.manage", area: "system", risk: "high" },
];

export const PLATFORM_PERMISSION_IDS: readonly string[] = PLATFORM_PERMISSIONS.map((p) => p.id);
const BY_ID = new Map(PLATFORM_PERMISSIONS.map((p) => [p.id, p]));

/** What a new supervisor gets: activate / deactivate a school. */
export const DEFAULT_SUPERVISOR_PERMISSIONS: readonly string[] = ["schools.toggle_active"];

export function isPlatformPermission(id: unknown): id is string {
  return typeof id === "string" && BY_ID.has(id);
}

/** Only known ids, de-duplicated, in catalogue order. */
export function normalizePermissions(ids: unknown): string[] {
  const wanted = new Set(Array.isArray(ids) ? ids.filter(isPlatformPermission) : []);
  return PLATFORM_PERMISSION_IDS.filter((id) => wanted.has(id));
}

/** Granted ids plus what they imply. */
export function effectivePermissions(granted: readonly string[]): string[] {
  const out = new Set<string>();
  for (const id of granted) {
    const def = BY_ID.get(id);
    if (!def) continue;
    out.add(id);
    for (const dep of def.implies ?? []) out.add(dep);
  }
  return PLATFORM_PERMISSION_IDS.filter((id) => out.has(id));
}

/** True when the error means platform-supervisor.sql has not been run. */
export function isMissingSupervisorTable(err: { message?: string; code?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === "42P01" || err.code === "PGRST205" || /platform_supervisor_permissions/.test(err.message ?? "");
}

// Short cache so every console request isn't a DB read; every change through
// the API invalidates it, so a revoke applies on this instance at once (and
// on any other instance within 10 seconds).
const permCache = new TtlCache<string[]>(10_000, 500);

export function invalidateSupervisorPermissions(userId: string): void {
  permCache.invalidate(`perm:${userId}`);
}

/** The supervisor's granted permission ids (not expanded). [] when none or the table is missing. */
export async function getGrantedPermissions(userId: string): Promise<string[]> {
  // wrap(): a lookup that started before a change never caches its stale result.
  return permCache.wrap(`perm:${userId}`, async () => {
    const { data, error } = await supabaseAdmin
      .from("platform_supervisor_permissions")
      .select("permissions")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) {
      if (!isMissingSupervisorTable(error)) logger.warn({ err: error.message }, "[platform] permission lookup failed");
      throw error; // not cached; the caller treats it as "no permissions"
    }
    return normalizePermissions((data as { permissions?: unknown } | null)?.permissions);
  }).catch(() => []);
}

/** The caller's effective platform permissions: everything for a super admin, granted (+implied) for a supervisor, else none. */
export async function platformPermissionsFor(userId: string | undefined, role: string | undefined | null): Promise<string[]> {
  if (role === "super_admin") return [...PLATFORM_PERMISSION_IDS];
  if (role !== "platform_supervisor" || !userId) return [];
  return effectivePermissions(await getGrantedPermissions(userId));
}

export const PLATFORM_STAFF_ROLES = new Set(["super_admin", "platform_supervisor"]);

/** Super admin only. Supervisors and everyone else get 403. */
export function requireSuperAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (req.userRole !== "super_admin") {
    res.status(403).json({ error: "Super admin access required" });
    return;
  }
  next();
}

/**
 * Super admin always; a platform supervisor only with `permission` granted
 * (directly or implied). Read fresh (10s cache, invalidated on change).
 */
export function requirePlatformPermission(permission: string) {
  if (!BY_ID.has(permission)) throw new Error(`Unknown platform permission: ${permission}`);
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    if (req.userRole === "super_admin") {
      next();
      return;
    }
    if (req.userRole !== "platform_supervisor" || !req.userId) {
      res.status(403).json({ error: "Super admin access required" });
      return;
    }
    try {
      const effective = effectivePermissions(await getGrantedPermissions(req.userId));
      if (!effective.includes(permission)) {
        res.status(403).json({ error: "A super admin hasn't given you this permission.", code: "platform_permission_required", permission });
        return;
      }
      next();
    } catch {
      res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
    }
  };
}

/** Super admins plus supervisors holding `permission` (for notifications: a suspended account gets none, deliver() sees to it). */
export async function platformStaffWith(permission: string): Promise<string[]> {
  const supers = await again(async () => must(await supabaseAdmin.from("profiles").select("id").eq("role", "super_admin")));
  const ids = new Set((supers ?? []).map((p) => p.id as string));
  const { data: sups } = await supabaseAdmin
    .from("profiles")
    .select("id, is_suspended")
    .eq("role", "platform_supervisor");
  const supIds = (sups ?? []).filter((p) => p.is_suspended !== true).map((p) => p.id as string);
  if (supIds.length) {
    const { data: rows, error } = await supabaseAdmin
      .from("platform_supervisor_permissions")
      .select("user_id, permissions")
      .in("user_id", supIds);
    if (!error) {
      for (const r of rows ?? []) {
        if (effectivePermissions(normalizePermissions((r as { permissions?: unknown }).permissions)).includes(permission)) {
          ids.add((r as { user_id: string }).user_id);
        }
      }
    }
  }
  return [...ids];
}
