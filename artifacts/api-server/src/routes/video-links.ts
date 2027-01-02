import { Router, type IRouter } from "express";
import rateLimit from "express-rate-limit";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { logger } from "../lib/logger";

const router: IRouter = Router();

/**
 * GET /video-links/youtube-check?id=<11-character video id>
 *
 * Lets the teacher's video field warn "This video is Private — set it to
 * Unlisted" before students hit a dead player. It asks YouTube's public
 * oEmbed endpoint, which answers 200 for public and unlisted videos and
 * 401/403/404 for private, embed-blocked or deleted ones.
 *
 * Safe by construction: the only outbound address is the fixed
 * https://www.youtube.com/oembed, with a URL built here from a validated
 * video id (never the teacher's text), redirects refused, a short timeout,
 * and a size cap on what is read. Teachers and admins only, rate limited.
 * Advisory: any failure answers { status: "unknown" } and never blocks saving.
 */

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const CHECK_TIMEOUT_MS = 4000;
const MAX_BODY_BYTES = 64 * 1024;
const STAFF_ROLES = new Set(["teacher", "admin", "super_admin"]);

const checkLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: (req) => `video-check:${(req as AuthenticatedRequest).userId ?? req.ip}`,
  message: { error: "Too many link checks. Please wait a minute and try again." },
  standardHeaders: true,
  legacyHeaders: false,
});

type CheckStatus = "ok" | "private" | "not_found" | "unknown";

// A short in-memory cache: teachers often paste the same link twice.
const cache = new Map<string, { at: number; status: CheckStatus; title: string | null }>();
const CACHE_MS = 10 * 60 * 1000;
const CACHE_MAX = 500;

export async function checkYouTubeVideo(id: string, fetchImpl: typeof fetch = fetch): Promise<{ status: CheckStatus; title: string | null }> {
  const videoUrl = `https://www.youtube.com/watch?v=${id}`;
  const endpoint = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(videoUrl)}`;
  try {
    const res = await fetchImpl(endpoint, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      headers: { Accept: "application/json" },
    });
    if (res.status === 401 || res.status === 403) return { status: "private", title: null };
    if (res.status === 404 || res.status === 400) return { status: "not_found", title: null };
    if (!res.ok) return { status: "unknown", title: null };
    const text = (await res.text()).slice(0, MAX_BODY_BYTES);
    let title: string | null = null;
    try {
      const t = (JSON.parse(text) as { title?: unknown }).title;
      if (typeof t === "string") title = t.slice(0, 200);
    } catch {
      /* a 200 without JSON still means the video is viewable */
    }
    return { status: "ok", title };
  } catch (err) {
    logger.debug({ err }, "youtube link check failed");
    return { status: "unknown", title: null };
  }
}

router.get("/video-links/youtube-check", requireAuth, checkLimiter, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!req.userRole || !STAFF_ROLES.has(req.userRole)) {
    res.status(403).json({ error: "Only teachers and admins can check video links" });
    return;
  }
  const id = typeof req.query.id === "string" ? req.query.id : "";
  if (!YT_ID.test(id)) {
    res.status(400).json({ error: "id must be an 11-character YouTube video id" });
    return;
  }
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    res.json({ status: hit.status, title: hit.title });
    return;
  }
  const result = await checkYouTubeVideo(id);
  if (result.status !== "unknown") {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(id, { at: Date.now(), ...result });
  }
  res.json(result);
});

export default router;
