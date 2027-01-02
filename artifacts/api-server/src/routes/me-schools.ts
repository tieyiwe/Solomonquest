import { addDays, dayIn, dayStart, monthStart as firstOfMonth, schoolZones, type Zone } from "../lib/schoolDay";
import { closesRole, isSuspendedIn, MEMBER_SUSPENDED, moveToWork, schoolsSuspending, workOf } from "../lib/memberSuspensions";
import { Router, type IRouter, type Response } from "express";
import { requireAuth, requireAuthAnySchool, type AuthenticatedRequest } from "../middlewares/auth";
import { supabaseAdmin } from "../lib/supabase";
import { logger } from "../lib/logger";
import { logPlatformAction } from "../lib/auditLog";
import { PLATFORM_STAFF_ROLES } from "../lib/platformPermissions";
import { TtlCache } from "../lib/ttlCache";
import { ONLINE_WINDOW_MS } from "../lib/userActivity";
import { listMemberships, setActiveSchool, type Membership, heldRolesTable, rolesHeldBy } from "../lib/memberships";
import { myMemberNumbers } from "../lib/memberNumbers";
import { tuitionRevenueForRange } from "../lib/tuitionLedger";
import { buildBalanceRows } from "../lib/tuitionBalances";
import { normCurrency } from "../lib/tuitionLedgerCore";
import { schoolAtRiskCount } from "./progress-reports";
import { hiddenIndex } from "../lib/deletedPrograms";
import { PENDING_APPLICATION_STATUSES } from "../lib/admissions";

/**
 * One account, several schools (school-memberships.sql).
 *
 *   GET  /me/schools            the caller's schools (name, logo, role, which one is active)
 *   POST /me/active-school      { schoolId } switch the active school (must be a membership)
 *   GET  /me/schools/overview   admins of 2+ schools: key figures per school + totals
 *   GET  /me/schools/locate     which of their other schools a page's object belongs to
 *
 * The active school is profiles.school_id/role, which every other route
 * scopes by; switching changes it (and the auth cache) so the next request
 * is in the new school. Nothing here trusts a school id from the client
 * without finding it among the caller's own memberships.
 */
const router: IRouter = Router();

const ID_RE = /^[\w-]{1,64}$/;

interface SchoolRow {
  id: string;
  name: string | null;
  slug: string | null;
  logo_url: string | null;
  primary_color: string | null;
  is_active: boolean | null;
  deleted_at: string | null;
  owner_id: string | null;
  created_at: string | null;
}

async function loadSchools(ids: string[]): Promise<Map<string, SchoolRow>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await supabaseAdmin
    .from("schools")
    .select("id, name, slug, logo_url, primary_color, is_active, deleted_at, owner_id, created_at")
    .in("id", ids);
  if (error) throw new Error(error.message);
  return new Map(((data ?? []) as SchoolRow[]).map((s) => [s.id, s]));
}

/** Memberships in schools that still exist (not deleted), with their school row. */
async function myLiveMemberships(userId: string): Promise<{ m: Membership; s: SchoolRow }[]> {
  const memberships = await listMemberships(userId);
  const schools = await loadSchools(memberships.map((m) => m.schoolId));
  return memberships
    .map((m) => ({ m, s: schools.get(m.schoolId) }))
    .filter((x): x is { m: Membership; s: SchoolRow } => !!x.s && !x.s.deleted_at)
    .sort((a, b) => (a.s.name ?? "").localeCompare(b.s.name ?? ""));
}

function homeFor(role: string): string {
  if (role === "admin") return "/dashboard/admin";
  if (role === "teacher") return "/dashboard/teacher";
  if (role === "parent") return "/dashboard/parent";
  return "/dashboard/student";
}

// GET /me/schools — also works while the active school is suspended, so the
// person can still switch to another of their schools.
router.get("/me/schools", requireAuthAnySchool, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    // A read-only "View school" tab is in exactly one school: the viewed one
    // (never the viewing account's own memberships).
    // So is a School assist tab.
    const tabSession = req.viewSession ?? req.assistSession;
    if (tabSession) {
      const v = tabSession;
      res.json({
        activeSchoolId: v.schoolId,
        schools: [{ schoolId: v.schoolId, name: v.schoolName, slug: null, logoUrl: null, primaryColor: null, role: "admin", roles: ["admin"], active: true, suspended: !v.schoolActive, isOwner: false, memberNumber: null }],
        adminSchoolCount: 1,
        canViewOverview: false,
      });
      return;
    }
    // A helper sees the one school of the help session, not the person's others.
    if (req.helpSession) {
      const { data: s } = await supabaseAdmin.from("schools").select("name, slug, logo_url, primary_color, owner_id").eq("id", req.helpSession.schoolId).maybeSingle();
      const isOwner = !!s && s.owner_id === req.userId;
      res.json({
        activeSchoolId: req.helpSession.schoolId,
        schools: s ? [{ schoolId: req.helpSession.schoolId, name: s.name, slug: s.slug, logoUrl: s.logo_url, primaryColor: s.primary_color, role: req.userRole, roles: [req.userRole], active: true, suspended: false, isOwner, memberNumber: null }] : [],
        adminSchoolCount: req.userRole === "admin" ? 1 : 0,
        canViewOverview: false,
      });
      return;
    }
    if (PLATFORM_STAFF_ROLES.has(req.userRole ?? "")) {
      res.json({ activeSchoolId: null, schools: [], adminSchoolCount: 0, canViewOverview: false });
      return;
    }
    const [rows, numbers, closedOut, held] = await Promise.all([myLiveMemberships(req.userId!), myMemberNumbers(req.userId), schoolsSuspending(req.userId!), rolesHeldBy(req.userId!)]);
    const adminSchoolCount = rows.filter((r) => r.m.role === "admin").length;
    res.json({
      activeSchoolId: req.schoolId ?? null,
      schools: rows.map(({ m, s }) => ({
        schoolId: s.id,
        name: s.name ?? "",
        slug: s.slug ?? null,
        logoUrl: s.logo_url ?? null,
        primaryColor: s.primary_color ?? null,
        // The one in use there, and every one they have there (several-roles.sql).
        role: m.role,
        roles: held.get(s.id) ?? [m.role],
        active: s.id === req.schoolId,
        // Closed to this person: the school is suspended, or has suspended them.
        suspended: s.is_active === false || (closedOut.has(s.id) && !workOf(held.get(s.id) ?? [m.role])),
        isOwner: s.owner_id === req.userId && m.role === "admin",
        // Their own number in that school (member-numbers.sql): the profile's
        // "Your schools" list shows each school's number side by side.
        memberNumber: numbers.get(s.id) ?? null,
      })),
      adminSchoolCount,
      canViewOverview: adminSchoolCount >= 2,
    });
  } catch (err) {
    logger.error({ err }, "[me/schools] list failed");
    res.status(500).json({ error: "Could not load your schools" });
  }
});

// POST /me/active-school { schoolId }
router.post("/me/active-school", requireAuthAnySchool, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const schoolId = (req.body as { schoolId?: unknown } | undefined)?.schoolId;
    if (typeof schoolId !== "string" || !ID_RE.test(schoolId)) {
      res.status(400).json({ error: "schoolId is required" });
      return;
    }
    if (PLATFORM_STAFF_ROLES.has(req.userRole ?? "")) {
      res.status(403).json({ error: "Platform admins aren't tied to a school; open a school from the platform console instead." });
      return;
    }
    const rows = await myLiveMemberships(req.userId!);
    const hit = rows.find((r) => r.s.id === schoolId);
    // Not a member (or a deleted school) looks the same as a missing school.
    if (!hit) {
      res.status(404).json({ error: "You are not a member of that school" });
      return;
    }
    if (hit.s.is_active === false) {
      res.status(403).json({ error: "This school has been suspended. Contact the platform administrator." });
      return;
    }
    // (Someone who also teaches or works there goes on in that profile.)
    const suspended = await isSuspendedIn(req.userId!, schoolId);
    if (suspended && !workOf((await rolesHeldBy(req.userId!)).get(schoolId) ?? [hit.m.role])) {
      res.status(403).json(MEMBER_SUSPENDED);
      return;
    }
    const previousSchoolId = req.schoolId ?? null;
    // The role comes back from the database, read and written in one step
    // (sq_set_active_school): the membership row read above may already be
    // out of date (a role change by the school's admin a moment ago), and
    // writing it would have put the old role back. Always asked, also for
    // "the same school": that is how a role changed meanwhile is picked up.
    let role: Membership["role"];
    try {
      role = await setActiveSchool(req.userId!, schoolId, hit.m.role);
      if (suspended && closesRole(role)) role = (await moveToWork(req.userId!, schoolId)) ?? role;
    } catch (err) {
      // Removed from the school between the lookup and the switch.
      if (/not a member/.test((err as Error).message ?? "")) {
        res.status(404).json({ error: "You are not a member of that school" });
        return;
      }
      throw err;
    }
    if (previousSchoolId !== schoolId || req.userRole !== role) {
      logPlatformAction({
        action: "user.school_switched",
        performedBy: req.userId,
        targetType: "school",
        targetId: schoolId,
        targetName: hit.s.name ?? schoolId,
        metadata: { fromSchoolId: previousSchoolId, toSchoolId: schoolId, role },
        // About the account, not a school: where else someone works is not a school's business.
        schoolId: null,
      });
    }
    res.json({ schoolId, role, schoolName: hit.s.name ?? "", home: homeFor(role) });
  } catch (err) {
    logger.error({ err }, "[me/active-school] switch failed");
    res.status(500).json({ error: "Could not switch school" });
  }
});

// GET /me/schools/locate?id=<uuid> — which of the caller's OTHER schools a
// page's object (course, program, assignment, quiz, lesson, module,
// application, forum topic, chat channel, certificate, receipt) belongs to. The web app asks when a
// page's address names an object and the person is in several schools (an
// old tab, the back button after a switch, a link sent before): it offers to
// switch to that school instead of showing "not found". Only the caller's own
// live schools are ever named; anything else (another school's object, the
// active school's own, a made-up id) is 404, so it tells nobody anything they
// couldn't open already.
const LOCATE_TABLES: { table: string; school?: string; course?: string }[] = [
  { table: "courses", school: "school_id" },
  { table: "programs", school: "school_id" },
  { table: "student_applications", school: "school_id" },
  { table: "forum_topics", school: "school_id" },
  { table: "chat_channels", school: "school_id" },
  { table: "question_banks", school: "school_id" },
  { table: "certificates", school: "school_id" },
  { table: "tuition_ledger_entries", school: "school_id" },
  { table: "assignments", course: "course_id" },
  { table: "quizzes", course: "course_id" },
  { table: "course_lessons", course: "course_id" },
  { table: "course_modules", course: "course_id" },
];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

router.get("/me/schools/locate", requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const id = typeof req.query.id === "string" ? req.query.id : "";
    if (!UUID_RE.test(id) || PLATFORM_STAFF_ROLES.has(req.userRole ?? "")) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const [rows, closedOut, held] = await Promise.all([myLiveMemberships(req.userId!), schoolsSuspending(req.userId!), rolesHeldBy(req.userId!)]);
    // Not one that suspended them either: the switch would be refused.
    const others = new Map(rows.filter((r) => r.s.id !== req.schoolId && r.s.is_active !== false && !(closedOut.has(r.s.id) && !workOf(held.get(r.s.id) ?? [r.m.role]))).map((r) => [r.s.id, r]));
    if (others.size === 0) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const found = await Promise.all(
      LOCATE_TABLES.map(async ({ table, school, course }) => {
        const { data } = await supabaseAdmin.from(table).select(school ?? course!).eq("id", id).maybeSingle();
        const v = (data as Record<string, unknown> | null)?.[school ?? course!] as string | undefined;
        if (!v) return null;
        if (school) return v;
        const { data: c } = await supabaseAdmin.from("courses").select("school_id").eq("id", v).maybeSingle();
        return (c?.school_id as string | undefined) ?? null;
      }),
    );
    const schoolId = found.find((x): x is string => !!x && others.has(x));
    const hit = schoolId ? others.get(schoolId) : undefined;
    if (!hit) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.json({ schoolId: hit.s.id, name: hit.s.name ?? "", role: hit.m.role });
  } catch (err) {
    logger.error({ err }, "[me/schools/locate] failed");
    res.status(404).json({ error: "Not found" });
  }
});

// ─── Overview ───────────────────────────────────────────────────────────────

interface Money {
  currency: string;
  cents: number;
}
interface SchoolFigures {
  students: number;
  teachers: number;
  activeCourses: number;
  pendingApplications: number;
  newEnrolmentsThisMonth: number;
  onlineNow: number;
  activeToday: number;
  active7d: number;
  active30d: number;
  atRiskStudents: number | null;
  collectedThisMonth: Money[];
  outstanding: Money[];
  activityTracked: boolean;
}
type CountFigures = Pick<SchoolFigures, "students" | "teachers" | "activeCourses" | "pendingApplications" | "newEnrolmentsThisMonth" | "onlineNow">;
type ActivityFigures = Pick<SchoolFigures, "activeToday" | "active7d" | "active30d">;

const figuresCache = new TtlCache<SchoolFigures>(60_000, 500);

/** A school's own day: what "this month" means there (lib/schoolDay.ts). */
interface SchoolMonth {
  zone: Zone;
  today: string;
  monthStart: string;
}

function addMoney(into: Map<string, number>, currency: string | null | undefined, cents: number): void {
  if (!cents) return;
  const c = normCurrency(currency);
  into.set(c, (into.get(c) ?? 0) + cents);
}
const moneyList = (m: Map<string, number>): Money[] =>
  Array.from(m, ([currency, cents]) => ({ currency, cents })).filter((x) => x.cents !== 0).sort((a, b) => a.currency.localeCompare(b.currency));

async function headCount(q: PromiseLike<{ count: number | null; error: { message: string } | null }>): Promise<number> {
  const { count, error } = await q;
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/** Counts for every school in one query (school_overview_counts), or per school if that function is missing. */
async function loadCounts(ids: string[], monthStart: string, today: string, onlineSince: string): Promise<Map<string, CountFigures>> {
  const out = new Map<string, CountFigures>();
  const { data, error } = await supabaseAdmin.rpc("school_overview_counts", {
    p_school_ids: ids,
    p_month_start: monthStart,
    p_today: today,
    p_online_since: onlineSince,
  });
  if (!error && Array.isArray(data)) {
    for (const r of data as Record<string, unknown>[]) {
      out.set(r.school_id as string, {
        students: Number(r.students) || 0,
        teachers: Number(r.teachers) || 0,
        activeCourses: Number(r.active_courses) || 0,
        pendingApplications: Number(r.pending_applications) || 0,
        newEnrolmentsThisMonth: Number(r.new_enrolments) || 0,
        onlineNow: Number(r.online_now) || 0,
      });
    }
    return out;
  }
  if (error) logger.warn({ err: error.message }, "[overview] school_overview_counts unavailable, counting per school");

  // Students/teachers from memberships when the table exists, else from profiles.
  const membersProbe = await supabaseAdmin.from("school_memberships").select("school_id", { count: "exact", head: true }).in("school_id", ids);
  const useMemberships = !membersProbe.error;
  const table = await heldRolesTable();
  await Promise.all(
    ids.map(async (id) => {
      const people = (role: string) =>
        useMemberships
          ? headCount(supabaseAdmin.from(table).select("user_id", { count: "exact", head: true }).eq("school_id", id).eq("role", role))
          : headCount(supabaseAdmin.from("profiles").select("id", { count: "exact", head: true }).eq("school_id", id).eq("role", role));
      const [students, teachers, activeCourses, pendingApplications, newEnrolmentsThisMonth, onlineNow] = await Promise.all([
        people("student"),
        people("teacher"),
        headCount(supabaseAdmin.from("courses").select("id", { count: "exact", head: true }).eq("school_id", id).eq("is_published", true)),
        headCount(
          supabaseAdmin.from("student_applications").select("id", { count: "exact", head: true }).eq("school_id", id).in("status", PENDING_APPLICATION_STATUSES),
        ),
        headCount(
          supabaseAdmin
            .from("course_enrollments")
            .select("course_id, courses!inner(school_id)", { count: "exact", head: true })
            .eq("courses.school_id", id)
            .gte("enrolled_at", `${monthStart}T00:00:00.000Z`),
        ),
        headCount(supabaseAdmin.from("profiles").select("id", { count: "exact", head: true }).eq("school_id", id).gte("online_at", onlineSince)),
      ]);
      out.set(id, { students, teachers, activeCourses, pendingApplications, newEnrolmentsThisMonth, onlineNow });
    }),
  );
  return out;
}

/** Unique active users today / 7 days / 30 days per school (UTC days: that is how activity is written down); null when activity tracking isn't set up. */
async function loadActivity(ids: string[], today: string): Promise<Map<string, ActivityFigures> | null> {
  const out = new Map<string, ActivityFigures>();
  for (const id of ids) out.set(id, { activeToday: 0, active7d: 0, active30d: 0 });
  const { data, error } = await supabaseAdmin.rpc("school_overview_activity", { p_school_ids: ids, p_today: today });
  if (!error && Array.isArray(data)) {
    for (const r of data as Record<string, unknown>[]) {
      out.set(r.school_id as string, {
        activeToday: Number(r.active_today) || 0,
        active7d: Number(r.active_7d) || 0,
        active30d: Number(r.active_30d) || 0,
      });
    }
    return out;
  }
  // Older database: user-activity.sql's per-school report function.
  const total = async (id: string, from: string) => {
    const r = await supabaseAdmin.rpc("activity_unique_counts", { p_school_id: id, p_from: from, p_to: today });
    if (r.error) throw new Error(r.error.message);
    return ((r.data ?? []) as { users: number | string }[]).reduce((s, x) => s + (Number(x.users) || 0), 0);
  };
  try {
    await Promise.all(
      ids.map(async (id) => {
        const [activeToday, active7d, active30d] = await Promise.all([total(id, today), total(id, addDays(today, -6)), total(id, addDays(today, -29))]);
        out.set(id, { activeToday, active7d, active30d });
      }),
    );
    return out;
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "[overview] activity figures unavailable");
    return null;
  }
}

/** Tuition received this month (payments minus refunds, per currency), from the ledger or, before it exists, paid installments. */
async function collectedThisMonth(schoolId: string, monthStart: string, today: string): Promise<Money[]> {
  const sums = new Map<string, number>();
  const ledger = await tuitionRevenueForRange(schoolId, monthStart, today);
  if (ledger) {
    for (const r of ledger.rows) addMoney(sums, r.currency, r.amountCents);
    return moneyList(sums);
  }
  const { data, error } = await supabaseAdmin
    .from("tuition_installments")
    .select("amount_cents, paid_at, tuition_payments!inner(school_id, currency)")
    .eq("status", "paid")
    .eq("tuition_payments.school_id", schoolId)
    .gte("paid_at", `${monthStart}T00:00:00.000Z`)
    .lt("paid_at", `${addDays(today, 1)}T00:00:00.000Z`);
  if (error) throw new Error(error.message);
  for (const r of (data ?? []) as Record<string, unknown>[]) {
    const pay = r.tuition_payments as { currency?: string | null } | { currency?: string | null }[] | null;
    const currency = Array.isArray(pay) ? pay[0]?.currency : pay?.currency;
    addMoney(sums, currency, Number(r.amount_cents) || 0);
  }
  return moneyList(sums);
}

/** What students still owe, per currency (the accounting page's balances). */
async function outstanding(schoolId: string): Promise<Money[]> {
  const { all } = await buildBalanceRows(schoolId);
  const sums = new Map<string, number>();
  for (const r of all) {
    addMoney(sums, r.currency, r.balanceCents);
    for (const o of r.otherCurrencies ?? []) addMoney(sums, o.currency, o.outstandingCents);
  }
  return moneyList(sums);
}

/**
 * Courses of a program in "Deleted programs", and enrolments in them, don't
 * count: the school's own dashboard and the platform's page leave them out too.
 */
async function leaveOutDeletedPrograms(counts: Map<string, CountFigures>, months: Map<string, SchoolMonth>): Promise<void> {
  const programs = [...(await hiddenIndex()).programIds];
  if (programs.length === 0) return;
  await Promise.all(
    [...counts].map(async ([id, c]) => {
      const [courses, enrolments] = await Promise.all([
        headCount(supabaseAdmin.from("courses").select("id", { count: "exact", head: true }).eq("school_id", id).eq("is_published", true).in("program_id", programs)),
        headCount(
          supabaseAdmin
            .from("course_enrollments")
            .select("course_id, courses!inner(school_id, program_id)", { count: "exact", head: true })
            .eq("courses.school_id", id)
            .in("courses.program_id", programs)
            .gte("enrolled_at", monthBegins(months.get(id)!)),
        ),
      ]);
      c.activeCourses = Math.max(0, c.activeCourses - courses);
      c.newEnrolmentsThisMonth = Math.max(0, c.newEnrolmentsThisMonth - enrolments);
    }),
  );
}

const monthBegins = (m: SchoolMonth) => dayStart(m.zone, m.monthStart);

/** New enrolments this month where the month isn't the UTC one: the counts above are for that. */
async function countOwnMonths(counts: Map<string, CountFigures>, months: Map<string, SchoolMonth>): Promise<void> {
  await Promise.all(
    [...counts]
      .filter(([id]) => months.get(id)?.zone)
      .map(async ([id, c]) => {
        c.newEnrolmentsThisMonth = await headCount(
          supabaseAdmin
            .from("course_enrollments")
            .select("course_id, courses!inner(school_id)", { count: "exact", head: true })
            .eq("courses.school_id", id)
            .gte("enrolled_at", monthBegins(months.get(id)!)),
        );
      }),
  );
}

async function computeFigures(ids: string[], months: Map<string, SchoolMonth>, monthStart: string, today: string): Promise<Map<string, SchoolFigures>> {
  const onlineSince = new Date(Date.now() - ONLINE_WINDOW_MS).toISOString();
  const [counts, activity] = await Promise.all([loadCounts(ids, monthStart, today, onlineSince), loadActivity(ids, today)]);
  await countOwnMonths(counts, months);
  await leaveOutDeletedPrograms(counts, months);
  const figures = new Map<string, SchoolFigures>();
  await Promise.all(
    ids.map(async (id) => {
      const [atRisk, collected, owed] = await Promise.all([
        schoolAtRiskCount(id).catch((err) => {
          logger.warn({ err: (err as Error).message, schoolId: id }, "[overview] at-risk count failed");
          return null;
        }),
        collectedThisMonth(id, months.get(id)!.monthStart, months.get(id)!.today).catch((err) => {
          logger.warn({ err: (err as Error).message, schoolId: id }, "[overview] collected failed");
          return [] as Money[];
        }),
        outstanding(id).catch((err) => {
          logger.warn({ err: (err as Error).message, schoolId: id }, "[overview] outstanding failed");
          return [] as Money[];
        }),
      ]);
      const c = counts.get(id) ?? { students: 0, teachers: 0, activeCourses: 0, pendingApplications: 0, newEnrolmentsThisMonth: 0, onlineNow: 0 };
      const a = activity?.get(id) ?? { activeToday: 0, active7d: 0, active30d: 0 };
      figures.set(id, { ...c, ...a, atRiskStudents: atRisk, collectedThisMonth: collected, outstanding: owed, activityTracked: !!activity });
    }),
  );
  return figures;
}

// GET /me/schools/overview
router.get("/me/schools/overview", requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    if (PLATFORM_STAFF_ROLES.has(req.userRole ?? "") || req.viewSession || req.assistSession || req.helpSession) {
      res.status(403).json({ error: "Use the platform console for every school's figures." });
      return;
    }
    const rows = (await myLiveMemberships(req.userId!)).filter((r) => r.m.role === "admin");
    if (rows.length < 2) {
      res.status(403).json({ error: "The overview is for people who run two or more schools." });
      return;
    }

    const now = new Date();
    const today = dayIn(null, now);
    const monthStart = firstOfMonth(today);
    const ids = rows.map((r) => r.s.id);
    const zones = await schoolZones(ids);
    const months = new Map(ids.map((id): [string, SchoolMonth] => {
      const day = dayIn(zones.get(id) ?? null, now);
      return [id, { zone: zones.get(id) ?? null, today: day, monthStart: firstOfMonth(day) }];
    }));

    // Cached per school (keys start with the school id, so a write in that
    // school drops its entry: app.ts -> invalidateSchoolCaches).
    const key = (id: string) => `${id}:overview:${months.get(id)!.monthStart}`;
    const figures = new Map<string, SchoolFigures>();
    const misses = ids.filter((id) => {
      const hit = figuresCache.get(key(id));
      if (hit) figures.set(id, hit);
      return !hit;
    });
    if (misses.length > 0) {
      const computed = await computeFigures(misses, months, monthStart, today);
      for (const [id, f] of computed) {
        figures.set(id, f);
        figuresCache.set(key(id), f);
      }
    }

    const totals = {
      schools: rows.length,
      students: 0,
      teachers: 0,
      activeCourses: 0,
      pendingApplications: 0,
      newEnrolmentsThisMonth: 0,
      onlineNow: 0,
      activeToday: 0,
      active7d: 0,
      active30d: 0,
      atRiskStudents: 0,
      collectedThisMonth: [] as Money[],
      outstanding: [] as Money[],
    };
    const collected = new Map<string, number>();
    const owed = new Map<string, number>();
    const schools = rows.map(({ s }) => {
      const f = figures.get(s.id)!;
      totals.students += f.students;
      totals.teachers += f.teachers;
      totals.activeCourses += f.activeCourses;
      totals.pendingApplications += f.pendingApplications;
      totals.newEnrolmentsThisMonth += f.newEnrolmentsThisMonth;
      totals.onlineNow += f.onlineNow;
      totals.activeToday += f.activeToday;
      totals.active7d += f.active7d;
      totals.active30d += f.active30d;
      totals.atRiskStudents += f.atRiskStudents ?? 0;
      for (const m of f.collectedThisMonth) addMoney(collected, m.currency, m.cents);
      for (const m of f.outstanding) addMoney(owed, m.currency, m.cents);
      return {
        schoolId: s.id,
        name: s.name ?? "",
        slug: s.slug ?? null,
        logoUrl: s.logo_url ?? null,
        primaryColor: s.primary_color ?? null,
        active: s.id === req.schoolId,
        suspended: s.is_active === false,
        isOwner: s.owner_id === req.userId,
        createdAt: s.created_at ?? null,
        ...f,
      };
    });
    const activityAvailable = schools.every((s) => s.activityTracked);
    totals.collectedThisMonth = moneyList(collected);
    totals.outstanding = moneyList(owed);

    res.json({ generatedAt: now.toISOString(), monthStart, today, activityAvailable, totals, schools });
  } catch (err) {
    logger.error({ err }, "[me/schools/overview] failed");
    res.status(500).json({ error: "Could not load the overview" });
  }
});

export default router;
