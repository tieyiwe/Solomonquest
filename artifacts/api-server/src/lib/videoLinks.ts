/**
 * Teacher video links: only a single YouTube video (Unlisted is fine) or a
 * Google Drive file can be saved for lessons and video assignments. Kept in
 * step with the app's parser (artifacts/solomonquest/src/lib/videoUrl.ts).
 *
 * Links saved before this rule (direct .mp4 files, Vimeo) stay readable:
 * checkNewVideoLink only refuses a link that is new or changed, so editing
 * another field of an old lesson or assignment still works.
 */

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const DRIVE_ID = /^[A-Za-z0-9_-]{10,100}$/;

export type VideoLinkKind = "youtube" | "drive";

/** "youtube" / "drive" for a link to one video, else null. */
export function classifyVideoLink(raw: string): VideoLinkKind | null {
  const text = raw.trim();
  if (!text || text.length > 2000) return null;
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "").replace(/^(?:www|m)\./, "");
  const path = u.pathname.replace(/\/+$/, "") || "/";

  if (host === "youtu.be") return YT_ID.test(path.split("/")[1] ?? "") ? "youtube" : null;
  if (host === "youtube.com" || host === "music.youtube.com" || host === "youtube-nocookie.com") {
    if (path === "/watch") return YT_ID.test(u.searchParams.get("v") ?? "") ? "youtube" : null;
    const m = /^\/(?:embed|shorts|live|v|e)\/([^/]+)$/.exec(path);
    // "videoseries" (11 letters) is a playlist, not a video id.
    return m && m[1] !== "videoseries" && YT_ID.test(m[1]) ? "youtube" : null;
  }
  if (host === "drive.google.com") {
    const m = /^\/(?:u\/\d+\/)?file\/(?:u\/\d+\/)?d\/([^/]+)(?:\/(?:view|preview|edit))?$/.exec(path);
    if (m) return DRIVE_ID.test(m[1]) ? "drive" : null;
    if (path === "/open" || path === "/uc") return DRIVE_ID.test(u.searchParams.get("id") ?? "") ? "drive" : null;
    return null;
  }
  if (host === "docs.google.com" && path === "/uc") return DRIVE_ID.test(u.searchParams.get("id") ?? "") ? "drive" : null;
  return null;
}

export const UNSUPPORTED_VIDEO_LINK = {
  code: "unsupported_video_link",
  error: "Unsupported video link. Use a YouTube (unlisted) or Google Drive video link.",
} as const;

/**
 * null when the link may be saved: empty, unchanged from what is already
 * saved, or a YouTube / Google Drive video. Otherwise the 400 body.
 */
export function checkNewVideoLink(next: unknown, saved: unknown): typeof UNSUPPORTED_VIDEO_LINK | null {
  if (next === undefined || next === null || next === "") return null;
  if (typeof next !== "string") return UNSUPPORTED_VIDEO_LINK;
  const prev = typeof saved === "string" ? saved.trim() : "";
  if (prev && next.trim() === prev) return null;
  // The lessons route stores URL-normalised text; compare that form too.
  try {
    if (prev && new URL(next.trim()).toString() === prev) return null;
  } catch {
    /* not a URL: refused below */
  }
  return classifyVideoLink(next) ? null : UNSUPPORTED_VIDEO_LINK;
}
