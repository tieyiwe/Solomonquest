import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { t } from "@/i18n";

/**
 * "Typing…" over a PRIVATE Supabase Realtime broadcast channel,
 * `typing:<channelId>`. Joining and sending are authorised by the
 * realtime.messages RLS policies in chat-typing.sql (members of that chat
 * channel only), so a channel id alone is not enough to watch who types.
 *
 * If the join is refused (policies not installed, Realtime Authorization
 * unavailable) the indicator turns itself off for the rest of the page's
 * life — silently: no errors, no toasts.
 */

export interface Typer {
  userId: string;
  name: string;
}

const SEND_EVERY_MS = 3000;
const EXPIRE_MS = 6000;
const EVENT = "typing";

// Set after a refused join: the same policies guard every conversation, so
// don't keep retrying (and re-failing) on each one.
let unavailable = false;

export function useTyping({
  channelId,
  currentUserId,
  currentUserName,
  resolveName,
}: {
  channelId: string | null;
  currentUserId: string;
  currentUserName: string;
  /** Prefer a locally known name for a user id over the one in the payload. */
  resolveName?: (userId: string) => string | undefined;
}) {
  const [typers, setTypers] = useState<Typer[]>([]);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const readyRef = useRef(false);
  const lastSent = useRef(0);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const resolveRef = useRef(resolveName);
  resolveRef.current = resolveName;
  const meRef = useRef({ id: currentUserId, name: currentUserName });
  meRef.current = { id: currentUserId, name: currentUserName };

  const drop = useCallback((userId: string) => {
    const t = timers.current.get(userId);
    if (t) clearTimeout(t);
    timers.current.delete(userId);
    setTypers((prev) => prev.filter((x) => x.userId !== userId));
  }, []);

  useEffect(() => {
    readyRef.current = false;
    lastSent.current = 0;
    setTypers([]);
    if (!channelId || !currentUserId || unavailable) return;

    let closed = false;
    let channel: RealtimeChannel;
    try {
      channel = supabase.channel(`typing:${channelId}`, { config: { private: true, broadcast: { self: false } } });
    } catch {
      return;
    }
    channelRef.current = channel;

    channel.on("broadcast", { event: EVENT }, (msg: { payload?: unknown }) => {
      const p = (msg?.payload ?? {}) as { userId?: unknown; name?: unknown; stop?: unknown };
      if (typeof p.userId !== "string" || !p.userId || p.userId === meRef.current.id) return;
      const userId = p.userId;
      if (p.stop) {
        drop(userId);
        return;
      }
      const name =
        resolveRef.current?.(userId) ||
        (typeof p.name === "string" ? p.name.trim().slice(0, 60) : "") ||
        t("chat.typing.someone");
      setTypers((prev) => (prev.some((x) => x.userId === userId) ? prev : [...prev, { userId, name }]));
      const old = timers.current.get(userId);
      if (old) clearTimeout(old);
      timers.current.set(userId, setTimeout(() => drop(userId), EXPIRE_MS));
    });

    channel.subscribe((status) => {
      if (closed) return;
      if (status === "SUBSCRIBED") {
        readyRef.current = true;
      } else if (status === "CHANNEL_ERROR") {
        // Refused (no policy / not authorised) or broken: switch off quietly.
        // Removing the channel also stops realtime-js from re-joining it.
        unavailable = true;
        readyRef.current = false;
        closed = true;
        channelRef.current = null;
        supabase.removeChannel(channel).catch(() => {});
      } else if (status === "TIMED_OUT" || status === "CLOSED") {
        readyRef.current = false;
      }
    });

    const timerMap = timers.current;
    return () => {
      closed = true;
      readyRef.current = false;
      if (channelRef.current === channel) channelRef.current = null;
      timerMap.forEach((timer) => clearTimeout(timer));
      timerMap.clear();
      supabase.removeChannel(channel).catch(() => {});
    };
  }, [channelId, currentUserId, drop]);

  const send = useCallback((payload: Record<string, unknown>) => {
    const ch = channelRef.current;
    if (!ch || !readyRef.current) return;
    ch.send({ type: "broadcast", event: EVENT, payload }).catch(() => {});
  }, []);

  /** Call on every keystroke with text present; throttled to one send / 3s. */
  const notify = useCallback(
    () => {
      const now = Date.now();
      if (now - lastSent.current < SEND_EVERY_MS) return;
      lastSent.current = now;
      send({ userId: meRef.current.id, name: meRef.current.name });
    },
    [send]
  );

  /** Call on send, blur, or when the input becomes empty. */
  const stop = useCallback(
    () => {
      const recent = Date.now() - lastSent.current < EXPIRE_MS;
      lastSent.current = 0;
      if (recent) send({ userId: meRef.current.id, stop: true });
    },
    [send]
  );

  return { typers, notify, stop };
}

/** "Alex is typing…", "Alex and Sam are typing…", "Alex and 2 others are typing…" */
export function typingLabel(typers: Typer[]): string {
  const first = (typer: Typer) => typer.name.split(" ")[0] || typer.name;
  if (typers.length === 0) return "";
  if (typers.length === 1) return t("chat.typing.one", { name: first(typers[0]) });
  if (typers.length === 2) return t("chat.typing.two", { a: first(typers[0]), b: first(typers[1]) });
  return t("chat.typing.many", { name: first(typers[0]), count: typers.length - 1 });
}
