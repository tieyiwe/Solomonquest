/**
 * The helper's screen, for the person being helped: what the page looks like,
 * the mouse, clicks and typing (rrweb), packed for POST /help/…/screen.
 * Passwords are never in it. Loaded only in a helper's tab.
 */
import { record } from "@rrweb/record";

type Ev = { type: number; timestamp: number };
const FULL = 2; // rrweb EventType.FullSnapshot
const MAX = 1_400_000;
/** The watcher draws no more than this (LiveScreen.tsx) and the API takes no more. */
const MAX_UNPACKED = 16_000_000;
/** The API pauses a helper whose picture stops: a page where nothing moves says so this often… */
const STILL_MS = 8_000;
/** …and shows itself whole again this often, for someone who starts watching late. */
const WHOLE_MS = 60_000;
const RETRY_MS = 5_000;

async function pack(events: unknown[]): Promise<string | null> {
  const text = new Blob([JSON.stringify(events)]);
  if (text.size > MAX_UNPACKED) return null;
  const stream = text.stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export interface Share {
  /** What happened since the last call, or null. `tooLarge`: this page can't be shown (the helper is paused until one can). */
  take: () => Promise<{ body: string; tooLarge?: undefined } | { tooLarge: true; body?: undefined } | null>;
  /** Start again with the whole page (something was lost on the way). */
  restart: () => void;
  stop: () => void;
}

export function shareScreen(): Share {
  let events: Ev[] = [];
  let sent = Date.now();
  let whole = Date.now();
  // Since when the page has been too large to show (0: it isn't).
  let tooLarge = 0;
  const stop = record({
    emit: (e) => { events.push(e as unknown as Ev); },
    checkoutEveryNms: 30_000,
    maskInputOptions: { password: true },
    // "all": each letter as it is typed ("last" waits until the box is left).
    sampling: { mousemove: 80, scroll: 150, input: "all" },
    inlineStylesheet: true,
    recordCanvas: false,
    collectFonts: false,
    blockSelector: "[data-help-private]",
  });
  return {
    take: async () => {
      const now = Date.now();
      if (tooLarge && now - tooLarge > RETRY_MS) {
        // Another page by now, perhaps.
        tooLarge = now;
        events = [];
        record.takeFullSnapshot(true);
      } else if (!events.length && now - sent > STILL_MS) {
        if (now - whole > WHOLE_MS) record.takeFullSnapshot(true);
        else record.addCustomEvent("still", {});
      }
      if (!events.length) return tooLarge ? { tooLarge: true } : null;
      // A new full picture starts its own parcel, so the watcher can begin there.
      const at = events.findIndex((e, i) => i > 0 && e.type === 4 && events[i + 1]?.type === FULL);
      const batch = at > 0 ? events.splice(0, at) : events.splice(0);
      const full = batch.some((e) => e.type === FULL);
      // What changed on a page that was never shown means nothing.
      if (tooLarge && !full) return { tooLarge: true };
      const body = await pack(batch);
      if (body === null || body.length > MAX) {
        tooLarge = Date.now();
        return { tooLarge: true };
      }
      tooLarge = 0;
      sent = Date.now();
      if (full) whole = sent;
      return { body };
    },
    restart: () => {
      events = [];
      record.takeFullSnapshot(true);
    },
    stop: () => stop?.(),
  };
}
