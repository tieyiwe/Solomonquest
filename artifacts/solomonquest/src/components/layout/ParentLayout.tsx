import { useState } from "react";
import { HeaderBack } from "@/components/layout/HeaderBack";
import { useAuth } from "@/contexts/AuthContext";
import { ProfileMenu } from "@/components/layout/ProfileMenu";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { HelpCircle, LogOut } from "lucide-react";
import { TourOverlay, useTour } from "@/components/lazyOverlays";
import { HelpCenter, HelpButton } from "@/components/lazyOverlays";
import { BottomNav } from "@/components/layout/BottomNav";
import { MoreSheetAccount, type MoreSection } from "@/components/layout/MoreSheet";
import { getParentLinks, getParentMoreLinks } from "@/components/layout/navConfig";
import { APP_BAR_CLASS, MobileAppBarTitle, usePageTitle } from "@/components/layout/MobileAppBar";
import { NotificationBell } from "@/components/NotificationBell";

import { SchoolLogoTile } from "@/components/brand/SchoolLogo";
import { getGetMySchoolQueryKey, useGetMySchool } from "@workspace/api-client-react";
import { t } from "@/i18n";
interface ParentLayoutProps {
  children: React.ReactNode;
}

export function ParentLayout({ children }: ParentLayoutProps) {
  const { user, signOut } = useAuth();
  const [helpOpen, setHelpOpen] = useState(false);
  const { showTour, launchTour, closeTour } = useTour("parent");
  const { data: school } = useGetMySchool({ query: { queryKey: getGetMySchoolQueryKey(), enabled: !!user?.schoolId } });

  const getInitials = (firstName?: string | null, lastName?: string | null) => {
    return `${firstName?.[0] || ""}${lastName?.[0] || ""}`.toUpperCase() || "P";
  };

  // Phones: a tab bar like the other roles, with the rest in "More".
  const tabs = getParentLinks();
  const moreSections: MoreSection[] = [
    {
      items: [
        ...getParentMoreLinks().map((l) => ({ href: l.href, label: l.label, icon: l.icon })),
        { onSelect: () => setHelpOpen(true), label: t("nav.helpCenter"), icon: HelpCircle, testId: "more-help" },
      ],
    },
    { items: [{ onSelect: signOut, label: t("layout.signOut"), icon: LogOut, tone: "destructive" as const, testId: "more-sign-out" }] },
  ];
  const pageTitle = usePageTitle(tabs);
  const fullName = [user?.firstName, user?.lastName].filter(Boolean).join(" ");

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <header className={`${APP_BAR_CLASS} h-[calc(3.5rem+env(safe-area-inset-top,0px))] md:h-16 md:px-6 md:gap-3 justify-between`}>
        <div className="flex items-center gap-1.5 md:gap-2 min-w-0 flex-1">
          <HeaderBack home="/dashboard/parent" className="md:-ml-2" />
          <div className="hidden md:flex items-center gap-2 min-w-0">
            <SchoolLogoTile school={school} />
            <Link href="/dashboard/parent" className="min-w-0">
              <span className="block truncate text-base font-bold text-foreground tracking-tight">{school?.name || "SolomonQuest"}</span>
            </Link>
          </div>
          <MobileAppBarTitle home="/dashboard/parent" title={pageTitle} school={school} />
        </div>

        <div className="flex items-center gap-0.5 md:gap-3 shrink-0">
          <Link href="/help" className="hidden md:inline-flex h-10 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:text-foreground" aria-label={t("nav.helpCenter")}>
            <HelpCircle className="h-4 w-4" />
            <span className="hidden sm:inline">{t("layout.help")}</span>
          </Link>
          <div className="hidden md:flex items-center gap-2">
            <Avatar className="h-8 w-8 border">
              <AvatarImage src={user?.avatarUrl || ""} />
              <AvatarFallback className="bg-primary text-primary-foreground text-xs">
                {getInitials(user?.firstName, user?.lastName)}
              </AvatarFallback>
            </Avatar>
            <div className="flex flex-col">
              <span className="text-sm font-medium leading-tight">
                {user?.firstName} {user?.lastName}
              </span>
              <Badge variant="outline" className="w-fit text-xs py-0">
                {t("common.roles.parent")}
              </Badge>
            </div>
          </div>
          <NotificationBell />
          <ProfileMenu />
          <Button variant="ghost" size="icon" className="hidden md:inline-flex" onClick={signOut} title={t("layout.signOut")} aria-label={t("layout.signOutAria")}>
            <LogOut className="h-5 w-5 text-muted-foreground" />
          </Button>
        </div>
      </header>

      <main className="sq-page flex-1 px-4 py-5 md:p-6 lg:p-8 overflow-y-auto bg-background max-w-5xl w-full mx-auto has-bottom-nav md:pb-8">
        {children}
      </main>

      <BottomNav
        links={tabs}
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
              name={fullName || t("common.roles.parent")}
              detail={`${t("common.roles.parent")} · ${school?.name || "SolomonQuest"}`}
            />
          ),
          sections: moreSections,
        }}
      />

      <HelpButton onClick={() => setHelpOpen(true)} />
      {helpOpen && (
        <HelpCenter role="parent" onClose={() => setHelpOpen(false)} onStartTour={launchTour} />
      )}
      {showTour && <TourOverlay role="parent" onClose={closeTour} />}
    </div>
  );
}
