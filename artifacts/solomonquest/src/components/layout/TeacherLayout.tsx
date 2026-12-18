import { useState } from "react";
import { HeaderBack } from "@/components/layout/HeaderBack";
import { useAuth } from "@/contexts/AuthContext";
import { TourOverlay, useTour } from "@/components/lazyOverlays";
import { HelpCenter, HelpButton } from "@/components/lazyOverlays";
import { BottomNav } from "@/components/layout/BottomNav";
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
  Bell,
  Menu,
  LogOut,
  LayoutDashboard,
  ClipboardList,
  FileText,
  BookOpen,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  X,
  BarChart2,
  CalendarCheck,
  CalendarDays,
  AlarmClock,
  MessageSquare,
  AlertTriangle,
  Library,
  BookOpenCheck,
} from "lucide-react";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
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
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [coursesExpanded, setCoursesExpanded] = useState(true);
  const [helpOpen, setHelpOpen] = useState(false);
  const { showTour, launchTour, closeTour } = useTour("teacher");

  const { data: school } = useGetMySchool({ query: { enabled: !!user?.schoolId } });
  const { data: courses, isLoading: isCoursesLoading } = useGetMyCourses();

  const getInitials = (firstName?: string | null, lastName?: string | null) => {
    return `${firstName?.[0] || ""}${lastName?.[0] || ""}`.toUpperCase() || "T";
  };

  const navLinks = [
    { href: "/dashboard/teacher", label: t("nav.overview"), icon: LayoutDashboard, exact: true },
    { href: "/calendar", label: t("nav.calendar"), icon: CalendarDays, exact: false },
    { href: "/dashboard/teacher/assignments", label: t("nav.assignments"), icon: FileText, exact: false },
    { href: "/dashboard/teacher/gradebook", label: t("nav.gradebook"), icon: ClipboardList, exact: false },
    { href: "/dashboard/teacher/attendance", label: t("nav.attendance"), icon: CalendarCheck, exact: false },
    { href: "/dashboard/teacher/resources", label: t("nav.resources"), icon: FolderOpen, exact: false },
    { href: "/dashboard/teacher/analytics", label: t("nav.analytics"), icon: BarChart2, exact: false },
    { href: "/dashboard/teacher/at-risk", label: t("nav.atRisk"), shortLabel: t("nav.short.atRisk"), icon: AlertTriangle, exact: false },
    { href: "/dashboard/teacher/reminders", label: t("nav.reminders"), icon: AlarmClock, exact: false },
    { href: "/dashboard/teacher/question-banks", label: t("nav.questionBanks"), icon: Library, exact: false },
    { href: "/chat", label: t("nav.chat"), icon: MessageSquare, exact: false },
    { href: "/sops", label: t("nav.sops"), icon: BookOpenCheck, exact: false },
    { href: "/help", label: t("nav.helpCenter"), icon: HelpCircle, exact: false },
  ];

  // Only the 4 most-used destinations get their own bottom-nav tab — the
  // rest live behind "More", which opens the same drawer as the hamburger.
  const bottomNavPrimaryLinks = [navLinks[0], navLinks[1], navLinks[2], navLinks[7]];
  const bottomNavPrimaryHrefs = new Set(bottomNavPrimaryLinks.map((l) => l.href));
  const bottomNavOverflowLinks = navLinks.filter((l) => !bottomNavPrimaryHrefs.has(l.href));

  const isActive = (href: string, exact: boolean) => {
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
              onClick={() => setIsMobileMenuOpen(false)}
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
                      onClick={() => setIsMobileMenuOpen(false)}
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

  return (
    <div className="min-h-screen bg-background flex">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex w-64 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground h-screen sticky top-0 shrink-0">
        <SidebarContent />
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Header */}
        <header className="h-16 border-b bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/80 flex items-center justify-between gap-3 px-4 md:px-6 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            {/* Mobile Menu Trigger */}
            <Sheet open={isMobileMenuOpen} onOpenChange={setIsMobileMenuOpen}>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="md:hidden shrink-0" aria-label={t("layout.openNavigation")}>
                  <Menu className="h-5 w-5" />
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="w-[min(18rem,85vw)] p-0 gap-0 bg-sidebar text-sidebar-foreground border-sidebar-border [&>button]:text-sidebar-foreground">
                <SheetTitle className="sr-only">{t("layout.navigation")}</SheetTitle>
                <SidebarContent />
              </SheetContent>
            </Sheet>
            <HeaderBack home="/dashboard/teacher" className="-ml-1" />

            <span className="font-semibold text-foreground hidden md:block">
              {t("layout.teacherDashboard")}
            </span>
            <span className="md:hidden flex items-center gap-2 min-w-0 font-semibold text-foreground">
              <SchoolLogoTile school={school} className="h-7 w-7" />
              <span className="truncate">{school?.name || "SolomonQuest"}</span>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <HeaderDock />
            <GlobalSearch />
            <Button variant="ghost" size="icon" className="rounded-full relative" aria-label={t("layout.notifications")}>
              <Bell className="h-5 w-5 text-muted-foreground" />
            </Button>
            <ProfileMenu />
          </div>
        </header>

        {/* Page Content */}
        <main className="flex-1 px-4 py-5 md:p-6 lg:p-8 overflow-y-auto bg-background has-bottom-nav md:pb-8 sq-dock-pad">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Nav */}
      <BottomNav
        links={bottomNavPrimaryLinks}
        moreCount={bottomNavOverflowLinks.length}
        onMoreClick={() => setIsMobileMenuOpen(true)}
        moreActive={bottomNavOverflowLinks.some((l) => isActive(l.href, l.exact))}
      />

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
