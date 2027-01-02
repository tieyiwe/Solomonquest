import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Link } from "wouter";
import { apiJson, ApiError } from "@/lib/apiClient";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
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
import { hasKey, t } from "@/i18n";
import { formatNumber } from "@/i18n/format";

/** One prior course grade (GET /students/:id/prior-grades). */
export interface PriorGrade {
  id: string;
  title: string;
  code: string | null;
  term: string;
  schoolYear: string | null;
  termStartDate: string | null;
  finalPercent: number | null;
  letterGrade: string | null;
  credits: number | null;
  completed: boolean;
  sourceInstitution: string | null;
  note: string | null;
  source: string;
}

interface FormState {
  course: string;
  courseCode: string;
  term: string;
  schoolYear: string;
  termStart: string;
  percent: string;
  letter: string;
  credits: string;
  completed: boolean;
  sourceInstitution: string;
  note: string;
}

const EMPTY: FormState = { course: "", courseCode: "", term: "", schoolYear: "", termStart: "", percent: "", letter: "", credits: "", completed: true, sourceInstitution: "", note: "" };

function toForm(g: PriorGrade): FormState {
  return {
    course: g.title,
    courseCode: g.code ?? "",
    term: g.term,
    schoolYear: g.schoolYear ?? "",
    termStart: g.termStartDate ?? "",
    percent: g.finalPercent != null ? String(g.finalPercent) : "",
    letter: g.letterGrade ?? "",
    credits: g.credits != null ? String(g.credits) : "",
    completed: g.completed,
    sourceInstitution: g.sourceInstitution ?? "",
    note: g.note ?? "",
  };
}

/** The API's field problems, in the page's language when the code is known. */
function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    const list = (e.body as { errors?: { code: string; message: string; params?: Record<string, string | number> }[] })?.errors;
    if (Array.isArray(list) && list.length) {
      return list.map((i) => (hasKey(`onboard.issue.${i.code}`) ? t(`onboard.issue.${i.code}`, i.params) : i.message)).join(" ");
    }
    if (e.status === 409) return t("onboard.editor.duplicate");
  }
  return (e as Error)?.message || t("onboard.editor.saveFailed");
}

/**
 * Admin-only: a student's grades from before the school used SolomonQuest
 * (imported, or added here for a transfer student). The API checks the
 * admin's school; parents and students never see this editor.
 */
export function PriorGradesEditor({ studentId }: { studentId: string }) {
  const qc = useQueryClient();
  const key = ["prior-grades", studentId];
  const { data, isLoading, isError } = useQuery<{ priorGrades: PriorGrade[] }>({
    queryKey: key,
    queryFn: () => apiJson(`/api/students/${encodeURIComponent(studentId)}/prior-grades`),
    retry: 0,
  });
  const [editing, setEditing] = useState<PriorGrade | "new" | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState<PriorGrade | null>(null);

  const open = (g: PriorGrade | "new") => {
    setEditing(g);
    setForm(g === "new" ? EMPTY : toForm(g));
    setError("");
  };
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ["transcript", studentId] });
  };

  const save = async () => {
    if (!editing) return;
    setSaving(true);
    setError("");
    try {
      const json = { ...form };
      if (editing === "new") await apiJson(`/api/students/${encodeURIComponent(studentId)}/prior-grades`, { method: "POST", json });
      else await apiJson(`/api/prior-grades/${editing.id}`, { method: "PATCH", json });
      toast.success(editing === "new" ? t("onboard.editor.added") : t("onboard.editor.saved"));
      setEditing(null);
      refresh();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    try {
      await apiJson(`/api/prior-grades/${deleting.id}`, { method: "DELETE" });
      toast.success(t("onboard.editor.deleted"));
      refresh();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setDeleting(null);
    }
  };

  const rows = data?.priorGrades ?? [];

  return (
    <Card className="print:hidden" data-testid="prior-grades-editor">
      <CardHeader className="pb-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-base">
              <History className="h-4 w-4 text-primary shrink-0" /> {t("onboard.editor.title")}
            </CardTitle>
            <CardDescription className="mt-1">{t("onboard.editor.description")}</CardDescription>
          </div>
          <Button size="sm" onClick={() => open("new")} className="self-start shrink-0" data-testid="prior-add">
            <Plus className="mr-1.5 h-4 w-4" /> {t("onboard.editor.add")}
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : isError && !data ? (
          <p role="alert" className="text-sm text-destructive">{t("onboard.editor.loadFailed")}</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("onboard.editor.empty")}{" "}
            <Link href="/dashboard/admin/bulk-import" className="text-primary underline-offset-2 hover:underline">{t("onboard.editor.importLink")}</Link>
          </p>
        ) : (
          <ul className="divide-y rounded-lg border" data-testid="prior-list">
            {rows.map((g) => (
              <li key={g.id} className="flex items-start gap-3 px-3 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="font-medium break-words">
                    {g.title}
                    {g.code && <span className="ml-1.5 text-xs text-muted-foreground">{g.code}</span>}
                  </p>
                  <p className="text-xs text-muted-foreground break-words">
                    {[g.schoolYear ? `${g.term} (${g.schoolYear})` : g.term, g.sourceInstitution, g.credits != null ? t("onboard.transcript.credits", { count: g.credits }) : null]
                      .filter(Boolean)
                      .join(" • ")}
                  </p>
                  {!g.completed && <Badge variant="outline" className="mt-1 text-xs">{t("onboard.transcript.notCompleted")}</Badge>}
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-semibold">{g.letterGrade ?? "—"}</p>
                  {g.finalPercent != null && <p className="text-xs text-muted-foreground">{formatNumber(g.finalPercent)}%</p>}
                </div>
                <div className="flex shrink-0 items-center">
                  <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => open(g)} aria-label={t("onboard.editor.editFor", { course: g.title })} data-testid="prior-edit">
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-destructive" onClick={() => setDeleting(g)} aria-label={t("onboard.editor.deleteFor", { course: g.title })} data-testid="prior-delete">
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing === "new" ? t("onboard.editor.addTitle") : t("onboard.editor.editTitle")}</DialogTitle>
            <DialogDescription>{t("onboard.editor.formHint")}</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="pg-course">{t("onboard.editor.course")}</Label>
              <Input id="pg-course" value={form.course} onChange={(e) => set("course", e.target.value)} maxLength={200} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pg-code">{t("onboard.editor.code")}</Label>
              <Input id="pg-code" value={form.courseCode} onChange={(e) => set("courseCode", e.target.value)} maxLength={50} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pg-term">{t("onboard.editor.term")}</Label>
              <Input id="pg-term" value={form.term} onChange={(e) => set("term", e.target.value)} placeholder={t("onboard.editor.termPlaceholder")} maxLength={120} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pg-year">{t("onboard.editor.schoolYear")}</Label>
              <Input id="pg-year" value={form.schoolYear} onChange={(e) => set("schoolYear", e.target.value)} placeholder="2024-2025" maxLength={40} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pg-start">{t("onboard.editor.termStart")}</Label>
              <Input id="pg-start" type="date" value={form.termStart} onChange={(e) => set("termStart", e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pg-percent">{t("onboard.editor.percent")}</Label>
              <Input id="pg-percent" inputMode="decimal" value={form.percent} onChange={(e) => set("percent", e.target.value)} placeholder="0–100" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pg-letter">{t("onboard.editor.letter")}</Label>
              <Input id="pg-letter" value={form.letter} onChange={(e) => set("letter", e.target.value.toUpperCase())} placeholder="A, B+, C…" maxLength={3} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pg-credits">{t("onboard.editor.credits")}</Label>
              <Input id="pg-credits" inputMode="decimal" value={form.credits} onChange={(e) => set("credits", e.target.value)} />
            </div>
            <div className="flex items-center gap-2 pt-6">
              <Switch id="pg-completed" checked={form.completed} onCheckedChange={(v) => set("completed", v)} />
              <Label htmlFor="pg-completed">{t("onboard.editor.completed")}</Label>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="pg-source">{t("onboard.editor.source")}</Label>
              <Input id="pg-source" value={form.sourceInstitution} onChange={(e) => set("sourceInstitution", e.target.value)} placeholder={t("onboard.editor.sourcePlaceholder")} maxLength={200} />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="pg-note">{t("onboard.editor.note")}</Label>
              <Input id="pg-note" value={form.note} onChange={(e) => set("note", e.target.value)} maxLength={500} />
            </div>
          </div>
          {error && <p className="text-sm text-destructive" role="alert" data-testid="prior-error">{error}</p>}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setEditing(null)}>{t("common.cancel")}</Button>
            <Button onClick={save} disabled={saving} data-testid="prior-save">
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t("onboard.editor.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleting !== null} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("onboard.editor.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("onboard.editor.deleteDesc", { course: deleting?.title ?? "" })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={remove} className="bg-destructive text-destructive-foreground hover:bg-destructive/90" data-testid="prior-delete-confirm">
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
