import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { peopleExported } from "../lib/peopleWatch";
import { requireAuth, requireAuthAnySchool, type AuthenticatedRequest } from "../middlewares/auth";
import { logger } from "../lib/logger";
import { requireSuperAdmin } from "../lib/platformPermissions";
import { owedBySchool } from "../lib/moneyOwed";
import { callerHasSchoolRole } from "../lib/tenant";
import { viewedBy } from "../lib/viewAs";
import { BOOK_SECTIONS, booksCsv, isBookSection, keptBooks, liveBooks, SCHOOL_RECORDS_YEARS, schoolRecordsOver, type BookSection } from "../lib/schoolRecords";

/**
 * The books of schools (lib/schoolRecords.ts): what a deleted school's former
 * owner keeps, and the download offered before a school is deleted.
 */
const router: IRouter = Router();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLS = "id, school_id, school_name, owner_id, owner_name, counts, totals, deleted_at";
const notThere = (e: { code?: string } | null) => !!e && ["42P01", "PGRST205"].includes(e.code ?? "");

interface RecordRow { id: string; school_id: string; school_name: string; owner_id: string | null; owner_name: string | null; counts: Record<string, number>; totals: unknown[]; deleted_at: string }

function show(r: RecordRow) {
  const until = new Date(r.deleted_at);
  until.setUTCFullYear(until.getUTCFullYear() + SCHOOL_RECORDS_YEARS);
  return { id: r.id, schoolName: r.school_name, ownerName: r.owner_name, deletedAt: r.deleted_at, keptUntil: until.toISOString(), counts: r.counts, totals: r.totals };
}

const failed = (res: Response, err: unknown, what: string) => {
  logger.error({ err: (err as Error)?.message }, what);
  res.status(500).json({ error: "Could not load these records. Try again in a moment." });
};

/**
 * Only the owner's own sign-in, or a super admin's: these are another school's
 * books to an admin who is viewing the owner's account, and to a helper.
 */
async function notTheirOwn(req: AuthenticatedRequest): Promise<boolean> {
  if (req.helpSession || req.viewSession || req.assistSession) return true;
  return (await viewedBy(req)) === "admin";
}

/** The record this caller may open, or null after answering. */
async function mayOpen(req: AuthenticatedRequest, res: Response): Promise<RecordRow | null> {
  const id = String(req.params.id ?? "");
  if (UUID_RE.test(id) && !(await notTheirOwn(req))) {
    const { data, error } = await supabaseAdmin.from("school_money_records").select(COLS).eq("id", id).gte("deleted_at", schoolRecordsOver()).maybeSingle();
    if (error && !notThere(error)) throw new Error(error.message);
    const r = data as RecordRow | null;
    if (r && (req.userRole === "super_admin" || (!!r.owner_id && r.owner_id === req.userId))) return r;
  }
  // The same answer for "no such records" and "not yours".
  res.status(404).json({ error: "Records not found" });
  return null;
}

function sectionOf(req: AuthenticatedRequest, res: Response): BookSection | null {
  if (isBookSection(req.query.section)) return req.query.section;
  res.status(400).json({ error: "Choose which records." });
  return null;
}

function sendCsv(res: Response, section: BookSection, rows: Record<string, unknown>[]): void {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="school-${section}-${new Date().toISOString().slice(0, 10)}.csv"`);
  peopleExported(res, section === "expenses" ? [] : rows.map((r) => r.name));
  res.send(booksCsv(section, rows));
}

// The deleted schools this person owned. Works without a school, too.
router.get("/me/school-records", requireAuthAnySchool, async (req: AuthenticatedRequest, res): Promise<void> => {
  try {
    if (await notTheirOwn(req)) {
      res.json([]);
      return;
    }
    const { data, error } = await supabaseAdmin.from("school_money_records").select(COLS).eq("owner_id", req.userId ?? "").gte("deleted_at", schoolRecordsOver()).order("deleted_at", { ascending: false }).limit(200);
    if (error && !notThere(error)) throw new Error(error.message);
    res.json(((data ?? []) as RecordRow[]).map(show));
  } catch (err) {
    failed(res, err, "listing one's own school records failed");
  }
});

router.get("/super-admin/school-records", requireAuth, requireSuperAdmin, async (_req: AuthenticatedRequest, res): Promise<void> => {
  try {
    const { data, error } = await supabaseAdmin.from("school_money_records").select(COLS).gte("deleted_at", schoolRecordsOver()).order("deleted_at", { ascending: false }).limit(500);
    if (error && !notThere(error)) throw new Error(error.message);
    res.json(((data ?? []) as RecordRow[]).map(show));
  } catch (err) {
    failed(res, err, "listing school records failed");
  }
});

router.get("/school-records/:id", requireAuthAnySchool, async (req: AuthenticatedRequest, res): Promise<void> => {
  try {
    const r = await mayOpen(req, res);
    if (!r) return;
    const section = isBookSection(req.query.section) ? req.query.section : BOOK_SECTIONS.find((s) => r.counts[s]) ?? "payments";
    const rows = await keptBooks(r.id, section);
    // On the page the first ones; the download has them all.
    res.json({ ...show(r), section, rows: rows.slice(0, 200), total: rows.length });
  } catch (err) {
    failed(res, err, "opening school records failed");
  }
});

router.get("/school-records/:id/export", requireAuthAnySchool, async (req: AuthenticatedRequest, res): Promise<void> => {
  try {
    const r = await mayOpen(req, res);
    if (!r) return;
    const section = sectionOf(req, res);
    if (!section) return;
    sendCsv(res, section, await keptBooks(r.id, section));
  } catch (err) {
    failed(res, err, "downloading school records failed");
  }
});

// Before a school is deleted: what stands in the way, and what there is to download.
router.get("/schools/:id/deletion-check", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = String(req.params.id ?? "");
  if (!UUID_RE.test(id) || !callerHasSchoolRole(req, id, ["admin"])) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  try {
    const [owed, ...parts] = await Promise.all([owedBySchool(id, true), ...BOOK_SECTIONS.map((s) => liveBooks(id, s))]);
    res.json({ owed, sections: BOOK_SECTIONS.filter((_, i) => (parts[i]?.length ?? 0) > 0), keptYears: parts[0] === null ? null : SCHOOL_RECORDS_YEARS });
  } catch (err) {
    failed(res, err, "checking a school before its deletion failed");
  }
});

router.get("/schools/:id/books/export", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = String(req.params.id ?? "");
  if (!UUID_RE.test(id) || !callerHasSchoolRole(req, id, ["admin"])) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const section = sectionOf(req, res);
  if (!section) return;
  try {
    const rows = await liveBooks(id, section);
    if (!rows) {
      res.status(503).json({ code: "setup_missing", error: "Run school-money-records.sql in the Supabase SQL editor first." });
      return;
    }
    sendCsv(res, section, rows);
  } catch (err) {
    failed(res, err, "downloading a school's books failed");
  }
});

export default router;
