/** The longest video that may be declared: 12 hours. */
export const MAX_VIDEO_SECONDS = 12 * 60 * 60;

/** 75.4 → "1:15", 3725 → "1:02:05". */
export function formatVideoDuration(totalSeconds: number): string {
  const t = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** "1:15" / "1:02:05" / "75" / "75.4" → seconds; "" → null; anything else → NaN. */
export function parseVideoDuration(text: string): number | null {
  const v = text.trim();
  if (!v) return null;
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v);
  const parts = v.split(":");
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return NaN;
  return parts.map(Number).reduce((acc, n) => acc * 60 + n, 0);
}

/** A length that was typed and can't be one. */
export const badVideoLength = (seconds: number | null) => seconds !== null && (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_VIDEO_SECONDS);

/** The length left in the box when the link is changed: another video has another length. */
export const lengthAfterLinkChange = (before: string, after: string, length: string) => (before.trim() && before.trim() !== after.trim() ? "" : length);
