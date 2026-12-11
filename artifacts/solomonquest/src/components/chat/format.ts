import { hasKey, t } from "@/i18n";
import { formatDate, formatNumber } from "@/i18n/format";
// Kept in lockstep with the presence ping cadence in ChatPage (ping every
// 7 min while visible, so a still-open tab is at most one missed ping away).
/** Someone counts as online if their last presence ping is newer than this.
 *  Must stay comfortably above PRESENCE_PING_MS (ChatPage pings at that
 *  cadence while the tab is visible). */
export const ONLINE_THRESHOLD_MS = 15 * 60 * 1000;
export const PRESENCE_PING_MS = 7 * 60 * 1000;
export const EDIT_WINDOW_MS = 3 * 60 * 1000;
/** Consecutive messages from one sender within this gap render as one group. */
export const GROUP_GAP_MS = 5 * 60 * 1000;

export function isOnline(onlineAt?: string | null): boolean {
  if (!onlineAt) return false;
  return Date.now() - new Date(onlineAt).getTime() < ONLINE_THRESHOLD_MS;
}

export function formatLastSeen(onlineAt?: string | null): string {
  if (!onlineAt) return t("chat.presence.offline");
  const diffMs = Date.now() - new Date(onlineAt).getTime();
  if (diffMs < ONLINE_THRESHOLD_MS) return t("chat.presence.online");
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return t("chat.presence.activeMinutes", { count: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t("chat.presence.activeHours", { count: hours });
  const days = Math.floor(hours / 24);
  if (days < 7) return t("chat.presence.activeDays", { count: days });
  return t("chat.presence.lastSeen", { date: formatDate(onlineAt, { year: "numeric", month: "numeric", day: "numeric" }) });
}

export function initials(name: string): string {
  return (name || "?")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "?";
}

export function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** "Today", "Yesterday", "Monday", or "Tue, Nov 4" / "Nov 4, 2024". */
export function dayLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  if (diffDays === 0) return t("common.today");
  if (diffDays === 1) return t("common.yesterday");
  if (diffDays > 1 && diffDays < 7) return formatDate(d, { weekday: "long" });
  if (d.getFullYear() === now.getFullYear())
    return formatDate(d, { weekday: "short", month: "short", day: "numeric" });
  return formatDate(d, { month: "short", day: "numeric", year: "numeric" });
}

export function timeLabel(iso: string): string {
  return formatDate(iso, { hour: "numeric", minute: "2-digit" });
}

/** Full timestamp for tooltips / screen readers. */
export function fullTimestamp(iso: string): string {
  return formatDate(iso, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Compact time for the conversation list: "3:42 PM", "Yesterday", "Mon", "Nov 4". */
export function listTime(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  if (diffDays === 0) return timeLabel(iso);
  if (diffDays === 1) return t("common.yesterday");
  if (diffDays < 7) return formatDate(d, { weekday: "short" });
  if (d.getFullYear() === now.getFullYear()) return formatDate(d, { month: "short", day: "numeric" });
  return formatDate(d, { month: "short", day: "numeric", year: "2-digit" });
}

export function formatFileSize(bytes?: number | null): string {
  if (!bytes) return "";
  const one = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
  if (bytes < 1024) return `${formatNumber(bytes)} B`;
  if (bytes < 1024 * 1024) return `${formatNumber(bytes / 1024, one)} KB`;
  return `${formatNumber(bytes / (1024 * 1024), one)} MB`;
}

export function fileExtension(name?: string | null): string {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name ?? "");
  return m ? m[1].toUpperCase() : t("chat.file");
}

export function roleLabel(role?: string | null): string | null {
  if (!role) return null;
  const key = `layout.roles.${role}`;
  return hasKey(key) ? t(key) : null;
}

export function isImageAttachment(type?: string | null): boolean {
  return (type ?? "").startsWith("image/");
}
