import { ROLE_FEATURES, isArea, isGatedRole, normally, offeredTo, type RoleFeature } from "@/lib/featureGroups";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { authedApi } from "@/lib/authedApi";
import { useAuth } from "@/contexts/AuthContext";

/**
 * The caller's Role Permissions switches in the school they are working in,
 * for the role they are using (GET /api/permissions/my; api-server
 * lib/roleFeatures.ts): areas (`features.chat`) and what they may do there
 * (`features.chat_send`, only true while the area is on). The API refuses
 * what is off; the web app hides it. The normal settings count until the
 * answer arrives; admins and platform staff have everything.
 */
export { ROLE_FEATURES, type RoleFeature };
export type RoleFeatures = Record<RoleFeature, boolean>;
export const ALL_ON: RoleFeatures = Object.fromEntries(ROLE_FEATURES.map((f) => [f, true])) as RoleFeatures;

/** An area that isn't theirs to switch is not hidden by this; something they are never offered to do is not theirs. */
const featuresOf = (role: string, on: (f: RoleFeature) => boolean): RoleFeatures =>
  Object.fromEntries(ROLE_FEATURES.map((f) => [f, offeredTo(f, role) ? on(f) : isArea(f)])) as RoleFeatures;

/** The last answer, for code outside React (the search palette's page index). */
let latest: RoleFeatures = ALL_ON;
export const latestFeatures = (): RoleFeatures => latest;
let latestStudies = true;
export const latestStudiesHere = (): boolean => latestStudies;

function useMyPermissions() {
  const { user } = useAuth();
  const gated = !!user && isGatedRole(user.role);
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
  // One object per answer: what depends on it isn't worked out again every time a page is drawn.
  const features = useMemo(
    () => (!gated || data?.unrestricted ? ALL_ON : featuresOf(role, listed ? (f) => listed[f] === true : (f) => normally(f, role))),
    [gated, data, role], // eslint-disable-line react-hooks/exhaustive-deps
  );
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

/** The tab of a course page to open: a link to one that is switched off opens the overview (the tabs carry their area's name). */
export const openTab = (tab: string, features: RoleFeatures): string => (isArea(tab) && !features[tab] ? "overview" : tab);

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
