import { LoadFailed } from "@/components/common/States";
import { ASSIST_NOTICE_KEY } from "@/components/admin/AssistDoneNotice";
import { useState, useEffect, useRef, useCallback, useId } from "react";
import { NotificationDetail } from "@/components/NotificationDetail";
import { SafeImage } from "@/components/common/SafeImage";
import { useAuth } from "@/contexts/AuthContext";
import { useMyFeatures } from "@/lib/roleFeatures";
import { supabase } from "@/lib/supabase";
import { Bell, School } from "lucide-react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";
import { useMySchools } from "@/lib/memberships";
import {
  NOTIFICATIONS_CHANGED,
  followRoleNotices,
  readAllNotifications,
  readNotification,
  openNotificationLink,
  showSchoolOf,
  type NotificationItem,
} from "@/lib/notificationsClient";

// Realtime may be unavailable (blocked websocket, the table not published,
// a phone waking from sleep): the count is also refreshed on this interval
// while the tab is visible, when the tab comes back, and when another part
// of the app marks notifications read.
const POLL_MS = 60_000;
// A new internal message is listed and counted under Messages; its
// notification row is for the Notifications page and e-mail only.
const MESSAGE_TYPE = "new_message";

interface MessageItem {
  id: string;
  sender_name: string;
  sender_avatar?: string;
  subject: string;
  created_at: string;
  read: boolean;
}

type TabType = "notifications" | "messages";

async function apiFetch(path: string, options?: RequestInit) {
  const { data: { session } } = await supabase.auth.getSession();
  return fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
      ...(options?.headers ?? {}),
    },
  });
}

function timeAgo(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHr = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHr / 24);

  if (diffSec < 60) return t("layout.time.justNow");
  if (diffMin < 60) return t("layout.time.minAgo", { count: diffMin });
  if (diffHr < 24) return t("layout.time.hoursAgo", { count: diffHr });
  if (diffDay === 1) return t("common.yesterday");
  if (diffDay < 7) return t("layout.time.daysAgo", { count: diffDay });
  return formatDate(date);
}

function dotColorByType(type: string): string {
  switch (type) {
    case "success":
      return "bg-success";
    case "error":
    case "alert":
      return "bg-destructive";
    case "warning":
      return "bg-warning";
    case "info":
      return "bg-primary";
    case "message":
      return "bg-chart-5";
    default:
      return "bg-muted-foreground/50";
  }
}

// The chat page mounts two bells (list header + conversation header); share
// one /unread-count request between bells mounting at the same moment
// instead of each firing its own. Realtime keeps the counts live afterwards.
let unreadInflight: { at: number; promise: Promise<{ notifications?: number; messages?: number } | null> } | null = null;
function fetchUnreadShared(): Promise<{ notifications?: number; messages?: number } | null> {
  if (unreadInflight && Date.now() - unreadInflight.at < 2000) return unreadInflight.promise;
  const promise = apiFetch("/api/notifications/unread-count")
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null);
  unreadInflight = { at: Date.now(), promise };
  return promise;
}

export function NotificationBell() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { data: mySchools } = useMySchools();
  const openRef = useRef(false);
  const fetchNotificationsRef = useRef<(() => void) | null>(null);
  // Realtime channel names must be unique per subscriber: two bells on one
  // page (a page with its own top bar inside a layout) shared one channel and
  // the second subscription crashed the page.
  const channelKey = useId().replace(/[^a-zA-Z0-9]/g, "");
  const [, navigate] = useLocation();
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<TabType>("notifications");
  // Role Permissions: internal messages switched off for this role.
  const { messages: messagesOn } = useMyFeatures();
  const [notifCount, setNotifCount] = useState(0);
  const [msgCount, setMsgCount] = useState(0);
  const [flashing, setFlashing] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [loadingNotifs, setLoadingNotifs] = useState(false);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [detail, setDetail] = useState<NotificationItem | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const bellRef = useRef<HTMLButtonElement>(null);

  const totalCount = notifCount + msgCount;

  const fetchUnreadCount = useCallback(async (fresh = false) => {
    if (!user) return;
    if (fresh) unreadInflight = null;
    const data = await fetchUnreadShared();
    if (!data) return;
    setNotifCount(data.notifications ?? 0);
    setMsgCount(data.messages ?? 0);
  }, [user?.id]);

  const triggerFlash = useCallback(() => {
    setFlashing(true);
    setTimeout(() => setFlashing(false), 1000);
  }, []);

  useEffect(() => {
    fetchUnreadCount();
  }, [fetchUnreadCount]);

  // Polling fallback + refresh on return and when another view marks read.
  useEffect(() => {
    if (!user) return;
    const refresh = () => {
      if (document.visibilityState === "visible") fetchUnreadCount(true);
    };
    const timer = window.setInterval(refresh, POLL_MS);
    const onChanged = () => {
      fetchUnreadCount(true);
      if (openRef.current) fetchNotificationsRef.current?.();
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener(NOTIFICATIONS_CHANGED, onChanged);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener(NOTIFICATIONS_CHANGED, onChanged);
    };
  }, [user?.id, fetchUnreadCount]);

  // Supabase realtime: notifications (each bell its own channel: channelKey).
  useEffect(() => {
    if (!user) return;

    const notifChannel = supabase
      .channel(`notifications-bell-${channelKey}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "notifications",
          filter: `user_id=eq.${user.id}`,
        },
        (payload) => {
          const row = payload.new as { title?: string; body?: string; message?: string; type?: string };
          // Counted (and announced) once, by the Messages channel below.
          if (row.type === MESSAGE_TYPE) return;
          setNotifCount((c) => c + 1);
          // The dashboard's "Assistance completed" shows at once.
          if (row.type === "assist_completed") void queryClient.invalidateQueries({ queryKey: ASSIST_NOTICE_KEY });
          if (row.type === "role_changed") followRoleNotices([{ type: row.type, created_at: new Date().toISOString() }], queryClient);
          triggerFlash();
          if (openRef.current) fetchNotificationsRef.current?.();
          toast(row.title || row.message || t("layout.bell.newNotification"), {
            description: row.title ? row.body : undefined,
          });
        }
      )
      .subscribe();

    const msgChannel = supabase
      .channel(`messages-bell-${channelKey}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "internal_messages",
          filter: `to_user_id=eq.${user.id}`,
        },
        (payload) => {
          setMsgCount((c) => c + 1);
          triggerFlash();
          const row = payload.new as { subject?: string };
          toast(t("layout.bell.newMessage", { subject: row.subject ?? "" }).trim());
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(notifChannel);
      supabase.removeChannel(msgChannel);
    };
  }, [user, triggerFlash]);

  // Click outside to close
  useEffect(() => {
    if (!open) return;
    function handleClickOutside(e: MouseEvent) {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node) &&
        bellRef.current &&
        !bellRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    }
    // Escape closes it too, and the keyboard is back on the bell.
    function handleKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      setOpen(false);
      bellRef.current?.focus();
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  const [notifsFailed, setNotifsFailed] = useState(false);
  const [msgsFailed, setMsgsFailed] = useState(false);
  const fetchNotifications = useCallback(async () => {
    setLoadingNotifs(true);
    setNotifsFailed(false);
    try {
      const res = await apiFetch("/api/notifications?limit=20&messages=0");
      if (!res.ok) throw new Error("Failed");
      const data = await res.json();
      const list: NotificationItem[] = data.notifications ?? data ?? [];
      setNotifications(list);
      followRoleNotices(list, queryClient);
    } catch {
      setNotifsFailed(true);
    } finally {
      setLoadingNotifs(false);
    }
  }, [queryClient]);

  const fetchMessages = useCallback(async () => {
    setLoadingMsgs(true);
    setMsgsFailed(false);
    try {
      const res = await apiFetch("/api/messages/inbox?folder=unread");
      if (!res.ok) throw new Error("Failed");
      const data = await res.json();
      const raw: any[] = data.messages ?? data ?? [];
      setMessages(
        raw.map((m) => ({
          id: m.id,
          sender_name: m.from_user?.name ?? m.sender_name ?? t("common.unknown"),
          sender_avatar: m.from_user?.avatar_url ?? m.sender_avatar ?? undefined,
          subject: m.subject ?? m.body_preview ?? "",
          created_at: m.created_at,
          read: m.is_read ?? m.read ?? false,
        }))
      );
    } catch {
      setMsgsFailed(true);
    } finally {
      setLoadingMsgs(false);
    }
  }, []);

  fetchNotificationsRef.current = fetchNotifications;
  openRef.current = open;

  // Explicit: "Mark all read" marks everything read. Opening the bell used to
  // mark everything read before the list had loaded, so nothing new was ever
  // highlighted, and closing it zeroed the badge whatever happened.
  const markAllRead = useCallback(async () => {
    try {
      await readAllNotifications(queryClient);
      setNotifCount(0);
      setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    } catch {
      toast.error(t("layout.bell.markReadFailed"));
    }
  }, [queryClient]);

  const handleBellClick = useCallback(() => {
    const nextOpen = !open;
    setOpen(nextOpen);
    if (nextOpen) {
      fetchNotifications();
      if (messagesOn) fetchMessages();
    }
  }, [open, fetchNotifications, fetchMessages, messagesOn]);

  const handleNotifClick = useCallback(
    (notif: NotificationItem) => {
      setOpen(false);
      if (!notif.read) {
        setNotifications((prev) => prev.map((n) => (n.id === notif.id ? { ...n, read: true } : n)));
        setNotifCount((c) => Math.max(0, c - 1));
        readNotification(notif.id, queryClient).catch(() => {});
      }
      setDetail(notif);
    },
    [queryClient]
  );

  const handleMsgClick = useCallback(
    (msg: MessageItem) => {
      navigate(`/messages?id=${msg.id}`);
      setOpen(false);
    },
    [navigate]
  );

  const badgeLabel =
    totalCount > 99 ? "99+" : totalCount > 0 ? String(totalCount) : null;

  return (
    <div className="relative inline-block">
      {/* Bell button */}
      <button
        ref={bellRef}
        data-testid="bell-button"
        onClick={handleBellClick}
        aria-expanded={open}
        className={[
          "relative p-2 rounded-full transition-colors",
          "hover:bg-muted focus:outline-none focus:ring-2 focus:ring-warning/30",
          flashing ? "animate-pulse" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        aria-label={totalCount > 0 ? t("layout.notificationsUnread", { count: totalCount }) : t("layout.notifications")}
      >
        <Bell
          className={[
            "w-6 h-6 transition-colors",
            totalCount > 0 ? "text-foreground/80" : "text-muted-foreground",
          ].join(" ")}
        />
        {/* Orange badge */}
        {badgeLabel && (
          <span
            className={[
              "absolute top-0 right-0 min-w-[18px] h-[18px] px-[3px]",
              "flex items-center justify-center",
              "bg-warning text-warning-foreground text-[10px] font-bold rounded-full",
              "leading-none select-none pointer-events-none",
            ].join(" ")}
          >
            {badgeLabel}
          </span>
        )}
      </button>

      {/* Dropdown panel */}
      {open && (
        <div
          ref={dropdownRef}
          className={[
            // Phones: pinned under the app bar, the screen's width less a
            // margin (anchored to the bell it could run off the left edge).
            "fixed inset-x-2 top-16 sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-96",
            "bg-card rounded-xl shadow-2xl border border-border z-50",
            "flex flex-col overflow-hidden",
          ].join(" ")}
          style={{ maxHeight: "80vh" }}
        >
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-border">
            <span className="font-semibold text-foreground text-base">
              {t("layout.notifications")}
            </span>
            <button
              onClick={markAllRead}
              className="text-sm text-warning hover:text-warning font-medium transition-colors"
            >
              {t("layout.bell.markAllRead")}
            </button>
          </div>

          {/* Tabs */}
          <div className="flex border-b border-border">
            <button
              onClick={() => setActiveTab("notifications")}
              aria-pressed={activeTab === "notifications"}
              className={[
                "flex-1 py-2 text-sm font-medium transition-colors",
                activeTab === "notifications"
                  ? "border-b-2 border-warning text-warning"
                  : "text-muted-foreground hover:text-foreground/80",
              ].join(" ")}
            >
              {t("layout.notifications")}
              {notifCount > 0 && (
                <span className="ml-1.5 px-1.5 py-0.5 bg-warning/10 text-warning text-xs rounded-full">
                  {notifCount > 99 ? "99+" : notifCount}
                </span>
              )}
            </button>
            {messagesOn && <button
              onClick={() => setActiveTab("messages")}
              aria-pressed={activeTab === "messages"}
              className={[
                "flex-1 py-2 text-sm font-medium transition-colors",
                activeTab === "messages"
                  ? "border-b-2 border-warning text-warning"
                  : "text-muted-foreground hover:text-foreground/80",
              ].join(" ")}
            >
              {t("layout.bell.messages")}
              {msgCount > 0 && (
                <span className="ml-1.5 px-1.5 py-0.5 bg-warning/10 text-warning text-xs rounded-full">
                  {msgCount > 99 ? "99+" : msgCount}
                </span>
              )}
            </button>}
          </div>

          {/* Tab content */}
          <div className="overflow-y-auto flex-1">
            {activeTab === "notifications" && (
              <>
                {loadingNotifs ? (
                  <div className="py-8 text-center text-muted-foreground text-sm">
                    {t("common.loading")}
                  </div>
                ) : notifsFailed && notifications.length === 0 ? (
                  <LoadFailed className="m-3" onRetry={() => void fetchNotifications()} />
                ) : notifications.length === 0 ? (
                  <div className="py-8 text-center text-muted-foreground text-sm">
                    {t("layout.bell.noNotifications")}
                  </div>
                ) : (
                  <ul>
                    {notifications.map((notif) => (
                      <li key={notif.id}>
                        <button
                          onClick={() => handleNotifClick(notif)}
                          data-testid="bell-notification"
                          data-read={notif.read ? "true" : "false"}
                          className={[
                            "w-full text-left flex items-start gap-3 px-4 py-3 transition-colors",
                            "hover:bg-warning/20 focus:outline-none focus:bg-warning/10",
                            !notif.read ? "bg-warning/10" : "bg-card",
                          ].join(" ")}
                        >
                          <span
                            className={[
                              "mt-1.5 w-2.5 h-2.5 rounded-full flex-shrink-0",
                              dotColorByType(notif.type),
                            ].join(" ")}
                          />
                          <div className="flex-1 min-w-0">
                            <p className="text-sm text-foreground leading-snug break-words line-clamp-3">
                              {!notif.read && <span className="sr-only">{t("layout.bell.unread")} </span>}
                              {notif.message}
                            </p>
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
                          {!notif.read && (
                            <span className="mt-1.5 w-2 h-2 rounded-full bg-warning flex-shrink-0" />
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="border-t border-border px-4 py-2.5">
                  <Link
                    href="/notifications"
                    className="text-sm text-warning hover:text-warning font-medium"
                    onClick={() => setOpen(false)}
                  >
                    {t("layout.bell.viewAll")}
                  </Link>
                </div>
              </>
            )}

            {activeTab === "messages" && (
              <>
                {loadingMsgs ? (
                  <div className="py-8 text-center text-muted-foreground text-sm">
                    {t("common.loading")}
                  </div>
                ) : msgsFailed && messages.length === 0 ? (
                  <LoadFailed className="m-3" onRetry={() => void fetchMessages()} />
                ) : messages.length === 0 ? (
                  <div className="py-8 text-center text-muted-foreground text-sm">
                    {t("layout.bell.noUnreadMessages")}
                  </div>
                ) : (
                  <ul>
                    {messages.map((msg) => (
                      <li key={msg.id}>
                        <button
                          onClick={() => handleMsgClick(msg)}
                          className={[
                            "w-full text-left flex items-start gap-3 px-4 py-3 transition-colors",
                            "hover:bg-warning/20 focus:outline-none focus:bg-warning/10",
                            !msg.read ? "bg-warning/10" : "bg-card",
                          ].join(" ")}
                        >
                          {/* Sender avatar */}
                          <SafeImage
                            src={msg.sender_avatar ?? undefined}
                            alt=""
                            width={36}
                            height={36}
                            className="w-9 h-9 rounded-full object-cover flex-shrink-0"
                            fallback={
                            <div className="w-9 h-9 rounded-full bg-warning/10 flex items-center justify-center flex-shrink-0 text-warning font-semibold text-sm uppercase">
                              {msg.sender_name?.[0] ?? "?"}
                            </div>
                            }
                          />
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium text-foreground truncate">
                              {msg.sender_name}
                            </p>
                            <p className="text-sm text-muted-foreground truncate">
                              {msg.subject}
                            </p>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {timeAgo(msg.created_at)}
                            </p>
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="border-t border-border px-4 py-2.5">
                  <Link
                    href="/messages"
                    className="text-sm text-warning hover:text-warning font-medium"
                    onClick={() => setOpen(false)}
                  >
                    {t("layout.bell.openInbox")}
                  </Link>
                </div>
              </>
            )}
          </div>

          {/* Footer */}
          <div className="border-t border-border px-4 py-2.5 bg-muted/50">
            <Link
              href="/settings/notifications"
              className="text-xs text-muted-foreground hover:text-foreground/80 transition-colors"
              onClick={() => setOpen(false)}
            >
              {t("layout.bell.preferences")}
            </Link>
          </div>
        </div>
      )}

      <NotificationDetail
        item={detail}
        showSchool={!!detail && showSchoolOf(detail, user?.schoolId, mySchools?.schools?.length ?? 0)}
        onClose={() => setDetail(null)}
        // The row that was tapped is gone with the list: back to the bell.
        onCloseAutoFocus={(e) => { e.preventDefault(); bellRef.current?.focus({ preventScroll: true }); }}
        onOpen={(n) => {
          setDetail(null);
          // In its school: the link carries ?school= (SchoolFromLink switches).
          openNotificationLink(n, navigate);
        }}
      />
    </div>
  );
}

export default NotificationBell;
