import { useEffect, useRef } from "react";
import { useLocation, useSearch } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { useMySchools, switchActiveSchool } from "@/lib/memberships";
import { t } from "@/i18n";

/**
 * Notification e-mails link to their page with `?sq_school=<school id>`
 * (API: lib/notifications.ts). Someone in several schools opens it in that
 * school: when it is another of their schools, the app switches there first;
 * otherwise (their active school, or one they no longer belong to) the
 * parameter is just dropped. Never trusted beyond the person's own schools.
 */
export function SchoolFromLink() {
  const { user, isLoading } = useAuth();
  const search = useSearch();
  const [location, navigate] = useLocation();
  const queryClient = useQueryClient();
  const { data, isError } = useMySchools();
  const busy = useRef(false);

  useEffect(() => {
    const params = new URLSearchParams(search);
    const target = params.get("sq_school");
    if (target === null || isLoading || !user || busy.current) return;
    params.delete("sq_school");
    const rest = params.toString();
    const path = `${location}${rest ? `?${rest}` : ""}`;
    const done = () => navigate(path, { replace: true });
    const platform = user.role === "super_admin" || user.role === "platform_supervisor";
    if (platform || !target || target.length > 64 || user.schoolId === target) return done();
    if (!data) {
      if (isError) done();
      return;
    }
    const school = data.schools.find((s) => s.schoolId === target && !s.suspended);
    if (!school) return done();
    busy.current = true;
    switchActiveSchool(target, queryClient, () => {}, undefined)
      .then(() => toast.success(t("layout.bell.openedIn", { school: school.name })))
      .catch(() => toast.error(t("layout.bell.switchFailed")))
      .finally(() => {
        busy.current = false;
        done();
      });
  }, [search, location, user?.id, user?.schoolId, user?.role, isLoading, data, isError, navigate, queryClient]);

  return null;
}
