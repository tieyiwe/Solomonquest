import { useState } from "react";
import { CheckCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { BulkActionBar } from "./BulkActionBar";
import { BulkRunDialog, postBulk, type BulkItem } from "./BulkRunDialog";
import type { BulkSelection } from "./useBulkSelection";
import { t } from "@/i18n";

/**
 * A teacher's submissions list: give the selected submissions the same score
 * and (optionally) the same feedback, e.g. full marks on a completion task.
 * Each one is graded exactly like a single grade (late penalty, transcript,
 * student + parent notification); ones that already have this grade are skipped.
 */
export function GradeBulkActions({
  submissions,
  pointsPossible,
  selection,
  onFinished,
}: {
  submissions: { id: string; studentName: string }[];
  pointsPossible: number | null;
  selection: BulkSelection;
  onFinished: () => void;
}) {
  const [openDialog, setOpenDialog] = useState(false);
  const [items, setItems] = useState<BulkItem[]>([]);
  const [score, setScore] = useState("");
  const [feedback, setFeedback] = useState("");
  const nameById = new Map(submissions.map((s) => [s.id, s.studentName]));

  const n = Number(score);
  const scoreOk = score.trim() !== "" && Number.isFinite(n) && n >= 0 && (pointsPossible == null || n <= pointsPossible);

  return (
    <>
      <BulkActionBar selection={selection} label={t("bulk.grading.barLabel")}>
        <Button
          size="sm"
          className="rounded-full"
          onClick={() => {
            setItems(selection.selectedIds.map((id) => ({ id, label: nameById.get(id) ?? id })));
            setScore(pointsPossible != null ? String(pointsPossible) : "");
            setFeedback("");
            setOpenDialog(true);
          }}
          data-testid="bulk-grade"
        >
          <CheckCheck className="mr-1.5 h-4 w-4" />{t("bulk.grading.gradeSelected")}
        </Button>
      </BulkActionBar>
      <BulkRunDialog
        open={openDialog}
        onOpenChange={setOpenDialog}
        items={items}
        title={t("bulk.grading.title", { count: items.length })}
        description={t("bulk.grading.desc")}
        confirmLabel={t("bulk.grading.confirm", { count: items.length })}
        doneLabel={t("bulk.grading.graded")}
        canRun={scoreOk}
        run={postBulk("/bulk/submissions/grade", { grade: n, ...(feedback.trim() ? { feedback: feedback.trim() } : {}) })}
        onFinished={() => {
          selection.clear();
          onFinished();
        }}
      >
        <div className="grid gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="bulk-score">{t("bulk.grading.score")}</Label>
            <div className="flex items-center gap-2">
              <Input
                id="bulk-score"
                type="number"
                inputMode="decimal"
                min={0}
                max={pointsPossible ?? undefined}
                className="w-28"
                value={score}
                onChange={(e) => setScore(e.target.value)}
                aria-invalid={score !== "" && !scoreOk}
                data-testid="bulk-score"
              />
              <span className="text-sm text-muted-foreground">/ {pointsPossible ?? "?"}</span>
            </div>
            {score !== "" && !scoreOk && (
              <p className="text-xs text-destructive" role="alert">{t("teacher.gradebook.gradeRange", { max: pointsPossible ?? "∞" })}</p>
            )}
            <p className="text-xs text-muted-foreground">{t("bulk.grading.lateNote")}</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bulk-feedback">
              {t("bulk.grading.feedback")} <span className="font-normal text-muted-foreground">{t("bulk.admissions.optional")}</span>
            </Label>
            <Textarea id="bulk-feedback" rows={3} maxLength={5000} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
          </div>
        </div>
      </BulkRunDialog>
    </>
  );
}
