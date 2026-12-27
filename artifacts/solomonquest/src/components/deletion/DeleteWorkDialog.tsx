import { useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiJson, ApiError } from "@/lib/apiClient";
import { t } from "@/i18n";

interface Work {
  students: number;
  graded: number;
  confirmWith: "password" | "title";
}

const PATH = { quiz: "quizzes", assignment: "assignments" } as const;

/**
 * Deletes a quiz or assignment. One nobody has worked on goes with one
 * confirmation; one with students' work asks for the person's password first
 * (api-server lib/deletedWork.ts decides, and keeps a copy for the admins).
 */
export function DeleteWorkDialog({ kind, item, onClose, onDeleted }: { kind: "quiz" | "assignment"; item: { id: string; title: string } | null; onClose: () => void; onDeleted: () => void }) {
  const [work, setWork] = useState<Work | null>(null);
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!item) return null;
  const { title } = item;
  const reset = () => {
    setWork(null);
    setSecret("");
    setError(null);
  };
  const close = () => {
    if (busy) return;
    reset();
    onClose();
  };
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiJson(`/api/${PATH[kind]}/${encodeURIComponent(item.id)}`, { method: "DELETE", ...(work ? { json: work.confirmWith === "title" ? { confirmName: secret } : { password: secret } } : {}) });
      toast.success(t("records.work.done", { title }));
      reset();
      onDeleted();
    } catch (err) {
      const said = err instanceof ApiError ? (err.body as (Partial<Work> & { code?: string }) | undefined) : undefined;
      if (said?.code === "has_student_work") {
        setSecret("");
        setWork({ students: said.students ?? 1, graded: said.graded ?? 0, confirmWith: said.confirmWith ?? "password" });
        return;
      }
      const key = { password_incorrect: "password", password_required: "password", confirm_name_mismatch: "title", too_many_attempts: "tooMany", password_check_unavailable: "unavailable" }[said?.code ?? ""] ?? "failed";
      setError(t(`records.work.errors.${key}`));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AlertDialog open onOpenChange={(o) => { if (!o) close(); }}>
      <AlertDialogContent data-testid="delete-work-dialog">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && (!work || secret.trim())) void confirm();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t(`records.work.title${kind === "quiz" ? "Quiz" : "Assignment"}`, { title })}</AlertDialogTitle>
            <AlertDialogDescription>{work ? t("records.work.has", { count: work.students, graded: work.graded }) : t("records.work.empty")}</AlertDialogDescription>
          </AlertDialogHeader>
          {work && (
            <>
              <p className="text-sm text-foreground">{t("records.work.gone")}</p>
              <div className="space-y-1.5">
                <Label htmlFor="delete-work-secret">{work.confirmWith === "title" ? t("records.work.typeTitle", { title }) : t("records.work.password")}</Label>
                <Input
                  id="delete-work-secret"
                  data-testid="delete-work-secret"
                  type={work.confirmWith === "title" ? "text" : "password"}
                  autoComplete={work.confirmWith === "title" ? "off" : "current-password"}
                  value={secret}
                  onChange={(e) => {
                    setSecret(e.target.value);
                    setError(null);
                  }}
                  autoFocus
                />
              </div>
            </>
          )}
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={busy}>{t("common.cancel")}</AlertDialogCancel>
            <Button type="submit" variant="destructive" data-testid="delete-work-confirm" disabled={busy || (!!work && !secret.trim())}>
              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />}
              {t("records.work.delete")}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
