import { useRef, useState } from "react";

/** What had the focus when the dialog opened; for a menu item, the button of its menu (the item is gone by then). */
function openerOf(el: Element | null): HTMLElement | null {
  if (!(el instanceof HTMLElement) || el === document.body) return null;
  const menu = el.closest("[role=menu]");
  const button = menu?.getAttribute("aria-labelledby");
  return (button ? document.getElementById(button) : null) ?? el;
}

/**
 * Where the focus goes when a dialog closes. Radix only gives it back to a
 * <DialogTrigger>; most of our dialogs are opened by a button's onClick, and
 * the keyboard (or screen reader) then started over at the top of the page.
 */
export function useReturnFocus(own?: (e: Event) => void) {
  const opener = useRef<HTMLElement | null>(null);
  return {
    opener,
    onCloseAutoFocus: (e: Event) => {
      own?.(e);
      const el = opener.current;
      if (e.defaultPrevented || !el?.isConnected) return;
      e.preventDefault();
      el.focus({ preventScroll: true });
    },
  };
}

/** Inside the content, so it is read as the dialog opens, before a field with autoFocus takes the focus. */
export function RememberOpener({ opener }: { opener: { current: HTMLElement | null } }) {
  useState(() => { opener.current = openerOf(document.activeElement); });
  return null;
}
