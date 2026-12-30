import { lazy, type ComponentType } from "react";
import { LoadFailed } from "@/components/common/States";

/**
 * React.lazy for the app's pages, for the two ways a page's file doesn't
 * arrive: the connection dropped for a moment, or a new version of the app
 * was published since this tab was opened and the old file is gone (the host
 * then answers with index.html, which each browser refuses in its own words).
 *
 * The first is asked for again. The second needs the new version: the tab
 * loads it, at the address the person was going to, while the page's own
 * "loading" stays on screen. It used to show "Something went wrong" first,
 * and on iPhones and Firefox only that. If that doesn't help either, the
 * page says it could not be loaded and offers to try again.
 */
const RELOADED_AT = "sq_chunk_reload_at";
const RELOAD_COOLDOWN_MS = 20_000;
const WAITS_MS = [400, 1500];

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Reloads for the app's new version, once: false when that was just tried (or can't work now). */
export function reloadForNewVersion(): boolean {
  if (!navigator.onLine) return false;
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED_AT) ?? 0) < RELOAD_COOLDOWN_MS) return false;
    sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  } catch {
    return false; // nowhere to remember it: never reload in circles
  }
  window.location.reload();
  return true;
}

function PageNotLoaded() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-6" data-testid="page-not-loaded">
      <LoadFailed onRetry={() => window.location.reload()} />
    </div>
  );
}

async function load<T>(ask: () => Promise<T>): Promise<T> {
  for (const ms of WAITS_MS) {
    try {
      return await ask();
    } catch {
      await wait(ms);
    }
  }
  return ask();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any page, whatever its props
export function lazyPage<T extends ComponentType<any>>(ask: () => Promise<{ default: T }>) {
  return lazy<T>(() =>
    load(ask).catch((err): Promise<{ default: T }> | { default: T } => {
      console.warn("[page] could not be loaded:", err);
      if (reloadForNewVersion()) return new Promise(() => {}); // "loading" until the new page is here
      return { default: PageNotLoaded as unknown as T };
    })
  );
}

/** The same for something shown over a page (help, the tour): the page under it stays, whatever happens. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any part, whatever its props
export function lazyPart<T extends ComponentType<any>>(ask: () => Promise<{ default: T }>, failed: T) {
  return lazy<T>(() =>
    load(ask).catch((err) => {
      console.warn("[page] a part could not be loaded:", err);
      return { default: failed };
    })
  );
}
