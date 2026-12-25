import type { QueryClient } from "@tanstack/react-query";
import { getGetTeacherStatsQueryKey } from "@workspace/api-client-react";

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
