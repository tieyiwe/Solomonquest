import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Share, SquarePlus, X } from "lucide-react";
import { BrandTile } from "@/components/brand/BrandMark";
import { t } from "@/i18n";
import {
  dismissInstall,
  installMode,
  installVersion,
  mayNudge,
  promptInstall,
  subscribeInstall,
} from "@/lib/install";

/** Wait this long on the first page before asking (or until the next in-app navigation). */
const FIRST_ASK_DELAY_MS = 12_000;
/** Never interrupt signing in, onboarding, applying or taking a quiz. */
const QUIET_ROUTES = /^\/(auth|onboarding|invite)(\/|$)|\/(apply|donate)$|^\/dashboard\/student\/quiz\//;

/** Re-renders when install state changes (prompt captured, installed, dismissed). */
export function useInstallState() {
  useSyncExternalStore(subscribeInstall, installVersion, installVersion);
  return { mode: installMode(), mayNudge: mayNudge() };
}

/** Event the More sheet's "Install app" row sends to open the banner on request. */
export const SHOW_INSTALL_EVENT = "sq-show-install";

/**
 * The "Install SolomonQuest" banner. Chrome / Edge / Android: our own card
 * with an Install button that opens the browser's install dialog (the
 * `beforeinstallprompt` event is held back for it). iPhone / iPad Safari,
 * which has no such event: short "Share › Add to Home Screen" steps.
 * It appears once the person has used the app a little (a few seconds or a
 * second page), sits above the phone tab bar, can be dismissed (asked again
 * after 14 days), and never appears once the app is installed.
 */
export function InstallPrompt() {
  const { mode, mayNudge: canNudge } = useInstallState();
  const [location] = useLocation();
  const [ready, setReady] = useState(false);
  const [forced, setForced] = useState(false);
  const firstLocation = useRef(location);
  const [aboveTabBar, setAboveTabBar] = useState(false);

  // Engagement: a short delay on the first page, or the next navigation.
  useEffect(() => {
    if (ready) return;
    if (location !== firstLocation.current) {
      setReady(true);
      return;
    }
    const id = window.setTimeout(() => setReady(true), FIRST_ASK_DELAY_MS);
    return () => window.clearTimeout(id);
  }, [location, ready]);

  useEffect(() => {
    const show = () => setForced(true);
    window.addEventListener(SHOW_INSTALL_EVENT, show);
    return () => window.removeEventListener(SHOW_INSTALL_EVENT, show);
  }, []);

  const quiet = QUIET_ROUTES.test(location);
  const visible = !!mode && (forced || (canNudge && ready && !quiet));

  useEffect(() => {
    if (!visible) return;
    // The app's tab bar, or a page's own fixed bar (the home page's Join /
    // Create buttons on phones): the card sat on top of those buttons. The
    // bar often arrives after the card (right after signing in the dashboard
    // is still loading, and a school switch keeps the address), so keep
    // looking while the card is up, not only when the address changes.
    let frame = 0;
    const look = () => {
      frame = 0;
      const bars = Array.from(document.querySelectorAll("nav.bottom-nav, [data-bottom-bar]"));
      setAboveTabBar(bars.some((bar) => getComputedStyle(bar).display !== "none"));
    };
    const soon = () => {
      if (!frame) frame = window.requestAnimationFrame(look);
    };
    look();
    const observer = new MutationObserver(soon);
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", soon);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", soon);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [visible, location]);

  if (!visible || !mode) return null;

  const close = () => {
    setForced(false);
    dismissInstall();
  };
  const install = async () => {
    setForced(false);
    await promptInstall();
  };

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-labelledby="sq-install-title"
      data-testid={mode === "ios" ? "install-ios" : "install-prompt"}
      className={`fixed left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.5rem)] max-w-sm print:hidden motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-4 ${
        aboveTabBar
          ? "bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] md:bottom-4"
          : "bottom-[calc(1rem+env(safe-area-inset-bottom,0px))]"
      }`}
    >
      <div className="rounded-2xl border bg-card shadow-[0_18px_48px_-18px_rgba(0,0,0,0.45)] p-3 pl-4">
        <div className="flex items-center gap-3">
          <BrandTile className="h-10 w-10 shrink-0" />
          <div className="flex-1 min-w-0">
            <p id="sq-install-title" className="text-sm font-semibold leading-tight">{t("system.install.title")}</p>
            <p className="text-xs text-muted-foreground leading-snug mt-0.5">
              {mode === "ios" ? t("system.install.iosBody") : t("system.install.body")}
            </p>
          </div>
          {mode === "prompt" && (
            <Button size="sm" onClick={install} className="shrink-0" data-testid="install-accept">
              {t("system.install.install")}
            </Button>
          )}
          <button
            type="button"
            onClick={close}
            className="text-muted-foreground hover:text-foreground shrink-0 h-10 w-10 -mr-1 inline-flex items-center justify-center rounded-full"
            aria-label={t("system.install.dismiss")}
            data-testid="install-dismiss"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {mode === "ios" && (
          <ol className="mt-3 space-y-2 border-t pt-3 text-sm">
            <li className="flex items-center gap-2.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary" aria-hidden="true">
                <Share className="h-4 w-4" />
              </span>
              <span>{t("system.install.iosStep1")}</span>
            </li>
            <li className="flex items-center gap-2.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary" aria-hidden="true">
                <SquarePlus className="h-4 w-4" />
              </span>
              <span>{t("system.install.iosStep2")}</span>
            </li>
          </ol>
        )}
        {/* A clear way to say "not now" besides the small ×: keep using the site in the browser. */}
        <div className="mt-2 flex justify-center border-t pt-2">
          <button
            type="button"
            onClick={close}
            className="min-h-10 rounded-full px-3 text-sm font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            data-testid="install-continue-web"
          >
            {t("system.install.continueWeb")}
          </button>
        </div>
      </div>
    </div>
  );
}
