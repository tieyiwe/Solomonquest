import { createHash, randomBytes, randomInt } from "node:crypto";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import type { Request, Response } from "express";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { onAnswered } from "./onAnswered";
import { roleInUse, type SchoolRole } from "./tenant";
import { closesRole, isSuspendedIn } from "./memberSuspensions";
import { logPlatformAction } from "./auditLog";
import { cleanPath } from "./schoolChangeLog";
import { ALWAYS_ASK, classify, ONE_TIME, rulesOf, type HelpArea, type HelpRule } from "./helpAreas";

/**
 * HELP SESSIONS (help-sessions.sql, routes/help-sessions.ts)
 * ==========================================================
 * One person of a school works in another's account for a while, to help.
 *
 *  1. Someone asks (anyone, to an admin; a student or parent also to a
 *     teacher of theirs), or an admin offers it to another admin.
 *  2. The other one accepts.
 *  3. A six-digit code appears on the screen of the person BEING HELPED.
 *     They give it to the helper, who types it: one session, ten minutes to
 *     use it, five tries in all.
 *  4. The helper's tab gets a token (only its SHA-256 is stored) and sends it
 *     as X-Help-Session next to THEIR OWN sign-in. requireAuth then answers
 *     as the person being helped, in this school only.
 *
 * What keeps it safe:
 *  - the helper never gets the other person's session, password or email, and
 *    the token is worth nothing without the helper's own sign-in;
 *  - it only works while the person is there: their page says so every few
 *    seconds, and without it every request is refused (help_paused);
 *  - and only while they can see it: the helper's tab sends its screen, and
 *    without a recent picture nothing is opened or changed (help_no_screen).
 *    The API can tell that a picture comes, not that it is an honest one:
 *    what was changed is therefore also listed from the server's own record;
 *  - lib/helpAreas.ts: sensitive areas wait for the person's "Allow", and
 *    some things can't be done by a helper at all. A request with a password
 *    in it is refused. Answers of open pages leave out what belongs to an
 *    area that hasn't been allowed (helperMaySee);
 *  - either one ends it at any moment; so do the time limit, another role for
 *    either, the student leaving the teacher's course (mayHelp, the one rule
 *    for asking, accepting, entering and working), leaving the school, a suspension, the person switching to another school and
 *    the school switching the feature off. Checked on every request, and
 *    read afresh before every change;
 *  - a header that doesn't check out is refused, never ignored: the tab
 *    must not fall back to the helper's own account;
 *  - every change is in help_actions and in the school's log, with both names.
 */
export const HELP_HEADER = "x-help-session";
/** The person being helped must have been seen this recently. */
export const HELPED_PRESENT_MS = 30_000;
/** The picture of the helper's screen must be this recent: long enough for a big page on a slow phone. */
export const SCREEN_FRESH_MS = 30_000;
export const CODE_TTL_MS = 10 * 60_000;
export const REQUEST_TTL_MS = 30 * 60_000;

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const CACHE_MS = 2_000;

export interface HelpRow {
  id: string;
  school_id: string;
  helped_id: string;
  helper_id: string;
  kind: "request" | "offer";
  category: string | null;
  topic: string | null;
  status: "pending" | "accepted" | "active" | "ended";
  code_expires_at: string | null;
  created_at: string;
  accepted_at: string | null;
  started_at: string | null;
  expires_at: string;
  helped_seen_at: string | null;
  helper_seen_at: string | null;
  helper_screen_at: string | null;
  /** Their roles when it was asked for (null: asked before help-sessions-safety.sql). */
  helped_role: string | null;
  helper_role: string | null;
  ended_at: string | null;
  ended_reason: string | null;
  ended_by: string | null;
  outcome: "solved" | "pending" | null;
  outcome_by: string | null;
}
/** Everything but the hashes. */
export const HELP_COLS = "id, school_id, helped_id, helper_id, kind, category, topic, status, code_expires_at, created_at, accepted_at, started_at, expires_at, helped_seen_at, helper_seen_at, helper_screen_at, helped_role, helper_role, ended_at, ended_reason, ended_by, outcome, outcome_by";
/** What a request is about (help_sessions.category; analytics count by it). */
export const HELP_CATEGORIES = ["account", "courses", "assignments", "grades", "schedule", "payments", "messages", "people", "school_setup", "technical", "other"];
/** Screenshots sent with a request: a few, small, and gone after this long. */
export const MAX_SHOTS = 3;
export const MAX_SHOT = 600_000;
export const SHOT_TTL_MS = 7 * 86_400_000;

export interface HelpSettings {
  enabled: boolean;
  teachersHelp: boolean;
  adminsOffer: boolean;
  maxMinutes: number;
  areas: Record<HelpArea, HelpRule>;
}

/** What requireAuth puts on the request. */
export interface HelpContext {
  id: string;
  schoolId: string;
  helpedId: string;
  helperId: string;
  helpedRole: SchoolRole;
}

export class HelpNotSetUp extends Error {}
export function throwIf(error: { code?: string; message?: string } | null): void {
  if (!error) return;
  if (error.code === "42P01" || error.code === "42703" || error.code === "PGRST204" || error.code === "PGRST205" || error.code === "PGRST202") throw new HelpNotSetUp("help-sessions.sql or help-sessions-safety.sql has not been run");
  throw new Error(error.message);
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const hashCode = (sessionId: string, code: string) => sha(`${sessionId.toLowerCase()}:${code}`);
export const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, "0");
export const newToken = () => {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: sha(token) };
};

/** The raw header when the request carries one (an empty header counts: the tab says it is helping). */
export function helpTokenOf(req: Request): string | null {
  const raw = req.headers[HELP_HEADER];
  if (raw === undefined) return null;
  return (Array.isArray(raw) ? raw[0] : raw) ?? "";
}

export async function helpSettings(schoolId: string): Promise<HelpSettings> {
  const { data, error } = await supabaseAdmin.from("help_settings").select("enabled, teachers_help, admins_offer, areas, max_minutes").eq("school_id", schoolId).maybeSingle();
  throwIf(error);
  return {
    enabled: data?.enabled !== false,
    teachersHelp: data?.teachers_help !== false,
    adminsOffer: data?.admins_offer !== false,
    maxMinutes: typeof data?.max_minutes === "number" ? data.max_minutes : 60,
    areas: rulesOf(data?.areas),
  };
}

/** May someone with this role help someone with that one? Who teaches whom: mayHelp(). */
function roleMayHelp(helper: SchoolRole | null, helped: SchoolRole | null, s: Pick<HelpSettings, "teachersHelp">): boolean {
  if (!helped || !helper) return false;
  if (helper === "admin") return true;
  return helper === "teacher" && s.teachersHelp && (helped === "student" || helped === "parent");
}

/** The teachers of the courses this student (or this parent's children) takes NOW in this school: a dropped one's teacher has no way into their account. */
export async function teachersOf(userId: string, role: SchoolRole, schoolId: string): Promise<Set<string>> {
  let students = [userId];
  if (role === "parent") {
    const { data, error } = await supabaseAdmin.from("parent_student_links").select("student_id").eq("parent_id", userId);
    throwIf(error);
    students = (data ?? []).map((r) => r.student_id as string);
  } else if (role !== "student") return new Set();
  if (!students.length) return new Set();
  const { data: en, error: e1 } = await supabaseAdmin.from("course_enrollments").select("course_id").in("student_id", students).eq("status", "active");
  throwIf(e1);
  const courses = [...new Set((en ?? []).map((r) => r.course_id as string))];
  if (!courses.length) return new Set();
  const { data: cs, error: e2 } = await supabaseAdmin.from("courses").select("teacher_id").in("id", courses).eq("school_id", schoolId);
  throwIf(e2);
  return new Set((cs ?? []).map((c) => c.teacher_id as string | null).filter((x): x is string => !!x && x !== userId));
}

/**
 * THE rule: may this person help that one in this school, as things are now?
 * An admin may help anyone; a teacher their own students and the parents of
 * those. Asked when a request is made and again at every step and every
 * request after it (whyOver). Their roles, or null for no. With several roles
 * in the school it is the one each is USING that counts: an admin who is there
 * as a student helps nobody, and switching ends the session.
 */
export async function mayHelp(helperId: string, helpedId: string, schoolId: string, s: Pick<HelpSettings, "teachersHelp">): Promise<{ helperRole: SchoolRole; helpedRole: SchoolRole } | null> {
  const [helperRole, helpedRole, out1, out2] = await Promise.all([roleInUse(helperId, schoolId), roleInUse(helpedId, schoolId), isSuspendedIn(helperId, schoolId), isSuspendedIn(helpedId, schoolId)]);
  if (!helperRole || !helpedRole || (out1 && closesRole(helperRole)) || (out2 && closesRole(helpedRole)) || !roleMayHelp(helperRole, helpedRole, s)) return null;
  if (helperRole === "teacher" && !(await teachersOf(helpedId, helpedRole, schoolId)).has(helperId)) return null;
  return { helperRole, helpedRole };
}

/** Did a picture of the helper's screen arrive lately? */
export const screenShown = (row: Pick<HelpRow, "helper_screen_at">): boolean => !!row.helper_screen_at && Date.now() - Date.parse(row.helper_screen_at) < SCREEN_FRESH_MS;

const unzip = promisify(gunzip);
/** More than this unpacked isn't drawn by the watcher either (LiveScreen.tsx MAX_UNPACKED). */
const MAX_UNPACKED = 16_000_000;
/** What a parcel of the helper's screen holds: a whole page, what changed since, or nothing that can be shown (null). */
export async function readParcel(body: string): Promise<"page" | "changes" | null> {
  try {
    const text = (await unzip(Buffer.from(body, "base64"), { maxOutputLength: MAX_UNPACKED })).toString("utf8");
    if (!/^\s*\[\s*\{/.test(text)) return null;
    // rrweb's FullSnapshot event ("type":2 alone is also any element that was added).
    return /"type":2,"data":\{"node":/.test(text) ? "page" : "changes";
  } catch {
    return null;
  }
}

// ─── Ending ──────────────────────────────────────────────────────────────────

/** Sessions whose time ran out while nobody looked: closed, and nothing of them kept that shouldn't be. */
export async function endExpired(): Promise<void> {
  const { data, error } = await supabaseAdmin.from("help_sessions").select("id, expires_at").neq("status", "ended").lt("expires_at", new Date().toISOString()).limit(200);
  throwIf(error);
  for (const r of data ?? []) await endHelp({ id: r.id as string }, "expired", null, r.expires_at as string);
}

type EndReason = "stopped" | "left" | "expired" | "declined" | "cancelled" | "access" | "disabled";
const cache = new Map<string, { at: number; row: HelpRow }>();
/** Test hook. */
(globalThis as { __clearHelpCache?: () => void }).__clearHelpCache = () => { cache.clear(); standing.clear(); };

/** Ends it once; the live picture goes at once. True for the call that ended it. */
export async function endHelp(row: Pick<HelpRow, "id">, reason: EndReason, by: string | null, at = new Date().toISOString()): Promise<boolean> {
  for (const [k, v] of cache) if (v.row.id === row.id) cache.delete(k);
  const { data, error } = await supabaseAdmin
    .from("help_sessions")
    .update({ status: "ended", ended_at: at, ended_reason: reason, ended_by: by, code_hash: null, token_hash: null })
    .eq("id", row.id)
    .neq("status", "ended")
    .select("id, started_at");
  throwIf(error);
  // A request that went nowhere takes its screenshots with it.
  if (data?.length && !data[0].started_at) {
    const { error: e1 } = await supabaseAdmin.from("help_shots").delete().eq("session_id", row.id);
    if (e1) logger.warn({ err: e1.message }, "[help] screenshots not deleted");
  }
  const { error: e2 } = await supabaseAdmin.from("help_frames").delete().eq("session_id", row.id);
  if (e2) logger.warn({ err: e2.message }, "[help] frames not deleted");
  return (data ?? []).length > 0;
}

type Standing = { reason: EndReason } | { reason: null; helpedRole: SchoolRole; settings: HelpSettings };
const standing = new Map<string, { at: number; s: Standing }>();

/**
 * Why an open session may not go on, or null: both people and the school's
 * settings as they are now. `fresh` for anything that changes something;
 * reads and the once-a-second polling may be CACHE_MS old.
 */
export async function whyOver(row: HelpRow, fresh = false): Promise<Standing> {
  if (Date.parse(row.expires_at) <= Date.now()) return { reason: "expired" };
  const hit = standing.get(row.id);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.s;
  const s = await readStanding(row);
  if (standing.size > 500) standing.clear();
  standing.set(row.id, { at: Date.now(), s });
  return s;
}

async function readStanding(row: HelpRow): Promise<Standing> {
  const settings = await helpSettings(row.school_id);
  const [may, people, school] = await Promise.all([
    mayHelp(row.helper_id, row.helped_id, row.school_id, settings),
    supabaseAdmin.from("profiles").select("id, school_id, role, is_suspended").in("id", [row.helper_id, row.helped_id]),
    supabaseAdmin.from("schools").select("is_active, deleted_at").eq("id", row.school_id).maybeSingle(),
  ]);
  throwIf(people.error);
  throwIf(school.error);
  if (!settings.enabled) return { reason: "disabled" };
  const list = (people.data ?? []) as { id: string; school_id: string | null; role: string | null; is_suspended: boolean | null }[];
  const helped = list.find((p) => p.id === row.helped_id);
  const open = school.data && school.data.is_active !== false && !school.data.deleted_at;
  // Working in another school now: nothing of that one may show here.
  if (!open || !may || !helped || list.length < 2 || list.some((p) => p.is_suspended) || helped.school_id !== row.school_id || helped.role !== may.helpedRole) return { reason: "access" };
  // Someone who became something else since: ask again as who they are now.
  if ((row.helped_role && row.helped_role !== may.helpedRole) || (row.helper_role && row.helper_role !== may.helperRole)) return { reason: "access" };
  return { reason: null, helpedRole: may.helpedRole, settings };
}

// ─── A helper's request ──────────────────────────────────────────────────────

export type HelpRefusal = { status: number; body: { error: string; code: string; area?: HelpArea } };
const no = (code: string, error: string, area?: HelpArea, status = 403): { ok: false; refusal: HelpRefusal } => ({ ok: false, refusal: { status, body: { error, code, ...(area ? { area } : {}) } } });

async function loadByToken(token: string, fresh: boolean): Promise<HelpRow | null> {
  const hash = sha(token);
  const hit = cache.get(hash);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.row;
  const { data, error } = await supabaseAdmin.from("help_sessions").select(HELP_COLS).eq("token_hash", hash).eq("status", "active").maybeSingle();
  throwIf(error);
  if (!data) {
    cache.delete(hash);
    return null;
  }
  const row = data as unknown as HelpRow;
  if (cache.size > 500) cache.clear();
  cache.set(hash, { at: Date.now(), row });
  return row;
}

/** Checks a request that carries X-Help-Session, for the helper who signed it. `path` is under /api. */
export async function resolveHelp(req: Request, token: string, helperId: string, path: string): Promise<{ ok: true; ctx: HelpContext } | { ok: false; refusal: HelpRefusal }> {
  const method = req.method.toUpperCase();
  const isRead = method === "GET" || method === "HEAD" || method === "OPTIONS";
  const over = () => no("help_over", "This help session is over.");
  if (!TOKEN_RE.test(token)) return over();
  let row: HelpRow | null;
  try {
    row = await loadByToken(token, !isRead);
    // Another person's token says nothing about it.
    if (!row || row.helper_id !== helperId) return over();
    const state = await whyOver(row, !isRead);
    if (state.reason !== null) {
      await endHelp(row, state.reason, null);
      return over();
    }
    let seen = Date.parse(row.helped_seen_at ?? row.started_at ?? "");
    if (!(Date.now() - seen < HELPED_PRESENT_MS)) {
      row = await loadByToken(token, true);
      if (!row) return over();
      seen = Date.parse(row.helped_seen_at ?? row.started_at ?? "");
      if (!(Date.now() - seen < HELPED_PRESENT_MS)) return no("help_paused", "Paused: the person you are helping isn't watching right now.");
    }
    const what = classify(method, path, row.helped_id);
    const body = req.body as Record<string, unknown> | undefined;
    if (what.kind === "never" || (body && typeof body === "object" && Object.keys(body).some((k) => /passw/i.test(k)))) {
      return no("help_never", "Only the person themself can do this. Tell them where to click.");
    }
    if (what.kind === "areas") {
      if (!screenShown(row)) {
        row = await loadByToken(token, true);
        if (!row) return over();
        if (!screenShown(row)) return no("help_no_screen", "Paused: the person you are helping can't see your screen right now.");
      }
      for (const area of what.areas) {
        const rule = state.settings.areas[area];
        if (rule === "closed") return no("help_closed", "This school keeps this area closed to helpers.", area);
        if (rule === "open" && !ALWAYS_ASK.has(area)) continue;
        if (ONE_TIME.has(area)) {
          const { data, error } = await supabaseAdmin.rpc("sq_help_use_grant", { p_session: row.id, p_area: area });
          throwIf(error);
          if (data !== true) return no("help_permission", "The person you are helping has to allow this first.", area);
          continue;
        }
        const { data, error } = await supabaseAdmin.from("help_grants").select("status").eq("session_id", row.id).eq("area", area).maybeSingle();
        throwIf(error);
        if (data?.status !== "allowed") return no("help_permission", "The person you are helping has to allow this first.", area);
      }
    }
    return { ok: true, ctx: { id: row.id, schoolId: row.school_id, helpedId: row.helped_id, helperId, helpedRole: state.helpedRole } };
  } catch (err) {
    logger.error({ err: (err as Error)?.message ?? String(err) }, "[help] session check failed");
    return no("help_unavailable", "Service temporarily unavailable. Please try again.", undefined, 503);
  }
}

/**
 * For an answer that also holds figures of another area (a dashboard, a list
 * of assignments with the marks on it): may this request see those? Always,
 * unless it comes from a helper: then only with the area open or allowed.
 */
export async function helperMaySee(req: { helpSession?: HelpContext }, area: HelpArea): Promise<boolean> {
  const h = req.helpSession;
  if (!h) return true;
  try {
    const rule = (await helpSettings(h.schoolId)).areas[area];
    if (rule === "closed") return false;
    if (rule === "open" && !ALWAYS_ASK.has(area)) return true;
    const { data, error } = await supabaseAdmin.from("help_grants").select("status").eq("session_id", h.id).eq("area", area).maybeSingle();
    return !error && data?.status === "allowed";
  } catch {
    return false;
  }
}

/** Notes a change, once the answer is sent: one that went through, and one that broke off with a server error (part of it may be saved). */
export function recordHelpAction(ctx: HelpContext, req: Request, res: Response, path: string): void {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
  const what = classify(method, path, ctx.helpedId);
  onAnswered(res, () => {
    const failed = res.statusCode >= 500;
    if (res.statusCode >= 400 && !failed) return;
    const clean = cleanPath(path) ?? "/";
    // The school's log says who really did it: the helper, in whose account.
    void logPlatformAction({ action: "help_change", performedBy: ctx.helperId, targetType: "user", targetId: ctx.helpedId, schoolId: ctx.schoolId, metadata: { session_id: ctx.id, helped_id: ctx.helpedId, method, path: clean, ...(failed ? { failed: true } : {}) } });
    void supabaseAdmin
      .from("help_actions")
      .insert({ session_id: ctx.id, method, path: clean, area: what.kind === "areas" ? what.areas[what.areas.length - 1] : "account", status: res.statusCode })
      .then(({ error }) => {
        if (error) logger.warn({ err: error.message }, "[help] action not recorded");
      });
  });
}
