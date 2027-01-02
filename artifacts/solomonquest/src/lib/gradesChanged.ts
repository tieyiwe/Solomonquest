import type { QueryClient } from "@tanstack/react-query";
import { getGetTeacherStatsQueryKey, getListPendingAssignmentsQueryKey, getListSubmissionsQueryKey } from "@workspace/api-client-react";
import { askFirst } from "@/lib/askFirst";
import { t } from "@/i18n";

/**
 * After a teacher saves marks, on any page: the figures worked out from them
 * (work still waiting for a mark, the teacher's numbers, the gradebook's
 * averages) are loaded again. They are kept for a minute, and "To grade" went
 * on counting work that had just been marked.
 */
export function refreshGraded(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ["teacher-ungraded"] });
  void queryClient.invalidateQueries({ queryKey: getGetTeacherStatsQueryKey() });
  void queryClient.invalidateQueries({ queryKey: ["gradebook-averages"] });
}

/**
 * The mark just saved is on the list at once, with when it was given, and the
 * list is read again. The course page kept the row from before the save: the
 * same teacher's next correction was refused as somebody else's mark.
 */
export function refreshSubmissions(queryClient: QueryClient, assignmentId: string, saved?: unknown): void {
  const queryKey = getListSubmissionsQueryKey(assignmentId);
  const row = saved as { id?: string } | null | undefined;
  if (row?.id) queryClient.setQueryData(queryKey, (rows: unknown) => (Array.isArray(rows) ? rows.map((r) => (r.id === row.id ? { ...r, ...row } : r)) : rows));
  void queryClient.invalidateQueries({ queryKey });
}

/**
 * A student finished something (a lesson, an assignment, a quiz): what waited
 * for it is open now. The lists kept saying "Finish … first" for a minute.
 */
export function refreshAfterOwnWork(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: getListPendingAssignmentsQueryKey() });
  for (const key of ["course-modules", "course-quizzes", "my-course-progress"]) void queryClient.invalidateQueries({ queryKey: [key] });
  void queryClient.invalidateQueries({ predicate: (q) => /^\/api\/courses\/[^/]+\/assignments$/.test(String(q.queryKey[0])) });
}

/**
 * Somebody else marked this since the page was loaded (409 marked_meanwhile):
 * their mark, and when, so that saving again is a choice. Null for any other
 * failure.
 */
export function markedMeanwhile(err: unknown): { grade: number | null; gradedAt: string | null; mine: boolean } | null {
  const body = (err as { data?: { code?: string; grade?: number | null; gradedAt?: string | null; mine?: boolean } | null } | null)?.data;
  return body?.code === "marked_meanwhile" ? { grade: body.grade ?? null, gradedAt: body.gradedAt ?? null, mine: body.mine === true } : null;
}

/** Why the server doesn't let this person do it (their own work, switched off for their role), in its words; null for a failure without a reason to tell. */
export function refusedBecause(err: unknown): string | null {
  const e = err as { status?: number; data?: { code?: string; error?: string } | null } | null;
  return e?.status === 403 && e.data?.code && e.data.error ? e.data.error : null;
}

/** Work marked with a rubric, and the person chose to keep its scores: nothing was saved, and there is nothing to report. */
export class KeptRubricScores extends Error {}

/**
 * Sends a mark. When the one it would replace is this person's own (saved, but
 * the answer got lost on the way back) it is sent again over that one: they
 * were told that "someone else" had marked it. Plain points over work marked
 * with a rubric erase the rubric's scores: the server refuses them, whatever
 * page they come from, until the person has said yes here.
 */
export async function sendMark<R>(send: (v: { id: string; data: any }) => Promise<R>, id: string, data: Record<string, unknown>): Promise<R> {
  try {
    return await send({ id, data });
  } catch (err) {
    const before = markedMeanwhile(err);
    if (before?.mine && data.seenGradedAt !== before.gradedAt) return sendMark(send, id, { ...data, seenGradedAt: before.gradedAt });
    if ((err as { data?: { code?: string } | null } | null)?.data?.code !== "rubric_scores_erased" || data.eraseRubricScores) throw err;
    const yes = await askFirst({ title: t("teacher.gradebook.eraseRubricTitle"), body: t("teacher.gradebook.eraseRubricBody"), confirm: t("teacher.gradebook.eraseRubricConfirm") });
    if (!yes) throw new KeptRubricScores();
    return sendMark(send, id, { ...data, eraseRubricScores: true });
  }
}
