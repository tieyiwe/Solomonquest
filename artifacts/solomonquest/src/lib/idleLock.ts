import { useEffect } from "react";

/**
 * The app locks after a while without use and asks for the password again
 * (minutes: Advanced Settings, sent with /auth/me; 0 = never).
 *
 * The lock is not only a cover. Locking takes the sign-in out of this browser
 * (AuthContext), so removing the cover, reloading or opening another tab gives
 * nobody a session. What stays is the page as it was, hidden, so nothing typed
 * is lost: entering the password signs in afresh and the page carries on.
 *
 *  - Use in any tab of this browser counts for all of them.
 *  - Not in use but not idle either: a playing video, a live class, a quiz
 *    being taken, a help session being watched (useKeepAwake). For at most
 *    HOLD_MAX_MS after the last touch.
 *  - No connection: the password can't be checked, so the app carries on and
 *    locks as soon as it is back online.
 *  - While locked, requests wait (waitForUnlock, called by lib/viewOnly.ts,
 *    which wraps window.fetch): a save on its way goes out after the password.
 *
 * This file keeps the clock and the notes in storage; it knows nothing of
 * Supabase (it loads before it).
 */
const LOCK_KEY = "sq_lock";
const ACTIVE_KEY = "sq_active";
const MINUTES_KEY = "sq_idle_minutes";
const DEFAULT_MINUTES = 30;
/** The notice counts down over the last minute. */
export const WARN_SECONDS = 60;
const HOLD_MAX_MS = 4 * 60 * 60_000;
const WRITE_EVERY_MS = 5_000;

export interface LockNote {
  /** Whose password opens it: the account itself, or, from "View as", the person who was viewing. */
  userId: string;
  email: string;
  name: string;
  /** The sign-in that was taken away: never accepted again, whoever puts it back. */
  sid: string;
}
interface Active {
  at: number;
  /** The last touch by a person, as opposed to a playing video. */
  input: number;
  sid: string;
}

function read<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") as T | null;
  } catch {
    return null;
  }
}
function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** The claims of a token, unchecked: only to tell sign-ins apart. */
export function claimsOf(token: string | undefined): { sub?: string; email?: string; session_id?: string; iat?: number } {
  try {
    const part = token!.split(".")[1];
    const bytes = Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return {};
  }
}
/** One sign-in, the same however often its token is renewed. */
export function sidOf(token: string | undefined): string {
  const c = claimsOf(token);
  return c.session_id ?? `${c.sub ?? "?"}:${c.iat ?? ""}`;
}

export function readLock(): LockNote | null {
  const v = read<LockNote>(LOCK_KEY);
  return typeof v?.email === "string" && typeof v.sid === "string" && typeof v.userId === "string" ? v : null;
}
export const writeLock = (v: LockNote): boolean => write(LOCK_KEY, v);
export function removeLock(): void {
  try {
    localStorage.removeItem(LOCK_KEY);
  } catch {
    /* storage unavailable */
  }
}
export const isLockKey = (key: string | null): boolean => key === LOCK_KEY;

/** Signing in, choosing a new password: never locked, or a forgotten password could not be replaced. */
export const isSignInPage = (): boolean => /^\/auth(\/|$)/.test(window.location.pathname);

export function setIdleMinutes(v: unknown): void {
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) write(MINUTES_KEY, v);
}
/** Signed out: the next person on this device starts with nothing of the last one's. */
export function forgetClock(): void {
  try {
    localStorage.removeItem(ACTIVE_KEY);
    localStorage.removeItem(MINUTES_KEY);
  } catch {
    /* storage unavailable */
  }
}
function limitMs(): number {
  const v = read<number>(MINUTES_KEY);
  return (typeof v === "number" && v >= 0 ? v : DEFAULT_MINUTES) * 60_000;
}

function readActive(sid: string): Active {
  const v = read<Active>(ACTIVE_KEY);
  const now = Date.now();
  // Another sign-in than the one last seen here: it starts now.
  if (!v || v.sid !== sid || typeof v.at !== "number" || typeof v.input !== "number") {
    const fresh = { at: now, input: now, sid };
    write(ACTIVE_KEY, fresh);
    return fresh;
  }
  // The device's clock was put back.
  return v.at > now ? { ...v, at: now, input: Math.min(v.input, now) } : v;
}

/** Whether this sign-in was left unused for too long (also while the app was closed). */
export function leftTooLong(token: string): boolean {
  const limit = limitMs();
  return limit > 0 && navigator.onLine !== false && Date.now() - readActive(sidOf(token)).at >= limit;
}

const holds = new Set<symbol>();
/** Not idle while `active`, though nobody touches anything: a quiz being thought over, a screen being watched. */
export function useKeepAwake(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const me = Symbol();
    holds.add(me);
    return () => {
      holds.delete(me);
    };
  }, [active]);
}
function heldAwake(): boolean {
  if (holds.size) return true;
  for (const m of document.querySelectorAll<HTMLMediaElement>("video, audio")) if (!m.paused && !m.ended && (m.controls || !m.muted)) return true;
  // A live class; or a player in a frame someone clicked in (what happens inside can't be seen from here).
  if (document.querySelector('iframe[src^="https://meet.jit.si/"]')) return true;
  const el = document.activeElement;
  return el instanceof HTMLIFrameElement && /^https:/.test(el.src) && document.visibilityState === "visible";
}

/** Watches for use of this tab. `onIdle` is called when the time is up, `onWarn` with the seconds left in the last minute (null: not near). */
export function watchIdle(token: string, onIdle: () => void, onWarn: (secondsLeft: number | null) => void): () => void {
  const sid = sidOf(token);
  let seen = readActive(sid);
  let warned: number | null = null;
  let over = false;
  const warn = (v: number | null) => {
    if (v !== warned) onWarn((warned = v));
  };
  const check = () => {
    if (over) return;
    const limit = limitMs();
    if (!limit) return warn(null);
    const now = Date.now();
    // Storage only when it matters: another tab may have been in use.
    if (limit - (now - seen.at) <= (WARN_SECONDS + 5) * 1000) seen = readActive(sid);
    if (now - seen.at >= WRITE_EVERY_MS && now - seen.input < HOLD_MAX_MS && heldAwake()) {
      seen = { ...seen, at: now };
      write(ACTIVE_KEY, seen);
    }
    const left = limit - (now - seen.at);
    if (left > 0) return warn(left <= WARN_SECONDS * 1000 ? Math.ceil(left / 1000) : null);
    warn(null);
    if (navigator.onLine === false || isSignInPage()) return;
    over = true;
    onIdle();
  };
  const onInput = () => {
    const now = Date.now();
    if (over || (now - seen.at < WRITE_EVERY_MS && now - seen.input < WRITE_EVERY_MS)) return;
    const stored = readActive(sid);
    const limit = limitMs();
    // Back after too long (the device slept): the touch that woke it is not use.
    if (limit && now - stored.at >= limit && !(heldAwake() && now - stored.input < HOLD_MAX_MS)) {
      seen = stored;
      return check();
    }
    seen = { at: now, input: now, sid };
    write(ACTIVE_KEY, seen);
    check();
  };
  const inputs = ["pointerdown", "keydown", "touchstart", "wheel", "scroll", "pointermove"];
  for (const ev of inputs) window.addEventListener(ev, onInput, { passive: true, capture: true });
  // pushState/replaceState: the router says so when the page changes.
  const wakes = ["focus", "pageshow", "online", "popstate", "pushState", "replaceState"];
  for (const ev of wakes) window.addEventListener(ev, check);
  document.addEventListener("visibilitychange", check);
  const timer = window.setInterval(check, 1000);
  check();
  return () => {
    over = true;
    window.clearInterval(timer);
    for (const ev of inputs) window.removeEventListener(ev, onInput, { capture: true });
    for (const ev of wakes) window.removeEventListener(ev, check);
    document.removeEventListener("visibilitychange", check);
  };
}

// ── Requests while locked ────────────────────────────────────────────────────

let gate: { opened: Promise<string | null>; open: (token: string | null) => void } | null = null;
/** Requests wait from now on. */
export function closeGate(): void {
  if (gate) return;
  let open!: (token: string | null) => void;
  const opened = new Promise<string | null>((r) => (open = r));
  gate = { opened, open };
}
/** Lets the waiting requests go with the new sign-in; null: they are dropped, never sent. */
export function openGate(token: string | null): void {
  const g = gate;
  gate = null;
  g?.open(token);
}

const waitingReads = new Map<string, Promise<Response>>();
/**
 * Called for every fetch(): undefined when it can go out as it is. While
 * locked: the answer, once the password was entered. The same page asked for
 * again and again meanwhile (a page that polls) is asked for once.
 */
export function waitForUnlock(input: RequestInfo | URL, init: RequestInit | undefined, supabaseOrigin: string | null): Promise<Response> | undefined {
  if (!gate || isSignInPage()) return undefined;
  const g = gate;
  let url: URL;
  try {
    url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href);
  } catch {
    return undefined;
  }
  const ours = (url.origin === window.location.origin && /^\/api\//.test(url.pathname)) || (url.origin === supabaseOrigin && !url.pathname.startsWith("/auth/v1/"));
  if (!ours) return undefined;
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const send = async (stop?: AbortSignal | null): Promise<Response> => {
    const token = await g.opened;
    if (stop?.aborted) throw stop.reason;
    if (token === null) throw new TypeError("Failed to fetch");
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set("Authorization", `Bearer ${token}`);
    // Not through the gate's own wrapper again with the caller's signal: a shared read outlives one caller.
    return window.fetch(input, { ...init, headers, signal: stop ?? undefined });
  };
  let answer: Promise<Response>;
  if (method === "GET") {
    let shared = waitingReads.get(url.href);
    if (!shared) {
      shared = send().finally(() => waitingReads.delete(url.href));
      waitingReads.set(url.href, shared);
    }
    answer = shared.then((r) => r.clone());
  } else {
    answer = send(signal);
  }
  if (!signal) return answer;
  return new Promise<Response>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    answer.then(resolve, reject);
  });
}
