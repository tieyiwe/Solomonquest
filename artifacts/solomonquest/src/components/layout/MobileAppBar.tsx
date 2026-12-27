import { useLocation } from "wouter";
import { SchoolLogoTile } from "@/components/brand/SchoolLogo";
import { SchoolSwitcher, useCurrentSchool } from "@/components/schools/SchoolSwitcher";
import { t } from "@/i18n";

type TitledLink = { href: string; label: string; exact?: boolean };

/** Pages every role shares, so the phone app bar can name them too. */
export function sharedPages(): TitledLink[] {
  return [
    { href: "/calendar", label: t("nav.calendar") },
    { href: "/chat", label: t("nav.chat") },
    { href: "/messages", label: t("nav.messages") },
    { href: "/forum", label: t("nav.forum") },
    { href: "/help", label: t("nav.helpCenter") },
    { href: "/help-sessions", label: t("nav.helpSessions") },
    { href: "/sops", label: t("nav.sops") },
    { href: "/profile", label: t("nav.profile") },
    { href: "/notifications", label: t("layout.notifications") },
    { href: "/settings/notifications", label: t("layout.notificationSettings") },
    { href: "/reports/students", label: t("nav.progressReport") },
    { href: "/certificates", label: t("nav.certificates") },
  ];
}

/** Title of the current page: the longest nav link that matches it. */
export function usePageTitle(links: TitledLink[]): string | null {
  const [location] = useLocation();
  const all = [...links, ...sharedPages()];
  const match = all
    .filter((l) => location === l.href || (!l.exact && !/^\/dashboard\/[^/]+$/.test(l.href) && location.startsWith(`${l.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0];
  return match?.label ?? null;
}

/**
 * Phone app bar title. The school the person is working in is always there:
 * on the role's home its name (and the role), elsewhere the page's name with
 * the school's under it. For someone in several schools it is also the
 * switcher (components/schools/SchoolSwitcher.tsx). Hidden on tablets and
 * computers, whose top bar shows the school next to the page.
 */
export function MobileAppBarTitle({
  home,
  title,
  school,
}: {
  home: string;
  title: string | null;
  school: Parameters<typeof SchoolLogoTile>[0]["school"];
}) {
  const [location] = useLocation();
  const current = useCurrentSchool();
  const atHome = location.replace(/\/+$/, "") === home;
  if (current) {
    return (
      <div className="md:hidden flex min-w-0 flex-1 items-center" data-testid="app-bar-title">
        <SchoolSwitcher variant="phone" title={atHome ? null : title} />
      </div>
    );
  }
  if (atHome || !title) {
    return (
      <div className="md:hidden flex items-center gap-2 min-w-0 flex-1" data-testid="app-bar-title">
        <SchoolLogoTile school={school} className="h-7 w-7" />
        <span className="truncate text-[17px] font-semibold leading-tight text-foreground">{school?.name || "SolomonQuest"}</span>
      </div>
    );
  }
  return (
    <div className="md:hidden min-w-0 flex-1" data-testid="app-bar-title">
      <span className="block truncate text-[17px] font-semibold leading-tight text-foreground">{title}</span>
    </div>
  );
}

/** Shared top app bar classes: safe-area aware, 56px tall on phones. */
export const APP_BAR_CLASS =
  "sq-app-bar sticky top-0 z-20 flex items-center gap-1.5 border-b border-border/80 bg-card/95 backdrop-blur-md supports-[backdrop-filter]:bg-card/85 pt-[env(safe-area-inset-top,0px)] pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] print:hidden";
