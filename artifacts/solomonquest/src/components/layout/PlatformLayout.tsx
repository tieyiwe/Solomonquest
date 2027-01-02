import type { ReactNode } from "react";
import { Link } from "wouter";
import { Shield } from "lucide-react";
import { EmailVerifyBanner } from "@/components/account/EmailVerification";
import { HeaderBack } from "@/components/layout/HeaderBack";
import { APP_BAR_CLASS } from "@/components/layout/MobileAppBar";
import { ProfileMenu } from "@/components/layout/ProfileMenu";
import { NotificationBell } from "@/components/NotificationBell";
import { useAuth } from "@/contexts/AuthContext";
import { t } from "@/i18n";

/**
 * The shared pages (profile, notifications, help...) for platform staff, who
 * work in no school: they used to get the student menu ("Student", with
 * Assignments, Tuition...) or a school admin's, whose links all led back to
 * the console. The console is their only home, so that is what this links to.
 */
export function PlatformLayout({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return (
    <div className="min-h-screen bg-background flex flex-col" data-testid="platform-layout">
      <header className={`${APP_BAR_CLASS} min-h-[calc(3.5rem+env(safe-area-inset-top,0px))] md:px-6 justify-between`}>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <HeaderBack home="/super_admin" className="md:-ml-2" />
          <Link href="/super_admin" className="inline-flex min-h-10 min-w-0 items-center gap-2 rounded-md px-1.5 text-sm font-semibold text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Shield className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{t("nav.platformAdmin")}</span>
          </Link>
        </div>
        <div className="flex shrink-0 items-center gap-0.5 md:gap-2">
          {user?.role === "super_admin" && <NotificationBell />}
          <ProfileMenu />
        </div>
      </header>
      <main className="sq-page flex-1 w-full max-w-7xl mx-auto px-4 py-5 md:p-8">
        <EmailVerifyBanner />
        {children}
      </main>
    </div>
  );
}
