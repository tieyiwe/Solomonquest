import { useState } from "react";
import { HeaderBack } from "@/components/layout/HeaderBack";
import { useAuth } from "@/contexts/AuthContext";
import { ProfileMenu } from "@/components/layout/ProfileMenu";
import { GlobalSearch } from "@/components/search/GlobalSearch";
import { StickyNotesLayer } from "@/components/notes/StickyNotesLayer";
import { FloatingDock, HeaderDock } from "@/components/layout/FloatingDock";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  HelpCircle,
  Bell,
  LogOut,
  LayoutDashboard,
  FileText,
  FolderOpen,
  BookOpen,
  ChevronDown,
  ChevronRight,
  MessageSquare,
  Scroll,
  ClipboardList,
  CalendarDays,
  Wallet,
  FileBarChart,
  Award,
  Mail,
  BookOpenCheck,
} from "lucide-react";
import { BottomNav } from "@/components/layout/BottomNav";
import { MoreSheetAccount, type MoreSection } from "@/components/layout/MoreSheet";
import { getStudentLinks, pickTabs, STUDENT_TAB_HREFS } from "@/components/layout/navConfig";
import { APP_BAR_CLASS, MobileAppBarTitle, usePageTitle } from "@/components/layout/MobileAppBar";
import {
  useGetMySchool,
  useGetMyCourses,
  useListNotifications,
} from "@workspace/api-client-react";
import { cn } from "@/lib/utils";
import { navIconActive, navIconIdle, navItemActive, navItemBase, navItemIdle, navSectionLabel } from "@/components/layout/navStyles";

import { SchoolLogoTile } from "@/components/brand/SchoolLogo";
import { t } from "@/i18n";
interface StudentLayoutProps {
  children: React.ReactNode;
  /** Focus mode (e.g. while taking a quiz): no tab bar or dock on phones, so
   *  the page can keep its own actions at the bottom of the screen. */
  focus?: boolean;
}

export function StudentLayout({ children, focus = false }: StudentLayoutProps) {
  const { user, signOut } = useAuth();
  const [location] = useLocation();
  const [coursesExpanded, setCoursesExpanded] = useState(true);

  const { data: school } = useGetMySchool({ query: { enabled: !!user?.schoolId } });
  const { data: courses, isLoading: isCoursesLoading } = useGetMyCourses();
  const { data: notifications } = useListNotifications();

  const unreadCount = notifications?.filter((n) => !n.isRead).length ?? 0;

  const getInitials = (firstName?: string | null, lastName?: string | null) => {
    return `${firstName?.[0] || ""}${lastName?.[0] || ""}`.toUpperCase() || "S";
  };

  const navLinks = getStudentLinks(user?.role);

  // Only the 4 most-used destinations get their own bottom-nav tab — the
  // rest live behind "More", a bottom sheet (with the student's courses).
  const bottomNavPrimaryLinks = pickTabs(navLinks, STUDENT_TAB_HREFS);
  const bottomNavPrimaryHrefs = new Set(bottomNavPrimaryLinks.map((l) => l.href));
  const bottomNavOverflowLinks = navLinks.filter((l) => !bottomNavPrimaryHrefs.has(l.href));

  const isActive = (href: string, exact?: boolean) => {
    if (exact) return location === href;
    return location === href || location.startsWith(href + "/");
  };

  const isCourseActive = (courseId: string) =>
    location.startsWith(`/dashboard/student/courses/${courseId}`);

  const SidebarContent = () => (
    <div className="flex flex-col h-full">
      <div className="px-4 border-b border-sidebar-border flex items-center gap-2.5 h-16">
        <SchoolLogoTile school={school} />
        <Link href="/" className="min-w-0">
          <span className="block text-sm font-semibold text-sidebar-accent-foreground tracking-tight truncate">
            {school?.name || "SolomonQuest"}
          </span>
        </Link>
      </div>

      <nav aria-label={t("layout.mainNavigation")} className="flex-1 overflow-y-auto p-3 space-y-0.5">
        {navLinks.map((link) => {
          const Icon = link.icon;
          const active = isActive(link.href, link.exact);
          return (
            <Button
              key={link.href}
              variant="ghost"
              className={cn(navItemBase, "justify-start h-auto", active ? navItemActive : navItemIdle)}
              asChild
            >
              <Link href={link.href} aria-current={active ? "page" : undefined}>
                <Icon className={active ? navIconActive : navIconIdle} aria-hidden="true" />
                {link.label}
              </Link>
            </Button>
          );
        })}

        <div className="pt-2">
          <button
            onClick={() => setCoursesExpanded(!coursesExpanded)}
            aria-expanded={coursesExpanded}
            className={cn(navSectionLabel, "w-full flex items-center justify-between rounded-md hover:text-sidebar-foreground/80 transition-colors")}
          >
            <span>{t("nav.myCourses")}</span>
            {coursesExpanded ? (
              <ChevronDown className="h-3 w-3" />
            ) : (
              <ChevronRight className="h-3 w-3" />
            )}
          </button>

          {coursesExpanded && (
            <div className="mt-1 space-y-0.5">
              {isCoursesLoading ? (
                <div className="px-3 space-y-2 py-2">
                  {[1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-7 w-full rounded" />
                  ))}
                </div>
              ) : courses && courses.length > 0 ? (
                courses.map((course) => {
                  const active = isCourseActive(course.id);
                  return (
                    <Button
                      key={course.id}
                      variant="ghost"
                      className={cn(navItemBase, "justify-start h-auto py-1.5", active ? navItemActive : navItemIdle)}
                      asChild
                            >
                      <Link href={`/dashboard/student/courses/${course.id}`}>
                        <div className="flex items-center gap-2 w-full min-w-0">
                          <div className="h-6 w-6 rounded-md bg-sidebar-primary/15 flex items-center justify-center shrink-0" aria-hidden="true">
                            <BookOpen className="h-3.5 w-3.5 text-sidebar-primary" />
                          </div>
                          <div className="min-w-0 text-left">
                            <div className="text-xs font-medium truncate">{course.title}</div>
                            {course.code && (
                              <div className="text-[11px] text-sidebar-foreground/55 truncate font-normal">
                                {course.code}
                              </div>
                            )}
                          </div>
                        </div>
                      </Link>
                    </Button>
                  );
                })
              ) : (
                <div className="px-3 py-2 text-xs text-sidebar-foreground/55">
                  {t("layout.noCoursesEnrolled")}
                </div>
              )}
            </div>
          )}
        </div>
      </nav>

      <div className="p-3 border-t border-sidebar-border">
        <div className="flex items-center gap-3 mb-2 px-2 py-2 rounded-lg">
          <Avatar className="h-8 w-8 border border-sidebar-border shrink-0">
            <AvatarImage src={user?.avatarUrl || ""} />
            <AvatarFallback className="bg-sidebar-primary text-sidebar-primary-foreground text-xs font-semibold">
              {getInitials(user?.firstName, user?.lastName)}
            </AvatarFallback>
          </Avatar>
          <div className="flex flex-col overflow-hidden flex-1 min-w-0">
            <span className="text-sm font-medium text-sidebar-accent-foreground truncate">
              {user?.firstName} {user?.lastName}
            </span>
            <Badge
              variant="outline"
              className="w-fit text-[11px] py-0 border-sidebar-border text-sidebar-foreground/70"
            >
              {t("common.roles.student")}
            </Badge>
          </div>
        </div>
        <Button
          variant="ghost"
          className="w-full justify-start text-sidebar-foreground/70 hover:text-destructive hover:bg-destructive/15 h-9 text-sm"
          onClick={signOut}
        >
          <LogOut className="mr-2.5 h-4 w-4" />
          {t("layout.signOut")}
        </Button>
      </div>
    </div>
  );

  const roleName = user?.role === "staff" ? t("layout.roles.staff") : t("common.roles.student");
  const pageTitle = usePageTitle([
    ...navLinks,
    ...(courses ?? []).map((c: { id: string; title: string }) => ({ href: `/dashboard/student/courses/${c.id}`, label: c.title })),
  ]);
  const moreSections: MoreSection[] = [
    { items: bottomNavOverflowLinks.filter((l) => l.href !== "/help").map((l) => ({ href: l.href, label: l.label, icon: l.icon, exact: l.exact })) },
    {
      label: t("nav.myCourses"),
      items: (courses ?? []).map((c: { id: string; title: string; code?: string | null }) => ({
        href: `/dashboard/student/courses/${c.id}`,
        label: c.title,
        hint: c.code ?? undefined,
        icon: BookOpen,
      })),
    },
    {
      items: [
        { href: "/help", label: t("nav.helpCenter"), icon: HelpCircle },
        { onSelect: signOut, label: t("layout.signOut"), icon: LogOut, tone: "destructive" as const, testId: "more-sign-out" },
      ],
    },
  ];

  return (
    <div className="min-h-screen bg-background flex">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-[60] focus:rounded-md focus:bg-card focus:px-4 focus:py-2.5 focus:text-sm focus:font-medium focus:shadow-lg focus:ring-2 focus:ring-ring"
      >
        {t("public.nav.skipToContent")}
      </a>
      <aside className="hidden md:flex w-64 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground h-screen sticky top-0 shrink-0">
        <SidebarContent />
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <header className={`${APP_BAR_CLASS} h-[calc(3.5rem+env(safe-area-inset-top,0px))] md:h-16 md:px-6 md:gap-3`}>
          <HeaderBack home="/dashboard/student" className="md:-ml-1" />
          <span className="font-semibold text-foreground hidden md:block">{t("layout.studentDashboard")}</span>
          <MobileAppBarTitle home="/dashboard/student" title={pageTitle} school={school} />

          <div className="flex items-center gap-0.5 md:gap-2 ml-auto shrink-0">
            <HeaderDock />
            <GlobalSearch />
            <Button variant="ghost" size="icon" className="rounded-full relative" asChild>
              <Link href="/notifications" aria-label={unreadCount > 0 ? t("layout.notificationsUnread", { count: unreadCount }) : t("layout.notifications")}>
                <Bell className="h-5 w-5 text-muted-foreground" />
                {unreadCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 h-4 w-4 rounded-full bg-destructive text-destructive-foreground text-xs flex items-center justify-center font-bold">
                    {unreadCount > 9 ? "9+" : unreadCount}
                  </span>
                )}
              </Link>
            </Button>
            <ProfileMenu />
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className={cn("sq-page flex-1 min-w-0 px-4 py-5 md:p-6 lg:p-8 bg-background focus:outline-none", focus ? "pb-8" : "has-bottom-nav md:pb-8 sq-dock-pad")}>
          {children}
        </main>
      </div>

      {/* Phone tab bar + "More" sheet */}
      <BottomNav
        hidden={focus}
        links={bottomNavPrimaryLinks}
        more={{
          header: (
            <MoreSheetAccount
              avatar={
                <Avatar className="h-10 w-10 border border-border shrink-0">
                  <AvatarImage src={user?.avatarUrl || ""} />
                  <AvatarFallback className="bg-primary text-primary-foreground text-xs font-semibold">
                    {getInitials(user?.firstName, user?.lastName)}
                  </AvatarFallback>
                </Avatar>
              }
              name={[user?.firstName, user?.lastName].filter(Boolean).join(" ") || roleName}
              detail={`${roleName} · ${school?.name || "SolomonQuest"}`}
            />
          ),
          sections: moreSections,
        }}
      />
      {!focus && <FloatingDock />}
      <StickyNotesLayer />
    </div>
  );
}
