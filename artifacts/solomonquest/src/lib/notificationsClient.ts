import type { QueryClient } from "@tanstack/react-query";
import { getListNotificationsQueryKey } from "@workspace/api-client-react";
import { apiJson } from "@/lib/apiClient";
import { switchActiveSchool, type MySchool } from "@/lib/memberships";
import { safeRedirectPath } from "@/lib/roleHome";

/**
 * One account can belong to several schools, and all its notifications land
 * in one bell (API: routes/notifications.ts). Each carries the school it is
 * from; opening one that belongs to another of the person's schools switches
 * to that school first, so its page opens with that school's data.
 */
export interface NotificationItem {
  id: string;
  type: string;
  message: string;
  link?: string | null;
  read: boolean;
  created_at: string;
  schoolId?: string | null;
  schoolName?: string | null;
}

/** Bells, badges and the Notifications page listen for this to refresh. */
export const NOTIFICATIONS_CHANGED = "sq:notifications-changed";

export function announceNotificationsChanged(queryClient?: QueryClient): void {
  try {
    window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
  } catch {
    /* no window (tests) */
  }
  // The student layout's badge reads the generated list query.
  queryClient?.invalidateQueries({ queryKey: getListNotificationsQueryKey() }).catch(() => {});
}

export async function readNotification(id: string, queryClient?: QueryClient): Promise<void> {
  await apiJson(`/api/notifications/${id}/read`, { method: "PUT" });
  announceNotificationsChanged(queryClient);
}

export async function readAllNotifications(queryClient?: QueryClient): Promise<void> {
  await apiJson("/api/notifications/read-all", { method: "PUT" });
  announceNotificationsChanged(queryClient);
}

/** A school chip is worth showing when the person belongs to 2+ schools, or the row isn't from the active one. */
export function showSchoolOf(n: NotificationItem, activeSchoolId: string | null | undefined, schoolCount: number): boolean {
  if (!n.schoolId || !n.schoolName) return false;
  return schoolCount > 1 || n.schoolId !== activeSchoolId;
}

/**
 * Opens a notification's page: in its school (switching first when it is
 * another of the person's schools), else as it is. Returns the school
 * switched to, if any.
 */
export async function openNotificationLink(opts: {
  item: NotificationItem;
  activeSchoolId: string | null | undefined;
  schools: MySchool[] | undefined;
  queryClient: QueryClient;
  navigate: (path: string) => void;
}): Promise<{ switchedTo: string | null }> {
  const { item, activeSchoolId, schools, queryClient, navigate } = opts;
  const link = safeRedirectPath(item.link ?? null);
  const member = item.schoolId ? schools?.find((s) => s.schoolId === item.schoolId && !s.suspended) : undefined;
  if (item.schoolId && member && item.schoolId !== activeSchoolId) {
    await switchActiveSchool(item.schoolId, queryClient, () => {}, undefined);
    announceNotificationsChanged(queryClient);
    navigate(link ?? "/notifications");
    return { switchedTo: member.name };
  }
  if (link) navigate(link);
  return { switchedTo: null };
}
