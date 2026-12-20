import { useAuth } from "@/contexts/AuthContext";
import { useLocation, useSearch } from "wouter";
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { safeRedirectPath } from "@/lib/roleHome";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function ProtectedRoute({
  children,
  allowedRoles,
}: {
  children: React.ReactNode;
  allowedRoles?: string[];
}) {
  const { user, isLoading } = useAuth();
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

  useEffect(() => {
    if (switchPending) return;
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
  }, [user, isLoading, allowedRoles, setLocation, superWithoutSchool, switchPending]);

  if (isLoading || switchPending) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!user || superWithoutSchool || (allowedRoles && !allowedRoles.includes(user.role || ""))) {
    return null; // Will redirect in useEffect
  }

  return <>{children}</>;
}
