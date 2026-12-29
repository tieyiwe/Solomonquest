import { useEffect, useRef } from "react";

/**
 * Runs `again` when the person comes back to this page: the phone was asleep
 * or in another app, the connection was gone, the browser restored the page
 * with its Back button. Live updates sent meanwhile never arrive afterwards
 * (a phone closes the socket at once), so what is on the page has to be read
 * again, quietly.
 */
export function useCameBack(again: () => void, afterMs = 3000): void {
  const latest = useRef(again);
  latest.current = again;
  useEffect(() => {
    let awaySince = document.visibilityState === "hidden" ? Date.now() : 0;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") awaySince = Date.now();
      else if (awaySince) {
        const away = Date.now() - awaySince;
        awaySince = 0;
        if (away >= afterMs) latest.current();
      }
    };
    const onOnline = () => latest.current();
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) latest.current(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    window.addEventListener("pageshow", onShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("pageshow", onShow);
    };
  }, [afterMs]);
}
