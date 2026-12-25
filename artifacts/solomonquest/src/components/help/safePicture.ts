/**
 * What the helper's browser sent is drawn on the watcher's screen. An address
 * in it would be fetched by the WATCHER's browser: whoever owns that address
 * would learn the watcher's IP address and that they are watching. So the
 * picture only ever loads from this app and its own storage, twice over:
 *  - the frame gets a Content-Security-Policy before anything is drawn in it
 *    (it stays with the document when the replayer rewrites its contents);
 *  - other addresses are taken out of each parcel first, so a browser that
 *    treats that rule differently has nothing to load either.
 */
const STORAGE = (() => {
  try {
    return `${new URL(import.meta.env.VITE_SUPABASE_URL as string).origin}/storage/v1/`;
  } catch {
    return null;
  }
})();
/** Shown where a picture from elsewhere was. */
const BLANK = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 4 3'%3E%3Cpath fill='%23cbd5e1' d='M0 0h4v3H0z'/%3E%3C/svg%3E";

export function lockFrame(doc: Document | null | undefined): void {
  if (!doc) return;
  const own = [window.location.origin, STORAGE].filter(Boolean).join(" ");
  const meta = doc.createElement("meta");
  meta.httpEquiv = "Content-Security-Policy";
  meta.content = `default-src 'none'; img-src ${own} data: blob:; font-src ${own} data:; style-src ${own} 'unsafe-inline'; base-uri 'none'; form-action 'none'`;
  (doc.head ?? doc.documentElement)?.prepend(meta);
}

function ours(raw: string): boolean {
  const v = raw.trim();
  if (/^(data|blob):/i.test(v) || v.startsWith("#")) return true;
  try {
    const u = new URL(v, window.location.origin);
    return u.origin === window.location.origin || (!!STORAGE && u.href.startsWith(STORAGE));
  } catch {
    return false;
  }
}

function cleanCss(s: string): string {
  if (!/url\(|@import|image-set\(/i.test(s)) return s;
  return s
    .replace(/@import[^;]*(;|$)/gi, "")
    .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi, (all, a?: string, b?: string, c?: string) => (ours(a ?? b ?? c ?? "") ? all : `url("${BLANK}")`))
    .replace(/image-set\([^;}]*/gi, (all) => (/["'][^"']*["']/.test(all) && [...all.matchAll(/["']([^"']*)["']/g)].some((m) => !ours(m[1])) ? "none" : all));
}

/** Only shown or typed, never fetched. */
const TEXT = new Set(["value", "text", "placeholder", "title", "alt", "aria-label"]);
const NAMES_AN_ADDRESS = /^\s*([a-z][a-z0-9+.-]*:|[\\/]{2})/i;

function clean(v: unknown, key: string, tag: string): unknown {
  if (typeof v === "string") {
    if (TEXT.has(key) || (tag === "a" && key === "href")) return v;
    if (/srcset$/i.test(key)) return v.split(/,\s+/).every((x) => ours(x.trim().split(/\s+/)[0])) ? v : "";
    if (key !== "textContent" && NAMES_AN_ADDRESS.test(v) && /^(src|href|xlink:href|poster|data|background|action|rr_dataURL|rr_src)$/i.test(key) && !ours(v)) return /^(src|poster|background|rr_dataURL|rr_src)$/i.test(key) ? BLANK : "";
    return cleanCss(v);
  }
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) v[i] = clean(v[i], key, tag);
    return v;
  }
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const name = typeof o.tagName === "string" ? o.tagName.toLowerCase() : tag;
    const attributes = o.attributes as Record<string, unknown> | undefined;
    // Where addresses start from, and where the frame goes: never the helper's to say.
    if (attributes && !Array.isArray(attributes) && (name === "base" || name === "meta")) o.attributes = {};
    for (const k of Object.keys(o)) o[k] = clean(o[k], k, name);
  }
  return v;
}

/** One recorded event, fit to draw; null for the kinds that only fetch (drawings and fonts, which the helper's tab never sends). */
export function safeEvent<T extends { type: number; data: object }>(e: T): T | null {
  const source = (e.data as { source?: number } | null)?.source;
  if (e.type === 3 && (source === 9 || source === 10)) return null;
  return clean(e, "", "") as T;
}
