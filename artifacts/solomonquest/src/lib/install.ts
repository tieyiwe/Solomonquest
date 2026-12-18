/**
 * "Install the app" state, shared by the install banner and the "Install
 * app" row in the phone More sheet.
 *
 * Installed is detected, in order, by:
 *  1. display-mode standalone / fullscreen / minimal-ui / window-controls-overlay
 *     (we are running from the home-screen icon or an installed window),
 *  2. navigator.standalone (iOS Safari's own flag for the same),
 *  3. a flag saved when the `appinstalled` event fired, or the install
 *     prompt was accepted, or (1)/(2) was ever seen on this device,
 *  4. navigator.getInstalledRelatedApps() listing this web app (Chrome on
 *     Android, when the manifest's related_applications names it).
 * Once installed, nothing ever prompts again. A dismissal is remembered for
 * DISMISS_COOLDOWN_MS. Every storage access is best-effort (private mode).
 *
 * The `beforeinstallprompt` listener is attached when this module loads, so
 * an event fired before React renders isn't missed.
 */

export const DISMISS_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
export const DISMISSED_UNTIL_KEY = "sq_install_dismissed_until";
export const INSTALLED_KEY = "sq_pwa_installed";

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export type InstallMode = "prompt" | "ios" | null;

interface State {
  installed: boolean;
  dismissed: boolean;
  deferred: BeforeInstallPromptEvent | null;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* best-effort */
  }
}

export function isRunningStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const mq = (q: string) => {
    try {
      return window.matchMedia?.(q).matches ?? false;
    } catch {
      return false;
    }
  };
  if (["standalone", "fullscreen", "minimal-ui", "window-controls-overlay"].some((m) => mq(`(display-mode: ${m})`))) return true;
  if ((window.navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
  // Launched by Android as a Trusted Web Activity.
  if (typeof document !== "undefined" && document.referrer.startsWith("android-app://")) return true;
  return false;
}

/** iPhone / iPad Safari: no beforeinstallprompt, installs via Share > Add to Home Screen. */
export function isIosSafari(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (navigator.maxTouchPoints ?? 0) > 1);
  // Other iOS browsers (Chrome, Firefox, Edge…) don't offer Add to Home Screen everywhere.
  return ios && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua);
}

function dismissedNow(): boolean {
  const until = Number(read(DISMISSED_UNTIL_KEY) ?? 0);
  return !!until && Date.now() < until;
}

const state: State = {
  installed: read(INSTALLED_KEY) === "1" || isRunningStandalone(),
  dismissed: dismissedNow(),
  deferred: null,
};
if (state.installed) write(INSTALLED_KEY, "1");

const listeners = new Set<() => void>();
let version = 0;
function emit() {
  version++;
  listeners.forEach((l) => l());
}

export function subscribeInstall(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function installVersion() {
  return version;
}

export function markInstalled() {
  write(INSTALLED_KEY, "1");
  state.installed = true;
  state.deferred = null;
  emit();
}

export function dismissInstall() {
  write(DISMISSED_UNTIL_KEY, String(Date.now() + DISMISS_COOLDOWN_MS));
  state.dismissed = true;
  emit();
}

/** What can be offered right now (ignores the dismissal cool-down: the More
 *  sheet row stays available on request). */
export function installMode(): InstallMode {
  if (state.installed) return null;
  if (state.deferred) return "prompt";
  if (isIosSafari()) return "ios";
  return null;
}

/** Whether the banner may appear by itself (not installed, not dismissed lately). */
export function mayNudge(): boolean {
  return !state.installed && !state.dismissed && installMode() !== null;
}

/** Shows the browser's install dialog. Returns the outcome. */
export async function promptInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  const ev = state.deferred;
  if (!ev) return "unavailable";
  state.deferred = null; // a prompt event can be used once
  try {
    await ev.prompt();
    const { outcome } = await ev.userChoice;
    if (outcome === "accepted") markInstalled();
    else dismissInstall();
    return outcome;
  } catch {
    emit();
    return "unavailable";
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    // Our own banner asks at a better moment than the browser's mini-infobar.
    event.preventDefault();
    if (state.installed) return;
    state.deferred = event as BeforeInstallPromptEvent;
    emit();
  });
  window.addEventListener("appinstalled", () => markInstalled());

  // Started from the home-screen icon later (display-mode can change in-session on desktop).
  try {
    window.matchMedia?.("(display-mode: standalone)").addEventListener?.("change", (e) => {
      if (e.matches) markInstalled();
    });
  } catch {
    /* older browsers */
  }

  // Chrome (Android) can tell us the app is already installed even when this
  // tab runs in the browser.
  const nav = navigator as Navigator & { getInstalledRelatedApps?: () => Promise<{ platform: string; url?: string; id?: string }[]> };
  if (!state.installed && typeof nav.getInstalledRelatedApps === "function") {
    nav
      .getInstalledRelatedApps()
      .then((apps) => {
        if (apps && apps.some((a) => a.platform === "webapp")) markInstalled();
      })
      .catch(() => {});
  }
}
