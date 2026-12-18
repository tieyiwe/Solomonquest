import { supabase } from "@/lib/supabase";

/** The server's watch record for one student and video assignment
 *  (GET/POST /assignments/:id/watch-progress). */
export interface WatchProgress {
  maxWatchedSeconds: number;
  durationSeconds: number | null;
  watchedPercent: number;
  completed: boolean;
}

export type WatchReport =
  | { ok: true; progress: WatchProgress }
  | { ok: false; status: number; code?: string; error?: string };

async function authHeaders(): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** The student's saved progress, or null when there is none / it failed. */
export async function fetchWatchProgress(assignmentId: string): Promise<WatchProgress | null> {
  try {
    const res = await fetch(`/api/assignments/${encodeURIComponent(assignmentId)}/watch-progress`, { headers: await authHeaders() });
    if (!res.ok) return null;
    return (await res.json()) as WatchProgress;
  } catch {
    return null;
  }
}

/**
 * Reports how far the student has watched. The server keeps only the
 * furthest point, limits how fast it can grow (about real time), and alone
 * decides "completed" (which also grades a required-watch assignment), so
 * the player trusts its answer, not its own count.
 */
export async function reportWatchProgress(
  assignmentId: string,
  watchedSeconds: number,
  durationSeconds: number | null
): Promise<WatchReport> {
  try {
    const res = await fetch(`/api/assignments/${encodeURIComponent(assignmentId)}/watch-progress`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await authHeaders()) },
      body: JSON.stringify({ watchedSeconds, durationSeconds }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, status: res.status, code: body?.code, error: body?.error };
    return { ok: true, progress: body as WatchProgress };
  } catch {
    return { ok: false, status: 0 };
  }
}
