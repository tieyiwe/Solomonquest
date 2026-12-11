import { useState } from "react";
import { Link } from "wouter";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import Avatar from "@/components/Avatar";
import AvatarUploader from "@/components/AvatarUploader";
import { useAuth } from "@/contexts/AuthContext";
import { roleLabel } from "@/lib/roleHome";
import { t } from "@/i18n";

export default function UserProfileMenu() {
  const { user, signOut } = useAuth();
  const [uploaderOpen, setUploaderOpen] = useState(false);

  const fullName =
    [user?.firstName, user?.lastName].filter(Boolean).join(" ") || t("layout.user");

  const avatarUser = user
    ? {
        first_name: user.firstName ?? undefined,
        last_name: user.lastName ?? undefined,
        avatar_url: user.avatarUrl ?? undefined,
      }
    : undefined;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="rounded-full focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2"
            aria-label={t("layout.userMenu")}
          >
            <Avatar user={avatarUser} size="md" />
          </button>
        </DropdownMenuTrigger>

        <DropdownMenuContent align="end" className="w-64">
          {/* User info header */}
          <DropdownMenuLabel className="flex items-center gap-3 py-3">
            <Avatar user={avatarUser} size="md" />
            <div className="flex flex-col min-w-0">
              <span className="font-semibold text-sm truncate">{fullName}</span>
              {user?.role && (
                <span className="text-xs text-muted-foreground">{roleLabel(user.role)}</span>
              )}
              {user?.role === "student" && (user as { uniqueStudentId?: string }).uniqueStudentId && (
                <span className="text-xs text-muted-foreground font-mono">
                  {t("layout.idLabel")} {(user as { uniqueStudentId?: string }).uniqueStudentId}
                </span>
              )}
            </div>
          </DropdownMenuLabel>

          <DropdownMenuSeparator />

          <DropdownMenuItem
            onClick={() => setUploaderOpen(true)}
            className="cursor-pointer"
          >
            {t("layout.editProfile")}
          </DropdownMenuItem>

          <DropdownMenuItem asChild>
            <Link href="/settings/notifications" className="cursor-pointer w-full">
              {t("layout.notificationPreferences")}
            </Link>
          </DropdownMenuItem>

          <DropdownMenuSeparator />

          <DropdownMenuItem
            onClick={() => signOut()}
            className="cursor-pointer text-destructive focus:text-destructive"
          >
            {t("layout.signOut")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <AvatarUploader
        open={uploaderOpen}
        onOpenChange={setUploaderOpen}
        user={avatarUser}
        onSaved={() => window.location.reload()}
      />
    </>
  );
}
