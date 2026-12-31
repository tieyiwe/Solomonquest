import "@/lib/apiLanguage"; // before the window.fetch kept below
import { toast } from "sonner";
import { t } from "@/i18n";
import { waitForUnlock } from "@/lib/idleLock";
import { withPlatform } from "@/lib/platformStatus";
import { getHelpState, HELP_HEADER, helpFetch, isHelping } from "@/lib/helpSession";

/**
 * "View school (read only)" and "School assist" in this tab (API: lib/viewSession.ts).
 *
 * The platform console starts a short-lived viewing session for one school
 * and this tab keeps its token in sessionStorage (so other tabs, and the
 * account's normal use, are untouched). While it is set:
 *  - every call to /api from this tab carries it (X-View-Session), so the
 *    API answers as that school's read-only admin and refuses every change
 *    (403 view_only) — the server is the guard, not this file;
 *  - writes this tab would send straight to Supabase (storage uploads and
 *    removals, table writes) are refused here, since they never reach the API;
 *  - a refused change shows the translated read-only message (as the
 *    request's error, and once as a notice);
 *  - when the API says the session is over (expired, ended, permission
 *    removed), the tab leaves the view and goes back to the console.
 *
 * School assist (a super admin helping a school) works the same way with its
 * own header, X-Assist-Session: the API answers as that school's admin and
 * changes go through, also those sent straight to storage.
 *
 * Installed by main.tsx before anything else, so every fetch() in the app
 * (generated client, apiJson, authedApi, raw fetch, supabase-js) goes
 * through it.
 */

const KEY = "sq_view_school";
const FLASH_KEY = "sq_view_flash";
export const VIEW_HEADER = "X-View-Session";
export const ASSIST_HEADER = "X-Assist-Session";

export interface ViewState {
  token: string;
  schoolId: string;
  schoolName: string;
  expiresAt: string;
  archived?: boolean;
  suspended?: boolean;
  /** School assist: changes allowed. Absent: read-only. */
  assist?: boolean;
}

export function getViewState(): ViewState | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as ViewState;
    return typeof v?.token === "string" && typeof v.schoolId === "string" ? v : null;
  } catch {
    return null;
  }
}

/** True while this tab views a school read-only. */
export function isViewOnly(): boolean {
  const v = getViewState();
  return v !== null && v.assist !== true;
}

/** True while this tab is inside a school from the console (read-only, or School assist), or in the account of someone being helped: nobody's own visit. */
export function isInsideSchool(): boolean {
  return getViewState() !== null || isHelping();
}

const headerOf = (v: ViewState) => (v.assist === true ? ASSIST_HEADER : VIEW_HEADER);

function setViewState(v: ViewState | null): void {
  try {
    if (v) sessionStorage.setItem(KEY, JSON.stringify(v));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* storage blocked: the view simply doesn't start */
  }
}

/** Drops this tab's view without asking the API (sign-in, sign-out, an ended session). */
export function clearViewState(): void {
  setViewState(null);
}

/** A message for the console to show after the tab left a view on its own (expired, ended). */
export function takeViewFlash(): string | null {
  try {
    const code = sessionStorage.getItem(FLASH_KEY);
    sessionStorage.removeItem(FLASH_KEY);
    if (!code) return null;
    if (code.startsWith("assist:")) return code === "assist:view_not_allowed" ? t("superAdmin.assist.endedNotAllowed") : t("superAdmin.assist.ended");
    return code === "view_not_allowed" ? t("superAdmin.viewOnly.endedNotAllowed") : t("superAdmin.viewOnly.endedExpired");
  } catch {
    return null;
  }
}

const nativeFetch: typeof fetch = typeof window !== "undefined" ? window.fetch.bind(window) : fetch;

async function bearer(): Promise<string | null> {
  // Imported lazily: this module loads before the Supabase client.
  const { supabase } = await import("@/lib/supabase");
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

/**
 * Starts viewing `schoolId` read-only in this tab and opens its admin
 * dashboard. Throws with a translated message when the API refuses.
 */
export async function startViewOnly(schoolId: string): Promise<void> {
  return openSchool(schoolId, false);
}

/** Starts School assist for `schoolId` in this tab (super admins only) and opens its admin dashboard, changes allowed. */
export async function startAssist(schoolId: string): Promise<void> {
  return openSchool(schoolId, true);
}

async function openSchool(schoolId: string, assist: boolean): Promise<void> {
  const token = await bearer();
  if (!token) throw new Error(t("ui.lib.notSignedIn"));
  const res = await nativeFetch(`/api/super-admin/schools/${encodeURIComponent(schoolId)}/${assist ? "assist" : "view"}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: "{}",
  });
  const body = (await res.json().catch(() => ({}))) as {
    token?: string;
    expiresAt?: string;
    school?: { id: string; name: string; archived?: boolean; suspended?: boolean };
    error?: string;
    code?: string;
  };
  if (!res.ok || !body.token || !body.school) {
    if (body.code === "setup_missing") throw new Error(assist ? t("superAdmin.assist.setupMissing") : t("superAdmin.viewOnly.setupMissing"));
    if (body.code === "school_archived") throw new Error(t("superAdmin.assist.archived"));
    if (res.status === 403) throw new Error(assist ? t("superAdmin.assist.notAllowed") : t("superAdmin.viewOnly.notAllowed"));
    throw new Error(body.error || t("superAdmin.viewOnly.startFailed"));
  }
  setViewState({
    token: body.token,
    schoolId: body.school.id,
    schoolName: body.school.name,
    expiresAt: body.expiresAt ?? "",
    archived: !!body.school.archived,
    suspended: !!body.school.suspended,
    ...(assist ? { assist: true } : {}),
  });
  // A full load: nothing cached from the console carries over into the view.
  window.location.href = "/dashboard/admin";
}

/** Ends this tab's view session with the API (recorded there) and forgets it; stays on the page. */
export async function exitViewOnlyQuietly(): Promise<void> {
  const v = getViewState();
  if (!v) return;
  try {
    const token = await bearer();
    await nativeFetch("/api/super-admin/view/end", {
      method: "POST",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), [headerOf(v)]: v.token, "Content-Type": "application/json" },
      body: "{}",
    });
  } catch {
    /* offline: the session still expires on its own */
  }
  clearViewState();
}

/** Ends the view (the API records it) and goes back to the platform console. */
export async function exitViewOnly(): Promise<void> {
  await exitViewOnlyQuietly();
  window.location.href = "/super_admin";
}

function urlOf(input: RequestInfo | URL): URL | null {
  try {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return new URL(href, window.location.href);
  } catch {
    return null;
  }
}

const supabaseOrigin = (() => {
  try {
    return new URL(import.meta.env.VITE_SUPABASE_URL as string).origin;
  } catch {
    return null;
  }
})();

const SESSION_OVER = new Set(["view_session_invalid", "view_session_expired", "view_not_allowed"]);
let leaving = false;

function refused(): Response {
  // Said once on screen whatever the page does with the error (some pages
  // show only a generic "couldn't save"); one toast id, so never a pile.
  // A moment later, so it lands on top of the page's own error toast.
  setTimeout(() => toast.info(t("superAdmin.viewOnly.refused"), { id: "view-only-refused" }), 150);
  return new Response(JSON.stringify({ error: t("superAdmin.viewOnly.refused"), message: t("superAdmin.viewOnly.refused"), code: "view_only", statusCode: "403" }), {
    status: 403,
    statusText: "Forbidden",
    headers: { "Content-Type": "application/json" },
  });
}

/** "View as" someone, ended by the server: back to one's own account (lib/impersonation.ts). */
async function whenViewIsOver(res: Response, input: RequestInfo | URL, init: RequestInit | undefined): Promise<void> {
  const body = (await res.json().catch(() => null)) as { code?: string } | null;
  if (body?.code && body.code !== "view_over") return;
  const sent = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get("Authorization");
  if (!sent) return;
  const { getOriginSession, leaveEndedView, viewStartedElsewhere } = await import("@/lib/impersonation");
  const token = sent.replace(/^Bearer /i, "");
  await leaveEndedView(token, body?.code === "view_over");
  if (!body?.code && !getOriginSession()) await endedSignIn(token, viewStartedElsewhere);
}

let askedAt = 0;
/**
 * One's own sign-in is refused: the account was deleted, or its sign-ins were
 * ended on another device. The page said "This didn't load. Try again" to that
 * person for up to an hour, until the sign-in was due to be renewed. When the
 * sign-in service refuses it as well, and won't renew it, this browser is
 * signed out and told why. With no connection, or a renewal, nothing changes.
 */
async function endedSignIn(token: string, viewed: (userId: string | undefined) => unknown): Promise<void> {
  if (Date.now() - askedAt < 60_000) return;
  askedAt = Date.now();
  const { supabase } = await import("@/lib/supabase");
  const stored = async () => (await supabase.auth.getSession().catch(() => null))?.data.session;
  const refused = (e: { status?: number; name?: string } | null | undefined) => !!e && (e.name === "AuthSessionMissingError" || [400, 401, 403].includes(e.status ?? 0));
  const now = await stored();
  if (!now || now.access_token !== token || viewed(now.user?.id)) return;
  if (!refused((await supabase.auth.getUser(token).catch(() => null))?.error)) return;
  if (!refused((await supabase.auth.refreshSession().catch(() => null))?.error)) return;
  // Renewed or replaced meanwhile by another tab: that one counts.
  const left = await stored();
  if (left && left.access_token !== token) return;
  if (left) await supabase.auth.signOut({ scope: "local" }).catch(() => {});
  const { toast } = await import("sonner");
  toast.info(t("auth.endedElsewhere"), { duration: 15000 });
}

/** Wraps window.fetch for viewing tabs (see the comment at the top). Idempotent. */
export function installViewOnlyFetch(): void {
  if (typeof window === "undefined" || (window as { __sqViewFetch?: boolean }).__sqViewFetch) return;
  (window as { __sqViewFetch?: boolean }).__sqViewFetch = true;
  const send = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    // Locked (lib/idleLock.ts): it goes out once the password was entered.
    const waiting = waitForUnlock(input, init, supabaseOrigin);
    if (waiting) return waiting;
    const help = getHelpState();
    if (help) return helpFetch(help, input, init, nativeFetch);
    const v = getViewState();
    if (!v) {
      const res = await nativeFetch(input, init);
      if (res.status === 401 && /^\/api\//.test(urlOf(input)?.pathname ?? "")) void whenViewIsOver(res.clone(), input, init);
      return res;
    }
    const url = urlOf(input);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (url && url.origin === window.location.origin && /^\/api\//.test(url.pathname)) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      headers.set(headerOf(v), v.token);
      const res = await nativeFetch(input, { ...init, headers });
      if (res.status !== 403) return res;
      const body = (await res.clone().json().catch(() => null)) as { code?: string } | null;
      if (body?.code === "view_only") return refused();
      if (body?.code === "assist_own_account") {
        const said = t("superAdmin.assist.ownAccount");
        return new Response(JSON.stringify({ error: said, message: said, code: "assist_own_account", statusCode: "403" }), { status: 403, statusText: "Forbidden", headers: { "Content-Type": "application/json" } });
      }
      if (body?.code && SESSION_OVER.has(body.code) && !leaving) {
        leaving = true;
        clearViewState();
        try {
          sessionStorage.setItem(FLASH_KEY, v.assist ? `assist:${body.code}` : body.code);
        } catch {
          /* no flash */
        }
        window.location.href = "/super_admin";
      }
      return res;
    }
    // Writes this tab would make straight to Supabase never reach the API's guard.
    // (School assist may upload: storage lets a super admin manage any school's files.)
    if (v.assist !== true && url && supabaseOrigin && url.origin === supabaseOrigin && method !== "GET" && method !== "HEAD" && /^\/(storage|rest)\/v1\//.test(url.pathname)) {
      return refused();
    }
    return nativeFetch(input, init);
  };
  // Closed for maintenance: it waits and goes out again (lib/platformStatus.ts).
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => withPlatform(input, init, send);
  // Uploads with a progress bar use XMLHttpRequest, which fetch() above never
  // sees: from such a tab they went out as this account's own (a helper's
  // file in the helper's name, a viewer's change past the read-only guard).
  const open = XMLHttpRequest.prototype.open as (this: XMLHttpRequest, ...args: unknown[]) => void;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
    open.apply(this, args);
    const url = urlOf(String(args[1]));
    if (!url || url.origin !== window.location.origin || !/^\/api\//.test(url.pathname)) return;
    const help = getHelpState();
    const v = getViewState();
    if (help) this.setRequestHeader(HELP_HEADER, help.token);
    else if (v) this.setRequestHeader(headerOf(v), v.token);
  } as typeof XMLHttpRequest.prototype.open;
}

installViewOnlyFetch();
