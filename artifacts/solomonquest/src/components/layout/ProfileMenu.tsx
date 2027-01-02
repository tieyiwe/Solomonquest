import { useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { Link } from "wouter";
import { SchoolSwitcherDialog } from "@/components/SchoolSwitcherDialog";
import { useMySchools } from "@/lib/memberships";
import { ROLE_ICONS, useRoleSwitch } from "@/components/roles/RoleSwitch";
import { getLinkedSchools } from "@/lib/schoolSwitch";
import { LanguageMenuItems, ThemeMenuItems } from "@/components/ThemeMenuItems";
import { roleLabel } from "@/lib/roleHome";
import { PersonAvatar } from "@/components/common/PersonAvatar";
import { personName } from "@/lib/initials";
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

function profileLink(_role?: string | null) {
  return "/profile";
}

export function ProfileMenu() {
  const { user, signOut } = useAuth();
  const [switcherOpen, setSwitcherOpen] = useState(false);

  // Who is signed in, at a glance: initials (or photo) everywhere, plus the
  // name from tablet width up; on phones the name and e-mail head the menu.
  const fullName = personName(user) || t("layout.user");
  const { data: mySchools } = useMySchools();
  // Anyone in 2+ schools; admins/staff also reach "log in to another account" here.
  const canSwitchSchools =
    (mySchools?.schools.length ?? 0) > 1 || user?.role === "admin" || user?.role === "staff" || getLinkedSchools().length > 0;

  const { roles, using, switchTo } = useRoleSwitch();

  return (
    <>
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("layout.openAccountMenuFor", { name: fullName })}
        data-testid="account-menu"
        className="inline-flex h-10 min-w-10 shrink-0 items-center justify-center gap-2 rounded-full outline-none transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-primary md:justify-start md:py-1 md:pl-1 md:pr-3"
      >
        <PersonAvatar person={user} className="h-8 w-8 cursor-pointer" />
        <span className="hidden md:block min-w-0 max-w-[8rem] lg:max-w-[12rem] truncate text-sm font-medium text-foreground" data-testid="account-name">{fullName}</span>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-64 shadow-lg z-50">
        {/* User header */}
        <DropdownMenuLabel className="pb-2">
          <div className="flex items-center gap-3">
            <PersonAvatar person={user} className="h-10 w-10" textClassName="text-sm" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-foreground truncate" data-testid="account-menu-name">{fullName}</p>
              <p className="text-xs text-muted-foreground truncate" data-testid="account-menu-email">{user?.email}</p>
              {user?.role && (
                <span className="inline-block mt-0.5 text-[11px] font-medium px-1.5 py-0.5 rounded-full bg-primary/10 text-primary">
                  {roleLabel(user.role)}
                </span>
              )}
            </div>
          </div>
        </DropdownMenuLabel>

        {roles.length > 1 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="py-1 text-xs font-medium text-muted-foreground">{t("roles.switch.title")}</DropdownMenuLabel>
            {roles.filter((r) => r !== using).map((r) => {
              const Icon = ROLE_ICONS[r];
              return (
                <DropdownMenuItem key={r} className="cursor-pointer gap-2" onSelect={() => void switchTo(r)} data-testid={`menu-switch-role-${r}`}>
                  <Icon className="h-4 w-4 text-muted-foreground" />
                  <span>{t("roles.switch.to", { role: roleLabel(r) })}</span>
                </DropdownMenuItem>
              );
            })}
          </>
        )}
        <DropdownMenuSeparator />

        <DropdownMenuItem className="cursor-pointer gap-2" asChild><Link href={profileLink(user?.role)}>
            <User className="h-4 w-4 text-muted-foreground" />
            <span>{t("layout.myProfile")}</span>
          </Link></DropdownMenuItem>

        <DropdownMenuItem className="cursor-pointer gap-2" asChild><Link href="/settings/notifications">
            <Bell className="h-4 w-4 text-muted-foreground" />
            <span>{t("layout.notificationSettings")}</span>
          </Link></DropdownMenuItem>

        {(user?.role === "admin" || (user?.role === "super_admin" && !!user.schoolId)) && (
          <DropdownMenuItem className="cursor-pointer gap-2" asChild><Link href="/dashboard/admin/settings">
              <Settings className="h-4 w-4 text-muted-foreground" />
              <span>{t("layout.schoolSettings")}</span>
            </Link></DropdownMenuItem>
        )}

        {(user?.role === "super_admin" || user?.role === "platform_supervisor") && (
          <DropdownMenuItem className="cursor-pointer gap-2" asChild><Link href="/super_admin">
              <Shield className="h-4 w-4 text-muted-foreground" />
              <span>{t("nav.platformAdmin")}</span>
            </Link></DropdownMenuItem>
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
