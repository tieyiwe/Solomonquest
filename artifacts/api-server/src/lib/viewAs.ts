import type { Request } from "express";
import { decodeJwt } from "jose";
import { logger } from "./logger";
import { newAnonAuthClient, supabaseAdmin } from "./supabase";

/**
 * "VIEW AS" AND TEST MODE SESSIONS, TOLD APART (help-sessions-safety.sql)
 * =======================================================================
 * View as signs the viewer in as the other person: to every route it IS that
 * person. For help sessions that isn't enough: an admin could have asked for
 * help, read out the code and answered "Allow" in a student's name.
 *
 * So the server itself redeems the one-time link, reads the id Supabase gave
 * that sign-in (the token's session_id, which stays the same however often
 * it is renewed) and remembers it here BEFORE handing the session over. The
 * browser used to redeem it, and nothing it reported could be relied on.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The sign-in an access token belongs to. Only for tokens already verified, or just received from Supabase. */
function signInOf(token: string): string | null {
  try {
    const id = decodeJwt(token).session_id;
    return typeof id === "string" && UUID_RE.test(id) ? id.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * A view left open (the tab closed without going back) is ended after this
 * long by the scheduled work: its sign-in stops working in Supabase Auth.
 * Until then the person's e-mail can only be changed by themself (their
 * profile page ends the views first).
 */
export const VIEW_AS_MAX_HOURS = 12;

export interface ViewAsSession {
  access_token: string;
  refresh_token: string;
}

/**
 * How this person's sign-in stands before a view opens (view-as-standing.sql,
 * sq_view_before): a view is a real sign-in, so Supabase Auth would note them
 * as having signed in and confirmed their address, and the set-up or "Forgot
 * password" link waiting in their mailbox would stop working. Asked before
 * the view's link is made; openViewAs puts it back. Null when the SQL hasn't
 * been run, or can't be read: the view opens as it always did.
 */
export async function signInBefore(userId: string): Promise<unknown> {
  const { data, error } = await supabaseAdmin.rpc("sq_view_before", { p_user: userId });
  if (error && !notThere(error)) logger.warn({ err: error.message }, "[view-as] the sign-in's state couldn't be read");
  return error ? null : data;
}

/** Redeems a one-time link and marks the sign-in it gives. Throws when either fails: an unmarked one is never handed out. */
export async function openViewAs(hashedToken: string, by: { id: string; superAdmin: boolean }, before: unknown = null): Promise<ViewAsSession> {
  // On a client of its own: verifyOtp() signs the client it runs on in as this person.
  const { data, error: refused } = await newAnonAuthClient().auth.verifyOtp({ type: "email", token_hash: hashedToken });
  const s = data?.session;
  if (refused || !s) throw new Error(refused?.message ?? "the sign-in link was refused");
  const id = signInOf(s.access_token);
  if (!id) throw new Error("the sign-in has no session id");
  const mark = (row: Record<string, unknown>) =>
    supabaseAdmin.from("view_as_sessions").upsert({ session_id: id, viewed_by: by.id, by_super_admin: by.superAdmin, ...row }, { onConflict: "session_id" });
  let { error } = await mark({ user_id: s.user.id });
  // view-as-credentials.sql hasn't been run: marked as before.
  if (error && (error.code === "42703" || error.code === "PGRST204")) ({ error } = await mark({}));
  // The SQL hasn't been run: help sessions are closed too until it has (they need the same file).
  if (error && error.code !== "42P01" && error.code !== "PGRST205") throw new Error(error.message);
  if (before) {
    const { error: kept } = await supabaseAdmin.rpc("sq_view_after", { p_session: id, p_user: s.user.id, p_before: before });
    if (kept) logger.warn({ err: kept.message }, "[view-as] the sign-in's state couldn't be put back");
  }
  return { access_token: s.access_token, refresh_token: s.refresh_token };
}

/** Ends one view that was just opened (what allowed it is no longer so). */
export async function endView(session: ViewAsSession): Promise<void> {
  const id = signInOf(session.access_token);
  if (id) {
    known.delete(id);
    await supabaseAdmin.from("view_as_sessions").update({ ended_at: new Date().toISOString() }).eq("session_id", id).is("ended_at", null);
  }
  const { error } = await supabaseAdmin.auth.admin.signOut(session.access_token, "local");
  if (error) logger.warn({ err: error.message }, "[view-as] a refused view's sign-in couldn't be ended");
}

export type Viewer = "admin" | "super_admin";
/**
 * A sign-in is marked before anyone holds it, so "not a view" stays true and
 * is read once. A view can END (left, locked, abandoned, or the reason it was
 * allowed went away: view-as-standing.sql), so one that is open is looked at
 * again after LIVE_MS, and before every change.
 */
interface Seen { who: Viewer | null; ended: boolean; at: number; id: string }
const known = new Map<string, Seen>();
const LIVE_MS = 2_000;
/** Test hook. */
(globalThis as { __forgetViews?: () => void }).__forgetViews = () => known.clear();

const noTable = (e: { code?: string } | null) => !!e && (e.code === "42P01" || e.code === "PGRST205");

async function seen(req: Request, fresh = false): Promise<Seen | null> {
  // (An approval the server finishes by itself has no headers: nobody is viewing.)
  const id = signInOf((req.headers?.authorization ?? "").replace(/^Bearer /i, ""));
  if (!id) return null;
  const hit = known.get(id);
  if (hit && (hit.who === null || hit.ended || (!fresh && Date.now() - hit.at < LIVE_MS))) return hit;
  let { data, error } = await supabaseAdmin.from("view_as_sessions").select("by_super_admin, ended_at").eq("session_id", id).maybeSingle();
  // view-as-credentials.sql hasn't been run: a view is never known to have ended.
  if (error && (error.code === "42703" || error.code === "PGRST204")) {
    ({ data, error } = (await supabaseAdmin.from("view_as_sessions").select("by_super_admin").eq("session_id", id).maybeSingle()) as { data: { by_super_admin: boolean; ended_at: string | null } | null; error: typeof error });
  }
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  const row = data as { by_super_admin?: boolean | null; ended_at?: string | null } | null;
  const now: Seen = { who: row ? (row.by_super_admin ? "super_admin" : "admin") : null, ended: !!row?.ended_at, at: Date.now(), id };
  if (known.size > 5000) known.clear();
  known.set(id, now);
  return now;
}

/** Who is behind this request when it comes from a View as or Test Mode session, or null. Throws when it can't tell. */
export async function viewedBy(req: Request): Promise<Viewer | null> {
  return (await seen(req))?.who ?? null;
}

/** Who is at the keyboard of the view this request comes from, or null when it isn't one. Throws when it can't tell. */
export async function viewerIdOf(req: Request): Promise<string | null> {
  const s = await seen(req).catch((err) => { if (noTable(err as { code?: string })) return null; throw err; });
  if (!s?.who) return null;
  const { data, error } = await supabaseAdmin.from("view_as_sessions").select("viewed_by").eq("session_id", s.id).single();
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return (data.viewed_by as string | null) ?? null;
}

/** The view this request comes from (its id in view_as_sessions), or null: for the logs, which name both people. */
export async function viewOf(req: Request): Promise<string | null> {
  const s = await seen(req).catch(() => null);
  return s?.who ? s.id : null;
}

/** Who was at the keyboard, and in whose account, for entries written during a view (lib/auditLog.ts, lib/schoolChangeLog.ts). */
export async function viewNames(ids: string[]): Promise<Map<string, { helper: string; account: string }>> {
  const out = new Map<string, { helper: string; account: string }>();
  if (!ids.length) return out;
  const { data: views } = await supabaseAdmin.from("view_as_sessions").select("session_id, viewed_by, user_id").in("session_id", [...new Set(ids)]);
  const people = [...new Set((views ?? []).flatMap((v) => [v.viewed_by, v.user_id]).filter((x): x is string => !!x))];
  if (!people.length) return out;
  const { data: names } = await supabaseAdmin.from("profiles").select("id, first_name, last_name, email").in("id", people);
  const nameOf = new Map((names ?? []).map((p) => [p.id as string, [p.first_name, p.last_name].filter(Boolean).join(" ") || String(p.email ?? "")]));
  for (const v of views ?? []) out.set(v.session_id as string, { helper: nameOf.get(v.viewed_by as string) ?? "", account: nameOf.get(v.user_id as string) ?? "" });
  return out;
}

/**
 * Does this request come from a view that is over? Its token would otherwise
 * go on working here until it runs out (up to an hour): tokens are checked by
 * their signature, not by asking Supabase Auth whether the sign-in still
 * exists. Read afresh for a change. Throws when it can't tell (not when the
 * table isn't there yet: then nothing is a view).
 */
export async function viewIsOver(req: Request): Promise<boolean> {
  const isWrite = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
  try {
    return (await seen(req, isWrite))?.ended === true;
  } catch (err) {
    if (noTable(err as { code?: string })) return false;
    throw err;
  }
}

/** view-as-credentials.sql hasn't been run: nothing to end. */
const notThere = (e: { code?: string } | null) => !!e && ["PGRST202", "42883", "42P01", "PGRST205"].includes(e.code ?? "");

/** Ends every view of this person's account (they are changing their e-mail, which no view may see through). */
export async function endViewsOf(userId: string): Promise<number> {
  const { data, error } = await supabaseAdmin.rpc("end_view_sign_ins", { p_user: userId });
  if (error && !notThere(error)) throw new Error(error.message);
  return Number(data ?? 0);
}

/** Ends the views left open for too long. For the scheduled work (lib/scheduledJobs.ts). */
export async function endAbandonedViews(): Promise<number> {
  const { data, error } = await supabaseAdmin.rpc("end_view_sign_ins", { p_older_than: `${VIEW_AS_MAX_HOURS} hours` });
  if (error && !notThere(error)) throw new Error(error.message);
  return Number(data ?? 0);
}
