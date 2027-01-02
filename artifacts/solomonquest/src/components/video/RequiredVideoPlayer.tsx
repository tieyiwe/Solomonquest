import { useRef, useState, useCallback, useEffect } from "react";
import { Play, Pause, Volume2, VolumeX, Lock, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { videoPositionKey } from "@/lib/deviceDrafts";
import { supabase } from "@/lib/supabase";
import { t } from "@/i18n";

interface RequiredVideoPlayerProps {
  src: string;
  onComplete?: () => void;
  className?: string;
  /** When set, periodically reports watch progress to the server as a
   *  backstop to this component's own (client-only) gating — see
   *  reportProgress below. */
  assignmentId?: string;
}

function formatTime(secs: number) {
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

// How often, at most, to ping the server with watch progress while playing.
// The video element's timeupdate event fires many times per second — we
// only want a periodic heartbeat, not a flood of requests.
const PROGRESS_REPORT_INTERVAL_MS = 12_000;
const FINAL_REPORT_EVERY_MS = 5_000;
const FINAL_REPORT_TRIES = 36; // 3 minutes, as the YouTube player does

export function RequiredVideoPlayer({ src, onComplete, className = "", assignmentId }: RequiredVideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const maxWatchedRef = useRef(0);
  const lastReportedAtRef = useRef(0);
  const lastReportedSecondsRef = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [completed, setCompleted] = useState(false);
  const [seekBlocked, setSeekBlocked] = useState(false);
  // Resume: a student interrupted on a phone (a call, the screen locking)
  // picks up where they stopped instead of rewatching from 0:00 — which they
  // couldn't skip through. The server's record wins for assignments; this
  // device's copy covers lessons and the seconds since the last report.
  // Per account: on a shared computer the next student started at the last
  // one's position and could skip the part they never watched.
  const { user } = useAuth();
  const storageKey = videoPositionKey(user?.id ?? null, assignmentId ?? src);
  const [resumeAt, setResumeAt] = useState<number | null>(() => {
    try {
      const v = Number(localStorage.getItem(storageKey));
      return Number.isFinite(v) && v > 0 ? v : null;
    } catch {
      return null;
    }
  });
  const [resumedFrom, setResumedFrom] = useState<number | null>(null);
  const resumeAppliedRef = useRef(false);
  const lastSavedLocalRef = useRef(0);

  const saveLocal = useCallback(
    (secs: number) => {
      try {
        localStorage.setItem(storageKey, String(Math.floor(secs)));
      } catch {
        /* storage unavailable */
      }
    },
    [storageKey]
  );

  useEffect(() => {
    if (!assignmentId) return;
    let cancelled = false;
    supabase.auth.getSession().then(({ data: { session } }) =>
      fetch(`/api/assignments/${assignmentId}/watch-progress`, {
        headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((p) => {
          if (cancelled || !p || resumeAppliedRef.current) return;
          const server = Number(p.maxWatchedSeconds) || 0;
          if (server > 0) setResumeAt(server);
        })
        .catch(() => {})
    );
    return () => {
      cancelled = true;
    };
  }, [assignmentId]);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play();
    else v.pause();
  };

  const toggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
  };

  // Prevent seeking forward past the max watched position
  const handleSeeking = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.currentTime > maxWatchedRef.current + 0.5) {
      v.currentTime = maxWatchedRef.current;
      setSeekBlocked(true);
      setTimeout(() => setSeekBlocked(false), 1200);
    }
  }, []);

  // Reports current watch progress to the server — an authoritative
  // backstop to the client-only gating above (which a student could bypass
  // via devtools or a direct API call). Fire-and-forget: a failed report
  // never blocks playback or the existing client-side UX.
  const reportProgress = useCallback(
    async (watchedSeconds: number): Promise<boolean> => {
      if (!assignmentId) return true;
      const v = videoRef.current;
      const durationSeconds = v?.duration;
      if (!durationSeconds || !Number.isFinite(durationSeconds)) return true;
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const res = await fetch(`/api/assignments/${assignmentId}/watch-progress`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session?.access_token ?? ""}`,
          },
          body: JSON.stringify({ watchedSeconds, durationSeconds }),
        });
        return res.ok && (await res.json().catch(() => null))?.completed === true;
      } catch {
        return false; // the next periodic tick, or the completion report below, tries again
      }
    },
    [assignmentId]
  );

  const handleTimeUpdate = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.currentTime > maxWatchedRef.current) {
      maxWatchedRef.current = v.currentTime;
    }
    setCurrentTime(v.currentTime);
    if (maxWatchedRef.current - lastSavedLocalRef.current >= 5) {
      lastSavedLocalRef.current = maxWatchedRef.current;
      saveLocal(maxWatchedRef.current);
    }

    const now = Date.now();
    if (
      assignmentId &&
      now - lastReportedAtRef.current >= PROGRESS_REPORT_INTERVAL_MS &&
      maxWatchedRef.current > lastReportedSecondsRef.current
    ) {
      lastReportedAtRef.current = now;
      lastReportedSecondsRef.current = maxWatchedRef.current;
      void reportProgress(maxWatchedRef.current);
    }
  }, [assignmentId, reportProgress, saveLocal]);

  // Pausing or leaving the app (phones) saves the position right away.
  const flushProgress = useCallback(() => {
    if (maxWatchedRef.current <= 0) return;
    saveLocal(maxWatchedRef.current);
    if (assignmentId && maxWatchedRef.current > lastReportedSecondsRef.current) {
      lastReportedAtRef.current = Date.now();
      lastReportedSecondsRef.current = maxWatchedRef.current;
      void reportProgress(maxWatchedRef.current);
    }
  }, [assignmentId, reportProgress, saveLocal]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flushProgress();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [flushProgress]);

  const applyResume = useCallback(() => {
    const v = videoRef.current;
    if (!v || resumeAppliedRef.current || !resumeAt || !Number.isFinite(v.duration) || v.duration <= 0) return;
    resumeAppliedRef.current = true;
    const at = Math.min(resumeAt, Math.max(0, v.duration - 1));
    if (at < 3) return;
    maxWatchedRef.current = Math.max(maxWatchedRef.current, at);
    v.currentTime = at;
    setCurrentTime(at);
    setResumedFrom(at);
  }, [resumeAt]);

  useEffect(() => {
    applyResume();
  }, [applyResume, duration]);

  const handleEnded = useCallback(() => {
    setCompleted(true);
    setPlaying(false);
    // Always send one final report on completion, regardless of the
    // periodic-interval throttle above, so the server's record reflects
    // the true end-of-video position right away.
    lastReportedAtRef.current = Date.now();
    lastReportedSecondsRef.current = maxWatchedRef.current;
    // Until the server has it: a report lost to a dropped line at the very end
    // left a video watched in full whose assignment could not be handed in.
    void (async () => {
      for (let i = 0; i < FINAL_REPORT_TRIES && mounted.current; i++) {
        if (await reportProgress(maxWatchedRef.current)) return;
        await new Promise((r) => setTimeout(r, FINAL_REPORT_EVERY_MS));
      }
    })();
    onComplete?.();
  }, [onComplete, reportProgress]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const handleLoadedMetadata = () => {
    const v = videoRef.current;
    if (!v) return;
    setDuration(v.duration);
    applyResume();
  };

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onPlay = () => setPlaying(true);
    const onPause = () => {
      setPlaying(false);
      flushProgress();
    };
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    return () => {
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
    };
  }, [flushProgress]);

  const watchedPercent = duration > 0 ? (maxWatchedRef.current / duration) * 100 : 0;
  const currentPercent = duration > 0 ? (currentTime / duration) * 100 : 0;
  const remaining = duration - currentTime;

  return (
    <div className={`relative bg-black rounded-xl overflow-hidden ${className}`}>
      {/* Completed overlay */}
      {completed && (
        <div className="absolute inset-0 z-10 bg-black/70 flex flex-col items-center justify-center gap-3">
          <CheckCircle2 className="h-16 w-16 text-green-400" />
          <p className="text-white text-lg font-semibold">{t("video.complete")}</p>
          <p className="text-white/70 text-sm">{t("video.proceed")}</p>
        </div>
      )}

      {/* Seek blocked flash */}
      {seekBlocked && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 z-20 bg-destructive/90 text-destructive-foreground text-xs font-semibold px-3 py-1.5 rounded-full flex items-center gap-1.5 pointer-events-none">
          <Lock className="h-3.5 w-3.5" />
          {t("video.cannotSkip")}
        </div>
      )}

      {/* Video element (no native controls) */}
      <video
        ref={videoRef}
        src={src}
        className="w-full aspect-video bg-black"
        onTimeUpdate={handleTimeUpdate}
        onSeeking={handleSeeking}
        onEnded={handleEnded}
        onLoadedMetadata={handleLoadedMetadata}
        onClick={togglePlay}
        playsInline
      />

      {/* Custom controls */}
      <div className="bg-gray-900 px-4 py-3 space-y-2">
        {/* Progress bars */}
        <div className="relative h-2 bg-gray-700 rounded-full overflow-hidden cursor-default">
          {/* Max watched (lighter) */}
          <div
            className="absolute left-0 top-0 h-full bg-primary/40 rounded-full transition-all"
            style={{ width: `${watchedPercent}%` }}
          />
          {/* Current position (brighter) */}
          <div
            className="absolute left-0 top-0 h-full bg-primary rounded-full transition-all"
            style={{ width: `${currentPercent}%` }}
          />
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="h-10 w-10 sm:h-8 sm:w-8 text-white hover:text-white hover:bg-white/10"
              onClick={togglePlay}
              aria-label={playing ? t("video.pause") : t("video.play")}
            >
              {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-10 w-10 sm:h-8 sm:w-8 text-white hover:text-white hover:bg-white/10"
              onClick={toggleMute}
              aria-label={muted ? t("video.unmute") : t("video.mute")}
            >
              {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </Button>
            <span className="text-white/70 text-xs tabular-nums">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
            {resumedFrom != null && currentTime - resumedFrom < 10 && (
              <span className="text-white/70 text-xs" role="status" data-testid="video-resumed">
                {t("video.resumed", { time: formatTime(resumedFrom) })}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {!completed && (
              <div className="flex items-center gap-1.5 text-xs text-white/70">
                <Lock className="h-3 w-3" />
                <span>{t("video.remaining", { time: formatTime(remaining) })}</span>
              </div>
            )}
            {completed && (
              <div className="flex items-center gap-1.5 text-xs text-green-400 font-semibold">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {t("video.watched")}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
