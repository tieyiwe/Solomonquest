import { useQuery } from "@tanstack/react-query";
import { authedApi } from "@/lib/authedApi";
import { useAuth } from "@/contexts/AuthContext";

/**
 * The caller's Role Permissions switches in the school they are working in
 * (GET /api/permissions/my; api-server lib/roleFeatures.ts). The API refuses
 * what is off; the web app hides it. Everything counts as on until the
 * answer arrives, and for admins, parents and platform staff.
 */
export const ROLE_FEATURES = [
  "chat", "forum", "messages", "announcements",
  "assignments", "quizzes", "question_banks", "resources", "video", "attendance", "classmates",
  "grades", "certificates", "reports",
  "calendar", "notes", "reminders", "ai_assistant", "sops", "terms",
  "applications",
] as const;
export type RoleFeature = (typeof ROLE_FEATURES)[number];
export type RoleFeatures = Record<RoleFeature, boolean>;

export const ALL_ON: RoleFeatures = Object.fromEntries(ROLE_FEATURES.map((f) => [f, true])) as RoleFeatures;
const GATED = new Set(["teacher", "student", "staff"]);
// The roles each switch is offered for (api-server FEATURE_ROLES). The API
// lists only the caller's own enabled features, so a feature of their role
// that isn't listed is off; one that isn't theirs to switch is always on.
const ALL3 = ["teacher", "student", "staff"];
const APPLIES: Record<RoleFeature, string[]> = {
  chat: ALL3, forum: ALL3, messages: ALL3, announcements: ALL3,
  assignments: ALL3, quizzes: ALL3, question_banks: ["teacher"], resources: ALL3, video: ALL3, attendance: ALL3, classmates: ["student", "staff"],
  grades: ALL3, certificates: ["student", "staff"], reports: ["teacher"],
  calendar: ALL3, notes: ALL3, reminders: ["teacher"], ai_assistant: ["teacher", "staff"], sops: ["teacher", "staff"], terms: ["staff"],
  applications: ALL3,
};

/** The last answer, for code outside React (the search palette's page index). */
let latest: RoleFeatures = ALL_ON;
export const latestFeatures = (): RoleFeatures => latest;
let latestStudies = true;
export const latestStudiesHere = (): boolean => latestStudies;

function useMyPermissions() {
  const { user } = useAuth();
  const gated = !!user && GATED.has(user.role ?? "");
  return { user, gated, ...useQuery({
    queryKey: ["/api/permissions/my", user?.id ?? null, user?.schoolId ?? null, user?.role ?? null],
    enabled: gated,
    staleTime: 30_000,
    queryFn: () => authedApi<{ unrestricted?: boolean; features?: Partial<RoleFeatures>; studies?: boolean }>("/permissions/my"),
  }) };
}

export function useMyFeatures(): RoleFeatures {
  const { user, gated, data } = useMyPermissions();
  const role = user?.role ?? "";
  const listed = data?.unrestricted ? undefined : data?.features;
  const features: RoleFeatures =
    gated && listed
      ? (Object.fromEntries(ROLE_FEATURES.map((f) => [f, !APPLIES[f].includes(role) || listed[f] === true])) as RoleFeatures)
      : ALL_ON;
  latest = features;
  return features;
}

/**
 * Does the caller study (or did they) in the school they are working in?
 * Always for a student. For a staff member it decides whether the student
 * pages are in their menu and on their home page: false while the answer is
 * on its way, true when it can't be had, so nobody loses sight of their
 * grades or of what they owe.
 */
export function useStudiesHere(): boolean {
  const { user, data, isError } = useMyPermissions();
  const studies = user?.role !== "staff" || (data ? data.studies !== false : isError);
  latestStudies = studies;
  return studies;
}

/** Menu entries that belong to a feature: hidden when it is off. */
const FEATURE_OF_HREF: [RegExp, RoleFeature][] = [
  [/^\/chat(\/|$)/, "chat"],
  [/^\/forum(\/|$)/, "forum"],
  [/^\/messages(\/|$)/, "messages"],
  [/^\/calendar(\/|$)/, "calendar"],
  [/^\/sops(\/|$)/, "sops"],
  [/^\/dashboard\/teacher\/question-banks/, "question_banks"],
  [/^\/dashboard\/(student|teacher)\/quiz/, "quizzes"],
  [/^\/(dashboard\/teacher\/)?resources/, "resources"],
  [/^\/dashboard\/(student|teacher)\/assignments/, "assignments"],
  [/^\/dashboard\/teacher\/attendance/, "attendance"],
  [/^\/dashboard\/teacher\/(analytics|at-risk)/, "reports"],
  [/^\/dashboard\/teacher\/reminders/, "reminders"],
  [/^\/dashboard\/teacher\/gradebook/, "grades"],
  [/^\/dashboard\/student\/transcript/, "grades"],
  [/^\/reports\/students\/me/, "grades"],
  [/^\/dashboard\/student\/certificates/, "certificates"],
  [/^\/dashboard\/admin\/terms/, "terms"],
];

export function featureOfHref(href: string): RoleFeature | null {
  for (const [re, f] of FEATURE_OF_HREF) if (re.test(href)) return f;
  return null;
}

export function withFeatures<T extends { href: string }>(links: T[], features: RoleFeatures = latest): T[] {
  return links.filter((l) => {
    const f = featureOfHref(l.href);
    return !f || features[f];
  });
}
