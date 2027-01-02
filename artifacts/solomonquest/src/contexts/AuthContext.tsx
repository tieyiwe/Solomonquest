import { setSchoolZone } from "@/lib/schoolDay";
import { createContext, useContext, useEffect, useState, ReactNode, useRef } from "react";
import { Session, User } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { useGetMe, setAuthTokenGetter, getGetMeQueryKey } from "@workspace/api-client-react";
import { logActivity } from "@/lib/activityLogger";
import { clearImpersonationState, getOriginSession, viewer, viewStartedElsewhere } from "@/lib/impersonation";
import { clearViewState, exitViewOnlyQuietly } from "@/lib/viewOnly";
import { backToMyself, forgetHelping, getHelpState, ownCall, setHelpedSession, stopHelpingWith } from "@/lib/helpSession";
import { claimsOf, closeGate, forgetClock, isLockKey, isSignInPage, leftTooLong, openGate, readLock, removeLock, setIdleMinutes, sidOf, watchIdle, writeLock, type LockNote } from "@/lib/idleLock";
import { clearLinkedSchools } from "@/lib/schoolSwitch";
import { removeAllDrafts } from "@/lib/deviceDrafts";
import { clearChatDrafts } from "@/lib/chatDrafts";
import { announceSchoolChanged, getExpectedSchool, setExpectedSchool } from "@/lib/activeSchool";
import type { Profile } from "@workspace/api-client-react/src/generated/api.schemas";
import { useLocation } from "wouter";
import { queryClient } from "@/App";
import { toast } from "sonner";
import { apiJson } from "@/lib/apiClient";
import { forgetLocaleChoice, t } from "@/i18n";

interface AuthContextType {
  user: Profile | null;
  session: Session | null;
  isLoading: boolean;
  /** `then`: the page to open afterwards, when it isn't the sign-in form (from the lock screen). */
  signOut: (then?: unknown) => Promise<void>;
  /** Signed in on this device, but the server can't be reached to say who it
   *  is (no signal): pages wait and say so; they never send the person to the
   *  sign-in page as if they had signed out. */
  waitingForNetwork: boolean;
  /** The same wait, but the server did answer, with trouble of its own (busy, restarting): not "you're offline". */
  serverTrouble: boolean;
  /** Set when the profile fetch failed because the user's school was
   *  suspended by a super admin (403 from requireAuth) — surfaced on the
   *  login page instead of a silent, unexplained redirect there. */
  suspendedSchoolMessage: string | null;
  /** Locked after a while without use (lib/idleLock.ts): the sign-in is gone from this browser until the password is entered. */
  lock: LockNote | null;
}

/** Seconds left before the app locks, in the last minute; null when not near (components/LockScreen.tsx). */
export const IDLE_WARNING_EVENT = "sq:idle-warning";

const AuthContext = createContext<AuthContextType>({
  user: null,
  session: null,
  isLoading: true,
  signOut: async () => {},
  waitingForNetwork: false,
  serverTrouble: false,
  suspendedSchoolMessage: null,
  lock: null,
});

/** Removes the stored session by hand, for when the auth client can't (no signal). */
function forgetStoredSession(): void {
  try {
    const key = (supabase.auth as unknown as { storageKey?: string }).storageKey;
    if (!key) return;
    for (const k of [key, `${key}-user`, `${key}-code-verifier`]) localStorage.removeItem(k);
  } catch {
    /* storage unavailable */
  }
}

interface StoredSession {
  access_token: string;
  user?: { id?: string; email?: string; user_metadata?: { first_name?: string } } | null;
}
function storedSession(): StoredSession | null {
  try {
    const key = (supabase.auth as unknown as { storageKey?: string }).storageKey;
    const v = JSON.parse((key && localStorage.getItem(key)) || "null") as StoredSession | null;
    return typeof v?.access_token === "string" ? v : null;
  } catch {
    return null;
  }
}

/** This browser held a sign-in when the app was opened (the server hasn't said yet whose). */
export const startedSignedIn = storedSession() !== null;

/**
 * Locks: writes down who may open it again, then takes the sign-in out of
 * this browser and ends it at the server. Null when that can't be written
 * down (storage full, an old "View as" that doesn't say who is viewing):
 * the caller signs out instead.
 */
function takeSignIn(s: StoredSession): LockNote | null {
  const claims = claimsOf(s.access_token);
  const id = s.user?.id ?? claims.sub ?? "";
  // During "View as" the sign-in is the other person's: only the viewer's own password opens it, back in their own account.
  const origin = getOriginSession();
  const own = origin ? claimsOf(origin.access_token) : null;
  const who = own?.sub && own.email
    ? { userId: own.sub, email: own.email, name: "" }
    : origin || viewStartedElsewhere(id)
      ? viewer(id)
      : { userId: id, email: s.user?.email ?? claims.email ?? "", name: s.user?.user_metadata?.first_name ?? "" };
  if (!who?.email) return null;
  const note: LockNote = { name: "", ...who, sid: sidOf(s.access_token) };
  if (!writeLock(note)) return null;
  forgetStoredSession();
  const token = s.access_token;
  void stopHelpingWith(token).then(() =>
    fetch(`${import.meta.env.VITE_SUPABASE_URL}/auth/v1/logout?scope=local`, {
      method: "POST",
      headers: { apikey: import.meta.env.VITE_SUPABASE_ANON_KEY as string, Authorization: `Bearer ${token}` },
    }).catch(() => {}),
  );
  return note;
}

/** Before anything is shown: still locked, or left unused for too long while the app was closed. */
function lockAtStart(): LockNote | null {
  const note = readLock();
  const stored = storedSession();
  if (note) {
    if (stored && sidOf(stored.access_token) !== note.sid) {
      removeLock(); // signed in again since
      return null;
    }
    if (stored) forgetStoredSession(); // the tab was closed halfway through locking
    return note;
  }
  return stored && !isSignInPage() && leftTooLong(stored.access_token) ? takeSignIn(stored) : null;
}

/**
 * True when the browser still holds a session that merely couldn't be renewed
 * right now. Opening the app with no signal an hour after the last use reads
 * as "no session" (the access token ran out and the renewal can't reach the
 * server), but the person is not signed out: the session is kept and renewed
 * when the network is back. Their unsent work must not be wiped for that.
 * A session that is really over is removed from storage by the auth client.
 */
function sessionKeptForRetry(): boolean {
  try {
    const key = (supabase.auth as unknown as { storageKey?: string }).storageKey;
    // Only a session that can still be renewed. A saved login cut off halfway
    // (a full disk, a crash) is never removed by the auth client: counted as
    // "waiting", the person was shown "You're offline" for good.
    const stored = key ? localStorage.getItem(key) : null;
    const parsed = stored ? (JSON.parse(stored) as { refresh_token?: unknown } | null) : null;
    return typeof parsed?.refresh_token === "string" && parsed.refresh_token !== "";
  } catch {
    return false;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [isLoadingSession, setIsLoadingSession] = useState(true);
  const [_, setLocation] = useLocation();
  const loggedInRef = useRef(false);
  const sessionUserIdRef = useRef<string | null>(null);
  // Whose data the query cache holds, kept while nobody is signed in: a
  // session that ends by itself (expired, ended on another device or in
  // another tab) doesn't go through signOut below.
  const cacheOwnerRef = useRef<string | null>(null);

  // Locked: `session` below keeps its last value, so the page stays as it was
  // under the lock screen. Null then only when the app was opened locked.
  const [lock, setLock] = useState<LockNote | null>(lockAtStart);
  const lockRef = useRef(lock);
  /** Where to start over once unlocked, when the page belonged to someone else's account ("View as", helping). */
  const homeRef = useRef<string | null>(null);

  const enterLock = (note: LockNote) => {
    lockRef.current = note;
    closeGate();
    if (getHelpState()) homeRef.current = "/help-sessions";
    else if (sessionUserIdRef.current && sessionUserIdRef.current !== note.userId) homeRef.current = "/auth/login";
    // Every other sign-in this browser holds goes too: the viewer's own, and saved accounts.
    forgetHelping();
    clearImpersonationState();
    clearLinkedSchools();
    setLock(note);
  };
  /** Someone signed in again. False when the page starts over instead of carrying on. */
  const leaveLock = (next: Session): boolean => {
    const note = lockRef.current!;
    const someoneElse = note.userId !== next.user.id;
    if (someoneElse) {
      removeAllDrafts();
      clearChatDrafts();
    }
    removeLock();
    if (homeRef.current || (someoneElse && sessionUserIdRef.current)) {
      openGate(null);
      window.location.href = homeRef.current ?? "/auth/login";
      return false; // the lock screen stays until the new page is there
    }
    lockRef.current = null;
    setLock(null);
    openGate(next.access_token);
    void queryClient.invalidateQueries();
    return true;
  };
  /** Not them, or a forgotten password: nothing of theirs stays, on screen or saved. */
  const dropLock = () => {
    forgetStoredSession();
    clearViewState();
    setHelpedSession(null);
    removeAllDrafts();
    clearChatDrafts();
    setExpectedSchool(null, null);
    openGate(null);
    queryClient.clear();
    setSession(null);
    sessionUserIdRef.current = null;
    cacheOwnerRef.current = null;
    loggedInRef.current = false;
    homeRef.current = null;
    removeLock();
    lockRef.current = null;
    setLock(null);
    forgetLocaleChoice();
    forgetClock();
  };

  useEffect(() => {
    if (lockRef.current) enterLock(lockRef.current);
    // Another tab locked, or was unlocked or left.
    const onStorage = (e: StorageEvent) => {
      if (!isLockKey(e.key)) return;
      const note = readLock();
      if (note && !lockRef.current) enterLock(note);
      else if (!note && lockRef.current) {
        void supabase.auth.getSession().then(({ data }) => {
          if (!lockRef.current || readLock()) return;
          if (data.session) {
            if (leaveLock(data.session)) setSession(data.session);
          } else {
            dropLock();
            setLocation("/auth/login");
          }
        });
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const sid = session ? sidOf(session.access_token) : null;
  useEffect(() => {
    if (!sid || lock || !session) return;
    const warn = (left: number | null) => window.dispatchEvent(new CustomEvent(IDLE_WARNING_EVENT, { detail: left }));
    return watchIdle(
      session.access_token,
      () => {
        const stored = storedSession();
        const note = readLock() ?? (stored ? takeSignIn(stored) : null);
        if (note) enterLock(note);
        else if (stored) void signOut();
      },
      warn,
    );
  }, [sid, lock]);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (lockRef.current) {
        setIsLoadingSession(false);
        return;
      }
      // Nobody signed in on this browser (signed out, or the last session
      // expired while the app was closed): no one's unsent drafts stay.
      // Nor the saved logins of other accounts ("log in to another account"
      // keeps their live sessions on this device): they were only forgotten
      // by the Sign Out button, so after a session that expired or was ended
      // on another device, the next person to sign in on a shared computer
      // found them in the school switcher and could open them.
      // Not when the session is only waiting for the network (see above).
      if (!session && !sessionKeptForRetry()) {
        removeAllDrafts();
        clearLinkedSchools();
      }
      setSession(session);
      setIsLoadingSession(false);
      sessionUserIdRef.current = session?.user?.id ?? null;
      if (session?.user?.id) cacheOwnerRef.current = session.user.id;
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (lockRef.current) {
        const again = !!session && sidOf(session.access_token) !== lockRef.current.sid;
        // A renewal that was under way when it locked must not put the old sign-in back.
        if (session && !again) forgetStoredSession();
        if (!again || !leaveLock(session)) return;
      }
      setSession(session);
      // useGetMe's query key is static (not parameterized by session), so
      // switching to a DIFFERENT auth user in the same tab — logging in
      // after another account's session was active, restoring a linked
      // school's session, etc. — would otherwise keep serving the
      // previous user's cached profile (react-query's `isLoading` is
      // false whenever cached data exists, stale or not), sending them to
      // the wrong dashboard until a background refetch happened to land.
      // Evict it any time the authenticated user actually changes.
      const newUserId = session?.user?.id ?? null;
      if (newUserId !== sessionUserIdRef.current) {
        // Another account in this tab (or in another tab of this browser,
        // which shares the session): nothing the previous one loaded may
        // stay on screen under the new one's name and school. Also when
        // nobody was signed in for a while in between.
        if (cacheOwnerRef.current && newUserId && newUserId !== cacheOwnerRef.current) void queryClient.resetQueries();
        else queryClient.removeQueries({ queryKey: getGetMeQueryKey() });
      }
      sessionUserIdRef.current = newUserId;
      if (newUserId) cacheOwnerRef.current = newUserId;

      if (event === "SIGNED_IN" && !loggedInRef.current) {
        loggedInRef.current = true;
        logActivity({ action: "login" });
      }
      if (event === "SIGNED_OUT" || !session) {
        loggedInRef.current = false;
        // Signed out here, in another tab, or the session expired / was
        // ended elsewhere: the person's unsent drafts leave with them, and
        // so do the saved logins of their other accounts.
        if (event === "SIGNED_OUT" || !sessionKeptForRetry()) {
          removeAllDrafts();
          clearChatDrafts();
          clearLinkedSchools();
          // ...and everything loaded for them, on their way to the sign-in page.
          if (cacheOwnerRef.current) {
            queryClient.clear();
            cacheOwnerRef.current = null;
          }
          // Only a real sign-out: a visitor who never signed in keeps the language they chose.
          if (event === "SIGNED_OUT") forgetLocaleChoice();
        }
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  // Keep the API client's auth token in sync with the Supabase session
  useEffect(() => {
    setAuthTokenGetter(async () => {
      const { data: { session } } = await supabase.auth.getSession();
      return session?.access_token ?? null;
    });
    return () => setAuthTokenGetter(null);
  }, []);

  const { data: profile, isLoading: isLoadingProfile, error: profileError } = useGetMe({
    query: {
      enabled: !!session,
      retry: 2,
      retryDelay: 1000,
    },
  });

  const idleMinutes = (profile as { idleLockMinutes?: number } | undefined)?.idleLockMinutes;
  useEffect(() => setIdleMinutes(idleMinutes), [idleMinutes]);
  // Before the pages below are drawn: what they call "today" is the school's day.
  setSchoolZone((profile as { schoolTimeZone?: string | null } | undefined)?.schoolTimeZone);

  // The school this tab shows: sent with every API request, so a request
  // from a tab left on a school the account has since moved away from is
  // refused instead of acting in the new one (lib/activeSchool.ts).
  const profileId = (profile as { id?: string } | undefined)?.id ?? null;
  const profileSchool = (profile as { schoolId?: string | null } | undefined)?.schoolId ?? null;
  const profileRole = (profile as { role?: string | null } | undefined)?.role ?? null;
  useEffect(() => {
    const prev = getExpectedSchool();
    setExpectedSchool(session && profileId ? profileId : null, profileSchool, profileRole);
    // The profile came back in another school than the one this tab shows
    // (switched on another device, seen on a refetch): start over there,
    // rather than show the new school's name over the old one's cached data.
    // So does another of their roles in the same school.
    if (session && prev && profileId && prev.userId === profileId && prev.schoolId && (profileSchool !== prev.schoolId || (!!prev.role && !!profileRole && profileRole !== prev.role))) {
      announceSchoolChanged(profileSchool, "server");
    }
  }, [session, profileId, profileSchool, profileRole]);

  // The school the person is working in was suspended or deleted (the API
  // refuses everything with 403 school_suspended). Someone who also belongs
  // to an OPEN school is moved to it and carries on. Before, the login page
  // signed them out with "this school has been suspended" every time they
  // signed in, so a teacher or owner of two schools was locked out of the
  // open one as well, with no way to reach the school switcher.
  const profileErrorCode = (profileError as { data?: { code?: string } } | null | undefined)?.data?.code;
  // member_suspended: this school has closed THIS person out (a disputed
  // payment, say). The same way on: another school of theirs, if there is one.
  const closedOut = profileErrorCode === "member_suspended";
  const profileErrorMessage = (profileError as { message?: string } | null | undefined)?.message;
  const schoolClosed =
    !!session && !profile &&
    (closedOut || profileErrorCode === "school_suspended");
  const [rescue, setRescue] = useState<"idle" | "trying" | "none">("idle");
  const sessionUserId = session?.user?.id ?? null;
  useEffect(() => {
    if (!schoolClosed) {
      if (rescue !== "idle") setRescue("idle");
      return;
    }
    if (rescue !== "idle" || !sessionUserId) return;
    setRescue("trying");
    void (async () => {
      try {
        const mine = await apiJson<{ schools: { schoolId: string; name: string; active: boolean; suspended: boolean }[] }>("/api/me/schools");
        const open = mine.schools.find((s) => !s.suspended);
        if (!open) {
          setRescue("none");
          return;
        }
        const closed = mine.schools.find((s) => s.active && s.suspended);
        await apiJson("/api/me/active-school", { method: "POST", json: { schoolId: open.schoolId } });
        setExpectedSchool(sessionUserId, open.schoolId);
        await queryClient.resetQueries({ queryKey: getGetMeQueryKey() });
        toast.info(
          closed?.name
            ? t("schools.switcher.movedFromClosed", { closed: closed.name, school: open.name })
            : t("schools.switcher.movedFromClosedNoName", { school: open.name }),
          { duration: 10000 },
        );
      } catch {
        setRescue("none");
      }
    })();
  }, [schoolClosed, rescue, sessionUserId]);

  const suspendedSchoolMessage = (() => {
    const message = profileErrorMessage;
    // By code, not by the words: they come in the reader's language.
    if (!message || !profileErrorCode || !["account_suspended", "school_suspended", "member_suspended"].includes(profileErrorCode)) return null;
    // Their school is closed: only once we know they have no open school to work in.
    if (schoolClosed && rescue !== "none") return null;
    if (closedOut) return t("schools.switcher.memberSuspended");
    return message;
  })();

  const signOut = async (then?: unknown) => {
    if (lockRef.current) {
      dropLock();
      setLocation(typeof then === "string" ? then : "/auth/login");
      return;
    }
    // In a helper's tab: leaves the other person's account, never signs anyone out.
    const helping = getHelpState();
    if (helping) {
      await ownCall(`/api/help/sessions/${helping.id}/stop`).catch(() => {});
      backToMyself();
      return;
    }
    // Signing out of a read-only "View school" tab ends the view first.
    await exitViewOnlyQuietly();
    try { await logActivity({ action: "logout" }); } catch { /* non-blocking */ }
    const origin = getOriginSession();
    if (origin) {
      // Signing out of a "view as" session ends only that session: the
      // default (global) sign-out would also sign the viewed person out on
      // all their own devices. Then the admin's own saved session is ended.
      await supabase.auth.signOut({ scope: "local" }).catch(() => {});
      try {
        const { error } = await supabase.auth.setSession(origin);
        if (!error) await supabase.auth.signOut();
      } catch {
        /* the saved session had already expired */
      }
    } else if (viewStartedElsewhere(session?.user?.id)) {
      // A view of someone else's account started in another tab (or in one
      // closed since): this is that person's session. Signing out here ends
      // this browser's copy only: the default sign-out ended their sessions
      // on all their own devices.
      await supabase.auth.signOut({ scope: "local" }).catch(() => {});
    } else {
      // With no signal the server can't be told, and the auth client then
      // keeps the session: the person saw the sign-in page while the device
      // stayed signed in for whoever opened it next. The device always forgets
      // (the client's own "local" sign-out asks the server too, so it can't).
      await supabase.auth.signOut().catch(() => {});
    }
    forgetStoredSession();
    clearImpersonationState();
    setHelpedSession(null);
    clearLinkedSchools();
    removeAllDrafts();
    // Also here: with no signal the auth client doesn't announce the sign-out
    // (see above), and what was typed in a chat box stayed for the next person.
    clearChatDrafts();
    setExpectedSchool(null, null);
    queryClient.clear();
    setSession(null);
    sessionUserIdRef.current = null;
    cacheOwnerRef.current = null;
    forgetClock();
    // A last movement of the mouse, before this tab stopped watching.
    window.setTimeout(forgetClock, 300);
    setLocation("/auth/login");
  };

  const isLoading = isLoadingSession || (!!session && isLoadingProfile) || (schoolClosed && rescue !== "none");
  // The profile request never got an answer (a refused one has a status), or
  // the session's hour ran out and it couldn't be renewed yet.
  const profileStatus = (profileError as { status?: unknown } | null | undefined)?.status;
  const unanswered = !!profileError && typeof profileStatus !== "number";
  // "Try again in a moment" (503, 500, too many requests) says nothing about
  // who this is: a server that restarts used to put everybody who opened a
  // page in that minute on the sign-in page, asking for a password.
  const serverTrouble = !!session && !profile && typeof profileStatus === "number" && (profileStatus >= 500 || profileStatus === 429 || profileStatus === 408);
  const waitingForNetwork = !isLoading && !profile && ((!!session && (unanswered || serverTrouble)) || (!session && sessionKeptForRetry()));

  return (
    <AuthContext.Provider
      value={{
        session,
        user: profile ?? null,
        isLoading,
        signOut,
        waitingForNetwork,
        serverTrouble,
        suspendedSchoolMessage,
        lock,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
