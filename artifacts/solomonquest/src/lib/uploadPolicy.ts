import { t } from "@/i18n";
import { uploadLimitMb } from "@/lib/platformStatus";

/**
 * What may be uploaded to Supabase Storage from the browser. Video and audio
 * are the biggest storage + egress cost by far (every play re-downloads the
 * whole file from the course-resources bucket), so they are linked from a
 * video host instead of stored.
 */

/** Shown when someone tries to upload a video or audio file. */
export function videoUploadHint(): string {
  return t("video.uploadHint");
}

const MEDIA_EXT = /\.(mp4|m4v|mov|avi|wmv|flv|mkv|webm|mpe?g|3gp|ogv|mp3|m4a|wav|aac|ogg|oga|flac|wma|opus)$/i;

/** True for video / audio files (by MIME type, or by extension when the browser gives none). */
export function isVideoOrAudio(file: { name: string; type?: string }): boolean {
  const type = (file.type || "").toLowerCase();
  if (type.startsWith("video/") || type.startsWith("audio/")) return true;
  return MEDIA_EXT.test(file.name || "");
}

/** Accept list for course resource uploads (documents, images, archives; no media). */
export const COURSE_RESOURCE_ACCEPT = ".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.jpg,.jpeg,.png,.gif,.zip";

/** Submission and chat attachment limit (Advanced Settings, at most 10 MB; the server enforces the same). Pages that show it call usePlatformStatus(). */
export const attachmentMaxBytes = (): number => uploadLimitMb() * 1024 * 1024;
export const attachmentMaxLabel = (): string => `${uploadLimitMb()} MB`;
