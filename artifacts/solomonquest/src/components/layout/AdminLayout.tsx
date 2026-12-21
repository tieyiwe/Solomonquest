import { useState } from "react";
import { EmailVerifyBanner } from "@/components/account/EmailVerification";
import { t } from "@/i18n";
import { useAuth } from "@/contexts/AuthContext";
import { Link, useLocation } from "wouter";
import { useGetMySchool } from "@workspace/api-client-react";
import { SchoolLogoTile } from "@/components/brand/SchoolLogo";
import {
  LayoutDashboard,
  Users,
  BookOpen,
  Settings,
  CheckSquare,
  FolderOpen,
  LogOut,
  ChevronRight,
  HelpCircle,
  BarChart2,
  Bell,
  AlertTriangle,
  MessageSquare,
  Paintbrush,
  ChevronDown,
  Layers,
  CalendarDays,
  CalendarRange,
  History,
  DollarSign,
  Wallet,
  Shield,
  Award,
  Upload,
  Library,
  Mail,
  Activity,
  LayoutGrid,
  CalendarCheck,
  BookOpenCheck,
} from "lucide-react";
import { TourOverlay, useTour } from "@/components/lazyOverlays";
import { HelpCenter } from "@/components/lazyOverlays";
import { BottomNav } from "@/components/layout/BottomNav";
import { MoreSheetAccount, type MoreSection } from "@/components/layout/MoreSheet";
import { APP_BAR_CLASS, MobileAppBarTitle, usePageTitle } from "@/components/layout/MobileAppBar";
import { ProfileMenu } from "@/components/layout/ProfileMenu";
import { HeaderBack } from "@/components/layout/HeaderBack";
import { GlobalSearch } from "@/components/search/GlobalSearch";
import { FloatingDock, HeaderDock } from "@/components/layout/FloatingDock";
import { NotificationBell } from "@/components/NotificationBell";
import { StickyNotesLayer } from "@/components/notes/StickyNotesLayer";
import { SchoolSwitcher, useSchoolsMoreSection } from "@/components/schools/SchoolSwitcher";
import { useMySchools } from "@/lib/memberships";
import { PersonAvatar } from "@/components/common/PersonAvatar";
import { personName } from "@/lib/initials";
import { roleLabel } from "@/lib/roleHome";
import {
  getAdminLinks,
  getMainLinks,
  getSettingsSubLinks,
  NAV_GROUPS,
  SETTINGS_SUB_HREFS,
  getAdminBottomNav,
} from "@/components/layout/navConfig";
import {
  navIconActive,
  navIconIdle,
  navItemClass,
  navSectionLabel,
} from "@/components/layout/navStyles";

/** Section + page name for the top bar ("Finance · Tuition"). */
function useCurrentPlace(): { section: string | null; page: string | null } {
  const [location] = useLocation();
  const links = getAdminLinks();
  const match = links
    .filter((l) => (l.href === "/dashboard/admin" ? location === l.href : location === l.href || location.startsWith(`${l.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0];
  if (location === "/dashboard/admin/schools") return { section: t("schools.nav.group"), page: t("schools.overview.title") };
  if (!match) return { section: null, page: null };
  if (SETTINGS_SUB_HREFS.includes(match.href) || match.href === "/dashboard/admin/settings") {
    return { section: t("nav.groups.school"), page: match.label };
  }
  const group = NAV_GROUPS.find((g) => g.hrefs.includes(match.href));
  return { section: group ? t(group.labelKey) : null, page: match.label };
}

function NavLinks({ onClose }: { onClose?: () => void }) {
  const { user } = useAuth();
  const [location] = useLocation();
  const isInSettings =
    location.startsWith("/dashboard/admin/settings") ||
    SETTINGS_SUB_HREFS.some((href) => location.startsWith(href));
  const mainLinks = getMainLinks();
  const settingsSubLinks = getSettingsSubLinks();

  // Submenu is open when on any settings page, OR when user manually opened it
  const [manualOpen, setManualOpen] = useState(false);
  const settingsOpen = isInSettings || manualOpen;

  const renderLink = (link: ReturnType<typeof getMainLinks>[number]) => {
    const Icon = link.icon;
    const isActive =
      link.href === "/dashboard/admin"
        ? location === "/dashboard/admin"
        : location.startsWith(link.href);
    return (
      <Link key={link.href} href={link.href}>
        <button
          onClick={onClose}
          aria-current={isActive ? "page" : undefined}
          className={navItemClass(isActive)}
        >
          <Icon className={isActive ? navIconActive : navIconIdle} aria-hidden="true" />
          <span className="truncate">{link.label}</span>
        </button>
      </Link>
    );
  };

  // Visual grouping only: every link in mainLinks still renders exactly once.
  const grouped = new Set(NAV_GROUPS.flatMap((g) => g.hrefs));
  const ungrouped = mainLinks.filter((l) => !grouped.has(l.href));
  const { data: mySchools } = useMySchools();
  const allSchoolsActive = location === "/dashboard/admin/schools";

  return (
    <nav aria-label={t("layout.adminNavigation")} className="flex flex-col gap-0.5 px-3 pb-3 pt-1">
      {mySchools?.canViewOverview && (
        <div className="flex flex-col gap-0.5">
          <p className={navSectionLabel}>{t("schools.nav.group")}</p>
          <Link href="/dashboard/admin/schools">
            <button onClick={onClose} aria-current={allSchoolsActive ? "page" : undefined} className={navItemClass(allSchoolsActive)} data-testid="nav-all-schools">
              <LayoutGrid className={allSchoolsActive ? navIconActive : navIconIdle} aria-hidden="true" />
              <span className="truncate">{t("schools.overview.title")}</span>
            </button>
          </Link>
        </div>
      )}
      {NAV_GROUPS.map((group) => {
        const links = group.hrefs
          .map((href) => mainLinks.find((l) => l.href === href))
          .filter((l): l is ReturnType<typeof getMainLinks>[number] => !!l);
        if (!links.length) return null;
        return (
          <div key={group.labelKey} role="group" aria-label={t(group.labelKey)} className="flex flex-col gap-0.5">
            <p className={navSectionLabel}>{t(group.labelKey)}</p>
            {links.map(renderLink)}
          </div>
        );
      })}
      {ungrouped.map(renderLink)}

      {/* Settings group — always last, sub-items expand downward */}
      <div className="flex flex-col gap-0.5">
        <p className={navSectionLabel}>{t("nav.groups.school")}</p>
        <Link href="/dashboard/admin/settings">
          <button
            onClick={() => { setManualOpen(true); onClose?.(); }}
            aria-expanded={settingsOpen}
            aria-current={location === "/dashboard/admin/settings" ? "page" : undefined}
            className={navItemClass(location === "/dashboard/admin/settings")}
          >
            <Settings className={isInSettings ? navIconActive : navIconIdle} aria-hidden="true" />
            <span>{t("nav.settings")}</span>
            <span className="ml-auto">
              {settingsOpen
                ? <ChevronDown className="h-3.5 w-3.5 opacity-60" aria-hidden="true" />
                : <ChevronRight className="h-3.5 w-3.5 opacity-60" aria-hidden="true" />}
            </span>
          </button>
        </Link>

        <div
          className="overflow-hidden transition-all duration-200 ease-in-out"
          style={{ maxHeight: settingsOpen ? "200px" : "0px", opacity: settingsOpen ? 1 : 0 }}
        >
          <div className="mt-0.5 ml-5 pl-2 border-l border-sidebar-border flex flex-col gap-0.5">
            {settingsSubLinks.map((link) => {
              const Icon = link.icon;
              const isActive = location.startsWith(link.href);
              return (
                <Link key={link.href} href={link.href}>
                  <button
                    onClick={onClose}
                    aria-current={isActive ? "page" : undefined}
                    className={navItemClass(isActive)}
                  >
                    <Icon className={isActive ? navIconActive : navIconIdle} aria-hidden="true" />
                    <span>{link.label}</span>
                  </button>
                </Link>
              );
            })}
          </div>
        </div>
      </div>

      {user?.role === "super_admin" && (
        <div className="mt-2 pt-2 border-t border-sidebar-border">
          <Link href="/super_admin">
            <button onClick={onClose} className={navItemClass(false)}>
              <Shield className={navIconIdle} aria-hidden="true" />
              <span>{t("nav.platformAdmin")}</span>
            </button>
          </Link>
        </div>
      )}
    </nav>
  );
}

function SidebarBrand({ school }: { school: Parameters<typeof SchoolLogoTile>[0]["school"] }) {
  return (
    <div className="flex items-center gap-3 min-w-0">
      <SchoolLogoTile school={school} className="h-9 w-9" />
      <div className="min-w-0">
        <p className="font-serif text-[1.15rem] font-semibold leading-tight text-sidebar-accent-foreground truncate">
          {school?.name || "SolomonQuest"}
        </p>
        <p className="mt-0.5 text-[0.65rem] font-semibold uppercase tracking-[0.16em] text-sidebar-foreground/65">
          {t("layout.adminPanel")}
        </p>
      </div>
    </div>
  );
}

function SidebarFooter({ onHelp, onSignOut }: { onHelp: () => void; onSignOut: () => void }) {
  return (
    <div className="p-3 border-t border-sidebar-border space-y-0.5">
      <button type="button" onClick={onHelp} className={navItemClass(false)}>
        <HelpCircle className={navIconIdle} aria-hidden="true" />
        <span className="truncate">{t("nav.helpCenter")}</span>
      </button>
      <button
        type="button"
        onClick={onSignOut}
        className={`${navItemClass(false)} hover:!text-sidebar-accent-foreground`}
      >
        <LogOut className={navIconIdle} aria-hidden="true" />
        <span className="truncate">{t("layout.signOut")}</span>
      </button>
      <p className="pt-2 text-center text-[0.625rem] font-medium uppercase tracking-[0.2em] text-sidebar-foreground/55">{t("layout.poweredBy")}</p>
    </div>
  );
}

/** "More" tab sheet: everything not in the tab bar, in the sidebar's groups. */
function getMoreSections(opts: { isSuperAdmin: boolean; canViewOverview: boolean; onHelp: () => void; onSignOut: () => void }): MoreSection[] {
  const { primary } = getAdminBottomNav();
  const primaryHrefs = new Set(primary.map((l) => l.href));
  const main = getMainLinks();
  const sections: MoreSection[] = [];
  if (opts.canViewOverview) {
    sections.push({ label: t("schools.nav.group"), items: [{ href: "/dashboard/admin/schools", label: t("schools.overview.title"), icon: LayoutGrid }] });
  }
  for (const group of NAV_GROUPS) {
    const items = group.hrefs
      .filter((href) => !primaryHrefs.has(href))
      .map((href) => main.find((l) => l.href === href))
      .filter((l): l is ReturnType<typeof getMainLinks>[number] => !!l)
      .map((l) => ({ href: l.href, label: l.label, icon: l.icon, exact: l.href === "/dashboard/admin" }));
    sections.push({ label: t(group.labelKey), items });
  }
  sections.push({
    label: t("nav.groups.school"),
    items: [
      { href: "/dashboard/admin/settings", label: t("nav.settings"), icon: Settings },
      ...getSettingsSubLinks().map((l) => ({ href: l.href, label: l.label, icon: l.icon })),
      ...(opts.isSuperAdmin ? [{ href: "/super_admin", label: t("nav.platformAdmin"), icon: Shield }] : []),
    ],
  });
  sections.push({
    items: [
      { onSelect: opts.onHelp, label: t("nav.helpCenter"), icon: HelpCircle, testId: "more-help" },
      { onSelect: opts.onSignOut, label: t("layout.signOut"), icon: LogOut, tone: "destructive" as const, testId: "more-sign-out" },
    ],
  });
  return sections;
}

export function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user, signOut } = useAuth();
  const [location] = useLocation();
  const [helpOpen, setHelpOpen] = useState(false);
  const { data: school } = useGetMySchool({ query: { enabled: !!user?.schoolId } });
  const { showTour, launchTour, closeTour } = useTour(user?.role as "admin" | "super_admin");
  const { primary: bottomNavPrimaryLinks } = getAdminBottomNav();
  const place = useCurrentPlace();
  const { data: mySchools } = useMySchools();
  const schoolsSection = useSchoolsMoreSection();
  const atHome = location.replace(/\/+$/, "") === "/dashboard/admin";
  const sharedTitle = usePageTitle([]);
  const pageTitle = place.page ?? sharedTitle;
  const fullName = personName(user);

  return (
    <div className="min-h-screen bg-background flex">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex w-64 flex-col bg-sidebar text-sidebar-foreground border-r border-sidebar-border h-screen sticky top-0 shrink-0 print:hidden">
        <div className="px-4 h-[4.5rem] flex items-center border-b border-sidebar-border">
          <Link href="/dashboard/admin" className="min-w-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring">
            <SidebarBrand school={school} />
          </Link>
        </div>

        <div className="flex-1 overflow-y-auto py-2 [scrollbar-width:thin]">
          <NavLinks />
        </div>

        <SidebarFooter onHelp={() => setHelpOpen(true)} onSignOut={signOut} />
      </aside>

      {/* Main */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top bar (phones: a compact app bar with the page's name) */}
        <header className={`${APP_BAR_CLASS} h-[calc(3.5rem+env(safe-area-inset-top,0px))] md:h-[4.5rem] md:bg-background/90 md:supports-[backdrop-filter]:bg-background/75 md:px-8 md:gap-2`}>
          <HeaderBack home="/dashboard/admin" className="md:-ml-3" />

          {/* Phones: the page, with the school it belongs to under it */}
          <MobileAppBarTitle home="/dashboard/admin" title={atHome ? null : pageTitle} school={school} />

          {/* Which school you're in: always shown (the switcher for people in several) */}
          <div className="hidden md:flex items-center gap-4 min-w-0 shrink">
            <SchoolSwitcher />
            <span aria-hidden="true" className="h-6 w-px bg-border" />
          </div>

          {/* Where you are */}
          <div className="hidden md:flex items-center gap-2.5 min-w-0 text-sm" data-testid="admin-place">
            {place.section && place.section !== place.page && (
              <>
                <span className="sq-label text-muted-foreground">{place.section}</span>
                <span aria-hidden="true" className="h-px w-5 bg-gold/80" />
              </>
            )}
            {place.page && <span className="font-medium text-foreground truncate">{place.page}</span>}
          </div>

          <div className="flex items-center gap-0.5 md:gap-2 ml-auto shrink-0">
            <HeaderDock className="mr-1" />
            <GlobalSearch />
            <NotificationBell />
            <ProfileMenu />
          </div>
        </header>

        {/* Page Content */}
        <main className="flex-1 overflow-y-auto">
          <div className="sq-admin-main sq-page max-w-7xl mx-auto px-4 pt-5 sm:px-6 md:px-8 md:pt-9 lg:px-10 has-bottom-nav md:pb-10 sq-dock-pad"><EmailVerifyBanner />{children}</div>
        </main>
      </div>

      {/* Phone tab bar + "More" sheet */}
      <BottomNav
        links={bottomNavPrimaryLinks}
        more={{
          header: (
            <MoreSheetAccount
              avatar={<PersonAvatar person={user} className="h-10 w-10" textClassName="text-sm" />}
              name={fullName || t("layout.adminPanel")}
              detail={`${roleLabel(user?.role)} · ${school?.name || "SolomonQuest"}`}
            />
          ),
          sections: [
            ...(schoolsSection ? [schoolsSection] : []),
            ...getMoreSections({
              isSuperAdmin: user?.role === "super_admin",
              canViewOverview: !!mySchools?.canViewOverview,
              onHelp: () => setHelpOpen(true),
              onSignOut: signOut,
            }),
          ],
        }}
      />

      {/* Notes + assistant */}
      <FloatingDock />
      <StickyNotesLayer />

      {/* Help Center drawer */}
      {helpOpen && (
        <HelpCenter
          role={user?.role as "admin" | "super_admin"}
          onClose={() => setHelpOpen(false)}
          onStartTour={launchTour}
        />
      )}

      {/* Guided tour */}
      {showTour && (
        <TourOverlay role={user?.role as "admin" | "super_admin"} onClose={closeTour} />
      )}
    </div>
  );
}
