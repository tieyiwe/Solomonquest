import { AnswerHidden } from "@/components/quiz/HiddenAnswers";
import { LoadFailed } from "@/components/common/States";
import { okJson } from "@/lib/okJson";
import { useState, useEffect, useRef } from "react";
import { useMyFeatures } from "@/lib/roleFeatures";
import { Link, useSearch } from "wouter";
import { TeacherLayout } from "@/components/layout/TeacherLayout";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { DeleteWorkDialog } from "@/components/deletion/DeleteWorkDialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  Plus,
  Trash2,
  Eye,
  CheckCircle2,
  Circle,
  ClipboardList,
  BarChart2,
  Settings,
  Loader2,
  X,
  Check,
  GripVertical,
  BookOpen,
} from "lucide-react";
import { toast } from "sonner";
import { QuizBankTools } from "@/components/quiz/QuizBankTools";
import { HelpLink } from "@/help/components/HelpLink";
import { useQueryClient } from "@tanstack/react-query";
import { refreshGraded, refusedBecause } from "@/lib/gradesChanged";
import { t } from "@/i18n";
import {
  ScheduleFields,
  ScheduleLine,
  ScheduledBadge,
  checkSchedule,
  isoToLocalInput,
  localInputToIso,
  scheduleApiError,
} from "@/components/assignments/Schedule";

async function apiFetch(url: string, options: RequestInit = {}) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token ?? "";
  return fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
      ...(options.headers ?? {}),
    },
  });
}

// ---- types ----

export type QuestionType = "multiple_choice" | "true_false" | "short_answer" | "essay" | "fill_blank";

export interface QuizOption {
  id: string;
  text: string;
  isCorrect: boolean;
}

export interface Question {
  id: string;
  type: QuestionType;
  text: string;
  points: number;
  options: QuizOption[];
  correctAnswer?: string;
  /** Its answer was left out: read only, or saving it would wipe the answer. */
  answerHidden?: boolean;
}

interface Quiz {
  id: string;
  title: string;
  description?: string;
  course_id: string;
  time_limit_minutes?: number | null;
  attempt_limit?: number | null;
  release_scores_immediately: boolean;
  is_published: boolean;
  created_at?: string;
  /** Start date; null = open as soon as it is published. */
  available_from?: string | null;
  due_date?: string | null;
}

interface Course {
  id: string;
  title: string;
}

interface Analytics {
  average_score: number | null;
  waiting_for_marks?: number;
  attempt_count: number;
}

export const QUESTION_TYPES: QuestionType[] = ["multiple_choice", "true_false", "short_answer", "essay", "fill_blank"];

/** "Multiple Choice", "True / False"… in the current language. */
export function questionTypeLabel(type: QuestionType | string): string {
  return (QUESTION_TYPES as string[]).includes(type) ? t(`quiz.builder.types.${type}`) : type;
}

/** True/False options are stored as the literal "True"/"False" (graded on that text); show them translated. */
function trueFalseLabel(text: string): string {
  return text === "True" ? t("quiz.builder.true") : text === "False" ? t("quiz.builder.false") : text;
}

function makeId() {
  return Math.random().toString(36).slice(2, 9);
}

// Map a stored quiz_questions row ({ question, type, options:
// [{ id, text, is_correct }], correct_answer }) into the editor's model.
// The builder used to drop rows straight into state, so reopening a quiz
// showed every question blank with no correct answer marked — and saving
// one then PUT an empty question text over the real one.
export function fromApiQuestion(raw: Record<string, any>): Question {
  const type: QuestionType = (raw.type ?? raw.question_type ?? "short_answer") as QuestionType;
  const correct = raw.correct_answer != null ? String(raw.correct_answer) : undefined;
  const options: QuizOption[] = Array.isArray(raw.options)
    ? raw.options.map((o: any, i: number) => {
        const opt = o && typeof o === "object" ? o : { id: String(o), text: String(o) };
        const id = String(opt.id ?? i);
        const text = String(opt.text ?? "");
        const isCorrect =
          opt.is_correct === true ||
          opt.isCorrect === true ||
          (type === "multiple_choice" && correct === id) ||
          (type === "true_false" && correct === text);
        return { id, text, isCorrect };
      })
    : [];
  return {
    id: String(raw.id),
    type,
    text: raw.question ?? raw.question_text ?? "",
    points: Number(raw.points ?? 1),
    options,
    correctAnswer: type === "multiple_choice" || type === "true_false" ? undefined : correct,
    ...(raw.answer_hidden || raw.answerHidden ? { answerHidden: true } : {}),
  };
}

export function makeQuestion(type: QuestionType): Question {
  const base: Question = { id: makeId(), type, text: "", points: 1, options: [] };
  if (type === "multiple_choice") {
    base.options = [
      { id: makeId(), text: "", isCorrect: false },
      { id: makeId(), text: "", isCorrect: false },
      { id: makeId(), text: "", isCorrect: false },
      { id: makeId(), text: "", isCorrect: false },
    ];
  }
  if (type === "true_false") {
    base.options = [
      { id: makeId(), text: "True", isCorrect: false },
      { id: makeId(), text: "False", isCorrect: false },
    ];
  }
  return base;
}

// Editor model -> stored quiz_questions shape. See the comment on
// toApiPayload in QuizDetail; also used by the question-bank editor.
export function questionToApiPayload(q: Question) {
  const options = q.options.map((o) => ({ id: o.id, text: o.text, is_correct: o.isCorrect }));
  let correctAnswer: string | null = null;
  if (q.type === "multiple_choice") {
    correctAnswer = q.options.find((o) => o.isCorrect)?.id ?? null;
  } else if (q.type === "true_false") {
    correctAnswer = q.options.find((o) => o.isCorrect)?.text ?? null;
  } else {
    correctAnswer = q.correctAnswer ?? null;
  }
  return {
    type: q.type,
    question: q.text,
    options: q.options.length > 0 ? options : null,
    correct_answer: correctAnswer,
    points: q.points,
  };
}

// ---- QuestionCard ----

/** The points box. Emptied while a new number is typed, nothing is saved (every key is, and "" counted as 0 points). */
function PointsInput({ id, points, onPoints }: { id: string; points: number; onPoints: (n: number) => void }) {
  const [text, setText] = useState(String(points));
  return (
    <Input id={id}
      type="number"
      min={0}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        if (e.target.value.trim() !== "") onPoints(Number(e.target.value));
      }}
      onBlur={() => setText(String(points))}
      className="text-center"
    />
  );
}

export function QuestionCard({
  question,
  index,
  total,
  onUpdate,
  onDelete,
  onMove,
}: {
  question: Question;
  index: number;
  total: number;
  onUpdate: (q: Question) => void;
  onDelete: () => void;
  onMove: (dir: "up" | "down") => void;
}) {
  const [expanded, setExpanded] = useState(true);

  if (question.answerHidden) {
    return (
      <Card data-testid="question-read-only">
        <CardContent className="space-y-2 pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-muted-foreground">Q{index + 1}</span>
            <Badge variant="outline" className="text-xs">{questionTypeLabel(question.type)}</Badge>
            <Badge variant="outline" className="text-xs">{t("quiz.pts", { count: question.points })}</Badge>
          </div>
          <p className="text-sm break-words">{question.text}</p>
          {question.options.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5 text-sm">
              {question.options.map((o) => <li key={o.id} className="break-words">{question.type === "true_false" ? trueFalseLabel(o.text) : o.text}</li>)}
            </ul>
          )}
          <AnswerHidden />
        </CardContent>
      </Card>
    );
  }

  const setCorrectOption = (optionId: string) => {
    onUpdate({
      ...question,
      options: question.options.map((o) => ({ ...o, isCorrect: o.id === optionId })),
    });
  };

  const updateOptionText = (optionId: string, text: string) => {
    onUpdate({
      ...question,
      options: question.options.map((o) => (o.id === optionId ? { ...o, text } : o)),
    });
  };

  return (
    <Card className={`border-l-4 ${expanded ? "border-l-primary" : "border-l-border"}`}>
      <CardHeader className="pb-3">
        <div className="flex items-center gap-2">
          <GripVertical className="h-4 w-4 text-muted-foreground shrink-0" />
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="text-sm font-semibold text-muted-foreground shrink-0">Q{index + 1}</span>
            <Badge variant="outline" className="text-xs shrink-0">
              {questionTypeLabel(question.type)}
            </Badge>
            {question.text && (
              <span className="text-sm text-foreground truncate">{question.text}</span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0 ml-auto">
            <Button aria-label={t("course.modules.moveUp")}
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={() => onMove("up")}
              disabled={index === 0}
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </Button>
            <Button aria-label={t("course.modules.moveDown")}
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={() => onMove("down")}
              disabled={index === total - 1}
            >
              <ArrowDown className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={() => setExpanded(!expanded)}
              aria-label={expanded ? t("quiz.builder.collapse") : t("quiz.builder.expand")}
            >
              {expanded ? <ArrowUp className="h-3.5 w-3.5" /> : <ArrowDown className="h-3.5 w-3.5" />}
            </Button>
            <Button aria-label={t("common.delete")}
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-destructive hover:text-destructive hover:bg-destructive/10"
              onClick={onDelete}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </CardHeader>

      {expanded && (
        <CardContent className="space-y-4 pt-0">
          <div className="flex gap-4">
            <div className="flex-1 space-y-1.5">
              <Label htmlFor={`question-text-${question.id}`} className="text-xs">{t("quiz.builder.questionText")}</Label>
              <Textarea id={`question-text-${question.id}`}
                value={question.text}
                onChange={(e) => onUpdate({ ...question, text: e.target.value })}
                placeholder={t("quiz.builder.questionPlaceholder")}
                rows={2}
                className="resize-none"
              />
            </div>
            <div className="w-24 space-y-1.5 shrink-0">
              <Label htmlFor={`question-points-${question.id}`} className="text-xs">{t("assignment.form.points")}</Label>
              <PointsInput id={`question-points-${question.id}`} points={question.points} onPoints={(points) => onUpdate({ ...question, points })} />
            </div>
          </div>

          {question.type === "multiple_choice" && (
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">
                {t("quiz.builder.answerOptions")}
              </Label>
              {question.options.map((option, i) => (
                <div key={option.id} className="flex items-center gap-2">
                  <button type="button" onClick={() => setCorrectOption(option.id)} className="shrink-0" aria-label={t("quiz.builder.markCorrect")} aria-pressed={option.isCorrect}>
                    {option.isCorrect ? (
                      <CheckCircle2 className="h-5 w-5 text-success" />
                    ) : (
                      <Circle className="h-5 w-5 text-muted-foreground hover:text-foreground transition-colors" />
                    )}
                  </button>
                  <Input
                    value={option.text}
                    onChange={(e) => updateOptionText(option.id, e.target.value)}
                    placeholder={t("quiz.builder.optionN", { letter: String.fromCharCode(65 + i) })}
                    className="h-8 text-sm"
                  />
                </div>
              ))}
              {question.options.filter((o) => o.isCorrect).length === 0 && (
                <p className="text-xs text-warning">{t("quiz.builder.markCorrectWarning")}</p>
              )}
            </div>
          )}

          {question.type === "true_false" && (
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">{t("quiz.builder.correctAnswer")}</Label>
              <div className="flex gap-3">
                {question.options.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setCorrectOption(option.id)}
                    className={`flex items-center gap-2 px-4 py-2 rounded-lg border text-sm font-medium transition-all ${
                      option.isCorrect
                        ? "border-success bg-success/10 text-success  "
                        : "border-border text-muted-foreground hover:border-foreground/50"
                    }`}
                  >
                    {option.isCorrect ? (
                      <CheckCircle2 className="h-4 w-4" />
                    ) : (
                      <Circle className="h-4 w-4" />
                    )}
                    {trueFalseLabel(option.text)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {(question.type === "short_answer" || question.type === "essay") && (
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">
                {question.type === "short_answer"
                  ? t("quiz.builder.expectedAnswer")
                  : t("quiz.builder.gradingNotes")}
              </Label>
              <Textarea aria-label={question.type === "short_answer"
                  ? t("quiz.builder.expectedAnswer")
                  : t("quiz.builder.gradingNotes")}
                value={question.correctAnswer || ""}
                onChange={(e) => onUpdate({ ...question, correctAnswer: e.target.value })}
                placeholder={
                  question.type === "short_answer"
                    ? t("quiz.builder.expectedPlaceholder")
                    : t("quiz.builder.rubricPlaceholder")
                }
                rows={question.type === "essay" ? 3 : 2}
                className="resize-none text-sm"
              />
              {question.type === "essay" && (
                <p className="text-xs text-muted-foreground">{t("quiz.builder.essayManual")}</p>
              )}
            </div>
          )}

          {question.type === "fill_blank" && (
            <div className="space-y-1.5">
              <Label htmlFor={`question-answer-${question.id}`} className="text-xs text-muted-foreground">{t("quiz.builder.correctAnswers")}</Label>
              <Input id={`question-answer-${question.id}`}
                value={question.correctAnswer || ""}
                onChange={(e) => onUpdate({ ...question, correctAnswer: e.target.value })}
                placeholder={t("quiz.builder.correctAnswersPlaceholder")}
              />
              <p className="text-xs text-muted-foreground">
                {t("quiz.builder.blankHint")}
              </p>
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}

// ---- Create Quiz Form ----

interface CreateQuizFormProps {
  courses: Course[];
  /** The course picked in the list on the left: the form starts on it. */
  defaultCourseId?: string;
  onCreated: (quiz: Quiz) => void;
  onCancel: () => void;
}

function CreateQuizForm({ courses, defaultCourseId, onCreated, onCancel }: CreateQuizFormProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [courseId, setCourseId] = useState(defaultCourseId ?? "");
  const [timeLimitMinutes, setTimeLimitMinutes] = useState<string>("");
  const [attemptLimit, setAttemptLimit] = useState<string>("1");
  const [releaseScoresImmediately, setReleaseScoresImmediately] = useState(true);
  const [startsAt, setStartsAt] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [saving, setSaving] = useState(false);
  /** The quizzes there were before the first press, and whether an answer got lost since. */
  const before = useRef<{ courseId: string; ids: Set<string> } | null>(null);
  const lost = useRef(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) { toast.error(t("quiz.builder.errTitle")); return; }
    if (!courseId) { toast.error(t("teacher.reminders.errCourse")); return; }
    const schedule = checkSchedule(startsAt, dueAt, { creating: true });
    if (schedule.error) { toast.error(schedule.error); return; }

    setSaving(true);
    /** This quiz, when the server made it but its answer was lost: made once, not again by the next press. */
    const quizzesNow = async (): Promise<Quiz[] | null> => {
      const res = await apiFetch(`/api/quizzes?course_id=${courseId}`).catch(() => null);
      if (!res?.ok) return null;
      const list = await res.json().catch(() => null);
      return Array.isArray(list) ? list : list?.quizzes ?? null;
    };
    const madeAlready = async () => {
      const was = before.current;
      const mine = was?.courseId === courseId ? (await quizzesNow())?.find((q) => q.title === title.trim() && !was.ids.has(q.id)) : undefined;
      if (!mine) return false;
      toast.success(t("quiz.builder.created"));
      onCreated(mine);
      return true;
    };
    try {
      if (lost.current && (await madeAlready())) return;
      if (before.current?.courseId !== courseId) {
        const list = await quizzesNow();
        before.current = list && { courseId, ids: new Set(list.map((q) => q.id)) };
      }
      const payload = {
        title: title.trim(),
        description: description.trim() || undefined,
        course_id: courseId,
        time_limit_minutes: timeLimitMinutes ? Number(timeLimitMinutes) : null,
        attempt_limit: attemptLimit ? Number(attemptLimit) : null,
        release_scores_immediately: releaseScoresImmediately,
        // Local inputs -> absolute times; empty start = open once published.
        available_from: localInputToIso(startsAt),
        due_date: localInputToIso(dueAt),
      };
      const res = await apiFetch("/api/quizzes", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        // Not created: say so. Any other failure used to fall through to
        // "Quiz created" with a made-up quiz that no question could be saved to.
        const body = await res.json().catch(() => ({}));
        toast.error(scheduleApiError(body) ?? body.error ?? t("quiz.builder.createError"));
        return;
      }
      const data = await res.json();
      const quiz: Quiz = data?.quiz ?? data;
      toast.success(t("quiz.builder.created"));
      onCreated(quiz);
    } catch {
      lost.current = true;
      if (await madeAlready()) return;
      toast.error(t("quiz.builder.createError"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("quiz.builder.createNew")}</CardTitle>
        <CardDescription>{t("quiz.builder.createNewHint")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="quiz-title">{t("course.modules.title")}</Label>
            <Input
              id="quiz-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("quiz.builder.titlePlaceholder")}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="quiz-description">{t("assignment.form.description")}</Label>
            <Textarea
              id="quiz-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("quiz.builder.descriptionPlaceholder")}
              rows={2}
              className="resize-none"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="teacherquizbuilder-course">{t("teacher.attendance.course")}</Label>
            <Select value={courseId} onValueChange={setCourseId}>
              <SelectTrigger id="teacherquizbuilder-course">
                <SelectValue placeholder={t("teacher.attendance.selectCoursePlaceholder")} />
              </SelectTrigger>
              <SelectContent>
                {courses.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="time-limit">{t("quiz.builder.timeLimit")}</Label>
              <Input
                id="time-limit"
                type="number"
                min={1}
                value={timeLimitMinutes}
                onChange={(e) => setTimeLimitMinutes(e.target.value)}
                placeholder={t("quiz.builder.noLimit")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="attempt-limit">{t("quiz.builder.attemptLimit")}</Label>
              <Input
                id="attempt-limit"
                type="number"
                min={1}
                value={attemptLimit}
                onChange={(e) => setAttemptLimit(e.target.value)}
                placeholder={t("quiz.builder.unlimited")}
                aria-describedby="quiz-answers-hint"
              />
            </div>
          </div>
          <p id="quiz-answers-hint" className="text-xs text-muted-foreground" data-testid="quiz-answers-hint">
            {attemptLimit ? t("quiz.builder.answersAfterLast") : t("quiz.builder.answersNever")}
          </p>
          <ScheduleFields
            idPrefix="quiz"
            start={startsAt}
            due={dueAt}
            onStartChange={setStartsAt}
            onDueChange={setDueAt}
            creating
          />
          <div className="flex items-center justify-between py-2">
            <div>
              <div className="text-sm font-medium">{t("quiz.builder.releaseScores")}</div>
              <div className="text-xs text-muted-foreground">
                {t("quiz.builder.releaseScoresHint")}
              </div>
            </div>
            <Switch
              checked={releaseScoresImmediately}
              onCheckedChange={setReleaseScoresImmediately}
              aria-label={t("quiz.builder.releaseScores")}
            />
          </div>
          <div className="flex gap-2 pt-2">
            <Button type="submit" disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {t("course.detail.createQuiz")}
            </Button>
            <Button type="button" variant="outline" onClick={onCancel}>
              {t("common.cancel")}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

// ---- Analytics Panel ----

function AnalyticsPanel({ quizId }: { quizId: string }) {
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setLoading(true);
    apiFetch(`/api/quizzes/${quizId}/analytics`)
      .then(okJson)
      .then((data) => { setAnalytics(data); setFailed(false); })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [quizId, attempt]);

  if (loading) {
    return (
      <div className="space-y-3 p-4">
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-6 w-40" />
      </div>
    );
  }

  if (failed) return <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />;

  if (!analytics) {
    return (
      <div className="text-center py-12 text-muted-foreground text-sm">
        {t("quiz.builder.noAnalytics")}
      </div>
    );
  }

  return (
    <div className="space-y-4 p-1">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Card>
          <CardContent className="pt-6">
            <div className="text-3xl font-bold text-primary">
              {analytics.average_score != null
                ? `${Math.round(analytics.average_score)}%`
                : "—"}
            </div>
            <div className="text-sm text-muted-foreground mt-1">{t("quiz.builder.averageScore")}</div>
            {!!analytics.waiting_for_marks && (
              <p className="mt-1 text-xs text-muted-foreground" data-testid="analytics-waiting">{t("quiz.builder.averageWaiting", { count: analytics.waiting_for_marks })}</p>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-3xl font-bold text-primary">{analytics.attempt_count}</div>
            <div className="text-sm text-muted-foreground mt-1">{t("quiz.builder.totalAttempts")}</div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ---- Attempts & grading panel ----

interface AttemptAnswer {
  question_id: string;
  question: string;
  type: string;
  submitted_answer: string | null;
  submitted_text?: string | null;
  score: number | null;
  max_score: number | null;
  is_correct: boolean | null;
  manual?: boolean;
  answer_hidden?: boolean;
}

interface TeacherAttempt {
  id: string;
  student_id: string;
  student_name: string | null;
  status: "in_progress" | "submitted" | "graded";
  earned_points: number | null;
  total_points: number | null;
  submitted_at: string | null;
  needs_manual_grading: boolean;
  answers_detail: AttemptAnswer[];
}

/** What the boxes of an attempt say: the marks given by hand so far. */
const marksOf = (a: TeacherAttempt): Record<string, string> =>
  Object.fromEntries(a.answers_detail.filter((d) => d.manual).map((d) => [d.question_id, d.score != null ? String(d.score) : ""]));

/** Lists students' attempts, lets the teacher mark essay / short answers,
 *  and releases held-back scores. None of this had a screen before: essay
 *  answers could never be marked and held scores could never be released. */
function AttemptsPanel({ quiz, onReleased }: { quiz: Quiz; onReleased: () => void }) {
  const { quizzes_grade: mayGrade, quizzes_manage: mayManage } = useMyFeatures();
  const [attempts, setAttempts] = useState<TeacherAttempt[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [marks, setMarks] = useState<Record<string, string>>({});
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [releasing, setReleasing] = useState(false);

  const shown = useRef<TeacherAttempt | null>(null);
  const load = () =>
    apiFetch(`/api/quizzes/${quiz.id}/attempts`)
      .then(okJson)
      .then((data) => {
        // An answer that isn't shown can't be marked either.
        const rows: TeacherAttempt[] = (Array.isArray(data) ? (data as TeacherAttempt[]) : [])
          .map((a) => ({ ...a, answers_detail: a.answers_detail.map((d) => (d.answer_hidden ? { ...d, manual: false } : d)) }));
        setFailed(false);
        setAttempts(rows);
        // A box nobody typed in shows the mark as it is now: a colleague's newer
        // one was put back to the old one with the next save, or blocked it.
        const was = shown.current;
        const now = rows.find((a) => a.id === was?.id);
        if (was && now) setMarks((m) => {
          const before = marksOf(was);
          return Object.fromEntries(Object.entries(marksOf(now)).map(([q, mark]) => [q, (m[q] ?? "") === (before[q] ?? "") ? mark : m[q]!]));
        });
      })
      .catch(() => setFailed(true));

  useEffect(() => {
    setAttempts(null);
    void load();
  }, [quiz.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = attempts?.find((a) => a.id === openId) ?? null;
  shown.current = open;

  const openAttempt = (a: TeacherAttempt) => {
    setOpenId(a.id === openId ? null : a.id);
    setMarks(marksOf(a));
  };

  const saveMarks = async () => {
    if (!open) return;
    const scores: Record<string, number> = {};
    // Only what was changed here, with the mark it replaces: a colleague may be marking the same answers.
    const seen: Record<string, number | null> = {};
    for (const d of open.answers_detail.filter((x) => x.manual)) {
      const raw = marks[d.question_id];
      const was = d.score ?? null;
      if ((raw ?? "") === "" && was === null) continue;
      // Emptying a box that had a mark: not a 0, and not "saved" either.
      const n = (raw ?? "") === "" ? NaN : Number(raw);
      if (!Number.isFinite(n) || n < 0 || (d.max_score != null && n > d.max_score)) {
        toast.error(t("teacher.gradebook.gradeRange", { max: d.max_score ?? "∞" }));
        return;
      }
      if (n === was) continue;
      scores[d.question_id] = n;
      seen[d.question_id] = was;
    }
    setSaving(true);
    try {
      const res = await apiFetch(`/api/quizzes/${quiz.id}/attempts/${open.id}/grade`, {
        method: "PATCH",
        body: JSON.stringify({ scores, seen }),
      });
      if (res.status === 409 && (await res.clone().json().catch(() => null))?.code === "marked_meanwhile") {
        toast.error(t("quiz.attempts.markedMeanwhile"));
        await load();
        return;
      }
      if (!res.ok) throw Object.assign(new Error(), { status: res.status, data: await res.json().catch(() => null) });
      toast.success(t("quiz.attempts.marksSaved"));
      refreshGraded(queryClient);
      await load();
    } catch (err) {
      toast.error(refusedBecause(err) ?? t("quiz.attempts.marksError"));
    } finally {
      setSaving(false);
    }
  };

  const release = async () => {
    setReleasing(true);
    try {
      const res = await apiFetch(`/api/quizzes/${quiz.id}`, {
        method: "PUT",
        body: JSON.stringify({ release_scores_immediately: true }),
      });
      if (!res.ok) throw new Error();
      toast.success(t("quiz.attempts.released"));
      onReleased();
    } catch {
      toast.error(t("quiz.attempts.releaseError"));
    } finally {
      setReleasing(false);
    }
  };

  if (failed) return <LoadFailed onRetry={() => { setFailed(false); setAttempts(null); void load(); }} />;
  if (attempts === null) {
    return (
      <div className="space-y-2 p-1">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }

  const finished = attempts.filter((a) => a.status !== "in_progress");
  const toMark = finished.filter((a) => a.needs_manual_grading).length;

  return (
    <div className="space-y-4" data-testid="quiz-attempts-panel">
      {!quiz.release_scores_immediately && mayManage && (
        <Card className="border-warning/40 bg-warning/5">
          <CardContent className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-sm">{t("quiz.attempts.heldBack")}</p>
            <Button size="sm" onClick={release} disabled={releasing} className="shrink-0" data-testid="quiz-release-scores">
              {releasing && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {t("quiz.attempts.release")}
            </Button>
          </CardContent>
        </Card>
      )}
      <p className="text-sm text-muted-foreground">
        {t("quiz.attempts.summary", { count: finished.length })}
        {toMark > 0 ? ` · ${t("quiz.attempts.toMark", { count: toMark })}` : ""}
      </p>
      {finished.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground text-sm border border-dashed rounded-lg">{t("quiz.attempts.none")}</div>
      ) : (
        <div className="space-y-2">
          {finished.map((a) => (
            <Card key={a.id} className={a.id === openId ? "border-primary" : undefined}>
              <CardContent className="py-3 space-y-3">
                <button
                  type="button"
                  onClick={() => openAttempt(a)}
                  className="w-full flex flex-wrap items-center justify-between gap-2 text-left min-h-10"
                  aria-expanded={a.id === openId}
                >
                  <span className="font-medium text-sm">{a.student_name ?? t("common.roles.student")}</span>
                  <span className="flex items-center gap-2">
                    {a.needs_manual_grading ? (
                      <Badge variant="secondary">{t("quiz.attempts.needsMarking")}</Badge>
                    ) : (
                      <Badge variant="outline">{t("teacher.gradebook.graded")}</Badge>
                    )}
                    <span className="text-sm font-semibold tabular-nums">
                      {a.earned_points ?? 0} / {a.total_points ?? 0}
                    </span>
                  </span>
                </button>
                {a.id === openId && (
                  <div className="space-y-3 border-t pt-3">
                    {a.answers_detail.map((d, i) => (
                      <div key={d.question_id} className="space-y-1">
                        <p className="text-sm font-medium">
                          {i + 1}. {d.question}
                        </p>
                        {d.answer_hidden ? <AnswerHidden /> : <p className="text-sm whitespace-pre-wrap break-words rounded-md bg-muted/40 px-3 py-2">
                          {(() => {
                            const text = d.submitted_text ?? d.submitted_answer;
                            if (!text) return <span className="text-muted-foreground">{t("student.quiz.noAnswer")}</span>;
                            if (d.type === "true_false" && (text === "True" || text === "False")) return text === "True" ? t("student.quiz.true") : t("student.quiz.false");
                            return String(text);
                          })()}
                        </p>}
                        {d.answer_hidden ? null : d.manual ? (
                          <div className="flex items-center gap-2">
                            <Label htmlFor={`mark-${d.question_id}`} className="text-xs">{t("quiz.attempts.points")}</Label>
                            <Input
                              id={`mark-${d.question_id}`}
                              type="number"
                              min={0}
                              max={d.max_score ?? undefined}
                              className="w-20 h-8"
                              disabled={!mayGrade}
                              value={marks[d.question_id] ?? ""}
                              onChange={(e) => setMarks((m) => ({ ...m, [d.question_id]: e.target.value }))}
                            />
                            <span className="text-xs text-muted-foreground">/ {d.max_score ?? "?"}</span>
                          </div>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            {d.is_correct ? t("student.quiz.correct") : t("student.quiz.incorrect")} · {d.score ?? 0} / {d.max_score ?? "?"}
                          </p>
                        )}
                      </div>
                    ))}
                    {mayGrade && a.answers_detail.some((d) => d.manual) && (
                      <Button size="sm" onClick={saveMarks} disabled={saving} data-testid="quiz-save-marks">
                        {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                        {t("quiz.attempts.saveMarks")}
                      </Button>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- Quiz schedule (start / due) ----

function QuizScheduleCard({ quiz, onSaved }: { quiz: Quiz; onSaved: (quiz: Quiz) => void }) {
  const [start, setStart] = useState(isoToLocalInput(quiz.available_from));
  const [due, setDue] = useState(isoToLocalInput(quiz.due_date));
  const [saving, setSaving] = useState(false);
  const dirty = start !== isoToLocalInput(quiz.available_from) || due !== isoToLocalInput(quiz.due_date);

  const save = async () => {
    const schedule = checkSchedule(start, due, { creating: false });
    if (schedule.error) { toast.error(schedule.error); return; }
    setSaving(true);
    try {
      const res = await apiFetch(`/api/quizzes/${quiz.id}`, {
        method: "PUT",
        body: JSON.stringify({ available_from: localInputToIso(start), due_date: localInputToIso(due) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(scheduleApiError(body) ?? t("assignment.schedule.saveError"));
        return;
      }
      onSaved({ ...quiz, ...body });
      toast.success(t("assignment.schedule.saved"));
    } catch {
      toast.error(t("assignment.schedule.saveError"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card data-testid="quiz-schedule-card">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">{t("assignment.schedule.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <ScheduleFields idPrefix="quiz-edit" start={start} due={due} onStartChange={setStart} onDueChange={setDue} creating={false} />
        <Button size="sm" onClick={save} disabled={saving || !dirty} data-testid="quiz-schedule-save">
          {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
          {t("assignment.schedule.save")}
        </Button>
      </CardContent>
    </Card>
  );
}

// ---- Quiz Detail Panel ----

interface QuizDetailProps {
  quiz: Quiz;
  onPublished: (quiz: Quiz) => void;
  onDeleted: (quizId: string) => void;
}

function QuizDetail({ quiz, onPublished, onDeleted }: QuizDetailProps) {
  const features = useMyFeatures();
  // May they change quizzes, or only read them (Role Permissions)?
  const mayManage = features.quizzes_manage;
  const [questions, setQuestions] = useState<Question[]>([]);
  // They still have to take it as a student: no answers, and no changes to its questions.
  const [answersHidden, setAnswersHidden] = useState(false);
  const [loadingQuestions, setLoadingQuestions] = useState(true);
  const [activeTab, setActiveTab] = useState<"questions" | "attempts" | "analytics">("questions");
  const [publishing, setPublishing] = useState(false);
  const [addingType, setAddingType] = useState<QuestionType | null>(null);
  const [savingQuestion, setSavingQuestion] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setLoadingQuestions(true);
    setFailed(false);
    apiFetch(`/api/quizzes/${quiz.id}`)
      .then(okJson)
      .then((data) => {
        setAnswersHidden(data?.answers_hidden === true);
        setQuestions((Array.isArray(data) ? data : data?.questions ?? []).map(fromApiQuestion));
      })
      .catch(() => setFailed(true))
      .finally(() => setLoadingQuestions(false));
  }, [quiz.id, attempt]);

  const handlePublish = async () => {
    setPublishing(true);
    try {
      // What was just typed counts for the check the server makes.
      await Promise.all(sending.current.values());
      const res = await apiFetch(`/api/quizzes/${quiz.id}/publish`, { method: "POST" });
      if (!res.ok) {
        // Not published: say why (the page used to show it as published
        // after any failure).
        const body = await res.json().catch(() => ({}));
        const code = typeof body.code === "string" ? body.code : "";
        toast.error(
          ["no_questions", "blank_question", "missing_answer", "missing_options"].includes(code)
            ? t(`quiz.builder.publishErrors.${code}`)
            : t("course.detail.quizUpdateError")
        );
        return;
      }
      const updated = await res.json();
      onPublished({ ...quiz, is_published: true, ...updated });
      toast.success(t("quiz.builder.publishedSuccess"));
    } catch {
      toast.error(t("course.detail.quizUpdateError"));
    } finally {
      setPublishing(false);
    }
  };

  // The backend's quiz_questions table (and everything that reads it — quiz
  // taking, auto-grading) speaks a different shape than this component's
  // local Question state: `question` not `text`, `correct_answer` not
  // `correctAnswer`, options carry `is_correct` not `isCorrect`, and for
  // multiple_choice the graded "submitted answer" is the chosen option's id
  // while for true_false it's the literal string "True"/"False" (see
  // StudentQuizTake.tsx's MultipleChoiceInput/TrueFalseInput). Translate here
  // rather than changing the local shape everywhere it's used for editing.
  const toApiPayload = questionToApiPayload;

  const addQuestion = async (type: QuestionType) => {
    const q = makeQuestion(type);
    setSavingQuestion(true);
    try {
      const res = await apiFetch(`/api/quizzes/${quiz.id}/questions`, {
        method: "POST",
        body: JSON.stringify(toApiPayload(q)),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast.error(body.error ?? t("quiz.builder.addQuestionError"));
        return;
      }
      const saved = await res.json();
      // Keep the local (camelCase, isCorrect-based) shape for editing, but
      // adopt the server-assigned id so later PUT/DELETE calls target the
      // real row instead of the client-generated placeholder id.
      setQuestions((prev) => [...prev, { ...q, id: saved.id ?? q.id }]);
    } catch {
      toast.error(t("quiz.builder.addQuestionError"));
    } finally {
      setSavingQuestion(false);
      setAddingType(null);
    }
  };

  // One request at a time per question, always with the latest text: one was
  // sent for every key, all at once, and the one that arrived last (not the
  // last one typed) stayed.
  const unsaved = useRef(new Map<string, Question>());
  const sending = useRef(new Map<string, Promise<void>>());
  const sendQuestion = (id: string): Promise<void> => {
    const running = sending.current.get(id);
    if (running) return running;
    const run = (async () => {
      for (let q = unsaved.current.get(id); q; q = unsaved.current.get(id)) {
        unsaved.current.delete(id);
        try {
          const res = await apiFetch(`/api/quizzes/${quiz.id}/questions/${id}`, {
            method: "PUT",
            body: JSON.stringify(toApiPayload(q)),
          });
          if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            toast.error(body.error ?? t("quiz.builder.saveQuestionError"));
          }
        } catch {
          toast.error(t("quiz.builder.saveQuestionError"));
        }
      }
    })().finally(() => sending.current.delete(id));
    sending.current.set(id, run);
    return run;
  };
  const updateQuestion = (index: number, updated: Question) => {
    setQuestions((prev) => prev.map((q, i) => (i === index ? updated : q)));
    unsaved.current.set(updated.id, updated);
    void sendQuestion(updated.id);
  };

  const deleteQuestion = async (index: number) => {
    const q = questions[index];
    setQuestions((prev) => prev.filter((x) => x.id !== q.id));
    unsaved.current.delete(q.id);
    try {
      const res = await apiFetch(`/api/quizzes/${quiz.id}/questions/${q.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      // Still on the server: show it again (it used to vanish until a reload).
      setQuestions((prev) => (prev.some((x) => x.id === q.id) ? prev : [...prev.slice(0, index), q, ...prev.slice(index)]));
      toast.error(t("quiz.builder.deleteQuestionError"));
    }
  };

  // The arrows only reordered the screen: the order was never saved, so
  // students (and the teacher, after a reload) got the old order.
  const moveQuestion = async (index: number, direction: "up" | "down") => {
    const target = direction === "up" ? index - 1 : index + 1;
    if (target < 0 || target >= questions.length) return;
    const before = questions;
    const arr = [...questions];
    [arr[index], arr[target]] = [arr[target], arr[index]];
    setQuestions(arr);
    try {
      const res = await apiFetch(`/api/quizzes/${quiz.id}/questions/order`, {
        method: "PUT",
        body: JSON.stringify({ questionIds: arr.map((q) => q.id) }),
      });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      setQuestions(before);
      toast.error(t("quiz.builder.orderError"));
    }
  };

  const tabs = [
    { key: "questions" as const, label: t("quiz.builder.questions"), icon: ClipboardList },
    { key: "attempts" as const, label: t("quiz.attempts.tab"), icon: CheckCircle2 },
    { key: "analytics" as const, label: t("teacher.nav.analytics"), icon: BarChart2 },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div>
          <h2 className="text-xl font-bold break-words">{quiz.title}</h2>
          {quiz.description && (
            <p className="text-sm text-muted-foreground mt-0.5">{quiz.description}</p>
          )}
          <div className="flex items-center gap-2 mt-2">
            {quiz.is_published ? (
              <Badge variant="default" className="gap-1">
                <Check className="h-3 w-3" /> {t("course.modules.published")}
              </Badge>
            ) : (
              <Badge variant="secondary">{t("course.modules.draft")}</Badge>
            )}
            {quiz.time_limit_minutes && (
              <Badge variant="outline">{t("quiz.minutes", { count: quiz.time_limit_minutes })}</Badge>
            )}
            {quiz.attempt_limit && (
              <Badge variant="outline">{t("quiz.builder.attempts", { count: quiz.attempt_limit })}</Badge>
            )}
            <ScheduledBadge availableFrom={quiz.available_from} />
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            <ScheduleLine availableFrom={quiz.available_from} dueDate={quiz.due_date} />
          </div>
          <p className="mt-1 text-xs text-muted-foreground" data-testid="quiz-answers-hint">
            {quiz.attempt_limit ? t("quiz.builder.answersAfterLast") : t("quiz.builder.answersNever")}
          </p>
        </div>
        {mayManage && <div className="flex flex-wrap gap-2 sm:shrink-0 sm:justify-end">
          {!quiz.is_published && (
            <Button onClick={handlePublish} disabled={publishing}>
              {publishing && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {t("course.detail.publish")}
            </Button>
          )}
          <Button
            variant="outline"
            className="text-destructive hover:text-destructive hover:bg-destructive/10"
            onClick={() => setConfirmDelete(true)}
            data-testid="quiz-delete"
          >
            <Trash2 className="h-4 w-4 mr-2" />
            {t("quiz.builder.deleteQuiz")}
          </Button>
        </div>}
      </div>

      <DeleteWorkDialog
        kind="quiz"
        item={confirmDelete ? quiz : null}
        onClose={() => setConfirmDelete(false)}
        onDeleted={() => {
          setConfirmDelete(false);
          onDeleted(quiz.id);
        }}
      />

      <div className="flex flex-wrap gap-1 bg-muted/50 p-1 rounded-lg w-fit max-w-full">
        {tabs.map(({ key, label, icon: Icon }) => (
          <button aria-pressed={activeTab === key}
            key={key}
            onClick={() => setActiveTab(key)}
            className={`flex items-center gap-1.5 px-4 py-1.5 rounded-md text-sm font-medium transition-all ${
              activeTab === key
                ? "bg-background shadow-sm text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      {activeTab === "questions" && (
        <div className="space-y-4">
          {answersHidden && <AnswerHidden whole />}
          {mayManage && <QuizScheduleCard quiz={quiz} onSaved={onPublished} />}

          {/* Add question panel */}
          {mayManage && !loadingQuestions && !answersHidden && <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">{t("quiz.builder.addQuestion")}</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex flex-wrap gap-2">
                {QUESTION_TYPES.map(
                  (type) => (
                    <Button
                      key={type}
                      variant="outline"
                      size="sm"
                      className="text-xs h-8"
                      disabled={savingQuestion}
                      onClick={() => {
                        setAddingType(type);
                        addQuestion(type);
                      }}
                    >
                      {savingQuestion && addingType === type ? (
                        <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                      ) : (
                        <Plus className="h-3 w-3 mr-1" />
                      )}
                      {questionTypeLabel(type)}
                    </Button>
                  )
                )}
              </div>
            </CardContent>
          </Card>}

          {/* Question banks: copy picked questions in, or draw at random per attempt */}
          {mayManage && !loadingQuestions && !answersHidden && features.question_banks && (
            <QuizBankTools
              quizId={quiz.id}
              courseId={quiz.course_id}
              onQuestionsAdded={(rows) => setQuestions((prev) => [...prev, ...rows.map(fromApiQuestion)])}
            />
          )}

          {loadingQuestions ? (
            <div className="space-y-3">
              {[1, 2].map((i) => (
                <Card key={i}>
                  <CardContent className="pt-4">
                    <Skeleton className="h-6 w-3/4 mb-2" />
                    <Skeleton className="h-4 w-1/2" />
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : failed ? (
            <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />
          ) : questions.length > 0 ? (
            <fieldset disabled={!mayManage} className="min-w-0 space-y-3">
              {questions.map((q, i) => (
                <QuestionCard
                  key={q.id}
                  question={q}
                  index={i}
                  total={questions.length}
                  onUpdate={(updated) => updateQuestion(i, updated)}
                  onDelete={() => deleteQuestion(i)}
                  onMove={(dir) => moveQuestion(i, dir)}
                />
              ))}
            </fieldset>
          ) : (
            <Card className="border-dashed">
              <CardContent className="text-center py-12">
                <ClipboardList className="h-10 w-10 mx-auto text-muted-foreground/50 mb-3" />
                <p className="text-base font-medium mb-1">{t("quiz.builder.noQuestions")}</p>
                <p className="text-sm text-muted-foreground">
                  {t("quiz.builder.noQuestionsHint")}
                </p>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {activeTab === "attempts" && (
        <AttemptsPanel quiz={quiz} onReleased={() => onPublished({ ...quiz, release_scores_immediately: true })} />
      )}
      {activeTab === "analytics" && <AnalyticsPanel quizId={quiz.id} />}
    </div>
  );
}

// ---- Main Component ----

export default function TeacherQuizBuilder() {
  const { user } = useAuth();
  const { quizzes_manage: mayManage } = useMyFeatures();
  // The course page, the search and the notices link to one course's quizzes, or to one quiz.
  const linked = new URLSearchParams(useSearch());
  const linkedCourse = linked.get("courseId"), linkedQuiz = linked.get("quizId");
  const [courses, setCourses] = useState<Course[]>([]);
  const [selectedCourseId, setSelectedCourseId] = useState<string>("");
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [selectedQuiz, setSelectedQuiz] = useState<Quiz | null>(null);
  const [loadingCourses, setLoadingCourses] = useState(true);
  const [loadingQuizzes, setLoadingQuizzes] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);

  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Fetch courses
  useEffect(() => {
    setFailed(false);
    apiFetch("/api/courses/my")
      .then(okJson)
      .then((data) => {
        const list: Course[] = Array.isArray(data) ? data : data?.courses ?? [];
        setCourses(list);
        if (list.length > 0) setSelectedCourseId((cur) => cur || list[0].id);
      })
      .catch(() => setFailed(true))
      .finally(() => setLoadingCourses(false));
  }, [attempt]);
  useEffect(() => {
    if (linkedCourse && courses.some((c) => c.id === linkedCourse)) setSelectedCourseId(linkedCourse);
  }, [linkedCourse, courses]);
  useEffect(() => {
    const quiz = linkedQuiz && quizzes.find((q) => q.id === linkedQuiz);
    if (quiz) { setSelectedQuiz((cur) => cur ?? quiz); setShowCreateForm(false); }
  }, [linkedQuiz, quizzes]);

  // Fetch quizzes when course changes
  useEffect(() => {
    if (!selectedCourseId) return;
    // Another course chosen meanwhile: its list is not replaced by this one's late answer.
    let alive = true;
    setLoadingQuizzes(true);
    setSelectedQuiz(null);
    setQuizzes([]);
    apiFetch(`/api/quizzes?course_id=${selectedCourseId}`)
      .then(okJson)
      .then((data) => { if (alive) setQuizzes(Array.isArray(data) ? data : data?.quizzes ?? []); })
      .catch(() => { if (alive) setFailed(true); })
      .finally(() => { if (alive) setLoadingQuizzes(false); });
    return () => { alive = false; };
  }, [selectedCourseId, attempt]);

  const handleQuizCreated = (quiz: Quiz) => {
    setQuizzes((prev) => [quiz, ...prev]);
    setSelectedQuiz(quiz);
    setShowCreateForm(false);
  };

  const handlePublished = (updated: Quiz) => {
    setQuizzes((prev) => prev.map((q) => (q.id === updated.id ? updated : q)));
    setSelectedQuiz(updated);
  };

  const handleDeleted = (quizId: string) => {
    setQuizzes((prev) => prev.filter((q) => q.id !== quizId));
    setSelectedQuiz(null);
  };

  return (
    <TeacherLayout>
      <div className="space-y-4">
        <div>
          <Button variant="ghost" size="sm" asChild className="mb-3 -ml-2 text-muted-foreground">
            <Link href="/dashboard/teacher">
              <ArrowLeft className="mr-2 h-4 w-4" />
              {t("teacher.nav.dashboard")}
            </Link>
          </Button>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">{t("quiz.builder.title")}</h1>
            <HelpLink slug="teacher-quiz-builder" label={t("quiz.builder.helpLabel")} />
          </div>
          <p className="text-muted-foreground mt-1">
            {t("quiz.builder.description")}
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[300px_1fr] gap-6">
          {/* Left: quiz list */}
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">{t("teacher.attendance.course")}</Label>
              {loadingCourses ? (
                <Skeleton className="h-9 w-full" />
              ) : (
                <Select value={selectedCourseId} onValueChange={setSelectedCourseId}>
                  <SelectTrigger aria-label={t("teacher.attendance.course")}>
                    <SelectValue placeholder={t("teacher.attendance.selectCoursePlaceholder")} />
                  </SelectTrigger>
                  <SelectContent>
                    {courses.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            {mayManage && <Button
              className="w-full"
              size="sm"
              onClick={() => {
                setShowCreateForm(true);
                setSelectedQuiz(null);
              }}
              disabled={!selectedCourseId}
            >
              <Plus className="h-4 w-4 mr-2" />
              {t("course.detail.createQuiz")}
            </Button>}

            <div className="space-y-1">
              {loadingQuizzes || loadingCourses ? (
                <>
                  <Skeleton className="h-14 w-full rounded-lg" />
                  <Skeleton className="h-14 w-full rounded-lg" />
                </>
              ) : failed ? (
                <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />
              ) : quizzes.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground text-sm border border-dashed rounded-lg">
                  <BookOpen className="h-8 w-8 mx-auto mb-2 opacity-40" />
                  {t("course.detail.noQuizzesTitle")}
                </div>
              ) : (
                quizzes.map((quiz) => (
                  <button aria-pressed={selectedQuiz?.id === quiz.id}
                    key={quiz.id}
                    onClick={() => {
                      setSelectedQuiz(quiz);
                      setShowCreateForm(false);
                    }}
                    className={`w-full text-left px-3 py-2.5 rounded-lg border transition-all ${
                      selectedQuiz?.id === quiz.id
                        ? "border-primary bg-primary/5"
                        : "border-border hover:border-primary/40 hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium truncate">{quiz.title}</span>
                      {quiz.is_published ? (
                        <Badge variant="default" className="text-xs shrink-0">
                          {t("course.modules.published")}
                        </Badge>
                      ) : (
                        <Badge variant="secondary" className="text-xs shrink-0">
                          {t("course.modules.draft")}
                        </Badge>
                      )}
                    </div>
                    {quiz.time_limit_minutes && (
                      <div className="text-xs text-muted-foreground mt-0.5">
                        {t("quiz.minutes", { count: quiz.time_limit_minutes })}
                      </div>
                    )}
                    {(quiz.available_from || quiz.due_date) && (
                      <div className="text-xs text-muted-foreground mt-0.5 flex flex-wrap items-center gap-1">
                        <ScheduledBadge availableFrom={quiz.available_from} />
                        <ScheduleLine availableFrom={quiz.available_from} dueDate={quiz.due_date} />
                      </div>
                    )}
                  </button>
                ))
              )}
            </div>
          </div>

          {/* Right: detail / create form */}
          <div>
            {showCreateForm ? (
              <CreateQuizForm
                courses={courses}
                defaultCourseId={selectedCourseId}
                onCreated={handleQuizCreated}
                onCancel={() => setShowCreateForm(false)}
              />
            ) : selectedQuiz ? (
              <QuizDetail
                key={selectedQuiz.id}
                quiz={selectedQuiz}
                onPublished={handlePublished}
                onDeleted={handleDeleted}
              />
            ) : (
              <div className="flex flex-col items-center justify-center h-64 text-muted-foreground border border-dashed rounded-xl">
                <ClipboardList className="h-12 w-12 mb-3 opacity-30" />
                <p className="text-sm">{t("quiz.builder.selectQuiz")}</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </TeacherLayout>
  );
}
