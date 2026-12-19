import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";

const router: IRouter = Router();

// Primary health check (Replit checks /api)
router.get("/", (_req, res) => {
  res.json({ status: "ok" });
});

// The commit and time of the build that is running (stamped by build.mjs),
// so anyone can check a deploy picked up the latest code.
const BUILD = {
  commit: process.env.SQ_BUILD_COMMIT || "dev",
  builtAt: process.env.SQ_BUILT_AT || null,
};

router.get("/healthz", (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json({ ...data, version: BUILD });
});

export default router;
