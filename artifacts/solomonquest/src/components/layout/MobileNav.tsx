import { useState } from "react";
import { Link, useLocation } from "wouter";
import {
  LayoutDashboard,
  BookOpen,
  MessageCircle,
  Menu,
  Users,
  Star,
  ClipboardList,
  X,
  Settings,
  User,
  HelpCircle,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { t } from "@/i18n";

interface NavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
}

function getNavItems(role?: string | null): NavItem[] {
  if (role === "admin" || role === "super_admin") {
    return [
      { label: t("nav.home"), href: "/dashboard/admin", icon: LayoutDashboard },
      { label: t("nav.users"), href: "/dashboard/admin/users", icon: Users },
      { label: t("nav.courses"), href: "/dashboard/admin/courses", icon: BookOpen },
      { label: t("nav.chat"), href: "/chat", icon: MessageCircle },
    ];
  }
  if (role === "teacher") {
    return [
      { label: t("nav.home"), href: "/dashboard/teacher", icon: LayoutDashboard },
      { label: t("nav.courses"), href: "/dashboard/teacher", icon: BookOpen },
      { label: t("nav.gradebook"), href: "/dashboard/teacher/gradebook", icon: Star },
      { label: t("nav.chat"), href: "/chat", icon: MessageCircle },
    ];
  }
  // student / staff / default
  return [
    { label: t("nav.home"), href: "/dashboard/student", icon: LayoutDashboard },
    { label: t("nav.courses"), href: "/dashboard/student", icon: BookOpen },
    { label: t("nav.assignments"), href: "/dashboard/student/assignments", icon: ClipboardList },
    { label: t("nav.chat"), href: "/chat", icon: MessageCircle },
  ];
}

function getMoreItems(): NavItem[] {
  return [
  { label: t("nav.profile"), href: "/profile", icon: User },
  { label: t("nav.settings"), href: "/settings/notifications", icon: Settings },
  { label: t("nav.help"), href: "/help", icon: HelpCircle },
  ];
}

export default function MobileNav() {
  const [location] = useLocation();
  const { user } = useAuth();
  const [sheetOpen, setSheetOpen] = useState(false);

  const navItems = getNavItems(user?.role);

  const isActive = (href: string) => location === href || location.startsWith(href + "/");

  return (
    <>
      {/* Bottom navigation bar */}
      <nav aria-label={t("layout.primary")} className="fixed bottom-0 left-0 right-0 z-50 md:hidden bg-card/95 backdrop-blur border-t border-border safe-area-pb">
        <div className="flex items-stretch h-16">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = isActive(item.href);
            return (
              <Link key={item.href} href={item.href}>
                <a
                  aria-current={active ? "page" : undefined}
                  className={`flex flex-col items-center justify-center flex-1 gap-1 text-[11px] font-medium transition-colors ${
                    active ? "text-primary" : "text-muted-foreground"
                  }`}
                >
                  <Icon className={`h-5 w-5 ${active ? "text-primary" : "text-muted-foreground"}`} aria-hidden="true" />
                  <span>{item.label}</span>
                </a>
              </Link>
            );
          })}

          {/* More button */}
          <button
            onClick={() => setSheetOpen(true)}
            aria-label={t("layout.moreNavigation")}
            aria-expanded={sheetOpen}
            className="flex flex-col items-center justify-center flex-1 gap-1 text-[11px] font-medium text-muted-foreground"
          >
            <Menu className="h-5 w-5" />
            <span>{t("layout.more")}</span>
          </button>
        </div>
      </nav>

      {/* Bottom sheet overlay */}
      {sheetOpen && (
        <div className="fixed inset-0 z-[60] md:hidden" onClick={() => setSheetOpen(false)}>
          <div className="absolute inset-0 bg-black/50" />
          <div
            role="dialog" aria-modal="true" aria-label={t("layout.more")} className="absolute bottom-0 left-0 right-0 bg-card rounded-t-2xl shadow-xl safe-area-pb"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 pt-4 pb-2">
              <h2 className="text-base font-semibold text-foreground">{t("layout.more")}</h2>
              <button
                onClick={() => setSheetOpen(false)}
                aria-label={t("common.close")}
                className="p-2 rounded-full hover:bg-muted transition-colors"
              >
                <X className="h-5 w-5 text-muted-foreground" />
              </button>
            </div>
            <div className="px-2 pb-4 space-y-1">
              {getMoreItems().map((item) => {
                const Icon = item.icon;
                const active = isActive(item.href);
                return (
                  <Link key={item.href} href={item.href}>
                    <a
                      onClick={() => setSheetOpen(false)}
                      className={`flex items-center gap-3 px-4 py-3 rounded-xl transition-colors ${
                        active ? "bg-primary/10 text-primary" : "text-foreground hover:bg-muted"
                      }`}
                    >
                      <Icon className="h-5 w-5" />
                      <span className="text-sm font-medium">{item.label}</span>
                    </a>
                  </Link>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
