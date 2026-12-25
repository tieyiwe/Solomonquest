import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { requirePlatformPermission } from "../lib/platformPermissions";
import { logger } from "../lib/logger";
import { createViewSession, endViewSession, isMissingViewTable, logViewAudit, VIEW_PERMISSION } from "../lib/viewSession";

/**
 * "View school (read only)" from the platform console (lib/viewSession.ts).
 *
 *   POST /super-admin/schools/:id/view   start: { token, expiresAt, school } (schools.view_inside; super admin always)
 *   POST /super-admin/view/end           Exit, sent from the viewing or School assist tab (its header)
 *
 *   POST /super-admin/schools/:id/assist  School assist: the same, changes allowed (super admin only; not an archived school)
 *
 * Starting is refused from a viewing tab (app.ts viewOnlyGuard: no view
 * inside a view). The school may be suspended or archived; it is viewed
 * read-only all the same.
 */
const router: IRouter = Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

router.post(
  "/super-admin/schools/:id/view",
  requireAuth,
  requirePlatformPermission(VIEW_PERMISSION),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    const id = String(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
    if (!UUID_RE.test(id)) {
      res.status(404).json({ error: "School not found" });
      return;
    }
    try {
      const { data: school, error } = await supabaseAdmin.from("schools").select("id, name, is_active, deleted_at").eq("id", id).maybeSingle();
      if (error) throw error;
      if (!school) {
        res.status(404).json({ error: "School not found" });
        return;
      }
      const s = school as { id: string; name: string | null; is_active: boolean | null; deleted_at: string | null };
      let session: Awaited<ReturnType<typeof createViewSession>>;
      try {
        session = await createViewSession(req.userId!, s.id);
      } catch (err) {
        if (isMissingViewTable(err as { code?: string; message?: string })) {
          res.status(503).json({ error: "Viewing a school needs platform-view-sessions.sql to be run in the Supabase SQL editor.", code: "setup_missing" });
          return;
        }
        throw err;
      }
      await logViewAudit({
        action: "school_view_started",
        actorId: req.userId!,
        actorRole: req.userRole,
        schoolId: s.id,
        schoolName: s.name ?? null,
        details: { session_id: session.id, expires_at: session.expiresAt, school_suspended: s.is_active === false, school_archived: !!s.deleted_at },
        ip: req.ip,
      });
      res.status(201).json({
        token: session.token,
        sessionId: session.id,
        expiresAt: session.expiresAt,
        school: { id: s.id, name: s.name ?? "", suspended: s.is_active === false, archived: !!s.deleted_at },
      });
    } catch (err) {
      logger.error({ err: (err as { message?: string })?.message ?? String(err) }, "[view] could not start a view session");
      res.status(500).json({ error: "Could not open the school. Please try again." });
    }
  },
);

router.post("/super-admin/schools/:id/assist", requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  // Never a supervisor, whatever they were granted; and not from inside a
  // School assist tab, where the caller is that school's admin.
  if (req.userRole !== "super_admin") {
    res.status(403).json({ error: "Only a super admin can assist a school.", code: "not_super_admin" });
    return;
  }
  const id = String(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (!UUID_RE.test(id)) {
    res.status(404).json({ error: "School not found" });
    return;
  }
  try {
    const { data: school, error } = await supabaseAdmin.from("schools").select("id, name, is_active, deleted_at").eq("id", id).maybeSingle();
    if (error) throw error;
    if (!school) {
      res.status(404).json({ error: "School not found" });
      return;
    }
    const s = school as { id: string; name: string | null; is_active: boolean | null; deleted_at: string | null };
    if (s.deleted_at) {
      res.status(409).json({ error: "This school is in the archive. Restore it before assisting it.", code: "school_archived" });
      return;
    }
    let session: Awaited<ReturnType<typeof createViewSession>>;
    try {
      session = await createViewSession(req.userId!, s.id, "assist");
    } catch (err) {
      if (isMissingViewTable(err as { code?: string; message?: string })) {
        res.status(503).json({ error: "School assist needs school-assist.sql to be run in the Supabase SQL editor.", code: "setup_missing" });
        return;
      }
      throw err;
    }
    await logViewAudit({
      action: "school_assist_started",
      actorId: req.userId!,
      actorRole: req.userRole,
      schoolId: s.id,
      schoolName: s.name ?? null,
      details: { session_id: session.id, expires_at: session.expiresAt, school_suspended: s.is_active === false },
      ip: req.ip,
    });
    res.status(201).json({
      token: session.token,
      sessionId: session.id,
      expiresAt: session.expiresAt,
      school: { id: s.id, name: s.name ?? "", suspended: s.is_active === false, archived: false },
    });
  } catch (err) {
    logger.error({ err: (err as { message?: string })?.message ?? String(err) }, "[assist] could not start");
    res.status(500).json({ error: "Could not open the school. Please try again." });
  }
});

router.post("/super-admin/view/end", requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  // requireAuth already refused an expired, ended or someone else's session.
  // Only a viewing (or School assist) tab may end its own session (nothing to end otherwise).
  const session = req.viewSession ?? req.assistSession;
  if (!session) {
    res.status(403).json({ error: "You aren't viewing a school.", code: "not_viewing" });
    return;
  }
  await endViewSession(session, req.ip);
  res.json({ ended: true });
});

export default router;
