import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useGradeSubmission } from "@workspace/api-client-react";
import { toast } from "sonner";
import { loadFailed } from "@/lib/okJson";
import { t } from "@/i18n";
import { KeptRubricScores, markedMeanwhile, refreshGraded, refusedBecause, refreshSubmissions, sendMark } from "@/lib/gradesChanged";

/**
 * Marks typed down a list, one box per student. Several can be on their way at
 * once: each has its own answer (`mutate`'s callbacks are only called for the
 * last one, so a mark that wasn't saved went unsaid), and only the box being
 * saved waits (`saving`): what was typed in the next one was lost.
 */
export function useSaveMark() {
  const { mutateAsync } = useGradeSubmission();
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState<string[]>([]);

  const saveMark = async (assignmentId: string, submissionId: string, grade: number, seenGradedAt: string | null, onRefused: () => void) => {
    setSaving((ids) => [...ids, submissionId]);
    try {
      const saved = await sendMark(mutateAsync, submissionId, { grade, seenGradedAt });
      toast.success(t("teacher.gradebook.gradeSaved"));
      refreshSubmissions(queryClient, assignmentId, saved);
      refreshGraded(queryClient);
    } catch (err) {
      onRefused();
      if (err instanceof KeptRubricScores) return;
      const theirs = markedMeanwhile(err);
      toast.error(theirs ? t("teacher.gradebook.markedMeanwhile", { grade: theirs.grade ?? "—" }) : refusedBecause(err) ?? t("teacher.gradebook.gradeSaveError"));
      // An answer that got lost may have been a mark that was saved: the list says.
      if (theirs || loadFailed(err)) refreshSubmissions(queryClient, assignmentId);
    } finally {
      setSaving((ids) => ids.filter((id) => id !== submissionId));
    }
  };

  return { saveMark, saving };
}
