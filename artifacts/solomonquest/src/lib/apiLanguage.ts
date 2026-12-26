import { getLocale } from "@/i18n";

/**
 * Tells the API which language this page is in (X-SQ-Lang), and which time
 * zone (X-SQ-Zone), on every request to /api, so that what the server says
 * when something goes wrong comes in the language the person reads
 * (api-server src/i18n/errors.ts). In English nothing is sent: the server's
 * texts are in English.
 *
 * Imported before lib/viewOnly.ts and lib/helpSession.ts, which keep the
 * window.fetch they find for their own requests: this is the innermost layer,
 * under every way the app talks to the API (apiJson, authedApi, raw fetch, the
 * generated client, uploads with a progress bar).
 */
export const LANG_HEADER = "X-SQ-Lang";
export const ZONE_HEADER = "X-SQ-Zone";

function languageHeaders(url: string): [string, string][] {
  const locale = getLocale();
  if (locale === "en") return [];
  try {
    const u = new URL(url, window.location.href);
    if (u.origin !== window.location.origin || !u.pathname.startsWith("/api/")) return [];
  } catch {
    return [];
  }
  let zone = "";
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    /* no time zone: times are written in UTC */
  }
  return [[LANG_HEADER, locale], ...(zone ? [[ZONE_HEADER, zone] as [string, string]] : [])];
}

function install(): void {
  const w = window as { __sqApiLanguage?: boolean };
  if (w.__sqApiLanguage) return;
  w.__sqApiLanguage = true;
  const plain = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const extra = languageHeaders(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    if (!extra.length) return plain(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    for (const [name, value] of extra) headers.set(name, value);
    return plain(input, { ...init, headers });
  };
  const open = XMLHttpRequest.prototype.open as (this: XMLHttpRequest, ...args: unknown[]) => void;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
    open.apply(this, args);
    for (const [name, value] of languageHeaders(String(args[1]))) this.setRequestHeader(name, value);
  } as typeof XMLHttpRequest.prototype.open;
}

if (typeof window !== "undefined" && typeof window.fetch === "function") install();
