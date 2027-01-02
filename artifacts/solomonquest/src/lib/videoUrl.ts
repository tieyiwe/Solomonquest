/**
 * Teacher video links: YouTube (unlisted is fine) or Google Drive. Teachers
 * can't add direct video files or Vimeo any more, but links saved earlier
 * still parse: a direct file ("file") keeps playing inline for students, and
 * an old Vimeo link comes back as "unsupported" with an outside link, so
 * students get an "Open video" card instead of a broken player. Turns a pasted link into what the player needs, and
 * says clearly when a link can't be played (a playlist, a channel, a Drive
 * folder, a Google Doc).
 *
 * Pure functions with no browser APIs, so scripts/video-url-check.mjs can
 * test them in Node.
 */

export type UnsupportedReason =
  | "youtube-playlist"
  | "youtube-channel"
  | "youtube-other"
  | "vimeo"
  | "drive-folder"
  | "google-doc"
  | "drive-other";

export type ParsedVideo =
  | { kind: "youtube"; id: string; start: number | null; embedUrl: string; watchUrl: string }
  | { kind: "drive"; id: string; embedUrl: string; watchUrl: string }
  | { kind: "file"; src: string; looksLikeVideo: boolean }
  | { kind: "unsupported"; reason: UnsupportedReason; openUrl?: string };

export type VideoKind = ParsedVideo["kind"];

/** YouTube video ids are exactly 11 characters from this alphabet. */
const YT_ID = /^[A-Za-z0-9_-]{11}$/;
/** Drive file ids: letters, digits, "-" and "_" (typically 25-44 long). */
const DRIVE_ID = /^[A-Za-z0-9_-]{10,100}$/;
const VIMEO_ID = /^\d{5,12}$/;
const VIMEO_HASH = /^[0-9a-f]{6,20}$/i;
const VIDEO_FILE_EXT = /\.(mp4|m4v|webm|mov|ogv|ogg)$/i;

export const YOUTUBE_EMBED_ORIGIN = "https://www.youtube-nocookie.com";
export const DRIVE_EMBED_ORIGIN = "https://drive.google.com";

/** "90", "90s", "1m30s", "1h2m3s" → seconds; anything else → null. */
export function parseYouTubeTime(raw: string | null): number | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (/^\d{1,6}s?$/.test(v)) return Number(v.replace(/s$/, "")) || null;
  const m = /^(?:(\d{1,3})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s)?$/.exec(v);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  const s = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return s > 0 ? s : null;
}

/** The privacy-friendly YouTube player address. `trackOrigin` turns on the
 *  postMessage API (needed for required-watch tracking) for that page origin. */
export function youtubeEmbedUrl(id: string, opts: { start?: number | null; trackOrigin?: string | null } = {}): string {
  const p = new URLSearchParams({ rel: "0", modestbranding: "1", playsinline: "1" });
  if (opts.start && !opts.trackOrigin) p.set("start", String(Math.floor(opts.start)));
  if (opts.trackOrigin) {
    p.set("enablejsapi", "1");
    p.set("origin", opts.trackOrigin);
    // Arrow keys would jump 5s at a time; skips are pulled back anyway.
    p.set("disablekb", "1");
  }
  return `${YOUTUBE_EMBED_ORIGIN}/embed/${id}?${p.toString()}`;
}

export function driveEmbedUrl(id: string): string {
  return `${DRIVE_EMBED_ORIGIN}/file/d/${id}/preview`;
}

function youtube(id: string, start: number | null): ParsedVideo {
  return { kind: "youtube", id, start, embedUrl: youtubeEmbedUrl(id, { start }), watchUrl: `https://www.youtube.com/watch?v=${id}` };
}

function parseYouTube(u: URL, host: string): ParsedVideo {
  const start = parseYouTubeTime(u.searchParams.get("t") ?? u.searchParams.get("start"));
  if (host === "youtu.be") {
    const id = u.pathname.split("/")[1] ?? "";
    return YT_ID.test(id) ? youtube(id, start) : { kind: "unsupported", reason: "youtube-other" };
  }
  const path = u.pathname.replace(/\/+$/, "") || "/";
  if (path === "/watch") {
    const v = u.searchParams.get("v") ?? "";
    if (YT_ID.test(v)) return youtube(v, start);
    return { kind: "unsupported", reason: u.searchParams.get("list") ? "youtube-playlist" : "youtube-other" };
  }
  if (path === "/playlist" || path === "/embed/videoseries") return { kind: "unsupported", reason: "youtube-playlist" };
  const m = /^\/(?:embed|shorts|live|v|e)\/([^/]+)$/.exec(path);
  if (m) return YT_ID.test(m[1]) ? youtube(m[1], start) : { kind: "unsupported", reason: "youtube-other" };
  if (/^\/(?:@|channel\/|c\/|user\/)/.test(path)) return { kind: "unsupported", reason: "youtube-channel" };
  return { kind: "unsupported", reason: "youtube-other" };
}

/** Vimeo isn't supported any more. A saved Vimeo link keeps a safe
 *  outside link (rebuilt from the numeric id) for the "Open video" card. */
function parseVimeo(u: URL, host: string): ParsedVideo {
  const parts = u.pathname.split("/").filter(Boolean);
  let id: string | undefined;
  let hash: string | null = u.searchParams.get("h");
  if (host === "player.vimeo.com") {
    if (parts[0] === "video") id = parts[1];
  } else {
    const idx = parts.findIndex((p) => VIMEO_ID.test(p));
    if (idx >= 0) {
      id = parts[idx];
      if (!hash && parts[idx + 1] && VIMEO_HASH.test(parts[idx + 1])) hash = parts[idx + 1];
    }
  }
  if (!id || !VIMEO_ID.test(id)) return { kind: "unsupported", reason: "vimeo" };
  if (hash && !VIMEO_HASH.test(hash)) hash = null;
  return { kind: "unsupported", reason: "vimeo", openUrl: `https://vimeo.com/${id}${hash ? `/${hash}` : ""}` };
}

function drive(id: string): ParsedVideo {
  return { kind: "drive", id, embedUrl: driveEmbedUrl(id), watchUrl: `${DRIVE_EMBED_ORIGIN}/file/d/${id}/view` };
}

function parseDrive(u: URL, host: string): ParsedVideo {
  const path = u.pathname;
  if (host === "docs.google.com") {
    if (path === "/uc") {
      const id = u.searchParams.get("id") ?? "";
      return DRIVE_ID.test(id) ? drive(id) : { kind: "unsupported", reason: "drive-other" };
    }
    return { kind: "unsupported", reason: "google-doc" };
  }
  // /file/d/<id>[/view|/preview|/edit], also with a /u/<n> account prefix.
  const m = /^\/(?:u\/\d+\/)?file\/(?:u\/\d+\/)?d\/([^/]+)(?:\/(?:view|preview|edit))?\/?$/.exec(path);
  if (m) return DRIVE_ID.test(m[1]) ? drive(m[1]) : { kind: "unsupported", reason: "drive-other" };
  if (path === "/open" || path === "/uc") {
    const id = u.searchParams.get("id") ?? "";
    return DRIVE_ID.test(id) ? drive(id) : { kind: "unsupported", reason: "drive-other" };
  }
  if (/\/folders\//.test(path)) return { kind: "unsupported", reason: "drive-folder" };
  return { kind: "unsupported", reason: "drive-other" };
}

/**
 * Reads a teacher's video link. null for empty input or anything that isn't
 * an http(s) URL (javascript:, data:, plain text). Known hosts that point at
 * something other than one video come back as "unsupported" with a reason;
 * any other http(s) address is treated as a direct video file, as before.
 */
export function parseVideoUrl(raw: string | null | undefined): ParsedVideo | null {
  const text = (raw ?? "").trim();
  if (!text || text.length > 2000) return null;
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "").replace(/^(?:www|m)\./, "");
  if (host === "youtu.be" || host === "youtube.com" || host === "music.youtube.com" || host === "youtube-nocookie.com") {
    return parseYouTube(u, host);
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") return parseVimeo(u, host);
  if (host === "drive.google.com" || host === "docs.google.com") return parseDrive(u, host);
  return { kind: "file", src: u.toString(), looksLikeVideo: VIDEO_FILE_EXT.test(u.pathname) };
}

/** A link the platform can play (and save). */
export function isPlayableVideo(v: ParsedVideo | null): v is Exclude<ParsedVideo, { kind: "unsupported" }> {
  return !!v && v.kind !== "unsupported";
}

/** What a teacher may add now: one YouTube video or one Google Drive file.
 *  (Direct file links saved earlier still play for students.) */
export function isTeacherVideoLink(v: ParsedVideo | null): v is Extract<ParsedVideo, { kind: "youtube" | "drive" }> {
  return !!v && (v.kind === "youtube" || v.kind === "drive");
}

/**
 * Whether a teacher form may save this link: empty, a YouTube / Drive
 * video, or exactly the link already saved (older direct-file or Vimeo
 * links stay as they are until the teacher changes them). The server
 * applies the same rule (api-server lib/videoLinks.ts).
 */
export function canSaveVideoLink(value: string, saved: string | null | undefined): boolean {
  const v = value.trim();
  if (!v) return true;
  if (saved && v === saved.trim()) return true;
  return isTeacherVideoLink(parseVideoUrl(v));
}

/** Whether the player can follow how much of the video was watched. Drive
 *  offers no player API, so it can't. */
export function canTrackWatching(kind: VideoKind): boolean {
  return kind === "youtube" || kind === "file";
}
