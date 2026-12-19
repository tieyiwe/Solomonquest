import { useState } from "react";
import { HeaderBack } from "@/components/layout/HeaderBack";
import { useAuth } from "@/contexts/AuthContext";
import { TourOverlay, useTour } from "@/components/lazyOverlays";
import { HelpCenter, HelpButton } from "@/components/lazyOverlays";
import { BottomNav } from "@/components/layout/BottomNav";
import { MoreSheetAccount, type MoreSection } from "@/components/layout/MoreSheet";
import { getTeacherLinks, pickTabs, TEACHER_TAB_HREFS } from "@/components/layout/navConfig";
import { APP_BAR_CLASS, MobileAppBarTitle, usePageTitle } from "@/components/layout/MobileAppBar";
import { NotificationBell } from "@/components/NotificationBell";
import { ProfileMenu } from "@/components/layout/ProfileMenu";
import { GlobalSearch } from "@/components/search/GlobalSearch";
import { FloatingDock, HeaderDock } from "@/components/layout/FloatingDock";
import { StickyNotesLayer } from "@/components/notes/StickyNotesLayer";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  HelpCircle,
  LogOut,
  LayoutDashboard,
  ClipboardList,
  FileText,
  BookOpen,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  BarChart2,
  CalendarCheck,
  CalendarDays,
  AlarmClock,
  MessageSquare,
  AlertTriangle,
  Library,
  BookOpenCheck,
} from "lucide-react";
import { useGetMySchool, useGetMyCourses } from "@workspace/api-client-react";
import { cn } from "@/lib/utils";
import { navIconActive, navIconIdle, navItemActive, navItemBase, navItemIdle, navSectionLabel } from "@/components/layout/navStyles";

import { SchoolLogoTile } from "@/components/brand/SchoolLogo";
import { t } from "@/i18n";
interface TeacherLayoutProps {
  children: React.ReactNode;
}

export function TeacherLayout({ children }: TeacherLayoutProps) {
  const { user, signOut } = useAuth();
  const [location] = useLocation();
  const [coursesExpanded, setCoursesExpanded] = useState(true);
  const [helpOpen, setHelpOpen] = useState(false);
  const { showTour, launchTour, closeTour } = useTour("teacher");

  const { data: school } = useGetMySchool({ query: { enabled: !!user?.schoolId } });
  const { data: courses, isLoading: isCoursesLoading } = useGetMyCourses();

  const getInitials = (firstName?: string | null, lastName?: string | null) => {
    return `${firstName?.[0] || ""}${lastName?.[0] || ""}`.toUpperCase() || "T";
  };

  const navLinks = getTeacherLinks();

  const isActive = (href: string, exact?: boolean) => {
    if (exact) return location === href;
    return location === href || location.startsWith(href + "/");
  };

  const isCourseActive = (courseId: string) =>
    location.startsWith(`/dashboard/teacher/courses/${courseId}`);

  const SidebarContent = () => (
    <div className="flex flex-col h-full">
      {/* Logo */}
      <div className="px-4 border-b border-sidebar-border flex items-center gap-2.5 h-16">
        <SchoolLogoTile school={school} />
        <Link href="/" className="min-w-0">
          <span className="block text-sm font-semibold text-sidebar-accent-foreground tracking-tight truncate">
            {school?.name || "SolomonQuest"}
          </span>
        </Link>
      </div>

      {/* Main Nav */}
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

        {/* My Courses Section */}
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
                      <Link href={`/dashboard/teacher/courses/${course.id}`}>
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
                  {t("layout.noCoursesAssigned")}
                </div>
              )}
            </div>
          )}
        </div>
      </nav>

      {/* User Footer */}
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
            <Badge variant="outline" className="w-fit text-[11px] py-0 border-sidebar-border text-sidebar-foreground/70">
              {t("common.roles.teacher")}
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
        <p className="text-center text-[8px] text-sidebar-foreground/40 tracking-[0.2em] uppercase mt-2">{t("layout.poweredBy")}</p>
      </div>
    </div>
  );

  const pageTitle = usePageTitle([
    ...navLinks,
    ...(courses ?? []).map((c: { id: string; title: string }) => ({ href: `/dashboard/teacher/courses/${c.id}`, label: c.title })),
  ]);

  return (
    <div className="min-h-screen bg-background flex">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex w-64 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground h-screen sticky top-0 shrink-0">
        <SidebarContent />
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top bar (phones: a compact app bar with the page's name) */}
        <header className={`${APP_BAR_CLASS} h-[calc(3.5rem+env(safe-area-inset-top,0px))] md:h-16 md:px-6 md:gap-3`}>
          <HeaderBack home="/dashboard/teacher" className="md:-ml-1" />
          <span className="font-semibold text-foreground hidden md:block">
            {t("layout.teacherDashboard")}
          </span>
          <MobileAppBarTitle home="/dashboard/teacher" title={pageTitle} school={school} />

          <div className="flex items-center gap-0.5 md:gap-2 ml-auto shrink-0">
            <HeaderDock />
            <GlobalSearch />
            <NotificationBell />
            <ProfileMenu />
          </div>
        </header>

        {/* Page Content */}
        <main className="sq-page flex-1 px-4 py-5 md:p-6 lg:p-8 overflow-y-auto bg-background has-bottom-nav md:pb-8 sq-dock-pad">
          {children}
        </main>
      </div>

      {/* Phone tab bar + "More" sheet */}
      <TeacherBottomNav />

      <HelpButton onClick={() => setHelpOpen(true)} />
      <FloatingDock />
      <StickyNotesLayer />
      {helpOpen && (
        <HelpCenter role="teacher" onClose={() => setHelpOpen(false)} onStartTour={launchTour} />
      )}
      {showTour && <TourOverlay role="teacher" onClose={closeTour} />}
    </div>
  );
}

/**
 * Teacher phone tab bar (Overview, Assignments, Gradebook, Attendance) and
 * the "More" sheet with everything else plus the teacher's courses. Also
 * used by teacher pages that draw their own shell (the overview, analytics).
 */
export function TeacherBottomNav() {
  const { user, signOut } = useAuth();
  const { data: school } = useGetMySchool({ query: { enabled: !!user?.schoolId } as never });
  const { data: courses } = useGetMyCourses();
  const navLinks = getTeacherLinks();
  const primary = pickTabs(navLinks, TEACHER_TAB_HREFS);
  const primaryHrefs = new Set(primary.map((l) => l.href));
  const overflow = navLinks.filter((l) => !primaryHrefs.has(l.href) && l.href !== "/help");
  const initials = `${user?.firstName?.[0] || ""}${user?.lastName?.[0] || ""}`.toUpperCase() || "T";
  const sections: MoreSection[] = [
    { items: overflow.map((l) => ({ href: l.href, label: l.label, icon: l.icon, exact: l.exact })) },
    {
      label: t("nav.myCourses"),
      items: (courses ?? []).map((c: { id: string; title: string; code?: string | null }) => ({
        href: `/dashboard/teacher/courses/${c.id}`,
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
    <BottomNav
      links={primary}
      more={{
        header: (
          <MoreSheetAccount
            avatar={
              <Avatar className="h-10 w-10 border border-border shrink-0">
                <AvatarImage src={user?.avatarUrl || ""} />
                <AvatarFallback className="bg-primary text-primary-foreground text-xs font-semibold">{initials}</AvatarFallback>
              </Avatar>
            }
            name={[user?.firstName, user?.lastName].filter(Boolean).join(" ") || t("common.roles.teacher")}
            detail={`${t("common.roles.teacher")} · ${school?.name || "SolomonQuest"}`}
          />
        ),
        sections,
      }}
    />
  );
}
