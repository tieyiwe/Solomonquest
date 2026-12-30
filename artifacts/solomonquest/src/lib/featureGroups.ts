import { t } from "@/i18n";

/**
 * Every Role Permissions switch, as the Settings page and the "Roles and
 * privileges" dialog show them. Mirrors api-server lib/roleFeatures.ts, which
 * enforces them (tests/realstack/suites/role-permissions compares the two).
 * An AREA is seeing something; its ACTIONS are what may be done there, offered
 * only to the roles they are for. `extra`: roles it is off for until allowed.
 */
export const GATED_ROLES = ["teacher", "student", "staff", "parent"] as const;
export type GatedRole = (typeof GATED_ROLES)[number];
export const isGatedRole = (r: string | null | undefined): r is GatedRole => (GATED_ROLES as readonly string[]).includes(r ?? "");
type Roles = readonly GatedRole[];

const T: Roles = ["teacher"];
const ALL: Roles = ["teacher", "student", "staff"];
const EVERYONE: Roles = GATED_ROLES;
const LEARNERS: Roles = ["student", "staff"];
const WORKERS: Roles = ["teacher", "staff"];

export const AREAS = {
  chat: ALL, forum: ALL, messages: EVERYONE, announcements: EVERYONE,
  assignments: ALL, quizzes: ALL, question_banks: T, resources: EVERYONE, video: ALL, attendance: EVERYONE, classmates: LEARNERS,
  grades: EVERYONE, certificates: ["student", "staff", "parent"] as Roles, reports: T,
  calendar: EVERYONE, notes: ALL, reminders: T, ai_assistant: WORKERS, sops: WORKERS, terms: ["staff"] as Roles,
  applications: ALL,
} satisfies Record<string, Roles>;
export type Area = keyof typeof AREAS;

export const ACTIONS = {
  chat_send: { of: "chat", roles: ALL },
  chat_start: { of: "chat", roles: ALL },
  forum_post: { of: "forum", roles: ALL },
  messages_send: { of: "messages", roles: EVERYONE },
  announcements_post: { of: "announcements", roles: T },
  announcements_school: { of: "announcements", roles: WORKERS, extra: WORKERS },
  courses_manage: { roles: T },
  course_content: { roles: T },
  assignments_submit: { of: "assignments", roles: LEARNERS },
  assignments_manage: { of: "assignments", roles: T },
  assignments_grade: { of: "assignments", roles: T },
  quizzes_take: { of: "quizzes", roles: LEARNERS },
  quizzes_manage: { of: "quizzes", roles: T },
  quizzes_grade: { of: "quizzes", roles: T },
  resources_share: { of: "resources", roles: WORKERS },
  video_start: { of: "video", roles: T },
  attendance_checkin: { of: "attendance", roles: LEARNERS },
  attendance_take: { of: "attendance", roles: T },
  grades_share: { of: "grades", roles: LEARNERS },
  notes_share: { of: "notes", roles: ALL },
  ai_assistant_actions: { of: "ai_assistant", roles: WORKERS },
  terms_manage: { of: "terms", roles: ["staff"] },
  student_contact_info: { roles: T, extra: T },
  student_program_info: { roles: T, extra: T },
  student_attendance: { roles: T, extra: T },
} satisfies Record<string, { of?: Area; roles: Roles; extra?: Roles }>;
export type Action = keyof typeof ACTIONS;
export type RoleFeature = Area | Action;

const action = (f: string) => (ACTIONS as Record<string, { of?: Area; roles: Roles; extra?: Roles } | undefined>)[f];
/** The area an action belongs to; none for an area, and for what stands on its own. */
export const areaOf = (f: string): Area | undefined => action(f)?.of;
export const isArea = (f: string): f is Area => Object.hasOwn(AREAS, f);
export const ROLE_FEATURES = [...Object.keys(AREAS), ...Object.keys(ACTIONS)] as RoleFeature[];

export const offeredTo = (f: string, role: string): boolean => ((isArea(f) ? AREAS[f] : action(f)?.roles) as readonly string[] | undefined)?.includes(role) ?? false;
/** What a school that never changed anything has. */
export const normally = (f: string, role: string): boolean => offeredTo(f, role) && !(action(f)?.extra as readonly string[] | undefined)?.includes(role);
export const isExtra = (f: string, role: string): boolean => offeredTo(f, role) && !normally(f, role);

const GROUPS: { key: string; items: RoleFeature[] }[] = [
  { key: "communication", items: ["announcements", "messages", "chat", "forum"] },
  { key: "courses", items: ["courses_manage", "course_content"] },
  { key: "learning", items: ["assignments", "quizzes", "question_banks", "resources", "video", "attendance", "classmates"] },
  { key: "records", items: ["grades", "certificates", "reports"] },
  { key: "tools", items: ["calendar", "notes", "reminders", "ai_assistant", "sops", "terms"] },
  { key: "admissions", items: ["applications"] },
  { key: "studentInfo", items: ["student_contact_info", "student_program_info", "student_attendance"] },
];

/** The switches of a role, in groups: each area with what may be done in it. */
export function switchesOf(role: GatedRole): { key: string; items: { key: RoleFeature; actions: Action[] }[] }[] {
  return GROUPS.map((g) => ({
    key: g.key,
    items: g.items.filter((f) => offeredTo(f, role)).map((f) => ({
      key: f,
      actions: (Object.keys(ACTIONS) as Action[]).filter((a) => action(a)!.of === f && offeredTo(a, role)),
    })),
  })).filter((g) => g.items.length > 0);
}

export const featureName = (f: string): string => (isArea(f) ? t(`admin.settings.features.${f}`) : t(`permissions.actions.${f}.label`));

const DESC_BY_ROLE: Partial<Record<Area, readonly string[]>> = {
  announcements: ["parent"], assignments: ["teacher"], quizzes: ["teacher"], attendance: ["teacher", "parent"], grades: ["teacher", "parent"], certificates: ["parent"],
};
export function featureDesc(f: string, role: string): string {
  if (!isArea(f)) return t(`permissions.actions.${f}.desc`);
  return t(`permissions.areas.${f}.${DESC_BY_ROLE[f]?.includes(role) ? role : "all"}`);
}

/** Areas that are something to do, not something to look at. */
const NOT_TO_VIEW: readonly string[] = ["question_banks", "reminders", "notes", "ai_assistant"];
export const canBeViewOnly = (f: string): boolean => isArea(f) && !NOT_TO_VIEW.includes(f);
