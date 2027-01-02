import { useQuery, type QueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey, getMe } from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { apiJson } from "@/components/accounting/shared";
import { dashboardPathForRole } from "@/lib/roleHome";
import { applyThemeCss, writeThemeCache } from "@/lib/schoolTheme";
import { broadcastSchoolSwitch, setExpectedSchool, setSwitching } from "@/lib/activeSchool";

/**
 * One account, several schools (API: routes/me-schools.ts). The active
 * school is the profile's school; switching changes it on the server, so it
 * follows the person to any device.
 */

export type SchoolRole = "admin" | "teacher" | "staff" | "student" | "parent";

export interface MySchool {
  schoolId: string;
  name: string;
  slug: string | null;
  logoUrl: string | null;
  primaryColor: string | null;
  /** The role they are using there; `roles`: every one they hold, highest first. */
  role: SchoolRole;
  roles?: SchoolRole[];
  active: boolean;
  suspended: boolean;
  isOwner: boolean;
  /** The person's own member number in that school (member-numbers.sql). */
  memberNumber?: string | null;
}

export interface MySchoolsResponse {
  activeSchoolId: string | null;
  schools: MySchool[];
  adminSchoolCount: number;
  canViewOverview: boolean;
}

export interface Money {
  currency: string;
  cents: number;
}

export interface SchoolFigures {
  students: number;
  teachers: number;
  activeCourses: number;
  pendingApplications: number;
  newEnrolmentsThisMonth: number;
  onlineNow: number;
  activeToday: number;
  active7d: number;
  active30d: number;
  atRiskStudents: number | null;
  collectedThisMonth: Money[];
  outstanding: Money[];
}

export interface OverviewSchool extends SchoolFigures {
  schoolId: string;
  name: string;
  slug: string | null;
  logoUrl: string | null;
  primaryColor: string | null;
  active: boolean;
  suspended: boolean;
  isOwner: boolean;
  createdAt: string | null;
}

export interface OverviewResponse {
  generatedAt: string;
  monthStart: string;
  today: string;
  activityAvailable: boolean;
  totals: SchoolFigures & { schools: number; atRiskStudents: number };
  schools: OverviewSchool[];
}

export const MY_SCHOOLS_KEY = ["me", "schools"] as const;
export const OVERVIEW_KEY = ["me", "schools", "overview"] as const;

/** The signed-in person's schools. Platform admins have none. */
export function useMySchools() {
  const { user } = useAuth();
  return useQuery<MySchoolsResponse>({
    queryKey: [...MY_SCHOOLS_KEY, user?.id ?? "", user?.schoolId ?? "", user?.role ?? ""],
    queryFn: () => apiJson<MySchoolsResponse>("/api/me/schools"),
    // The active school is the one the profile names (the one on screen). A list
    // a moment out of date marked the school just left, and tapping it did nothing.
    select: (d) => (user?.schoolId ? { ...d, activeSchoolId: user.schoolId, schools: d.schools.map((s) => (s.schoolId === user.schoolId ? { ...s, active: true, role: (user.role as SchoolRole | undefined) ?? s.role } : { ...s, active: false })) } : d),
    enabled: !!user && user.role !== "super_admin" && user.role !== "platform_supervisor",
    staleTime: 60_000,
    retry: false,
  });
}

/**
 * Drops every cached answer of the previous school, then reloads the profile
 * IN PLACE (resetQueries notifies the components watching it). clear() alone
 * left AuthContext watching a removed query: when the new home had the same
 * address nothing re-rendered it, and the header and page kept the previous
 * school. The profile changing remounts the pages (App.tsx
 * SchoolScopedRouter), which load the new school's data; the previous
 * pages' queries are not refetched under the new role.
 */
async function startOver(queryClient: QueryClient): Promise<void> {
  await queryClient.cancelQueries();
  writeThemeCache(null);
  applyThemeCss(null);
  const meKey = JSON.stringify(getGetMeQueryKey());
  queryClient.removeQueries({ predicate: (q) => JSON.stringify(q.queryKey) !== meKey });
  await queryClient.resetQueries({ queryKey: getGetMeQueryKey() });
}

/**
 * Makes another of the person's schools the active one, then starts the app
 * fresh in it: every cached query (the previous school's data) is dropped,
 * the previous school's colours are taken off, the profile is reloaded, and
 * the person lands on `path` (when it is a page of their role there) or their
 * role's home. A full-screen cover hides the moment in between, so no page
 * ever shows one school's name over the other's data. The browser's other
 * tabs are told, and follow.
 */
export async function switchActiveSchool(
  schoolId: string,
  queryClient: QueryClient,
  navigate: (path: string, opts?: { replace?: boolean }) => void,
  path?: string,
  schoolName?: string,
): Promise<{ role: string; schoolName: string }> {
  setSwitching(schoolName ?? "");
  try {
    const result = await apiJson<{ schoolId: string; role: string; schoolName: string; home: string }>("/api/me/active-school", {
      method: "POST",
      body: JSON.stringify({ schoolId }),
    });
    // From here on this tab speaks for the new school.
    const before = queryClient.getQueryData(getGetMeQueryKey()) as { id?: string } | undefined;
    if (before?.id) setExpectedSchool(before.id, result.schoolId, result.role);
    await startOver(queryClient);
    const me = (await queryClient.fetchQuery({ queryKey: getGetMeQueryKey(), queryFn: () => getMe() })) as { id?: string; role?: string | null; schoolId?: string | null };
    const role = me.role ?? result.role;
    if (me.id) {
      setExpectedSchool(me.id, me.schoolId ?? schoolId, role);
      broadcastSchoolSwitch(me.id, me.schoolId ?? schoolId, role);
    }
    const home = dashboardPathForRole(role);
    // A page of their role there, or a page every role has (chat, calendar,
    // notifications...); another role's dashboard pages go to the home.
    const keep = !!path && (!path.startsWith("/dashboard/") || path === home || path.startsWith(`${home}/`));
    navigate(keep ? path! : home);
    return { role, schoolName: result.schoolName };
  } finally {
    setSwitching(null);
  }
}

/**
 * Uses another of the person's roles in the school they are working in. The
 * same as a school switch: the API then treats them as that role and nothing
 * else, so everything the previous one had loaded is dropped and the pages
 * start afresh. They land on `path` when it is a page of the new role.
 */
export async function switchActiveRole(
  schoolId: string,
  role: SchoolRole,
  queryClient: QueryClient,
  navigate: (path: string, opts?: { replace?: boolean }) => void,
  path?: string,
): Promise<void> {
  setSwitching("", role);
  try {
    const result = await apiJson<{ schoolId: string; role: SchoolRole }>("/api/me/active-role", { method: "POST", body: JSON.stringify({ role, schoolId }) });
    const before = queryClient.getQueryData(getGetMeQueryKey()) as { id?: string } | undefined;
    if (before?.id) setExpectedSchool(before.id, result.schoolId, result.role);
    await startOver(queryClient);
    const me = (await queryClient.fetchQuery({ queryKey: getGetMeQueryKey(), queryFn: () => getMe() })) as { id?: string; role?: string | null; schoolId?: string | null };
    const now = me.role ?? result.role;
    if (me.id) {
      setExpectedSchool(me.id, me.schoolId ?? schoolId, now);
      broadcastSchoolSwitch(me.id, me.schoolId ?? schoolId, now);
    }
    navigate(path && roleOpens(now, path) ? path : dashboardPathForRole(now));
  } finally {
    setSwitching(null);
  }
}

/** Is this page one of that role's own, or one every role has? */
export function roleOpens(role: string, path: string): boolean {
  const home = dashboardPathForRole(role);
  // Terms & Scheduling lives with the admin's pages and is the staff's too.
  if (role === "staff" && /^\/dashboard\/admin\/terms(\/|\?|$)/.test(path)) return true;
  return !path.startsWith("/dashboard/") || path === home || path.startsWith(`${home}/`) || path.startsWith(`${home}?`);
}

/** Every role the person holds in the school they are working in, highest first (one for most people). */
export function useMyRoles(): { schoolId: string | null; schoolName: string; using: string | null; roles: SchoolRole[] } {
  const { user } = useAuth();
  const { data } = useMySchools();
  const here = data?.schools.find((s) => s.active);
  return { schoolId: here?.schoolId ?? null, schoolName: here?.name ?? "", using: user?.role ?? null, roles: here?.roles ?? (here ? [here.role] : []) };
}

/**
 * Starts the tab over in the account's active school after it changed
 * elsewhere (another tab, another device): drops the old school's data and
 * colours, reloads the profile and goes to the role's home there.
 */
export async function followActiveSchool(queryClient: QueryClient, navigate: (path: string) => void): Promise<{ role: string; schoolId: string | null }> {
  setSwitching("");
  try {
    // Whatever the server says now is where this tab works.
    const before = queryClient.getQueryData(getGetMeQueryKey()) as { id?: string } | undefined;
    const fresh = (await getMe()) as { id?: string; schoolId?: string | null; role?: string | null };
    if (before?.id && fresh.id === before.id) setExpectedSchool(fresh.id, fresh.schoolId ?? null, fresh.role);
    await startOver(queryClient);
    const me = (await queryClient.fetchQuery({ queryKey: getGetMeQueryKey(), queryFn: () => getMe() })) as { id?: string; role?: string | null; schoolId?: string | null };
    if (me.id) setExpectedSchool(me.id, me.schoolId ?? null, me.role);
    navigate(dashboardPathForRole(me.role));
    return { role: me.role ?? "", schoolId: me.schoolId ?? null };
  } finally {
    setSwitching(null);
  }
}
