import { useEffect, useRef, useState } from "react";
import { Replayer } from "@rrweb/replay";
import "@rrweb/replay/dist/style.css";
import { MonitorPlay } from "lucide-react";
import { useKeepAwake } from "@/lib/idleLock";
import { t } from "@/i18n";
import { lockFrame, safeEvent } from "./safePicture";

// What arrives is whatever the helper's browser chose to send: a small parcel
// can unpack to gigabytes, and a page can claim any height. Neither may
// freeze this screen, where the Stop button is.
const MAX_UNPACKED = 16_000_000;
const MAX_RATIO = 4;

async function unpack(body: string): Promise<unknown[]> {
  const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let size = 0; ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_UNPACKED) {
      void reader.cancel();
      throw new Error("too large");
    }
    parts.push(value as Uint8Array<ArrayBuffer>);
  }
  const v = JSON.parse(await new Blob(parts).text()) as unknown;
  if (!Array.isArray(v)) throw new Error("not a picture");
  return v;
}

/**
 * The helper's screen as it happens, mouse included. A picture only: it is
 * drawn in a sandboxed frame where no script runs, and nothing in it can be
 * clicked. `frames` are the parcels that came with the last answer; each is drawn once.
 */
export function LiveScreen({ frames }: { frames: { id: number; body: string }[] }) {
  const box = useRef<HTMLDivElement>(null);
  const player = useRef<Replayer | null>(null);
  const size = useRef<{ width: number; height: number } | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const seen = useRef(0);
  const [started, setStarted] = useState(false);
  // Watching someone work in one's account: the Stop button must stay in reach.
  useKeepAwake(true);
  const [unreadable, setUnreadable] = useState(false);

  const fit = () => {
    const el = box.current;
    const wrap = player.current?.wrapper;
    if (!el || !wrap || !size.current) return;
    const scale = el.clientWidth / size.current.width;
    wrap.style.transformOrigin = "0 0";
    wrap.style.transform = `scale(${scale})`;
    // A desktop shown on a phone is tiny: the pointer keeps its size.
    const mouse = wrap.querySelector<HTMLElement>(".replayer-mouse");
    if (mouse) {
      mouse.style.transformOrigin = "0 0";
      mouse.style.transform = `scale(${Math.min(3.5, Math.max(1, 1 / scale))})`;
    }
    el.style.height = `${Math.round(Math.min(size.current.height * scale, el.clientWidth * MAX_RATIO))}px`;
  };

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => {
      ro.disconnect();
      player.current?.destroy();
      player.current = null;
    };
  }, []);

  useEffect(() => {
    for (const f of frames) {
      if (f.id <= seen.current) continue;
      seen.current = f.id;
      queue.current = queue.current.then(async () => {
        try {
          const events = (await unpack(f.body)) as { type: number; timestamp: number; data: { width?: number; height?: number } }[];
          for (const e of events) {
            // Page size (rrweb Meta event): redrawn to fit.
            if (e.type === 4 && e.data.width && e.data.height) size.current = { width: e.data.width, height: e.data.height };
            if (!player.current) {
              if (!box.current) return;
              if (e.type !== 4) continue; // start with a whole page
              player.current = new Replayer([], { root: box.current, liveMode: true, mouseTail: true, triggerFocus: false, pauseAnimation: true, showWarning: false, showDebug: false });
              lockFrame(player.current.iframe.contentDocument);
              player.current.on("resize", fit);
              player.current.startLive(e.timestamp - 300);
              setStarted(true);
            }
            const safe = safeEvent(e);
            if (safe) player.current.addEvent(safe as never);
            if (e.type === 2) setUnreadable(false);
          }
          fit();
        } catch {
          // The next whole page puts it right; until then say that what is on show isn't what they are doing.
          setUnreadable(true);
        }
      });
    }
  }, [frames]);

  return (
    <div className="relative overflow-hidden rounded-lg border border-border bg-muted" data-testid="live-screen" data-started={started || undefined}>
      <div ref={box} className="pointer-events-none min-h-40 w-full overflow-hidden" aria-hidden="true" />
      {started && unreadable ? <p role="status" data-testid="live-unreadable" className="absolute inset-x-0 top-0 bg-warning p-2 text-center text-sm font-medium text-warning-foreground">{t("helpSessions.live.unreadable")}</p> : null}
      {!started && (
        <p className="absolute inset-0 flex items-center justify-center gap-2 p-4 text-center text-sm text-muted-foreground">
          <MonitorPlay size={16} aria-hidden="true" /> {t("helpSessions.live.waiting")}
        </p>
      )}
    </div>
  );
}
