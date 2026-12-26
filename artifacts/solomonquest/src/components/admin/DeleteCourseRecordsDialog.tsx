import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { getListCoursesQueryKey } from "@workspace/api-client-react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiJson, ApiError } from "@/lib/apiClient";
import { t } from "@/i18n";

/**
 * The last step of deleting any course: the person's password (an empty
 * course too). For one that still has students, assignments or attendance, it says exactly
 * what is in it (before, the message named nothing, so a removed teacher's
 * leftovers looked like a mystery): grades stay on students' transcripts and payments stay in
 * Accounting (purge_course, course-delete.sql).
 */
export interface CourseImpact {
  students: number;
  assignments: number;
  attendance: number;
  quizAttempts?: number;
  studentNames: string[];
}
export interface CourseRecordsInfo {
  id: string;
  title: string;
  impact: CourseImpact;
  canForce: boolean;
  confirmWith: "none" | "password" | "course_title";
}

const P = "admin.courses.records";

export function DeleteCourseRecordsDialog({ info, onClose, onChanged }: { info: CourseRecordsInfo | null; onClose: () => void; onChanged: (info: CourseRecordsInfo) => void }) {
  const queryClient = useQueryClient();
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!info) return null;
  const { impact } = info;
  const empty = impact.students + impact.assignments + impact.attendance + (impact.quizAttempts ?? 0) === 0;
  const close = () => {
    if (busy) return;
    setSecret("");
    setError(null);
    onClose();
  };
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiJson(`/api/courses/${encodeURIComponent(info.id)}`, {
        method: "DELETE",
        json: { ...(info.confirmWith === "course_title" ? { confirmName: secret } : { password: secret }), sawEmpty: empty },
      });
      toast.success(t("admin.courses.deleted", { title: info.title }));
      queryClient.invalidateQueries({ queryKey: getListCoursesQueryKey() });
      setSecret("");
      onClose();
    } catch (err) {
      const body = err instanceof ApiError ? (err.body as (Partial<CourseRecordsInfo> & { code?: string }) | undefined) : undefined;
      const code = body?.code;
      // Someone enrolled while the box was open: show what's in it now.
      if (code === "course_has_records" && body?.impact) {
        setSecret("");
        onChanged({ ...info, impact: body.impact, canForce: !!body.canForce, confirmWith: body.confirmWith ?? "password" });
        return;
      }
      if (code === "password_incorrect" || code === "password_required") setError(t(`${P}.passwordIncorrect`));
      else if (code === "confirm_name_mismatch") setError(t(`${P}.titleMismatch`));
      else if (code === "too_many_attempts") setError(t(`${P}.tooMany`));
      else if (code === "password_check_unavailable") setError(t(`${P}.unavailable`));
      else if (code === "setup_missing") setError(t(`${P}.setupMissing`));
      else setError(t("admin.courses.deleteFailed"));
    } finally {
      setBusy(false);
    }
  };
  const lines: string[] = [];
  if (impact.students > 0) lines.push(t(`${P}.students`, { count: impact.students }));
  if (impact.assignments > 0) lines.push(t(`${P}.assignments`, { count: impact.assignments }));
  if (impact.quizAttempts) lines.push(t(`${P}.quizAttempts`, { count: impact.quizAttempts }));
  if (impact.attendance > 0) lines.push(t(`${P}.attendance`, { count: impact.attendance }));
  return (
    <AlertDialog open onOpenChange={(o) => { if (!o) close(); }}>
      <AlertDialogContent data-testid="course-records-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{t(`${P}.title`, { title: info.title })}</AlertDialogTitle>
          <AlertDialogDescription>{t(empty ? `${P}.emptyIntro` : `${P}.intro`)}</AlertDialogDescription>
        </AlertDialogHeader>
        {!empty && <ul className="list-disc pl-5 text-sm space-y-1" data-testid="course-records-list">
          {lines.map((l) => <li key={l}>{l}</li>)}
        </ul>}
        {impact.studentNames.length > 0 && (
          <p className="text-xs text-muted-foreground" data-testid="course-records-names">
            {t(`${P}.names`, { names: impact.studentNames.join(", ") })}
            {impact.students > impact.studentNames.length ? " …" : ""}
          </p>
        )}
        {info.canForce ? (
          <>
            {!empty && <p className="text-sm font-medium text-destructive">{t(`${P}.warning`)}</p>}
            {!empty && <p className="text-xs text-muted-foreground">{t(`${P}.kept`)}</p>}
            <form
              className="space-y-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (secret.trim() && !busy) void confirm();
              }}
            >
              <Label htmlFor="course-records-secret">
                {info.confirmWith === "course_title" ? t(`${P}.titleLabel`, { title: info.title }) : t(`${P}.passwordLabel`)}
              </Label>
              <Input
                id="course-records-secret"
                data-testid="course-records-secret"
                type={info.confirmWith === "course_title" ? "text" : "password"}
                autoComplete={info.confirmWith === "course_title" ? "off" : "current-password"}
                value={secret}
                onChange={(e) => {
                  setSecret(e.target.value);
                  setError(null);
                }}
                autoFocus
              />
              {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
            </form>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{t(`${P}.askAdmin`)}</p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t("common.cancel")}</AlertDialogCancel>
          {info.canForce && (
            <Button
              variant="destructive"
              data-testid="course-records-confirm"
              disabled={busy || secret.trim().length === 0}
              onClick={confirm}
            >
              {t(empty ? `${P}.confirmEmpty` : `${P}.confirm`)}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
