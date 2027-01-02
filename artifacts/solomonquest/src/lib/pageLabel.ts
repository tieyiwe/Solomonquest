import { getAdminLinks, getSettingsSubLinks, getStudentLinks, getTeacherLinks } from "@/components/layout/navConfig";
import { t } from "@/i18n";

/** A page's name as its menu calls it ("/dashboard/admin/users" -> "Users"), or null when no menu has it. */
export function pageLabel(path: string | null | undefined): string | null {
  if (!path) return null;
  const links = [...getAdminLinks(), ...getSettingsSubLinks(), ...getTeacherLinks(), ...getStudentLinks()];
  const exact = links.find((l) => l.href === path);
  if (exact) return exact.label;
  // A page under a menu page; a role's home page is above everything, so it only counts as itself.
  const under = links
    .filter((l) => !/^\/dashboard(\/[a-z]+)?$/.test(l.href) && path.startsWith(`${l.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];
  if (under) return under.label;
  if (/^\/courses?(\/|$)/.test(path)) return t("nav.courses");
  return null;
}
