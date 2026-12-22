import { createContext, useContext, useEffect, useState, ReactNode, useRef } from "react";
import { Session, User } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { useGetMe, setAuthTokenGetter, getGetMeQueryKey } from "@workspace/api-client-react";
import { logActivity } from "@/lib/activityLogger";
import { clearImpersonationState, getOriginSession } from "@/lib/impersonation";
import { exitViewOnlyQuietly } from "@/lib/viewOnly";
import { clearLinkedSchools } from "@/lib/schoolSwitch";
import { removeAllDrafts } from "@/lib/deviceDrafts";
import { announceSchoolChanged, getExpectedSchool, setExpectedSchool } from "@/lib/activeSchool";
import type { Profile } from "@workspace/api-client-react/src/generated/api.schemas";
import { useLocation } from "wouter";
import { queryClient } from "@/App";
import { toast } from "sonner";
import { apiJson } from "@/lib/apiClient";
import { t } from "@/i18n";

interface AuthContextType {
  user: Profile | null;
  session: Session | null;
  isLoading: boolean;
  signOut: () => Promise<void>;
  /** Set when the profile fetch failed because the user's school was
   *  suspended by a super admin (403 from requireAuth) — surfaced on the
   *  login page instead of a silent, unexplained redirect there. */
  suspendedSchoolMessage: string | null;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  session: null,
  isLoading: true,
  signOut: async () => {},
  suspendedSchoolMessage: null,
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [isLoadingSession, setIsLoadingSession] = useState(true);
  const [_, setLocation] = useLocation();
  const loggedInRef = useRef(false);
  const sessionUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      // Nobody signed in on this browser (signed out, or the last session
      // expired while the app was closed): no one's unsent drafts stay.
      // Nor the saved logins of other accounts ("log in to another account"
      // keeps their live sessions on this device): they were only forgotten
      // by the Sign Out button, so after a session that expired or was ended
      // on another device, the next person to sign in on a shared computer
      // found them in the school switcher and could open them.
      if (!session) {
        removeAllDrafts();
        clearLinkedSchools();
      }
      setSession(session);
      setIsLoadingSession(false);
      sessionUserIdRef.current = session?.user?.id ?? null;
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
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
        // stay on screen under the new one's name and school.
        if (sessionUserIdRef.current && newUserId) void queryClient.resetQueries();
        else queryClient.removeQueries({ queryKey: getGetMeQueryKey() });
      }
      sessionUserIdRef.current = newUserId;

      if (event === "SIGNED_IN" && !loggedInRef.current) {
        loggedInRef.current = true;
        logActivity({ action: "login" });
      }
      if (event === "SIGNED_OUT" || !session) {
        loggedInRef.current = false;
        // Signed out here, in another tab, or the session expired / was
        // ended elsewhere: the person's unsent drafts leave with them, and
        // so do the saved logins of their other accounts.
        removeAllDrafts();
        clearLinkedSchools();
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

  // The school this tab shows: sent with every API request, so a request
  // from a tab left on a school the account has since moved away from is
  // refused instead of acting in the new one (lib/activeSchool.ts).
  const profileId = (profile as { id?: string } | undefined)?.id ?? null;
  const profileSchool = (profile as { schoolId?: string | null } | undefined)?.schoolId ?? null;
  useEffect(() => {
    const prev = getExpectedSchool();
    setExpectedSchool(session && profileId ? profileId : null, profileSchool);
    // The profile came back in another school than the one this tab shows
    // (switched on another device, seen on a refetch): start over there,
    // rather than show the new school's name over the old one's cached data.
    if (session && prev && profileId && prev.userId === profileId && prev.schoolId && profileSchool !== prev.schoolId) {
      announceSchoolChanged(profileSchool, "server");
    }
  }, [session, profileId, profileSchool]);

  // The school the person is working in was suspended or deleted (the API
  // refuses everything with 403 school_suspended). Someone who also belongs
  // to an OPEN school is moved to it and carries on. Before, the login page
  // signed them out with "this school has been suspended" every time they
  // signed in, so a teacher or owner of two schools was locked out of the
  // open one as well, with no way to reach the school switcher.
  const profileErrorCode = (profileError as { data?: { code?: string } } | null | undefined)?.data?.code;
  const profileErrorMessage = (profileError as { message?: string } | null | undefined)?.message;
  const schoolClosed =
    !!session && !profile &&
    (profileErrorCode === "school_suspended" || (!profileErrorCode && !!profileErrorMessage && /school has been suspended/i.test(profileErrorMessage)));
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
    if (!message || !/suspended/i.test(message)) return null;
    // Their school is closed: only once we know they have no open school to work in.
    if (schoolClosed && rescue !== "none") return null;
    return message;
  })();

  const signOut = async () => {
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
    } else {
      await supabase.auth.signOut();
    }
    clearImpersonationState();
    clearLinkedSchools();
    removeAllDrafts();
    setExpectedSchool(null, null);
    queryClient.clear();
    setLocation("/auth/login");
  };

  const isLoading = isLoadingSession || (!!session && isLoadingProfile) || (schoolClosed && rescue !== "none");

  return (
    <AuthContext.Provider
      value={{
        session,
        user: profile ?? null,
        isLoading,
        signOut,
        suspendedSchoolMessage,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
