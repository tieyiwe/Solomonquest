import { useEffect } from "react";
import { useLocation } from "wouter";

let ctx: CanvasRenderingContext2D | null | undefined;

/**
 * The colour you actually see, as #rrggbb: `color` painted over `under`
 * (a translucent app bar over the page). Any CSS colour syntax the browser
 * computes (rgb(), color(srgb …), oklch()…) works, via a 1×1 canvas.
 */
export function visibleHex(color: string, under = "#ffffff"): string | null {
  if (!color || color === "transparent") return null;
  if (ctx === undefined) {
    try {
      const c = document.createElement("canvas");
      c.width = c.height = 1;
      ctx = c.getContext("2d", { willReadFrequently: true });
    } catch {
      ctx = null;
    }
  }
  if (!ctx) return null;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = under;
  ctx.fillRect(0, 0, 1, 1);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return "#" + [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("");
}

function currentBarColor(): string | null {
  const page = getComputedStyle(document.body).backgroundColor;
  const pageHex = visibleHex(page);
  // The app bar of a signed-in page, else the page's own background.
  const bar = document.querySelector<HTMLElement>(".sq-app-bar");
  if (bar) return visibleHex(getComputedStyle(bar).backgroundColor, pageHex ?? "#ffffff");
  const first = document.querySelector("#root > *");
  const own = first ? getComputedStyle(first).backgroundColor : "";
  return own && !/rgba\(0, 0, 0, 0\)|transparent/.test(own) ? visibleHex(own, pageHex ?? "#ffffff") : pageHex;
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
