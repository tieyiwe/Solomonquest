import { supabase } from "./supabase";
import { sidOf } from "./idleLock";
import { t } from "@/i18n";

const ADMIN_SESSION_KEY = "sq_impersonation_admin_session";
const TARGET_KEY = "sq_impersonation_target";
// The session is shared by every tab of this browser, the two keys above are
// this tab's alone. This marker (no tokens: who is being viewed, and by whom)
// tells the other tabs, and this browser after the tab was closed, that the
// signed-in account is a view of someone else's: they show the banner, and
// signing out there ends only this browser's copy of that person's session.
const MARKER_KEY = "sq_impersonation_marker";

interface Marker extends ImpersonationTarget {
  originUserId: string;
  /** Whose password opens the app when it locks during the view (lib/idleLock.ts). */
  originEmail?: string;
}
/** Who started the view this browser's session is, from any tab: null when it isn't a view (or an old one that doesn't say). */
export function viewer(sessionUserId: string): { userId: string; email: string } | null {
  const m = readMarker();
  return m && m.id === sessionUserId && m.originUserId && m.originEmail ? { userId: m.originUserId, email: m.originEmail } : null;
}
function readMarker(): Marker | null {
  try {
    const m = JSON.parse(localStorage.getItem(MARKER_KEY) ?? "null") as Marker | null;
    return m && typeof m.id === "string" && typeof m.name === "string" ? m : null;
  } catch {
    return null;
  }
}
function clearMarker(): void {
  try {
    localStorage.removeItem(MARKER_KEY);
  } catch {
    /* storage unavailable */
  }
}

/**
 * The person this browser's session is a view of, when the view was started
 * in ANOTHER tab (or in a tab since closed): the session's account is the one
 * the marker names. Null in the tab that started it (it has its own state).
 */
export function viewStartedElsewhere(sessionUserId: string | null | undefined): ImpersonationTarget | null {
  if (!sessionUserId || getImpersonationTarget()) return null;
  const m = readMarker();
  return m && m.id === sessionUserId ? { id: m.id, name: m.name, role: m.role } : null;
}

export interface ImpersonationTarget {
  id: string;
  name: string;
  role: string;
}

function dashboardPathFor(role: string): string {
  if (role === "teacher") return "/dashboard/teacher";
  return "/dashboard/student"; // staff and student share the student dashboard
}

/**
 * Starts a "view as" / Test Mode session: mints a real Supabase session for
 * the target user (the server redeems the link and remembers that this
 * sign-in is a view: api-server lib/viewAs.ts), put in place here so
 * every existing fetch/query in the app works unmodified once the client
 * swaps to it — no per-page auth plumbing needed. The caller's own session
 * (and role, so we know where to send them back) is saved first so
 * `returnToOrigin` can restore it later. Works both for an admin using
 * "View As" and for any user an admin has granted test_mode_enabled to.
 */
export async function startImpersonation(userId: string): Promise<void> {
  const { data: { session: originSession } } = await supabase.auth.getSession();
  if (!originSession) throw new Error(t("ui.lib.notSignedIn"));

  const [impersonateRes, meRes] = await Promise.all([
    fetch(`/api/admin/impersonate/${userId}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${originSession.access_token}` },
    }),
    fetch(`/api/auth/me`, {
      headers: { Authorization: `Bearer ${originSession.access_token}` },
    }),
  ]);

  if (!impersonateRes.ok) {
    const body = await impersonateRes.json().catch(() => ({}));
    if (body.code === "other_school_member") throw new Error(t("superAdmin.viewAsOtherSchoolMember"));
    if (body.code === "school_owner") throw new Error(t("superAdmin.viewAsSchoolOwner"));
    if (body.code === "test_mode_multi_school") throw new Error(t("superAdmin.testModeMultiSchool"));
    throw new Error(body.error ?? t("superAdmin.failedToStartViewAsSession"));
  }

  const { session, targetUser } = await impersonateRes.json();
  const originRole: string = meRes.ok ? (await meRes.json())?.role ?? "student" : "student";

  // The way back is saved BEFORE the session is swapped: if saving fails
  // (storage full or blocked) nothing has changed yet. It used to be saved
  // after, and a failure there left the admin signed in as the other person
  // with no way back.
  sessionStorage.setItem(
    ADMIN_SESSION_KEY,
    JSON.stringify({
      access_token: originSession.access_token,
      refresh_token: originSession.refresh_token,
      originRole,
    })
  );
  sessionStorage.setItem(TARGET_KEY, JSON.stringify(targetUser as ImpersonationTarget));

  const { error: verifyError } = session?.access_token ? await supabase.auth.setSession(session) : { error: new Error(t("superAdmin.failedToStartViewAsSession")) };
  if (verifyError) {
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
    sessionStorage.removeItem(TARGET_KEY);
    throw verifyError;
  }
  try {
    localStorage.setItem(MARKER_KEY, JSON.stringify({ ...(targetUser as ImpersonationTarget), originUserId: originSession.user.id, originEmail: originSession.user.email }));
  } catch {
    /* storage unavailable: other tabs just don't show the banner */
  }

  window.location.href = dashboardPathFor(targetUser.role);
}

/**
 * Drops any saved "viewing as" state without restoring a session — used
 * when someone signs in normally (e.g. the login form). Without this, a
 * stale sq_impersonation_target left over from a session that ended
 * without clicking "Return to My Account" (tab closed, session expired,
 * signed out directly) would make the banner reappear showing "Viewing
 * as <old target>" on top of a completely fresh login, even though the
 * new session correctly is the admin/super_admin account.
 */
export function clearImpersonationState(): void {
  sessionStorage.removeItem(ADMIN_SESSION_KEY);
  sessionStorage.removeItem(TARGET_KEY);
  clearMarker();
}

/** The original (admin/tester) session saved when a view-as session started, if any. */
export function getOriginSession(): { access_token: string; refresh_token: string } | null {
  try {
    const raw = sessionStorage.getItem(ADMIN_SESSION_KEY);
    if (!raw) return null;
    const { access_token, refresh_token } = JSON.parse(raw);
    return typeof access_token === "string" && typeof refresh_token === "string" ? { access_token, refresh_token } : null;
  } catch {
    return null;
  }
}

export function getImpersonationTarget(): ImpersonationTarget | null {
  const raw = sessionStorage.getItem(TARGET_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ImpersonationTarget;
  } catch {
    return null;
  }
}

/**
 * Ends a view's sign-in at the server: leaving it used to only put the
 * viewer's own back, and the other one kept working. Never stops the way
 * back: one that couldn't be ended now is ended by the server later
 * (api-server lib/viewAs.ts).
 */
function endSignIn(token: string | undefined): void {
  if (!token) return;
  void fetch(`${import.meta.env.VITE_SUPABASE_URL}/auth/v1/logout?scope=local`, {
    method: "POST",
    keepalive: true, // the page changes right after
    headers: { apikey: import.meta.env.VITE_SUPABASE_ANON_KEY as string, Authorization: `Bearer ${token}` },
  }).catch(() => {});
}

/** True while this browser's session is a view of someone else's account, in any of its tabs. */
export function isViewingAs(sessionUserId: string | null | undefined): boolean {
  return !!getImpersonationTarget() || !!getOriginSession() || !!viewStartedElsewhere(sessionUserId);
}

/**
 * Restores the original account's session and clears view-as state.
 *
 * The saved session is only forgotten once it is in place again. It used to
 * be deleted first and the result of restoring it ignored: one failed request
 * (a bad connection is enough) left the admin signed in as the other person,
 * with no banner and no way back except signing out. Throws when the account
 * could not be restored for now (the caller says so and the banner stays).
 */
export async function returnToOrigin(): Promise<void> {
  const raw = sessionStorage.getItem(ADMIN_SESSION_KEY);
  if (!raw) {
    sessionStorage.removeItem(TARGET_KEY);
    clearMarker();
    window.location.href = "/";
    return;
  }

  let saved: { access_token?: string; refresh_token?: string; originRole?: string };
  try {
    saved = JSON.parse(raw);
  } catch {
    saved = {};
  }
  const { access_token, refresh_token, originRole } = saved;
  const target = getImpersonationTarget();
  let failure: { status?: number; name?: string } | null = null;
  const viewed = (await supabase.auth.getSession().catch(() => null))?.data.session;
  if (typeof access_token !== "string" || typeof refresh_token !== "string") failure = { status: 400 };
  else {
    try {
      const { error } = await supabase.auth.setSession({ access_token, refresh_token });
      if (error) failure = error as { status?: number; name?: string };
    } catch (e) {
      failure = (e ?? {}) as { status?: number; name?: string };
    }
  }
  if (failure) {
    // The auth server said no for good (the saved session was ended or has
    // expired): there is no way back to keep. End this browser's copy of the
    // viewed person's session only, and sign in again.
    const refusedForGood = typeof failure.status === "number" && failure.status >= 400 && failure.status < 500 && failure.status !== 408 && failure.status !== 429;
    if (!refusedForGood) throw new Error(t("layout.impersonation.returnFailed"));
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
    sessionStorage.removeItem(TARGET_KEY);
    takeViewEnded(); // not back in one's own account
    clearMarker();
    await supabase.auth.signOut({ scope: "local" }).catch(() => {});
    window.location.href = "/auth/login";
    return;
  }
  sessionStorage.removeItem(ADMIN_SESSION_KEY);
  sessionStorage.removeItem(TARGET_KEY);
  clearMarker();
  if (viewed && viewed.access_token !== access_token && viewed.user.id === target?.id) endSignIn(viewed.access_token);
  window.location.href =
    originRole === "admin" || originRole === "super_admin" ? "/dashboard/admin" : dashboardPathFor(originRole ?? "student");
}

const ENDED_KEY = "sq_view_as_ended";
/** Once, after the app came back by itself: the view was ended by the server. */
export function takeViewEnded(): boolean {
  try {
    const was = sessionStorage.getItem(ENDED_KEY) !== null;
    sessionStorage.removeItem(ENDED_KEY);
    return was;
  } catch {
    return false;
  }
}

let leaving = false;
/**
 * The API says this view is over (401 view_over: the viewer or the person
 * viewed changed, or it was left somewhere else): back to one's own account.
 * Before, every page failed and the viewer had to sign out to get anywhere.
 * `token` is the one that was refused: a session put in place since is left alone.
 * `told`: the API said so in as many words. Where it asks the sign-in service
 * about every token, the view's is just an unknown one to it.
 */
export async function leaveEndedView(token: string | null, told: boolean): Promise<void> {
  if (leaving || (!told && !getOriginSession())) return;
  leaving = true;
  const same = async () => {
    const now = (await supabase.auth.getSession().catch(() => null))?.data.session?.access_token;
    // Nobody any more, in the tab that has the way back: the auth client noticed first that the view's sign-in is gone.
    if (!now) return !!getOriginSession();
    return !token || sidOf(now) === sidOf(token);
  };
  try {
    // A plain "no" to the token: over only if the sign-in service says so too.
    if (!told) {
      const { error } = await supabase.auth.getUser(token ?? undefined);
      const no = error as { status?: number; name?: string } | null;
      // "AuthSessionMissingError" (with a 400): the auth client's word for a sign-in that was ended.
      if (no?.status !== 401 && no?.status !== 403 && no?.name !== "AuthSessionMissingError") return;
    }
    // The tab that opened the view holds the way back; the others give it a moment.
    if (!getOriginSession()) await new Promise((r) => setTimeout(r, 3000));
    if (!(await same())) return;
    if (getOriginSession()) {
      try {
        sessionStorage.setItem(ENDED_KEY, "1");
      } catch {
        /* no notice */
      }
      await returnToOrigin();
      return;
    }
    clearMarker();
    await supabase.auth.signOut({ scope: "local" }).catch(() => {});
    window.location.href = "/auth/login";
  } catch {
    // No connection just now: the next request tries again.
    takeViewEnded();
  } finally {
    leaving = false;
  }
}
