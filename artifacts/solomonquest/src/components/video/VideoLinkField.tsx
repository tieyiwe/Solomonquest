import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, HardDrive, Info, Youtube } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { VideoFrame } from "@/components/video/VideoPlayer";
import { useEmbedPlayback } from "@/components/video/useEmbedPlayback";
import { isTeacherVideoLink, parseVideoUrl, youtubeEmbedUrl, type ParsedVideo } from "@/lib/videoUrl";
import { supabase } from "@/lib/supabase";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

/**
 * The teacher's video link field (lessons and video assignments): how-to
 * steps for YouTube (Unlisted) and Google Drive, a live "detected" badge,
 * warnings for playlists, channels, folders, Vimeo and direct files, a YouTube
 * private/deleted check, and a preview of the player students will see.
 * For YouTube the preview also reads the video's length (onDuration).
 */

type LinkCheck = { status: "ok" | "private" | "not_found" | "unknown"; title?: string | null };

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/** Asks the server whether YouTube knows the video (private/deleted links
 *  fail). Advisory only: any failure just shows nothing. */
function useYouTubeCheck(id: string | null): LinkCheck | null {
  const [result, setResult] = useState<{ id: string; check: LinkCheck } | null>(null);
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        const res = await fetch(`/api/video-links/youtube-check?id=${encodeURIComponent(id)}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) return;
        const body = (await res.json()) as LinkCheck;
        if (!cancelled) setResult({ id, check: body });
      } catch {
        /* advisory only */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);
  return result && result.id === id ? result.check : null;
}

function Badge({ tone, icon, children, testId }: { tone: "ok" | "warn" | "bad" | "info"; icon: React.ReactNode; children: React.ReactNode; testId?: string }) {
  return (
    <span
      data-testid={testId}
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium",
        tone === "ok" && "border-success/30 bg-success/10 text-success",
        tone === "warn" && "border-warning/40 bg-warning/10 text-warning",
        tone === "bad" && "border-destructive/30 bg-destructive/10 text-destructive",
        tone === "info" && "border-border bg-muted text-muted-foreground"
      )}
    >
      {icon}
      <span className="min-w-0">{children}</span>
    </span>
  );
}

function reasonText(v: Extract<ParsedVideo, { kind: "unsupported" }>) {
  switch (v.reason) {
    case "youtube-playlist":
      return t("video.link.reason.youtubePlaylist");
    case "youtube-channel":
      return t("video.link.reason.youtubeChannel");
    case "vimeo":
      return t("video.link.reason.vimeo");
    case "drive-folder":
      return t("video.link.reason.driveFolder");
    case "google-doc":
      return t("video.link.reason.googleDoc");
    case "drive-other":
      return t("video.link.reason.driveOther");
    default:
      return t("video.link.reason.youtubeOther");
  }
}

function YouTubePreview({ id, onDuration }: { id: string; onDuration?: (seconds: number) => void }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  const sent = useRef(0);
  const [src] = useState(() => youtubeEmbedUrl(id, { trackOrigin: window.location.origin }));
  useEmbedPlayback(ref, !!onDuration, (s) => {
    if (onDuration && s.duration > 0 && Math.round(s.duration) !== sent.current) {
      sent.current = Math.round(s.duration);
      onDuration(s.duration);
    }
  });
  return (
    <VideoFrame provider="youtube" openUrl={`https://www.youtube.com/watch?v=${id}`} loaded={loaded}>
      <iframe
        ref={ref}
        src={src}
        title={t("video.link.preview")}
        className="absolute inset-0 h-full w-full border-0"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
        allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
        onLoad={() => setLoaded(true)}
      />
    </VideoFrame>
  );
}

function DrivePreview({ embedUrl, watchUrl }: { embedUrl: string; watchUrl: string }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <VideoFrame provider="drive" openUrl={watchUrl} loaded={loaded}>
      <iframe
        src={embedUrl}
        title={t("video.link.preview")}
        className="absolute inset-0 h-full w-full border-0"
        allow="autoplay; fullscreen"
        allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
        onLoad={() => setLoaded(true)}
      />
    </VideoFrame>
  );
}

export function VideoLinkField({
  id,
  label,
  value,
  onChange,
  requireWatch = false,
  onDuration,
  placeholder,
  savedValue,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  requireWatch?: boolean;
  /** Called with the length the YouTube preview reports, and the link it is for. */
  onDuration?: (seconds: number, forUrl: string) => void;
  placeholder?: string;
  /** The link already saved, if any: an older unsupported link may stay. */
  savedValue?: string | null;
}) {
  const trimmed = value.trim();
  const parsed = trimmed ? parseVideoUrl(trimmed) : null;
  const debounced = useDebounced(trimmed, 500);
  const previewParsed = debounced ? parseVideoUrl(debounced) : null;
  const check = useYouTubeCheck(previewParsed?.kind === "youtube" ? previewParsed.id : null);
  const [helpOpen, setHelpOpen] = useState(!trimmed);

  let badge: React.ReactNode = null;
  if (trimmed && !parsed) {
    badge = <Badge tone="bad" icon={<AlertTriangle className="h-3.5 w-3.5" />} testId="video-link-badge">{t("video.link.invalid")}</Badge>;
  } else if (parsed?.kind === "youtube") {
    badge = <Badge tone="ok" icon={<Youtube className="h-3.5 w-3.5" />} testId="video-link-badge">{t("video.link.detectedYouTube")}</Badge>;
  } else if (parsed?.kind === "drive") {
    badge = <Badge tone="ok" icon={<HardDrive className="h-3.5 w-3.5" />} testId="video-link-badge">{t("video.link.detectedDrive")}</Badge>;
  } else if (parsed) {
    // Direct files and Vimeo can't be added any more; a link saved earlier
    // may stay as it is.
    badge = <Badge tone="bad" icon={<AlertTriangle className="h-3.5 w-3.5" />} testId="video-link-badge">{t("video.link.unsupported")}</Badge>;
  }
  const keptLegacy = !!parsed && !isTeacherVideoLink(parsed) && !!savedValue && trimmed === savedValue.trim();

  return (
    <div className="space-y-2" data-testid="video-link-field">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="url"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder ?? t("video.link.placeholder")}
        aria-describedby={`${id}-status`}
      />
      <div id={`${id}-status`} aria-live="polite" className="space-y-1.5">
        {badge}
        {parsed && !isTeacherVideoLink(parsed) && (
          <p className={cn("text-xs", keptLegacy ? "text-muted-foreground" : "text-destructive")} data-testid="video-link-reason">
            {keptLegacy ? t("video.link.savedLegacy") : parsed.kind === "file" ? t("video.link.reason.file") : reasonText(parsed)}
          </p>
        )}
        {parsed?.kind === "youtube" && check?.status === "private" && (
          <p className="flex items-start gap-1.5 text-xs text-warning" data-testid="video-link-check">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {t("video.link.checkPrivate")}
          </p>
        )}
        {parsed?.kind === "youtube" && check?.status === "not_found" && (
          <p className="flex items-start gap-1.5 text-xs text-warning" data-testid="video-link-check">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {t("video.link.checkNotFound")}
          </p>
        )}
        {parsed?.kind === "youtube" && check?.status === "ok" && check.title && (
          <p className="flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="video-link-check">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" /> <span className="min-w-0 break-words">{t("video.link.checkFound", { title: check.title })}</span>
          </p>
        )}
        {parsed?.kind === "drive" && (
          <p className="text-xs text-muted-foreground">{t("video.link.driveAccess")}</p>
        )}
        {parsed?.kind === "drive" && requireWatch && (
          <p className="flex items-start gap-1.5 rounded-md border border-warning/40 bg-warning/10 p-2 text-xs text-warning" data-testid="video-link-drive-note">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {t("video.link.driveRequiredNote")}
          </p>
        )}
      </div>

      <div className="rounded-lg border bg-background/60">
        <button
          type="button"
          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium"
          aria-expanded={helpOpen}
          onClick={() => setHelpOpen((o) => !o)}
        >
          {t("video.link.howTo")}
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", helpOpen && "rotate-180")} />
        </button>
        {helpOpen && (
          <div className="grid grid-cols-1 gap-3 border-t px-3 py-2.5 text-xs sm:grid-cols-2" data-testid="video-link-help">
            <div>
              <p className="mb-1 flex items-center gap-1.5 font-semibold"><Youtube className="h-3.5 w-3.5 text-red-600" /> {t("video.link.ytTitle")}</p>
              <ol className="list-decimal space-y-0.5 pl-4 text-muted-foreground">
                <li>{t("video.link.ytStep1")}</li>
                <li>{t("video.link.ytStep2")}</li>
                <li>{t("video.link.ytStep3")}</li>
              </ol>
            </div>
            <div>
              <p className="mb-1 flex items-center gap-1.5 font-semibold"><HardDrive className="h-3.5 w-3.5 text-primary" /> {t("video.link.driveTitle")}</p>
              <ol className="list-decimal space-y-0.5 pl-4 text-muted-foreground">
                <li>{t("video.link.driveStep1")}</li>
                <li>{t("video.link.driveStep2")}</li>
                <li>{t("video.link.driveStep3")}</li>
              </ol>
            </div>
          </div>
        )}
      </div>

      {previewParsed && previewParsed.kind !== "unsupported" && previewParsed.kind !== "file" && (
        <div className="space-y-1" data-testid="video-link-preview">
          <p className="text-xs font-medium text-muted-foreground">{t("video.link.preview")}</p>
          {previewParsed.kind === "youtube" ? (
            <YouTubePreview key={previewParsed.id} id={previewParsed.id} onDuration={onDuration ? (s) => onDuration(s, debounced) : undefined} />
          ) : (
            <DrivePreview key={previewParsed.id} embedUrl={previewParsed.embedUrl} watchUrl={previewParsed.watchUrl} />
          )}
        </div>
      )}
    </div>
  );
}
