import { useCallback, useEffect, useRef } from "react";

/**
 * A form in steps on one address: the phone's Back button (or the browser's)
 * goes to the step before, as people expect. It used to leave the page, and
 * with it everything typed and the confirmed e-mail address.
 *
 * - `goTo(n)` moves to step n; Back and Forward do the same.
 * - `heading` goes on an element that names the step: it takes the keyboard's
 *   place when the step changes, so a screen reader says where one is (the
 *   button that was pressed is gone, and the place was lost).
 * - `unsaved`: the browser asks before a reload or closing the tab.
 *   `leaving()` first when the page itself goes elsewhere on purpose.
 */
export function useSteps<H extends HTMLElement = HTMLHeadingElement>(index: number, setIndex: (n: number) => void, unsaved: boolean) {
  const at = useRef(index);
  const furthest = useRef(index);
  const heading = useRef<H>(null);
  const left = useRef(false);

  const goTo = useCallback((n: number) => {
    const from = at.current;
    if (n === from) return;
    if (n > from) window.history.pushState({ ...window.history.state, sqStep: n }, "");
    else if (window.history.state?.sqStep === from) window.history.go(n - from);
    setIndex(n);
  }, [setIndex]);

  useEffect(() => {
    const path = window.location.pathname;
    const moved = () => {
      if (window.location.pathname !== path) return;
      // Entries from before a reload can name steps nobody has filled in now.
      const n = Math.min(Number(window.history.state?.sqStep) || 0, furthest.current);
      if (n !== at.current) setIndex(n);
    };
    window.addEventListener("popstate", moved);
    return () => window.removeEventListener("popstate", moved);
  }, [setIndex]);

  useEffect(() => {
    if (at.current === index) return;
    at.current = index;
    furthest.current = Math.max(furthest.current, index);
    // The next step starts at its top, not where the last one was scrolled to.
    window.scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, [index]);

  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (left.current) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  const leaving = useCallback(() => { left.current = true; }, []);
  return { goTo, heading, leaving };
}
