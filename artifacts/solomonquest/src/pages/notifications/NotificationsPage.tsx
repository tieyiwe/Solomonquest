import { useCameBack } from "@/lib/cameBack";
import { LoadFailed } from "@/components/common/States";
import { NotificationDetail } from "@/components/NotificationDetail";
import { useEffect, useState, useCallback } from "react";
import { RoleLayout } from "@/components/layout/RoleLayout";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Bell, CheckCheck, School } from "lucide-react";
import { toast } from "sonner";
import PageHeader from "@/components/layout/PageHeader";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";
import { apiJson } from "@/lib/apiClient";
import { useAuth } from "@/contexts/AuthContext";
import { useMySchools } from "@/lib/memberships";
import {
  NOTIFICATIONS_CHANGED,
  followRoleNotices,
  readAllNotifications,
  readNotification,
  openNotificationLink,
  hasPage,
  showSchoolOf,
  type NotificationItem,
} from "@/lib/notificationsClient";

function timeAgo(dateStr: string): string {
  const diffMs = Date.now() - new Date(dateStr).getTime();
  const diffMin = Math.floor(diffMs / 60000);
  const diffHr = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHr / 24);
  if (diffMin < 1) return t("notifications.justNow");
  if (diffMin < 60) return t("notifications.minAgo", { count: diffMin });
  if (diffHr < 24) return t("notifications.hoursAgo", { count: diffHr });
  if (diffDay === 1) return t("common.yesterday");
  if (diffDay < 7) return t("notifications.daysAgo", { count: diffDay });
  return formatDate(dateStr, {});
}

function NotificationsList() {
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { data: mySchools } = useMySchools();
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [detail, setDetail] = useState<NotificationItem | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const [failed, setFailed] = useState(false);
  const fetchAll = useCallback(async () => {
    setIsLoading(true);
    setFailed(false);
    try {
      // Signed-in calls: these went out without the bearer token, so the
      // page always answered 401 ("couldn't load") and nothing was marked read.
      const data = await apiJson<NotificationItem[]>("/api/notifications?limit=50");
      setNotifications(data ?? []);
      followRoleNotices(data ?? [], queryClient);
    } catch {
      setFailed(true);
    } finally {
      setIsLoading(false);
    }
  }, [queryClient]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  // New ones arrive while the page is open (the bell hears them first), or while the phone was asleep.
  const again = useCallback(() => {
    apiJson<NotificationItem[]>("/api/notifications?limit=50").then((d) => { setNotifications(d ?? []); followRoleNotices(d ?? [], queryClient); }).catch(() => {});
  }, [queryClient]);
  useCameBack(again);
  useEffect(() => {
    const onChanged = again;
    window.addEventListener(NOTIFICATIONS_CHANGED, onChanged);
    return () => window.removeEventListener(NOTIFICATIONS_CHANGED, onChanged);
  }, []);

  const markAllRead = async () => {
    try {
      await readAllNotifications(queryClient);
      setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    } catch {
      toast.error(t("notifications.markFailed"));
    }
  };

  const handleClick = async (notif: NotificationItem) => {
    if (!notif.read) {
      setNotifications((prev) => prev.map((n) => (n.id === notif.id ? { ...n, read: true } : n)));
      readNotification(notif.id, queryClient).catch(() => {});
    }
    // Nothing to go to: read it here.
    if (!hasPage(notif)) return setDetail(notif);
    // In its school: the link carries ?school= (SchoolFromLink switches).
    openNotificationLink(notif, navigate);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Bell}
        title={t("notifications.title")}
        description={t("notifications.description")}
        actions={
          <Button variant="outline" size="sm" onClick={markAllRead}>
            <CheckCheck className="mr-2 h-4 w-4" />
            {t("notifications.markAllRead")}
          </Button>
        }
      />

      <Card className="border-0 shadow-sm">
        <CardContent className="p-0">
          {isLoading ? (
            <div className="divide-y">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="p-4">
                  <Skeleton className="h-4 w-64 mb-2" />
                  <Skeleton className="h-3 w-24" />
                </div>
              ))}
            </div>
          ) : failed ? (
            <LoadFailed onRetry={fetchAll} />
          ) : notifications.length === 0 ? (
            <div className="text-center py-20 text-muted-foreground">
              <Bell className="h-10 w-10 mx-auto mb-3 opacity-30" />
              <p className="font-medium">{t("notifications.empty")}</p>
            </div>
          ) : (
            <ul className="divide-y">
              {notifications.map((notif) => (
                <li key={notif.id}>
                  <button
                    onClick={() => handleClick(notif)}
                    data-testid="notification-row"
                    data-read={notif.read ? "true" : "false"}
                    className={`w-full text-left flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-muted/50 ${
                      !notif.read ? "bg-warning/10" : ""
                    }`}
                  >
                    <span
                      className={`mt-1.5 w-2 h-2 rounded-full flex-shrink-0 ${
                        notif.read ? "bg-muted-foreground/30" : "bg-warning"
                      }`}
                    />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-foreground leading-snug whitespace-pre-line break-words">{notif.message}</p>
                      <p className="text-xs text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2">
                        <span>{timeAgo(notif.created_at)}</span>
                        {showSchoolOf(notif, user?.schoolId, mySchools?.schools?.length ?? 0) && (
                          <span className="inline-flex items-center gap-1" data-testid="notification-school">
                            <School className="w-3 h-3" aria-hidden />
                            {notif.schoolName}
                          </span>
                        )}
                      </p>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <NotificationDetail
        item={detail}
        showSchool={!!detail && showSchoolOf(detail, user?.schoolId, mySchools?.schools?.length ?? 0)}
        onClose={() => setDetail(null)}
        onOpen={(n) => { setDetail(null); openNotificationLink(n, navigate); }}
      />
    </div>
  );
}

export default function NotificationsPage() {
  return (
    <RoleLayout>
      <NotificationsList />
    </RoleLayout>
  );
}
