import { useEffect } from "react";

/**
 * Notes and the assistant share one spot on screen: opening one panel asks
 * the other (and the phone dock) to close.
 */
export function announceDockPanel(id: string) {
  window.dispatchEvent(new CustomEvent("sq-dock-open", { detail: id }));
}
export function useDockPanelSync(id: string, close: () => void) {
  useEffect(() => {
    const onOpen = (e: Event) => {
      if ((e as CustomEvent).detail !== id) close();
    };
    window.addEventListener("sq-dock-open", onOpen);
    return () => window.removeEventListener("sq-dock-open", onOpen);
  }, [id, close]);
}

/** Panel placement per dock: under the top bar (tablet/desktop) or a bottom sheet (phone). */
export const DOCK_PANEL_CLASS = {
  header:
    "fixed z-50 right-4 lg:right-6 top-[calc(4.5rem+0.5rem)] w-[min(24rem,calc(100vw-2rem))] h-[min(600px,calc(100dvh-6rem))] rounded-2xl",
  dock:
    "fixed z-50 bottom-0 right-0 w-full h-[85dvh] pb-[env(safe-area-inset-bottom,0px)] rounded-t-2xl",
} as const;
