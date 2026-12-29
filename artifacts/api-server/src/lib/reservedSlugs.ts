import { must } from "./must";
import { supabaseAdmin } from "./supabase";

/**
 * Top-level path segments the frontend uses for its own pages. Schools are
 * served at /<slug>, so a school may not take one of these as its slug.
 * Keep in sync with RESERVED_ROOT_SEGMENTS in solomonquest/src/Router.tsx.
 */
export const RESERVED_SLUGS = new Set([
  "api", "auth", "login", "logout", "register", "signup", "onboarding",
  "schools", "dashboard", "admin", "super_admin", "teacher", "student", "parent",
  "chat", "forum", "invite", "messages", "calendar", "settings", "notifications",
  "profile", "transcript", "transcripts", "help", "assets", "static",
  "verify", "certificates", "reports", "applications", "sops", "receipts", "help-sessions", "verify-email", "ownership-transfer",
]);

/**
 * A web address another school had before (and moved away from): its links are
 * on paper, in e-mails and on its families' phones. Given to a new school,
 * they would apply to, and pay, the wrong one. Free again once that school is
 * gone. Throws when it can't be looked up.
 */
export async function slugOfAnother(slug: string, schoolId: string | null = null): Promise<boolean> {
  const moved = must(await supabaseAdmin.from("platform_audit_log").select("target_id").eq("action", "school_web_address_changed").eq("metadata->>from", slug).limit(200)) ?? [];
  const ids = [...new Set(moved.map((m) => m.target_id as string))].filter((id) => id && id !== schoolId);
  if (!ids.length) return false;
  return (must(await supabaseAdmin.from("schools").select("id").in("id", ids).limit(1)) ?? []).length > 0;
}

export function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUGS.has(slug.trim().toLowerCase());
}
