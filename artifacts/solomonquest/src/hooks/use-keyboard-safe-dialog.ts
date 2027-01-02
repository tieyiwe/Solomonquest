import { useEffect, useState, type CSSProperties } from "react";

/** Phones show dialogs as bottom sheets (see .sq-dialog in index.css). */
const SHEET_QUERY = "(max-width: 767px)";

/**
 * Keeps a dialog inside the part of the screen the on-screen keyboard leaves
 * visible. iOS Safari doesn't resize the page for the keyboard (it only
 * shrinks the "visual viewport"), so a dialog placed against the full
 * window ends up with its footer — the Submit button — under the keyboard.
 * While the keyboard is up this returns, on phones (bottom sheets), a
 * bottom offset that sits the sheet right on top of the keyboard; on larger
 * screens (centered dialogs), a top that centers it in the visible area.
 * Otherwise undefined.
 */
export function useKeyboardSafeDialogStyle(): CSSProperties | undefined {
  const [style, setStyle] = useState<CSSProperties | undefined>(undefined);

  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const covered = window.innerHeight - (vv.height + vv.offsetTop);
        // Only when something (the keyboard) hides a real part of the screen.
        if (covered < 80 && vv.offsetTop < 1) {
          setStyle(undefined);
          return;
        }
        const sheet = window.matchMedia?.(SHEET_QUERY).matches;
        setStyle(
          sheet
            ? { top: "auto", bottom: `${Math.max(0, covered)}px`, maxHeight: `${Math.max(200, vv.height - 12)}px`, paddingBottom: "1rem" }
            : { top: `${vv.offsetTop + vv.height / 2}px`, maxHeight: `${Math.max(200, vv.height - 16)}px` },
        );
      });
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);

  return style;
}
