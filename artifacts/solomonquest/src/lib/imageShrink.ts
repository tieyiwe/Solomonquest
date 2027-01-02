/**
 * Browser-side image shrinking before upload to Supabase Storage. Keeps
 * storage and egress down: a phone photo used as a 40px avatar is otherwise
 * stored (and downloaded by every viewer) at several MB.
 *
 * - Scales the long side down to `maxSide` (never up).
 * - Re-encodes: JPEG stays JPEG; PNG / WebP become WebP so transparency
 *   survives (falls back to PNG where the browser cannot encode WebP).
 * - GIF and SVG are returned untouched (animation / vector).
 * - The original is kept whenever re-encoding would not make it smaller, or
 *   when the browser cannot decode it.
 */

export const SHRINKABLE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export interface ShrinkOptions {
  /** Longest side in px after shrinking. */
  maxSide: number;
  /** Encoder quality for JPEG / WebP (0..1). */
  quality?: number;
  /** Files already within `maxSide` and at most this many bytes are kept as-is. */
  keepUnderBytes?: number;
  /** Always WebP (photos too: about a third smaller), JPEG where the browser can't. */
  webp?: boolean;
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

export async function shrinkImage(file: Blob, { maxSide, quality = 0.85, keepUnderBytes = 1024 * 1024, webp = false }: ShrinkOptions): Promise<Blob> {
  if (!file.type.startsWith("image/") || file.type === "image/gif" || file.type === "image/svg+xml") return file;
  if (typeof createImageBitmap !== "function") return file;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }
  try {
    const long = Math.max(bitmap.width, bitmap.height);
    const scale = long > maxSide ? maxSide / long : 1;
    if (scale === 1 && file.size <= keepUnderBytes) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const wanted = file.type === "image/jpeg" ? "image/jpeg" : "image/webp";
    let out = await canvasToBlob(canvas, webp ? "image/webp" : wanted, quality);
    if (webp && out?.type !== "image/webp") out = await canvasToBlob(canvas, "image/jpeg", quality);
    // Browsers without a WebP encoder hand back PNG; that still keeps alpha.
    if (out && !SHRINKABLE_IMAGE_TYPES.includes(out.type)) out = null;
    if (!out) return file;
    return scale < 1 || out.size < file.size ? out : file;
  } finally {
    bitmap.close();
  }
}

export const EXT_FOR_IMAGE_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
};

/** Avatar: 512px long side. */
export const shrinkAvatar = (file: Blob) => shrinkImage(file, { maxSide: 512, quality: 0.85, keepUnderBytes: 200 * 1024 });
/** School logo / certificate artwork: 1024px long side. */
export const shrinkLogo = (file: Blob) => shrinkImage(file, { maxSide: 1024, quality: 0.85, keepUnderBytes: 300 * 1024 });
/** School cover: 1600px long side, a phone photo of several MB becomes about 100 to 250 KB. */
export const shrinkCover = (file: Blob) => shrinkImage(file, { maxSide: 1600, quality: 0.76, keepUnderBytes: 60 * 1024, webp: true });
