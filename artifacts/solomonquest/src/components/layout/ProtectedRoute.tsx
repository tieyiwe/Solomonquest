import { useAuth } from "@/contexts/AuthContext";
import { useLocation, useSearch } from "wouter";
import { useEffect, useState } from "react";
import { CloudOff, Loader2, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { safeRedirectPath } from "@/lib/roleHome";
import { useMyRoles, useMySchools, type SchoolRole } from "@/lib/memberships";
import { OtherRolePage, STUDY_PAGES } from "@/components/roles/RoleSwitch";
import { NoSchoolHome } from "@/pages/onboarding/NoSchoolHome";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function ProtectedRoute({
  children,
  allowedRoles,
}: {
  children: React.ReactNode;
  allowedRoles?: string[];
}) {
  const { user, isLoading, waitingForNetwork, serverTrouble } = useAuth();
  const [_, setLocation] = useLocation();

  const [location] = useLocation();
  // A super admin whose school was deleted (or who never had one) has no
  // school dashboard: every /dashboard page sends them to the platform console.
  const superWithoutSchool = !!user && user.role === "super_admin" && !user.schoolId && location.startsWith("/dashboard");
  // A link about another of the person's schools (?school=<id>, e.g. an
  // admissions e-mail to an admin working in another school right now):
  // SchoolFromLink switches first. Until it has (or has dropped the
  // parameter), don't send them to the home of the role they have here.
  const linked = new URLSearchParams(useSearch()).get("school");
  const [waitedOut, setWaitedOut] = useState(false);
  const switchPending =
    !isLoading && !!user && !!linked && UUID.test(linked) && linked !== user.schoolId && !waitedOut &&
    user.role !== "super_admin" && user.role !== "platform_supervisor";
  useEffect(() => {
    if (!switchPending) return;
    const timer = setTimeout(() => setWaitedOut(true), 10000);
    return () => clearTimeout(timer);
  }, [switchPending]);

  // Signed in but in no school (never joined one, or removed from it): the
  // dashboard home would be an empty page. NoSchoolHome says what they can do.
  // Parents keep their own page, and records pages (transcript) still open.
  const noSchoolHome =
    !!user && !user.schoolId && !switchPending &&
    user.role !== "super_admin" && user.role !== "platform_supervisor" && user.role !== "parent" &&
    /^\/dashboard\/(admin|teacher|student)\/?$/.test(location);

  // No signal: wait here and pick up again by itself when it is back.
  useEffect(() => {
    if (!waitingForNetwork) return;
    const again = () => window.location.reload();
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [waitingForNetwork]);

  // The page belongs to another role they hold in this school: they are asked,
  // not sent home without a word. Known once the list of their roles is here.
  const refused = !isLoading && !!user && !!allowedRoles && !allowedRoles.includes(user.role || "");
  const { isLoading: rolesLoading } = useMySchools();
  const { roles } = useMyRoles();
  // Classes, work and grades are the student's: the staff profile opens these pages too, but
  // has nothing on them, and only asked for a second change of profile there.
  const study = STUDY_PAGES.test(location) && roles.includes("student");
  const otherRole: SchoolRole | undefined =
    refused && !switchPending ? (study ? "student" : roles.find((r) => r !== user?.role && allowedRoles!.includes(r)))
    // "My" progress report is open to every role, and is nobody's but the student's.
    : study && !isLoading && user && user.role !== "student" && user.role !== "staff" ? "student" : undefined;
  const askingRoles = refused && rolesLoading;

  useEffect(() => {
    if (switchPending || waitingForNetwork || noSchoolHome || otherRole || askingRoles) return;
    if (!isLoading && !user) {
      // Back to this page after signing in: a link from an e-mail (a grade,
      // a message, a receipt) opened while signed out used to land on the
      // dashboard instead. Signing out navigates to the login page itself.
      const here = `${window.location.pathname}${window.location.search}`;
      const back = safeRedirectPath(here);
      setLocation(back && back !== "/" ? `/auth/login?redirect=${encodeURIComponent(back)}` : "/auth/login");
    } else if (!isLoading && superWithoutSchool) {
      setLocation("/super_admin");
    } else if (!isLoading && user && allowedRoles && !allowedRoles.includes(user.role || "")) {
      // If user is logged in but doesn't have the right role, redirect to their dashboard
      if (user.role === "platform_supervisor") {
        // No school dashboard: the platform console is their only home.
        setLocation("/super_admin");
      } else if (user.role === "admin" || user.role === "super_admin") {
        setLocation("/dashboard/admin");
      } else if (user.role === "teacher") {
        setLocation("/dashboard/teacher");
      } else if (user.role === "student" || user.role === "staff") {
        setLocation("/dashboard/student");
      } else if (user.role === "parent") {
        setLocation("/dashboard/parent");
      } else {
        setLocation("/");
      }
    }
  }, [user, isLoading, allowedRoles, setLocation, superWithoutSchool, switchPending, waitingForNetwork, noSchoolHome, otherRole, askingRoles]);

  if (waitingForNetwork && !user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-6" data-testid="waiting-for-network">
        <div className="max-w-sm text-center space-y-3" role="status">
          {serverTrouble ? <CloudOff className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden="true" /> : <WifiOff className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden="true" />}
          <h1 className="text-xl font-semibold">{t(serverTrouble ? "common.serverTrouble.title" : "common.offline.title")}</h1>
          <p className="text-sm text-muted-foreground">{t(serverTrouble ? "common.serverTrouble.body" : "common.offline.body")}</p>
          <Button className="min-h-11" onClick={() => window.location.reload()}>{t("common.retry")}</Button>
        </div>
      </div>
    );
  }

  if (otherRole) return <OtherRolePage role={otherRole} />;

  if (isLoading || switchPending || askingRoles) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (noSchoolHome) return <NoSchoolHome />;

  if (!user || superWithoutSchool || (allowedRoles && !allowedRoles.includes(user.role || ""))) {
    return null; // Will redirect in useEffect
  }

  return <>{children}</>;
}
