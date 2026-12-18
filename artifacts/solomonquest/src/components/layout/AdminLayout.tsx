import { useState } from "react";
import { t } from "@/i18n";
import { useAuth } from "@/contexts/AuthContext";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useGetMySchool } from "@workspace/api-client-react";
import { SchoolLogoTile } from "@/components/brand/SchoolLogo";
import {
  LayoutDashboard,
  Users,
  BookOpen,
  Settings,
  CheckSquare,
  FolderOpen,
  Menu,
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
import { ProfileMenu } from "@/components/layout/ProfileMenu";
import { HeaderBack } from "@/components/layout/HeaderBack";
import { GlobalSearch } from "@/components/search/GlobalSearch";
import { FloatingDock, HeaderDock } from "@/components/layout/FloatingDock";
import { NotificationBell } from "@/components/NotificationBell";
import { StickyNotesLayer } from "@/components/notes/StickyNotesLayer";
import { SchoolSwitcher } from "@/components/schools/SchoolSwitcher";
import { useMySchools } from "@/lib/memberships";
import {
  navIconActive,
  navIconIdle,
  navItemClass,
  navSectionLabel,
} from "@/components/layout/navStyles";

function getAdminLinks() {
  return [
  { href: "/dashboard/admin", label: t("nav.overview"), icon: LayoutDashboard },
  { href: "/calendar", label: t("nav.calendar"), icon: CalendarDays },
  { href: "/dashboard/admin/users", label: t("nav.users"), icon: Users },
  { href: "/dashboard/admin/courses", label: t("nav.courses"), icon: BookOpen },
  { href: "/dashboard/admin/tuition", label: t("nav.tuition"), icon: DollarSign },
  { href: "/dashboard/admin/accounting", label: t("nav.accounting"), icon: Wallet },
  { href: "/dashboard/admin/programs", label: t("nav.programs"), icon: Layers },
  { href: "/dashboard/admin/terms", label: t("nav.termsScheduling"), icon: CalendarRange },
  { href: "/dashboard/admin/admissions", label: t("nav.admissions"), icon: CheckSquare },
  { href: "/dashboard/admin/resources", label: t("nav.resources"), icon: FolderOpen },
  { href: "/dashboard/admin/certificates", label: t("nav.certificates"), icon: Award },
  { href: "/dashboard/admin/question-banks", label: t("nav.questionBanks"), icon: Library },
  { href: "/dashboard/admin/bulk-import", label: t("nav.bulkImport"), icon: Upload },
  { href: "/dashboard/admin/analytics", label: t("nav.analytics"), icon: BarChart2 },
  { href: "/dashboard/admin/activity", label: t("nav.activity"), icon: Activity },
  { href: "/dashboard/admin/at-risk", label: t("nav.atRisk"), icon: AlertTriangle },
  { href: "/dashboard/admin/attendance", label: t("nav.attendance"), icon: CalendarCheck },
  { href: "/dashboard/admin/audit-log", label: t("nav.auditLog"), icon: History },
  { href: "/chat", label: t("nav.chat"), icon: MessageSquare },
  { href: "/dashboard/admin/parent-digest", label: t("nav.parentDigest"), icon: Mail },
  { href: "/sops", label: t("nav.sops"), icon: BookOpenCheck },
  // Settings sub-links kept here so BottomNav includes them
  { href: "/dashboard/admin/reminders", label: t("nav.reminders"), icon: Bell },
  { href: "/dashboard/admin/branding", label: t("nav.branding"), icon: Paintbrush },
  { href: "/dashboard/admin/danger-zone", label: t("nav.dangerZone"), icon: AlertTriangle },
  { href: "/dashboard/admin/settings", label: t("nav.settings"), icon: Settings },
  ];
}

// Sidebar sections (display grouping only — routes and order of adminLinks are unchanged).
const NAV_GROUPS: { labelKey: string; hrefs: string[] }[] = [
  { labelKey: "nav.groups.overview", hrefs: ["/dashboard/admin", "/calendar", "/dashboard/admin/analytics", "/dashboard/admin/activity"] },
  {
    labelKey: "nav.groups.academics",
    hrefs: [
      "/dashboard/admin/users",
      "/dashboard/admin/courses",
      "/dashboard/admin/programs",
      "/dashboard/admin/terms",
      "/dashboard/admin/admissions",
      "/dashboard/admin/resources",
      "/dashboard/admin/at-risk",
      "/dashboard/admin/attendance",
      "/dashboard/admin/certificates",
      "/dashboard/admin/question-banks",
    ],
  },
  { labelKey: "nav.groups.finance", hrefs: ["/dashboard/admin/tuition", "/dashboard/admin/accounting"] },
  // Help Center lives once, in the sidebar footer (it opens the help drawer).
  { labelKey: "nav.groups.communication", hrefs: ["/chat", "/dashboard/admin/parent-digest"] },
  // Danger Zone lives under Settings (after Branding), not here.
  { labelKey: "nav.groups.administration", hrefs: ["/dashboard/admin/audit-log", "/dashboard/admin/bulk-import", "/sops"] },
];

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

function getSettingsSubLinks() {
  return [
    { href: "/dashboard/admin/reminders", label: t("nav.reminders"), icon: Bell },
    { href: "/dashboard/admin/branding", label: t("nav.branding"), icon: Paintbrush },
    { href: "/dashboard/admin/danger-zone", label: t("nav.dangerZone"), icon: AlertTriangle },
  ];
}

const SETTINGS_SUB_HREFS = ["/dashboard/admin/reminders", "/dashboard/admin/branding", "/dashboard/admin/danger-zone"];
const settingsHrefs = new Set(SETTINGS_SUB_HREFS);
function getMainLinks() {
  return getAdminLinks().filter(
    (l) => l.href !== "/dashboard/admin/settings" && !settingsHrefs.has(l.href)
  );
}

// Only the 4 most-used destinations get a bottom-nav tab of their own — the
// rest live behind "More", which opens the same drawer as the hamburger.
function getBottomNav() {
  const adminLinks = getAdminLinks();
  const byHref = (href: string) => adminLinks.find((l) => l.href === href)!;
  const primary = [
    byHref("/dashboard/admin"), // Overview
    byHref("/dashboard/admin/users"),
    byHref("/dashboard/admin/courses"),
    byHref("/chat"),
  ];
  const primaryHrefs = new Set(primary.map((l) => l.href));
  return { primary, overflow: adminLinks.filter((l) => !primaryHrefs.has(l.href)) };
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

export function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user, signOut } = useAuth();
  const [location] = useLocation();
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const { data: school } = useGetMySchool({ query: { enabled: !!user?.schoolId } });
  const { showTour, launchTour, closeTour } = useTour(user?.role as "admin" | "super_admin");
  const { primary: bottomNavPrimaryLinks, overflow: bottomNavOverflowLinks } = getBottomNav();
  const place = useCurrentPlace();
  const { data: mySchools } = useMySchools();
  const hasSeveralSchools = (mySchools?.schools.length ?? 0) > 1;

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
        {/* Top bar */}
        <header className="h-16 md:h-[4.5rem] bg-background/90 backdrop-blur supports-[backdrop-filter]:bg-background/75 border-b border-border/80 flex items-center px-3 md:px-8 gap-2 sticky top-0 z-20 print:hidden">
          {/* Mobile menu trigger */}
          <Sheet open={isMobileOpen} onOpenChange={setIsMobileOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="md:hidden shrink-0" aria-label={t("layout.openNavigation")}>
                <Menu className="h-5 w-5" />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-[min(18rem,85vw)] p-0 bg-sidebar text-sidebar-foreground border-r-0 flex flex-col gap-0 [&>button]:text-sidebar-foreground">
              <SheetTitle className="sr-only">{t("layout.navigation")}</SheetTitle>
              <div className="px-4 h-16 flex items-center border-b border-sidebar-border pr-12">
                <SidebarBrand school={school} />
              </div>
              <div className="flex-1 overflow-y-auto py-2">
                <NavLinks onClose={() => setIsMobileOpen(false)} />
              </div>
              <SidebarFooter
                onHelp={() => { setIsMobileOpen(false); setHelpOpen(true); }}
                onSignOut={signOut}
              />
            </SheetContent>
          </Sheet>

          <HeaderBack home="/dashboard/admin" className="-ml-1 md:-ml-3" />

          {hasSeveralSchools ? (
            <SchoolSwitcher compact className="md:hidden" />
          ) : (
            <div className="md:hidden flex items-center gap-2 min-w-0">
              <SchoolLogoTile school={school} className="h-7 w-7" />
              <span className="font-serif text-lg font-semibold leading-none truncate text-foreground">{school?.name || "SolomonQuest"}</span>
            </div>
          )}

          {/* Which school (for people in several) */}
          {hasSeveralSchools && (
            <div className="hidden md:flex items-center gap-4 min-w-0 shrink">
              <SchoolSwitcher />
              <span aria-hidden="true" className="h-6 w-px bg-border" />
            </div>
          )}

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

          <div className="flex items-center gap-1 md:gap-2 ml-auto shrink-0">
            <HeaderDock className="mr-1" />
            <GlobalSearch />
            <NotificationBell />
            <ProfileMenu />
          </div>
        </header>

        {/* Page Content */}
        <main className="flex-1 overflow-y-auto">
          <div className="sq-admin-main max-w-7xl mx-auto px-4 pt-6 sm:px-6 md:px-8 md:pt-9 lg:px-10 has-bottom-nav md:pb-10 sq-dock-pad">{children}</div>
        </main>
      </div>

      {/* Mobile Bottom Nav */}
      <BottomNav
        links={bottomNavPrimaryLinks}
        moreCount={bottomNavOverflowLinks.length}
        onMoreClick={() => setIsMobileOpen(true)}
        moreActive={bottomNavOverflowLinks.some(
          (l) => location === l.href || location.startsWith(`${l.href}/`)
        )}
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
