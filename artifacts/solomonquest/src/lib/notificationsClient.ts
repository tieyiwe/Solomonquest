import type { QueryClient } from "@tanstack/react-query";
import { getListNotificationsQueryKey } from "@workspace/api-client-react";
import { apiJson } from "@/lib/apiClient";
import { MY_SCHOOLS_KEY } from "@/lib/memberships";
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
  title?: string | null;
  body?: string | null;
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

/**
 * "You have an extra role": the way to change profile it names comes from the
 * list of schools and roles, read a while ago. Read again when a notice is newer.
 */
export function followRoleNotices(items: readonly Pick<NotificationItem, "type" | "created_at">[], queryClient: QueryClient): void {
  const newest = Math.max(0, ...items.filter((n) => n.type === "role_changed").map((n) => new Date(n.created_at).getTime() || 0));
  // The server's clock and this device's can be a few minutes apart.
  if (newest) void queryClient.invalidateQueries({ queryKey: MY_SCHOOLS_KEY, predicate: (q) => q.state.dataUpdatedAt < newest + 5 * 60_000 });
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

/** The link with `school=<id>` added (as the API stores new ones), for rows that don't carry it yet. */
export function linkInSchool(link: string | null | undefined, schoolId: string | null | undefined): string | null {
  const safe = safeRedirectPath(link ?? null);
  if (!safe) return null;
  if (!schoolId || /[?&]school=/.test(safe)) return safe;
  const hash = safe.indexOf("#");
  const [base, frag] = hash >= 0 ? [safe.slice(0, hash), safe.slice(hash)] : [safe, ""];
  return `${base}${base.includes("?") ? "&" : "?"}school=${encodeURIComponent(schoolId)}${frag}`;
}

/**
 * Opens a notification's page in its school: the link carries `?school=`,
 * and components/schools/SchoolChangeWatcher.tsx (SchoolFromLink) switches
 * there first when it is another of the person's schools, or just shows the
 * page when it isn't one of theirs (a parent's child at another school).
 */
export function openNotificationLink(item: NotificationItem, navigate: (path: string) => void): void {
  const link = linkInSchool(item.link, item.schoolId);
  if (!link) return;
  const samePage = pathOf(link) === window.location.pathname.replace(/\/+$/, "");
  navigate(link);
  // Already on that page: many pages read the section, tab or item in the
  // address only as they open, so the address changed and the screen didn't.
  if (samePage) window.dispatchEvent(new Event(REOPEN_PAGE));
}

/** The page on screen starts afresh from its address (App.tsx, SchoolScopedRouter). */
export const REOPEN_PAGE = "sq:reopen-page";

const pathOf = (link: string) => `${import.meta.env.BASE_URL.replace(/\/$/, "")}${link.split(/[?#]/)[0]}`.replace(/\/+$/, "");

/** Whether there is a page to go to: a notice with no link, or that only names the list of notices, is read where it is. */
export function hasPage(item: NotificationItem): boolean {
  const link = safeRedirectPath(item.link ?? null);
  return !!link && !/^\/notifications\/?(?:[?#]|$)/.test(link);
}
