import { getLocale, t } from "@/i18n";

/** True while the app is shown in English (some labels keep their stored wording there). */
export function isEnglish(): boolean {
  return getLocale() === "en";
}

const ROLES = new Set(["super_admin", "admin", "teacher", "student", "parent"]);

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
