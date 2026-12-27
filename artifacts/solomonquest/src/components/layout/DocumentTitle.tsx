import { useEffect } from "react";
import { useLocation } from "wouter";
import { getParentLinks } from "@/components/layout/navConfig";
import { sharedPages } from "@/components/layout/MobileAppBar";
import { pageLabel } from "@/lib/pageLabel";
import { useAuth } from "@/contexts/AuthContext";
import { roleLabel } from "@/lib/roleHome";
import { getLocale, t } from "@/i18n";

const SITE = "SolomonQuest";
/** The tab's name where no page gives one (index.html has the same). */
export const DEFAULT_TITLE = "SolomonQuest LMS";

/** The page's name as the menus call it, for the browser tab. */
function nameOf(path: string, role: string | null | undefined): string | null {
  if (path === "/super_admin") return roleLabel(role === "platform_supervisor" ? role : "super_admin");
  if (path === "/auth/login") return t("auth.login.eyebrow");
  if (path === "/auth/register") return t("auth.register.title");
  if (path === "/auth/reset-password") return t("auth.reset.title");
  const menu = pageLabel(path);
  if (menu) return menu;
  const others = [...getParentLinks(), ...sharedPages()];
  const match = others
    .filter((l) => path === l.href || (!/^\/dashboard\/[^/]+$/.test(l.href) && path.startsWith(`${l.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0];
  return match?.label ?? null;
}

/**
 * Names the browser tab after the page. Every signed-in page used to be
 * "SolomonQuest LMS": a screen reader announced the same title on each one,
 * and tabs, the history and bookmarks could not be told apart. Worse, the few
 * pages that set a title of their own (a receipt, the Help Center, "Page not
 * found") never gave it back, so the tab kept saying "Receipt 1042 · Alpha"
 * on every page opened afterwards, the sign-in page after Sign Out included.
 *
 * Rendered BEFORE the pages (App.tsx): a page's own title is set by its
 * effect, which runs after this one, so it wins on the page it belongs to.
 */
export function DocumentTitle() {
  const [location] = useLocation();
  const { user } = useAuth();
  const path = location.replace(/\/+$/, "") || "/";
  // Only the console's name depends on who is looking: a profile that arrives
  // later must not take back the title a page has set meanwhile.
  const role = path === "/super_admin" ? user?.role ?? null : null;
  const locale = getLocale();
  useEffect(() => {
    const name = nameOf(path, role);
    document.title = name ? `${name} · ${SITE}` : DEFAULT_TITLE;
  }, [path, role, locale]);
  return null;
}
