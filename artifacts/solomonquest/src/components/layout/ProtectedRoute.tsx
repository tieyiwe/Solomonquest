import { useAuth } from "@/contexts/AuthContext";
import { useLocation } from "wouter";
import { useEffect } from "react";
import { Loader2 } from "lucide-react";
import { safeRedirectPath } from "@/lib/roleHome";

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

  useEffect(() => {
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
  }, [user, isLoading, allowedRoles, setLocation, superWithoutSchool]);

  if (isLoading) {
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
