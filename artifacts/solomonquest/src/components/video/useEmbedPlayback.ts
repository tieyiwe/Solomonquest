import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { YOUTUBE_EMBED_ORIGIN } from "@/lib/videoUrl";

/**
 * Talks to a YouTube player iframe through window.postMessage, the same
 * protocol YouTube's own iframe API library uses, so no third-party script is
 * loaded into the page (the CSP allows scripts from this site only).
 *
 * The embed is opened with enablejsapi=1&origin=<this site>, then:
 *   → {"event":"listening","id":…,"channel":"widget"}   (repeated until it answers)
 *   ← {"event":"initialDelivery"|"infoDelivery","info":{currentTime,duration,playerState,playbackRate}}
 *   ← {"event":"onStateChange","info":<state>}           1 playing, 2 paused, 0 ended
 *   → {"event":"command","func":"seekTo","args":[s,true]} / "setPlaybackRate"
 *
 * Only messages whose origin is YouTube's player and whose source is this
 * very iframe are read; everything else is ignored. infoDelivery carries only
 * the fields that changed, so the latest values are merged.
 */

export interface PlaybackSample {
  currentTime: number;
  duration: number;
  playing: boolean;
  ended: boolean;
  rate: number;
}

const ALLOWED_ORIGINS = [YOUTUBE_EMBED_ORIGIN, "https://www.youtube.com"];
const HANDSHAKE_INTERVAL_MS = 400;
const HANDSHAKE_TRIES = 60; // ~24s before saying the player isn't answering

let nextId = 1;

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function useEmbedPlayback(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  enabled: boolean,
  onSample: (s: PlaybackSample) => void
) {
  const [connected, setConnected] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const idRef = useRef(`sq-player-${nextId++}`);
  const sampleRef = useRef<PlaybackSample>({ currentTime: 0, duration: 0, playing: false, ended: false, rate: 1 });
  const connectedRef = useRef(false);
  const onSampleRef = useRef(onSample);
  onSampleRef.current = onSample;

  const post = useCallback(
    (msg: Record<string, unknown>) => {
      const win = iframeRef.current?.contentWindow;
      if (!win) return;
      try {
        win.postMessage(JSON.stringify({ ...msg, id: idRef.current, channel: "widget" }), YOUTUBE_EMBED_ORIGIN);
      } catch {
        /* frame navigated elsewhere: nothing to do */
      }
    },
    [iframeRef]
  );

  const subscribe = useCallback(() => {
    post({ event: "listening" });
    for (const ev of ["onReady", "onStateChange", "onPlaybackRateChange"]) {
      post({ event: "command", func: "addEventListener", args: [ev] });
    }
  }, [post]);

  const seekTo = useCallback((seconds: number) => post({ event: "command", func: "seekTo", args: [Math.max(0, seconds), true] }), [post]);
  const setRate = useCallback((rate: number) => post({ event: "command", func: "setPlaybackRate", args: [rate] }), [post]);

  useEffect(() => {
    if (!enabled) return;
    const emit = () => onSampleRef.current({ ...sampleRef.current });
    const markConnected = () => {
      if (connectedRef.current) return;
      connectedRef.current = true;
      setConnected(true);
      setGaveUp(false);
    };

    const onMessage = (e: MessageEvent) => {
      if (!ALLOWED_ORIGINS.includes(e.origin)) return;
      if (!iframeRef.current || e.source !== iframeRef.current.contentWindow) return;
      let data: unknown = e.data;
      if (typeof data === "string") {
        if (data.length > 100_000) return;
        try {
          data = JSON.parse(data);
        } catch {
          return;
        }
      }
      if (!data || typeof data !== "object") return;
      const msg = data as Record<string, unknown>;
      const s = sampleRef.current;
      const ev = msg.event;
      if (ev === "infoDelivery" || ev === "initialDelivery") {
        markConnected();
        const info = (msg.info ?? {}) as Record<string, unknown>;
        const ct = num(info.currentTime);
        const d = num(info.duration);
        const st = num(info.playerState);
        const r = num(info.playbackRate);
        if (ct !== null && ct >= 0) s.currentTime = ct;
        if (d !== null && d > 0) s.duration = d;
        if (st !== null) {
          s.playing = st === 1;
          s.ended = st === 0;
        }
        if (r !== null && r > 0) s.rate = r;
        emit();
      } else if (ev === "onStateChange") {
        markConnected();
        const st = num(msg.info);
        if (st !== null) {
          s.playing = st === 1;
          s.ended = st === 0;
          emit();
        }
      } else if (ev === "onPlaybackRateChange") {
        const r = num(msg.info);
        if (r !== null && r > 0) {
          s.rate = r;
          emit();
        }
      } else if (ev === "onReady") {
        markConnected();
      }
    };

    window.addEventListener("message", onMessage);
    // Keep saying hello until the player answers (it may still be loading).
    let tries = 0;
    const timer = window.setInterval(() => {
      if (connectedRef.current) {
        window.clearInterval(timer);
        return;
      }
      if (++tries > HANDSHAKE_TRIES) {
        window.clearInterval(timer);
        setGaveUp(true);
        return;
      }
      subscribe();
    }, HANDSHAKE_INTERVAL_MS);
    const frame = iframeRef.current;
    const onLoad = () => subscribe();
    frame?.addEventListener("load", onLoad);
    return () => {
      window.removeEventListener("message", onMessage);
      window.clearInterval(timer);
      frame?.removeEventListener("load", onLoad);
    };
  }, [enabled, iframeRef, subscribe]);

  return { connected, gaveUp, seekTo, setRate };
}
