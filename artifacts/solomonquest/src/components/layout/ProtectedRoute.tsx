import { useAuth } from "@/contexts/AuthContext";
import { useLocation } from "wouter";
import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { switchActiveSchool } from "@/lib/memberships";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ?school=<id> on a link (an admissions email): the school the page is about. */
function linkedSchool(): string | null {
  if (typeof window === "undefined") return null;
  const id = new URLSearchParams(window.location.search).get("school");
  return id && UUID.test(id) ? id : null;
}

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
  const queryClient = useQueryClient();
  // A super admin whose school was deleted (or who never had one) has no
  // school dashboard: every /dashboard page sends them to the platform console.
  const superWithoutSchool = !!user && user.role === "super_admin" && !user.schoolId && location.startsWith("/dashboard");
  // A link about another of the person's schools (e.g. an admissions email to
  // an admin who is working in another school right now): switch first, then
  // open the page there. The server refuses a school they don't belong to.
  const wantSchool = linkedSchool();
  const switchFor = !isLoading && !!user && !!wantSchool && wantSchool !== user.schoolId && user.role !== "super_admin" && user.role !== "platform_supervisor";
  const switched = useRef<string | null>(null);
  useEffect(() => {
    if (!switchFor || !wantSchool || switched.current === wantSchool) return;
    switched.current = wantSchool;
    const params = new URLSearchParams(window.location.search);
    params.delete("school");
    const target = location + (params.toString() ? `?${params}` : "");
    switchActiveSchool(wantSchool, queryClient, setLocation, target).catch(() => setLocation(target));
  }, [switchFor, wantSchool, location, queryClient, setLocation]);

  useEffect(() => {
    if (switchFor) return;
    if (!isLoading && !user) {
      setLocation("/auth/login");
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
  }, [user, isLoading, allowedRoles, setLocation, superWithoutSchool, switchFor]);

  if (isLoading || switchFor) {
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
