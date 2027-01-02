import { useMyFeatures } from "@/lib/roleFeatures";
import { useState, useEffect, useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { refreshAfterOwnWork } from "@/lib/gradesChanged";
import { useKeepAwake } from "@/lib/idleLock";
import { useFinishFirst } from "@/lib/platformStatus";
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
  RotateCcw,
  Save,
  WifiOff,
} from "lucide-react";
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
import { DesktopSuggestion } from "@/components/common/DesktopSuggestion";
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
  /** How many fixed questions the quiz has (the questions themselves come with the attempt). */
  question_count?: number;
  has_essay?: boolean;
  questions: QuizQuestion[];
}

interface AttemptInfo {
  attempts_used: number;
  attempt_limit: number | null;
  remaining_attempts: number | null;
  /** An unfinished attempt (closed tab, reload): resumed, not restarted. */
  in_progress_attempt_id?: string | null;
  scores_released?: boolean;
  /** Once no attempt is left: the latest one with the correct answers. */
  review?: { questions: Record<string, any>[]; results: (QuestionResult & { submitted_answer?: unknown })[] } | null;
  attempts?: { status: string; earned_points: number | null; total_points: number | null; submitted_at: string | null; waiting_for_mark?: boolean }[];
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
  /** Handed in after the time limit: only the answers saved in time counted. */
  submitted_late?: boolean;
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
    submitted_late: raw.submitted_late === true,
  };
}

function TimerDisplay({ seconds }: { seconds: number }) {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  const isWarning = seconds < 300;
  const isDanger = seconds < 60;

  return (
    <div
      role="timer"
      aria-label={`${t("student.quiz.timeLeft")} ${mins}:${secs.toString().padStart(2, "0")}`}
      className={cn(
        "flex items-center gap-1.5 font-mono text-sm font-semibold px-3 py-1.5 rounded-full transition-colors",
        isDanger
          ? "bg-destructive/20 text-destructive animate-pulse motion-reduce:animate-none"
          : isWarning
          ? "bg-warning/10 text-warning  "
          : "bg-muted text-muted-foreground"
      )}
    >
      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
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
              "flex items-center gap-3 cursor-pointer min-h-14 p-3.5 sm:min-h-0 rounded-xl border-2 transition-all motion-reduce:transition-none focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background",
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
              className="accent-primary h-5 w-5 shrink-0"
              disabled={showResults}
            />
            <span className="text-base sm:text-sm flex-1 break-words">{opt.text}</span>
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
    <div className="flex gap-3 sm:gap-4">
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
            aria-pressed={!showResults ? isSelected : undefined}
            className={cn(
              "flex-1 min-h-14 py-4 rounded-xl border-2 text-base sm:text-sm font-semibold transition-all motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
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

/**
 * The questions with the student's own answers. The correct ones are only sent
 * after the last attempt (`results` is empty until then); this says when.
 */
function QuizReview({ questions, answers, results, limited }: { questions: QuizQuestion[]; answers: Record<string, string>; results: QuestionResult[]; limited: boolean }) {
  if (questions.length === 0) return null;
  return (
    <div className="space-y-4" data-testid="quiz-review">
      <h2 className="text-xl font-bold">{t("student.quiz.review")}</h2>
      {results.length === 0 && (
        <p className="text-sm text-muted-foreground" data-testid="quiz-answers-later">
          {limited ? t("student.quiz.answersAfterLast") : t("student.quiz.answersNever")}
        </p>
      )}
      {questions.map((q, idx) => {
        const qResult = results.find((r) => r.question_id === q.id);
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
            <CardHeader className="pb-2 p-4 sm:p-6 sm:pb-2">
              <div className="flex items-start gap-3">
                <span className="text-xs font-bold text-muted-foreground mt-0.5 shrink-0">
                  {t("student.quiz.qn", { n: idx + 1 })}
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground break-words">
                    {q.question_text}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 mt-1">
                    <span className="text-xs text-muted-foreground">{t("student.assignments.pts", { count: q.points })}</span>
                    {qResult?.is_correct === true && (
                      <span className="text-xs text-success font-medium flex items-center gap-0.5">
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> {t("student.quiz.correct")}
                      </span>
                    )}
                    {qResult?.is_correct === false && (
                      <span className="text-xs text-destructive font-medium flex items-center gap-0.5">
                        <XCircle className="h-3 w-3" aria-hidden="true" /> {t("student.quiz.incorrect")}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0 space-y-2">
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
                    <p className="text-sm whitespace-pre-wrap break-words">{userAnswer || t("student.quiz.noAnswer")}</p>
                  </div>
                  {qResult?.correct_answer && (
                    <div className="bg-success/10 rounded-lg p-3">
                      <p className="text-xs text-success mb-1 font-medium">
                        {t("student.quiz.correctAnswer")}
                      </p>
                      <p className="text-sm text-success break-words">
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
                  <p className="text-sm text-primary break-words">
                    {qResult?.explanation || q.explanation}
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

/** When a quiz is worth suggesting a laptop for (only ever a suggestion). */
const LONG_QUIZ_MINUTES = 30;
const MANY_QUESTIONS = 20;

function laptopReason(quiz: Quiz): string | null {
  const count = (quiz.question_count ?? quiz.questions?.length ?? 0) + (quiz.random_question_count ?? 0);
  if (quiz.time_limit_minutes && quiz.time_limit_minutes >= LONG_QUIZ_MINUTES) {
    return t("student.quiz.laptopLong", { count: quiz.time_limit_minutes });
  }
  if (count >= MANY_QUESTIONS) return t("student.quiz.laptopMany", { count });
  if (quiz.has_essay || (quiz.questions ?? []).some((q) => q.question_type === "essay")) return t("student.quiz.laptopEssay");
  return null;
}

const LOCAL_ANSWERS = "sq_quiz_answers:";
function readLocalAnswers(attemptId: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(LOCAL_ANSWERS + attemptId);
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
function writeLocalAnswers(attemptId: string, answers: Record<string, string> | null) {
  try {
    if (answers) localStorage.setItem(LOCAL_ANSWERS + attemptId, JSON.stringify(answers));
    else localStorage.removeItem(LOCAL_ANSWERS + attemptId);
  } catch {
    /* storage unavailable: the server copy is the only one */
  }
}

function isAnswered(v: string | undefined) {
  return v != null && v.trim() !== "";
}

export default function StudentQuizTake() {
  // Rendered for both /dashboard/student/quiz/:id and
  // /dashboard/student/quizzes/:id — useRoute() on just the first pattern
  // left quizId undefined on the second.
  const queryClient = useQueryClient();
  const params = useParams<{ id: string }>();
  const quizId = params.id;
  const { session } = useAuth();
  // The session OBJECT is replaced on every token refresh (about hourly) and
  // when the window comes back into view. Nothing here may depend on it: the
  // page used to reload the quiz then, replacing the attempt's own questions
  // (bank draws vanished mid-attempt) and flashing the whole quiz away.
  const userId = session?.user?.id ?? null;
  const tokenRef = useRef<string | null>(session?.access_token ?? null);
  tokenRef.current = session?.access_token ?? null;
  const authHeader = useCallback((): Record<string, string> => ({ Authorization: `Bearer ${tokenRef.current ?? ""}` }), []);

  const [quiz, setQuiz] = useState<Quiz | null>(null);
  const [attemptInfo, setAttemptInfo] = useState<AttemptInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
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
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  const [confirmOpen, setConfirmOpen] = useState(false);
  const questionTop = useRef<HTMLDivElement>(null);
  const warned = useRef<{ five: boolean; one: boolean }>({ five: false, one: false });
  // When the time is up, as a moment on THIS device's clock: the server's
  // deadline moved by the difference between its clock and this one (a phone
  // set ten minutes wrong would otherwise show ten minutes too many or too few).
  const [deadlineAt, setDeadlineAt] = useState<number | null>(null);
  // Time is up and the answers are being handed in (again and again, with a
  // growing pause, until the server has them).
  const [timeUp, setTimeUp] = useState(false);
  const [locked, setLocked] = useState(false);
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const startedRef = useRef(false);
  startedRef.current = started;
  // Thinking about a question isn't being away.
  useKeepAwake(started && !submitted);
  // Nor is a quiz broken off when the platform closes for maintenance: its time
  // runs on, so it can also be resumed after a reload.
  useFinishFirst((started || !!attemptInfo?.in_progress_attempt_id) && !submitted);
  // Before the quiz's start date the API answers 403 not_open_yet.
  const [notOpen, setNotOpen] = useState<{ title: string; opensAt: string | null } | null>(null);

  useEffect(() => {
    if (!quizId || !userId) return;
    // Never while an attempt is on screen: its questions and answers live here.
    if (startedRef.current) return;
    let stale = false;
    const fetchData = async () => {
      setLoading(true);
      setLoadFailed(false);
      setLocked(false);
      try {
        const [quizRes, attemptsRes] = await Promise.all([
          fetch(`/api/quizzes/${quizId}`, { headers: authHeader() }),
          fetch(`/api/quizzes/${quizId}/attempts`, { headers: authHeader() }),
        ]);
        if (stale || startedRef.current) return;
        if (quizRes.status === 403) {
          const body = await quizRes.json().catch(() => ({}));
          if (body?.code === "not_open_yet") {
            setNotOpen({ title: String(body.title ?? ""), opensAt: body.opensAt ?? null });
            return;
          }
          if (body?.code === "locked") {
            setLocked(true);
            return;
          }
        }
        if (!quizRes.ok) throw new Error(t("student.quiz.loadFailed"));
        const quizData = await quizRes.json();
        if (stale || startedRef.current) return;
        setQuiz({ ...quizData, questions: (quizData.questions ?? []).map(normalizeQuestion) });
        if (attemptsRes.ok) {
          const attemptsData = await attemptsRes.json();
          setAttemptInfo(attemptsData);
        }
      } catch {
        if (stale) return;
        setLoadFailed(true);
        toast.error(t("student.quiz.loadFailed"));
      } finally {
        if (!stale) setLoading(false);
      }
    };
    fetchData();
    return () => {
      stale = true;
    };
  }, [quizId, userId, reloadKey, authHeader]);

  // Connection state: shown while answering, and a dropped connection
  // re-saves as soon as it comes back.
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  // In-app navigation mid-quiz (top-bar back arrow, a menu link) asks first
  // too: answers are saved, but the timer keeps running. The click is held
  // and replayed if the student chooses to leave.
  const [leaveTarget, setLeaveTarget] = useState<HTMLElement | null>(null);
  const leaveBypass = useRef(false);
  useEffect(() => {
    if (!started || submitted) return;
    const onClick = (e: MouseEvent) => {
      if (leaveBypass.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const el = e.target instanceof Element ? e.target : null;
      if (!el) return;
      const back = el.closest<HTMLElement>('[data-testid="header-back"]');
      const link = el.closest<HTMLAnchorElement>("a[href]");
      let target: HTMLElement | null = back;
      if (!target && link && link.target !== "_blank" && !link.hasAttribute("download")) {
        const url = new URL(link.href, window.location.href);
        if (url.origin === window.location.origin && url.pathname !== window.location.pathname) target = link;
      }
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      setLeaveTarget(target);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [started, submitted]);

  const confirmLeave = () => {
    const el = leaveTarget;
    setLeaveTarget(null);
    if (!el) return;
    leaveBypass.current = true;
    try {
      el.click();
    } finally {
      leaveBypass.current = false;
    }
  };

  // Leaving the page mid-quiz (closing the tab, reloading) asks first. The
  // answers are saved either way, but the timer keeps running.
  useEffect(() => {
    if (!started || submitted) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [started, submitted]);

  // Handing in. Answers true when the attempt is handed in (now, or already).
  const submittingRef = useRef(false);
  const submitQuiz = useCallback(
    async (currentAnswers: Record<string, string>, opts: { quiet?: boolean } = {}): Promise<boolean> => {
      if (!quizId || !attemptId || submittingRef.current) return false;
      submittingRef.current = true;
      setConfirmOpen(false);
      setSubmitting(true);
      try {
        const res = await fetch(`/api/quizzes/${quizId}/attempts/${attemptId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", ...authHeader() },
          body: JSON.stringify({ answers: currentAnswers }),
        });
        if (res.status === 409) {
          const body = await res.json().catch(() => ({}));
          // Only "already handed in" ends the attempt here. Any other 409
          // (the account moved to another school in another tab, for one)
          // used to be read as that too, and the answers kept on this device
          // were thrown away though nothing had been handed in.
          if (body?.code !== "already_submitted") throw new Error(t("student.quiz.submitFailed"));
          // Another tab, or the time ran out and the server handed in the saved answers.
          setResult({ release_scores_immediately: false, show_results_immediately: false, question_results: [] });
          setSubmitted(true);
          refreshAfterOwnWork(queryClient);
          writeLocalAnswers(attemptId, null);
          toast.info(t("student.quiz.alreadySubmitted"));
          return true;
        }
        if (!res.ok) throw new Error(t("student.quiz.submitFailed"));
        const data = await res.json();
        setResult(normalizeResult(data));
        setSubmitted(true);
        refreshAfterOwnWork(queryClient);
        writeLocalAnswers(attemptId, null);
        toast.success(t("student.quiz.submittedToast"));
        return true;
      } catch {
        // Nothing is lost: the answers stay here and on the server.
        if (!opts.quiet) toast.error(navigator.onLine === false ? t("student.quiz.submitOffline") : t("student.quiz.submitFailed"));
        return false;
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
    },
    [quizId, attemptId, authHeader, queryClient]
  );

  // Autosave: answers are saved on the server a moment after each change,
  // so a reload, a closed tab or a dropped connection resumes the attempt
  // with them (and a timed attempt is graded from them when time runs out).
  // A copy is also kept on this device in case the connection is down.
  //
  // One save at a time, always of the newest answers: two saves in flight
  // could land in the wrong order and leave an older answer on the server.
  // A save that fails is tried again by itself (it used to wait for the next
  // answer, which on the last question never came).
  const saver = useRef<{ busy: boolean; saved: string; retry: ReturnType<typeof setTimeout> | null; fails: number; stopped: boolean }>({
    busy: false,
    saved: "",
    retry: null,
    fails: 0,
    stopped: false,
  });
  const pushAnswers = useCallback(
    async (keepalive = false): Promise<void> => {
      const st = saver.current;
      if (!quizId || !attemptId || st.busy || st.stopped) return;
      if (st.retry) {
        clearTimeout(st.retry);
        st.retry = null;
      }
      const body = JSON.stringify({ answers: answersRef.current });
      if (body === st.saved) return;
      if (navigator.onLine === false) {
        setSaveState("error");
        return;
      }
      st.busy = true;
      setSaveState("saving");
      let okSave = false;
      try {
        const res = await fetch(`/api/quizzes/${quizId}/attempts/${attemptId}/answers`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", ...authHeader() },
          body,
          keepalive,
        });
        okSave = res.ok;
        if (res.ok) st.saved = body;
        else if (res.status === 409) {
          const b = await res.json().catch(() => ({}));
          // Handed in already, or past the time limit: no save will ever be taken again.
          if (b?.code === "already_submitted" || b?.code === "time_up") st.stopped = true;
        }
      } catch {
        okSave = false;
      } finally {
        st.busy = false;
      }
      if (okSave) {
        st.fails = 0;
        setSaveState("saved");
        // Answers changed while that save was on its way.
        if (JSON.stringify({ answers: answersRef.current }) !== st.saved) void pushAnswers();
        // The server has them all: the copy here is only for what it doesn't
        // have. Left behind, it went on top of newer answers given on another device.
        else writeLocalAnswers(attemptId, null);
        return;
      }
      setSaveState("error");
      if (st.stopped) return;
      // It may have arrived all the same: what the server has isn't known now,
      // so an answer changed back is sent again, not taken for saved.
      st.saved = "";
      st.fails += 1;
      st.retry = setTimeout(() => void pushAnswers(), Math.min(30000, 2000 * 2 ** Math.min(st.fails - 1, 4)));
    },
    [quizId, attemptId, authHeader]
  );
  useEffect(() => {
    if (!started || submitted || !attemptId) return;
    if (JSON.stringify({ answers }) === saver.current.saved) {
      writeLocalAnswers(attemptId, null);
      setSaveState((v) => (v === "error" ? "saved" : v));
      return;
    }
    writeLocalAnswers(attemptId, answers);
    if (!online) {
      setSaveState("error");
      return;
    }
    const timer = setTimeout(() => void pushAnswers(), 1200);
    return () => clearTimeout(timer);
  }, [answers, started, submitted, attemptId, online, pushAnswers]);
  // Leaving the tab or locking the phone: save now, don't wait for the pause.
  useEffect(() => {
    if (!started || submitted || !attemptId) return;
    const flush = () => {
      if (document.visibilityState === "hidden") void pushAnswers(true);
    };
    const onHide = () => void pushAnswers(true);
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("pagehide", onHide);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("pagehide", onHide);
    };
  }, [started, submitted, attemptId, pushAnswers]);
  useEffect(
    () => () => {
      if (saver.current.retry) clearTimeout(saver.current.retry);
    },
    []
  );

  // The countdown reads the clock; it does not count its own ticks. Counting
  // one-second timers lost time whenever a timer was late or dropped: every
  // keystroke restarted it, and a hidden tab or a locked phone froze it, so
  // the page showed minutes the server no longer allowed and the answers
  // typed in them were thrown away.
  useEffect(() => {
    if (!started || submitted || deadlineAt === null) return;
    const tick = () => setTimeLeft(Math.max(0, Math.ceil((deadlineAt - Date.now()) / 1000)));
    tick();
    const timer = setInterval(tick, 500);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    window.addEventListener("pageshow", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
      window.removeEventListener("pageshow", tick);
    };
  }, [started, submitted, deadlineAt]);

  useEffect(() => {
    if (!started || submitted || timeLeft === null) return;
    if (timeLeft <= 0) {
      if (!timeUp) {
        toast.warning(t("student.quiz.timeUp"));
        setTimeUp(true);
      }
      return;
    }
    if (timeLeft <= 60 && !warned.current.one) {
      warned.current.one = true;
      toast.warning(t("student.quiz.oneMinuteLeft"));
    } else if (timeLeft <= 300 && timeLeft > 60 && !warned.current.five) {
      warned.current.five = true;
      toast.warning(t("student.quiz.fiveMinutesLeft"));
    }
  }, [started, submitted, timeLeft, timeUp]);

  // Time is up: hand in what is on the page. If that fails (no connection,
  // a server error) try again after 3, 6, 12 ... up to 30 seconds, and at
  // once when the connection comes back. It used to try again immediately,
  // for ever, with two error messages each time.
  useEffect(() => {
    if (!timeUp || submitted) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let tries = 0;
    const attempt = async () => {
      if (stop) return;
      if (timer) clearTimeout(timer);
      timer = null;
      if (navigator.onLine !== false) {
        const done = await submitQuiz(answersRef.current, { quiet: true });
        if (done || stop) return;
        tries += 1;
      }
      timer = setTimeout(attempt, Math.min(30000, 3000 * 2 ** Math.min(tries, 4)));
    };
    const onOnline = () => void attempt();
    window.addEventListener("online", onOnline);
    void attempt();
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener("online", onOnline);
    };
  }, [timeUp, submitted, submitQuiz]);

  const { quizzes_take: mayTake } = useMyFeatures();
  const startQuiz = async () => {
    if (!quizId || !userId || startingQuiz) return;
    setStartingQuiz(true);
    try {
      const res = await fetch(`/api/quizzes/${quizId}/attempts`, {
        method: "POST",
        headers: authHeader(),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(
          body?.code === "attempt_limit"
            ? t("student.quiz.noAttemptsLeft")
            : body?.code === "not_open_yet"
            ? t("assignment.schedule.quizLockedUntil", { date: formatScheduleDate(body.opensAt) })
            : body?.code === "no_questions"
            ? t("student.quiz.noQuestions")
            : res.status === 403
            ? t("student.quiz.locked")
            : t("student.quiz.startFailed")
        );
      }
      const data = await res.json();
      const id: string = data.id || data.attempt_id;
      setAttemptId(id);
      // Resuming: the answers saved so far come back with the attempt. Any
      // answered on this device while offline (never reached the server)
      // are put back on top.
      const server =
        data.answers && typeof data.answers === "object"
          ? Object.fromEntries(Object.entries(data.answers).map(([k, v]) => [k, String(v)]))
          : {};
      const local = id ? readLocalAnswers(id) : {};
      const merged = { ...server, ...Object.fromEntries(Object.entries(local).filter(([, v]) => isAnswered(v))) };
      if (Object.keys(merged).length) setAnswers(merged);
      // The attempt carries its own question set (fixed questions plus any
      // drawn at random from a question bank for this attempt only).
      if (Array.isArray(data.questions)) {
        setQuiz((prev) => (prev ? { ...prev, questions: data.questions.map(normalizeQuestion) } : prev));
      }
      saver.current = { busy: false, saved: JSON.stringify({ answers: server }), retry: null, fails: 0, stopped: false };
      startedRef.current = true;
      setStarted(true);
      // The clock runs from when the attempt started on the server, so
      // reloading doesn't give the student a fresh time limit; and it is
      // measured on the server's clock, whatever this device's says.
      if (data.deadline) {
        const serverNow = Date.parse(data.server_time ?? "");
        const left = Date.parse(data.deadline) - (Number.isFinite(serverNow) ? serverNow : Date.now());
        setDeadlineAt(Date.now() + left);
        setTimeLeft(Math.max(0, Math.ceil(left / 1000)));
      } else if (quiz?.time_limit_minutes) {
        setDeadlineAt(Date.now() + quiz.time_limit_minutes * 60000);
        setTimeLeft(quiz.time_limit_minutes * 60);
      }
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t("student.quiz.startFailed"));
    } finally {
      setStartingQuiz(false);
    }
  };

  const handleAnswer = (questionId: string, value: string) => {
    if (timeUp) return; // the time is over: what is on the page is being handed in
    setAnswers((prev) => ({ ...prev, [questionId]: value }));
  };

  const goTo = (idx: number) => {
    setCurrentIndex(idx);
    // Keep the new question's text in view on a phone.
    requestAnimationFrame(() => questionTop.current?.scrollIntoView({ block: "nearest" }));
  };

  const backLink = (
    <div className="pb-2">
      <Link href="/dashboard/student/quizzes" className="inline-flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        {t("student.quiz.backToQuizzes")}
      </Link>
    </div>
  );

  if (loading) {
    return (
      <StudentLayout>
        {backLink}
        <div className="max-w-3xl mx-auto space-y-6" aria-busy="true">
          <Skeleton className="h-10 w-2/3" />
          <Skeleton className="h-48 w-full rounded-xl" />
        </div>
      </StudentLayout>
    );
  }

  if (notOpen) {
    return (
      <StudentLayout>
        {backLink}
        <div className="max-w-3xl mx-auto py-6 sm:py-12 space-y-4" data-testid="quiz-not-open">
          {notOpen.title && <h1 className="text-2xl font-bold text-foreground break-words">{notOpen.title}</h1>}
          <NotOpenYetNotice opensAt={notOpen.opensAt} kind="quiz" />
        </div>
      </StudentLayout>
    );
  }

  if (locked) {
    return (
      <StudentLayout>
        {backLink}
        <div className="max-w-3xl mx-auto py-6 sm:py-12 space-y-4 text-center" data-testid="quiz-locked">
          <AlertTriangle className="h-10 w-10 text-muted-foreground mx-auto" aria-hidden="true" />
          <p className="text-muted-foreground">{t("student.quiz.locked")}</p>
        </div>
      </StudentLayout>
    );
  }

  if (!quiz) {
    return (
      <StudentLayout>
        {backLink}
        <div className="max-w-3xl mx-auto py-16 text-center">
          <FileQuestion className="h-12 w-12 text-muted-foreground mx-auto mb-4" aria-hidden="true" />
          <h1 className="text-xl font-semibold">{loadFailed ? t("student.quiz.loadFailed") : t("student.quiz.notFound")}</h1>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {loadFailed && (
              <Button onClick={() => setReloadKey((k) => k + 1)}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" /> {t("common.retry")}
              </Button>
            )}
            <Button variant="outline" asChild>
              <Link href="/dashboard/student/quizzes">{t("student.quiz.backToQuizzes")}</Link>
            </Button>
          </div>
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
    // Written answers without a mark yet: the points so far are no result.
    const waiting = result.needs_manual_grading === true;
    const passed = !waiting && percentage != null && percentage >= (quiz?.passing_score ?? 70);

    return (
      <StudentLayout>
        {backLink}
        <div className="max-w-3xl mx-auto space-y-6">
          <div className="text-center py-6 sm:py-8" role="status" aria-live="polite">
            <div
              className={cn(
                "h-20 w-20 rounded-full flex items-center justify-center mx-auto mb-4",
                showScore && !waiting
                  ? passed
                    ? "bg-success/10 "
                    : "bg-warning/10 "
                  : "bg-primary/10"
              )}
              aria-hidden="true"
            >
              {showScore && !waiting ? (
                passed ? (
                  <Award className="h-10 w-10 text-success" />
                ) : (
                  <AlertTriangle className="h-10 w-10 text-warning" />
                )
              ) : (
                <CheckCircle2 className="h-10 w-10 text-primary" />
              )}
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-foreground">{t("student.quiz.submittedTitle")}</h1>
            <p className="text-muted-foreground mt-2 break-words">{quiz.title}</p>

            {showScore && waiting && result.score != null ? (
              <div className="mt-6 space-y-3" data-testid="quiz-result-waiting">
                <Badge variant="secondary" className="text-sm px-4 py-1">{t("common.quizWaiting")}</Badge>
                <p className="text-lg text-muted-foreground">{t("student.quiz.pointsSoFar", { score: result.score, max: result.max_score })}</p>
              </div>
            ) : showScore && result.score != null ? (
              <div className="mt-6 space-y-3">
                <div className="text-5xl font-black text-foreground tabular-nums">{percentage}%</div>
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
            {result.submitted_late && (
              <p className="text-sm text-destructive mt-3" role="status" data-testid="quiz-late-note">
                {t("student.quiz.submittedLate")}
              </p>
            )}
            {result.needs_manual_grading && (
              <p className="text-sm text-muted-foreground mt-3" data-testid="quiz-manual-note">
                {t("student.quiz.manualGradingNote")}
              </p>
            )}
          </div>

          {showScore && (
            <QuizReview questions={quiz.questions} answers={answers} results={result.question_results ?? []} limited={quiz.attempt_limit != null} />
          )}

          <div className="flex flex-wrap justify-center gap-2">
            <Button asChild>
              <Link href="/dashboard/student">{t("student.backToDashboard")}</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href="/dashboard/student/quizzes">{t("student.quiz.backToQuizzes")}</Link>
            </Button>
          </div>
        </div>
      </StudentLayout>
    );
  }

  if (!started) {
    const reason = laptopReason(quiz);
    return (
      <StudentLayout>
        {backLink}
        <div className="max-w-2xl mx-auto space-y-4 sm:py-4">
          {reason && hasRemainingAttempts && <DesktopSuggestion id={`quiz:${quiz.id}`} reason={reason} />}

          <Card>
            <CardContent className="p-5 sm:p-8 space-y-5 sm:space-y-6">
              <div className="flex items-start gap-3 sm:gap-4">
                <div className="h-12 w-12 sm:h-14 sm:w-14 rounded-xl bg-primary/10 flex items-center justify-center shrink-0" aria-hidden="true">
                  <FileQuestion className="h-6 w-6 sm:h-7 sm:w-7 text-primary" />
                </div>
                <div className="min-w-0">
                  <h1 className="text-xl sm:text-2xl font-bold text-foreground break-words">{quiz.title}</h1>
                  {quiz.description && (
                    <p className="text-muted-foreground mt-1 break-words">{quiz.description}</p>
                  )}
                </div>
              </div>

              <dl className="grid grid-cols-3 gap-2 sm:gap-4">
                <div className="bg-muted/40 rounded-xl p-3 sm:p-4 text-center">
                  <dd className="text-xl sm:text-2xl font-bold text-foreground tabular-nums">
                    {(quiz.question_count ?? quiz.questions?.length ?? 0) + (quiz.random_question_count ?? 0)}
                  </dd>
                  <dt className="text-xs text-muted-foreground mt-0.5">{t("student.quiz.questions")}</dt>
                </div>
                <div className="bg-muted/40 rounded-xl p-3 sm:p-4 text-center">
                  <dd className="text-xl sm:text-2xl font-bold text-foreground tabular-nums">
                    {quiz.time_limit_minutes ? t("student.quiz.minutesShort", { n: quiz.time_limit_minutes }) : t("common.none")}
                  </dd>
                  <dt className="text-xs text-muted-foreground mt-0.5">{t("student.quiz.timeLimit")}</dt>
                </div>
                <div className="bg-muted/40 rounded-xl p-3 sm:p-4 text-center">
                  <dd className="text-xl sm:text-2xl font-bold text-foreground tabular-nums">
                    {quiz.attempt_limit ?? t("student.quiz.unlimited")}
                  </dd>
                  <dt className="text-xs text-muted-foreground mt-0.5">{t("student.quiz.attemptsAllowed")}</dt>
                </div>
              </dl>

              {attemptInfo && attemptInfo.attempts_used > 0 && (
                <div className="flex items-start gap-2 text-sm text-muted-foreground bg-muted/40 rounded-lg px-4 py-3">
                  <AlertTriangle className="h-4 w-4 text-warning shrink-0 mt-0.5" aria-hidden="true" />
                  <p>
                    {t("student.quiz.usedAttempts", { count: attemptInfo.attempts_used })}
                    {attemptInfo.remaining_attempts != null &&
                      ` ${t("student.quiz.remaining", { count: attemptInfo.remaining_attempts })}`}
                  </p>
                </div>
              )}

              {lastScored && (
                <div className="flex items-center gap-2 text-sm bg-muted/40 rounded-lg px-4 py-3" data-testid="quiz-last-score">
                  <Award className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                  {lastScored.waiting_for_mark
                    ? `${t("common.quizWaiting")}. ${t("student.quiz.pointsSoFar", { score: lastScored.earned_points, max: lastScored.total_points })}`
                    : t("student.quiz.lastScore", { score: lastScored.earned_points, max: lastScored.total_points })}
                </div>
              )}

              {quiz.time_limit_minutes && (
                <div className="flex items-start gap-2 text-sm text-warning bg-warning/10 rounded-lg px-4 py-3">
                  <Clock className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <p>
                    {t("student.quiz.timerWarning", { count: quiz.time_limit_minutes })}
                  </p>
                </div>
              )}

              {hasRemainingAttempts && (
                <p className="flex items-start gap-2 text-sm text-muted-foreground">
                  <Save className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  {t("student.quiz.autosaveNote")}
                </p>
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
              ) : !mayTake && !resumable ? (
                <p className="text-center text-sm text-muted-foreground" data-testid="quiz-view-only">{t("permissions.viewOnly")}</p>
              ) : (
                <Button
                  onClick={startQuiz}
                  size="lg"
                  className="w-full min-h-12 text-base"
                  disabled={startingQuiz}
                >
                  {startingQuiz ? t("student.quiz.starting") : resumable ? t("student.quiz.resume") : t("student.quiz.start")}
                </Button>
              )}
            </CardContent>
          </Card>

          {attemptInfo?.review && (
            <QuizReview
              questions={attemptInfo.review.questions.map(normalizeQuestion)}
              answers={Object.fromEntries(attemptInfo.review.results.map((r) => [r.question_id, r.submitted_answer == null ? "" : String(r.submitted_answer)]))}
              results={attemptInfo.review.results}
              limited
            />
          )}
        </div>
      </StudentLayout>
    );
  }

  const questions = quiz.questions ?? [];
  const currentQuestion = questions[currentIndex];
  const answeredCount = questions.filter((q) => isAnswered(answers[q.id])).length;
  const unanswered = questions.length - answeredCount;
  const progress = questions.length > 0 ? (answeredCount / questions.length) * 100 : 0;
  const isLast = currentIndex >= questions.length - 1;

  const saveLabel = !online
    ? t("student.quiz.offlineSaved")
    : saveState === "saving"
    ? t("student.quiz.saving")
    : saveState === "saved"
    ? t("student.quiz.saved")
    : saveState === "error"
    ? t("student.quiz.saveFailed")
    : "";

  const navButton = (idx: number, size: "sm" | "lg") => {
    const q = questions[idx];
    const answered = isAnswered(answers[q.id]);
    return (
      <button
        key={q.id}
        type="button"
        onClick={() => goTo(idx)}
        aria-current={idx === currentIndex ? "step" : undefined}
        aria-label={t(answered ? "student.quiz.goToAnswered" : "student.quiz.goToUnanswered", { n: idx + 1 })}
        className={cn(
          "rounded-md text-xs font-medium transition-colors border shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
          size === "lg" ? "h-10 w-10 text-sm" : "h-8 w-8",
          idx === currentIndex
            ? "bg-primary text-primary-foreground border-primary"
            : answered
            ? "bg-success/10 text-success border-success/30"
            : "bg-background border-border hover:bg-muted/50"
        )}
      >
        {idx + 1}
      </button>
    );
  };

  return (
    <StudentLayout focus>
      <div data-not-kept="" className="max-w-3xl mx-auto space-y-4 pb-24 sm:pb-0">
        {/* Status bar: stays under the top bar (as high as in StudentLayout, notch included) while scrolling a long question. */}
        <div className="sticky top-[calc(3.5rem+env(safe-area-inset-top,0px))] z-10 -mx-4 px-4 py-2 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/85 border-b sm:static sm:mx-0 sm:px-0 sm:border-0 sm:bg-transparent sm:backdrop-blur-none">
          <div className="flex items-center justify-between gap-3">
            <div className="flex-1 min-w-0">
              <h1 className="font-semibold text-foreground truncate">{quiz.title}</h1>
              <div className="flex items-center gap-2 mt-1">
                <span className="text-xs text-muted-foreground whitespace-nowrap">
                  {t("student.quiz.answered", { done: answeredCount, total: questions.length })}
                </span>
                <Progress value={progress} className="h-1.5 w-20 sm:w-24" aria-label={t("student.quiz.answered", { done: answeredCount, total: questions.length })} />
              </div>
            </div>
            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              <span
                className={cn("hidden sm:inline text-xs", saveState === "error" || !online ? "text-destructive" : "text-muted-foreground")}
                aria-live="polite"
                data-testid="quiz-save-state"
              >
                {saveLabel}
              </span>
              {timeLeft !== null && <TimerDisplay seconds={timeLeft} />}
              <Button
                onClick={() => setConfirmOpen(true)}
                disabled={submitting}
                size="sm"
                className="hidden sm:inline-flex"
              >
                {submitting ? t("student.quiz.submitting") : t("student.quiz.submit")}
              </Button>
            </div>
          </div>
          {timeUp && (
            <p className="mt-1.5 flex items-center gap-1.5 text-sm font-medium text-destructive" role="alert" data-testid="quiz-time-up">
              <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
              {t("student.quiz.timeUpSending")}
            </p>
          )}
          {/* Phones: save state + jump to any question */}
          <div className="sm:hidden">
            {(saveState === "error" || !online) && (
              <p className="mt-1.5 flex items-center gap-1.5 text-xs text-destructive" role="status">
                {online ? <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> : <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />}
                {saveLabel}
              </p>
            )}
            {questions.length > 1 && (
              <nav aria-label={t("student.quiz.questions")} className="mt-2 -mx-4 px-4 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]">
                {questions.map((_, idx) => navButton(idx, "lg"))}
              </nav>
            )}
          </div>
        </div>

        <div className="flex gap-4">
          <aside className="hidden sm:flex flex-col gap-2 shrink-0 w-44">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide px-1">
              {t("student.quiz.questions")}
            </p>
            <nav aria-label={t("student.quiz.questions")} className="grid grid-cols-4 gap-1.5">
              {questions.map((_, idx) => navButton(idx, "sm"))}
            </nav>
          </aside>

          <div className="flex-1 min-w-0" ref={questionTop}>
            {currentQuestion ? (
              <Card>
                <CardContent className="p-4 sm:p-6 space-y-5 sm:space-y-6">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                        {t("student.quiz.questionOf", { n: currentIndex + 1, total: questions.length })}
                      </span>
                      <Badge variant="secondary" className="text-xs shrink-0">
                        {t("student.assignments.pts", { count: currentQuestion.points })}
                      </Badge>
                    </div>
                    <h2 id={`q-${currentQuestion.id}-text`} className="text-lg font-medium text-foreground leading-relaxed break-words whitespace-pre-wrap">
                      {currentQuestion.question_text}
                    </h2>
                  </div>

                  <div role="group" aria-labelledby={`q-${currentQuestion.id}-text`}>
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
                      aria-labelledby={`q-${currentQuestion.id}-text`}
                      className="w-full min-h-[200px] sm:min-h-[160px] p-4 rounded-xl border-2 border-border bg-background resize-y focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary text-base sm:text-sm"
                      placeholder={t("student.quiz.essayPlaceholder")}
                      value={answers[currentQuestion.id] ?? ""}
                      onChange={(e) => handleAnswer(currentQuestion.id, e.target.value)}
                    />
                  )}

                  {currentQuestion.question_type === "short_answer" && (
                    <textarea
                      aria-labelledby={`q-${currentQuestion.id}-text`}
                      className="w-full min-h-[96px] sm:min-h-[80px] p-4 rounded-xl border-2 border-border bg-background resize-y focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary text-base sm:text-sm"
                      placeholder={t("student.quiz.answerPlaceholder")}
                      value={answers[currentQuestion.id] ?? ""}
                      onChange={(e) => handleAnswer(currentQuestion.id, e.target.value)}
                    />
                  )}

                  {currentQuestion.question_type === "fill_blank" && (
                    <input
                      type="text"
                      aria-labelledby={`q-${currentQuestion.id}-text`}
                      className="w-full p-4 rounded-xl border-2 border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary text-base sm:text-sm"
                      placeholder={t("student.quiz.blankPlaceholder")}
                      value={answers[currentQuestion.id] ?? ""}
                      onChange={(e) => handleAnswer(currentQuestion.id, e.target.value)}
                    />
                  )}
                  </div>

                  {isLast && unanswered > 0 && (
                    <p className="flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-sm text-warning" role="status" data-testid="quiz-unanswered-note">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                      {t("student.quiz.unansweredNote", { count: unanswered })}
                    </p>
                  )}

                  {/* Tablets / computers: actions under the question */}
                  <div className="hidden sm:flex items-center justify-between pt-2 border-t border-border">
                    <Button
                      variant="outline"
                      onClick={() => goTo(Math.max(0, currentIndex - 1))}
                      disabled={currentIndex === 0}
                    >
                      <ChevronLeft className="mr-1 h-4 w-4" aria-hidden="true" />
                      {t("common.previous")}
                    </Button>
                    {!isLast ? (
                      <Button
                        variant="outline"
                        onClick={() => goTo(Math.min(questions.length - 1, currentIndex + 1))}
                      >
                        {t("common.next")}
                        <ChevronRight className="ml-1 h-4 w-4" aria-hidden="true" />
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

      {/* Phones: Previous / Next (or Submit) always within thumb reach. */}
      {currentQuestion && (
        <div className="sm:hidden fixed inset-x-0 bottom-0 z-30 border-t bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/85 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]" data-testid="quiz-action-bar">
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              className="min-h-12 min-w-0 flex-1"
              onClick={() => goTo(Math.max(0, currentIndex - 1))}
              disabled={currentIndex === 0}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              {t("common.previous")}
            </Button>
            {!isLast ? (
              <Button className="min-h-12 min-w-0 flex-1" onClick={() => goTo(Math.min(questions.length - 1, currentIndex + 1))}>
                {t("common.next")}
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            ) : (
              <Button className="min-h-12 min-w-0 flex-1" onClick={() => submitQuiz(answers)} disabled={submitting}>
                {submitting ? t("student.quiz.submitting") : t("student.quiz.submit")}
              </Button>
            )}
          </div>
          {!isLast && (
            <button
              type="button"
              onClick={() => setConfirmOpen(true)}
              className="mt-1 w-full min-h-10 text-sm font-medium text-muted-foreground underline-offset-4 hover:underline"
            >
              {t("student.quiz.finishEarly")}
            </button>
          )}
        </div>
      )}

      <AlertDialog open={!!leaveTarget} onOpenChange={(v) => !v && setLeaveTarget(null)}>
        <AlertDialogContent data-testid="quiz-leave-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("student.quiz.leaveTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("student.quiz.leaveBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("student.quiz.keepWorking")}</AlertDialogCancel>
            <AlertDialogAction onClick={confirmLeave}>{t("student.quiz.leave")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("student.quiz.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("student.quiz.answered", { done: answeredCount, total: questions.length })}
              {unanswered > 0 && <> · <strong className="text-warning">{t("student.quiz.confirmUnanswered", { count: unanswered })}</strong></>}
              {" "}{t("student.quiz.confirmBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("student.quiz.keepWorking")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => submitQuiz(answers)} disabled={submitting}>
              {t("student.quiz.submit")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </StudentLayout>
  );
}
