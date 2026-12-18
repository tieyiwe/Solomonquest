import { useEffect } from "react";
import { useLocation } from "wouter";

/** "rgb(a)(r, g, b[, a])" -> "#rrggbb" (alpha dropped), or null. */
export function rgbToHex(rgb: string): string | null {
  const m = rgb.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/);
  if (!m) return null;
  if (m[4] !== undefined && Number(m[4]) < 0.5) return null;
  return "#" + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("");
}

function currentBarColor(): string | null {
  // The app bar of a signed-in page, else the page's own background.
  const bar = document.querySelector<HTMLElement>(".sq-app-bar");
  const fromBar = bar ? rgbToHex(getComputedStyle(bar).backgroundColor) : null;
  if (fromBar) return fromBar;
  for (const el of [document.querySelector("#root > *"), document.body]) {
    if (!el) continue;
    const c = rgbToHex(getComputedStyle(el as Element).backgroundColor);
    if (c) return c;
  }
  return null;
}

/**
 * Keeps <meta name="theme-color"> (the phone's status bar / installed app
 * title bar) the same colour as the top app bar: light or dark, the school's
 * branding, and public pages' paper background. Re-checked on navigation
 * and whenever the light/dark class or the school theme changes.
 */
export function ThemeColorSync() {
  const [location] = useLocation();

  useEffect(() => {
    let frame = 0;
    const apply = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const color = currentBarColor();
        if (!color) return;
        let meta = document.querySelector('meta[name="theme-color"]');
        if (!meta) {
          meta = document.createElement("meta");
          meta.setAttribute("name", "theme-color");
          document.head.appendChild(meta);
        }
        if (meta.getAttribute("content") !== color) meta.setAttribute("content", color);
      });
    };
    apply();
    // Lazy pages paint a moment after navigation.
    const late = window.setTimeout(apply, 400);
    const obs = new MutationObserver(apply);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    obs.observe(document.head, { childList: true });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(late);
      obs.disconnect();
    };
  }, [location]);

  return null;
}
