import { createHash, randomBytes } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { insertAuditRow, logPlatformAction } from "./auditLog";
import { notifyUsers, schoolMemberIds } from "./notifications";
import { msg } from "../i18n";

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
 *    OPTIONS (but the e-mail previews in VIEW_PREVIEWS, which write
 *    nothing), and the GET routes in VIEW_REFUSED_GETS (exports that are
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
 *
 * SCHOOL ASSIST (school-assist.sql)
 * =================================
 * The same kind of session with mode = 'assist': a SUPER ADMIN (never a
 * supervisor) works in one school as its admin, with the owner's powers, to
 * help its people. Everything above holds except that changes go through:
 *  - its own header, X-Assist-Session. A read-only token in it is refused,
 *    and so is an assist token in X-View-Session; the read-only guard above
 *    never has to ask which kind a request is. Both headers: read-only wins.
 *  - req.assistSession is set instead of req.viewSession, req.userRole =
 *    "admin", req.schoolId = the school: every route applies the same rules
 *    and the same school scope as for the school's own admin, so nothing
 *    outside that school can be reached or changed.
 *  - each change re-reads the session and the account (no cache): an ended
 *    session, or an account that is no longer super admin, stops at once.
 *  - assistGuard refuses what would act on the super admin's OWN account
 *    (join a school, apply, View as, take ownership...).
 *  - an archived school can't be assisted (restore it first).
 *  - the start, the end and every change are in platform_audit_log
 *    (school_assist_started / _change / _ended); the start, the end and the
 *    routes' own audit rows are in the school's log too.
 */

export type SessionMode = "view" | "assist";
export const VIEW_HEADER = "x-view-session";
export const ASSIST_HEADER = "x-assist-session";
export const VIEW_TTL_MS = 2 * 60 * 60 * 1000;
export const VIEW_PERMISSION = "schools.view_inside";
/** The one change a viewing tab may make: leaving the view. */
export const VIEW_END_PATH = "/super-admin/view/end";

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * GET routes refused while viewing: their side effect is the point (an export
 * written to the audit log in the school's name). Paths are relative to /api.
 */
const VIEW_REFUSED_GETS: RegExp[] = [/^\/prior-grades\/export$/];

/**
 * The POSTs a viewing tab may send: they show what an e-mail would look like,
 * and are POSTs only because the page sends the text being edited along. Each
 * of them writes nothing and sends nothing (suites/viewonly compares the
 * whole database before and after): keep it so, or take it off this list.
 */
export const VIEW_PREVIEWS = new Set(["/admissions/settings/preview", "/admissions/waitlist/preview", "/parent-digest/preview", "/accounting/reminders/preview"]);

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
  mode: SessionMode;
}

export type ViewFailure = { status: number; code: "view_session_invalid" | "view_session_expired" | "view_not_allowed" | "view_unavailable"; error: string };

/** The raw header value when the request carries one (an empty header counts: it still means "this tab is viewing"). */
export function viewTokenOf(req: Request): string | null {
  const raw = req.headers[VIEW_HEADER];
  if (raw === undefined) return null;
  return (Array.isArray(raw) ? raw[0] : raw) ?? "";
}

/** The School assist token when the request carries one (same rules as viewTokenOf). */
export function assistTokenOf(req: Request): string | null {
  const raw = req.headers[ASSIST_HEADER];
  if (raw === undefined) return null;
  return (Array.isArray(raw) ? raw[0] : raw) ?? "";
}

/** The session a tab says it works in: a read-only view first, else School assist, else null (the account's normal use). */
export function tabSessionOf(req: Request): { mode: SessionMode; token: string } | null {
  const view = viewTokenOf(req);
  if (view !== null) return { mode: "view", token: view };
  const assist = assistTokenOf(req);
  return assist !== null ? { mode: "assist", token: assist } : null;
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
  // mode: school-assist.sql hasn't run yet.
  if ((err.code === "PGRST204" || err.code === "42703") && /mode/.test(err.message ?? "")) return true;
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
  if (method === "POST" && (path === VIEW_END_PATH || VIEW_PREVIEWS.has(path))) {
    next();
    return;
  }
  res.status(403).json(VIEW_REFUSED);
}

export const ASSIST_REFUSED = {
  error: "School assist is for this school's work. Leave it first to do this with your own account.",
  code: "assist_own_account",
} as const;

/**
 * Writes refused in School assist: they act on the super admin's own account
 * (which must not join, own or apply to the school it helps), or the
 * platform console has its own, recorded way of doing them.
 */
const ASSIST_REFUSED_WRITES: RegExp[] = [
  /^\/me\/active-(school|role)$/,
  /^\/me\/email-verification\//,
  /^\/invitations\/accept\//,
  /^\/admin\/impersonate\//,
  /^\/applications$/,
  /^\/applications\/[^/]+\/fee-checkout(\/|$)/,
  /^\/standalone-enrollments$/,
  /^\/guest-/,
  /^\/school-requests(\/|$)/,
  /^\/ownership-transfers\//,
  /^\/schools\/[^/]+\/(ownership-transfer|transfer-code)(\/|$)/,
  /^\/tuition-payments(\/|$)/,
  /^\/zelle\/reports(\/|$)/,
  /^\/schools\/[^/]+\/waitlist$/,
  /^\/schools\/[^/]+\/donations(\/|$)/,
  /^\/users\/me\/(avatar|join-school)$/,
];

/** App-level guard for School assist tabs, next to viewOnlyGuard. */
export function assistGuard(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (assistTokenOf(req) === null || method === "GET" || method === "HEAD" || method === "OPTIONS") {
    next();
    return;
  }
  const path = req.path.toLowerCase().replace(/\/+$/, "") || "/";
  if (ASSIST_REFUSED_WRITES.some((rx) => rx.test(path))) {
    res.status(403).json(ASSIST_REFUSED);
    return;
  }
  next();
}

/** A write on the super admin's own user record, from School assist (their role, their account). */
export function assistOnOwnAccount(req: Request, userId: string): boolean {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  let path = (req.originalUrl || req.url || "").split("?")[0];
  try {
    path = decodeURIComponent(path);
  } catch {
    return true; // not a path any route answers
  }
  return path.toLowerCase().startsWith(`/api/users/${userId.toLowerCase()}`);
}

// Changes that say nothing about the school: not worth an audit row each.
const ASSIST_QUIET_WRITES = /^\/api\/(users\/me\/|activity-log|notifications\/|me\/|super-admin\/view\/end|chat\/translate|chat\/channels\/[^/]+\/read|agent\/chat)/;

/** One school_assist_change row for a change that went through (console only). Call once the answer is sent. */
export function recordAssistChange(session: ViewSession, req: Request, status: number): void {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS" || status >= 400) return;
  const path = (req.originalUrl || req.url || "").split("?")[0];
  if (ASSIST_QUIET_WRITES.test(path.toLowerCase())) return;
  void supabaseAdmin
    .from("platform_audit_log")
    .insert({
      actor_id: session.userId,
      action: "school_assist_change",
      target_type: "school",
      target_id: session.schoolId,
      target_name: session.schoolName,
      details: { session_id: session.id, method, path, status },
      ip_address: req.ip ?? null,
    })
    .then(({ error }) => {
      if (error) logger.warn({ err: error.message }, "[assist] audit row failed");
    });
}

// Resolved sessions, briefly: every request of a viewing tab carries the
// header. Ending a session drops it here at once (other instances within
// CACHE_MS); expiry is checked against the cached expires_at every time.
const CACHE_MS = 15_000;
const cache = new Map<string, { at: number; row: SessionRow }>();
// A read under way while a session ends still says "open": never stored (lib/profileCache.ts).
let invalidations = 0;

interface SessionRow {
  id: string;
  user_id: string;
  school_id: string;
  created_at: string;
  expires_at: string;
  ended_at: string | null;
  /** school-assist.sql; missing before it has run (every session is then read-only). */
  mode?: string | null;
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
  invalidations++;
  cache.clear();
}

async function loadRow(hash: string, fresh = false): Promise<SessionRow | null> {
  const cached = fresh ? null : cacheGet(hash);
  if (cached) return cached;
  const mark = invalidations;
  const { data, error } = await supabaseAdmin
    .from("platform_view_sessions")
    .select("*")
    .eq("token_hash", hash)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const d = data as SessionRow;
  // Named fields only: the token's hash stays out of memory.
  const row: SessionRow = { id: d.id, user_id: d.user_id, school_id: d.school_id, created_at: d.created_at, expires_at: d.expires_at, ended_at: d.ended_at, mode: d.mode };
  if (row.ended_at) cache.delete(hash);
  else if (mark === invalidations) cacheSet(hash, row);
  return row;
}

/** Marks a session ended (once) and writes school_view_ended / school_assist_ended. Never throws. */
async function endRow(row: SessionRow, reason: "exit" | "expired" | "revoked", actorRole: string | undefined, ip?: string): Promise<boolean> {
  try {
    const endedAt = reason === "expired" ? row.expires_at : new Date().toISOString();
    const { data, error } = await supabaseAdmin
      .from("platform_view_sessions")
      .update({ ended_at: endedAt, ended_reason: reason })
      .eq("id", row.id)
      .is("ended_at", null)
      .select("id");
    invalidations++;
    for (const [k, v] of cache) if (v.row.id === row.id) cache.delete(k);
    if (error || !data || data.length === 0) return false;
    const { data: school } = await supabaseAdmin.from("schools").select("name").eq("id", row.school_id).maybeSingle();
    const seconds = Math.max(0, Math.round((new Date(endedAt).getTime() - new Date(row.created_at).getTime()) / 1000));
    await logViewAudit({
      action: row.mode === "assist" ? "school_assist_ended" : "school_view_ended",
      actorId: row.user_id,
      actorRole,
      schoolId: row.school_id,
      schoolName: (school as { name?: string | null } | null)?.name ?? null,
      details: { session_id: row.id, reason, started_at: row.created_at, ended_at: endedAt, duration_seconds: seconds },
      ip,
    });
    // The school's admins hear that the help is over (their dashboard says it
    // too: routes/assist-live.ts). Never holds up the exit.
    if (row.mode === "assist" && reason !== "revoked") {
      const name = (school as { name?: string | null } | null)?.name ?? "";
      schoolMemberIds(row.school_id, ["admin"])
        .then((userIds) =>
          notifyUsers({
            userIds,
            type: "assist_completed",
            category: "platform",
            transactional: true,
            email: false,
            title: msg("notifications.assist_completed.title"),
            body: msg("notifications.assist_completed.body", { school: name }),
            link: "/dashboard/admin",
            schoolId: row.school_id,
            membersOnly: ["admin"],
            dedupeKey: `assist-completed:${row.id}`,
          }),
        )
        .catch((err) => logger.warn({ err: (err as Error)?.message ?? String(err) }, "[assist] could not tell the school"));
    }
    return true;
  } catch (err) {
    logger.warn({ err: (err as Error)?.message ?? String(err) }, "[view] could not end a view session");
    return false;
  }
}

/** One audit row, in the console's own convention (actor_id/details, like routes/super-admin.ts). */
export async function logViewAudit(p: {
  action: "school_view_started" | "school_view_ended" | "school_assist_started" | "school_assist_ended";
  actorId: string;
  actorRole?: string;
  schoolId: string;
  schoolName: string | null;
  details: Record<string, unknown>;
  ip?: string;
}): Promise<void> {
  // School assist is the school's business too: its own log shows when
  // someone from the platform came to help, and when they left.
  if (p.action === "school_assist_started" || p.action === "school_assist_ended") {
    const details = { ...p.details, ...(p.actorRole ? { actor_role: p.actorRole } : {}) };
    const err = await insertAuditRow({
      performed_by: p.actorId,
      actor_id: p.actorId,
      action: p.action,
      target_type: "school",
      target_id: p.schoolId,
      target_name: p.schoolName,
      details,
      metadata: details,
      ip_address: p.ip ?? null,
      school_id: p.schoolId,
    });
    if (err) logger.warn({ err: err.message, action: p.action }, "[assist] audit row failed");
    return;
  }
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
  /** The kind of session the header names; `fresh` reads it from the database, not the cache (every change in School assist). */
  opts: { mode?: SessionMode; fresh?: boolean } = {},
): Promise<{ ok: true; session: ViewSession } | { ok: false; failure: ViewFailure }> {
  const mode = opts.mode ?? "view";
  const what = mode === "assist" ? "School assist session" : "read-only view";
  const invalid: ViewFailure = { status: 403, code: "view_session_invalid", error: `This ${what} is no longer valid. Open the school again from the platform console.` };
  if (!TOKEN_RE.test(token)) return { ok: false, failure: invalid };
  const hash = hashViewToken(token);
  let row: SessionRow | null;
  try {
    row = await loadRow(hash, opts.fresh);
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (isMissingViewTable(e)) return { ok: false, failure: { status: 503, code: "view_unavailable", error: "Viewing a school needs platform-view-sessions.sql to be run in the Supabase SQL editor." } };
    logger.error({ err: e?.message ?? String(err) }, "[view] session lookup failed");
    return { ok: false, failure: { status: 503, code: "view_unavailable", error: "Service temporarily unavailable. Please try again." } };
  }
  // Another account's token is refused like a made-up one (says nothing about it).
  if (!row || row.user_id !== userId) return { ok: false, failure: invalid };
  // A read-only token never opens School assist, nor the other way round.
  if ((row.mode === "assist" ? "assist" : "view") !== mode) return { ok: false, failure: invalid };
  if (row.ended_at) return { ok: false, failure: { status: 403, code: "view_session_expired", error: `This ${what} has ended. Open the school again from the platform console.` } };
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await endRow(row, "expired", realRole, ip);
    return { ok: false, failure: { status: 403, code: "view_session_expired", error: `This ${what} has expired. Open the school again from the platform console.` } };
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
  // Archived since: nothing in it may change until it is restored.
  if (mode === "assist" && s.deleted_at) {
    await endRow(row, "revoked", realRole, ip);
    return { ok: false, failure: { status: 403, code: "view_session_expired", error: "This school is in the archive now. Restore it before assisting it." } };
  }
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
      mode,
    },
  };
}

/** Starts a session for `userId` in `schoolId` (caller has checked permission and the school). */
export async function createViewSession(userId: string, schoolId: string, mode: SessionMode = "view"): Promise<{ token: string; id: string; createdAt: string; expiresAt: string }> {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + VIEW_TTL_MS).toISOString();
  const { data, error } = await supabaseAdmin
    .from("platform_view_sessions")
    .insert({ token_hash: hashViewToken(token), user_id: userId, school_id: schoolId, created_at: now.toISOString(), expires_at: expiresAt, ...(mode === "assist" ? { mode } : {}) })
    .select("id, created_at, expires_at")
    .single();
  if (error || !data) throw error ?? new Error("view session not created");
  const row = data as { id: string; created_at: string; expires_at: string };
  return { token, id: row.id, createdAt: row.created_at, expiresAt: row.expires_at };
}

/** Ends the caller's own session (Exit). False when it was already over. */
export async function endViewSession(session: ViewSession, ip?: string): Promise<boolean> {
  return endRow(
    { id: session.id, user_id: session.userId, school_id: session.schoolId, created_at: session.createdAt, expires_at: session.expiresAt, ended_at: null, mode: session.mode },
    "exit",
    session.realRole,
    ip,
  );
}
