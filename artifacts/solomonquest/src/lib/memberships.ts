import { useQuery, type QueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey, getMe } from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { apiJson } from "@/components/accounting/shared";
import { dashboardPathForRole } from "@/lib/roleHome";
import { writeThemeCache } from "@/lib/schoolTheme";

/**
 * One account, several schools (API: routes/me-schools.ts). The active
 * school is the profile's school; switching changes it on the server, so it
 * follows the person to any device.
 */

export interface MySchool {
  schoolId: string;
  name: string;
  slug: string | null;
  logoUrl: string | null;
  primaryColor: string | null;
  role: "admin" | "teacher" | "staff" | "student" | "parent";
  active: boolean;
  suspended: boolean;
  isOwner: boolean;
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
    queryKey: [...MY_SCHOOLS_KEY, user?.id ?? "", user?.schoolId ?? ""],
    queryFn: () => apiJson<MySchoolsResponse>("/api/me/schools"),
    enabled: !!user && user.role !== "super_admin" && user.role !== "platform_supervisor",
    staleTime: 60_000,
    retry: false,
  });
}

/**
 * Makes another of the person's schools the active one, then starts the app
 * fresh in it: every cached query (the previous school's data) is dropped,
 * the profile is reloaded, the school theme follows (useSchoolTheme reads the
 * new school), and the person lands on `path` or their role's home there.
 */
export async function switchActiveSchool(
  schoolId: string,
  queryClient: QueryClient,
  navigate: (path: string) => void,
  path?: string,
): Promise<{ role: string; schoolName: string }> {
  const result = await apiJson<{ schoolId: string; role: string; schoolName: string; home: string }>("/api/me/active-school", {
    method: "POST",
    body: JSON.stringify({ schoolId }),
  });
  await queryClient.cancelQueries();
  queryClient.clear();
  writeThemeCache(null);
  const me = await queryClient.fetchQuery({ queryKey: getGetMeQueryKey(), queryFn: () => getMe() });
  const role = (me as { role?: string | null }).role ?? result.role;
  navigate(path && role === "admin" ? path : dashboardPathForRole(role));
  return { role, schoolName: result.schoolName };
}
