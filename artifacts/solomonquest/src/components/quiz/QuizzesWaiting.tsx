import { Clock } from "lucide-react";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

/** Beside an average: quizzes a teacher still has to mark aren't in it. Nothing when there are none. */
export function QuizzesWaiting({ count, className }: { count: number | null | undefined; className?: string }) {
  if (!count) return null;
  return (
    <span className={cn("inline-flex items-start gap-1 text-xs font-normal text-muted-foreground", className)} title={t("common.quizzesWaitingHint")} data-testid="quizzes-waiting">
      <Clock className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{t("common.quizzesWaiting", { count })}</span>
    </span>
  );
}
