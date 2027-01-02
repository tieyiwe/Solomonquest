/**
 * Platform console permissions, mirrored from the API's
 * lib/platformPermissions.ts (the server enforces them; this only decides
 * what the console shows). Labels and descriptions are translated:
 * superAdmin.team.perm.<id>.label / .desc, superAdmin.team.area.<area>,
 * superAdmin.team.risk.<risk>.
 *
 * A super admin has every permission. A platform supervisor has what a
 * super admin granted (plus the read permissions those imply), which /auth/me
 * returns as `platformPermissions`.
 */
export type PlatformRisk = "low" | "medium" | "high" | "critical";
export type PlatformArea = "overview" | "schools" | "billing" | "users" | "system";

export interface PlatformPermissionDef {
  id: string;
  area: PlatformArea;
  risk: PlatformRisk;
  implies?: string[];
}

export const PLATFORM_PERMISSIONS: PlatformPermissionDef[] = [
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

export const PLATFORM_AREAS: PlatformArea[] = ["overview", "schools", "billing", "users", "system"];
export const DEFAULT_SUPERVISOR_PERMISSIONS = ["schools.toggle_active"];

/** Granted ids plus what they imply. */
export function withImplied(granted: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const id of granted) {
    out.add(id);
    for (const dep of PLATFORM_PERMISSIONS.find((p) => p.id === id)?.implies ?? []) out.add(dep);
  }
  return out;
}

/** Permission ids that grant `id` by implication (e.g. schools.view <- schools.toggle_active). */
export function impliedBy(id: string, granted: Iterable<string>): string[] {
  const set = new Set(granted);
  return PLATFORM_PERMISSIONS.filter((p) => set.has(p.id) && (p.implies ?? []).includes(id)).map((p) => p.id);
}

export const RISK_CLASSES: Record<PlatformRisk, string> = {
  low: "bg-muted text-muted-foreground",
  medium: "bg-primary/10 text-primary",
  high: "bg-warning/15 text-warning",
  critical: "bg-destructive/10 text-destructive",
};
