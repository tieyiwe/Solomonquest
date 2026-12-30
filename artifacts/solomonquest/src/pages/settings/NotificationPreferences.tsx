import { LoadFailed } from "@/components/common/States";
import { okJson } from "@/lib/okJson";
import { useState, useEffect, useRef } from "react";
import { RoleLayout } from "@/components/layout/RoleLayout";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import {
  Bell,
  Mail,
  MessageSquare,
  BookOpen,
  Star,
  FileText,
  Users,
  Layers,
  Megaphone,
  Newspaper,
  Wallet,
  CalendarCheck,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { useMySchools } from "@/lib/memberships";

async function apiFetch(url: string, options: RequestInit = {}) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token ?? "";
  return fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
      ...(options.headers ?? {}),
    },
  });
}

// ---- types ----

interface NotificationPrefs {
  inApp: boolean;
  email: boolean;
  chatMessages: boolean;
  chatEmails: boolean;
  forumActivity: boolean;
  assignmentUpdates: boolean;
  gradeNotifications: boolean;
  newResources: boolean;
  applicationStatusUpdates: boolean;
  announcements: boolean;
  progressDigest: boolean;
  tuition: boolean;
  attendance: boolean;
  accountUpdates: boolean;
}

const defaultPrefs: NotificationPrefs = {
  inApp: true,
  email: true,
  chatMessages: true,
  // The one that is off until it is switched on, as on the server (chatEmailOn, lib/notifications.ts).
  chatEmails: false,
  forumActivity: true,
  assignmentUpdates: true,
  gradeNotifications: true,
  newResources: true,
  applicationStatusUpdates: true,
  announcements: true,
  progressDigest: true,
  tuition: true,
  attendance: true,
  accountUpdates: true,
};

// The API stores prefs under the same keys lib/notifications.ts checks
// (prefs.email / prefs[category]) and wraps them as { notification_prefs }.
// The page used to spread the wrapper into its state (so nothing saved ever
// loaded) and PUT its own camelCase keys, which the route ignores — every
// save wrote an empty object, wiping the user's preferences.
const API_KEY: Record<keyof NotificationPrefs, string> = {
  inApp: "in_app",
  email: "email",
  chatMessages: "chat",
  chatEmails: "chat_email",
  forumActivity: "forum",
  assignmentUpdates: "assignments",
  gradeNotifications: "grades",
  newResources: "resources",
  applicationStatusUpdates: "applications",
  announcements: "announcements",
  // The school's parent progress digest (a missing key means on).
  progressDigest: "digest",
  tuition: "tuition",
  // Attendance alerts for teachers and admins (lib/attendance.ts).
  attendance: "attendance",
  // School and account updates: invitations accepted, programs, reminders
  // from the school, platform requests. Security notices (your role changed,
  // removed from a school, ownership) are always sent.
  accountUpdates: "platform",
};

function fromApi(stored: Record<string, unknown> | null | undefined): NotificationPrefs {
  const prefs = { ...defaultPrefs };
  for (const key of Object.keys(API_KEY) as (keyof NotificationPrefs)[]) {
    const v = stored?.[API_KEY[key]];
    if (typeof v === "boolean") prefs[key] = v;
  }
  return prefs;
}

function toApi(prefs: NotificationPrefs): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const key of Object.keys(API_KEY) as (keyof NotificationPrefs)[]) out[API_KEY[key]] = prefs[key];
  return out;
}

// ---- PreferenceRow ----

interface PreferenceRowProps {
  id: string;
  label: string;
  description: string;
  icon: React.ReactNode;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
}

function PreferenceRow({
  id,
  label,
  description,
  icon,
  checked,
  disabled,
  onToggle,
}: PreferenceRowProps) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-0.5 text-muted-foreground shrink-0">{icon}</span>
        <div className="min-w-0 break-words">
          <Label htmlFor={id} className="text-sm font-medium cursor-pointer">
            {label}
          </Label>
          <p className="text-xs text-muted-foreground mt-0.5">{description}</p>
        </div>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onToggle} disabled={disabled} className="shrink-0" />
    </div>
  );
}

function RowSkeleton() {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="flex items-start gap-3 flex-1">
        <Skeleton className="h-4 w-4 mt-0.5 shrink-0 rounded" />
        <div className="flex-1 space-y-1">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-3 w-48" />
        </div>
      </div>
      <Skeleton className="h-6 w-11 rounded-full shrink-0" />
    </div>
  );
}

// ---- Main Component ----

/** Inside the viewer's role layout (sidebar, app bar, phone tab bar). */
export default function NotificationPreferences() {
  return (
    <RoleLayout>
      <NotificationPreferencesContent />
    </RoleLayout>
  );
}

function NotificationPreferencesContent() {
  const { user } = useAuth();
  // Someone in several schools: the toggles that only apply to some roles
  // show when they hold that role in any of their schools.
  const { data: mySchools } = useMySchools();
  const roles = new Set<string>([user?.role ?? "", ...(mySchools?.schools ?? []).map((s) => s.role)]);
  const [prefs, setPrefs] = useState<NotificationPrefs>(defaultPrefs);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Every save sends all the switches: never offer the defaults after a failed read, or one tap would overwrite the person's choices.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const saveTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setLoading(true);
    setFailed(false);
    apiFetch("/api/users/me/notification-prefs")
      .then(okJson)
      .then((data) => setPrefs(fromApi(data.notification_prefs)))
      .catch(() => {
        setFailed(true);
        toast.error(t("settings.loadFailed"));
      })
      .finally(() => setLoading(false));
  }, [attempt]);

  const savePrefs = async (updated: NotificationPrefs) => {
    setSaving(true);
    try {
      const res = await apiFetch("/api/users/me/notification-prefs", {
        method: "PUT",
        body: JSON.stringify(toApi(updated)),
      });
      if (!res.ok) throw new Error();
      toast.success(t("settings.saved"));
    } catch {
      toast.error(t("settings.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const toggle = (key: keyof NotificationPrefs) => {
    setPrefs((prev) => {
      const updated = { ...prev, [key]: !prev[key] };
      // Debounce saves to avoid flooding the API on rapid toggles
      if (saveTimeout.current) clearTimeout(saveTimeout.current);
      saveTimeout.current = setTimeout(() => savePrefs(updated), 300);
      return updated;
    });
  };

  const deliveryItems: {
    id: keyof NotificationPrefs;
    label: string;
    description: string;
    icon: React.ReactNode;
  }[] = [
    {
      id: "inApp",
      label: t("settings.items.inApp.label"),
      description: t("settings.items.inApp.description"),
      icon: <Bell className="h-4 w-4" />,
    },
    {
      id: "email",
      label: t("settings.items.email.label"),
      description: t("settings.items.email.description"),
      icon: <Mail className="h-4 w-4" />,
    },
  ];

  const activityItems: {
    id: keyof NotificationPrefs;
    label: string;
    description: string;
    icon: React.ReactNode;
    disabled?: boolean;
  }[] = [
    {
      id: "chatMessages",
      label: t("settings.items.chatMessages.label"),
      description: t("settings.items.chatMessages.description"),
      icon: <MessageSquare className="h-4 w-4" />,
    },
    {
      id: "chatEmails",
      label: t("settings.items.chatEmails.label"),
      description: t("settings.items.chatEmails.description"),
      icon: <Mail className="h-4 w-4" />,
      // Nothing to choose while e-mail or chat is off altogether.
      disabled: !prefs.email || !prefs.chatMessages,
    },
    {
      id: "forumActivity",
      label: t("settings.items.forumActivity.label"),
      description: t("settings.items.forumActivity.description"),
      icon: <Users className="h-4 w-4" />,
    },
    {
      id: "assignmentUpdates",
      label: t("settings.items.assignmentUpdates.label"),
      description: t("settings.items.assignmentUpdates.description"),
      icon: <FileText className="h-4 w-4" />,
    },
    {
      id: "announcements",
      label: t("settings.items.announcements.label"),
      description: t("settings.items.announcements.description"),
      icon: <Megaphone className="h-4 w-4" />,
    },
    {
      id: "gradeNotifications",
      label: t("settings.items.gradeNotifications.label"),
      description: t("settings.items.gradeNotifications.description"),
      icon: <Star className="h-4 w-4" />,
    },
    {
      id: "newResources",
      label: t("settings.items.newResources.label"),
      description: t("settings.items.newResources.description"),
      icon: <BookOpen className="h-4 w-4" />,
    },
    {
      id: "applicationStatusUpdates",
      label: t("settings.items.applicationStatusUpdates.label"),
      description: t("settings.items.applicationStatusUpdates.description"),
      icon: <Layers className="h-4 w-4" />,
    },
    // Only parents receive the school's progress digest.
    ...(roles.has("parent")
      ? [
          {
            id: "progressDigest" as const,
            label: t("settings.items.progressDigest.label"),
            description: t("settings.items.progressDigest.description"),
            icon: <Newspaper className="h-4 w-4" />,
          },
        ]
      : []),
    {
      id: "tuition",
      label: t("settings.items.tuition.label"),
      description: t("settings.items.tuition.description"),
      icon: <Wallet className="h-4 w-4" />,
    },
    // Attendance alerts go to a course's teacher and the school's admins.
    ...(roles.has("teacher") || roles.has("admin") || user?.role === "super_admin"
      ? [
          {
            id: "attendance" as const,
            label: t("settings.items.attendance.label"),
            description: t("settings.items.attendance.description"),
            icon: <CalendarCheck className="h-4 w-4" />,
          },
        ]
      : []),
    {
      id: "accountUpdates",
      label: t("settings.items.accountUpdates.label"),
      description: t("settings.items.accountUpdates.description"),
      icon: <ShieldCheck className="h-4 w-4" />,
    },
  ];

  return (
    <div className="max-w-2xl mx-auto md:py-2 space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{t("settings.title")}</h1>
        <p className="text-muted-foreground text-sm mt-1">
          {t("settings.subtitle")}
          {saving && <span className="ml-2 text-primary">{t("settings.saving")}</span>}
        </p>
      </div>

      {failed ? <LoadFailed onRetry={() => setAttempt((n) => n + 1)} /> : (<>
      {/* Delivery Section */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            {t("settings.delivery")}
          </CardTitle>
          <CardDescription>{t("settings.deliveryDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <>
              <RowSkeleton />
              <div className="border-t" />
              <RowSkeleton />
            </>
          ) : (
            deliveryItems.map((item, i) => (
              <div key={item.id}>
                {i > 0 && <div className="border-t" />}
                <div className={i > 0 ? "pt-4" : ""}>
                  <PreferenceRow
                    id={item.id}
                    label={item.label}
                    description={item.description}
                    icon={item.icon}
                    checked={prefs[item.id]}
                    disabled={saving}
                    onToggle={() => toggle(item.id)}
                  />
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* Notify me about Section */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            {t("settings.notifyAbout")}
          </CardTitle>
          <CardDescription>{t("settings.notifyAboutDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <>
              {Array.from({ length: 7 }).map((_, i) => (
                <div key={i}>
                  {i > 0 && <div className="border-t" />}
                  <div className={i > 0 ? "pt-4" : ""}>
                    <RowSkeleton />
                  </div>
                </div>
              ))}
            </>
          ) : (
            activityItems.map((item, i) => (
              <div key={item.id}>
                {i > 0 && <div className="border-t" />}
                <div className={i > 0 ? "pt-4" : ""}>
                  <PreferenceRow
                    id={item.id}
                    label={item.label}
                    description={item.description}
                    icon={item.icon}
                    checked={prefs[item.id]}
                    disabled={saving || item.disabled}
                    onToggle={() => toggle(item.id)}
                  />
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>
      </>)}
    </div>
  );
}
