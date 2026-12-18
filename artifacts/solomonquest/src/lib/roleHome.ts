import { hasKey, t } from "@/i18n";

/**
 * The dashboard root each role lands on. Mirrors the redirect table in
 * ProtectedRoute — parents have their own dashboard and can't open any
 * /dashboard/student/* page, so shared pages must not fall back to the
 * student dashboard for them.
 */
export function dashboardPathForRole(role: string | null | undefined): string {
  // Platform supervisors belong to no school: their home is the platform console.
  if (role === "platform_supervisor") return "/super_admin";
  if (role === "admin" || role === "super_admin") return "/dashboard/admin";
  if (role === "teacher") return "/dashboard/teacher";
  if (role === "parent") return "/dashboard/parent";
  return "/dashboard/student"; // student + staff share the student dashboard
}

/** The role's display name in the current language ("Super Admin", "Teacher", …). */
export function roleLabel(role: string | null | undefined): string {
  if (!role) return "";
  const key = `layout.roles.${role}`;
  if (hasKey(key)) return t(key);
  return role.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * A `?redirect=` / `?next=` value that is safe to navigate to after signing
 * in: a path on this site only ("/x"), never "//host", "/\host" or a full
 * URL, and never back into the sign-in pages themselves. Anything else is
 * ignored (null).
 */
export function safeRedirectPath(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string" || raw.length > 500) return null;
  if (!/^\/(?![/\\])/.test(raw)) return null;
  if (/[\u0000-\u001f\\]/.test(raw)) return null;
  if (/^\/auth\/(login|register|reset-password)(?:[/?#]|$)/.test(raw)) return null;
  return raw;
}
