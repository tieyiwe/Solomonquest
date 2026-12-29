import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useGradeSubmission } from "@workspace/api-client-react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { markedMeanwhile, refreshGraded, refreshSubmissions } from "@/lib/gradesChanged";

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
      const saved = await mutateAsync({ id: submissionId, data: { grade, seenGradedAt } as any });
      toast.success(t("teacher.gradebook.gradeSaved"));
      refreshSubmissions(queryClient, assignmentId, saved);
      refreshGraded(queryClient);
    } catch (err) {
      onRefused();
      const theirs = markedMeanwhile(err);
      toast.error(theirs ? t("teacher.gradebook.markedMeanwhile", { grade: theirs.grade ?? "—" }) : t("teacher.gradebook.gradeSaveError"));
      if (theirs) refreshSubmissions(queryClient, assignmentId);
    } finally {
      setSaving((ids) => ids.filter((id) => id !== submissionId));
    }
  };

  return { saveMark, saving };
}
