import { useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { PRESENCE_PING_MS } from "@/components/chat/format";
import { isUserActive, onActivityChange } from "@/lib/userActivity";
import { isInsideSchool } from "@/lib/viewOnly";

/**
 * The app's one presence heartbeat: PUT /api/users/me/online every 4 minutes
 * while the user is signed in and the tab is visible (paused when hidden, so
 * a tab left open overnight doesn't wake the usage-billed API). The API also
 * records presence on every authenticated request, so this only matters for
 * a tab that is open but idle. One ping goes out when the tab comes back,
 * unless one went out less than a minute ago. It also pauses after 15
 * minutes without any input (a visible tab nobody is using), so an idle
 * screen lets the server sleep, and pings again on the next input.
 *
 * An admin's or staff member's ping also says which page they are on, and
 * goes out when they open another one: a super admin assisting the school
 * sees who is working where (components/assist/AssistLive.tsx).
 */
export function PresenceHeartbeat(): null {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const sharesPage = user?.role === "admin" || user?.role === "staff";
  const [path] = useLocation();
  const pingNow = useRef<(() => void) | null>(null);

  useEffect(() => {
    // A "View school" or School assist tab isn't anyone being present in that school.
    if (!userId || isInsideSchool()) return;
    let last = 0;
    let iv: ReturnType<typeof setInterval> | null = null;
    const ping = async () => {
      if (!isUserActive()) return;
      last = Date.now();
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.access_token) return;
        await fetch("/api/users/me/online", { method: "PUT", headers: { Authorization: `Bearer ${session.access_token}`, ...(sharesPage ? { "Content-Type": "application/json" } : {}) }, ...(sharesPage ? { body: JSON.stringify({ page: window.location.pathname }) } : {}) });
      } catch {
        /* offline: try again next beat */
      }
    };
    pingNow.current = () => { if (document.visibilityState !== "hidden") void ping(); };
    const start = () => {
      if (iv) return;
      if (Date.now() - last > 60_000) void ping();
      iv = setInterval(() => void ping(), PRESENCE_PING_MS);
    };
    const stop = () => {
      if (iv) clearInterval(iv);
      iv = null;
    };
    const onVisibility = () => (document.visibilityState === "hidden" ? stop() : start());
    // Coming back after being idle: ping now rather than at the next beat.
    const offActivity = onActivityChange(() => {
      if (document.visibilityState !== "hidden" && isUserActive() && Date.now() - last > 60_000) void ping();
    });
    if (document.visibilityState !== "hidden") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      pingNow.current = null;
      stop();
      offActivity();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [userId, sharesPage]);

  // A new page, once they stay on it for a moment.
  const shown = useRef(path);
  useEffect(() => {
    if (!sharesPage || shown.current === path) return;
    const timer = setTimeout(() => {
      shown.current = path;
      pingNow.current?.();
    }, 1500);
    return () => clearTimeout(timer);
  }, [path, sharesPage]);

  return null;
}
