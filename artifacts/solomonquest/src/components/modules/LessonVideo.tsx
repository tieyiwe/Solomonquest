import { VideoPlayer } from "@/components/video/VideoPlayer";

export { parseVideoUrl, type ParsedVideo } from "@/lib/videoUrl";

/**
 * Plays a lesson's video (YouTube, Google Drive or a direct file). With
 * "require full watch" it calls onWatched once the video counts as watched
 * (see VideoPlayer for how each kind is followed), which the reader turns
 * into an auto-complete.
 */
export function LessonVideo({
  url,
  title,
  requireWatch,
  durationSeconds,
  onWatched,
}: {
  url: string;
  title?: string;
  requireWatch: boolean;
  /** The length its teacher saved. */
  durationSeconds?: number | null;
  onWatched?: () => void;
}) {
  return <VideoPlayer url={url} title={title} requireWatch={requireWatch} knownDurationSeconds={durationSeconds} onComplete={onWatched} />;
}
