import { isHelping } from "@/lib/helpSession";
import { HelpBar } from "@/components/help/HelpBar";
import { useEffect, useState } from "react";
import { Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/sonner";
import { AskFirstHost } from "@/components/common/AskFirst";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, startedSignedIn, useAuth } from "@/contexts/AuthContext";
import { Router } from "@/Router";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { NotesProvider } from "@/components/notes/NotesContext";
import { ImpersonationBanner } from "@/components/ImpersonationBanner";
import { ViewOnlyBanner } from "@/components/ViewOnlyBanner";
import { TestModeSwitcher } from "@/components/TestModeSwitcher";
// Loaded first so a `beforeinstallprompt` fired before React renders is kept.
import "@/lib/install";
import { InstallPrompt } from "@/components/pwa/InstallPrompt";
import { ThemeColorSync } from "@/components/pwa/ThemeColorSync";
import { ResponsiveTables } from "@/components/layout/ResponsiveTables";
import { DeepLinks } from "@/components/search/DeepLinks";
import { registerServiceWorker } from "@/lib/pwa";
import { MaintenanceScreen } from "@/components/MaintenanceScreen";
import { LockScreen } from "@/components/LockScreen";
import { REOPEN_PAGE } from "@/lib/notificationsClient";
import { isSignInPage } from "@/lib/idleLock";
import { SchoolThemeSync } from "@/hooks/useSchoolTheme";
import { I18nProvider, LocaleFromProfile } from "@/i18n/I18nProvider";
import { LanguageWelcome } from "@/components/onboarding/LanguageWelcome";
import { PresenceHeartbeat } from "@/components/PresenceHeartbeat";
import { SkipLink } from "@/components/layout/SkipLink";
import { DocumentTitle } from "@/components/layout/DocumentTitle";
import { OtherSchoolNotice, SchoolChangeWatcher, SchoolFromLink, SchoolSwitchCover } from "@/components/schools/SchoolChangeWatcher";
import { KeptForms } from "@/components/schools/KeptForms";

/** HTTP status carried by a failed query's error, if any (ApiError from the
 *  generated client, or the ad-hoc `{ status }` errors some pages throw). */
function errorStatus(error: unknown): number | undefined {
  const s = (error as { status?: unknown } | null | undefined)?.status;
  return typeof s === "number" ? s : undefined;
}

/**
 * Defaults tuned for cost: the API runs on a usage-billed autoscale
 * deployment, so every refetch is paid compute + a request.
 * - staleTime 60s: data fetched in the last minute is reused on remount and
 *   on tab focus instead of being refetched (focus refetch still happens for
 *   stale data, so returning to a tab after a while shows fresh data).
 * - Mutations invalidate the keys they change, and chat/notifications use
 *   Supabase realtime, so a minute of staleness elsewhere is safe.
 * - retry once, and never for 4xx (auth/validation/not-found won't succeed
 *   on a retry, it would only cost more requests).
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      retry: (failureCount, error) => {
        const status = errorStatus(error);
        if (status !== undefined && status >= 400 && status < 500) return false;
        return failureCount < 1;
      },
    },
    mutations: {
      retry: false,
    },
  },
});

/**
 * If a request comes in on a school's connected custom domain (not the
 * platform's own domain/preview URL) and hasn't already navigated somewhere
 * specific, silently rewrite the path to that school's public page. Skips
 * the check entirely once we've already resolved (or ruled out) a custom
 * domain for this page load.
 */
function useCustomDomainRedirect() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const hostname = window.location.hostname;
    const path = window.location.pathname;
    const looksLikeOwnDomain =
      hostname === "localhost" ||
      hostname.endsWith(".replit.dev") ||
      // The live app's own Replit address (solomonquest.replit.app).
      hostname.endsWith(".replit.app") ||
      hostname.endsWith(".repl.co") ||
      hostname === "solomonquest.com" ||
      hostname.endsWith(".solomonquest.com");

    if (looksLikeOwnDomain || path !== "/") {
      setReady(true);
      return;
    }

    // The page is blank until this answers: a slow or hanging server must not keep it blank.
    const giveUp = new AbortController();
    const timer = window.setTimeout(() => giveUp.abort(), 6000);
    fetch(`/api/schools/by-domain/${encodeURIComponent(hostname)}`, { signal: giveUp.signal })
      // A suspended school answers 403 with its slug: open its page, which says it's unavailable.
      .then((res) => (res.ok || res.status === 403 ? res.json() : null))
      .then((school) => {
        if (school?.slug) {
          window.history.replaceState(null, "", `/schools/${school.slug}`);
        }
      })
      .catch(() => {})
      .finally(() => { window.clearTimeout(timer); setReady(true); });
  }, []);

  return ready;
}

/** How long the pages wait for a signed-in person's profile before they are drawn without it. */
const PROFILE_WAIT_MS = 6000;

/**
 * The pages, started afresh for each school (and account): a switch drops
 * everything they hold outside the query cache too (lists a page fetched for
 * itself, an open assistant conversation, a half-filled form), so nothing of
 * the previous school stays on screen under the new one's name.
 */
function SchoolScopedRouter() {
  const { user, session, lock, isLoading } = useAuth();
  // Someone is signed in and the server hasn't said yet who they are. The
  // pages start afresh when it does (the key below), so a page drawn before
  // that lost what was typed into it meanwhile: a password on an invitation,
  // an amount on the donation page. Nothing to type into is shown until then,
  // for a few seconds at most (a server that doesn't answer never leaves the
  // screen empty for good). Visitors who aren't signed in wait for nothing.
  const coming = isLoading && !user && (!!session || startedSignedIn);
  const [waited, setWaited] = useState(false);
  // A notification about the page already on screen (lib/notificationsClient.ts):
  // it starts afresh from the new address, with what is new in it.
  const [reopened, setReopened] = useState(0);
  useEffect(() => {
    const reopen = () => {
      void queryClient.invalidateQueries();
      setReopened((n) => n + 1);
    };
    window.addEventListener(REOPEN_PAGE, reopen);
    return () => window.removeEventListener(REOPEN_PAGE, reopen);
  }, []);
  useEffect(() => {
    if (!coming) {
      setWaited(false);
      return;
    }
    const timer = window.setTimeout(() => setWaited(true), PROFILE_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [coming]);
  // Opened locked: there is no page to keep, and none may load (or send the person to the sign-in page).
  if (lock && !session && !isSignInPage()) return null;
  if (coming && !waited) {
    return (
      <div className="min-h-screen flex items-center justify-center" data-testid="who-is-coming" role="status">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }
  return <Router key={`${user?.id ?? "-"}:${user?.schoolId ?? "-"}:${user?.role ?? "-"}:${reopened}`} />;
}

function App() {
  const ready = useCustomDomainRedirect();

  useEffect(() => {
    registerServiceWorker();
  }, []);

  if (!ready) return null;
  // In a helper's tab nothing asks the other person's questions for them.
  const helping = isHelping();

  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
            <AuthProvider>
              <SchoolThemeSync />
              <ThemeColorSync />
              <ResponsiveTables />
              <PresenceHeartbeat />
              <LocaleFromProfile />
              <I18nProvider>
                <NotesProvider>
                  <SkipLink />
                  <ImpersonationBanner />
                  <ViewOnlyBanner />
                  <HelpBar />
                  <DocumentTitle />
                  <SchoolScopedRouter />
                  <DeepLinks />
                  {!helping && <LanguageWelcome />}
                  {!helping && <TestModeSwitcher />}
                  <SchoolChangeWatcher />
                  {!helping && <KeptForms />}
                  {!helping && <SchoolFromLink />}
                  {!helping && <OtherSchoolNotice />}
                  <SchoolSwitchCover />
                  <MaintenanceScreen />
                  <LockScreen />
                  {!helping && <InstallPrompt />}
                  <AskFirstHost />
                  <Toaster />
                </NotesProvider>
              </I18nProvider>
            </AuthProvider>
          </WouterRouter>
        </TooltipProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
