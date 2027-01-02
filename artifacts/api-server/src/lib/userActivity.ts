import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";

/**
 * Presence and daily activity, recorded from the auth middleware after a
 * request is authenticated (see user-activity.sql).
 *
 *  - profiles.online_at: at most once per user every 2 minutes.
 *  - user_activity_days: today's row (UTC) at most once per user and
 *    school every 15 minutes (first call of the day inserts it, later calls move
 *    last_seen forward), through touch_user_activity().
 *
 * Everything is fire-and-forget: it never delays or fails the request.
 * If user-activity.sql isn't applied yet the error is logged once and the
 * write is retried after a cool-down, so the feature turns on by itself
 * once the migration runs.
 *
 * The throttle state lives in memory per instance (an autoscale instance
 * that restarts just writes once more), and is bounded.
 */

export const ONLINE_WRITE_INTERVAL_MS = 2 * 60_000;
export const ACTIVITY_WRITE_INTERVAL_MS = 15 * 60_000;
const MISSING_TABLE_RETRY_MS = 10 * 60_000;
const MAX_TRACKED_USERS = 20_000;

/** "Online now" = seen within this window. */
export const ONLINE_WINDOW_MS = 5 * 60_000;

const lastOnlineWrite = new Map<string, number>();
const lastActivityWrite = new Map<string, { day: string; at: number }>();
let activityUnavailableUntil = 0;
let activityUnavailableLogged = false;
let onlineErrorLogged = false;

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function bound<K, V>(m: Map<K, V>) {
  if (m.size <= MAX_TRACKED_USERS) return;
  // Drop the oldest quarter (Map keeps insertion order; re-inserted keys move to the end).
  let n = Math.floor(MAX_TRACKED_USERS / 4);
  for (const k of m.keys()) {
    m.delete(k);
    if (--n <= 0) break;
  }
}

export interface ActivityWriter {
  setOnline(userId: string, iso: string): PromiseLike<{ error: { message?: string } | null }>;
  touchDay(userId: string, schoolId: string | null, role: string | null): PromiseLike<{ error: { message?: string } | null }>;
}

const supabaseWriter: ActivityWriter = {
  setOnline: (userId, iso) => supabaseAdmin.from("profiles").update({ online_at: iso }).eq("id", userId),
  touchDay: (userId, schoolId, role) =>
    supabaseAdmin.rpc("touch_user_activity", { p_user_id: userId, p_school_id: schoolId, p_role: role }),
};

let writer: ActivityWriter = supabaseWriter;
/** Tests swap the database writer. */
export function __setActivityWriter(w: ActivityWriter | null): void {
  writer = w ?? supabaseWriter;
}
export function __resetActivityThrottle(): void {
  lastOnlineWrite.clear();
  lastActivityWrite.clear();
  activityUnavailableUntil = 0;
  activityUnavailableLogged = false;
}

/**
 * Called for every authenticated request. Returns which writes it started
 * (for tests); never throws.
 */
export function recordUserActivity(
  userId: string,
  schoolId: string | null | undefined,
  role: string | null | undefined,
  now = Date.now(),
): { online: boolean; day: boolean } {
  const started = { online: false, day: false };
  try {
    if (!userId) return started;

    const lastOnline = lastOnlineWrite.get(userId) ?? 0;
    if (now - lastOnline >= ONLINE_WRITE_INTERVAL_MS) {
      lastOnlineWrite.delete(userId);
      lastOnlineWrite.set(userId, now);
      bound(lastOnlineWrite);
      started.online = true;
      Promise.resolve(writer.setOnline(userId, new Date(now).toISOString()))
        .then(({ error }) => {
          if (error && !onlineErrorLogged) {
            onlineErrorLogged = true;
            logger.warn({ err: error.message }, "[activity] could not update profiles.online_at");
          }
        })
        .catch(() => lastOnlineWrite.delete(userId));
    }

    if (now < activityUnavailableUntil) return started;
    const day = utcDay(now);
    // Per person AND school: someone who switches school is active in the
    // new one at once. Keyed by the person alone, the school they switched to
    // was not recorded until the 15 minutes ran out (never, on a short visit).
    // And per role: someone who changes profile is active in the new one at once.
    const key = `${userId}:${schoolId ?? ""}:${role ?? ""}`;
    const last = lastActivityWrite.get(key);
    if (!last || last.day !== day || now - last.at >= ACTIVITY_WRITE_INTERVAL_MS) {
      lastActivityWrite.delete(key);
      lastActivityWrite.set(key, { day, at: now });
      bound(lastActivityWrite);
      started.day = true;
      Promise.resolve(writer.touchDay(userId, schoolId ?? null, role ?? null))
        .then(({ error }) => {
          if (!error) return;
          // Most likely user-activity.sql isn't applied: back off, log once.
          lastActivityWrite.delete(key);
          activityUnavailableUntil = Date.now() + MISSING_TABLE_RETRY_MS;
          if (!activityUnavailableLogged) {
            activityUnavailableLogged = true;
            logger.warn({ err: error.message }, "[activity] touch_user_activity failed — run user-activity.sql to enable activity tracking");
          }
        })
        .catch(() => lastActivityWrite.delete(key));
    }
  } catch {
    /* never let tracking affect a request */
  }
  return started;
}
