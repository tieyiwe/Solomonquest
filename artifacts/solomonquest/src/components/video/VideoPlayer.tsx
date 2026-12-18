import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, ExternalLink, Eye, Loader2, Lock, PlayCircle, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RequiredVideoPlayer } from "@/components/video/RequiredVideoPlayer";
import { useEmbedPlayback, type PlaybackSample } from "@/components/video/useEmbedPlayback";
import { parseVideoUrl, youtubeEmbedUrl, type ParsedVideo } from "@/lib/videoUrl";
import { fetchWatchProgress, reportWatchProgress } from "@/lib/watchProgress";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

/**
 * One player for every teacher video: YouTube and Google Drive play inside
 * the page in the same 16:9 frame. Teachers can only add those two now; a
 * direct video file saved earlier keeps playing with the existing players
 * (same as before, so required-watch assignments made with one still
 * complete), and a link that can't be played here (an old Vimeo link)
 * becomes a small "Open video" card.
 *
 * "Must watch fully":
 *  - Direct files: RequiredVideoPlayer (unchanged).
 *  - YouTube: followed through the player's postMessage API (see
 *    useEmbedPlayback). The furthest point reached is kept; jumping more than
 *    SKIP_TOLERANCE_S past it is pulled back; speed is capped at MAX_RATE.
 *    Done at COMPLETE_FRACTION of the length. For an assignment, progress
 *    goes to the same /watch-progress endpoint the file player uses, and the
 *    server (which limits progress to about real time) decides "completed".
 *  - Google Drive has no player API, so watching can't be followed. The
 *    student confirms with "I've watched this video", which unlocks after
 *    the video's length (when the teacher saved it) or DRIVE_MIN_DWELL_S has
 *    passed with the page visible. For an assignment, that time on the page
 *    is reported as progress, so the server's own checks still apply.
 */

export const COMPLETE_FRACTION = 0.95;
export const SKIP_TOLERANCE_S = 4;
export const MAX_RATE = 1.5;
/** Drive videos whose length isn't known: minimum visible time on the page
 *  before the student may confirm they watched it. */
export const DRIVE_MIN_DWELL_S = 120;
const REPORT_INTERVAL_MS = 10_000;
const VERIFY_RETRY_MS = 5_000;
const VERIFY_MAX_TRIES = 36; // 3 minutes

function fmt(secs: number) {
  const s = Math.max(0, Math.round(secs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

function providerName(kind: "youtube" | "drive") {
  return kind === "youtube" ? "YouTube" : "Google Drive";
}

/** The shared look: a rounded 16:9 frame with a loading shimmer, and a
 *  slim caption row with the title and an "Open in …" link. */
export function VideoFrame({
  title,
  provider,
  openUrl,
  showOpenLink = true,
  loaded,
  children,
  overlay,
  footer,
  className,
}: {
  title?: string;
  provider?: "youtube" | "drive";
  openUrl?: string;
  showOpenLink?: boolean;
  loaded: boolean;
  children: ReactNode;
  overlay?: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  return (
    <figure className={cn("w-full overflow-hidden rounded-2xl border bg-card shadow-sm", className)} data-testid="video-frame" data-provider={provider}>
      <div className="relative aspect-video w-full bg-black">
        {!loaded && (
          <div className="absolute inset-0 flex animate-pulse flex-col items-center justify-center gap-2 bg-gradient-to-br from-slate-900 to-slate-800 text-white/70" aria-hidden="true">
            <PlayCircle className="h-12 w-12" />
            <span className="text-xs">{t("video.player.loading")}</span>
          </div>
        )}
        {children}
        {overlay}
      </div>
      {(title || (showOpenLink && openUrl) || footer) && (
        <figcaption className="space-y-2 px-3 py-2.5 sm:px-4">
          {(title || (showOpenLink && openUrl)) && (
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              {title && <span className="min-w-0 truncate text-sm font-medium">{title}</span>}
              {showOpenLink && openUrl && provider && (
                <a
                  href={openUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ml-auto inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-primary hover:underline"
                >
                  <ExternalLink className="h-3 w-3" />
                  {t("video.player.openIn", { provider: providerName(provider) })}
                </a>
              )}
            </div>
          )}
          {footer}
        </figcaption>
      )}
    </figure>
  );
}

const IFRAME_ALLOW = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen";

function EmbedIframe({
  src,
  title,
  onLoad,
  iframeRef,
}: {
  src: string;
  title: string;
  onLoad: () => void;
  iframeRef?: React.RefObject<HTMLIFrameElement | null>;
}) {
  return (
    <iframe
      ref={iframeRef}
      src={src}
      title={title}
      className="absolute inset-0 h-full w-full border-0"
      allow={IFRAME_ALLOW}
      allowFullScreen
      referrerPolicy="strict-origin-when-cross-origin"
      loading="lazy"
      onLoad={onLoad}
    />
  );
}

/** A plain embedded player (no tracking). */
function PlainEmbed({ video, title }: { video: Extract<ParsedVideo, { kind: "youtube" | "drive" }>; title?: string }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <VideoFrame title={title} provider={video.kind} openUrl={video.watchUrl} loaded={loaded}>
      <EmbedIframe src={video.embedUrl} title={title || t("video.lessonVideo")} onLoad={() => setLoaded(true)} />
    </VideoFrame>
  );
}

/** Progress bar + status row under a tracked player. */
function WatchStatus({
  watched,
  duration,
  completed,
  children,
}: {
  watched: number;
  duration: number;
  completed: boolean;
  children?: ReactNode;
}) {
  const pct = duration > 0 ? Math.min(100, (watched / duration) * 100) : 0;
  return (
    <div className="space-y-1.5" data-testid="watch-status">
      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label={t("video.player.progressLabel")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
      >
        <div className={cn("h-full rounded-full transition-all", completed ? "bg-success" : "bg-primary")} style={{ width: `${completed ? 100 : pct}%` }} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
        {completed ? (
          <span className="inline-flex items-center gap-1 font-semibold text-success">
            <CheckCircle2 className="h-3.5 w-3.5" /> {t("video.watched")}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <Lock className="h-3 w-3" /> {t("video.player.tracked")}
          </span>
        )}
        {duration > 0 && !completed && (
          <span className="tabular-nums text-muted-foreground" data-testid="watch-progress-text">
            {t("video.player.watchedOf", { watched: fmt(watched), total: fmt(duration) })}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}

/** Calls the server until it agrees the video was watched (it limits progress
 *  to about real time, so it may lag a few seconds behind the player). */
function useServerCompletion(assignmentId: string | undefined, onDone: () => void) {
  const [state, setState] = useState<"idle" | "saving" | "error" | "notOpen">("idle");
  const busy = useRef(false);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const confirm = useCallback(
    async (watched: number, duration: number | null) => {
      if (!assignmentId) {
        doneRef.current();
        return;
      }
      if (busy.current) return;
      busy.current = true;
      setState("saving");
      for (let i = 0; i < VERIFY_MAX_TRIES; i++) {
        const r = await reportWatchProgress(assignmentId, watched, duration);
        if (r.ok && r.progress.completed) {
          busy.current = false;
          setState("idle");
          doneRef.current();
          return;
        }
        if (!r.ok && r.status === 403 && r.code === "not_open_yet") {
          busy.current = false;
          setState("notOpen");
          return;
        }
        if (!r.ok && r.status >= 400 && r.status < 500 && r.status !== 429) break;
        await new Promise((res) => setTimeout(res, VERIFY_RETRY_MS));
      }
      busy.current = false;
      setState("error");
    },
    [assignmentId]
  );
  return { state, confirm };
}

function ServerState({ state }: { state: "idle" | "saving" | "error" | "notOpen" }) {
  if (state === "saving")
    return (
      <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite">
        <Loader2 className="h-3 w-3 animate-spin" /> {t("video.player.saving")}
      </p>
    );
  if (state === "error")
    return (
      <p className="inline-flex items-center gap-1.5 text-xs text-destructive" role="alert">
        <TriangleAlert className="h-3 w-3" /> {t("video.player.saveFailed")}
      </p>
    );
  if (state === "notOpen")
    return (
      <p className="inline-flex items-center gap-1.5 text-xs text-warning" role="alert">
        <Lock className="h-3 w-3" /> {t("video.player.notOpen")}
      </p>
    );
  return null;
}

/** YouTube with "must watch fully". */
function TrackedYouTube({
  video,
  title,
  assignmentId,
  onComplete,
}: {
  video: Extract<ParsedVideo, { kind: "youtube" }>;
  title?: string;
  assignmentId?: string;
  onComplete?: () => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [src] = useState(() => youtubeEmbedUrl(video.id, { trackOrigin: window.location.origin }));
  const maxRef = useRef(0);
  const durationRef = useRef(0);
  const lastReportAt = useRef(0);
  const lastReported = useRef(0);
  const [watched, setWatched] = useState(0);
  const [duration, setDuration] = useState(0);
  const [completed, setCompleted] = useState(false);
  const completedRef = useRef(false);
  const [flash, setFlash] = useState<string | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);

  const showFlash = (text: string) => {
    setFlash(text);
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), 1600);
  };

  const finish = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    setCompleted(true);
    onComplete?.();
  }, [onComplete]);
  const server = useServerCompletion(assignmentId, finish);

  // Resume where the server says the student got to, or show it as done.
  useEffect(() => {
    if (!assignmentId) return;
    let cancelled = false;
    fetchWatchProgress(assignmentId).then((p) => {
      if (cancelled || !p) return;
      if (p.maxWatchedSeconds > maxRef.current) {
        maxRef.current = p.maxWatchedSeconds;
        lastReported.current = p.maxWatchedSeconds;
        setWatched(p.maxWatchedSeconds);
      }
      if (p.completed) {
        completedRef.current = true;
        setCompleted(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [assignmentId]);

  const player = useEmbedPlayback(iframeRef, true, (s: PlaybackSample) => onSample(s));

  function onSample(s: PlaybackSample) {
    if (s.duration > 0 && s.duration !== durationRef.current) {
      durationRef.current = s.duration;
      setDuration(s.duration);
    }
    if (completedRef.current) return;
    if (s.rate > MAX_RATE + 0.01) {
      player.setRate(MAX_RATE);
      showFlash(t("video.player.speedLimited", { rate: MAX_RATE }));
    }
    if (s.currentTime > maxRef.current + SKIP_TOLERANCE_S) {
      player.seekTo(maxRef.current);
      showFlash(t("video.cannotSkip"));
      return;
    }
    if (s.currentTime > maxRef.current) {
      maxRef.current = s.currentTime;
      setWatched(s.currentTime);
    }
    const d = durationRef.current;
    const now = Date.now();
    if (assignmentId && d > 0 && maxRef.current > lastReported.current && now - lastReportAt.current >= REPORT_INTERVAL_MS) {
      lastReportAt.current = now;
      lastReported.current = maxRef.current;
      void reportWatchProgress(assignmentId, maxRef.current, d);
    }
    if (d > 0 && (maxRef.current >= d * COMPLETE_FRACTION || (s.ended && maxRef.current >= d - SKIP_TOLERANCE_S))) {
      void server.confirm(Math.max(maxRef.current, d * COMPLETE_FRACTION), d);
    }
  }

  return (
    <VideoFrame
      title={title}
      provider="youtube"
      openUrl={video.watchUrl}
      showOpenLink={player.gaveUp}
      loaded={loaded}
      overlay={
        flash ? (
          <div className="pointer-events-none absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-destructive/90 px-3 py-1.5 text-xs font-semibold text-destructive-foreground" role="status" data-testid="skip-flash">
            <Lock className="h-3.5 w-3.5" /> {flash}
          </div>
        ) : null
      }
      footer={
        <WatchStatus watched={watched} duration={duration} completed={completed}>
          {!completed && !player.connected && !player.gaveUp && loaded && (
            <p className="text-xs text-muted-foreground">{t("video.player.pressPlay")}</p>
          )}
          {!completed && player.gaveUp && (
            <p className="text-xs text-warning" role="alert">
              {t("video.player.notConnected")} {t("video.player.openNoCredit")}
            </p>
          )}
          <ServerState state={server.state} />
        </WatchStatus>
      }
    >
      <EmbedIframe iframeRef={iframeRef} src={src} title={title || t("video.lessonVideo")} onLoad={() => setLoaded(true)} />
    </VideoFrame>
  );
}

/** Google Drive with "must watch fully": an honest confirmation instead. */
function DriveWatchConfirm({
  video,
  title,
  assignmentId,
  knownDurationSeconds,
  onComplete,
}: {
  video: Extract<ParsedVideo, { kind: "drive" }>;
  title?: string;
  assignmentId?: string;
  knownDurationSeconds?: number | null;
  onComplete?: () => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const required = knownDurationSeconds && knownDurationSeconds > 0 ? Math.round(knownDurationSeconds) : DRIVE_MIN_DWELL_S;
  const [elapsed, setElapsed] = useState(0);
  const elapsedRef = useRef(0);
  const [hidden, setHidden] = useState(typeof document !== "undefined" && document.visibilityState === "hidden");
  const [completed, setCompleted] = useState(false);
  const completedRef = useRef(false);
  const lastReportAt = useRef(0);

  const finish = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    setCompleted(true);
    onComplete?.();
  }, [onComplete]);
  const server = useServerCompletion(assignmentId, finish);

  useEffect(() => {
    if (!assignmentId) return;
    let cancelled = false;
    fetchWatchProgress(assignmentId).then((p) => {
      if (cancelled || !p) return;
      if (p.completed) {
        completedRef.current = true;
        setCompleted(true);
      } else if (p.maxWatchedSeconds > elapsedRef.current) {
        elapsedRef.current = Math.min(required, p.maxWatchedSeconds);
        setElapsed(elapsedRef.current);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [assignmentId, required]);

  // Count only time with the page visible.
  useEffect(() => {
    const onVis = () => setHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  useEffect(() => {
    if (completed || hidden) return;
    const id = window.setInterval(() => {
      if (elapsedRef.current >= required) return;
      elapsedRef.current += 1;
      setElapsed(elapsedRef.current);
      const now = Date.now();
      if (assignmentId && now - lastReportAt.current >= REPORT_INTERVAL_MS) {
        lastReportAt.current = now;
        void reportWatchProgress(assignmentId, elapsedRef.current, required);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [completed, hidden, required, assignmentId]);

  const remaining = Math.max(0, required - elapsed);
  return (
    <VideoFrame
      title={title}
      provider="drive"
      openUrl={video.watchUrl}
      loaded={loaded}
      footer={
        completed ? (
          <WatchStatus watched={required} duration={required} completed />
        ) : (
          <div className="space-y-2 rounded-lg border border-dashed bg-muted/40 p-3" data-testid="drive-confirm">
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <Eye className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {t("video.drive.cantTrack")}{" "}
                {knownDurationSeconds
                  ? t("video.drive.bodyKnown", { time: fmt(required) })
                  : t("video.drive.bodyUnknown", { time: fmt(required) })}
              </span>
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={remaining > 0 || server.state === "saving"} onClick={() => void server.confirm(required, required)} data-testid="drive-confirm-button">
                {server.state === "saving" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />}
                {t("video.drive.confirm")}
              </Button>
              {remaining > 0 && (
                <span className="text-xs tabular-nums text-muted-foreground" data-testid="drive-wait">
                  {hidden ? t("video.drive.paused") : t("video.drive.waitFor", { time: fmt(remaining) })}
                </span>
              )}
            </div>
            <ServerState state={server.state} />
          </div>
        )
      }
    >
      <EmbedIframe src={video.embedUrl} title={title || t("video.lessonVideo")} onLoad={() => setLoaded(true)} />
    </VideoFrame>
  );
}

/** A saved link that can't play inside the platform (an old Vimeo link). */
export function UnsupportedVideoCard({ video }: { video: Extract<ParsedVideo, { kind: "unsupported" }> }) {
  const isVimeo = video.reason === "vimeo";
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3 sm:p-4" data-testid="video-unsupported">
      <PlayCircle className="h-8 w-8 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1 text-sm">
        {isVimeo ? t("video.player.vimeoCard") : t("video.player.unsupportedCard")}
      </p>
      {video.openUrl && (
        <a
          href={video.openUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium hover:border-primary/40 hover:text-primary"
        >
          <ExternalLink className="h-3.5 w-3.5" /> {t("video.player.openVideo")}
        </a>
      )}
    </div>
  );
}

export interface VideoPlayerProps {
  url: string;
  title?: string;
  /** "Must watch fully". */
  requireWatch?: boolean;
  /** A video assignment: progress goes to its /watch-progress record. */
  assignmentId?: string;
  /** The length the teacher saved, when known (Drive confirmation wait). */
  knownDurationSeconds?: number | null;
  onComplete?: () => void;
  /** Direct files in a video assignment always use the no-skip player (as before). */
  fileAlwaysRequired?: boolean;
}

export function VideoPlayer({ url, title, requireWatch = false, assignmentId, knownDurationSeconds, onComplete, fileAlwaysRequired }: VideoPlayerProps) {
  const v = parseVideoUrl(url);
  if (!v) return null;
  if (v.kind === "unsupported") return <UnsupportedVideoCard video={v} />;
  if (v.kind === "file") {
    if (requireWatch || fileAlwaysRequired) return <RequiredVideoPlayer src={v.src} assignmentId={assignmentId} onComplete={onComplete} />;
    return <video src={v.src} controls playsInline className="aspect-video w-full rounded-2xl bg-black" onEnded={onComplete} />;
  }
  if (!requireWatch) return <PlainEmbed video={v} title={title} />;
  if (v.kind === "youtube") return <TrackedYouTube key={v.id} video={v} title={title} assignmentId={assignmentId} onComplete={onComplete} />;
  return <DriveWatchConfirm key={v.id} video={v} title={title} assignmentId={assignmentId} knownDurationSeconds={knownDurationSeconds} onComplete={onComplete} />;
}
