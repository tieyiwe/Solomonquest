/**
 * Which school this tab is showing, kept in step with the server.
 *
 * The active school is the account's (profiles.school_id): switching in one
 * tab, or on the phone, moves every tab and device. A tab still showing the
 * previous school would otherwise act in the new one under the old one's name
 * (a course created "in Alpha" landing in Beta). So:
 *
 *  - every API request carries the school this tab shows (X-SQ-School), and
 *    the API refuses one for another school (409 `school_changed`, nothing
 *    done: api-server lib/activeSchoolGuard.ts);
 *  - on that answer, or when another tab of this browser switches
 *    (BroadcastChannel), the tab drops everything it holds and starts again
 *    in the active school (components/schools/SchoolChangeWatcher.tsx).
 *
 * The same for the ROLE: someone who is several things in one school (a
 * student who also helps as staff) uses one at a time, for the whole account.
 * Requests also carry the role this tab shows (X-SQ-Role); after a switch
 * elsewhere the API answers 409 `role_changed` and the tab starts over too.
 *
 * Only requests made with the token of the person this tab shows get the
 * header (View-as and "log in to another account" swap the session first).
 */
import { t } from "@/i18n";
export const SCHOOL_HEADER = "X-SQ-School";
export const ROLE_HEADER = "X-SQ-Role";
export const SCHOOL_CHANGED_EVENT = "sq:school-changed";
export const SCHOOL_SWITCHING_EVENT = "sq:school-switching";

interface Expected {
  userId: string;
  schoolId: string | null;
  role: string | null;
}
let expected: Expected | null = null;

/** Set by AuthContext from the profile it shows (null when signed out). */
export function setExpectedSchool(userId: string | null | undefined, schoolId: string | null | undefined, role?: string | null): void {
  expected = userId ? { userId, schoolId: schoolId ?? null, role: role ?? null } : null;
}
export function getExpectedSchool(): Expected | null {
  return expected;
}

// Requests the app needs to find out where it is, or to move: never refused.
const EXEMPT = /^\/api\/(auth\/me|me\/schools|me\/active-(school|role))(\/|\?|$)/;

function tokenSubject(authorization: string | null): string | null {
  if (!authorization?.startsWith("Bearer ")) return null;
  const part = authorization.slice(7).split(".")[1];
  if (!part) return null;
  try {
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="));
    return (JSON.parse(json) as { sub?: string }).sub ?? null;
  } catch {
    return null;
  }
}

function apiPath(url: string): string | null {
  try {
    const u = new URL(url, window.location.href);
    if (u.origin !== window.location.origin || !/^\/api\//.test(u.pathname)) return null;
    return u.pathname + u.search;
  } catch {
    return null;
  }
}

let leaving: (() => void) | null = null;
/** Called while the page of the school that is being left is still there (lib/formKeeper.ts). */
export function onLeavingSchool(fn: () => void): void {
  leaving = fn;
}
function beforeLeaving(): void {
  try {
    leaving?.();
  } catch {
    /* the move goes on without it */
  }
}

let movingHere = false;
/**
 * While this tab itself brings the person into a school or a role by another
 * way than a switch (accepting an invitation), the change is not reported as
 * one made "in another tab or on another device".
 */
export function setMovingHere(on: boolean): void {
  movingHere = on;
}

let lastNotice = 0;
/** Tells the app the server's active school isn't the one this tab shows. */
export function announceSchoolChanged(activeSchoolId: string | null, reason: "server" | "other-tab", saving = false): void {
  const now = Date.now();
  if (movingHere) return;
  if (now - lastNotice < 1500) return; // one reload for a burst of refused requests
  lastNotice = now;
  beforeLeaving();
  window.dispatchEvent(new CustomEvent(SCHOOL_CHANGED_EVENT, { detail: { activeSchoolId, reason, saving } }));
}

let installed = false;
/** Wraps window.fetch once: adds X-SQ-School to this tab's API requests and spots a 409 school_changed. */
export function installSchoolHeader(): void {
  if (installed || typeof window === "undefined" || typeof window.fetch !== "function") return;
  installed = true;
  const plain = window.fetch.bind(window);
  // No connection: the browser's own words ("Failed to fetch", "Load failed")
  // were shown to people as they are, in English. Say it in their language.
  const original: typeof plain = async (input, init) => {
    try {
      return await plain(input, init);
    } catch (e) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (e instanceof TypeError && apiPath(url)) throw new TypeError(t("common.errors.network"), { cause: e });
      throw e;
    }
  };
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = apiPath(url);
    const want = expected;
    // The profile comes back from another school (changed on the phone): the page goes as soon as the app reads it.
    if (path && want?.schoolId && /^\/api\/auth\/me(\?|$)/.test(path)) {
      const res = await original(input, init);
      const me = res.ok ? ((await res.clone().json().catch(() => null)) as { id?: string; schoolId?: string | null; role?: string | null } | null) : null;
      if (me?.id === want.userId && expected === want && ((me.schoolId ?? null) !== want.schoolId || (!!want.role && !!me.role && me.role !== want.role))) beforeLeaving();
      return res;
    }
    if (!path || EXEMPT.test(path) || !want?.schoolId) return original(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (tokenSubject(headers.get("Authorization")) !== want.userId) return original(input, init);
    headers.set(SCHOOL_HEADER, want.schoolId);
    if (want.role) headers.set(ROLE_HEADER, want.role);
    const res = input instanceof Request && !init ? await original(new Request(input, { headers })) : await original(input, { ...init, headers });
    // Read before the page gets the answer: a list that couldn't be loaded turns into "try again",
    // and the choice made in it was gone before the form could be kept.
    if (res.status === 409) {
      const b = (await res.clone().json().catch(() => null)) as { code?: string; activeSchoolId?: string | null } | null;
      // (Sent before this tab itself moved on: its refusal is no news.)
      const still = expected?.userId === want.userId && expected.schoolId === want.schoolId && expected.role === want.role;
      if (still && (b?.code === "school_changed" || b?.code === "role_changed")) announceSchoolChanged(b.activeSchoolId ?? null, "server", !/^(GET|HEAD)$/i.test(init?.method ?? (input instanceof Request ? input.method : "GET")));
    }
    return res;
  };
}

// ── other tabs of this browser ───────────────────────────────────────────────
const channel: BroadcastChannel | null = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("sq-active-school") : null;

/** Tells this browser's other tabs that the account moved to another school, or to another of its roles there. */
export function broadcastSchoolSwitch(userId: string, schoolId: string, role?: string | null): void {
  try {
    channel?.postMessage({ type: "switched", userId, schoolId, role: role ?? null });
  } catch {
    /* closed channel: the server check still catches the other tabs */
  }
}

if (channel) {
  channel.onmessage = (e: MessageEvent<{ type?: string; userId?: string; schoolId?: string; role?: string | null }>) => {
    const m = e.data;
    if (m?.type !== "switched" || !expected || m.userId !== expected.userId || (m.schoolId === expected.schoolId && (!m.role || m.role === expected.role))) return;
    announceSchoolChanged(m.schoolId ?? null, "other-tab");
  };
}

/** Shows (or hides) the full-screen "Switching to …" cover while a switch is under way (`profile`: to that role, in the same school). */
export function setSwitching(schoolName: string | null, profile?: string): void {
  window.dispatchEvent(new CustomEvent(SCHOOL_SWITCHING_EVENT, { detail: { schoolName, profile } }));
}
