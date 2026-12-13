import { apiJson } from "@/components/accounting/shared";

/** Shapes of GET /api/admin/activity (api-server routes/admin-activity.ts). */
export type ActivityRole = "student" | "teacher" | "admin" | "parent" | "staff";
export type ByRole = Record<ActivityRole, number>;
export interface ActivityPerson {
  id: string;
  name: string;
  role: string | null;
  avatarUrl: string | null;
  lastSeen: string | null;
  daysActive?: number;
}
export interface OnlineNow {
  total: number;
  byRole: ByRole;
  people: ActivityPerson[];
}
export interface ActivityReport {
  onlineNow: OnlineNow;
  onlineWindowMinutes: number;
  available: boolean;
  range: "day" | "week" | "month";
  from: string;
  to: string;
  previous: { from: string; to: string; total: number; byRole: ByRole };
  active: { total: number; byRole: ByRole; people: ActivityPerson[]; peopleTotal: number; page: number; pageSize: number };
  series: { from: string; to: string; days: { day: string; total: number; byRole: ByRole }[] };
}

export const ACTIVITY_ROLES: ActivityRole[] = ["student", "teacher", "admin", "parent", "staff"];

export function fetchOnlineNow() {
  return apiJson<{ onlineNow: OnlineNow; onlineWindowMinutes: number }>("/api/admin/activity?only=online");
}

export function fetchActivity(p: { range: string; date: string; role: string; q: string; page: number }) {
  const qs = new URLSearchParams({ range: p.range, date: p.date, page: String(p.page) });
  if (p.role !== "all") qs.set("role", p.role);
  if (p.q.trim()) qs.set("q", p.q.trim());
  return apiJson<ActivityReport>(`/api/admin/activity?${qs.toString()}`);
}

export function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]!.toUpperCase())
      .join("") || "?"
  );
}
