import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { schoolRolesOf } from "../lib/tenant";
import { ONLINE_WINDOW_MS } from "../lib/userActivity";
import { cleanPath, describeChange, recordPresence, targetKind } from "../lib/schoolChangeLog";
import type { ViewSession } from "../lib/viewSession";
import { viewNames } from "../lib/viewAs";
import { logger } from "../lib/logger";

/**
 * School assist's live panel (school-live-view.sql). Both answer only inside
 * a School assist session, about that session's school:
 *
 *   GET /assist/live?page=/dashboard/admin/users&since=<id>
 *       who else is working in the school now (its admins and staff, other
 *       super admins assisting it), on which page; how many changes others
 *       made after change <id>
 *   GET /assist/changes?before=<id>&userId=&failed=1
 *       the changes made, newest first, 50 at a time
 *
 * And for the school's own admins:
 *   GET /admin/assist-notice   "Assistance completed" on their dashboard: the
 *       last School assist that ended in the past 3 days, or null
 */
const router: IRouter = Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_SIZE = 50;
/** An assisting tab asks every 20 seconds while it is in front. */
const ASSIST_WINDOW_MS = 90_000;
/** Someone who did nothing for this long is shown as away. */
const AWAY_MS = 3 * 60_000;

type DbError = { code?: string; message?: string } | null;
const isMissing = (e: DbError) => !!e && (e.code === "42P01" || e.code === "PGRST205");

interface ProfileRow { id: string; first_name: string | null; last_name: string | null; email: string | null; avatar_url: string | null; role?: string | null; online_at?: string | null }
const nameOf = (p: ProfileRow | undefined): string => [p?.first_name, p?.last_name].filter(Boolean).join(" ") || p?.email || "";

function assistOnly(req: AuthenticatedRequest, res: Response): ViewSession | null {
  if (req.assistSession) return req.assistSession;
  res.status(403).json({ error: "Only available while assisting a school.", code: "not_assisting" });
  return null;
}
const idParam = (v: unknown): number | null => (typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : null);

router.get("/assist/live", requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const s = assistOnly(req, res);
  if (!s) return;
  try {
    const now = Date.now();
    await recordPresence(s.userId, s.schoolId, "assist", req.query.page);
    const [people, presence, school, newest] = await Promise.all([
      supabaseAdmin
        .from("profiles")
        .select("id, first_name, last_name, email, avatar_url, online_at")
        .eq("school_id", s.schoolId)
        .in("role", ["admin", "staff"])
        .gte("online_at", new Date(now - ONLINE_WINDOW_MS).toISOString())
        .order("online_at", { ascending: false })
        .limit(50),
      supabaseAdmin
        .from("school_presence")
        .select("user_id, via, page, seen_at")
        .eq("school_id", s.schoolId)
        .gte("seen_at", new Date(now - ONLINE_WINDOW_MS).toISOString())
        .order("seen_at", { ascending: false })
        .limit(200),
      supabaseAdmin.from("schools").select("owner_id").eq("id", s.schoolId).maybeSingle(),
      supabaseAdmin.from("school_change_log").select("id").eq("school_id", s.schoolId).order("id", { ascending: false }).limit(1),
    ]);
    if (people.error) throw people.error;
    if (presence.error && !isMissing(presence.error)) throw presence.error;
    if (newest.error && !isMissing(newest.error)) throw newest.error;

    const rows = ((people.data ?? []) as ProfileRow[]).filter((p) => p.id !== s.userId);
    const roles = await schoolRolesOf(rows.map((p) => p.id), s.schoolId);
    const pages = new Map(((presence.data ?? []) as { user_id: string; via: string; page: string | null; seen_at: string }[]).map((p) => [p.user_id, p]));
    const ownerId = (school.data as { owner_id?: string | null } | null)?.owner_id ?? null;
    const at = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);
    const online = rows
      .filter((p) => roles.has(p.id))
      .map((p) => {
        const here = pages.get(p.id);
        const mine = here?.via === "school" ? here : undefined;
        const seen = Math.max(at(p.online_at), at(mine?.seen_at));
        return {
          id: p.id,
          name: nameOf(p),
          avatarUrl: p.avatar_url,
          role: p.id === ownerId ? "owner" : (roles.get(p.id) as string),
          page: mine?.page ?? null,
          seenAt: new Date(seen).toISOString(),
          away: now - seen > AWAY_MS,
        };
      });

    // Other super admins helping the same school right now.
    const helpers = [...pages.values()].filter((p) => p.via === "assist" && p.user_id !== s.userId && now - at(p.seen_at) <= ASSIST_WINDOW_MS);
    if (helpers.length) {
      const { data, error } = await supabaseAdmin
        .from("profiles")
        .select("id, first_name, last_name, email, avatar_url")
        .in("id", helpers.map((h) => h.user_id))
        .eq("role", "super_admin");
      if (error) throw error;
      for (const p of (data ?? []) as ProfileRow[]) {
        const h = pages.get(p.id)!;
        online.push({ id: p.id, name: nameOf(p), avatarUrl: p.avatar_url, role: "super_admin", page: h.page, seenAt: h.seen_at, away: false });
      }
    }

    const newestId = Number((newest.data as { id: number }[] | null)?.[0]?.id ?? 0);
    const since = idParam(req.query.since);
    let newChanges = 0;
    if (since !== null && newestId > since) {
      const { count } = await supabaseAdmin
        .from("school_change_log")
        .select("id", { count: "exact", head: true })
        .eq("school_id", s.schoolId)
        .gt("id", since)
        .or(`user_id.is.null,user_id.neq.${s.userId}`);
      newChanges = count ?? 0;
    }
    res.json({ online, newestId, newChanges, ready: !newest.error });
  } catch (err) {
    logger.error({ err: (err as { message?: string })?.message ?? String(err) }, "[assist] live view failed");
    res.status(500).json({ error: "Could not load who is online." });
  }
});

interface ChangeRow {
  id: number; user_id: string | null; role: string | null; via: string; method: string; path: string; status: number;
  target_id: string | null; item_name: string | null; fields: string[] | null; item_count: number | null;
  error: string | null; page: string | null; created_at: string; help_session?: string | null; view_as?: string | null;
}

/** The names of the things the rows point at, only those that belong to this school. */
async function targetNames(rows: ChangeRow[], schoolId: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const byKind = new Map<string, Set<string>>();
  for (const r of rows) {
    const kind = r.target_id ? targetKind(r.path) : null;
    if (kind) byKind.set(kind, (byKind.get(kind) ?? new Set()).add(r.target_id!));
  }
  const ids = (kind: string) => [...(byKind.get(kind) ?? [])];
  const own = async (kind: string, table: string, col: "name" | "title") => {
    if (!ids(kind).length) return;
    const { data } = await supabaseAdmin.from(table).select(`id, ${col}`).eq("school_id", schoolId).in("id", ids(kind));
    for (const d of (data ?? []) as unknown as Record<string, string>[]) if (d[col]) out.set(d.id, d[col]);
  };
  const inCourse = async (kind: string, table: string) => {
    if (!ids(kind).length) return;
    const { data } = await supabaseAdmin.from(table).select("id, title, courses!inner(school_id)").eq("courses.school_id", schoolId).in("id", ids(kind));
    for (const d of (data ?? []) as unknown as Record<string, string>[]) if (d.title) out.set(d.id, d.title);
  };
  const applications = async () => {
    if (!ids("application").length) return;
    const { data } = await supabaseAdmin.from("student_applications").select("id, applicant_first_name, applicant_last_name, applicant_email").eq("school_id", schoolId).in("id", ids("application"));
    for (const d of (data ?? []) as Record<string, string | null>[]) {
      const n = [d.applicant_first_name, d.applicant_last_name].filter(Boolean).join(" ") || d.applicant_email;
      if (n) out.set(d.id!, n);
    }
  };
  const persons = async () => {
    if (!ids("person").length) return;
    const members = [...(await schoolRolesOf(ids("person"), schoolId)).keys()];
    if (!members.length) return;
    const { data } = await supabaseAdmin.from("profiles").select("id, first_name, last_name, email").in("id", members);
    for (const p of (data ?? []) as ProfileRow[]) if (nameOf(p)) out.set(p.id, nameOf(p));
  };
  await Promise.all([
    own("program", "programs", "name"), own("course", "courses", "title"), own("announcement", "announcements", "title"), own("term", "terms", "name"),
    inCourse("assignment", "assignments"), inCourse("quiz", "quizzes"), applications(), persons(),
  ]);
  // Deleted since: the name it had in an earlier change of it.
  for (const r of rows) if (r.target_id && r.item_name && !out.has(r.target_id) && r.path.split("/").length <= 3) out.set(r.target_id, r.item_name);
  return out;
}

router.get("/assist/changes", requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const s = assistOnly(req, res);
  if (!s) return;
  const userId = typeof req.query.userId === "string" ? req.query.userId : "";
  if (userId && !UUID_RE.test(userId)) {
    res.status(400).json({ error: "Invalid userId" });
    return;
  }
  const before = idParam(req.query.before);
  try {
    let q = supabaseAdmin.from("school_change_log").select("*").eq("school_id", s.schoolId).order("id", { ascending: false }).limit(PAGE_SIZE + 1);
    if (before !== null) q = q.lt("id", before);
    if (userId) q = q.eq("user_id", userId);
    if (req.query.failed === "1") q = q.gte("status", 400);
    const { data, error } = await q;
    if (error) {
      if (isMissing(error)) {
        res.status(503).json({ error: "Recent changes need school-live-view.sql to be run in the Supabase SQL editor.", code: "setup_missing" });
        return;
      }
      throw error;
    }
    const all = (data ?? []) as ChangeRow[];
    const rows = all.slice(0, PAGE_SIZE);
    const who = [...new Set(rows.map((r) => r.user_id).filter((x): x is string => !!x))];
    const inHelp = [...new Set(rows.map((r) => r.help_session).filter((x): x is string => !!x))];
    const { data: helps } = inHelp.length ? await supabaseAdmin.from("help_sessions").select("id, helper_name").in("id", inHelp) : { data: [] };
    const helperOf = new Map((helps ?? []).map((h) => [h.id as string, h.helper_name as string]));
    const views = await viewNames(rows.map((r) => r.view_as).filter((x): x is string => !!x));
    const [names, profiles] = await Promise.all([
      targetNames(rows, s.schoolId),
      who.length ? supabaseAdmin.from("profiles").select("id, first_name, last_name, email, avatar_url").in("id", who) : Promise.resolve({ data: [], error: null }),
    ]);
    if (profiles.error) throw profiles.error;
    const by = new Map(((profiles.data ?? []) as ProfileRow[]).map((p) => [p.id, p]));
    res.json({
      more: all.length > PAGE_SIZE,
      changes: rows.map((r) => ({
        id: Number(r.id),
        ...describeChange(r.method, r.path),
        by: r.user_id ? { id: r.user_id, name: nameOf(by.get(r.user_id)), avatarUrl: by.get(r.user_id)?.avatar_url ?? null } : null,
        // Made in their account by someone helping them.
        helper: r.help_session ? helperOf.get(r.help_session) ?? "" : null,
        // Made during "View as" them: who was at the keyboard.
        viewer: r.view_as ? views.get(r.view_as)?.helper ?? "" : null,
        role: r.via === "assist" ? "super_admin" : r.role,
        you: r.user_id === s.userId,
        item: r.item_name,
        on: r.target_id ? names.get(r.target_id) ?? null : null,
        count: r.item_count,
        fields: r.fields ?? [],
        ok: r.status < 400,
        error: r.error,
        page: cleanPath(r.page),
        at: r.created_at,
      })),
    });
  } catch (err) {
    logger.error({ err: (err as { message?: string })?.message ?? String(err) }, "[assist] recent changes failed");
    res.status(500).json({ error: "Could not load the recent changes." });
  }
});

const NOTICE_DAYS = 3;

router.get("/admin/assist-notice", requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  // Theirs only: not for someone looking at the school from the console.
  if (req.userRole !== "admin" || !req.schoolId || req.assistSession || req.viewSession) {
    res.status(403).json({ error: "Only for the school's admins." });
    return;
  }
  try {
    const { data, error } = await supabaseAdmin
      .from("platform_view_sessions")
      .select("id, user_id, created_at, ended_at")
      .eq("school_id", req.schoolId)
      .eq("mode", "assist")
      .in("ended_reason", ["exit", "expired"])
      .gte("ended_at", new Date(Date.now() - NOTICE_DAYS * 86_400_000).toISOString())
      .order("ended_at", { ascending: false })
      .limit(1);
    // school-assist.sql not run yet: there was no assistance to speak of.
    if (error && error.code !== "42703" && !isMissing(error)) throw error;
    const s = (data as { id: string; user_id: string; created_at: string; ended_at: string }[] | null)?.[0];
    if (!s) {
      res.json({ notice: null });
      return;
    }
    const { count } = await supabaseAdmin
      .from("school_change_log")
      .select("id", { count: "exact", head: true })
      .eq("school_id", req.schoolId)
      .eq("user_id", s.user_id)
      .eq("via", "assist")
      .lt("status", 400)
      .gte("created_at", s.created_at)
      .lte("created_at", s.ended_at);
    res.json({ notice: { id: s.id, endedAt: s.ended_at, changes: count ?? 0 } });
  } catch (err) {
    logger.error({ err: (err as { message?: string })?.message ?? String(err) }, "[assist] notice failed");
    res.status(500).json({ error: "Could not check for finished assistance." });
  }
});

export default router;
