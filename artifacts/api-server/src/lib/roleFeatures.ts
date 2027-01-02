import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";

/**
 * ROLE PERMISSION SWITCHES (Settings → Role Permissions)
 * ======================================================
 * Two kinds of switch, for teachers, students, staff and parents:
 *  - an AREA (chat, announcements, grades...): seeing it and using it to read.
 *    Without anything more it is view only.
 *  - an ACTION inside an area (announcements_post, chat_send, quizzes_take...):
 *    offered only to the roles that normally do it, or that a school may want
 *    to allow it (an EXTRA). An action counts only while its area is on.
 * So a student reads announcements and grades and has no switch to post or
 * change one: the routes refuse them whatever is saved here.
 *
 * The switches are rows of role_permissions (school_id, role, feature,
 * is_enabled). A missing row means the normal setting: on for the role's
 * usual work, off for an extra. Admins and platform staff have no switches.
 *
 * The decision is for the caller's role in the school the request is about
 * (req.userRole / req.schoolId, the active school): someone who teaches at
 * one school and studies at another follows each school's switches there.
 *
 * For ONE person in ONE of their roles it can differ from the school's
 * setting: what an admin chose when giving them the role
 * (school_member_privileges, several-roles.sql). That counts for them and for
 * that role only: someone who may use reminders as a teacher gains nothing as
 * a student.
 *
 * Enforced in requireAuth (middlewares/auth.ts) for every route in
 * FEATURE_ROUTES (a route under several features needs all of them on),
 * so a new route under a gated path is gated too. The web
 * app reads the caller's switches from GET /permissions/my and hides what is
 * off. The three "student_*" extras decide the fields a teacher sees of a
 * student (studentDetails below, read in routes/users.ts).
 */
export const GATED_ROLES = ["teacher", "student", "staff", "parent"] as const;
type GatedRole = (typeof GATED_ROLES)[number];
const T: GatedRole[] = ["teacher"];
const ALL: GatedRole[] = ["teacher", "student", "staff"];
const EVERYONE: GatedRole[] = ["teacher", "student", "staff", "parent"];
const LEARNERS: GatedRole[] = ["student", "staff"];

/**
 * Every switch, and the roles it is offered for (the Settings page shows a
 * switch only for these; a row for any other role is refused).
 * Not switchable, on purpose: signing in, the profile and its settings, the
 * dashboard, courses and their modules and lessons (the course itself),
 * notifications, search (its results follow these switches), payments,
 * tuition and receipts, the help center, switching school, and applying or
 * enrolling (open to guests too). Admins have no switches.
 */
const AREAS = {
  // Communication
  chat: ALL,
  forum: ALL,
  messages: EVERYONE,
  announcements: EVERYONE,
  // Teaching and learning
  assignments: ALL,
  quizzes: ALL,
  question_banks: T,
  resources: EVERYONE,
  video: ALL, // live classes
  attendance: EVERYONE,
  classmates: LEARNERS,
  // Grades and records
  grades: EVERYONE,
  certificates: ["student", "staff", "parent"] as GatedRole[],
  reports: T,
  // Tools
  calendar: EVERYONE,
  notes: ALL,
  reminders: T,
  ai_assistant: ["teacher", "staff"] as GatedRole[],
  sops: ["teacher", "staff"] as GatedRole[],
  terms: ["staff"] as GatedRole[],
  // Admissions
  applications: ALL,
} satisfies Record<string, GatedRole[]>;

/**
 * What someone may DO in an area (`of`; none: the course itself, which is
 * always there). `extra`: the roles that don't normally do it, for whom it is
 * off until the school allows it.
 */
const S: GatedRole[] = ["staff"];
const ACTIONS = {
  chat_send: { of: "chat", roles: ALL },
  chat_start: { of: "chat", roles: ALL },
  forum_post: { of: "forum", roles: ALL },
  messages_send: { of: "messages", roles: EVERYONE },
  announcements_post: { of: "announcements", roles: T },
  announcements_school: { of: "announcements", roles: ["teacher", "staff"], extra: ["teacher", "staff"] },
  course_content: { roles: T },
  assignments_submit: { of: "assignments", roles: LEARNERS },
  assignments_manage: { of: "assignments", roles: T },
  assignments_grade: { of: "assignments", roles: T },
  quizzes_take: { of: "quizzes", roles: LEARNERS },
  quizzes_manage: { of: "quizzes", roles: T },
  quizzes_grade: { of: "quizzes", roles: T },
  resources_share: { of: "resources", roles: ["teacher", "staff"] },
  video_start: { of: "video", roles: T },
  attendance_checkin: { of: "attendance", roles: LEARNERS },
  attendance_take: { of: "attendance", roles: T },
  grades_share: { of: "grades", roles: LEARNERS },
  notes_share: { of: "notes", roles: ALL },
  ai_assistant_actions: { of: "ai_assistant", roles: ["teacher", "staff"] },
  terms_manage: { of: "terms", roles: S },
  // What a teacher sees of their students on top of their areas.
  student_contact_info: { roles: T, extra: T },
  student_program_info: { roles: T, extra: T },
  student_attendance: { roles: T, extra: T },
} satisfies Record<string, { of?: keyof typeof AREAS; roles: GatedRole[]; extra?: GatedRole[] }>;

export type RoleFeature = keyof typeof AREAS | keyof typeof ACTIONS;
interface Switch { of?: RoleFeature; roles: readonly GatedRole[]; extra?: readonly GatedRole[] }
const SWITCHES = {
  ...Object.fromEntries(Object.entries(AREAS).map(([k, roles]) => [k, { roles }])),
  ...ACTIONS,
} as unknown as Record<RoleFeature, Switch>;
export const ROLE_FEATURES = Object.keys(SWITCHES) as RoleFeature[];

/** The area something is done in; none for an area itself. */
export const areaOf = (feature: RoleFeature): RoleFeature | undefined => SWITCHES[feature].of;

export function featureAppliesTo(feature: string, role: string): boolean {
  return Object.hasOwn(SWITCHES, feature) && (SWITCHES[feature as RoleFeature].roles as readonly string[]).includes(role);
}

/** The normal setting: on, except an extra. */
const normally = (feature: RoleFeature, role: string): boolean => !(SWITCHES[feature].extra as readonly string[] | undefined)?.includes(role);

/** Every switch of every role with its normal setting, for the Settings page. */
export const permissionList = () =>
  Object.fromEntries(GATED_ROLES.map((role) => [role, ROLE_FEATURES.filter((f) => featureAppliesTo(f, role)).map((f) => ({ feature: f, of: SWITCHES[f].of ?? null, normal: normally(f, role) }))]));

export const STUDENT_DETAILS = ["student_contact_info", "student_program_info", "student_attendance"] as const;
export type StudentDetail = (typeof STUDENT_DETAILS)[number];

/** Is this a switch of that role (Settings, Role Permissions, or one person's own)? */
export const switchExists = (role: unknown, feature: unknown): role is GatedRole =>
  typeof role === "string" && typeof feature === "string" && featureAppliesTo(feature, role);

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

  // ── What may be done there. Taking back something of one's own (deleting
  // a message, a comment, a note, an announcement) belongs to the area.
  { feature: "chat_send", path: /^\/chat\/channels\/[^/]+\/(messages|attachments)$/, methods: ["POST"] },
  { feature: "chat_send", path: /^\/chat\/messages\/[^/]+(\/reactions)?$/, methods: ["POST", "PATCH"] },
  { feature: "chat_start", path: /^\/chat\/channels$/, methods: ["POST"] },
  // POST /video/chat-calls starts a call or joins the running one: routes/video.ts tells which.
  { feature: "forum_post", path: /^\/forum\//, methods: ["POST"] },
  { feature: "messages_send", path: /^\/messages$/, methods: ["POST"] },
  // POST /announcements: which of the two depends on the body (routes/announcements.ts).
  { feature: "course_content", path: /^\/courses\/[^/]+$/, methods: ["PATCH"] },
  { feature: "course_content", path: /^\/courses\/[^/]+\/modules(\/|$)/, methods: ["POST", "PUT"] },
  { feature: "course_content", path: /^\/(modules|module-items|lessons)\/(?!.*\/complete$)/, methods: ["POST", "PUT", "PATCH", "DELETE"] },
  { feature: "assignments_submit", path: /^\/assignments\/[^/]+\/submissions(\/upload)?$/, methods: ["POST"] },
  { feature: "assignments_manage", path: /^\/courses\/[^/]+\/assignments$/, methods: ["POST"] },
  { feature: "assignments_manage", path: /^\/assignments\/[^/]+$/, methods: ["PATCH", "DELETE"] },
  { feature: "assignments_grade", path: /^\/submissions\/[^/]+\/grade$/ },
  { feature: "assignments_grade", path: /^\/assignments\/[^/]+\/extensions\/[^/]+$/, methods: ["PUT", "DELETE"] },
  { feature: "assignments_grade", path: /^\/bulk\/(submissions\/grade|assignments\/[^/]+\/extensions)$/ },
  // Starting a quiz (quizzes_take) is asked in routes/quizzes.ts: one under way can still be opened and finished.
  { feature: "quizzes_manage", path: /^\/quizzes$/, methods: ["POST"] },
  { feature: "quizzes_manage", path: /^\/quizzes\/[^/]+(\/(questions|publish|bank-questions|draws)(\/.*)?)?$/, methods: ["POST", "PUT", "PATCH", "DELETE"] },
  { feature: "quizzes_grade", path: /^\/quizzes\/[^/]+\/attempts\/[^/]+\/grade$/ },
  { feature: "resources_share", path: /^\/courses\/[^/]+\/resources(\/|$)/, methods: ["POST", "PATCH", "DELETE"] },
  { feature: "resources_share", path: /^\/school-resources$/, methods: ["POST"] },
  { feature: "video_start", path: /^\/video\/sessions$/, methods: ["POST"] },
  { feature: "video_start", path: /^\/courses\/[^/]+\/live-settings$/, methods: ["PUT"] },
  { feature: "attendance_checkin", path: /^\/attendance\/checkin$/, methods: ["POST"] },
  { feature: "attendance_take", path: /^\/courses\/[^/]+\/attendance\/(roll|sessions|schedule)$/, methods: ["POST", "PUT"] },
  { feature: "grades_share", path: /^\/transcripts\/shares$/, methods: ["POST"] },
  { feature: "notes_share", path: /^\/notes\/[^/]+\/share$/, methods: ["POST"] },
  { feature: "ai_assistant_actions", path: /^\/agent\/execute-action$/ },
  { feature: "terms_manage", path: /^\/terms(\/|$)/, methods: ["POST", "PATCH", "PUT", "DELETE"] },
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
const cache = new Map<string, { at: number; set: Map<string, boolean> }>();

// A read under way during a change holds the old switches: never stored (lib/profileCache.ts).
let invalidations = 0;

export function invalidateRoleFeatures(schoolId: string): void {
  invalidations++;
  cache.delete(schoolId);
}

/** What the school saved: "role:feature" -> on or off. Throws when the lookup fails. */
async function schoolSwitches(schoolId: string): Promise<Map<string, boolean>> {
  const hit = cache.get(schoolId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.set;
  const mark = invalidations;
  const { data, error } = await supabaseAdmin.from("role_permissions").select("role, feature, is_enabled").eq("school_id", schoolId);
  if (error) throw new Error(error.message);
  const set = new Map((data ?? []).filter((r) => r.feature && typeof r.is_enabled === "boolean").map((r) => [`${r.role}:${r.feature}`, r.is_enabled as boolean]));
  if (mark === invalidations) cache.set(schoolId, { at: Date.now(), set });
  return set;
}

/** "This table isn't there": several-roles.sql has not run, nobody has a choice of their own. */
const missingPrivileges = (err: { code?: string } | null) => !!err && (err.code === "42P01" || err.code === "PGRST205");

const personal = new Map<string, { at: number; own: Map<string, boolean> }>();
const PERSONAL_MAX = 20_000;

export function invalidatePersonalFeatures(schoolId: string, userId: string): void {
  invalidations++;
  personal.delete(`${schoolId}:${userId}`);
}

/** What was chosen for this person here: "role:feature" -> on or off. Throws when the lookup fails. */
async function chosenFor(schoolId: string, userId: string | null | undefined): Promise<Map<string, boolean>> {
  if (!userId) return new Map();
  const key = `${schoolId}:${userId}`;
  const hit = personal.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.own;
  const mark = invalidations;
  const { data, error } = await supabaseAdmin.from("school_member_privileges").select("role, feature, is_enabled").eq("school_id", schoolId).eq("user_id", userId);
  if (error && !missingPrivileges(error)) throw new Error(error.message);
  const own = new Map((error ? [] : data ?? []).map((r) => [`${r.role}:${r.feature}`, r.is_enabled === true]));
  if (mark === invalidations) {
    if (personal.size >= PERSONAL_MAX) personal.clear();
    personal.set(key, { at: Date.now(), own });
  }
  return own;
}

/** Which details of their students this teacher sees. */
export async function studentDetails(schoolId: string, teacherId: string | null | undefined): Promise<Record<StudentDetail, boolean>> {
  const [school, own] = await Promise.all([schoolSwitches(schoolId), chosenFor(schoolId, teacherId)]);
  const on = (f: RoleFeature) => isOn(school, own, "teacher", f);
  // A student's attendance only while Attendance itself is on for them.
  return Object.fromEntries(STUDENT_DETAILS.map((d) => [d, on(d) && (d !== "student_attendance" || on("attendance"))])) as Record<StudentDetail, boolean>;
}

export interface Privilege { feature: string; school: boolean; own: boolean | null }

/** Every switch of each role: how the school has it, and what was chosen for this person (null: nothing, they follow the school). */
export async function privilegesOf(schoolId: string, userId: string): Promise<Record<GatedRole, Privilege[]>> {
  const [school, own] = await Promise.all([schoolSwitches(schoolId), chosenFor(schoolId, userId)]);
  return Object.fromEntries(GATED_ROLES.map((role) => [role, ROLE_FEATURES.filter((f) => featureAppliesTo(f, role)).map((feature) => ({
    feature,
    school: school.get(`${role}:${feature}`) ?? normally(feature, role),
    own: own.get(`${role}:${feature}`) ?? null,
  }))])) as Record<GatedRole, Privilege[]>;
}

const isGatedRole = (role: string | null | undefined): role is (typeof GATED_ROLES)[number] =>
  !!role && (GATED_ROLES as readonly string[]).includes(role);

/** On for this person in this role: their own setting, else the school's, else the normal one; an action only while its area is on. */
function isOn(school: Map<string, boolean>, own: Map<string, boolean>, role: string, feature: RoleFeature): boolean {
  const key = `${role}:${feature}`;
  if (!(own.get(key) ?? school.get(key) ?? normally(feature, role))) return false;
  const area = SWITCHES[feature].of;
  return !area || !featureAppliesTo(area, role) || isOn(school, own, role, area);
}

/** The caller's switches in a school: true for whatever is not a switch of their role. */
export async function featuresFor(schoolId: string | null | undefined, role: string | null | undefined, userId: string | null | undefined): Promise<Record<RoleFeature, boolean>> {
  const all = Object.fromEntries(ROLE_FEATURES.map((f) => [f, true])) as Record<RoleFeature, boolean>;
  if (!schoolId || !isGatedRole(role)) return all;
  const [school, own] = await Promise.all([schoolSwitches(schoolId), chosenFor(schoolId, userId)]);
  for (const f of ROLE_FEATURES) all[f] = !featureAppliesTo(f, role) || isOn(school, own, role, f);
  return all;
}

export async function roleFeatureAllowed(schoolId: string | null | undefined, role: string | null | undefined, feature: RoleFeature, userId: string | null | undefined): Promise<boolean> {
  if (!schoolId || !isGatedRole(role) || !featureAppliesTo(feature, role)) return true;
  const [school, own] = await Promise.all([schoolSwitches(schoolId), chosenFor(schoolId, userId)]);
  return isOn(school, own, role, feature);
}

/**
 * Those of these people for whom any of `features` is closed in EVERY role
 * they hold here (`roles`: the ones to look at, per person): there is nowhere
 * they could open it. Throws when it can't be told.
 */
export async function peopleWithout(schoolId: string, features: readonly RoleFeature[], people: ReadonlyMap<string, readonly string[]>): Promise<Set<string>> {
  const out = new Set<string>();
  const school = await schoolSwitches(schoolId);
  const own = new Map<string, Map<string, boolean>>();
  const ids = [...people.keys()];
  for (let i = 0; i < ids.length; i += 150) {
    // These features only: a person has at most one row per role for each.
    const { data, error } = await supabaseAdmin.from("school_member_privileges").select("user_id, role, feature, is_enabled")
      .eq("school_id", schoolId).in("feature", [...features]).in("user_id", ids.slice(i, i + 150));
    if (error && missingPrivileges(error)) break;
    if (error) throw new Error(error.message);
    for (const r of data ?? []) {
      const id = r.user_id as string;
      if (!own.has(id)) own.set(id, new Map());
      own.get(id)!.set(`${r.role}:${r.feature}`, r.is_enabled === true);
    }
  }
  const none = new Map<string, boolean>();
  for (const [id, roles] of people) {
    if (!roles.length) continue;
    const open = roles.some((role) => !isGatedRole(role) || !features.some((f) => featureAppliesTo(f, role) && !isOn(school, own.get(id) ?? none, role, f)));
    if (!open) out.add(id);
  }
  return out;
}

/** The 403 body for a feature the school switched off for the caller's role. */
export function featureOffBody(feature: RoleFeature): Record<string, unknown> {
  if (!Object.hasOwn(AREAS, feature)) return { error: "Your school doesn't allow this for your role.", code: "action_off", feature };
  return { error: "Your school has turned this feature off for your role.", code: "feature_off", feature };
}

/**
 * For a route that reaches a feature from outside its own path (the AI
 * assistant posting an announcement, a dashboard tile): false when the
 * school switched the feature off for the caller's role in the school the
 * request is about. A failed lookup counts as off (never let it through).
 */
export async function callerMayUse(req: { schoolId?: string; userRole?: string; userId?: string }, feature: RoleFeature): Promise<boolean> {
  try {
    return await roleFeatureAllowed(req.schoolId, req.userRole, feature, req.userId);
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
  userId: string | null | undefined,
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  if (!schoolId || !isGatedRole(role)) return null;
  const features = featuresOfRequest(method, path).filter((f) => featureAppliesTo(f, role));
  if (!features.length) return null;
  let school: Map<string, boolean>;
  let own: Map<string, boolean>;
  try {
    [school, own] = await Promise.all([schoolSwitches(schoolId), chosenFor(schoolId, userId)]);
  } catch (err) {
    logger.error({ err: (err as Error).message }, "[role-features] lookup failed");
    return { status: 503, body: { error: "Service temporarily unavailable. Please try again." } };
  }
  const feature = features.find((f) => !isOn(school, own, role, f));
  if (!feature) return null;
  return { status: 403, body: featureOffBody(feature) };
}
