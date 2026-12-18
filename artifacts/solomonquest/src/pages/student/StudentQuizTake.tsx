import { useState, useEffect, useCallback } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useParams, Link } from "wouter";
import { StudentLayout } from "@/components/layout/StudentLayout";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Progress } from "@/components/ui/progress";
import { toast } from "sonner";
import {
  Clock,
  CheckCircle2,
  XCircle,
  ChevronLeft,
  ChevronRight,
  AlertTriangle,
  FileQuestion,
  Award,
  ArrowLeft,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { NotOpenYetNotice, formatScheduleDate } from "@/components/assignments/Schedule";
import { t } from "@/i18n";

interface QuizOption {
  id: string;
  text: string;
  is_correct?: boolean;
}

interface QuizQuestion {
  id: string;
  question_text: string;
  question_type: "multiple_choice" | "true_false" | "short_answer" | "essay" | "fill_blank";
  options?: QuizOption[];
  points: number;
  explanation?: string;
  correct_answer?: string;
}

interface Quiz {
  id: string;
  title: string;
  description?: string;
  time_limit_minutes?: number;
  attempt_limit?: number;
  show_results_immediately?: boolean;
  release_scores_immediately?: boolean;
  passing_score?: number | null;
  /** Questions drawn at random from a question bank when an attempt starts. */
  random_question_count?: number;
  questions: QuizQuestion[];
}

interface AttemptInfo {
  attempts_used: number;
  attempt_limit: number | null;
  remaining_attempts: number | null;
  /** An unfinished attempt (closed tab, reload): resumed, not restarted. */
  in_progress_attempt_id?: string | null;
  scores_released?: boolean;
  attempts?: { status: string; earned_points: number | null; total_points: number | null; submitted_at: string | null }[];
}

interface QuestionResult {
  question_id: string;
  is_correct?: boolean;
  correct_answer?: string;
  explanation?: string;
}

interface SubmissionResult {
  score?: number;
  max_score?: number;
  percentage?: number;
  needs_manual_grading?: boolean;
  release_scores_immediately?: boolean;
  show_results_immediately?: boolean;
  question_results?: QuestionResult[];
}

// quiz_questions rows come back as stored by the quiz builder:
// { question, type, options: [{ id, text }] } — this page was written
// against question_text / question_type, so every question rendered with no
// text and no answer inputs. Older rows may use the *_text/_type columns or
// plain-string options; accept all of them.
function normalizeQuestion(raw: Record<string, any>): QuizQuestion {
  const options = Array.isArray(raw.options)
    ? raw.options.map((o: any, i: number) =>
        o && typeof o === "object"
          ? { id: String(o.id ?? i), text: String(o.text ?? o.label ?? "") }
          : { id: String(o), text: String(o) }
      )
    : undefined;
  return {
    id: raw.id,
    question_text: raw.question_text ?? raw.question ?? "",
    question_type: raw.question_type ?? raw.type ?? "short_answer",
    options,
    points: Number(raw.points ?? 1),
    explanation: raw.explanation ?? undefined,
  };
}

// PUT /quizzes/:id/attempts/:aid returns the graded attempt row (score =
// percent, earned_points / total_points) plus the quiz's release settings
// and question_results.
function normalizeResult(raw: Record<string, any>): SubmissionResult {
  return {
    score: raw.earned_points ?? undefined,
    max_score: raw.max_score ?? raw.total_points ?? undefined,
    percentage: raw.percentage ?? (raw.score != null ? Math.round(Number(raw.score)) : undefined),
    needs_manual_grading: raw.needs_manual_grading === true,
    release_scores_immediately: raw.release_scores_immediately,
    show_results_immediately: raw.show_results_immediately,
    question_results: raw.question_results ?? [],
  };
}

function TimerDisplay({ seconds }: { seconds: number }) {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  const isWarning = seconds < 300;
  const isDanger = seconds < 60;

  return (
    <div
      className={cn(
        "flex items-center gap-1.5 font-mono text-sm font-semibold px-3 py-1.5 rounded-full transition-colors",
        isDanger
          ? "bg-destructive/20 text-destructive animate-pulse"
          : isWarning
          ? "bg-warning/10 text-warning  "
          : "bg-muted text-muted-foreground"
      )}
    >
      <Clock className="h-3.5 w-3.5" />
      {mins}:{secs.toString().padStart(2, "0")}
    </div>
  );
}

function MultipleChoiceInput({
  question,
  value,
  onChange,
  result,
  showResults,
}: {
  question: QuizQuestion;
  value: string;
  onChange: (v: string) => void;
  result?: QuestionResult;
  showResults: boolean;
}) {
  return (
    <div className="space-y-3">
      {question.options?.map((opt) => {
        const isSelected = value === opt.id;
        // The answer key is never sent with the questions; after submission
        // it comes back per question as result.correct_answer (the option id).
        const isCorrect = result?.correct_answer != null ? result.correct_answer === opt.id : false;
        let optStyle = "border-border hover:border-primary/60 hover:bg-muted/40";
        if (showResults && result) {
          if (isCorrect) optStyle = "border-success bg-success/10 ";
          else if (isSelected && !isCorrect) optStyle = "border-destructive bg-destructive/10";
        } else if (isSelected) {
          optStyle = "border-primary bg-primary/5";
        }

        return (
          <label
            key={opt.id}
            className={cn(
              "flex items-center gap-3 cursor-pointer p-3.5 rounded-xl border-2 transition-all",
              optStyle,
              showResults && "cursor-default"
            )}
          >
            <input
              type="radio"
              name={`q-${question.id}`}
              value={opt.id}
              checked={isSelected}
              onChange={() => !showResults && onChange(opt.id)}
              className="accent-primary"
              disabled={showResults}
            />
            <span className="text-sm flex-1">{opt.text}</span>
            {showResults && result && isCorrect && (
              <CheckCircle2 className="h-4 w-4 text-success shrink-0" />
            )}
            {showResults && result && isSelected && !isCorrect && (
              <XCircle className="h-4 w-4 text-destructive shrink-0" />
            )}
          </label>
        );
      })}
    </div>
  );
}

function TrueFalseInput({
  question,
  value,
  onChange,
  result,
  showResults,
}: {
  question: QuizQuestion;
  value: string;
  onChange: (v: string) => void;
  result?: QuestionResult;
  showResults: boolean;
}) {
  return (
    <div className="flex gap-4">
      {["True", "False"].map((opt) => {
        const isSelected = value === opt;
        const isCorrect = showResults && result && result.correct_answer === opt;
        const isWrong = showResults && result && isSelected && !isCorrect;

        return (
          <button
            key={opt}
            type="button"
            disabled={showResults}
            onClick={() => !showResults && onChange(opt)}
            className={cn(
              "flex-1 py-4 rounded-xl border-2 text-sm font-semibold transition-all",
              showResults
                ? isCorrect
                  ? "border-success bg-success/10 text-success  "
                  : isWrong
                  ? "border-destructive bg-destructive/10 text-destructive"
                  : "border-border text-muted-foreground"
                : isSelected
                ? "border-primary bg-primary/10 text-primary"
                : "border-border hover:border-primary/60 hover:bg-muted/40"
            )}
          >
            {opt === "True" ? t("student.quiz.true") : t("student.quiz.false")}
          </button>
        );
      })}
    </div>
  );
}

export default function StudentQuizTake() {
  // Rendered for both /dashboard/student/quiz/:id and
  // /dashboard/student/quizzes/:id — useRoute() on just the first pattern
  // left quizId undefined on the second.
  const params = useParams<{ id: string }>();
  const quizId = params.id;
  const { session } = useAuth();

  const [quiz, setQuiz] = useState<Quiz | null>(null);
  const [attemptInfo, setAttemptInfo] = useState<AttemptInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [timeLeft, setTimeLeft] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [result, setResult] = useState<SubmissionResult | null>(null);
  const [startingQuiz, setStartingQuiz] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  // Before the quiz's start date the API answers 403 not_open_yet.
  const [notOpen, setNotOpen] = useState<{ title: string; opensAt: string | null } | null>(null);

  useEffect(() => {
    if (!quizId || !session) return;
    const fetchData = async () => {
      try {
        const [quizRes, attemptsRes] = await Promise.all([
          fetch(`/api/quizzes/${quizId}`, {
            headers: { Authorization: `Bearer ${session.access_token}` },
          }),
          fetch(`/api/quizzes/${quizId}/attempts`, {
            headers: { Authorization: `Bearer ${session.access_token}` },
          }),
        ]);
        if (quizRes.status === 403) {
          const body = await quizRes.json().catch(() => ({}));
          if (body?.code === "not_open_yet") {
            setNotOpen({ title: String(body.title ?? ""), opensAt: body.opensAt ?? null });
            return;
          }
        }
        if (!quizRes.ok) throw new Error(t("student.quiz.loadFailed"));
        const quizData = await quizRes.json();
        setQuiz({ ...quizData, questions: (quizData.questions ?? []).map(normalizeQuestion) });
        if (attemptsRes.ok) {
          const attemptsData = await attemptsRes.json();
          setAttemptInfo(attemptsData);
        }
      } catch {
        toast.error(t("student.quiz.loadFailed"));
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, [quizId, session]);

  const submitQuiz = useCallback(
    async (currentAnswers: Record<string, string>) => {
      if (!quizId || !attemptId || !session) return;
      setSubmitting(true);
      try {
        const res = await fetch(`/api/quizzes/${quizId}/attempts/${attemptId}`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ answers: currentAnswers }),
        });
        if (res.status === 409) {
          // Already handed in (another tab, or the time ran out and the
          // server submitted the saved answers).
          setResult({ release_scores_immediately: false, show_results_immediately: false, question_results: [] });
          setSubmitted(true);
          toast.info(t("student.quiz.alreadySubmitted"));
          return;
        }
        if (!res.ok) throw new Error(t("student.quiz.submitFailed"));
        const data = await res.json();
        setResult(normalizeResult(data));
        setSubmitted(true);
        toast.success(t("student.quiz.submittedToast"));
      } catch {
        toast.error(t("student.quiz.submitFailed"));
      } finally {
        setSubmitting(false);
      }
    },
    [quizId, attemptId, session]
  );

  // Autosave: answers are saved on the server a moment after each change,
  // so a reload, a closed tab or a dropped connection resumes the attempt
  // with them (and a timed attempt is graded from them when time runs out).
  useEffect(() => {
    if (!started || submitted || !attemptId || !quizId || !session) return;
    const timer = setTimeout(async () => {
      setSaveState("saving");
      try {
        const res = await fetch(`/api/quizzes/${quizId}/attempts/${attemptId}/answers`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ answers }),
        });
        setSaveState(res.ok ? "saved" : "error");
      } catch {
        setSaveState("error");
      }
    }, 1200);
    return () => clearTimeout(timer);
  }, [answers, started, submitted, attemptId, quizId, session]);

  useEffect(() => {
    if (!started || submitted || submitting || timeLeft === null) return;
    if (timeLeft <= 0) {
      toast.warning(t("student.quiz.timeUp"));
      submitQuiz(answers);
      return;
    }
    const timer = setTimeout(() => setTimeLeft((t) => (t !== null ? t - 1 : null)), 1000);
    return () => clearTimeout(timer);
  }, [started, submitted, submitting, timeLeft, answers, submitQuiz]);

  const startQuiz = async () => {
    if (!quizId || !session) return;
    setStartingQuiz(true);
    try {
      const res = await fetch(`/api/quizzes/${quizId}/attempts`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(
          res.status === 400 && /limit/i.test(String(body.error ?? ""))
            ? t("student.quiz.noAttemptsLeft")
            : body?.code === "not_open_yet"
            ? t("assignment.schedule.quizLockedUntil", { date: formatScheduleDate(body.opensAt) })
            : res.status === 403
            ? t("student.quiz.locked")
            : t("student.quiz.startFailed")
        );
      }
      const data = await res.json();
      setAttemptId(data.id || data.attempt_id);
      // Resuming: the answers saved so far come back with the attempt.
      if (data.answers && typeof data.answers === "object") {
        setAnswers(Object.fromEntries(Object.entries(data.answers).map(([k, v]) => [k, String(v)])));
      }
      // The attempt carries its own question set (fixed questions plus any
      // drawn at random from a question bank for this attempt only).
      if (Array.isArray(data.questions)) {
        setQuiz((prev) => (prev ? { ...prev, questions: data.questions.map(normalizeQuestion) } : prev));
      }
      setStarted(true);
      // The clock runs from when the attempt started on the server, so
      // reloading doesn't give the student a fresh time limit.
      if (data.deadline) {
        setTimeLeft(Math.max(0, Math.floor((Date.parse(data.deadline) - Date.now()) / 1000)));
      } else if (quiz?.time_limit_minutes) {
        setTimeLeft(quiz.time_limit_minutes * 60);
      }
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t("student.quiz.startFailed"));
    } finally {
      setStartingQuiz(false);
    }
  };

  const handleAnswer = (questionId: string, value: string) => {
    setAnswers((prev) => ({ ...prev, [questionId]: value }));
  };

  if (loading) {
    return (
      <StudentLayout>
        <div className="px-6 pt-4 pb-0">
          <Link href="/dashboard/student">
            <button className="flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors">
              <ArrowLeft className="h-4 w-4" />
              {t("student.backToDashboard")}
            </button>
          </Link>
        </div>
        <div className="max-w-3xl mx-auto space-y-6">
          <Skeleton className="h-10 w-2/3" />
          <Skeleton className="h-48 w-full rounded-xl" />
        </div>
      </StudentLayout>
    );
  }

  if (notOpen) {
    return (
      <StudentLayout>
        <div className="px-6 pt-4 pb-0">
          <Link href="/dashboard/student/quizzes">
            <button className="flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors">
              <ArrowLeft className="h-4 w-4" />
              {t("student.quizzes.title")}
            </button>
          </Link>
        </div>
        <div className="max-w-3xl mx-auto py-12 space-y-4" data-testid="quiz-not-open">
          {notOpen.title && <h1 className="text-2xl font-bold text-foreground break-words">{notOpen.title}</h1>}
          <NotOpenYetNotice opensAt={notOpen.opensAt} kind="quiz" />
        </div>
      </StudentLayout>
    );
  }

  if (!quiz) {
    return (
      <StudentLayout>
        <div className="px-6 pt-4 pb-0">
          <Link href="/dashboard/student">
            <button className="flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors">
              <ArrowLeft className="h-4 w-4" />
              {t("student.backToDashboard")}
            </button>
          </Link>
        </div>
        <div className="max-w-3xl mx-auto py-20 text-center">
          <FileQuestion className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
          <h2 className="text-xl font-semibold">{t("student.quiz.notFound")}</h2>
          <Button variant="outline" asChild className="mt-4">
            <Link href="/dashboard/student">{t("student.backToDashboard")}</Link>
          </Button>
        </div>
      </StudentLayout>
    );
  }

  const resumable = !!attemptInfo?.in_progress_attempt_id;
  const hasRemainingAttempts =
    !attemptInfo ||
    resumable ||
    attemptInfo.remaining_attempts === null ||
    attemptInfo.remaining_attempts > 0;
  // Latest released result, shown on the start screen.
  const lastScored = attemptInfo?.scores_released
    ? (attemptInfo.attempts ?? []).find((a) => a.status !== "in_progress" && a.earned_points != null && a.total_points)
    : undefined;

  if (submitted && result) {
    const showScore = result.release_scores_immediately || result.show_results_immediately;
    const percentage =
      result.percentage ??
      (result.score != null && result.max_score
        ? Math.round((result.score / result.max_score) * 100)
        : null);
    const passed = percentage != null && percentage >= (quiz?.passing_score ?? 70);

    return (
      <StudentLayout>
        <div className="px-6 pt-4 pb-0">
          <Link href="/dashboard/student">
            <button className="flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors">
              <ArrowLeft className="h-4 w-4" />
              {t("student.backToDashboard")}
            </button>
          </Link>
        </div>
        <div className="max-w-3xl mx-auto space-y-6">
          <div className="text-center py-8">
            <div
              className={cn(
                "h-20 w-20 rounded-full flex items-center justify-center mx-auto mb-4",
                showScore
                  ? passed
                    ? "bg-success/10 "
                    : "bg-warning/10 "
                  : "bg-primary/10"
              )}
            >
              {showScore ? (
                passed ? (
                  <Award className="h-10 w-10 text-success" />
                ) : (
                  <AlertTriangle className="h-10 w-10 text-warning" />
                )
              ) : (
                <CheckCircle2 className="h-10 w-10 text-primary" />
              )}
            </div>
            <h1 className="text-3xl font-bold text-foreground">{t("student.quiz.submittedTitle")}</h1>
            <p className="text-muted-foreground mt-2">{quiz.title}</p>

            {showScore && result.score != null ? (
              <div className="mt-6 space-y-3">
                <div className="text-5xl font-black text-foreground">{percentage}%</div>
                <p className="text-lg text-muted-foreground">
                  {t("student.quiz.points", { score: result.score, max: result.max_score })}
                </p>
                <div className="max-w-xs mx-auto">
                  <Progress value={percentage ?? 0} className="h-3" />
                </div>
                <Badge
                  className={cn(
                    "text-sm px-4 py-1",
                    passed
                      ? "bg-success/10 text-success  "
                      : "bg-warning/10 text-warning  "
                  )}
                >
                  {passed ? t("student.quiz.passed") : t("student.quiz.needsImprovement")}
                </Badge>
              </div>
            ) : (
              <p className="text-muted-foreground mt-4">
                {t("student.quiz.recorded")}
              </p>
            )}
            {result.needs_manual_grading && (
              <p className="text-sm text-muted-foreground mt-3" data-testid="quiz-manual-note">
                {t("student.quiz.manualGradingNote")}
              </p>
            )}
          </div>

          {showScore && result.question_results && result.question_results.length > 0 && (
            <div className="space-y-4">
              <h2 className="text-xl font-bold">{t("student.quiz.review")}</h2>
              {quiz.questions.map((q, idx) => {
                const qResult = result.question_results?.find((r) => r.question_id === q.id);
                const userAnswer = answers[q.id];

                return (
                  <Card
                    key={q.id}
                    className={cn(
                      "border-l-4",
                      qResult?.is_correct === true
                        ? "border-l-success"
                        : qResult?.is_correct === false
                        ? "border-l-destructive"
                        : "border-l-muted"
                    )}
                  >
                    <CardHeader className="pb-2">
                      <div className="flex items-start gap-3">
                        <span className="text-xs font-bold text-muted-foreground mt-0.5 shrink-0">
                          {t("student.quiz.qn", { n: idx + 1 })}
                        </span>
                        <div className="flex-1">
                          <p className="text-sm font-medium text-foreground">
                            {q.question_text}
                          </p>
                          <div className="flex items-center gap-2 mt-1">
                            <span className="text-xs text-muted-foreground">{t("student.assignments.pts", { count: q.points })}</span>
                            {qResult?.is_correct === true && (
                              <span className="text-xs text-success font-medium flex items-center gap-0.5">
                                <CheckCircle2 className="h-3 w-3" /> {t("student.quiz.correct")}
                              </span>
                            )}
                            {qResult?.is_correct === false && (
                              <span className="text-xs text-destructive font-medium flex items-center gap-0.5">
                                <XCircle className="h-3 w-3" /> {t("student.quiz.incorrect")}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="pt-0 space-y-2">
                      {q.question_type === "multiple_choice" && (
                        <MultipleChoiceInput
                          question={q}
                          value={userAnswer ?? ""}
                          onChange={() => {}}
                          result={qResult}
                          showResults
                        />
                      )}
                      {q.question_type === "true_false" && (
                        <TrueFalseInput
                          question={q}
                          value={userAnswer ?? ""}
                          onChange={() => {}}
                          result={qResult}
                          showResults
                        />
                      )}
                      {(q.question_type === "short_answer" ||
                        q.question_type === "essay" ||
                        q.question_type === "fill_blank") && (
                        <div className="space-y-2">
                          <div className="bg-muted/40 rounded-lg p-3">
                            <p className="text-xs text-muted-foreground mb-1">{t("student.quiz.yourAnswer")}</p>
                            <p className="text-sm">{userAnswer || t("student.quiz.noAnswer")}</p>
                          </div>
                          {qResult?.correct_answer && (
                            <div className="bg-success/10 rounded-lg p-3">
                              <p className="text-xs text-success mb-1 font-medium">
                                {t("student.quiz.correctAnswer")}
                              </p>
                              <p className="text-sm text-success ">
                                {qResult.correct_answer}
                              </p>
                            </div>
                          )}
                        </div>
                      )}
                      {(qResult?.explanation || q.explanation) && (
                        <div className="bg-primary/10 rounded-lg p-3 mt-2">
                          <p className="text-xs text-primary font-medium mb-1">
                            {t("student.quiz.explanation")}
                          </p>
                          <p className="text-sm text-primary ">
                            {qResult?.explanation || q.explanation}
                          </p>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}

          <div className="flex justify-center">
            <Button asChild>
              <Link href="/dashboard/student">{t("student.backToDashboard")}</Link>
            </Button>
          </div>
        </div>
      </StudentLayout>
    );
  }

  if (!started) {
    return (
      <StudentLayout>
        <div className="px-6 pt-4 pb-0">
          <Link href="/dashboard/student">
            <button className="flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors">
              <ArrowLeft className="h-4 w-4" />
              {t("student.backToDashboard")}
            </button>
          </Link>
        </div>
        <div className="max-w-2xl mx-auto space-y-6 py-8">
          <Button variant="ghost" size="sm" asChild className="-ml-2 text-muted-foreground">
            <Link href="/dashboard/student">
              <ChevronLeft className="mr-1 h-4 w-4" />
              {t("common.back")}
            </Link>
          </Button>

          <Card>
            <CardContent className="p-8 space-y-6">
              <div className="flex items-center gap-4">
                <div className="h-14 w-14 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
                  <FileQuestion className="h-7 w-7 text-primary" />
                </div>
                <div>
                  <h1 className="text-2xl font-bold text-foreground">{quiz.title}</h1>
                  {quiz.description && (
                    <p className="text-muted-foreground mt-1">{quiz.description}</p>
                  )}
                </div>
              </div>

              <div className="grid sm:grid-cols-3 gap-4">
                <div className="bg-muted/40 rounded-xl p-4 text-center">
                  <p className="text-2xl font-bold text-foreground">
                    {(quiz.questions?.length ?? 0) + (quiz.random_question_count ?? 0)}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">{t("student.quiz.questions")}</p>
                </div>
                <div className="bg-muted/40 rounded-xl p-4 text-center">
                  <p className="text-2xl font-bold text-foreground">
                    {quiz.time_limit_minutes ? t("student.quiz.minutesShort", { n: quiz.time_limit_minutes }) : t("common.none")}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">{t("student.quiz.timeLimit")}</p>
                </div>
                <div className="bg-muted/40 rounded-xl p-4 text-center">
                  <p className="text-2xl font-bold text-foreground">
                    {quiz.attempt_limit ?? t("student.quiz.unlimited")}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">{t("student.quiz.attemptsAllowed")}</p>
                </div>
              </div>

              {attemptInfo && attemptInfo.attempts_used > 0 && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground bg-muted/40 rounded-lg px-4 py-3">
                  <AlertTriangle className="h-4 w-4 text-warning shrink-0" />
                  {t("student.quiz.usedAttempts", { count: attemptInfo.attempts_used })}
                  {attemptInfo.remaining_attempts != null &&
                    ` ${t("student.quiz.remaining", { count: attemptInfo.remaining_attempts })}`}
                </div>
              )}

              {lastScored && (
                <div className="flex items-center gap-2 text-sm bg-muted/40 rounded-lg px-4 py-3" data-testid="quiz-last-score">
                  <Award className="h-4 w-4 text-primary shrink-0" />
                  {t("student.quiz.lastScore", { score: lastScored.earned_points, max: lastScored.total_points })}
                </div>
              )}

              {quiz.time_limit_minutes && (
                <div className="flex items-start gap-2 text-sm text-warning bg-warning/10 rounded-lg px-4 py-3">
                  <Clock className="h-4 w-4 shrink-0 mt-0.5" />
                  <p>
                    {t("student.quiz.timerWarning", { count: quiz.time_limit_minutes })}
                  </p>
                </div>
              )}

              {!hasRemainingAttempts ? (
                <div className="text-center">
                  <p className="text-destructive font-medium">
                    {t("student.quiz.noAttemptsLeft")}
                  </p>
                  <Button variant="outline" asChild className="mt-3">
                    <Link href="/dashboard/student">{t("student.backToDashboard")}</Link>
                  </Button>
                </div>
              ) : (
                <Button
                  onClick={startQuiz}
                  size="lg"
                  className="w-full"
                  disabled={startingQuiz}
                >
                  {startingQuiz ? t("student.quiz.starting") : resumable ? t("student.quiz.resume") : t("student.quiz.start")}
                </Button>
              )}
            </CardContent>
          </Card>
        </div>
      </StudentLayout>
    );
  }

  const questions = quiz.questions ?? [];
  const currentQuestion = questions[currentIndex];
  const answeredCount = Object.keys(answers).length;
  const progress = questions.length > 0 ? (answeredCount / questions.length) * 100 : 0;

  return (
    <StudentLayout>
      <div className="px-6 pt-4 pb-0">
        <Link href="/dashboard/student">
          <button className="flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors">
            <ArrowLeft className="h-4 w-4" />
            {t("student.backToDashboard")}
          </button>
        </Link>
      </div>
      <div className="max-w-3xl mx-auto space-y-4">
        <div className="flex items-center justify-between gap-4 py-2">
          <div className="flex-1 min-w-0">
            <h1 className="font-semibold text-foreground truncate">{quiz.title}</h1>
            <div className="flex items-center gap-2 mt-1">
              <span className="text-xs text-muted-foreground">
                {t("student.quiz.answered", { done: answeredCount, total: questions.length })}
              </span>
              <Progress value={progress} className="h-1.5 w-24" />
            </div>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden sm:inline text-xs text-muted-foreground" aria-live="polite" data-testid="quiz-save-state">
              {saveState === "saving" ? t("student.quiz.saving") : saveState === "saved" ? t("student.quiz.saved") : saveState === "error" ? t("student.quiz.saveFailed") : ""}
            </span>
            {timeLeft !== null && <TimerDisplay seconds={timeLeft} />}
            <Button
              onClick={() => submitQuiz(answers)}
              disabled={submitting}
              size="sm"
            >
              {submitting ? t("student.quiz.submitting") : t("student.quiz.submit")}
            </Button>
          </div>
        </div>

        <div className="flex gap-4">
          <aside className="hidden sm:flex flex-col gap-2 shrink-0 w-44">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide px-1">
              {t("student.quiz.questions")}
            </p>
            <div className="grid grid-cols-4 gap-1.5">
              {questions.map((q, idx) => (
                <button
                  key={q.id}
                  onClick={() => setCurrentIndex(idx)}
                  className={cn(
                    "h-8 w-8 rounded-md text-xs font-medium transition-colors border",
                    idx === currentIndex
                      ? "bg-primary text-primary-foreground border-primary"
                      : answers[q.id]
                      ? "bg-success/10 text-success border-success/30   "
                      : "bg-background border-border hover:bg-muted/50"
                  )}
                >
                  {idx + 1}
                </button>
              ))}
            </div>
          </aside>

          <div className="flex-1 min-w-0">
            {currentQuestion ? (
              <Card>
                <CardContent className="p-6 space-y-6">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                        {t("student.quiz.questionOf", { n: currentIndex + 1, total: questions.length })}
                      </span>
                      <Badge variant="secondary" className="text-xs">
                        {t("student.assignments.pts", { count: currentQuestion.points })}
                      </Badge>
                    </div>
                    <h2 className="text-lg font-medium text-foreground leading-relaxed">
                      {currentQuestion.question_text}
                    </h2>
                  </div>

                  {currentQuestion.question_type === "multiple_choice" && (
                    <MultipleChoiceInput
                      question={currentQuestion}
                      value={answers[currentQuestion.id] ?? ""}
                      onChange={(v) => handleAnswer(currentQuestion.id, v)}
                      showResults={false}
                    />
                  )}

                  {currentQuestion.question_type === "true_false" && (
                    <TrueFalseInput
                      question={currentQuestion}
                      value={answers[currentQuestion.id] ?? ""}
                      onChange={(v) => handleAnswer(currentQuestion.id, v)}
                      showResults={false}
                    />
                  )}

                  {currentQuestion.question_type === "essay" && (
                    <textarea
                      className="w-full min-h-[160px] p-4 rounded-xl border-2 border-border bg-background resize-y focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary text-sm"
                      placeholder={t("student.quiz.essayPlaceholder")}
                      value={answers[currentQuestion.id] ?? ""}
                      onChange={(e) => handleAnswer(currentQuestion.id, e.target.value)}
                    />
                  )}

                  {currentQuestion.question_type === "short_answer" && (
                    <textarea
                      className="w-full min-h-[80px] p-4 rounded-xl border-2 border-border bg-background resize-y focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary text-sm"
                      placeholder={t("student.quiz.answerPlaceholder")}
                      value={answers[currentQuestion.id] ?? ""}
                      onChange={(e) => handleAnswer(currentQuestion.id, e.target.value)}
                    />
                  )}

                  {currentQuestion.question_type === "fill_blank" && (
                    <input
                      type="text"
                      className="w-full p-4 rounded-xl border-2 border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary text-sm"
                      placeholder={t("student.quiz.blankPlaceholder")}
                      value={answers[currentQuestion.id] ?? ""}
                      onChange={(e) => handleAnswer(currentQuestion.id, e.target.value)}
                    />
                  )}

                  <div className="flex items-center justify-between pt-2 border-t border-border">
                    <Button
                      variant="outline"
                      onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
                      disabled={currentIndex === 0}
                    >
                      <ChevronLeft className="mr-1 h-4 w-4" />
                      {t("common.previous")}
                    </Button>
                    <span className="text-xs text-muted-foreground sm:hidden">
                      {currentIndex + 1} / {questions.length}
                    </span>
                    {currentIndex < questions.length - 1 ? (
                      <Button
                        variant="outline"
                        onClick={() =>
                          setCurrentIndex((i) => Math.min(questions.length - 1, i + 1))
                        }
                      >
                        {t("common.next")}
                        <ChevronRight className="ml-1 h-4 w-4" />
                      </Button>
                    ) : (
                      <Button
                        onClick={() => submitQuiz(answers)}
                        disabled={submitting}
                      >
                        {submitting ? t("student.quiz.submitting") : t("student.quiz.submit")}
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            ) : (
              <Card>
                <CardContent className="p-8 text-center text-muted-foreground">
                  {t("student.quiz.noQuestions")}
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      </div>
    </StudentLayout>
  );
}
