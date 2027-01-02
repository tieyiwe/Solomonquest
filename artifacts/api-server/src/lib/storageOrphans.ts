/**
 * Unused uploaded files (storage-cleanup.sql).
 *
 * public.find_orphan_storage() lists files in our buckets that no database
 * row refers to any more and that are older than a grace period. This module
 * previews that list and deletes it through the Storage API, which removes
 * the stored file itself (deleting storage.objects rows in SQL would leave
 * the file behind). The list is always fetched fresh right before deleting,
 * so a file that gained a reference since the preview is not touched.
 */
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";

/** The only buckets the cleanup may ever delete from. */
export const ORPHAN_BUCKETS = ["school-assets", "course-resources", "submission-files", "chat-attachments"] as const;
const BUCKET_SET = new Set<string>(ORPHAN_BUCKETS);

export const DEFAULT_GRACE_DAYS = 7;
export const MAX_GRACE_DAYS = 3650;
/** Files listed in one response; the totals always cover all of them. */
export const PREVIEW_ITEMS = 200;
/** Paths per Storage API remove() call. */
const REMOVE_BATCH = 100;

export interface OrphanFile {
  bucket: string;
  name: string;
  size_bytes: number | null;
  last_modified: string | null;
  reason: string;
}

export interface OrphanTotals {
  count: number;
  bytes: number;
  byBucket: Record<string, { count: number; bytes: number }>;
}

export type FindResult =
  | { ok: true; files: OrphanFile[] }
  | { ok: false; status: number; error: string };

/** A clean relative object path (same rule as privateFiles.ts). */
function isSafeObjectPath(path: string): boolean {
  if (!path || path.length > 1024) return false;
  if (path.startsWith("/") || path.includes("\\")) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(path)) return false;
  return path.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

export function parseGraceDays(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_GRACE_DAYS;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_GRACE_DAYS) return null;
  return n;
}

export async function findOrphanFiles(graceDays: number, limit?: number): Promise<FindResult> {
  // The database answers at most 1,000 rows at a time, also to a function:
  // a school deleted for good kept every file after the platform's first 1,000.
  const PAGE = 1000;
  const rows: Record<string, unknown>[] = [];
  let error: { message?: string } | null = null;
  for (let from = 0; ; from += PAGE) {
    const page = await supabaseAdmin
      .rpc("find_orphan_storage", { p_dry_run: true, p_grace_days: graceDays, ...(limit ? { p_limit: limit } : {}) })
      .order("bucket")
      .order("name")
      .range(from, from + PAGE - 1);
    error = page.error;
    const got = (Array.isArray(page.data) ? page.data : []) as Record<string, unknown>[];
    rows.push(...got);
    if (error || got.length < PAGE) break;
  }
  if (error) {
    const message = String(error.message ?? "");
    if (/find_orphan_storage/i.test(message) && /(does not exist|could not find|schema cache)/i.test(message)) {
      return { ok: false, status: 503, error: "Run storage-cleanup.sql in the Supabase SQL editor first." };
    }
    logger.error({ err: message }, "[storage-cleanup] find_orphan_storage failed");
    return { ok: false, status: 500, error: "Could not list unused files. Nothing was deleted." };
  }
  const files: OrphanFile[] = [];
  for (const row of rows) {
    const bucket = String(row.bucket ?? "");
    const name = String(row.name ?? "");
    // Belt and braces: only our buckets, only clean paths.
    if (!BUCKET_SET.has(bucket) || !isSafeObjectPath(name)) continue;
    const size = row.size_bytes === null || row.size_bytes === undefined ? null : Number(row.size_bytes);
    files.push({
      bucket,
      name,
      size_bytes: Number.isFinite(size) ? size : null,
      last_modified: row.last_modified ? String(row.last_modified) : null,
      reason: String(row.reason ?? ""),
    });
  }
  return { ok: true, files };
}

export function totalsOf(files: OrphanFile[]): OrphanTotals {
  const byBucket: OrphanTotals["byBucket"] = {};
  let bytes = 0;
  for (const f of files) {
    const b = (byBucket[f.bucket] ??= { count: 0, bytes: 0 });
    b.count++;
    b.bytes += f.size_bytes ?? 0;
    bytes += f.size_bytes ?? 0;
  }
  return { count: files.length, bytes, byBucket };
}

export interface RemoveResult {
  removed: number;
  removedBytes: number;
  failed: { bucket: string; count: number; error: string }[];
}

/** Deletes the files through the Storage API, in batches per bucket. */
export async function removeFiles(files: OrphanFile[]): Promise<RemoveResult> {
  const out: RemoveResult = { removed: 0, removedBytes: 0, failed: [] };
  const byBucket = new Map<string, OrphanFile[]>();
  for (const f of files) {
    if (!BUCKET_SET.has(f.bucket) || !isSafeObjectPath(f.name)) continue;
    const list = byBucket.get(f.bucket) ?? [];
    list.push(f);
    byBucket.set(f.bucket, list);
  }
  for (const [bucket, list] of byBucket) {
    for (let i = 0; i < list.length; i += REMOVE_BATCH) {
      const batch = list.slice(i, i + REMOVE_BATCH);
      try {
        const { data, error } = await supabaseAdmin.storage.from(bucket).remove(batch.map((f) => f.name));
        if (error) {
          out.failed.push({ bucket, count: batch.length, error: String(error.message ?? error) });
          continue;
        }
        // remove() answers with the objects it actually deleted (files
        // already gone are simply not in the list).
        const removed = Array.isArray(data)
          ? batch.filter((f) => new Set(data.map((o: { name?: string }) => String(o?.name ?? ""))).has(f.name))
          : batch;
        out.removed += removed.length;
        out.removedBytes += removed.reduce((s, f) => s + (f.size_bytes ?? 0), 0);
      } catch (err) {
        out.failed.push({ bucket, count: batch.length, error: String((err as Error)?.message ?? err) });
      }
    }
  }
  return out;
}
