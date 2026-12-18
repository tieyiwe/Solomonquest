import { Router, type IRouter, type Response } from "express";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { supabaseAdmin } from "../lib/supabase";
import { logger } from "../lib/logger";
import { requireSuperAdmin } from "../lib/platformPermissions";
import {
  PREVIEW_ITEMS,
  findOrphanFiles,
  parseGraceDays,
  removeFiles,
  totalsOf,
} from "../lib/storageOrphans";

const router: IRouter = Router();

// One cleanup at a time per instance: a second click while a delete runs
// would only list the same files again.
let running = false;

/**
 * POST /api/super-admin/storage/orphans  (super admin only)
 *
 *   { "dryRun": true, "graceDays"?: 7 }
 *       Preview: the unused files (first 200) and totals per bucket.
 *   { "dryRun": false, "confirm": "DELETE", "graceDays"?: 7 }
 *       Lists them again (fresh) and deletes them through the Storage API.
 *       Recorded in the platform audit log.
 *
 * "Unused" is decided by public.find_orphan_storage() (storage-cleanup.sql):
 * files in school-assets, course-resources, submission-files and
 * chat-attachments that no database row refers to and that were not
 * created or replaced within graceDays (at least 1).
 */
router.post(
  "/super-admin/storage/orphans",
  requireAuth,
  // Permanent file deletes: never grantable to platform supervisors.
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    const body = (req.body ?? {}) as { dryRun?: unknown; confirm?: unknown; graceDays?: unknown };
    const graceDays = parseGraceDays(body.graceDays);
    if (graceDays === null) {
      res.status(400).json({ error: "graceDays must be a whole number of days from 1 to 3650" });
      return;
    }
    // Anything but an explicit false is a preview.
    const dryRun = body.dryRun !== false;
    if (!dryRun && body.confirm !== "DELETE") {
      res.status(400).json({ error: 'To delete, send "confirm": "DELETE". Nothing was deleted.' });
      return;
    }
    if (running) {
      res.status(409).json({ error: "A storage cleanup is already running. Try again in a minute." });
      return;
    }
    running = true;
    try {
      const found = await findOrphanFiles(graceDays);
      if (!found.ok) {
        res.status(found.status).json({ error: found.error });
        return;
      }
      const totals = totalsOf(found.files);
      const preview = {
        graceDays,
        ...totals,
        items: found.files.slice(0, PREVIEW_ITEMS),
        truncated: found.files.length > PREVIEW_ITEMS,
      };
      if (dryRun) {
        res.json({ dryRun: true, ...preview });
        return;
      }

      const result = await removeFiles(found.files);
      try {
        await supabaseAdmin.from("platform_audit_log").insert({
          actor_id: req.userId ?? null,
          action: "storage_orphans_deleted",
          target_type: "storage",
          target_name: "Unused uploaded files",
          details: {
            grace_days: graceDays,
            listed: totals.count,
            listed_bytes: totals.bytes,
            removed: result.removed,
            removed_bytes: result.removedBytes,
            by_bucket: totals.byBucket,
            failed: result.failed,
          },
          ip_address: req.ip ?? null,
        });
      } catch (err) {
        logger.warn({ err }, "[storage-cleanup] audit log write failed");
      }
      logger.info(
        { listed: totals.count, removed: result.removed, bytes: result.removedBytes, failed: result.failed.length },
        "[storage-cleanup] unused files deleted",
      );
      res.json({
        dryRun: false,
        ...preview,
        removed: result.removed,
        removedBytes: result.removedBytes,
        failed: result.failed,
      });
    } catch (err) {
      logger.error({ err }, "[storage-cleanup] failed");
      res.status(500).json({ error: "Storage cleanup failed." });
    } finally {
      running = false;
    }
  },
);

export default router;
