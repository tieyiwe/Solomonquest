import { Router, type IRouter } from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import { runScheduledJobs } from "../lib/scheduledJobs";
import { logger } from "../lib/logger";

const router: IRouter = Router();

/** Constant-time comparison (hashing first makes the lengths equal). */
function secretMatches(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * POST /internal/run-scheduled — runs the reminder and digest dispatchers
 * (and the daily retention cleanup when due) once and returns the counts.
 * Called by the scheduled-jobs GitHub Action so scheduled work still goes
 * out while the autoscale deployment is asleep.
 *
 * Auth: header `X-Cron-Secret: <CRON_SECRET>`. When CRON_SECRET is not set
 * the route doesn't exist (404), so it can't be probed or abused.
 */
router.post("/internal/run-scheduled", async (req, res) => {
  const expected = process.env.CRON_SECRET;
  if (!expected) return res.status(404).json({ error: "Not found" });
  const given = req.get("x-cron-secret") ?? "";
  if (!given || !secretMatches(given, expected)) return res.status(401).json({ error: "Unauthorized" });
  try {
    const result = await runScheduledJobs();
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    logger.error({ err }, "[scheduled] run-scheduled failed");
    return res.status(500).json({ ok: false, error: "Scheduled run failed" });
  }
});

export default router;
