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
 *   POST /super-admin/view/end           Exit, sent from the viewing tab (X-View-Session header)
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

router.post("/super-admin/view/end", requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  // requireAuth already refused an expired, ended or someone else's session.
  // Only a viewing tab may end its own session (nothing to end otherwise).
  if (!req.viewSession) {
    res.status(403).json({ error: "You aren't viewing a school.", code: "not_viewing" });
    return;
  }
  await endViewSession(req.viewSession, req.ip);
  res.json({ ended: true });
});

export default router;
