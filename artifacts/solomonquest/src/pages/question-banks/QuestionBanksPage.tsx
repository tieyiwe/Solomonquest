import { AnswerHidden } from "@/components/quiz/HiddenAnswers";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Download, Library, Loader2, Pencil, Plus, Tag, Trash2, X } from "lucide-react";
import { RoleLayout } from "@/components/layout/RoleLayout";
import PageHeader from "@/components/layout/PageHeader";
import { EmptyState, LoadFailed, LoadingRows } from "@/components/common/States";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { apiJson } from "@/lib/apiClient";
import {
  QuestionCard, fromApiQuestion, makeQuestion, questionToApiPayload, questionTypeLabel, QUESTION_TYPES,
  type Question, type QuestionType,
} from "@/pages/teacher/TeacherQuizBuilder";
import { type BankQuestion, type BankSummary } from "@/components/quiz/QuizBankTools";
import { t } from "@/i18n";

interface CourseLite { id: string; title: string; code?: string | null }
interface QuizLite { id: string; title: string }
interface QuizDetail { answers_hidden?: boolean; questions: Record<string, unknown>[] }
type BankDetail = BankSummary & { questions: BankQuestion[] };

const SHARED = "__shared__";
const ALL = "__all__";

function toEditor(q: BankQuestion): Question {
  return fromApiQuestion({ ...q, correct_answer: q.correctAnswer });
}

// ─── Tag editor ─────────────────────────────────────────────────────────────

function TagEditor({ tags, onChange, disabled }: { tags: string[]; onChange: (tags: string[]) => void; disabled?: boolean }) {
  const [v, setV] = useState("");
  const add = () => {
    const tg = v.trim().toLowerCase().slice(0, 40);
    if (tg && !tags.includes(tg)) onChange([...tags, tg]);
    setV("");
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Tag className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
      {tags.map((tg) => (
        <Badge key={tg} variant="secondary" className="gap-1 pr-1 text-xs">
          {tg}
          {!disabled && (
            <button type="button" aria-label={t("questionBank.removeTag", { tag: tg })} onClick={() => onChange(tags.filter((x) => x !== tg))} className="rounded hover:bg-foreground/10">
              <X className="h-3 w-3" />
            </button>
          )}
        </Badge>
      ))}
      {!disabled && (
        <Input
          value={v}
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); }
          }}
          onBlur={add}
          placeholder={t("questionBank.addTag")}
          aria-label={t("questionBank.addTag")}
          className="h-7 w-28 text-xs"
        />
      )}
    </div>
  );
}

// ─── One bank question (edits auto-save, debounced) ─────────────────────────

function BankQuestionItem({
  bankId, q, index, total, canEdit, onDeleted, onSaved, onMove,
}: {
  bankId: string;
  q: BankQuestion;
  index: number;
  total: number;
  canEdit: boolean;
  onDeleted: () => void;
  onSaved: (q: BankQuestion) => void;
  onMove: (dir: "up" | "down") => void;
}) {
  const [editor, setEditor] = useState<Question>(() => toEditor(q));
  const [tags, setTags] = useState<string[]>(q.tags);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The save that is still waiting for a pause in the typing. */
  const waiting = useRef<(() => Promise<void>) | null>(null);

  const save = (next: Question, nextTags: string[]) => {
    if (timer.current) clearTimeout(timer.current);
    waiting.current = async () => {
      waiting.current = null;
      try {
        const p = questionToApiPayload(next);
        const saved = await apiJson<BankQuestion>(`/api/question-banks/${bankId}/questions/${q.id}`, {
          method: "PUT",
          json: { type: p.type, question: p.question, options: p.options, correctAnswer: p.correct_answer, points: p.points, tags: nextTags },
        });
        onSaved(saved);
      } catch (e) {
        toast.error((e as Error).message || t("quiz.builder.saveQuestionError"));
      }
    };
    timer.current = setTimeout(() => void waiting.current?.(), 600);
  };
  // Another bank, another tag or another page right after typing: saved at once, it used to be dropped.
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); void waiting.current?.(); }, []);

  const remove = async () => {
    if (timer.current) clearTimeout(timer.current);
    waiting.current = null;
    try {
      await apiJson(`/api/question-banks/${bankId}/questions/${q.id}`, { method: "DELETE" });
      onDeleted();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  if (!canEdit || q.answerHidden) {
    return (
      <Card>
        <CardContent className="space-y-2 pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-muted-foreground">Q{index + 1}</span>
            <Badge variant="outline" className="text-xs">{questionTypeLabel(editor.type)}</Badge>
            <Badge variant="outline" className="text-xs">{t("quiz.pts", { count: editor.points })}</Badge>
          </div>
          <p className="text-sm">{editor.text}</p>
          {q.answerHidden && <AnswerHidden />}
          <TagEditor tags={tags} onChange={() => {}} disabled />
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-1.5">
      <QuestionCard
        question={editor}
        index={index}
        total={total}
        onUpdate={(next) => { setEditor(next); save(next, tags); }}
        onDelete={remove}
        onMove={onMove}
      />
      <div className="px-1">
        <TagEditor tags={tags} onChange={(next) => { setTags(next); save(editor, next); }} />
      </div>
    </div>
  );
}

// ─── Dialogs ────────────────────────────────────────────────────────────────

function BankFormDialog({
  open, onOpenChange, courses, initial, onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  courses: CourseLite[];
  initial?: BankSummary | null;
  onSaved: (b: BankSummary) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [scope, setScope] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(initial?.name ?? "");
    setDescription(initial?.description ?? "");
    setScope("");
  }, [open, initial]);
  // Only the suggestion follows the course list: when it arrives late, what was typed stays.
  const belongs = scope || initial?.courseId || courses[0]?.id || SHARED;

  const submit = async () => {
    setSaving(true);
    try {
      const b = initial
        ? await apiJson<BankSummary>(`/api/question-banks/${initial.id}`, { method: "PATCH", json: { name, description } })
        : await apiJson<BankSummary>("/api/question-banks", { method: "POST", json: { name, description, courseId: belongs === SHARED ? null : belongs } });
      onSaved(b);
      onOpenChange(false);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{initial ? t("questionBank.editBank") : t("questionBank.newBankTitle")}</DialogTitle>
          <DialogDescription>{t("questionBank.formHint")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="bank-name">{t("questionBank.name")}</Label>
            <Input id="bank-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder={t("questionBank.namePlaceholder")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bank-desc">{t("course.modules.descriptionOptional")}</Label>
            <Textarea id="bank-desc" rows={2} value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />
          </div>
          {!initial && (
            <div className="space-y-1.5">
              <Label>{t("questionBank.belongsTo")}</Label>
              <Select value={belongs} onValueChange={setScope}>
                <SelectTrigger aria-label={t("questionBank.belongsTo")}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={SHARED}>{t("questionBank.sharedWholeSchool")}</SelectItem>
                  {courses.map((c) => <SelectItem key={c.id} value={c.id}>{c.title}{c.code ? ` (${c.code})` : ""}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
          <Button onClick={submit} disabled={!name.trim() || saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{initial ? t("common.save") : t("questionBank.createBank")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ImportQuizDialog({
  open, onOpenChange, bank, courses, onImported,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  bank: BankSummary;
  courses: CourseLite[];
  onImported: () => void;
}) {
  const [courseId, setCourseId] = useState("");
  const [quizId, setQuizId] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [tags, setTags] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) { setCourseId(bank.courseId ?? courses[0]?.id ?? ""); setQuizId(""); setTags([]); }
  }, [open, bank, courses]);
  const quizzes = useQuery({
    queryKey: ["import-quizzes", courseId],
    queryFn: () => apiJson<QuizLite[]>(`/api/quizzes?course_id=${encodeURIComponent(courseId)}`),
    enabled: open && !!courseId,
  });
  const quiz = useQuery({
    queryKey: ["import-quiz", quizId],
    queryFn: () => apiJson<QuizDetail>(`/api/quizzes/${quizId}`),
    enabled: open && !!quizId,
  });
  const qs = quiz.data?.questions ?? [];
  useEffect(() => { setPicked(new Set(qs.map((q) => String(q.id)))); }, [quiz.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async () => {
    setSaving(true);
    try {
      const r = await apiJson<{ imported: number }>(`/api/question-banks/${bank.id}/import-quiz`, {
        method: "POST",
        json: { quizId, questionIds: Array.from(picked), tags },
      });
      toast.success(t("questionBank.imported", { count: r.imported }));
      onImported();
      onOpenChange(false);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("questionBank.importTitle")}</DialogTitle>
          <DialogDescription>{t("questionBank.importHint", { name: bank.name })}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>{t("teacher.attendance.course")}</Label>
            <Select value={courseId} onValueChange={(v) => { setCourseId(v); setQuizId(""); }} disabled={!!bank.courseId}>
              <SelectTrigger aria-label={t("teacher.attendance.course")}><SelectValue placeholder={t("questionBank.chooseCourse")} /></SelectTrigger>
              <SelectContent>
                {courses.map((c) => <SelectItem key={c.id} value={c.id}>{c.title}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>{t("course.modules.itemType.quiz")}</Label>
            <Select value={quizId} onValueChange={setQuizId} disabled={!courseId}>
              <SelectTrigger aria-label={t("course.modules.itemType.quiz")}><SelectValue placeholder={quizzes.data?.length === 0 ? t("questionBank.noQuizzes") : t("questionBank.chooseQuiz")} /></SelectTrigger>
              <SelectContent>
                {(quizzes.data ?? []).map((q) => <SelectItem key={q.id} value={q.id}>{q.title}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
        {quizzes.isError && !quizzes.data && <LoadFailed onRetry={() => void quizzes.refetch()} />}
        {quiz.data?.answers_hidden && <AnswerHidden whole />}
        {quizId && (
          <div className="max-h-[40vh] space-y-1 overflow-y-auto rounded-md border p-2">
            {quiz.isLoading ? (
              <p className="p-4 text-center text-sm text-muted-foreground">{t("common.loading")}</p>
            ) : quiz.isError && !quiz.data ? (
              <LoadFailed onRetry={() => void quiz.refetch()} />
            ) : qs.length === 0 ? (
              <p className="p-4 text-center text-sm text-muted-foreground">{t("questionBank.quizNoQuestions")}</p>
            ) : (
              qs.map((q) => {
                const id = String(q.id);
                return (
                  <label key={id} className="flex cursor-pointer items-start gap-3 rounded-md p-2 hover:bg-muted/60">
                    <Checkbox
                      checked={picked.has(id)}
                      onCheckedChange={() => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; })}
                      className="mt-0.5"
                    />
                    <span className="text-sm">{String(q.question ?? q.question_text ?? "") || <em className="text-muted-foreground">{t("quiz.bank.noText")}</em>}</span>
                  </label>
                );
              })
            )}
          </div>
        )}
        <div className="space-y-1.5">
          <Label className="text-xs">{t("questionBank.tagImported")}</Label>
          <TagEditor tags={tags} onChange={setTags} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
          <Button onClick={submit} disabled={!quizId || picked.size === 0 || saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{picked.size ? t("questionBank.importN", { count: picked.size }) : t("questionBank.import")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Bank detail ────────────────────────────────────────────────────────────

function BankDetailPanel({
  bankId, courses, onEdit, onDeleted,
}: {
  bankId: string;
  courses: CourseLite[];
  onEdit: (b: BankSummary) => void;
  onDeleted: () => void;
}) {
  const qc = useQueryClient();
  const [tag, setTag] = useState(ALL);
  const [adding, setAdding] = useState<QuestionType | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { data: bank, isLoading, isError, refetch } = useQuery({
    queryKey: ["qbank", bankId],
    queryFn: () => apiJson<BankDetail>(`/api/question-banks/${bankId}`),
  });
  useEffect(() => setTag(ALL), [bankId]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["qbank", bankId] });
    qc.invalidateQueries({ queryKey: ["qbanks"] });
  };
  const patchLocal = (fn: (qs: BankQuestion[]) => BankQuestion[]) =>
    qc.setQueryData<BankDetail>(["qbank", bankId], (old) => (old ? { ...old, questions: fn(old.questions) } : old));

  // Up/down arrows: swap with the neighbouring *visible* question (so it also
  // works while a tag filter is on), update the cache at once, then save the
  // whole bank order. Rolls back if the save fails.
  const moving = useRef(false);
  const moveQuestion = async (qid: string, dir: "up" | "down") => {
    if (moving.current) return;
    const current = qc.getQueryData<BankDetail>(["qbank", bankId]);
    if (!current) return;
    const shown = current.questions.filter((q) => tag === ALL || q.tags.includes(tag));
    const vi = shown.findIndex((q) => q.id === qid);
    const neighbour = shown[dir === "up" ? vi - 1 : vi + 1];
    if (vi < 0 || !neighbour) return;
    const prev = current.questions;
    const next = prev.slice();
    const a = next.findIndex((q) => q.id === qid);
    const b = next.findIndex((q) => q.id === neighbour.id);
    [next[a], next[b]] = [next[b], next[a]];
    moving.current = true;
    patchLocal(() => next);
    try {
      await apiJson(`/api/question-banks/${bankId}/questions/order`, { method: "PUT", json: { questionIds: next.map((q) => q.id) } });
    } catch (e) {
      patchLocal(() => prev);
      toast.error((e as Error).message || t("questionBank.orderError"));
    } finally {
      moving.current = false;
    }
  };

  const visible = useMemo(() => (bank?.questions ?? []).filter((q) => tag === ALL || q.tags.includes(tag)), [bank, tag]);
  const allTags = useMemo(() => Array.from(new Set((bank?.questions ?? []).flatMap((q) => q.tags))).sort(), [bank]);

  const addQuestion = async (type: QuestionType) => {
    setAdding(type);
    try {
      const p = questionToApiPayload(makeQuestion(type));
      const saved = await apiJson<BankQuestion>(`/api/question-banks/${bankId}/questions`, {
        method: "POST",
        json: { type: p.type, question: p.question, options: p.options, correctAnswer: p.correct_answer, points: p.points, tags: tag === ALL ? [] : [tag] },
      });
      patchLocal((qs) => [...qs, saved]);
      qc.invalidateQueries({ queryKey: ["qbanks"] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setAdding(null);
    }
  };

  const deleteBank = async () => {
    try {
      await apiJson(`/api/question-banks/${bankId}`, { method: "DELETE" });
      toast.success(t("questionBank.deleted"));
      qc.invalidateQueries({ queryKey: ["qbanks"] });
      onDeleted();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  if (isError && !bank) return <LoadFailed onRetry={() => void refetch()} />;
  if (isLoading || !bank) return <LoadingRows rows={4} />;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="truncate text-xl font-bold">{bank.name}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <Badge variant="outline">{bank.courseTitle ?? t("questionBank.sharedWithSchool")}</Badge>
            <span>{t("questionBank.questions", { count: bank.questions.length })}</span>
          </div>
          {bank.description && <p className="mt-2 text-sm text-muted-foreground">{bank.description}</p>}
        </div>
        {bank.canEdit && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}><Download className="mr-1.5 h-3.5 w-3.5" /> {t("questionBank.importFromQuiz")}</Button>
            <Button variant="ghost" size="sm" onClick={() => onEdit(bank)}><Pencil className="mr-1.5 h-3.5 w-3.5" /> {t("common.edit")}</Button>
            <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => setConfirmDelete(true)}><Trash2 className="mr-1.5 h-3.5 w-3.5" /> {t("common.delete")}</Button>
          </div>
        )}
      </div>

      {bank.canEdit && (
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-sm">{t("questionBank.addQuestion")}</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {QUESTION_TYPES.map((type) => (
              <Button key={type} variant="outline" size="sm" className="h-8 text-xs" disabled={!!adding} onClick={() => addQuestion(type)}>
                {adding === type ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Plus className="mr-1 h-3 w-3" />}{questionTypeLabel(type)}
              </Button>
            ))}
          </CardContent>
        </Card>
      )}

      {allTags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("questionBank.filterByTag")}>
          <span className="mr-1 text-xs text-muted-foreground">{t("questionBank.filter")}</span>
          {[ALL, ...allTags].map((tg) => (
            <button aria-pressed={tag === tg}
              key={tg}
              type="button"
              onClick={() => setTag(tg)}
              className={`rounded-full border px-2.5 py-0.5 text-xs ${tag === tg ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted"}`}
            >
              {tg === ALL ? t("common.all") : tg}
            </button>
          ))}
        </div>
      )}

      {visible.length === 0 ? (
        <EmptyState
          icon={Library}
          compact
          title={bank.questions.length === 0 ? t("questionBank.emptyBank") : t("questionBank.emptyTag")}
          description={bank.canEdit && bank.questions.length === 0 ? t("questionBank.emptyBankHint") : undefined}
        />
      ) : (
        <div className="space-y-3">
          {visible.map((q, i) => (
            <BankQuestionItem
              key={q.id}
              bankId={bankId}
              q={q}
              index={i}
              total={visible.length}
              canEdit={bank.canEdit}
              onSaved={(saved) => patchLocal((qs) => qs.map((x) => (x.id === saved.id ? saved : x)))}
              onMove={(dir) => moveQuestion(q.id, dir)}
              onDeleted={() => { patchLocal((qs) => qs.filter((x) => x.id !== q.id)); qc.invalidateQueries({ queryKey: ["qbanks"] }); }}
            />
          ))}
        </div>
      )}

      <ImportQuizDialog open={importOpen} onOpenChange={setImportOpen} bank={bank} courses={courses} onImported={refresh} />
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("course.modules.confirmDeleteModule", { title: bank.name })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("questionBank.deleteBody", { count: bank.questions.length })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={deleteBank} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">{t("common.delete")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ─── Page ───────────────────────────────────────────────────────────────────

export default function QuestionBanksPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin" || user?.role === "super_admin";
  const [filter, setFilter] = useState(ALL);
  const [selected, setSelected] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<BankSummary | null>(null);
  const qc = useQueryClient();

  const courses = useQuery({
    queryKey: ["qb-courses", isAdmin],
    queryFn: async () => {
      const data = await apiJson<CourseLite[] | { courses: CourseLite[] }>(isAdmin ? "/api/courses" : "/api/courses/my");
      return Array.isArray(data) ? data : data.courses ?? [];
    },
  });
  const banks = useQuery({ queryKey: ["qbanks", "all"], queryFn: () => apiJson<BankSummary[]>("/api/question-banks") });

  const list = (banks.data ?? []).filter((b) =>
    filter === ALL ? true : filter === SHARED ? !b.courseId : b.courseId === filter,
  );
  useEffect(() => {
    if (!selected && list.length > 0 && typeof window !== "undefined" && window.innerWidth >= 1024) setSelected(list[0].id);
  }, [list, selected]);

  return (
    <RoleLayout>
      <PageHeader
        icon={Library}
        title={t("quiz.bank.questionBanks")}
        description={t("questionBank.pageDescription")}
        actions={<Button onClick={() => { setEditing(null); setFormOpen(true); }}><Plus className="mr-1.5 h-4 w-4" /> {t("questionBank.newBank")}</Button>}
      />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[300px_minmax(0,1fr)]">
        <div className={`space-y-3 ${selected ? "hidden lg:block" : ""}`}>
          <Select value={filter} onValueChange={setFilter}>
            <SelectTrigger aria-label={t("questionBank.filterBanks")}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t("questionBank.allBanks")}</SelectItem>
              <SelectItem value={SHARED}>{t("questionBank.sharedWithSchool")}</SelectItem>
              {(courses.data ?? []).map((c) => <SelectItem key={c.id} value={c.id}>{c.title}</SelectItem>)}
            </SelectContent>
          </Select>
          {banks.isLoading ? (
            <LoadingRows rows={3} />
          ) : banks.error && !banks.data ? (
            <LoadFailed onRetry={() => void banks.refetch()} />
          ) : list.length === 0 ? (
            <EmptyState icon={Library} compact title={t("questionBank.noBanks")} description={t("questionBank.noBanksHint")} />
          ) : (
            <div className="space-y-1.5">
              {list.map((b) => (
                <button aria-pressed={selected === b.id}
                  key={b.id}
                  type="button"
                  onClick={() => setSelected(b.id)}
                  className={`w-full rounded-lg border px-3 py-2.5 text-left transition-all ${selected === b.id ? "border-primary bg-primary/5" : "border-border hover:border-primary/40 hover:bg-muted/40"}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium">{b.name}</span>
                    <Badge variant="secondary" className="shrink-0 text-xs">{b.questionCount}</Badge>
                  </div>
                  <div className="mt-0.5 truncate text-xs text-muted-foreground">{b.courseTitle ?? t("questionBank.sharedWithSchool")}</div>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className={`min-w-0 ${selected ? "" : "hidden lg:block"}`}>
          {selected ? (
            <>
              <Button variant="ghost" size="sm" className="-ml-2 mb-2 lg:hidden" onClick={() => setSelected(null)}>← {t("questionBank.allBanks")}</Button>
              <BankDetailPanel
                bankId={selected}
                courses={courses.data ?? []}
                onEdit={(b) => { setEditing(b); setFormOpen(true); }}
                onDeleted={() => setSelected(null)}
              />
            </>
          ) : (
            <div className="flex h-64 flex-col items-center justify-center rounded-xl border border-dashed text-muted-foreground">
              <Library className="mb-3 h-10 w-10 opacity-30" />
              <p className="text-sm">{t("questionBank.selectBank")}</p>
            </div>
          )}
        </div>
      </div>
      <BankFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        courses={courses.data ?? []}
        initial={editing}
        onSaved={(b) => {
          qc.invalidateQueries({ queryKey: ["qbanks"] });
          qc.invalidateQueries({ queryKey: ["qbank", b.id] });
          setSelected(b.id);
        }}
      />
    </RoleLayout>
  );
}
