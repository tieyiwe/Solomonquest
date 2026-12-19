#!/usr/bin/env node
// Unit tests for the teacher video link parser (src/lib/videoUrl.ts).
// Run from artifacts/solomonquest:  node scripts/video-url-check.mjs
// Exits 1 when any case fails.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const req = createRequire(createRequire(path.join(root, "package.json")).resolve("vite"));
const { build } = req("esbuild");
const tmp = path.join(os.tmpdir(), `video-url-${process.pid}.mjs`);
await build({
  entryPoints: [path.join(root, "src/lib/videoUrl.ts")],
  bundle: true, format: "esm", platform: "node", outfile: tmp, logLevel: "error",
});
const { parseVideoUrl, parseYouTubeTime, isPlayableVideo, canTrackWatching, youtubeEmbedUrl, isTeacherVideoLink, canSaveVideoLink } = await import(tmp);
fs.rmSync(tmp, { force: true });
// The API's own check (api-server/src/lib/videoLinks.ts) must agree with the app.
const tmp2 = path.join(os.tmpdir(), `video-links-${process.pid}.mjs`);
await build({
  entryPoints: [path.join(root, "../api-server/src/lib/videoLinks.ts")],
  bundle: true, format: "esm", platform: "node", outfile: tmp2, logLevel: "error",
});
const server = await import(tmp2);
fs.rmSync(tmp2, { force: true });
const seen = [];

let pass = 0;
let fail = 0;
function check(name, cond, got) {
  if (cond) pass++;
  else {
    fail++;
    console.log(`FAIL ${name}\n     got: ${JSON.stringify(got)}`);
  }
}
const ID = "dQw4w9WgXcQ";
const yt = (url, start = null) => {
  seen.push(url);
  const v = parseVideoUrl(url);
  check(`youtube ${url}`, v?.kind === "youtube" && v.id === ID && v.start === start, v);
  return v;
};
const unsupported = (url, reason) => {
  seen.push(url);
  const v = parseVideoUrl(url);
  check(`unsupported(${reason}) ${url}`, v?.kind === "unsupported" && v.reason === reason, v);
  return v;
};
const drive = (url, id) => {
  seen.push(url);
  const v = parseVideoUrl(url);
  check(`drive ${url}`, v?.kind === "drive" && v.id === id && v.embedUrl === `https://drive.google.com/file/d/${id}/preview`, v);
};
const none = (url) => {
  if (typeof url === "string") seen.push(url);
  const v = parseVideoUrl(url);
  check(`null ${JSON.stringify(url)}`, v === null, v);
};

// YouTube: every common shape of a single-video link.
yt(`https://www.youtube.com/watch?v=${ID}`);
yt(`https://youtube.com/watch?v=${ID}&feature=share`);
yt(`https://m.youtube.com/watch?v=${ID}`);
yt(`http://www.youtube.com/watch?v=${ID}`);
yt(`https://www.youtube.com/watch?v=${ID}&t=90`, 90);
yt(`https://www.youtube.com/watch?v=${ID}&t=1m30s`, 90);
yt(`https://www.youtube.com/watch?v=${ID}&list=PLabc123&index=2`); // a video inside a playlist is still that video
yt(`https://youtu.be/${ID}`);
yt(`https://youtu.be/${ID}?si=AbCdEf123&t=42`, 42);
yt(`https://youtu.be/${ID}?t=1h2m3s`, 3723);
yt(`https://www.youtube.com/shorts/${ID}`);
yt(`https://youtube.com/shorts/${ID}?feature=share`);
yt(`https://www.youtube.com/live/${ID}?si=xyz`);
yt(`https://www.youtube.com/embed/${ID}`);
yt(`https://www.youtube.com/embed/${ID}?start=30`, 30);
yt(`https://www.youtube-nocookie.com/embed/${ID}?rel=0`);
yt(`https://music.youtube.com/watch?v=${ID}`);
yt(`  https://youtu.be/${ID}  `);
{
  const v = parseVideoUrl(`https://youtu.be/${ID}?t=42`);
  check("youtube embed is privacy-enhanced with rel=0/modestbranding/playsinline",
    v.embedUrl.startsWith(`https://www.youtube-nocookie.com/embed/${ID}?`) && /rel=0/.test(v.embedUrl) && /modestbranding=1/.test(v.embedUrl) && /playsinline=1/.test(v.embedUrl) && /start=42/.test(v.embedUrl), v.embedUrl);
  check("youtube watch link", v.watchUrl === `https://www.youtube.com/watch?v=${ID}`, v.watchUrl);
  const tracked = youtubeEmbedUrl(ID, { trackOrigin: "https://school.example" });
  check("tracked embed turns on the JS API for our origin and drops start",
    /enablejsapi=1/.test(tracked) && tracked.includes("origin=https%3A%2F%2Fschool.example") && !/start=/.test(tracked), tracked);
}

// YouTube links that aren't one video.
unsupported("https://www.youtube.com/playlist?list=PLabc123", "youtube-playlist");
unsupported("https://www.youtube.com/watch?list=PLabc123", "youtube-playlist");
unsupported("https://www.youtube.com/embed/videoseries?list=PLabc123", "youtube-playlist");
unsupported("https://www.youtube.com/@someschool", "youtube-channel");
unsupported("https://www.youtube.com/channel/UC1234567890", "youtube-channel");
unsupported("https://www.youtube.com/c/SomeSchool", "youtube-channel");
unsupported("https://www.youtube.com/user/someone", "youtube-channel");
unsupported("https://www.youtube.com/", "youtube-other");
unsupported("https://www.youtube.com/results?search_query=math", "youtube-other");
unsupported("https://www.youtube.com/watch?v=short", "youtube-other");
unsupported(`https://www.youtube.com/watch?v=${ID}xx`, "youtube-other");
unsupported("https://youtu.be/", "youtube-other");
unsupported("https://youtu.be/<script>", "youtube-other");
unsupported(`https://www.youtube.com/embed/${ID.slice(0, 10)}%22`, "youtube-other");

// Vimeo isn't supported: an "Open video" card with a rebuilt, safe link.
{
  const v = unsupported("https://vimeo.com/123456789", "vimeo");
  check("vimeo keeps an outside link", v?.openUrl === "https://vimeo.com/123456789", v);
  const h = unsupported("https://vimeo.com/123456789/abcdef1234", "vimeo");
  check("unlisted vimeo keeps its hash", h?.openUrl === "https://vimeo.com/123456789/abcdef1234", h);
  const p = unsupported("https://player.vimeo.com/video/123456789?h=abcdef1234", "vimeo");
  check("vimeo player link", p?.openUrl === "https://vimeo.com/123456789/abcdef1234", p);
  const c = unsupported("https://vimeo.com/channels/staffpicks/123456789", "vimeo");
  check("vimeo channel video", c?.openUrl === "https://vimeo.com/123456789", c);
  const x = unsupported("https://vimeo.com/someuser", "vimeo");
  check("vimeo profile has no link", x?.openUrl === undefined, x);
}

// Google Drive.
const DID = "1AbC-dEf_GhIjKlMnOpQrStUvWxYz0123";
drive(`https://drive.google.com/file/d/${DID}/view?usp=sharing`, DID);
drive(`https://drive.google.com/file/d/${DID}/view?usp=drive_link`, DID);
drive(`https://drive.google.com/file/d/${DID}/preview`, DID);
drive(`https://drive.google.com/file/d/${DID}/edit`, DID);
drive(`https://drive.google.com/file/d/${DID}`, DID);
drive(`https://drive.google.com/file/d/${DID}/`, DID);
drive(`https://drive.google.com/file/u/0/d/${DID}/view`, DID);
drive(`https://drive.google.com/open?id=${DID}`, DID);
drive(`https://drive.google.com/uc?id=${DID}&export=download`, DID);
drive(`https://docs.google.com/uc?id=${DID}`, DID);
drive(`https://docs.google.com/uc?export=download&id=${DID}`, DID);
unsupported("https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp", "drive-folder");
unsupported("https://drive.google.com/drive/u/0/folders/1AbCdEfGhIjKlMnOp", "drive-folder");
unsupported("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit", "google-doc");
unsupported("https://docs.google.com/presentation/d/1AbCdEfGhIjKlMnOp/edit", "google-doc");
unsupported("https://drive.google.com/file/d/short/view", "drive-other");
unsupported("https://drive.google.com/file/d/abc%22onload%3D1xxxxxxx/view", "drive-other");
unsupported("https://drive.google.com/open?id=bad id here", "drive-other");
unsupported("https://drive.google.com/", "drive-other");

// Direct files keep working as before.
{
  const v = parseVideoUrl("https://cdn.example.com/lessons/intro.mp4");
  check("direct mp4", v?.kind === "file" && v.src === "https://cdn.example.com/lessons/intro.mp4" && v.looksLikeVideo === true, v);
  const s = parseVideoUrl("https://abc.supabase.co/storage/v1/object/sign/videos/a.webm?token=xyz");
  check("signed storage webm", s?.kind === "file" && s.looksLikeVideo === true, s);
  const o = parseVideoUrl("https://example.com/some/page");
  check("other http(s) page is a (doubtful) file", o?.kind === "file" && o.looksLikeVideo === false, o);
}

// Teachers can only add YouTube or Drive; a saved older link may stay.
{
  const mp4 = "https://cdn.example.com/lessons/intro.mp4";
  seen.push(mp4, "https://example.com/some/page");
  check("teacher can't add a direct file", !isTeacherVideoLink(parseVideoUrl(mp4)) && !canSaveVideoLink(mp4, null), null);
  check("teacher can keep a saved direct file", canSaveVideoLink(mp4, mp4) && canSaveVideoLink(` ${mp4} `, mp4), null);
  check("teacher can't swap one direct file for another", !canSaveVideoLink(mp4 + "?v=2", mp4), null);
  check("teacher can't add vimeo", !canSaveVideoLink("https://vimeo.com/123456789", null), null);
  check("teacher can add youtube / drive / nothing", canSaveVideoLink(`https://youtu.be/${ID}`, mp4) && canSaveVideoLink(`https://drive.google.com/file/d/${DID}/view`, null) && canSaveVideoLink("  ", null), null);
  check("server refuses a new direct file", server.checkNewVideoLink(mp4, null)?.code === "unsupported_video_link", null);
  check("server keeps a saved direct file", server.checkNewVideoLink(mp4, mp4) === null, null);
  check("server refuses a changed vimeo link", server.checkNewVideoLink("https://vimeo.com/2", "https://vimeo.com/1")?.code === "unsupported_video_link", null);
  check("server allows youtube, drive, empty", server.checkNewVideoLink(`https://youtu.be/${ID}`, null) === null && server.checkNewVideoLink(`https://drive.google.com/open?id=${DID}`, null) === null && server.checkNewVideoLink(null, null) === null && server.checkNewVideoLink("", "x") === null, null);
  check("server refuses non-strings", server.checkNewVideoLink(42, null)?.code === "unsupported_video_link", null);
}

// Junk and dangerous input.
none("");
none("   ");
none(null);
none(undefined);
none("not a url");
none("youtube.com/watch?v=" + ID); // no scheme
none("javascript:alert(1)");
none("JaVaScRiPt:alert(document.cookie)//https://youtu.be/" + ID);
none("data:text/html,<script>alert(1)</script>");
none("vbscript:msgbox(1)");
none("file:///etc/passwd");
none("ftp://example.com/video.mp4");
none(`https://user:pass@www.youtube.com/watch?v=${ID}`);
none("https://" + "a".repeat(2100) + ".com/x.mp4");

// Helpers.
check("time 90", parseYouTubeTime("90") === 90, parseYouTubeTime("90"));
check("time 90s", parseYouTubeTime("90s") === 90, parseYouTubeTime("90s"));
check("time 2m", parseYouTubeTime("2m") === 120, parseYouTubeTime("2m"));
check("time junk", parseYouTubeTime("abc") === null, parseYouTubeTime("abc"));
check("time 0", parseYouTubeTime("0") === null, parseYouTubeTime("0"));
check("playable youtube", isPlayableVideo(parseVideoUrl(`https://youtu.be/${ID}`)) === true, null);
check("not playable vimeo", isPlayableVideo(parseVideoUrl("https://vimeo.com/123456789")) === false, null);
check("not playable null", isPlayableVideo(null) === false, null);
check("track youtube", canTrackWatching("youtube") && canTrackWatching("file") && !canTrackWatching("drive"), null);

// The server and the app agree on every link above.
for (const url of seen) {
  const app = isTeacherVideoLink(parseVideoUrl(url));
  const api = server.classifyVideoLink(url) !== null;
  check(`app and API agree on ${url.slice(0, 80)}`, app === api, { app, api });
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
