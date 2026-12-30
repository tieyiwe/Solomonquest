import { supabaseAdmin } from "./supabase";

/** Longest video that may be declared: 12 hours. */
const MAX_VIDEO_DURATION_SECONDS = 12 * 60 * 60;

/**
 * Reads the teacher-supplied video length (`videoDurationSeconds`, or
 * `video_duration_seconds`) from a create/update body.
 *   undefined → field not sent (leave as is)
 *   null      → clear it ("" and null both mean "unknown")
 *   number    → seconds, must be > 0 and <= 12h (stored to the millisecond)
 */
export function parseVideoDurationInput(body: Record<string, unknown>): { value?: number | null; error?: string } {
  const raw = body.videoDurationSeconds !== undefined ? body.videoDurationSeconds : body.video_duration_seconds;
  if (raw === undefined) return {};
  if (raw === null || raw === "") return { value: null };
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > MAX_VIDEO_DURATION_SECONDS) {
    return { error: "videoDurationSeconds must be a positive number of seconds, at most 12 hours" };
  }
  return { value: Math.round(n * 1000) / 1000 };
}

/**
 * Puts the video length into an update. A new length is saved as sent; when
 * the video URL changes without one, the old length no longer describes the
 * video, so it is cleared (watch-progress then falls back to locking the
 * first length the student's player reports, as before).
 */
export function applyVideoDuration(updates: Record<string, unknown>, existing: Record<string, unknown>, newVideoUrl: unknown, duration: number | null | undefined) {
  if (duration !== undefined) {
    updates.video_duration_seconds = duration;
    return;
  }
  const urlChanged = newVideoUrl !== undefined && (newVideoUrl ?? null) !== (existing.video_url ?? null);
  if (urlChanged && existing.video_duration_seconds != null) updates.video_duration_seconds = null;
}

/** One saved long ago may be written a little differently than the save makes it ("https://x.test" and "https://x.test/"). */
const sameLink = (a: unknown, b: unknown) => {
  const plain = (v: unknown) => (URL.canParse(String(v ?? "").trim()) ? new URL(String(v).trim()).toString() : String(v ?? ""));
  return plain(a) === plain(b);
};

/** A row's own column is missing until its SQL file has run; what it says about the length is then not known. */
const noLength = (row: Record<string, unknown>) => row.video_duration_seconds === null || row.video_duration_seconds === undefined;
const mustWatchOf = {
  assignments: (r: Record<string, unknown>) => r.assignment_type === "video" && r.require_full_watch === true && !!r.video_url,
  course_lessons: (r: Record<string, unknown>) => r.require_video_watch === true && !!r.video_url,
};
type VideoTable = keyof typeof mustWatchOf;

/** Whether the teacher should be told: students must watch it to the end, and nobody said how long it is (saved before a length was asked for). */
export const lengthMissing = (table: VideoTable, row: Record<string, unknown>): boolean => "video_duration_seconds" in row && mustWatchOf[table](row) && noLength(row);

/**
 * "Must watch" needs the video's length (owner's decision, 2026-12-30): the
 * refusal for a save that newly asks for it without one, that takes the length
 * away, or that changes the video. One saved so before goes on as it was, so
 * its other settings can be changed. `existing` is null for a new one.
 */
export async function lengthRefusal(table: VideoTable, existing: Record<string, unknown> | null, updates: Record<string, unknown>): Promise<{ status: number; code: string; error: string } | null> {
  const after = { ...(existing ?? {}), ...updates };
  if (!mustWatchOf[table](after) || !noLength(after)) return null;
  if (existing && mustWatchOf[table](existing) && noLength(existing) && sameLink(existing.video_url, after.video_url)) return null;
  // The SQL file that gives it a place hasn't run: as before.
  const { error } = await supabaseAdmin.from(table).select("video_duration_seconds").limit(1);
  if (error && isMissingLengthColumn(error)) return null;
  return { status: 400, code: "video_length_required", error: "Students must watch this video to the end, so enter how long it is" };
}

export const isMissingLengthColumn = (e: { message?: string } | null | undefined): boolean => /video_duration_seconds/.test(e?.message ?? "") && /does not exist|schema cache|could not find/i.test(e?.message ?? "");

/** Writes a row; without its length when the column isn't there yet. */
export async function writeWithLength<T extends { error: { message: string } | null }>(op: (row: Record<string, unknown>) => PromiseLike<T>, row: Record<string, unknown>): Promise<T> {
  const first = await op(row);
  if (!("video_duration_seconds" in row) || !isMissingLengthColumn(first.error)) return first;
  const { video_duration_seconds: _length, ...rest } = row;
  return op(rest);
}
