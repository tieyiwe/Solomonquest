import { createHash, randomBytes } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { logPlatformAction } from "./auditLog";

/**
 * "VIEW SCHOOL (READ ONLY)" (platform-view-sessions.sql)
 * =====================================================
 * A super admin, or a platform supervisor granted `schools.view_inside`,
 * opens one school's admin dashboard as that school's admin sees it, without
 * being able to change anything.
 *
 *  - POST /super-admin/schools/:id/view creates a row in
 *    platform_view_sessions and returns a random token (only its SHA-256 is
 *    stored). The browser tab keeps it in sessionStorage and sends it on
 *    every API call as the X-View-Session header, so other tabs, and the
 *    account's normal use, are untouched. Nothing on the profile changes.
 *  - requireAuth (middlewares/auth.ts) accepts the header only for the account
 *    that started the session, only while that account is still platform
 *    staff allowed to view (checked on every request), before it expires
 *    (2 hours) and before it was ended. The request is then scoped to
 *    exactly that school as an admin: req.schoolId = the school, req.userRole
 *    = "admin". A header that doesn't check out is refused (403), never
 *    ignored: the tab must not silently fall back to the account's own,
 *    wider powers.
 *  - viewOnlyGuard (app.ts, before every router) refuses any request carrying
 *    the header that could change something: every method but GET/HEAD/
 *    OPTIONS, and the GET routes in VIEW_REFUSED_GETS (exports that are
 *    audit-logged). GETs whose side effect is incidental (mark as read,
 *    refresh a cached Stripe status) skip it when isViewOnly(req). Only
 *    POST /super-admin/view/end (leaving the view) is let through.
 *  - Start and end are written to platform_audit_log (school_view_started,
 *    school_view_ended with the reason: exit, expired, revoked).
 *
 * So the session can never widen access: the account's own powers are
 * switched off while the header is present (super-admin routes see an
 * "admin"), the school is the one the session names, and nothing is
 * written.
 */

export const VIEW_HEADER = "x-view-session";
export const VIEW_TTL_MS = 2 * 60 * 60 * 1000;
export const VIEW_PERMISSION = "schools.view_inside";
/** The one write a viewing tab may send: leaving the view. */
export const VIEW_END_PATH = "/super-admin/view/end";

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * GET routes refused while viewing: their side effect is the point (an export
 * written to the audit log in the school's name). Paths are relative to /api.
 */
const VIEW_REFUSED_GETS: RegExp[] = [/^\/prior-grades\/export$/];

export interface ViewSession {
  id: string;
  userId: string;
  schoolId: string;
  schoolName: string;
  schoolActive: boolean;
  schoolArchived: boolean;
  createdAt: string;
  expiresAt: string;
  /** The account's own role (super_admin / platform_supervisor). */
  realRole: string;
}

export type ViewFailure = { status: number; code: "view_session_invalid" | "view_session_expired" | "view_not_allowed" | "view_unavailable"; error: string };

/** The raw header value when the request carries one (an empty header counts: it still means "this tab is viewing"). */
export function viewTokenOf(req: Request): string | null {
  const raw = req.headers[VIEW_HEADER];
  if (raw === undefined) return null;
  return (Array.isArray(raw) ? raw[0] : raw) ?? "";
}

/** True for every request sent from a viewing tab, valid session or not. */
export function isViewOnly(req: Request): boolean {
  return viewTokenOf(req) !== null;
}

export function hashViewToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function isMissingViewTable(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === "42P01" || err.code === "PGRST205" || /platform_view_sessions/.test(err.message ?? "");
}

export const VIEW_REFUSED = {
  error: "You're viewing this school read-only. Nothing was changed.",
  code: "view_only",
} as const;

/**
 * App-level guard, mounted before every router: a request from a viewing tab
 * never reaches a route that could change something.
 */
export function viewOnlyGuard(req: Request, res: Response, next: NextFunction): void {
  if (!isViewOnly(req)) {
    next();
    return;
  }
  const method = req.method.toUpperCase();
  // Express matches routes case-insensitively and with or without a trailing
  // slash, so compare the same way (/Prior-Grades/Export/ is the export too).
  const path = req.path.toLowerCase().replace(/\/+$/, "") || "/";
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    if (VIEW_REFUSED_GETS.some((rx) => rx.test(path))) {
      res.status(403).json(VIEW_REFUSED);
      return;
    }
    next();
    return;
  }
  if (method === "POST" && path === VIEW_END_PATH) {
    next();
    return;
  }
  res.status(403).json(VIEW_REFUSED);
}

// Resolved sessions, briefly: every request of a viewing tab carries the
// header. Ending a session drops it here at once (other instances within
// CACHE_MS); expiry is checked against the cached expires_at every time.
const CACHE_MS = 15_000;
const cache = new Map<string, { at: number; row: SessionRow }>();

interface SessionRow {
  id: string;
  user_id: string;
  school_id: string;
  created_at: string;
  expires_at: string;
  ended_at: string | null;
}

function cacheGet(hash: string): SessionRow | null {
  const hit = cache.get(hash);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_MS) {
    cache.delete(hash);
    return null;
  }
  return hit.row;
}

function cacheSet(hash: string, row: SessionRow): void {
  if (cache.size >= 500) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(hash, { at: Date.now(), row });
}

/** Test hook and invalidation: forget every cached session. */
export function clearViewSessionCache(): void {
  cache.clear();
}

async function loadRow(hash: string): Promise<SessionRow | null> {
  const cached = cacheGet(hash);
  if (cached) return cached;
  const { data, error } = await supabaseAdmin
    .from("platform_view_sessions")
    .select("id, user_id, school_id, created_at, expires_at, ended_at")
    .eq("token_hash", hash)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as SessionRow;
  if (!row.ended_at) cacheSet(hash, row);
  return row;
}

/** Marks a session ended (once) and writes school_view_ended. Never throws. */
async function endRow(row: SessionRow, reason: "exit" | "expired" | "revoked", actorRole: string | undefined, ip?: string): Promise<boolean> {
  try {
    const endedAt = reason === "expired" ? row.expires_at : new Date().toISOString();
    const { data, error } = await supabaseAdmin
      .from("platform_view_sessions")
      .update({ ended_at: endedAt, ended_reason: reason })
      .eq("id", row.id)
      .is("ended_at", null)
      .select("id");
    for (const [k, v] of cache) if (v.row.id === row.id) cache.delete(k);
    if (error || !data || data.length === 0) return false;
    const { data: school } = await supabaseAdmin.from("schools").select("name").eq("id", row.school_id).maybeSingle();
    const seconds = Math.max(0, Math.round((new Date(endedAt).getTime() - new Date(row.created_at).getTime()) / 1000));
    await logViewAudit({
      action: "school_view_ended",
      actorId: row.user_id,
      actorRole,
      schoolId: row.school_id,
      schoolName: (school as { name?: string | null } | null)?.name ?? null,
      details: { session_id: row.id, reason, started_at: row.created_at, ended_at: endedAt, duration_seconds: seconds },
      ip,
    });
    return true;
  } catch (err) {
    logger.warn({ err: (err as Error)?.message ?? String(err) }, "[view] could not end a view session");
    return false;
  }
}

/** One audit row, in the console's own convention (actor_id/details, like routes/super-admin.ts). */
export async function logViewAudit(p: {
  action: "school_view_started" | "school_view_ended";
  actorId: string;
  actorRole?: string;
  schoolId: string;
  schoolName: string | null;
  details: Record<string, unknown>;
  ip?: string;
}): Promise<void> {
  const { error } = await supabaseAdmin.from("platform_audit_log").insert({
    actor_id: p.actorId,
    action: p.action,
    target_type: "school",
    target_id: p.schoolId,
    target_name: p.schoolName,
    details: { ...p.details, ...(p.actorRole ? { actor_role: p.actorRole } : {}) },
    ip_address: p.ip ?? null,
  });
  if (error) {
    logger.warn({ err: error.message, action: p.action }, "[view] audit row failed; trying the older columns");
    await logPlatformAction({
      action: p.action,
      performedBy: p.actorId,
      targetType: "school",
      targetId: p.schoolId,
      targetName: p.schoolName ?? undefined,
      metadata: { ...p.details, ...(p.actorRole ? { actor_role: p.actorRole } : {}) },
    });
  }
}

/**
 * Checks a view token for the signed-in account. `allowed` says whether the
 * account may view inside schools right now (platform staff with the
 * permission); when it no longer may, an open session is ended ("revoked").
 */
export async function resolveViewSession(
  token: string,
  userId: string,
  realRole: string,
  /** May the account view inside schools now; null = couldn't tell (refused, session kept). */
  allowed: boolean | null,
  ip?: string,
): Promise<{ ok: true; session: ViewSession } | { ok: false; failure: ViewFailure }> {
  const invalid: ViewFailure = { status: 403, code: "view_session_invalid", error: "This read-only view is no longer valid. Open the school again from the platform console." };
  if (!TOKEN_RE.test(token)) return { ok: false, failure: invalid };
  const hash = hashViewToken(token);
  let row: SessionRow | null;
  try {
    row = await loadRow(hash);
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (isMissingViewTable(e)) return { ok: false, failure: { status: 503, code: "view_unavailable", error: "Viewing a school needs platform-view-sessions.sql to be run in the Supabase SQL editor." } };
    logger.error({ err: e?.message ?? String(err) }, "[view] session lookup failed");
    return { ok: false, failure: { status: 503, code: "view_unavailable", error: "Service temporarily unavailable. Please try again." } };
  }
  // Another account's token is refused like a made-up one (says nothing about it).
  if (!row || row.user_id !== userId) return { ok: false, failure: invalid };
  if (row.ended_at) return { ok: false, failure: { status: 403, code: "view_session_expired", error: "This read-only view has ended. Open the school again from the platform console." } };
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await endRow(row, "expired", realRole, ip);
    return { ok: false, failure: { status: 403, code: "view_session_expired", error: "This read-only view has expired. Open the school again from the platform console." } };
  }
  if (allowed === null) return { ok: false, failure: { status: 503, code: "view_unavailable", error: "Service temporarily unavailable. Please try again." } };
  if (!allowed) {
    await endRow(row, "revoked", realRole, ip);
    return { ok: false, failure: { status: 403, code: "view_not_allowed", error: "You no longer have permission to view inside schools." } };
  }
  // The school as it is now (archived and suspended schools can be viewed;
  // a purged one took its sessions with it).
  const { data: school, error } = await supabaseAdmin.from("schools").select("id, name, is_active, deleted_at").eq("id", row.school_id).maybeSingle();
  if (error) return { ok: false, failure: { status: 503, code: "view_unavailable", error: "Service temporarily unavailable. Please try again." } };
  if (!school) return { ok: false, failure: invalid };
  const s = school as { id: string; name: string | null; is_active: boolean | null; deleted_at: string | null };
  return {
    ok: true,
    session: {
      id: row.id,
      userId: row.user_id,
      schoolId: s.id,
      schoolName: s.name ?? "",
      schoolActive: s.is_active !== false,
      schoolArchived: !!s.deleted_at,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      realRole,
    },
  };
}

/** Starts a view session for `userId` in `schoolId` (caller has checked permission and the school). */
export async function createViewSession(userId: string, schoolId: string): Promise<{ token: string; id: string; createdAt: string; expiresAt: string }> {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + VIEW_TTL_MS).toISOString();
  const { data, error } = await supabaseAdmin
    .from("platform_view_sessions")
    .insert({ token_hash: hashViewToken(token), user_id: userId, school_id: schoolId, created_at: now.toISOString(), expires_at: expiresAt })
    .select("id, created_at, expires_at")
    .single();
  if (error || !data) throw error ?? new Error("view session not created");
  const row = data as { id: string; created_at: string; expires_at: string };
  return { token, id: row.id, createdAt: row.created_at, expiresAt: row.expires_at };
}

/** Ends the caller's own session (Exit). False when it was already over. */
export async function endViewSession(session: ViewSession, ip?: string): Promise<boolean> {
  return endRow(
    { id: session.id, user_id: session.userId, school_id: session.schoolId, created_at: session.createdAt, expires_at: session.expiresAt, ended_at: null },
    "exit",
    session.realRole,
    ip,
  );
}
