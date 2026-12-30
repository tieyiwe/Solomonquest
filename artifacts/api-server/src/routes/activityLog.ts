import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { auditSchoolOf, insertAuditRow, missingAuditSchoolColumn } from "../lib/auditLog";
import { schoolRolesOf } from "../lib/tenant";
import { viewNames } from "../lib/viewAs";

const router: IRouter = Router();

// POST /activity-log — log a user action
router.post("/activity-log", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const { action } = req.body as { action?: string };

  // This feeds the admin-facing audit log, so clients may only record their
  // own session events; every other entry is written server-side by the
  // route that performed the action. Target/metadata fields are ignored so
  // a client can't attach fabricated details to its entry.
  if (action !== "login" && action !== "logout") {
    res.status(400).json({ error: "action must be 'login' or 'logout'" });
    return;
  }

  // "View as" signs the viewer in as this person: that is no sign-in of theirs
  // (it counted as one in the school's log and "last sign-in" figures).
  if (req.viewAs) {
    res.sendStatus(201);
    return;
  }

  try {
    // The school the person signs in to (audit-log-school.sql): a school's
    // log and its "last sign-in" figures count its own sign-ins only.
    const error = await insertAuditRow({
      action,
      target_type: null,
      target_id: null,
      target_name: null,
      performed_by: req.userId,
      metadata: null,
      school_id: await auditSchoolOf(req.userId),
    });

    if (error) {
      req.log?.error?.({ err: error.message }, "activity log write failed");
      res.status(500).json({ error: "Could not record the activity." });
      return;
    }

    res.sendStatus(201);
  } catch (err: any) {
    res.status(500).json({ error: err.message ?? "Internal server error" });
  }
});

/**
 * The two people behind the entries written during a help session. A route
 * that logs on its own names the account it ran in (metadata.help_session,
 * lib/auditLog.ts); help_change names the helper (metadata.session_id). The
 * names are the session's own: they outlive the accounts.
 */
async function helpersOf(rows: Record<string, unknown>[]): Promise<Map<string, { helper: string; account: string }>> {
  const of = new Map<string, string>();
  for (const e of rows) {
    const m = e.metadata as { help_session?: unknown; session_id?: unknown } | null;
    const id = m?.help_session ?? (e.action === "help_change" ? m?.session_id : null);
    if (typeof id === "string") of.set(e.id as string, id);
  }
  const out = new Map<string, { helper: string; account: string }>();
  if (!of.size) return out;
  const { data } = await supabaseAdmin.from("help_sessions").select("id, helper_name, helped_name").in("id", [...new Set(of.values())]);
  const names = new Map((data ?? []).map((s) => [s.id as string, { helper: s.helper_name as string, account: s.helped_name as string }]));
  for (const [entry, id] of of) if (names.has(id)) out.set(entry, names.get(id)!);
  return out;
}

// GET /activity-log — fetch activity log for school admins
router.get("/activity-log", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const role = req.userRole;
  if (role !== "admin" && role !== "super_admin") {
    res.status(403).json({ error: "Not authorized" });
    return;
  }

  // A non-numeric / negative limit or offset (NaN through Math.min) produced
  // an invalid .range() and a 500; clamp both to sane bounds.
  const parsedLimit = parseInt((req.query.limit as string) || "100", 10);
  const parsedOffset = parseInt((req.query.offset as string) || "0", 10);
  const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 500) : 100;
  const offset = Number.isFinite(parsedOffset) ? Math.max(parsedOffset, 0) : 0;
  const actionFilter = req.query.action as string | undefined;
  const performedByFilter = req.query.performedBy as string | undefined;
  const fromDate = req.query.from as string | undefined;
  const toDate = req.query.to as string | undefined;

  // What happened in THIS school (audit-log-school.sql: each row carries the
  // school it happened in). It used to be "rows by people whose profile
  // points here right now", so the actions of an admin of another school
  // showed up here while they worked here, and this school's own rows
  // vanished while its admin worked elsewhere.
  if (!req.schoolId) {
    res.json({ entries: [], total: 0 });
    return;
  }

  let query = supabaseAdmin
    .from("platform_audit_log")
    .select("*, profiles:performed_by(first_name, last_name, email)", { count: "exact" })
    .eq("school_id", req.schoolId)
    .order("created_at", { ascending: false })
    .order("id")
    .range(offset, offset + limit - 1);

  // Who helped whom is the school's and the super admin's to read (as GET /help/log).
  if (req.viewSession && req.viewSession.realRole !== "super_admin") query = query.not("action", "like", "help\\_%");
  if (actionFilter) query = query.eq("action", actionFilter);
  if (performedByFilter) query = query.eq("performed_by", performedByFilter);
  if (fromDate) query = query.gte("created_at", fromDate);
  if (toDate) query = query.lte("created_at", toDate);

  const { data, error, count } = await query;

  if (error) {
    if (missingAuditSchoolColumn(error)) {
      res.status(503).json({ error: "The activity log needs a database update (run audit-log-school.sql)." });
      return;
    }
    req.log?.error?.({ err: error.message }, "activity log read failed");
    res.status(500).json({ error: "Could not load the activity log." });
    return;
  }

  // Each performer's role in THIS school (not the one they have wherever they work now).
  const performerIds = Array.from(new Set((data ?? []).map((e) => e.performed_by as string | null).filter((x): x is string => !!x)));
  const rolesHere = await schoolRolesOf(performerIds, req.schoolId).catch(() => new Map<string, string>());

  const helps = await helpersOf(data ?? []);
  // Written during "View as": the person at the keyboard, and whose account.
  const viewId = (e: Record<string, unknown>) => (e.metadata as { view_as?: unknown } | null)?.view_as;
  const views = await viewNames((data ?? []).map(viewId).filter((x): x is string => typeof x === "string"));

  res.json({
    entries: (data ?? []).map((e: Record<string, unknown>) => {
      const profile = e.profiles as Record<string, unknown> | null;
      return {
        id: e.id,
        action: e.action,
        targetType: e.target_type,
        targetId: e.target_id,
        targetName: e.target_name,
        metadata: e.metadata,
        performedBy: e.performed_by,
        performerName: profile
          ? `${profile.first_name ?? ""} ${profile.last_name ?? ""}`.trim() || (profile.email as string)
          : "Unknown",
        // Not a member: someone from the platform who came through School assist.
        // The role they did it in; for older rows, the highest one they have here.
        performerRole: ((e.metadata as { as_role?: string } | null)?.as_role) ?? rolesHere.get(e.performed_by as string) ??
          (String(e.action).startsWith("school_assist_") || (e.metadata as { school_assist?: unknown } | null)?.school_assist ? "super_admin" : ""),
        // Made in a help session: who really did it, and in whose account.
        help: helps.get(e.id as string) ?? null,
        // The same for "View as" and Test Mode.
        viewAs: views.get(viewId(e) as string) ?? null,
        createdAt: e.created_at,
      };
    }),
    total: count ?? 0,
  });
});

// GET /activity-log/actions — distinct action types seen for this school,
// for populating the filter dropdown without hardcoding a list client-side.
router.get("/activity-log/actions", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const role = req.userRole;
  if (role !== "admin" && role !== "super_admin") {
    res.status(403).json({ error: "Not authorized" });
    return;
  }

  if (!req.schoolId) {
    res.json([]);
    return;
  }

  const { data, error } = await supabaseAdmin
    .from("platform_audit_log")
    .select("action")
    .eq("school_id", req.schoolId)
    .order("created_at", { ascending: false })
    .limit(2000);

  if (error) {
    if (missingAuditSchoolColumn(error)) {
      res.status(503).json({ error: "The activity log needs a database update (run audit-log-school.sql)." });
      return;
    }
    req.log?.error?.({ err: error.message }, "activity log actions read failed");
    res.status(500).json({ error: "Could not load the activity log." });
    return;
  }

  const actions = Array.from(new Set((data ?? []).map((r) => r.action as string))).sort();
  res.json(actions);
});

export default router;
