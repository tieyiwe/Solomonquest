import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { requirePlatformPermission } from "../lib/platformPermissions";
import { logger } from "../lib/logger";
import { TtlCache } from "../lib/ttlCache";
import {
  AnalyticsSetupMissing,
  loadFeatureFigures,
  loadMonthlyCounts,
  loadSchoolCounts,
  loadTuitionFigures,
  mapLimit,
  moneyList,
  type MonthRow,
  type SchoolCounts,
  type TuitionFigures,
} from "../lib/platformAnalytics";
import { schoolAtRiskCount } from "./progress-reports";

/**
 * GET /super-admin/analytics/schools?school=all|<id>&from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * The console's per-school / all-schools analytics (lib/platformAnalytics.ts,
 * platform-analytics.sql). analytics.view (a super admin always has it).
 * Archived (deleted) schools are not in the picker and not in any total, as
 * on the platform dashboard. Cached 60s per selection and range (any write by
 * platform staff, and every Stripe webhook, drops it: app.ts).
 */
const router: IRouter = Router();

const cache = new TtlCache<unknown>(60_000, 100);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_DAYS = 5 * 366;

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
function validDay(s: string): boolean {
  if (!DAY_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && isoDay(d) === s;
}

interface Figures extends SchoolCounts {
  atRisk: number | null;
  tuition: TuitionFigures[];
}

router.get(
  "/super-admin/analytics/schools",
  requireAuth,
  requirePlatformPermission("analytics.view"),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    const q = req.query as Record<string, unknown>;
    const today = isoDay(new Date());
    const defaultFrom = (() => {
      const d = new Date(`${today.slice(0, 7)}-01T00:00:00.000Z`);
      d.setUTCMonth(d.getUTCMonth() - 11);
      return isoDay(d);
    })();
    const from = typeof q.from === "string" && q.from ? q.from : defaultFrom;
    let to = typeof q.to === "string" && q.to ? q.to : today;
    if (!validDay(from) || !validDay(to)) {
      res.status(400).json({ error: "from and to must be dates (YYYY-MM-DD)." });
      return;
    }
    if (to > today) to = today;
    if (from > to) {
      res.status(400).json({ error: "The start date must be on or before the end date." });
      return;
    }
    if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 > MAX_DAYS) {
      res.status(400).json({ error: "Pick a range of at most five years." });
      return;
    }
    const school = typeof q.school === "string" && q.school && q.school !== "all" ? q.school : "all";
    if (school !== "all" && !UUID_RE.test(school)) {
      res.status(404).json({ error: "School not found" });
      return;
    }

    try {
      const payload = await cache.wrap(`platform:analytics:schools:${school}:${from}:${to}:${today}`, async () => {
        // Schools that still exist; archived (deleted) ones are left out everywhere.
        const { data: live, error } = await supabaseAdmin
          .from("schools")
          .select("id, name, is_active")
          .is("deleted_at", null)
          .order("name", { ascending: true })
          .order("id", { ascending: true });
        if (error) throw new Error(error.message);
        const schools = ((live ?? []) as { id: string; name: string | null; is_active: boolean | null }[]).map((s) => ({
          id: s.id,
          name: s.name ?? "",
          suspended: s.is_active === false,
        }));
        const selected = school === "all" ? schools : schools.filter((s) => s.id === school);
        if (school !== "all" && selected.length === 0) return null;
        const ids = selected.map((s) => s.id);

        const [counts, monthly, tuition, features, atRisk] = await Promise.all([
          loadSchoolCounts(ids, from, to, today),
          loadMonthlyCounts(ids, from, to),
          loadTuitionFigures(ids, from, to, today),
          loadFeatureFigures(ids, from, to),
          // Each school's at-risk report (its own thresholds, 60s cache there).
          mapLimit(ids, 4, (id) =>
            schoolAtRiskCount(id).catch((err) => {
              logger.warn({ err: (err as Error).message, schoolId: id }, "[platform-analytics] at-risk count failed");
              return null;
            }),
          ),
        ]);

        const atRiskById = new Map(ids.map((id, i) => [id, atRisk[i]]));
        const perSchool = selected.map((s) => {
          const c = counts.bySchool.get(s.id) ?? counts.total;
          const f: Figures = { ...c, atRisk: atRiskById.get(s.id) ?? null, tuition: tuition.bySchool.get(s.id) ?? [] };
          return { schoolId: s.id, name: s.name, suspended: s.suspended, ...f, features: features?.bySchool.get(s.id) ?? null };
        });
        const atRiskKnown = atRisk.filter((v): v is number => v !== null);
        const totals: Figures = {
          ...counts.total,
          // A student at risk in two schools counts in each (each school's own report).
          atRisk: atRiskKnown.length ? atRiskKnown.reduce((a, b) => a + b, 0) : null,
          tuition: tuition.total,
        };
        const months: MonthRow[] = monthly.map((m) => ({
          ...m,
          collected: moneyList(tuition.collectedByMonth.get(m.month)),
          billedDue: moneyList(tuition.billedDueByMonth.get(m.month)),
        }));
        return {
          generatedAt: new Date().toISOString(),
          from,
          to,
          today,
          school,
          schools,
          totals: { ...totals, features: features?.total ?? null },
          perSchool,
          monthly: months,
          atRiskComplete: atRiskKnown.length === atRisk.length,
          ledger: tuition.ledger,
        };
      });
      if (payload === null) {
        res.status(404).json({ error: "School not found" });
        return;
      }
      res.json(payload);
    } catch (err) {
      if (err instanceof AnalyticsSetupMissing) {
        res.status(503).json({ error: err.message, code: "setup_missing" });
        return;
      }
      logger.error({ err: (err as Error)?.message ?? String(err) }, "[platform-analytics] failed");
      res.status(500).json({ error: "Could not load the analytics. Please try again." });
    }
  },
);

export default router;
