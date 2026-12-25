import { useCallback, useEffect, useRef, useState } from "react";
import { apiJson } from "@/lib/apiClient";
import { HELPED_EVENT, helpedSession, isHelping, setHelpedSession } from "@/lib/helpSession";

export interface HelpAction { id: number; at: string; area: string; verb: string; /** Broke off with a server error: part of it may be saved. */ failed?: boolean }
export interface Watch {
  status: "pending" | "accepted" | "active" | "ended";
  endedReason?: string | null;
  expiresAt?: string;
  helperHere?: boolean;
  /** False: their screen isn't arriving, so they can open and change nothing. */
  picture?: boolean;
  frames: { id: number; body: string }[];
  grants: { area: string; status: "asked" | "allowed" | "refused" }[];
  actions: HelpAction[];
}

/** The id of the session in which this person is being helped, on this device (any tab), or null. */
export function useHelpedId(): string | null {
  const [id, setId] = useState<string | null>(() => (isHelping() ? null : helpedSession()));
  useEffect(() => {
    if (isHelping()) return;
    const read = () => setId(helpedSession());
    window.addEventListener(HELPED_EVENT, read);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener(HELPED_EVENT, read);
      window.removeEventListener("storage", read);
    };
  }, []);
  return id;
}

/** True once `now` has been true for `ms`: a gap of a second or two isn't worth a word. */
export function useLasting(now: boolean, ms = 4000): boolean {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (!now) {
      setLasting(false);
      return;
    }
    const timer = setTimeout(() => setLasting(true), ms);
    return () => clearTimeout(timer);
  }, [now, ms]);
  return lasting;
}

/**
 * Follows the session while it runs: `picture` for the live screen (about
 * once a second), otherwise only what the bar needs. Asking is also what
 * tells the server the person is there; when it stops, so does the helper.
 */
export function useWatch(id: string | null, picture: boolean): { watch: Watch | null; offline: boolean; refresh: () => void } {
  const [watch, setWatch] = useState<Watch | null>(null);
  const [offline, setOffline] = useState(false);
  const upTo = useRef(0);
  const kick = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!id) {
      setWatch(null);
      return;
    }
    let over = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let fails = 0;
    let asked = 0;
    upTo.current = 0;
    const tick = async () => {
      clearTimeout(timer);
      const mine = ++asked;
      let wait = picture ? 900 : 3000;
      try {
        const w = await apiJson<Watch>(`/api/help/sessions/${id}/watch?${picture ? `after=${upTo.current}` : "frames=0"}`);
        if (over || mine !== asked) return;
        fails = 0;
        setOffline(false);
        setWatch(w);
        if (w.frames.length) upTo.current = Math.max(upTo.current, w.frames[w.frames.length - 1].id);
        if (w.status === "ended") {
          if (helpedSession() === id) setHelpedSession(null);
          return;
        }
      } catch (err) {
        if (over || mine !== asked) return;
        const status = (err as { status?: number }).status;
        if (status === 404 || status === 403) {
          if (helpedSession() === id) setHelpedSession(null);
          return;
        }
        fails++;
        setOffline(true);
        wait = Math.min(15_000, 1000 * 2 ** fails);
      }
      timer = setTimeout(() => void tick(), wait);
    };
    kick.current = () => void tick();
    void tick();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [id, picture]);
  const refresh = useCallback(() => kick.current(), []);
  return { watch, offline, refresh };
}
