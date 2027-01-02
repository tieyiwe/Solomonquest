/**
 * Private storage buckets (private-files.sql).
 *
 * "submission-files" and "chat-attachments" used to be public buckets whose
 * permanent public URLs were stored on the row and handed to the browser, so
 * anyone holding a link could open the file forever. Both buckets are now
 * private: rows store the object PATH, and the API hands out short-lived
 * signed URLs only after checking the caller may see the record.
 *
 * Rows written before this change still hold a public URL
 * (https://<project>.supabase.co/storage/v1/object/public/<bucket>/<path>).
 * parseStoredFile() accepts either form, so old data keeps working without a
 * data migration.
 */
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";

export const SUBMISSIONS_BUCKET = "submission-files";
export const CHAT_ATTACHMENTS_BUCKET = "chat-attachments";

/** How long a signed URL stays valid. */
export const SIGNED_URL_TTL_SECONDS = 60 * 60;

export interface StoredFileRef {
  bucket: string;
  path: string;
}

function projectHost(): string | null {
  const projectUrl = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
  if (!projectUrl) return null;
  try {
    return new URL(projectUrl).host;
  } catch {
    return null;
  }
}

/** A clean relative object path: no leading slash, no "." / ".." / empty segments, no control chars. */
function isSafeObjectPath(path: string): boolean {
  if (!path || path.length > 1024) return false;
  if (path.startsWith("/") || path.includes("\\")) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(path)) return false;
  return path.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

/**
 * Bucket + object path for a stored file value: either a bare object path
 * (what is stored from now on; it lives in `defaultBucket`) or an older
 * Supabase storage URL (public, signed or authenticated form) on this
 * project's storage host. Anything else, including URLs on other hosts,
 * returns null.
 */
export function parseStoredFile(value: unknown, defaultBucket: string): StoredFileRef | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw) return null;

  if (/^https?:\/\//i.test(raw)) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return null;
    }
    const host = projectHost();
    if (host && parsed.host !== host) return null;
    const m = parsed.pathname.match(/^\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/(.+)$/);
    if (!m) return null;
    let bucket: string;
    let path: string;
    try {
      bucket = decodeURIComponent(m[1]);
      path = decodeURIComponent(m[2]);
    } catch {
      return null;
    }
    if (!isSafeObjectPath(path)) return null;
    return { bucket, path };
  }

  // Any other scheme ("javascript:", "data:", ...) is never a stored path.
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  if (!isSafeObjectPath(raw)) return null;
  return { bucket: defaultBucket, path: raw };
}

/**
 * The object path for a stored value, provided it lives in `bucket` and
 * (when given) under `requiredPrefix` — how uploads to that bucket are
 * named, e.g. "<assignmentId>/<studentId>/" or "<channelId>/". Null otherwise.
 */
export function storedPathIn(value: unknown, bucket: string, requiredPrefix?: string): string | null {
  const ref = parseStoredFile(value, bucket);
  if (!ref || ref.bucket !== bucket) return null;
  if (requiredPrefix && !ref.path.startsWith(requiredPrefix)) return null;
  return ref.path;
}

/** A short-lived signed URL for one object, or null if signing failed. */
export async function signPath(bucket: string, path: string, ttlSeconds = SIGNED_URL_TTL_SECONDS): Promise<string | null> {
  try {
    const { data, error } = await supabaseAdmin.storage.from(bucket).createSignedUrl(path, ttlSeconds);
    if (error || !data?.signedUrl) {
      if (error) logger.warn({ err: error, bucket }, "createSignedUrl failed");
      return null;
    }
    return data.signedUrl;
  } catch (err) {
    logger.warn({ err, bucket }, "createSignedUrl threw");
    return null;
  }
}

/** Signed URLs for many objects in one bucket (one storage call). Map of path -> URL; failures are left out. */
export async function signPaths(bucket: string, paths: string[], ttlSeconds = SIGNED_URL_TTL_SECONDS): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unique = Array.from(new Set(paths.filter(Boolean)));
  if (unique.length === 0) return out;
  try {
    const { data, error } = await supabaseAdmin.storage.from(bucket).createSignedUrls(unique, ttlSeconds);
    if (error) {
      logger.warn({ err: error, bucket }, "createSignedUrls failed");
      return out;
    }
    for (const row of data ?? []) {
      if (row?.path && row.signedUrl && !row.error) out.set(row.path, row.signedUrl);
    }
  } catch (err) {
    logger.warn({ err, bucket }, "createSignedUrls threw");
  }
  return out;
}

const bucketReady = new Map<string, Promise<void>>();
/**
 * Lazily creates a PRIVATE bucket on first use (no manual storage setup
 * needed). An existing bucket is left as it is here; private-files.sql
 * switches the two older public buckets to private.
 */
export function ensurePrivateBucket(bucket: string, fileSizeLimit: number): Promise<void> {
  let p = bucketReady.get(bucket);
  if (!p) {
    p = supabaseAdmin.storage
      .createBucket(bucket, { public: false, fileSizeLimit })
      .then((res: { error?: unknown } | undefined) => {
        if (res?.error) throw res.error;
      })
      .catch((err: unknown) => {
        const message = String((err as { message?: string })?.message ?? err).toLowerCase();
        if (!message.includes("already exists")) {
          logger.error({ err, bucket }, "Failed to create storage bucket");
        }
      });
    bucketReady.set(bucket, p);
  }
  return p;
}
