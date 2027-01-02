import { useEffect } from "react";
import { useLocation, useSearch } from "wouter";

/**
 * Makes deep links from search (and anywhere else) land exactly:
 *  - `?tab=<value>`   selects that tab on the page (any Radix tab list whose
 *                     trigger has that value), even on pages that don't read
 *                     the parameter themselves, and on the page you're on;
 *  - `?action=<name>` presses the page's button marked data-sq-action="<name>"
 *                     (e.g. "new-course" opens the Create course sheet), then
 *                     drops the parameter so a reload doesn't press it again;
 *  - `#<id>`          scrolls to that element and focuses it if it's a field.
 * Pages load lazily, so each waits (briefly) for its target to appear.
 */
const WAIT_MS = 6000;

function waitFor<T>(find: () => T | null, cb: (el: T) => void): () => void {
  const started = Date.now();
  let timer = 0;
  const tick = () => {
    const el = find();
    if (el) return cb(el);
    if (Date.now() - started < WAIT_MS) timer = window.setTimeout(tick, 120);
  };
  tick();
  return () => window.clearTimeout(timer);
}

function visible(el: Element) {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

export function selectTab(value: string): HTMLElement | null {
  const esc = CSS.escape(value);
  const trigger = Array.from(document.querySelectorAll<HTMLElement>(`[role="tab"][id$="-trigger-${esc}"], [role="tab"][data-value="${esc}"]`)).find(visible);
  if (!trigger) return null;
  if (trigger.getAttribute("data-state") !== "active") {
    // Radix tabs switch on mousedown (and on focus); a plain click() does neither.
    trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    trigger.focus({ preventScroll: true });
  }
  return trigger;
}

export function DeepLinks() {
  const [location, navigate] = useLocation();
  const search = useSearch();

  useEffect(() => {
    const params = new URLSearchParams(search);
    const tab = params.get("tab");
    const action = params.get("action");
    const cancels: (() => void)[] = [];

    const runAction = () => {
      if (!action) return;
      cancels.push(
        waitFor(
          () => Array.from(document.querySelectorAll<HTMLElement>(`[data-sq-action="${CSS.escape(action)}"]`)).find((el) => visible(el) && !(el as HTMLButtonElement).disabled) ?? null,
          (el) => {
            el.click();
            params.delete("action");
            const rest = params.toString();
            navigate(`${location}${rest ? `?${rest}` : ""}${window.location.hash}`, { replace: true });
          },
        ),
      );
    };

    if (tab) cancels.push(waitFor(() => selectTab(tab), () => runAction()));
    else runAction();

    return () => cancels.forEach((c) => c());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location, search]);

  // #section: scroll to it (and focus a field) once it has rendered.
  useEffect(() => {
    const scrollToHash = () => {
      const id = decodeURIComponent(window.location.hash.slice(1));
      if (!id) return () => {};
      return waitFor(
        () => document.getElementById(id),
        (el) => {
          // A field or a small card in the middle; a tall section from its top (centred, its heading was off the screen).
          const tall = el.getBoundingClientRect().height > window.innerHeight * 0.6;
          el.scrollIntoView({ block: tall ? "start" : "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
          if (el.matches("input, select, textarea")) (el as HTMLElement).focus({ preventScroll: true });
        },
      );
    };
    let cancel = scrollToHash();
    const onHash = () => {
      cancel();
      cancel = scrollToHash();
    };
    window.addEventListener("hashchange", onHash);
    return () => {
      cancel();
      window.removeEventListener("hashchange", onHash);
    };
  }, [location, search]);

  return null;
}
