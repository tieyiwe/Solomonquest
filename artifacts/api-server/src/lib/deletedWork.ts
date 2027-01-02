import type { Response } from "express";
import type { AuthenticatedRequest } from "../middlewares/auth";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { confirmedWithPassword } from "./confirmPassword";
import { accountHasPassword } from "./reauth";
import { SUBMISSIONS_BUCKET } from "./privateFiles";

/**
 * Deleting a quiz or assignment students have worked on, and the copy that is
 * kept of it for the school's admins (deleted-graded-work.sql).
 */
/** How long a copy is kept: then the scheduled work deletes it, with the files handed in. */
export const DELETED_WORK_DAYS = 365;
/** Copies deleted before this moment are over: not shown any more, and removed by the daily clean-up. */
export const deletedWorkOver = (): string => new Date(Date.now() - DELETED_WORK_DAYS * 86_400_000).toISOString();

export type WorkKind = "quiz" | "assignment";
const missingFn = (e: { code?: string } | null) => !!e && (e.code === "PGRST202" || e.code === "42883");

/** How many students have work on it. Throws when it can't be counted: never "none". */
async function studentsWithWork(kind: WorkKind, id: string): Promise<{ students: number; graded: number }> {
  const seen = new Set<string>(), graded = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = kind === "quiz"
      ? await supabaseAdmin.from("quiz_attempts").select("student_id, score").eq("quiz_id", id).order("id").range(from, from + 999)
      : await supabaseAdmin.from("submissions").select("student_id, grade").eq("assignment_id", id).order("id").range(from, from + 999);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as { student_id: string | null; score?: number | null; grade?: number | null }[];
    for (const r of rows) {
      if (!r.student_id) continue;
      seen.add(r.student_id);
      if ((r.score ?? r.grade ?? null) !== null) graded.add(r.student_id);
    }
    if (rows.length < 1000) return { students: seen.size, graded: graded.size };
  }
}

/**
 * Deletes it, after the person's password when students have work on it.
 * Answers the request itself unless it says how it went.
 */
export async function deleteWork(req: AuthenticatedRequest, res: Response, kind: WorkKind, id: string, title: string): Promise<{ students: number; copied: boolean } | null> {
  const body = (req.body ?? {}) as { password?: unknown; confirmName?: unknown };
  const ask = async (n: { students: number; graded: number }) => {
    const { hasPassword } = await accountHasPassword(req.userId ?? "");
    res.status(409).json({
      code: "has_student_work",
      ...n,
      confirmWith: hasPassword ? "password" : "title",
      error: `${n.students} student(s) have work on this. Enter your password to delete it.`,
    });
  };
  try {
    let work = await studentsWithWork(kind, id);
    let confirmed = false;
    if (work.students > 0) {
      if (body.password === undefined && body.confirmName === undefined) {
        await ask(work);
        return null;
      }
      if (!(await confirmedWithPassword(req, res, title))) return null;
      confirmed = true;
    }
    const { data, error } = await supabaseAdmin.rpc("delete_graded_work", { p_kind: kind, p_id: id, p_by: req.userId ?? null, p_confirmed: confirmed });
    if (missingFn(error)) {
      // deleted-graded-work.sql hasn't run: deleted as before, without a copy.
      if (!confirmed) {
        work = await studentsWithWork(kind, id);
        if (work.students > 0) {
          await ask(work);
          return null;
        }
      }
      await deleteWithoutCopy(kind, id);
      return { students: work.students, copied: false };
    }
    if (error) throw new Error(error.message);
    const r = (data ?? {}) as { gone?: boolean; has_work?: number; students?: number; copies?: number };
    if (r.gone) {
      res.status(404).json({ error: kind === "quiz" ? "Quiz not found" : "Assignment not found" });
      return null;
    }
    // Handed in at this very moment: nothing was deleted, ask first.
    if (r.has_work) {
      await ask(await studentsWithWork(kind, id));
      return null;
    }
    return { students: r.students ?? 0, copied: (r.copies ?? 0) > 0 };
  } catch (err) {
    logger.error({ err: (err as Error)?.message, kind, id }, "deleting a quiz or assignment failed");
    res.status(500).json({ error: "Could not delete it. Nothing was changed." });
    return null;
  }
}

async function deleteWithoutCopy(kind: WorkKind, id: string): Promise<void> {
  const run = async (r: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await r;
    if (error) throw new Error(error.message);
  };
  if (kind === "quiz") return run(supabaseAdmin.from("quizzes").delete().eq("id", id));
  // submissions.assignment_id doesn't cascade, and their transcript rows hang on the submission.
  const { data: subs, error } = await supabaseAdmin.from("submissions").select("id").eq("assignment_id", id);
  if (error) throw new Error(error.message);
  const ids = (subs ?? []).map((r) => r.id as string);
  for (let i = 0; i < ids.length; i += 200) await run(supabaseAdmin.from("transcripts").delete().in("submission_id", ids.slice(i, i + 200)));
  if (ids.length) await run(supabaseAdmin.from("submissions").delete().eq("assignment_id", id));
  await run(supabaseAdmin.from("assignments").delete().eq("id", id));
}

/** Puts a name on the copies a whole course left (its deletion doesn't tell the database who asked). */
export async function signCourseCopies(courseId: string, userId: string | undefined): Promise<void> {
  if (!userId) return;
  const { data: p } = await supabaseAdmin.from("profiles").select("first_name, last_name").eq("id", userId).maybeSingle();
  const { error } = await supabaseAdmin
    .from("deleted_graded_work")
    .update({ deleted_by: userId, deleted_by_name: [p?.first_name, p?.last_name].filter(Boolean).join(" ") || null })
    .eq("course_ref", courseId).eq("source", "course").is("deleted_by", null);
  if (error && !["42P01", "PGRST205"].includes(error.code ?? "")) logger.warn({ err: error.message, courseId }, "couldn't note who deleted a course on its copies");
}

/** Everything handed in to one assignment lives under "<assignmentId>/<studentId>/". */
async function removeHandedInFiles(assignmentId: string): Promise<void> {
  const bucket = supabaseAdmin.storage.from(SUBMISSIONS_BUCKET);
  const list = async (prefix: string) => {
    const { data, error } = await bucket.list(prefix, { limit: 1000 });
    if (error) throw new Error(error.message);
    return (data ?? []).map((f) => `${prefix}/${f.name}`);
  };
  // A folder disappears with its last file; the list shows a thousand at a time.
  for (let round = 0; round < 20; round++) {
    const folders = await list(assignmentId);
    if (!folders.length) return;
    for (const folder of folders) {
      const files = await list(folder);
      const { error } = files.length ? await bucket.remove(files) : { error: null };
      if (error) throw new Error(error.message);
    }
  }
}

/** The daily clean-up: files first, so a copy whose files couldn't go is tried again tomorrow. */
export async function pruneDeletedWork(): Promise<void> {
  const before = deletedWorkOver();
  const { data, error } = await supabaseAdmin.from("deleted_graded_work").select("id, kind, item_id").lt("deleted_at", before).order("deleted_at").limit(500);
  if (error) {
    logger.warn({ err: error.message }, "[retention] deleted work cleanup skipped");
    return;
  }
  for (const w of data ?? []) {
    try {
      if (w.kind === "assignment") await removeHandedInFiles(w.item_id as string);
      const { error: e } = await supabaseAdmin.from("deleted_graded_work").delete().eq("id", w.id as string);
      if (e) throw new Error(e.message);
    } catch (err) {
      logger.warn({ err: (err as Error)?.message, id: w.id }, "[retention] one deleted work copy kept for now");
    }
  }
}
