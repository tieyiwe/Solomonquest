import type { NextFunction, Request, Response } from "express";
import { outsideRequest } from "./dbFailures";
import { controlsNow } from "./platformControls";
import { getCachedProfile } from "./profileCache";
import { supabaseAdmin } from "./supabase";
import { verifyAccessToken } from "./verifyToken";
import { viewedBy } from "./viewAs";

/**
 * MAINTENANCE MODE (Platform Settings, super admins only)
 * =======================================================
 * While it is on, every API request is answered 503 "maintenance" and the web
 * app covers its page with a notice (components/MaintenanceScreen.tsx) that
 * goes away by itself, with everything typed still there. What goes on:
 *
 *  - super admins, wherever they work (also through View as): someone must be
 *    able to look around, and to switch it off. Signing in is Supabase's;
 *  - Stripe's webhook (mounted before this), the scheduled work, health checks;
 *  - GET /auth/me: who is signed in stays signed in;
 *  - a quiz already being taken: its time runs on, so its answers are saved
 *    and handed in as usual. No new attempt starts;
 *  - a forgotten password: a super admin may need theirs to end it;
 *  - the e-mail after a sign-up (signing up is Supabase's, and works on).
 */
const ALWAYS = /^\/(?:$|healthz\/?$|internal\/|platform\/status\/?$|auth\/(?:forgot-password|reset-link|sign-up-notice)\/?$)/i;
const QUIZ = /^\/quizzes\/([^/]+)(\/attempts(?:\/([^/]+)(\/answers)?)?)?\/?$/i;

export async function maintenanceOn(): Promise<{ message: string; since: string | null } | null> {
  const { controls, maintenanceSince } = await controlsNow();
  return controls.maintenanceMode.mode ? { message: controls.maintenanceMode.message, since: maintenanceSince } : null;
}

async function isSuperAdmin(userId: string): Promise<boolean> {
  const cached = getCachedProfile(userId);
  if (cached) return cached.role === "super_admin";
  const { data } = await outsideRequest(async () => await supabaseAdmin.from("profiles").select("role").eq("id", userId).maybeSingle());
  return data?.role === "super_admin";
}

/** The person's own quiz in progress; or the attempt they are handing in (again: its answer may have been lost). */
async function inOwnQuiz(req: Request, userId: string): Promise<boolean> {
  const m = QUIZ.exec(req.path);
  if (!m) return false;
  const [, quizId, attempts, attemptId, answers] = m;
  const fits = attemptId ? (answers ? req.method === "PATCH" : req.method === "PUT") : attempts ? req.method === "GET" || req.method === "POST" : req.method === "GET";
  if (!fits) return false;
  const { data } = await outsideRequest(async () => {
    let q = supabaseAdmin.from("quiz_attempts").select("id").eq("quiz_id", quizId).eq("student_id", userId);
    q = attemptId ? q.eq("id", attemptId) : q.eq("status", "in_progress");
    return await q.limit(1);
  });
  return (data ?? []).length > 0;
}

async function mayPass(req: Request): Promise<boolean> {
  const h = req.headers.authorization;
  if (!h?.startsWith("Bearer ")) return false;
  const who = await verifyAccessToken(h.slice(7));
  if (!who) return false;
  if (req.method === "GET" && /^\/auth\/me\/?$/i.test(req.path)) return true;
  if (await isSuperAdmin(who.id)) return true;
  if (await inOwnQuiz(req, who.id)) return true;
  return (await outsideRequest(() => viewedBy(req))) === "super_admin";
}

export async function maintenanceGate(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (ALWAYS.test(req.path)) return next();
  const on = await maintenanceOn();
  if (!on || (await mayPass(req).catch(() => false))) return next();
  res.locals.expected5xx = true; // not a fault: the Health page doesn't count it
  res.setHeader("Retry-After", "60");
  res.status(503).json({ code: "maintenance", error: "SolomonQuest is closed for maintenance. Please come back in a little while.", message: on.message, since: on.since });
}
