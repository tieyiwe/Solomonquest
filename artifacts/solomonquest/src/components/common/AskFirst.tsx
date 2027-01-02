import { useEffect, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { onAsk, type Question } from "@/lib/askFirst";
import { t } from "@/i18n";

/** Shows the questions of `askFirst` (lib/askFirst.ts), one after the other. */
export function AskFirstHost() {
  const [waiting, setWaiting] = useState<Question[]>([]);
  useEffect(() => onAsk((q) => setWaiting((qs) => [...qs, q])), []);
  const q = waiting[0];
  const answer = (yes: boolean) => {
    if (!q) return;
    q.answer(yes);
    // Taken away once the click is over: gone before that, a panel underneath
    // (the gradebook's) took the click for one beside it, and closed too.
    setTimeout(() => setWaiting((qs) => qs.filter((x) => x !== q)), 0);
  };
  return (
    <AlertDialog open={!!q} onOpenChange={(open) => !open && answer(false)}>
      {q && (
        <AlertDialogContent data-testid="ask-first">
          <AlertDialogHeader>
            <AlertDialogTitle>{q.title}</AlertDialogTitle>
            <AlertDialogDescription>{q.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction className={buttonVariants({ variant: "destructive" })} onClick={() => answer(true)} data-testid="ask-first-yes">
              {q.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
}
