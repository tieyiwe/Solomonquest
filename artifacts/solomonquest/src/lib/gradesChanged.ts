import type { QueryClient } from "@tanstack/react-query";
import { getGetTeacherStatsQueryKey, getListPendingAssignmentsQueryKey, getListSubmissionsQueryKey } from "@workspace/api-client-react";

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
export function markedMeanwhile(err: unknown): { grade: number | null; gradedAt: string | null } | null {
  const body = (err as { data?: { code?: string; grade?: number | null; gradedAt?: string | null } | null } | null)?.data;
  return body?.code === "marked_meanwhile" ? { grade: body.grade ?? null, gradedAt: body.gradedAt ?? null } : null;
}
