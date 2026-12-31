import { getLocale, t } from "@/i18n";

/** True while the app is shown in English (some labels keep their stored wording there). */
export function isEnglish(): boolean {
  return getLocale() === "en";
}

const ROLES = new Set(["super_admin", "admin", "teacher", "student", "parent", "staff", "platform_supervisor"]);

/** A role for display. In English the stored value is shown as before (CSS capitalises it). */
export function roleText(role: string | null | undefined, fallback = "student"): string {
  const r = role || fallback;
  if (isEnglish() || !ROLES.has(r)) return r;
  return t(`common.roles.${r}`);
}

const STATUSES = new Set(["active", "approved", "rejected", "pending", "inactive", "suspended"]);

/** An account/application status for display; English shows the stored value as before. */
export function statusText(status: string): string {
  const s = status.toLowerCase();
  if (isEnglish() || !STATUSES.has(s)) return status;
  return t(`admin.status.${s}`);
}

/** The roles a line of the audit log is about: "Student → Admin". Null for the others. */
export function auditRoles(action: string, metadata: Record<string, unknown> | null): string | null {
  const names = (v: unknown) => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string").map((r) => t(`common.roles.${r}`)).join(", ");
  if (action === "user.roles_changed") {
    const [before, after] = [names(metadata?.before), names(metadata?.after)];
    return before === after ? `${after} · ${t("admin.audit.privileges")}` : `${before} → ${after}`;
  }
  if (action === "user.role_switched") return `${names(metadata?.from) || "?"} → ${names(metadata?.to)}`;
  return null;
}

/** Audit log actions with a translated name (admin.audit.actions.*). */
const AUDIT_ACTIONS = new Set([
  "permissions_changed",
  "user_role_changed",
  "user_password_reset_sent",
  "user_password_set_by_admin",
  "invitation_sent",
  "deletion_requested",
  "advanced_setting_updated",
  // Everything a school's own people are logged doing (they read as English
  // words in every language before).
  "login",
  "logout",
  "user_deleted",
  "user_removed_from_school",
  "user_suspended_in_school",
  "user_suspension_lifted",
  "grade_own_family",
  "user_school_switched",
  "user_roles_changed",
  "user_role_switched",
  "program_deleted",
  "program_restored",
  "course_deleted",
  "assignment_deleted",
  "late_penalties_lowered",
  "quiz_deleted",
  "prior_grade_created",
  "prior_grade_updated",
  "prior_grade_deleted",
  "prior_grades_exported",
  "bulk_import_students",
  "bulk_import_prior_grades",
  "zelle_payment_confirmed",
  "zelle_payment_rejected",
  "zelle_settings_updated",
  "applications_account_link_copied",
  "applications_student_moved_school",
  "bulk_users_delete",
  "bulk_users_role",
  "bulk_users_program",
  "bulk_users_course",
  "bulk_invitations_delete",
  "bulk_invitations_archive",
  "bulk_invitations_send",
  "bulk_applications_status",
  "bulk_courses_update",
  "bulk_submissions_grade",
  "bulk_assignments_extensions",
  "school_assist_started",
  "school_assist_ended",
]);

/**
 * An audit-log action's translated name, or null for an action without one
 * (callers humanize it). The Audit log page keeps the stored wording in
 * English; pass inEnglish to use the English names too.
 */
export function auditActionLabel(action: string, { inEnglish = false }: { inEnglish?: boolean } = {}): string | null {
  const key = action.replace(/\./g, "_");
  return (inEnglish || !isEnglish()) && AUDIT_ACTIONS.has(key) ? t(`admin.audit.actions.${key}`) : null;
}
