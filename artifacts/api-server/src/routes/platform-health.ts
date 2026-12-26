import { Router, type IRouter } from "express";
import { healthReport } from "../lib/platformHealth";
import { requireSuperAdmin } from "../lib/platformPermissions";
import { requireAuth } from "../middlewares/auth";

const router: IRouter = Router();

/** GET /super-admin/health — what works, what is late and what is missing (lib/platformHealth.ts). Changes nothing. */
router.get("/super-admin/health", requireAuth, requireSuperAdmin, async (_req, res): Promise<void> => {
  res.json(await healthReport());
});

export default router;
