import { useEffect, useRef } from "react";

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

/**
 * An open panel takes the keyboard (a screen reader says its name), closes on
 * Escape and gives the keyboard back to what opened it. The page behind stays
 * usable, so Tab is free to leave. Put the ref on the panel, with tabIndex -1.
 */
export function useDockPanelKeyboard(open: boolean, close: () => void) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const el = panel.current;
    el?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      // A dialog or menu opened from the panel closes first.
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    el?.addEventListener("keydown", onKey);
    return () => {
      el?.removeEventListener("keydown", onKey);
      const at = document.activeElement;
      if ((!at || at === document.body || el?.contains(at)) && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open, close]);
  return panel;
}

/** Panel placement per dock: under the top bar (tablet/desktop) or a bottom sheet (phone). */
export const DOCK_PANEL_CLASS = {
  header:
    "fixed z-50 right-4 lg:right-6 top-[calc(4.5rem+0.5rem)] w-[min(24rem,calc(100vw-2rem))] h-[min(600px,calc(100dvh-6rem))] rounded-2xl",
  dock:
    "fixed z-50 bottom-0 right-0 w-full h-[85dvh] pb-[env(safe-area-inset-bottom,0px)] rounded-t-2xl",
} as const;
