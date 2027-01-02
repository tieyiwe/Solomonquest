import { Router, type IRouter } from "express";
import { controls } from "../lib/platformControls";
import { maintenanceOn } from "../lib/maintenance";

const router: IRouter = Router();

/**
 * GET /platform/status — the settings the pages need, also before anyone is
 * signed in (web: lib/platformStatus.ts). Nothing here is private, and none
 * of it is the guard: the routes and Supabase are.
 */
router.get("/platform/status", async (_req, res): Promise<void> => {
  const c = await controls();
  res.json({
    maintenance: await maintenanceOn(),
    registrationOpen: c.allowSchoolRegistration,
    passwordMinLength: c.passwordMinLength,
    maxUploadMb: c.maxUploadSizeMb,
    supportEmail: c.supportEmail || null,
  });
});

export default router;
