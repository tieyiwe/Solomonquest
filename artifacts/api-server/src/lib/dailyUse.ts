import { outsideRequest } from "./dbFailures";
import { logger } from "./logger";
import { supabaseAdmin } from "./supabase";

/**
 * What a day's allowance has left (daily-limits.sql). Counted in the database,
 * so several servers share one count and the last place is given once. Days
 * are UTC days. When the count can't be read (or the SQL file hasn't been
 * run), the answer is null and the caller goes on as if there were no limit.
 */
export type DailyKind = "invitations" | "translation";

interface Use {
  schoolId: string;
  /** Null: the whole school's. */
  userId?: string | null;
  kind: DailyKind;
}

/** Takes up to `want` of what is left of `limit` today; says how much was given. */
export async function takeDaily(u: Use, want: number, limit: number): Promise<number | null> {
  if (!want) return 0;
  try {
    const { data, error } = await outsideRequest(async () =>
      await supabaseAdmin.rpc("sq_take_daily", { p_school: u.schoolId, p_user: u.userId ?? null, p_kind: u.kind, p_want: want, p_limit: limit }));
    if (!error) return Number(data ?? 0);
    logger.warn({ err: error.message, kind: u.kind }, "[daily] could not count; nothing is held back");
  } catch (err) {
    logger.warn({ err, kind: u.kind }, "[daily] could not count; nothing is held back");
  }
  return null;
}

/** Gives back what was taken and not used. */
export async function giveBackDaily(u: Use, amount: number): Promise<void> {
  if (amount > 0) await takeDaily(u, -amount, 0);
}

/** How much of today's is used, or null when it can't be read. */
export async function usedDaily(u: Use): Promise<number | null> {
  try {
    const { data, error } = await outsideRequest(async () => {
      const q = supabaseAdmin.from("daily_use").select("used").eq("school_id", u.schoolId).eq("kind", u.kind).eq("day", new Date().toISOString().slice(0, 10));
      return await (u.userId ? q.eq("user_id", u.userId) : q.is("user_id", null)).maybeSingle();
    });
    if (!error) return Number((data as { used?: number } | null)?.used ?? 0);
  } catch {
    /* the same as an error */
  }
  return null;
}

/** When the next day (UTC) starts. */
export function nextUtcDay(now = Date.now()): string {
  return new Date((Math.floor(now / 86_400_000) + 1) * 86_400_000).toISOString();
}
