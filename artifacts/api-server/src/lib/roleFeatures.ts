import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";

/**
 * ROLE PERMISSION SWITCHES (Settings → Role Permissions)
 * ======================================================
 * A school can switch a feature off for its teachers, students or staff.
 * The switches are rows of role_permissions (school_id, role, feature,
 * is_enabled); a missing row means ON, so a school that never touched them
 * works as before. Admins, parents and platform staff are never blocked.
 *
 * The decision is for the caller's role in the school the request is about
 * (req.userRole / req.schoolId, the active school): someone who teaches at
 * one school and studies at another follows each school's switches there.
 *
 * Enforced in requireAuth (middlewares/auth.ts) for every route in
 * FEATURE_ROUTES (a route under several features needs all of them on),
 * so a new route under a gated path is gated too. The web
 * app reads the caller's switches from GET /permissions/my and hides what is
 * off. The three "student_*" switches are a different kind (fields a teacher
 * may see on a student card, off by default) and are read in routes/users.ts.
 */
export const GATED_ROLES = ["teacher", "student", "staff"] as const;
type GatedRole = (typeof GATED_ROLES)[number];
const T: GatedRole[] = ["teacher"];
const ALL: GatedRole[] = ["teacher", "student", "staff"];
const LEARNERS: GatedRole[] = ["student", "staff"];

/**
 * Every switch, and the roles it is offered for (the Settings page shows a
 * switch only for these; a row for any other role is refused).
 * Not switchable, on purpose: signing in, the profile and its settings, the
 * dashboard, courses and their modules and lessons (the course itself),
 * notifications, search (its results follow these switches), payments,
 * tuition and receipts, the help center, switching school, and applying or
 * enrolling (open to guests too). Parents and admins have no switches.
 */
export const FEATURE_ROLES = {
  // Communication
  chat: ALL,
  forum: ALL,
  messages: ALL,
  announcements: ALL,
  // Teaching and learning
  assignments: ALL,
  quizzes: ALL,
  question_banks: T,
  resources: ALL,
  video: ALL, // live classes
  attendance: ALL,
  classmates: LEARNERS,
  // Grades and records
  grades: ALL,
  certificates: LEARNERS,
  reports: T,
  // Tools
  calendar: ALL,
  notes: ALL,
  reminders: T,
  ai_assistant: ["teacher", "staff"] as GatedRole[],
  sops: ["teacher", "staff"] as GatedRole[],
  terms: ["staff"] as GatedRole[],
  // Admissions
  applications: ALL,
} satisfies Record<string, GatedRole[]>;
export type RoleFeature = keyof typeof FEATURE_ROLES;
export const ROLE_FEATURES = Object.keys(FEATURE_ROLES) as RoleFeature[];

export function featureAppliesTo(feature: string, role: string): boolean {
  const roles = (FEATURE_ROLES as Record<string, GatedRole[]>)[feature];
  return !!roles && (roles as string[]).includes(role);
}

type Rule = { feature: RoleFeature; path: RegExp; methods?: string[] };
/** Paths under /api (lower-cased, no trailing slash). A request may belong to several features. */
const FEATURE_ROUTES: Rule[] = [
  { feature: "chat", path: /^\/chat(\/|$)/ },
  { feature: "chat", path: /^\/video\/chat-calls(\/|$)/ },
  { feature: "forum", path: /^\/forum(\/|$)/ },
  { feature: "messages", path: /^\/messages(\/|$)/ },
  { feature: "announcements", path: /^\/announcements(\/|$)/ },
  { feature: "assignments", path: /^\/assignments(\/|$)/ },
  { feature: "assignments", path: /^\/courses\/[^/]+\/assignments(\/|$)/ },
  { feature: "assignments", path: /^\/submissions\/[^/]+\/(grade|file)$/ },
  // Bulk actions run the single-item handlers without requireAuth
  // (lib/bulkInvoke.ts), so the bulk paths are listed themselves.
  { feature: "assignments", path: /^\/bulk\/submissions\/grade$/ },
  { feature: "assignments", path: /^\/bulk\/assignments\/[^/]+\/extensions$/ },
  { feature: "quizzes", path: /^\/quizzes(\/|$)/ },
  { feature: "question_banks", path: /^\/question-banks(\/|$)/ },
  { feature: "question_banks", path: /^\/quizzes\/[^/]+\/(bank-questions|draws)(\/|$)/ },
  { feature: "resources", path: /^\/courses\/[^/]+\/resources(\/|$)/ },
  { feature: "resources", path: /^\/school-resources(\/|$)/ },
  { feature: "video", path: /^\/video(\/|$)/ },
  { feature: "video", path: /^\/video-links(\/|$)/ },
  { feature: "video", path: /^\/courses\/[^/]+\/live-settings$/ },
  { feature: "attendance", path: /^\/courses\/[^/]+\/attendance(\/|$)/ },
  { feature: "attendance", path: /^\/attendance(\/|$)/ },
  { feature: "attendance", path: /^\/students\/[^/]+\/attendance$/ },
  { feature: "classmates", path: /^\/courses\/[^/]+\/students$/, methods: ["GET"] },
  { feature: "grades", path: /^\/submissions$/, methods: ["GET"] },
  { feature: "grades", path: /^\/gradebook(\/left)?$/ },
  { feature: "grades", path: /^\/transcript\/[^/]+$/ },
  { feature: "grades", path: /^\/transcripts\/(release|shares)(\/|$)/ },
  { feature: "grades", path: /^\/grades\/recent$/ },
  { feature: "grades", path: /^\/students\/[^/]+\/progress-report$/ },
  { feature: "certificates", path: /^\/certificates(?!\/verify(\/|$))(\/|$)/ },
  { feature: "reports", path: /^\/at-risk(\/|$)/ },
  { feature: "reports", path: /^\/analytics\/teacher$/ },
  { feature: "calendar", path: /^\/calendar$/ },
  { feature: "notes", path: /^\/notes(\/|$)/ },
  { feature: "reminders", path: /^\/reminders(\/|$)/ },
  { feature: "ai_assistant", path: /^\/agent(\/|$)/ },
  { feature: "sops", path: /^\/sops(\/|$)/ },
  { feature: "terms", path: /^\/terms(\/|$)/ },
  // Members only ever read their own applications here (reviewing is
  // admin-only); applying to a school (POST) is never blocked.
  { feature: "applications", path: /^\/applications$/, methods: ["GET"] },
];

/** The features a request belongs to (often none). `path` is relative to /api. */
export function featuresOfRequest(method: string, path: string): RoleFeature[] {
  const p = (path.split("?")[0] || "/").toLowerCase().replace(/\/+$/, "") || "/";
  const m = method.toUpperCase();
  const out = new Set<RoleFeature>();
  for (const r of FEATURE_ROUTES) {
    if (r.methods && !r.methods.includes(m)) continue;
    if (r.path.test(p)) out.add(r.feature);
  }
  return [...out];
}

const TTL_MS = 15_000;
const cache = new Map<string, { at: number; off: Set<string> }>();

// A read under way during a change holds the old switches: never stored (lib/profileCache.ts).
let invalidations = 0;

export function invalidateRoleFeatures(schoolId: string): void {
  invalidations++;
  cache.delete(schoolId);
}

/** "role:feature" pairs switched off in this school. Throws when the lookup fails. */
async function switchedOff(schoolId: string): Promise<Set<string>> {
  const hit = cache.get(schoolId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.off;
  const mark = invalidations;
  const { data, error } = await supabaseAdmin
    .from("role_permissions")
    .select("role, feature, is_enabled")
    .eq("school_id", schoolId)
    .eq("is_enabled", false);
  if (error) throw new Error(error.message);
  const off = new Set((data ?? []).filter((r) => r.feature).map((r) => `${r.role}:${r.feature}`));
  if (mark === invalidations) cache.set(schoolId, { at: Date.now(), off });
  return off;
}

const isGatedRole = (role: string | null | undefined): role is (typeof GATED_ROLES)[number] =>
  !!role && (GATED_ROLES as readonly string[]).includes(role);

/** The caller's switches in a school: every feature true unless the school turned it off for their role. */
export async function featuresFor(schoolId: string | null | undefined, role: string | null | undefined): Promise<Record<RoleFeature, boolean>> {
  const all = Object.fromEntries(ROLE_FEATURES.map((f) => [f, true])) as Record<RoleFeature, boolean>;
  if (!schoolId || !isGatedRole(role)) return all;
  const off = await switchedOff(schoolId);
  for (const f of ROLE_FEATURES) all[f] = !featureAppliesTo(f, role) || !off.has(`${role}:${f}`);
  return all;
}

export async function roleFeatureAllowed(schoolId: string | null | undefined, role: string | null | undefined, feature: RoleFeature): Promise<boolean> {
  if (!schoolId || !isGatedRole(role) || !featureAppliesTo(feature, role)) return true;
  return !(await switchedOff(schoolId)).has(`${role}:${feature}`);
}

/** The roles for which any of these features is switched off in the school. Throws when it can't be told. */
export async function rolesWithout(schoolId: string, features: readonly RoleFeature[]): Promise<Set<string>> {
  const off = await switchedOff(schoolId);
  return new Set(GATED_ROLES.filter((role) => features.some((f) => featureAppliesTo(f, role) && off.has(`${role}:${f}`))));
}

/** The 403 body for a feature the school switched off for the caller's role. */
export function featureOffBody(feature: RoleFeature): Record<string, unknown> {
  return { error: "Your school has turned this feature off for your role.", code: "feature_off", feature };
}

/**
 * For a route that reaches a feature from outside its own path (the AI
 * assistant posting an announcement, a dashboard tile): false when the
 * school switched the feature off for the caller's role in the school the
 * request is about. A failed lookup counts as off (never let it through).
 */
export async function callerMayUse(req: { schoolId?: string; userRole?: string }, feature: RoleFeature): Promise<boolean> {
  try {
    return await roleFeatureAllowed(req.schoolId, req.userRole, feature);
  } catch (err) {
    logger.error({ err: (err as Error).message }, "[role-features] lookup failed");
    return false;
  }
}

/**
 * Null when the request may go on, else the 403 body. A failed lookup
 * refuses (503) rather than letting a switched-off feature through.
 */
export async function roleFeatureRefusal(
  method: string,
  path: string,
  schoolId: string | null | undefined,
  role: string | null | undefined,
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  if (!schoolId || !isGatedRole(role)) return null;
  const features = featuresOfRequest(method, path).filter((f) => featureAppliesTo(f, role));
  if (!features.length) return null;
  let off: Set<string>;
  try {
    off = await switchedOff(schoolId);
  } catch (err) {
    logger.error({ err: (err as Error).message }, "[role-features] lookup failed");
    return { status: 503, body: { error: "Service temporarily unavailable. Please try again." } };
  }
  const feature = features.find((f) => off.has(`${role}:${f}`));
  if (!feature) return null;
  return { status: 403, body: featureOffBody(feature) };
}
