import { useMemo } from "react";
import { useGetMyCourses } from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { useMySchools } from "@/lib/memberships";
import { getLocale } from "@/i18n";
import { buildNavIndex, type NavEntry } from "@/lib/navIndex";

/** The signed-in viewer's page/action index (see lib/navIndex.ts). */
export function useNavIndex(): { entries: NavEntry[]; role: string | null | undefined } {
  const { user } = useAuth();
  const role = user?.role;
  const learnsOrTeaches = role === "teacher" || role === "student";
  const { data: courses } = useGetMyCourses({ query: { enabled: !!user && learnsOrTeaches } as never });
  const { data: mySchools } = useMySchools();
  const locale = getLocale();
  const entries = useMemo(
    () =>
      buildNavIndex({
        role,
        canViewOverview: !!mySchools?.canViewOverview,
        courses: learnsOrTeaches ? ((courses ?? []) as { id: string; title: string }[]) : [],
      }),
    // locale: titles are translated when built
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [role, mySchools?.canViewOverview, courses, locale],
  );
  return { entries, role };
}
