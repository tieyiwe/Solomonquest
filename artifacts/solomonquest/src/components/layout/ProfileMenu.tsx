import { useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { Link } from "wouter";
import { SchoolSwitcherDialog } from "@/components/SchoolSwitcherDialog";
import { useMySchools } from "@/lib/memberships";
import { getLinkedSchools } from "@/lib/schoolSwitch";
import { LanguageMenuItems, ThemeMenuItems } from "@/components/ThemeMenuItems";
import { roleLabel } from "@/lib/roleHome";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  LogOut,
  User,
  Bell,
  Settings,
  Shield,
  Building2,
} from "lucide-react";
import { t } from "@/i18n";

function getInitials(firstName?: string | null, lastName?: string | null) {
  return `${firstName?.[0] || ""}${lastName?.[0] || ""}`.toUpperCase() || "U";
}


function profileLink(_role?: string | null) {
  return "/profile";
}

export function ProfileMenu() {
  const { user, signOut } = useAuth();
  const [switcherOpen, setSwitcherOpen] = useState(false);

  const initials = getInitials(user?.firstName, user?.lastName);
  const fullName = [user?.firstName, user?.lastName].filter(Boolean).join(" ") || t("layout.user");
  const { data: mySchools } = useMySchools();
  // Anyone in 2+ schools; admins/staff also reach "log in to another account" here.
  const canSwitchSchools =
    (mySchools?.schools.length ?? 0) > 1 || user?.role === "admin" || user?.role === "staff" || getLinkedSchools().length > 0;

  return (
    <>
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={t("layout.openAccountMenu")} className="inline-flex h-10 w-10 items-center justify-center rounded-full outline-none hover:opacity-90 transition-opacity focus-visible:ring-2 focus-visible:ring-primary">
        <Avatar className="h-8 w-8 border-2 border-primary/20 shadow-sm cursor-pointer">
          <AvatarImage src={user?.avatarUrl || ""} alt={fullName} />
          <AvatarFallback className="bg-primary text-primary-foreground text-xs font-semibold">
            {initials}
          </AvatarFallback>
        </Avatar>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-64 shadow-lg z-50">
        {/* User header */}
        <DropdownMenuLabel className="pb-2">
          <div className="flex items-center gap-3">
            <Avatar className="h-10 w-10 border border-border shrink-0">
              <AvatarImage src={user?.avatarUrl || ""} alt={fullName} />
              <AvatarFallback className="bg-primary text-primary-foreground text-sm font-semibold">
                {initials}
              </AvatarFallback>
            </Avatar>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-foreground truncate">{fullName}</p>
              <p className="text-xs text-muted-foreground truncate">{user?.email}</p>
              {user?.role && (
                <span className="inline-block mt-0.5 text-[11px] font-medium px-1.5 py-0.5 rounded-full bg-primary/10 text-primary">
                  {roleLabel(user.role)}
                </span>
              )}
            </div>
          </div>
        </DropdownMenuLabel>

        <DropdownMenuSeparator />

        <Link href={profileLink(user?.role)}>
          <DropdownMenuItem className="cursor-pointer gap-2">
            <User className="h-4 w-4 text-muted-foreground" />
            <span>{t("layout.myProfile")}</span>
          </DropdownMenuItem>
        </Link>

        <Link href="/settings/notifications">
          <DropdownMenuItem className="cursor-pointer gap-2">
            <Bell className="h-4 w-4 text-muted-foreground" />
            <span>{t("layout.notificationSettings")}</span>
          </DropdownMenuItem>
        </Link>

        {(user?.role === "admin" || user?.role === "super_admin") && (
          <Link href="/dashboard/admin/settings">
            <DropdownMenuItem className="cursor-pointer gap-2">
              <Settings className="h-4 w-4 text-muted-foreground" />
              <span>{t("layout.schoolSettings")}</span>
            </DropdownMenuItem>
          </Link>
        )}

        {user?.role === "super_admin" && (
          <Link href="/super_admin">
            <DropdownMenuItem className="cursor-pointer gap-2">
              <Shield className="h-4 w-4 text-muted-foreground" />
              <span>{t("nav.platformAdmin")}</span>
            </DropdownMenuItem>
          </Link>
        )}

        {canSwitchSchools && (
          <DropdownMenuItem className="cursor-pointer gap-2" onClick={() => setSwitcherOpen(true)} data-testid="menu-switch-school">
            <Building2 className="h-4 w-4 text-muted-foreground" />
            <span>{t("layout.switchSchool")}</span>
          </DropdownMenuItem>
        )}

        <DropdownMenuSeparator />
        <ThemeMenuItems />
        <LanguageMenuItems />
        <DropdownMenuSeparator />

        <DropdownMenuItem
          className="cursor-pointer gap-2 text-destructive focus:text-destructive focus:bg-destructive/10"
          onClick={signOut}
        >
          <LogOut className="h-4 w-4" />
          <span>{t("layout.signOut")}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {canSwitchSchools && (
      <SchoolSwitcherDialog
        open={switcherOpen}
        onOpenChange={setSwitcherOpen}
        currentSchoolId={(user as any)?.schoolId}
      />
    )}
    </>
  );
}
