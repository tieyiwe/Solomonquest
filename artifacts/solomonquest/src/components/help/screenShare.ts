/**
 * The helper's screen, for the person being helped: what the page looks like,
 * the mouse, clicks and typing (rrweb), packed for POST /help/…/screen.
 * Passwords are never in it. Loaded only in a helper's tab.
 */
import { record } from "@rrweb/record";

type Ev = { type: number; timestamp: number };
const FULL = 2; // rrweb EventType.FullSnapshot
const MAX = 1_400_000;

async function pack(events: unknown[]): Promise<string> {
  const stream = new Blob([JSON.stringify(events)]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export interface Share {
  /** What happened since the last call, or null. */
  take: () => Promise<{ body: string; full: boolean } | null>;
  /** Start again with the whole page (something was lost on the way). */
  restart: () => void;
  stop: () => void;
}

export function shareScreen(): Share {
  let events: Ev[] = [];
  const stop = record({
    emit: (e) => { events.push(e as unknown as Ev); },
    checkoutEveryNms: 30_000,
    maskInputOptions: { password: true },
    sampling: { mousemove: 80, scroll: 150, input: "last" },
    inlineStylesheet: true,
    recordCanvas: false,
    collectFonts: false,
    blockSelector: "[data-help-private]",
  });
  return {
    take: async () => {
      if (!events.length) return null;
      // A new full picture starts its own parcel, so the watcher can begin there.
      const at = events.findIndex((e, i) => i > 0 && e.type === 4 && events[i + 1]?.type === FULL);
      const batch = at > 0 ? events.splice(0, at) : events.splice(0);
      const body = await pack(batch);
      if (body.length > MAX) return null; // a page too large to show; the list of changes still is
      return { body, full: batch.some((e) => e.type === FULL) };
    },
    restart: () => {
      events = [];
      record.takeFullSnapshot(true);
    },
    stop: () => stop?.(),
  };
}
