import { useEffect, useSyncExternalStore } from "react";
import { bcp47, t } from "@/i18n";
import { isSignInPage } from "@/lib/idleLock";
import { setPasswordMinLength } from "@/lib/passwordRules";

/**
 * The platform settings the pages need (GET /api/platform/status; API:
 * lib/platformControls.ts), and what happens when the platform is closed for
 * maintenance.
 *
 * MAINTENANCE: the API answers 503 "maintenance" and has done nothing with
 * the request. It then waits here (every fetch passes afterMaintenance, called
 * by lib/viewOnly.ts) while components/MaintenanceScreen.tsx covers the page;
 * once the platform is open again it goes out by itself, so a page finishes
 * loading, a save is saved, and whatever was typed is still there.
 *  - Not on the sign-in pages: a super admin must get in to switch it off.
 *  - Not over a quiz being taken: its answers still go through, and the cover
 *    waits until it is handed in (useFinishFirst).
 */
export interface PlatformStatus {
  maintenance: { message: string; since: string | null } | null;
  registrationOpen: boolean;
  passwordMinLength: number;
  maxUploadMb: number;
  supportEmail: string | null;
}
/** As long as nothing else is known: the platform's usual rules. */
const USUAL: PlatformStatus = { maintenance: null, registrationOpen: true, passwordMinLength: 8, maxUploadMb: 10, supportEmail: null };
const FRESH_MS = 5 * 60_000;
const LOOK_EVERY_MS = 25_000;

// Before lib/viewOnly.ts wraps it: a look at the status never waits for itself.
const plainFetch: typeof fetch = typeof window !== "undefined" ? window.fetch.bind(window) : fetch;

interface View {
  status: PlatformStatus;
  /** The platform refused something: covered, unless a quiz has to be finished first. */
  closed: boolean;
}
let view: View = { status: USUAL, closed: false };
let refused = false;
const holds = new Set<symbol>();
const listeners = new Set<() => void>();
const waiting = new Set<() => void>();

function update(status = view.status): void {
  const closed = refused && !holds.size;
  if (status === view.status && closed === view.closed) return;
  view = { status, closed };
  for (const l of listeners) l();
}

let loadedAt = 0;
let loading: Promise<void> | null = null;
export function loadPlatformStatus(force = false): Promise<void> {
  if (!force && Date.now() - loadedAt < FRESH_MS) return Promise.resolve();
  loading ??= (async () => {
    try {
      const res = await plainFetch("/api/platform/status", { cache: "no-store", signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return;
      const s = (await res.json()) as Partial<PlatformStatus>;
      loadedAt = Date.now();
      const status: PlatformStatus = { ...USUAL, ...s };
      setPasswordMinLength(status.passwordMinLength);
      if (!status.maintenance) {
        refused = false;
        for (const go of [...waiting]) go();
      }
      update(status);
    } catch {
      /* what was known stays */
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** The current settings; asked for when a page needs them. */
export function usePlatformStatus(): PlatformStatus {
  useEffect(() => void loadPlatformStatus(), []);
  return usePlatformView().status;
}
export function usePlatformView(): View {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => view,
  );
}
export const uploadLimitMb = (): number => view.status.maxUploadMb;

/** While `active` (a quiz being taken) the page isn't covered. */
export function useFinishFirst(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const me = Symbol();
    holds.add(me);
    update();
    return () => {
      holds.delete(me);
      update();
    };
  }, [active]);
}

let looking: ReturnType<typeof setTimeout> | null = null;
function lookAgain(): void {
  if (looking || !refused) return;
  // Not everyone at the same moment when it opens again.
  looking = setTimeout(() => {
    looking = null;
    void loadPlatformStatus(true).then(lookAgain);
  }, LOOK_EVERY_MS + Math.random() * 10_000);
}
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (refused && document.visibilityState === "visible") void loadPlatformStatus(true);
  });
}

function opened(signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => {
      waiting.delete(go);
      reject(signal?.reason);
    };
    const go = () => {
      waiting.delete(go);
      signal?.removeEventListener("abort", stop);
      resolve();
    };
    waiting.add(go);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/** When the platform's daily limits start again (midnight UTC), on the reader's own clock. */
export const nextDayTime = (): string => new Intl.DateTimeFormat(bcp47(), { hour: "numeric", minute: "2-digit" }).format((Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000);

/** What the API says about the platform's own limits, in the reader's language and with the support address. */
const SAID: Record<string, { key: string; contact?: boolean }> = {
  maintenance: { key: "platform.refused.maintenance" },
  student_limit: { key: "platform.refused.studentLimit", contact: true },
  course_limit: { key: "platform.refused.courseLimit", contact: true },
  invitation_limit: { key: "platform.refused.invitationLimit", contact: true },
  school_limit: { key: "platform.refused.schoolLimit", contact: true },
  registration_closed: { key: "platform.refused.registrationClosed", contact: true },
  requester_school_limit: { key: "platform.refused.requesterSchoolLimit" },
  file_too_big: { key: "platform.refused.fileTooBig" },
};
export function platformRefusal(code: string | undefined): string | null {
  const s = code && Object.hasOwn(SAID, code) ? SAID[code] : null;
  if (!s) return null;
  const mail = view.status.supportEmail;
  return t(s.key, { max: `${uploadLimitMb()} MB`, time: nextDayTime() }) + (s.contact && mail ? ` ${t("platform.refused.contact", { email: mail })}` : "");
}

/** Every call to our API: `send` is the request itself. */
export async function withPlatform(input: RequestInfo | URL, init: RequestInit | undefined, send: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>): Promise<Response> {
  const own = isOwnApi(input);
  // A Request's body can be sent only once.
  const again = own && input instanceof Request ? input.clone() : input;
  const res = await send(input, init);
  if (!own || ![403, 409, 413, 503].includes(res.status)) return res;
  const body = (await res.clone().json().catch(() => null)) as { code?: string } | null;
  if (!body?.code || !Object.hasOwn(SAID, body.code)) return res;
  if (body.code !== "maintenance") {
    await loadPlatformStatus();
    return said(res, body);
  }
  refused = true;
  if (!view.status.maintenance) await loadPlatformStatus(true);
  // Open again meanwhile (or another server hadn't heard of it yet): once more, a moment later.
  if (!refused) await new Promise((r) => setTimeout(r, 1500));
  update();
  lookAgain();
  if (isSignInPage() || holds.size) return said(res, body);
  if (refused) await opened(init?.signal ?? (input instanceof Request ? input.signal : null));
  return withPlatform(again, { ...init, headers: await freshHeaders(input, init) }, send);
}

function said(res: Response, body: object & { code?: string }): Response {
  const text = platformRefusal(body.code);
  return new Response(JSON.stringify({ ...body, error: text, message: text }), { status: res.status, statusText: res.statusText, headers: { "Content-Type": "application/json" } });
}

function isOwnApi(input: RequestInfo | URL): boolean {
  try {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href);
    return url.origin === window.location.origin && /^\/api\//.test(url.pathname);
  } catch {
    return false;
  }
}

/** The same headers; a sign-in lasts an hour and is renewed, a maintenance can take longer. */
async function freshHeaders(input: RequestInfo | URL, init: RequestInit | undefined): Promise<Headers> {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  if (!headers.has("Authorization")) return headers;
  // Imported here: this file loads before the Supabase client.
  const { supabase } = await import("@/lib/supabase");
  const { data } = await supabase.auth.getSession();
  if (data.session) headers.set("Authorization", `Bearer ${data.session.access_token}`);
  return headers;
}
