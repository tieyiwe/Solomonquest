import { APP_BAR_CLASS } from "@/components/layout/MobileAppBar";
import { ProfileMenu } from "@/components/layout/ProfileMenu";
import { NotificationBell } from "@/components/NotificationBell";
import { SchoolSwitcher } from "@/components/schools/SchoolSwitcher";
import { cn } from "@/lib/utils";

/** Height of SchoolTopBar, for full-screen pages that size themselves to the viewport. */
export const SCHOOL_TOP_BAR_HEIGHT = "calc(3.5rem + env(safe-area-inset-top, 0px))";

/**
 * The top bar of pages that draw their own full-screen layout (chat,
 * messages): the school the person is working in (the switcher for people in
 * several) with the page's name, and their account at the right, like every
 * other page's header.
 */
export function SchoolTopBar({ title, className }: { title: string; className?: string }) {
  return (
    <header className={cn(APP_BAR_CLASS, "h-[calc(3.5rem+env(safe-area-inset-top,0px))] shrink-0 gap-2 px-3 md:px-5", className)} data-testid="school-top-bar">
      <div className="md:hidden flex min-w-0 flex-1 items-center" data-testid="app-bar-title">
        <SchoolSwitcher variant="phone" title={title} />
      </div>
      <div className="hidden md:flex min-w-0 flex-1 items-center gap-4">
        <SchoolSwitcher />
        <span aria-hidden="true" className="h-6 w-px bg-border" />
        <span className="truncate text-sm font-medium text-foreground">{title}</span>
      </div>
      <div className="flex shrink-0 items-center gap-0.5 md:gap-2">
        <NotificationBell />
        <ProfileMenu />
      </div>
    </header>
  );
}
