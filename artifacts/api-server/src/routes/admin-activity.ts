import { Router, type IRouter, type Response } from "express";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { supabaseAdmin } from "../lib/supabase";
import { TtlCache } from "../lib/ttlCache";
import { ONLINE_WINDOW_MS } from "../lib/userActivity";
import { isCalendarDate } from "../lib/tuitionLedgerCore";
import { logger } from "../lib/logger";

/**
 * GET /api/admin/activity — who is online now, and who was active on a day,
 * in a week or in a month, for the caller's own school (user-activity.sql).
 *
 *   ?range=day|week|month   (default day)
 *   &date=YYYY-MM-DD         any day inside the period (default today, UTC)
 *   &role=student|teacher|admin|parent|staff   filter the people list
 *   &q=…                     search the people list by name or email
 *   &page=0                  people list page (50 per page)
 *   &schoolId=…              super admin only
 *   &only=online             just the online-now block (dashboard card)
 *
 * Admins only; the school always comes from the caller's profile. Days are
 * counted in UTC. Online now = seen in the last 5 minutes (≤30 s cache);
 * the period figures are cached for 60 s per school + query.
 */

const router: IRouter = Router();

const ROLES = ["student", "teacher", "admin", "parent", "staff"] as const;
type Role = (typeof ROLES)[number];
type ByRole = Record<Role, number>;
const PAGE_SIZE = 50;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const onlineCache = new TtlCache<OnlineNow>(30_000);
const periodCache = new TtlCache<PeriodPayload>(60_000);

interface Person {
  id: string;
  name: string;
  role: string | null;
  avatarUrl: string | null;
  lastSeen: string | null;
  daysActive?: number;
}
interface OnlineNow {
  total: number;
  byRole: ByRole;
  people: Person[];
}
interface PeriodPayload {
  available: boolean;
  range: "day" | "week" | "month";
  from: string;
  to: string;
  previous: { from: string; to: string; total: number; byRole: ByRole };
  active: { total: number; byRole: ByRole; people: Person[]; peopleTotal: number; page: number; pageSize: number };
  series: { from: string; to: string; days: { day: string; total: number; byRole: ByRole }[] };
}

const emptyByRole = (): ByRole => ({ student: 0, teacher: 0, admin: 0, parent: 0, staff: 0 });
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + n));
function nameOf(first: unknown, last: unknown): string {
  return [first, last].filter((x) => typeof x === "string" && x).join(" ") || "—";
}

/** The period containing `date` and the one before it (all UTC dates). */
export function periodFor(range: "day" | "week" | "month", date: Date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  let from: Date, to: Date, prevFrom: Date, prevTo: Date;
  if (range === "day") {
    from = to = d;
    prevFrom = prevTo = addDays(d, -1);
  } else if (range === "week") {
    const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
    from = addDays(d, -dow);
    to = addDays(from, 6);
    prevFrom = addDays(from, -7);
    prevTo = addDays(from, -1);
  } else {
    from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
    to = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
    prevFrom = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
    prevTo = addDays(from, -1);
  }
  // Daily series: the month for a monthly view, else the 30 days ending with the period.
  const seriesTo = to;
  const seriesFrom = range === "month" ? from : addDays(to, -29);
  return { from, to, prevFrom, prevTo, seriesFrom, seriesTo };
}

async function loadOnlineNow(schoolId: string): Promise<OnlineNow> {
  const since = new Date(Date.now() - ONLINE_WINDOW_MS).toISOString();
  const { data, error } = await supabaseAdmin
    .from("profiles")
    .select("id, first_name, last_name, role, avatar_url, online_at")
    .eq("school_id", schoolId)
    .gte("online_at", since)
    .order("online_at", { ascending: false })
    .limit(1000);
  if (error) throw error;
  const rows = (data ?? []) as Record<string, unknown>[];
  const byRole = emptyByRole();
  for (const r of rows) if ((ROLES as readonly string[]).includes(r.role as string)) byRole[r.role as Role]++;
  return {
    total: rows.length,
    byRole,
    people: rows.slice(0, 50).map((r) => ({
      id: r.id as string,
      name: nameOf(r.first_name, r.last_name),
      role: (r.role as string) ?? null,
      avatarUrl: (r.avatar_url as string) ?? null,
      lastSeen: (r.online_at as string) ?? null,
    })),
  };
}

function countsToByRole(rows: { role: string; users: number | string }[]): { total: number; byRole: ByRole } {
  const byRole = emptyByRole();
  let total = 0;
  for (const r of rows) {
    const n = Number(r.users) || 0;
    total += n;
    if ((ROLES as readonly string[]).includes(r.role)) byRole[r.role as Role] += n;
  }
  return { total, byRole };
}

async function loadPeriod(
  schoolId: string,
  range: "day" | "week" | "month",
  date: Date,
  role: Role | null,
  q: string,
  page: number,
): Promise<PeriodPayload> {
  const p = periodFor(range, date);
  const args = (from: Date, to: Date) => ({ p_school_id: schoolId, p_from: iso(from), p_to: iso(to) });
  const [cur, prev, series, totals, totalsBefore, people] = await Promise.all([
    supabaseAdmin.rpc("activity_unique_counts", args(p.from, p.to)),
    supabaseAdmin.rpc("activity_unique_counts", args(p.prevFrom, p.prevTo)),
    supabaseAdmin.rpc("activity_daily_counts", args(p.seriesFrom, p.seriesTo)),
    // Someone here in two roles counts under both, and once in a total.
    Promise.all([supabaseAdmin.rpc("activity_totals", args(p.from, p.to)), supabaseAdmin.rpc("activity_totals", args(p.seriesFrom, p.seriesTo))]),
    supabaseAdmin.rpc("activity_totals", args(p.prevFrom, p.prevTo)),
    supabaseAdmin.rpc("activity_people", {
      ...args(p.from, p.to),
      p_role: role,
      p_search: q || null,
      p_limit: PAGE_SIZE,
      p_offset: page * PAGE_SIZE,
    }),
  ]);
  const err = cur.error || prev.error || series.error || people.error;
  const base = {
    range,
    from: iso(p.from),
    to: iso(p.to),
  };
  if (err) {
    // user-activity.sql not applied yet (or a transient error): say so; online-now still works.
    logger.warn({ err: err.message }, "[activity] period report unavailable");
    return {
      available: false,
      ...base,
      previous: { from: iso(p.prevFrom), to: iso(p.prevTo), total: 0, byRole: emptyByRole() },
      active: { total: 0, byRole: emptyByRole(), people: [], peopleTotal: 0, page, pageSize: PAGE_SIZE },
      series: { from: iso(p.seriesFrom), to: iso(p.seriesTo), days: [] },
    };
  }

  const dayMap = new Map<string, { total: number; byRole: ByRole }>();
  for (let d = p.seriesFrom; d <= p.seriesTo; d = addDays(d, 1)) dayMap.set(iso(d), { total: 0, byRole: emptyByRole() });
  for (const r of (series.data ?? []) as { day: string; role: string; users: number | string }[]) {
    const slot = dayMap.get(String(r.day).slice(0, 10));
    if (!slot) continue;
    const n = Number(r.users) || 0;
    slot.total += n;
    if ((ROLES as readonly string[]).includes(r.role)) slot.byRole[r.role as Role] += n;
  }

  // Before several-roles.sql (no such function): one role a day, so the sums above are right.
  type Totals = { day: string | null; users: number | string }[];
  const whole = (r: { data: unknown }): number | null => {
    const row = ((r.data ?? []) as Totals).find((x) => x.day === null);
    return row ? Number(row.users) || 0 : null;
  };
  const withTotal = <T extends { total: number }>(c: T, total: number | null): T => (total === null ? c : { ...c, total });
  for (const r of (totals[1].data ?? []) as Totals) {
    const slot = r.day ? dayMap.get(String(r.day).slice(0, 10)) : undefined;
    if (slot) slot.total = Number(r.users) || 0;
  }

  const peopleRows = (people.data ?? []) as Record<string, unknown>[];
  return {
    available: true,
    ...base,
    previous: { from: iso(p.prevFrom), to: iso(p.prevTo), ...withTotal(countsToByRole((prev.data ?? []) as never), whole(totalsBefore)) },
    active: {
      ...withTotal(countsToByRole((cur.data ?? []) as never), whole(totals[0])),
      people: peopleRows.map((r) => ({
        id: r.user_id as string,
        name: nameOf(r.first_name, r.last_name),
        role: (r.role as string) ?? null,
        avatarUrl: (r.avatar_url as string) ?? null,
        lastSeen: (r.last_seen as string) ?? null,
        daysActive: Number(r.days_active) || 0,
      })),
      peopleTotal: peopleRows.length ? Number(peopleRows[0].total_count) || 0 : 0,
      page,
      pageSize: PAGE_SIZE,
    },
    series: { from: iso(p.seriesFrom), to: iso(p.seriesTo), days: Array.from(dayMap, ([day, v]) => ({ day, ...v })) },
  };
}

router.get("/admin/activity", requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const role = req.userRole;
  if (role !== "admin" && role !== "super_admin") {
    res.status(403).json({ error: "Only school admins can see activity." });
    return;
  }
  // The school comes from the caller's profile; only a super admin may pick one.
  let schoolId = req.schoolId ?? null;
  const asked = typeof req.query.schoolId === "string" ? req.query.schoolId : "";
  if (role === "super_admin" && asked) {
    if (!UUID_RE.test(asked)) {
      res.status(400).json({ error: "Invalid schoolId" });
      return;
    }
    schoolId = asked;
  }
  if (!schoolId) {
    res.status(400).json({ error: "No school associated with this account" });
    return;
  }

  const rangeQ = String(req.query.range ?? "day");
  const range = (["day", "week", "month"].includes(rangeQ) ? rangeQ : "day") as "day" | "week" | "month";
  const dateQ = typeof req.query.date === "string" ? req.query.date : "";
  let date = new Date();
  if (dateQ) {
    const parsed = isCalendarDate(dateQ) ? new Date(`${dateQ}T00:00:00Z`) : null;
    if (!parsed || Number.isNaN(parsed.getTime())) {
      res.status(400).json({ error: "date must be YYYY-MM-DD" });
      return;
    }
    date = parsed;
  }
  const roleQ = typeof req.query.role === "string" ? req.query.role : "";
  const peopleRole = (ROLES as readonly string[]).includes(roleQ) ? (roleQ as Role) : null;
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 80) : "";
  const page = Math.min(Math.max(0, Number.parseInt(String(req.query.page ?? "0"), 10) || 0), 1000);

  try {
    if (req.query.only === "online") {
      const onlineNow = await onlineCache.wrap(`${schoolId}:online`, () => loadOnlineNow(schoolId!));
      res.json({ onlineNow, onlineWindowMinutes: ONLINE_WINDOW_MS / 60_000 });
      return;
    }
    const [onlineNow, period] = await Promise.all([
      onlineCache.wrap(`${schoolId}:online`, () => loadOnlineNow(schoolId!)),
      periodCache.wrap(`${schoolId}:activity:${range}:${iso(date)}:${peopleRole ?? ""}:${q.toLowerCase()}:${page}`, () =>
        loadPeriod(schoolId!, range, date, peopleRole, q, page),
      ),
    ]);
    res.json({ onlineNow, onlineWindowMinutes: ONLINE_WINDOW_MS / 60_000, ...period });
  } catch (err) {
    logger.error({ err }, "[activity] report failed");
    res.status(500).json({ error: "Could not load activity" });
  }
});

export default router;
