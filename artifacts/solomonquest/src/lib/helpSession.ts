import { toast } from "sonner";
import { t } from "@/i18n";

/**
 * Help sessions in the browser (API: lib/helpSessions.ts).
 *
 * A helper's tab keeps the session's token in sessionStorage, so it works in
 * the other person's account in this tab only. While it is set:
 *  - every call to /api from this tab carries it (X-Help-Session) next to
 *    the helper's own sign-in. The server is the guard, not this file;
 *  - what this tab would send straight to Supabase is refused here: it would
 *    go out as the helper (a file in the wrong name, the helper's own
 *    password changed on what looks like the other person's profile);
 *  - an area that needs the person's permission is announced
 *    (HELP_NEEDS_EVENT) and the bar offers to ask for it;
 *  - when the session is over the tab goes back to the helper's own account.
 *
 * Loaded through lib/viewOnly.ts, which wraps window.fetch once for both.
 */
const KEY = "sq_help_session";
/** On the device of the person being helped: a session may be running (its id), so the bar looks. */
const HELPED_KEY = "sq_help_watching";
export const HELP_HEADER = "X-Help-Session";
export const HELP_NEEDS_EVENT = "sq:help-needs";
export const HELPED_EVENT = "sq:helped";
export const HELP_PAGE = "/help-sessions";

export interface HelpState {
  id: string;
  token: string;
  /** The person being helped. */
  name: string;
}
export interface HelpNeed {
  area: string;
  /** A page couldn't be read (load it again once allowed), or a change was refused. */
  read: boolean;
}

export function getHelpState(): HelpState | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as HelpState | null;
    return typeof v?.token === "string" && typeof v.id === "string" ? v : null;
  } catch {
    return null;
  }
}
/** True in a tab that works in someone else's account through a help session. */
export const isHelping = (): boolean => getHelpState() !== null;

function dashboardFor(role: string | undefined): string {
  return role === "admin" ? "/dashboard/admin" : role === "teacher" ? "/dashboard/teacher" : role === "parent" ? "/dashboard/parent" : "/dashboard/student";
}
/** Turns this tab into the helper's tab (a full load: nothing of the helper's own account stays in it). */
export function startHelping(v: HelpState, role: string | undefined): void {
  sessionStorage.setItem(KEY, JSON.stringify(v));
  window.location.href = dashboardFor(role);
}
export function forgetHelping(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* storage blocked */
  }
}
let leaving = false;
export function backToMyself(): void {
  if (leaving) return;
  leaving = true;
  forgetHelping();
  window.location.href = HELP_PAGE;
}

export function helpedSession(): string | null {
  try {
    return localStorage.getItem(HELPED_KEY);
  } catch {
    return null;
  }
}
export function setHelpedSession(id: string | null): void {
  try {
    if (id) localStorage.setItem(HELPED_KEY, id);
    else localStorage.removeItem(HELPED_KEY);
  } catch {
    /* the Help sessions page still shows it */
  }
  window.dispatchEvent(new Event(HELPED_EVENT));
}

// (lib/apiLanguage.ts has already put the page's language under it.)
const plainFetch: typeof fetch = typeof window !== "undefined" ? window.fetch.bind(window) : fetch;

/** A call made with the helper's OWN account, from their helping tab (the session itself, never the other person's data). */
export async function ownCall<T>(path: string, json?: unknown): Promise<T> {
  const { supabase } = await import("@/lib/supabase");
  const { data } = await supabase.auth.getSession();
  const res = await plainFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(data.session ? { Authorization: `Bearer ${data.session.access_token}` } : {}) },
    body: JSON.stringify(json ?? {}),
  });
  const body = (await res.json().catch(() => ({}))) as T & { code?: string; error?: string };
  if (!res.ok) throw Object.assign(new Error(helpError(body.code) ?? body.error ?? t("ui.lib.requestFailed", { status: res.status })), { code: body.code, status: res.status });
  return body;
}

/** Ends the help session this tab works in, with a sign-in that is about to be taken away (lib/idleLock.ts). */
export async function stopHelpingWith(token: string): Promise<void> {
  const v = getHelpState();
  if (!v) return;
  await plainFetch(`/api/help/sessions/${v.id}/stop`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: "{}" }).catch(() => {});
}

const KNOWN: Record<string, string> = {
  help_never: "helpSessions.error.never",
  help_closed: "helpSessions.error.closed",
  help_paused: "helpSessions.error.paused",
  help_no_screen: "helpSessions.error.noScreen",
  help_view_as: "helpSessions.error.viewAs",
  help_permission: "helpSessions.error.permission",
  help_over: "helpSessions.error.over",
  help_busy: "helpSessions.error.busy",
  help_code_wrong: "helpSessions.error.codeWrong",
  help_code_old: "helpSessions.error.codeOld",
  help_locked: "helpSessions.error.locked",
  help_refused: "helpSessions.error.refused",
  help_off: "helpSessions.error.off",
  help_not_allowed: "helpSessions.error.notAllowed",
  already_open: "helpSessions.error.alreadyOpen",
  help_describe: "helpSessions.error.describe",
  help_shots: "helpSessions.error.shots",
  help_answered: "helpSessions.error.answered",
  help_not_done: "helpSessions.error.notDone",
  too_many: "helpSessions.error.tooMany",
  setup_missing: "helpSessions.error.setup",
};
export const helpError = (code: string | undefined): string | null => (code && KNOWN[code] ? t(KNOWN[code]) : null);

function answer(code: string, status = 403): Response {
  const said = helpError(code) ?? "";
  return new Response(JSON.stringify({ error: said, message: said, code, statusCode: String(status) }), { status, headers: { "Content-Type": "application/json" } });
}

const SUPABASE = (() => {
  try {
    return new URL(import.meta.env.VITE_SUPABASE_URL as string).origin;
  } catch {
    return null;
  }
})();
/** Asked by every page in the background: not worth a word when it's refused. */
const BACKGROUND = /^\/api\/(notifications|chat\/channels|messages\/unread-count|users\/me\/|notes|activity-log|agent|schools\/[^/]+\/stripe|admin\/assist-notice)/;

/** How long a page waits for the picture of this tab to arrive before it says it couldn't be opened. */
const PICTURE_WAIT_MS = 60_000;
let waiting: (() => void)[] = [];
/** The bar's word that the person being helped can see this tab: pages that were waiting for it load now. */
export function pictureArrived(): void {
  const go = waiting;
  waiting = [];
  for (const f of go) f();
}
const pictureOrTimeout = () =>
  new Promise<boolean>((done) => {
    const timer = setTimeout(() => done(false), PICTURE_WAIT_MS);
    waiting.push(() => {
      clearTimeout(timer);
      done(true);
    });
  });

/** fetch() in a helper's tab. */
export async function helpFetch(v: HelpState, input: RequestInfo | URL, init: RequestInit | undefined, native: typeof fetch): Promise<Response> {
  let url: URL;
  try {
    url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href);
  } catch {
    return native(input, init);
  }
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const read = method === "GET" || method === "HEAD";
  if (SUPABASE && url.origin === SUPABASE) {
    // Renewing the helper's own sign-in is the only thing that may go out.
    const own = /^\/auth\/v1\/token$/.test(url.pathname) && url.searchParams.get("grant_type") === "refresh_token";
    if (own || (read && !/^\/rest\/v1\//.test(url.pathname))) return native(input, init);
    if (!read) setTimeout(() => toast.info(t("helpSessions.error.never"), { id: "help-refused" }), 150);
    return answer("help_never");
  }
  if (url.origin !== window.location.origin || !/^\/api\//.test(url.pathname)) return native(input, init);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set(HELP_HEADER, v.token);
  let res = await native(input, { ...init, headers });
  if (res.status !== 403) return res;
  const codeOf = async () => (await res.clone().json().catch(() => null)) as { code?: string; area?: string } | null;
  let body = await codeOf();
  // The picture of this tab isn't there (yet): a page waits for it, a change is refused and said so.
  if (read && body?.code === "help_no_screen" && (await pictureOrTimeout())) {
    res = await native(input, { ...init, headers });
    if (res.status !== 403) return res;
    body = await codeOf();
  }
  if (!body?.code?.startsWith("help_")) return res;
  if (body.code === "help_over") {
    backToMyself();
    return answer("help_over");
  }
  const quiet = read && BACKGROUND.test(url.pathname);
  if (body.code === "help_permission" && body.area && !quiet) {
    window.dispatchEvent(new CustomEvent<HelpNeed>(HELP_NEEDS_EVENT, { detail: { area: body.area, read } }));
  } else if (!read && !BACKGROUND.test(url.pathname)) {
    setTimeout(() => toast.info(helpError(body.code) ?? "", { id: "help-refused" }), 150);
  }
  return answer(body.code);
}
