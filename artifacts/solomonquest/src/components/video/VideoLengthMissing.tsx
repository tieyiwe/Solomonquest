import { AlertTriangle } from "lucide-react";
import { t } from "@/i18n";

/** Students must watch this video to the end, and nobody has said how long it is. */
export function VideoLengthMissing({ short = false }: { short?: boolean }) {
  return (
    <span className="inline-flex items-start gap-1 text-xs text-warning" data-testid="video-length-missing">
      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="min-w-0">{short ? t("video.link.lengthMissing") : t("video.link.lengthMissingHint")}</span>
    </span>
  );
}
