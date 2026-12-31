import { useState } from "react";
import { withFeatures } from "@/lib/roleFeatures";
import { Link, useLocation } from "wouter";
import {
  AlarmClock,
  AlertTriangle,
  BarChart2,
  Bell,
  BookOpen,
  CalendarCheck,
  CheckSquare,
  ClipboardList,
  FileText,
  FolderOpen,
  GraduationCap,
  LayoutDashboard,
  MessageSquare,
  Phone,
  PhoneOff,
  Scroll,
  Settings,
  Users,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { dashboardPathForRole } from "@/lib/roleHome";
import type { ActiveCall, IncomingCall } from "./types";
import { LiveCallPanel } from "@/components/calls/LiveCall";
import { t } from "@/i18n";

// ---------------------------------------------------------------------------
// Role-aware icon rail (desktop only — phones get a dashboard link in the
// conversation list header instead, so the list keeps the full width).
// ---------------------------------------------------------------------------

const ADMIN_LINKS = [
  { href: "/dashboard/admin", labelKey: "nav.overview", icon: LayoutDashboard },
  { href: "/dashboard/admin/users", labelKey: "nav.users", icon: Users },
  { href: "/dashboard/admin/courses", labelKey: "nav.courses", icon: BookOpen },
  { href: "/dashboard/admin/admissions", labelKey: "nav.admissions", icon: CheckSquare },
  { href: "/dashboard/admin/resources", labelKey: "nav.resources", icon: FolderOpen },
  { href: "/dashboard/admin/analytics", labelKey: "nav.analytics", icon: BarChart2 },
  { href: "/dashboard/admin/reminders", labelKey: "nav.reminders", icon: Bell },
  { href: "/dashboard/admin/settings", labelKey: "nav.settings", icon: Settings },
  { href: "/dashboard/admin/danger-zone", labelKey: "nav.dangerZone", icon: AlertTriangle },
];
const TEACHER_LINKS = [
  { href: "/dashboard/teacher", labelKey: "nav.overview", icon: LayoutDashboard },
  { href: "/dashboard/teacher/assignments", labelKey: "nav.assignments", icon: FileText },
  { href: "/dashboard/teacher/gradebook", labelKey: "nav.gradebook", icon: ClipboardList },
  { href: "/dashboard/teacher/attendance", labelKey: "nav.attendance", icon: CalendarCheck },
  { href: "/dashboard/teacher/resources", labelKey: "nav.resources", icon: FolderOpen },
  { href: "/dashboard/teacher/analytics", labelKey: "nav.analytics", icon: BarChart2 },
  { href: "/dashboard/teacher/reminders", labelKey: "nav.reminders", icon: AlarmClock },
];
// Parents can't open any /dashboard/student/* page (ProtectedRoute bounces
// them), so they get their own short rail instead of the student one.
const PARENT_LINKS = [
  { href: "/dashboard/parent", labelKey: "nav.overview", icon: LayoutDashboard },
  { href: "/messages", labelKey: "nav.messages", icon: FileText },
  { href: "/forum", labelKey: "nav.forum", icon: MessageSquare },
];
const STUDENT_LINKS = [
  { href: "/dashboard/student", labelKey: "nav.overview", icon: LayoutDashboard },
  { href: "/dashboard/student/assignments", labelKey: "nav.assignments", icon: FileText },
  { href: "/dashboard/student/quizzes", labelKey: "nav.quizzes", icon: ClipboardList },
  { href: "/forum", labelKey: "nav.forum", icon: MessageSquare },
  { href: "/dashboard/student/transcript", labelKey: "nav.transcript", icon: Scroll },
];

export function DashboardRail({ role }: { role?: string | null }) {
  const [location] = useLocation();
  const [expanded, setExpanded] = useState(false);
  const links: { href: string; labelKey: string; icon: typeof LayoutDashboard }[] =
    role === "admin" || role === "super_admin"
      ? ADMIN_LINKS
      : role === "teacher"
      ? TEACHER_LINKS
      : role === "parent"
      ? PARENT_LINKS
      : STUDENT_LINKS;
  const shownLinks = withFeatures(links);
  const dashboardHref = dashboardPathForRole(role);

  return (
    <nav
      aria-label={t("layout.dashboard")}
      className="hidden md:flex flex-shrink-0 flex-col h-full overflow-hidden transition-[width] duration-200 motion-reduce:transition-none bg-sidebar border-r border-sidebar-border"
      style={{ width: expanded ? 200 : 56 }}
      onPointerEnter={(e) => e.pointerType === "mouse" && setExpanded(true)}
      onPointerLeave={() => setExpanded(false)}
      onFocus={() => setExpanded(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setExpanded(false)}
    >
      <div className="flex items-center px-2.5 h-16 border-b border-sidebar-border flex-shrink-0 gap-2">
        <Link
          href={dashboardHref}
          className="h-9 w-9 rounded-lg flex items-center justify-center shrink-0 bg-sidebar-primary text-sidebar-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
          aria-label={t("chat.chrome.goToDashboard")}
          title={t("chat.chrome.goToDashboard")}
        >
          <GraduationCap className="h-4 w-4" aria-hidden="true" />
        </Link>
        {expanded && <span className="text-sidebar-foreground/70 text-xs font-medium truncate">{t("layout.dashboard")}</span>}
      </div>
      <div className="flex-1 overflow-y-auto py-2 space-y-0.5 px-2">
        {shownLinks.map((link) => {
          const Icon = link.icon;
          const isActive = link.href === dashboardHref ? location === link.href : location.startsWith(link.href);
          return (
            <Link
              key={link.href}
              href={link.href}
              title={!expanded ? t(link.labelKey) : undefined}
              aria-label={t(link.labelKey)}
              className={`flex items-center gap-2.5 px-2.5 py-1 min-h-10 rounded-lg transition-colors text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring ${
                isActive
                  ? "bg-sidebar-accent text-sidebar-accent-foreground"
                  : "text-sidebar-foreground/60 hover:text-sidebar-accent-foreground hover:bg-sidebar-accent/70"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              {expanded && <span className="truncate">{t(link.labelKey)}</span>}
            </Link>
          );
        })}
      </div>
      <div className="px-2 pb-3 flex-shrink-0">
        <div className="flex items-center gap-2.5 px-2.5 h-10 rounded-lg bg-sidebar-accent text-sidebar-accent-foreground text-sm" aria-current="page">
          <MessageSquare className="h-4 w-4 shrink-0 text-sidebar-primary" aria-hidden="true" />
          {expanded && <span className="truncate">{t("nav.chat")}</span>}
        </div>
      </div>
    </nav>
  );
}

// ---------------------------------------------------------------------------
// Incoming call — rings until accepted, declined, or the caller hangs up
// ---------------------------------------------------------------------------

export function IncomingCallBanner({ call, onAccept, onDecline }: { call: IncomingCall; onAccept: () => void; onDecline: () => void }) {
  return (
    <div className="fixed inset-0 z-[100] flex items-start justify-center pt-[max(5rem,env(safe-area-inset-top))] bg-foreground/20 px-4" role="alertdialog" aria-label={t("chat.call.incomingFrom", { name: call.channelName })}>
      <div className="w-full max-w-sm rounded-2xl shadow-2xl bg-card border overflow-hidden animate-in fade-in slide-in-from-top-4 duration-300 motion-reduce:animate-none">
        <div className="p-5 flex items-center gap-3">
          <div className="relative shrink-0">
            <div className="h-12 w-12 rounded-full bg-primary/10 flex items-center justify-center">
              <Phone className="h-5 w-5 text-primary animate-pulse motion-reduce:animate-none" />
            </div>
            <span className="absolute inset-0 rounded-full border-2 border-primary/40 animate-ping motion-reduce:animate-none" />
          </div>
          <div className="min-w-0">
            <p className="font-semibold text-foreground truncate">{t("chat.call.incoming")}</p>
            <p className="text-sm text-muted-foreground truncate">{call.channelName}</p>
          </div>
        </div>
        <div className="flex border-t">
          <button onClick={onDecline} className="flex-1 flex items-center justify-center gap-2 min-h-12 min-w-0 px-2 py-2 text-sm font-medium text-destructive hover:bg-destructive/10 transition-colors">
            <X className="h-4 w-4" />
            {t("chat.call.decline")}
          </button>
          <button onClick={onAccept} autoFocus className="flex-1 flex items-center justify-center gap-2 min-h-12 min-w-0 px-2 py-2 text-sm font-medium text-success-foreground bg-success hover:bg-success/90 transition-colors">
            <Phone className="h-4 w-4" />
            {t("chat.call.join")}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Active call: the way into it (Jitsi opens in its own tab, see LiveCall.tsx)
// ---------------------------------------------------------------------------

export function ActiveCallOverlay({ call, onEnd }: { call: ActiveCall; onEnd: () => void }) {
  return (
    <div className="fixed inset-0 z-[90] bg-sidebar flex flex-col">
      <div className="flex items-center justify-between gap-3 px-4 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] bg-sidebar text-sidebar-accent-foreground flex-shrink-0 border-b border-sidebar-border">
        <div className="flex items-center gap-2 min-w-0">
          <div className="h-2 w-2 rounded-full bg-destructive animate-pulse motion-reduce:animate-none shrink-0" />
          <span className="text-sm font-medium truncate">{call.channelName}</span>
        </div>
        <Button size="sm" variant="destructive" onClick={onEnd} className="h-10" data-testid="leave-call">
          <PhoneOff className="h-4 w-4 mr-1.5" />
          {t("chat.call.leave")}
        </Button>
      </div>
      <div className="flex flex-1 items-center justify-center overflow-y-auto p-4">
        <LiveCallPanel key={call.jitsiRoom} room={call.jitsiRoom} host={!!call.host} opened={!call.host} />
      </div>
    </div>
  );
}
