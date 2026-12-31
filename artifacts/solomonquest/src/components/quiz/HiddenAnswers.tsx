import { EyeOff } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

/** Why an answer isn't shown: the reader still has to take a quiz with it as a student (api-server lib/quizAnswers.ts). */
export function AnswerHidden({ whole, className }: { /** The whole quiz, not one question of it. */ whole?: boolean; className?: string }) {
  return (
    <p className={cn("flex items-start gap-2 text-sm text-muted-foreground", whole && "rounded-lg border bg-muted/40 p-3", className)} data-testid={whole ? "quiz-answers-hidden" : "answer-hidden"}>
      <EyeOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0">{t(whole ? "quiz.hidden.quiz" : "quiz.hidden.question")}</span>
    </p>
  );
}
