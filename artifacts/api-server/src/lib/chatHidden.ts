import { supabaseAdmin } from "./supabase";
import { must } from "./must";

/**
 * Deleting a direct conversation is for oneself only (chat-delete-for-me.sql):
 * what was in it is gone for that person, it leaves their list, and it comes
 * back with only what is written afterwards. The other person keeps
 * everything and is told nothing.
 */
export interface DirectHide {
  /** Everything up to this moment is gone for the person. */
  clearedAt: string;
  /** Off their list while nothing newer was written in it. */
  hidden: boolean;
}

type DbError = { code?: string; message: string } | null;
/** The file hasn't been run: nobody has deleted anything for themselves yet. */
const notSetUp = (e: DbError): boolean => !!e && (e.code === "42P01" || e.code === "PGRST205");

/** The caller's own deletions, by channel. Throws when they can't be read (never "nothing was deleted"). */
export async function directHides(userId: string, channelIds?: string[]): Promise<Map<string, DirectHide>> {
  let q = supabaseAdmin.from("chat_direct_hides").select("channel_id, cleared_at, hidden").eq("user_id", userId);
  if (channelIds) q = q.in("channel_id", channelIds);
  const { data, error } = await q;
  if (notSetUp(error)) return new Map();
  if (error) throw new Error(error.message);
  return new Map((data ?? []).map((r) => [r.channel_id as string, { clearedAt: r.cleared_at as string, hidden: r.hidden === true }]));
}

export async function clearedAt(channelId: string, userId: string): Promise<string | null> {
  return (await directHides(userId, [channelId])).get(channelId)?.clearedAt ?? null;
}

/** Microseconds count: two messages of the same millisecond are not the same moment. */
const micros = (iso: string): [number, number] => {
  const ms = new Date(iso).getTime();
  const frac = (/\.(\d+)/.exec(iso)?.[1] ?? "").padEnd(6, "0").slice(3, 6);
  return [ms, Number(frac)];
};
export function writtenAfter(createdAt: unknown, cleared: string | null): boolean {
  if (!cleared) return true;
  const [a, b] = [micros(String(createdAt)), micros(cleared)];
  return a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);
}

/**
 * Hides a direct conversation for one person. Cleared up to the last message
 * they had on screen (`seen`, its time; without it the newest one), never up
 * to "now": a message arriving while they delete is newer and brings it back,
 * instead of being lost without having been seen. "newer" says there is one.
 * Null when chat-delete-for-me.sql hasn't been run.
 */
export async function hideDirect(channel: { id: string; created_at: string }, userId: string, seen?: string | null): Promise<"hidden" | "newer" | null> {
  const newestUpTo = async (limit: string | null): Promise<string | null> => {
    let q = supabaseAdmin.from("chat_messages").select("created_at").eq("channel_id", channel.id);
    if (limit) q = q.lte("created_at", limit);
    return (must(await q.order("created_at", { ascending: false }).limit(1).maybeSingle())?.created_at as string | undefined) ?? null;
  };
  let cleared = (await newestUpTo(seen ?? null)) ?? channel.created_at;
  // Never back: what they deleted before stays deleted.
  const before = await clearedAt(channel.id, userId);
  if (before && !writtenAfter(cleared, before)) cleared = before;
  const { error } = await supabaseAdmin.from("chat_direct_hides").upsert(
    { channel_id: channel.id, user_id: userId, cleared_at: cleared, hidden: true, updated_at: new Date().toISOString() },
    { onConflict: "channel_id,user_id" }
  );
  if (notSetUp(error)) return null;
  if (error) throw new Error(error.message);
  const newest = await newestUpTo(null);
  return newest && writtenAfter(newest, cleared) ? "newer" : "hidden";
}

/** Back on the list (opened with "Message", or a call in it), still without what was deleted. Everyone in it when no person is given. */
export async function unhideDirect(channelId: string, userId?: string): Promise<void> {
  let q = supabaseAdmin.from("chat_direct_hides").update({ hidden: false, updated_at: new Date().toISOString() }).eq("channel_id", channelId).eq("hidden", true);
  if (userId) q = q.eq("user_id", userId);
  const { error } = await q;
  if (error && !notSetUp(error)) throw new Error(error.message);
}
