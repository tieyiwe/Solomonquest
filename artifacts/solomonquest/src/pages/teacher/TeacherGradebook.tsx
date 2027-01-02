import { useMyFeatures } from "@/lib/roleFeatures";
import { StudentsWhoLeft } from "@/components/gradebook/StudentsWhoLeft";
import { pressable } from "@/lib/pressable";
import { downloadCsv } from "@/lib/csv";
import { useState, useCallback, useEffect, useRef } from "react";
import { Link } from "wouter";
import { fetchSubmissionFileUrl, fileNameFromUrl, openFreshLink, urlPathname } from "@/lib/privateFiles";
import { TeacherLayout } from "@/components/layout/TeacherLayout";
import {
  useGetMyCourses,
  useListAssignments,
  useGetCourseStudents,
  useListSubmissions,
  useGradeSubmission,
} from "@workspace/api-client-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { authedApi } from "@/lib/authedApi";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import {
  BookOpen,
  ClipboardList,
  Users,
  TrendingUp,
  ArrowLeft,
  ArrowRight,
  AlertCircle,
  Download,
  CheckCircle2,
  Clock,
  FileText,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { loadFailed } from "@/lib/okJson";
import { EmptyState, LoadFailed } from "@/components/common/States";
import { HelpLink } from "@/help/components/HelpLink";
import { isScheduled, formatScheduleDate } from "@/components/assignments/Schedule";
import { KeptRubricScores, markedMeanwhile, refusedBecause, refreshGraded, refreshSubmissions, sendMark } from "@/lib/gradesChanged";
import { QuizzesWaiting } from "@/components/quiz/QuizzesWaiting";
import { t } from "@/i18n";
import { MessagePersonButton } from "@/components/chat/MessagePerson";

// ── Types ─────────────────────────────────────────────────────────────────────

interface RubricCriterion {
  id: string;
  name: string;
  maxPoints: number;
}

interface CellSelection {
  studentId: string;
  studentName: string;
  assignmentId: string;
  assignmentTitle: string;
  pointsPossible: number | null;
  submissionId: string | null;
  currentGrade: number | null;
  currentFeedback: string | null;
  gradedAt: string | null;
  content: string | null;
  fileUrl: string | null;
  rubric: RubricCriterion[] | null;
  currentRubricScores: Record<string, { score: number }> | null;
  /** Late-work info: the grade input edits the raw (pre-penalty) score. */
  submittedLate?: boolean;
  daysLate?: number;
  latePenaltyPercent?: number;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function getInitials(firstName?: string | null, lastName?: string | null) {
  return `${firstName?.[0] || ""}${lastName?.[0] || ""}`.toUpperCase() || "S";
}

function gradeColor(pct: number | null) {
  if (pct == null) return "text-muted-foreground";
  if (pct >= 90) return "text-success font-semibold";
  if (pct >= 70) return "text-primary font-semibold";
  if (pct >= 60) return "text-warning font-semibold";
  return "text-destructive font-semibold";
}

function exportCSV(
  students: { id: string; firstName?: string | null; lastName?: string | null; email?: string | null }[],
  assignments: { id: string; title: string; pointsPossible?: number | null }[],
  submissionMap: Record<string, Record<string, { grade: number | null }>>,
  courseAverages: Map<string, number | null>,
  quizzesWaiting: Map<string, number>
) {
  // The school decides whether teachers see students' e-mail addresses: no empty column then.
  const withEmail = students.some((s) => s.email);
  // Not in the average until they are marked.
  const withWaiting = students.some((s) => quizzesWaiting.get(s.id));
  const headers = [t("common.roles.student"), ...(withEmail ? [t("teacher.gradebook.email")] : []), ...assignments.map((a) => a.title), t("teacher.gradebook.averagePct"), ...(withWaiting ? [t("teacher.gradebook.quizzesWaitingCol")] : [])];
  const rows = students.map((s) => {
    const grades = assignments.map((a) => submissionMap[s.id]?.[a.id]?.grade ?? null);
    const avg = courseAverages.get(s.id) ?? null;
    return [
      `${s.firstName || ""} ${s.lastName || ""}`.trim(),
      ...(withEmail ? [s.email || ""] : []),
      ...grades.map((g, i) => {
        const max = assignments[i].pointsPossible;
        if (g == null) return "";
        if (max) return `${g}/${max}`;
        return String(g);
      }),
      avg != null ? `${avg}%` : "",
      ...(withWaiting ? [String(quizzesWaiting.get(s.id) ?? 0)] : []),
    ];
  });

  downloadCsv("gradebook.csv", [headers, ...rows]);
}

// ── Side Panel ────────────────────────────────────────────────────────────────

function GradingPanel({
  selection,
  onClose,
  onSaved,
}: {
  selection: CellSelection | null;
  onClose: () => void;
  onSaved: (saved?: unknown) => void;
}) {
  const { assignments_grade: mayGrade } = useMyFeatures();
  const [grade, setGrade] = useState<string>("");
  const [feedback, setFeedback] = useState<string>("");
  const [rubricInputs, setRubricInputs] = useState<Record<string, string>>({});
  const [converting, setConverting] = useState(false);
  const gradeSubmission = useGradeSubmission();
  // When the mark this panel shows was given: someone else's newer one isn't replaced unseen.
  const seenGradedAt = useRef<string | null>(null);
  // Another cell may be open by the time an answer comes: it is about the one that was sent.
  const sent = selection?.submissionId;
  const openNow = useRef(sent);
  openNow.current = sent;
  const hasRubric = !!selection?.rubric && selection.rubric.length > 0;

  const convertPdfToDocx = async () => {
    if (!selection?.fileUrl) return;
    setConverting(true);
    try {
      const { supabase } = await import("@/lib/supabase");
      const { data: { session } } = await supabase.auth.getSession();
      // The file link is a signed URL that expires after an hour; get a
      // fresh one so a panel left open still converts.
      const freshUrl = selection.submissionId
        ? await fetchSubmissionFileUrl(selection.submissionId).catch(() => selection.fileUrl!)
        : selection.fileUrl;
      const pdfResp = await fetch(freshUrl);
      if (!pdfResp.ok) throw new Error(t("teacher.gradebook.fetchPdfError"));
      const pdfBlob = await pdfResp.blob();
      const filename = fileNameFromUrl(freshUrl, "submission.pdf");
      const formData = new FormData();
      formData.append("file", pdfBlob, filename);
      const resp = await fetch("/api/convert/pdf-to-docx", {
        method: "POST",
        headers: { Authorization: `Bearer ${session?.access_token}` },
        body: formData,
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error || t("teacher.gradebook.conversionFailed"));
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename.replace(/\.pdf$/i, ".docx");
      a.click();
      URL.revokeObjectURL(url);
      toast.success(t("teacher.gradebook.converted"));
    } catch (err: any) {
      toast.error(err.message || t("teacher.gradebook.convertError"));
    } finally {
      setConverting(false);
    }
  };

  // Reset grade/feedback/rubric inputs whenever the selected submission changes
  useEffect(() => {
    setGrade(selection?.currentGrade != null ? String(selection.currentGrade) : "");
    setFeedback(selection?.currentFeedback || "");
    seenGradedAt.current = selection?.gradedAt ?? null;
    const scores = selection?.currentRubricScores;
    setRubricInputs(
      scores
        ? Object.fromEntries(Object.entries(scores).map(([id, v]) => [id, String(v.score)]))
        : {}
    );
  }, [selection?.submissionId]); // eslint-disable-line react-hooks/exhaustive-deps

  const onError = (err: unknown) => {
    if (err instanceof KeptRubricScores) return;
    const theirs = markedMeanwhile(err);
    if (!theirs) {
      toast.error(refusedBecause(err) ?? t("teacher.gradebook.gradeSaveError"));
      // An answer that got lost may have been a mark that was saved: the table says.
      if (loadFailed(err)) onSaved();
      return;
    }
    // Said once, with the other mark; what was typed stays, and saving again replaces it.
    if (openNow.current === sent) seenGradedAt.current = theirs.gradedAt;
    toast.error(t("teacher.gradebook.markedMeanwhile", { grade: theirs.grade ?? "—" }));
    onSaved();
  };
  const onSuccess = (saved: unknown) => {
    if (openNow.current === sent) seenGradedAt.current = (saved as { gradedAt?: string | null } | undefined)?.gradedAt ?? null;
    toast.success(t("teacher.gradebook.gradeSaved"));
    onSaved(saved);
  };

  const rubricTotal = hasRubric
    ? selection!.rubric!.reduce((sum, c) => sum + (Number(rubricInputs[c.id]) || 0), 0)
    : null;
  const rubricMax = hasRubric ? selection!.rubric!.reduce((sum, c) => sum + c.maxPoints, 0) : null;

  const handleSave = () => {
    if (!selection?.submissionId) {
      toast.error(t("teacher.gradebook.noSubmissionToGrade"));
      return;
    }

    if (hasRubric) {
      const rubricScores: Record<string, number> = {};
      for (const c of selection!.rubric!) {
        // An empty box isn't a 0.
        const typed = (rubricInputs[c.id] ?? "").trim();
        const score = typed === "" ? NaN : Number(typed);
        if (!Number.isFinite(score) || score < 0 || score > c.maxPoints) {
          toast.error(t("teacher.gradebook.scoreRange", { name: c.name, max: c.maxPoints }));
          return;
        }
        rubricScores[c.id] = score;
      }
      void sendMark(gradeSubmission.mutateAsync, selection.submissionId, { rubricScores, feedback, seenGradedAt: seenGradedAt.current }).then(onSuccess, onError);
      return;
    }

    const numGrade = parseFloat(grade);
    if (isNaN(numGrade)) {
      toast.error(t("teacher.gradebook.enterValidGrade"));
      return;
    }
    if (numGrade < 0 || (selection.pointsPossible != null && numGrade > selection.pointsPossible)) {
      toast.error(t("teacher.gradebook.gradeRange", { max: selection.pointsPossible ?? "∞" }));
      return;
    }
    void sendMark(gradeSubmission.mutateAsync, selection.submissionId, { grade: numGrade, feedback, seenGradedAt: seenGradedAt.current }).then(onSuccess, onError);
  };

  const pct =
    grade !== "" && selection?.pointsPossible
      ? Math.round((parseFloat(grade) / selection.pointsPossible) * 100)
      : null;

  return (
    <Sheet open={!!selection} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full sm:max-w-lg flex flex-col gap-0 p-0">
        <SheetHeader className="px-6 py-4 border-b">
          <div className="flex items-start justify-between gap-3">
            <div>
              <SheetTitle className="text-base leading-tight">
                {selection?.assignmentTitle}
              </SheetTitle>
              <SheetDescription className="mt-0.5">
                {selection?.studentName}
                {selection?.pointsPossible != null && (
                  <span className="ml-2 text-xs">{t("teacher.gradebook.ptsPossible", { count: selection.pointsPossible })}</span>
                )}
              </SheetDescription>
            </div>
          </div>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {/* Submission content */}
          <div>
            <Label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2 block">
              {t("teacher.gradebook.submission")}
            </Label>
            {selection?.content ? (
              <div className="rounded-lg border bg-muted/30 p-4 text-sm whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
                {selection.content}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed p-6 text-center">
                <FileText className="h-6 w-6 mx-auto text-muted-foreground/50 mb-2" />
                <p className="text-sm text-muted-foreground">
                  {selection?.submissionId ? t("teacher.gradebook.noTextContent") : t("teacher.gradebook.noSubmissionYet")}
                </p>
              </div>
            )}
            {selection?.fileUrl && (
              <div className="mt-3 flex items-center gap-2">
                <a
                  href={selection.fileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => {
                    // Signed links expire; always open a fresh one.
                    const sid = selection.submissionId;
                    if (!sid) return;
                    e.preventDefault();
                    void openFreshLink(() => fetchSubmissionFileUrl(sid), selection.fileUrl);
                  }}
                  className="text-xs text-primary hover:underline flex items-center gap-1"
                >
                  <FileText className="h-3.5 w-3.5" />{" "}
                  {/\.pdf$/i.test(urlPathname(selection.fileUrl)) ? t("teacher.gradebook.viewPdf") : t("teacher.gradebook.openFile")}
                </a>
                {/* Every uploaded file opens; only PDFs convert to Word. Before,
                    a .docx/.jpg/.png hand-in had no link at all here. */}
                {/\.pdf$/i.test(urlPathname(selection.fileUrl)) && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={convertPdfToDocx}
                  disabled={converting}
                  className="ml-auto text-xs h-7 gap-1.5"
                >
                  <Download className="h-3.5 w-3.5" />
                  {converting ? t("teacher.gradebook.converting") : t("teacher.gradebook.convertToWord")}
                </Button>
                )}
              </div>
            )}
          </div>

          {selection?.submittedLate && (
            <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground">
              <span className="font-semibold">{t("teacher.gradebook.submittedLate")}</span>
              {selection.daysLate ? ` (${t("teacher.gradebook.days", { count: selection.daysLate })})` : ""}.{" "}
              {selection.latePenaltyPercent
                ? t("teacher.gradebook.latePenaltyHint", { pct: selection.latePenaltyPercent })
                : t("teacher.gradebook.latePenaltyAny")}
            </div>
          )}

          {/* Grade input — rubric-based when this assignment has one, else a single value */}
          {hasRubric ? (
            <div className="space-y-2">
              <Label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t("teacher.gradebook.rubric")}
              </Label>
              <div className="space-y-2">
                {selection!.rubric!.map((c) => (
                  <div key={c.id} className="flex items-center gap-3">
                    <span className="text-sm flex-1 truncate">{c.name}</span>
                    <Input aria-label={c.name}
                      type="number"
                      min={0}
                      max={c.maxPoints}
                      value={rubricInputs[c.id] ?? ""}
                      onChange={(e) => setRubricInputs((prev) => ({ ...prev, [c.id]: e.target.value }))}
                      placeholder="0"
                      className="w-20"
                      disabled={!selection?.submissionId}
                    />
                    <span className="text-xs text-muted-foreground w-16 shrink-0">/ {t("quiz.pts", { count: c.maxPoints })}</span>
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between pt-1 border-t">
                <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("teacher.gradebook.total")}</span>
                <span className={cn("text-sm", gradeColor(rubricMax ? Math.round((rubricTotal! / rubricMax) * 100) : null))}>
                  {rubricTotal} / {rubricMax}
                </span>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="grade-input" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t("teacher.gradebook.gradeNoun")}
              </Label>
              <div className="flex items-center gap-3">
                <Input
                  id="grade-input"
                  type="number"
                  value={grade}
                  onChange={(e) => setGrade(e.target.value)}
                  placeholder="0"
                  className="w-24"
                  min={0}
                  max={selection?.pointsPossible ?? undefined}
                  disabled={!selection?.submissionId}
                />
                {selection?.pointsPossible != null && (
                  <span className="text-sm text-muted-foreground">/ {selection.pointsPossible}</span>
                )}
                {pct != null && (
                  <span className={cn("text-sm ml-auto", gradeColor(pct))}>{pct}%</span>
                )}
              </div>
            </div>
          )}

          {/* Feedback */}
          <div className="space-y-2">
            <Label htmlFor="feedback-input" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {t("teacher.gradebook.feedback")}
            </Label>
            <Textarea
              id="feedback-input"
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              placeholder={t("teacher.gradebook.feedbackPlaceholder")}
              rows={5}
              disabled={!selection?.submissionId}
            />
          </div>
        </div>

        <div className="border-t px-6 py-4 flex gap-3">
          {mayGrade && (
            <Button
              onClick={handleSave}
              disabled={!selection?.submissionId || (!hasRubric && grade === "") || gradeSubmission.isPending}
              className="flex-1"
            >
              {gradeSubmission.isPending ? t("common.saving") : t("teacher.gradebook.saveGrade")}
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

// ── Gradebook Table ───────────────────────────────────────────────────────────

function CourseGradebook({ courseId, courseTitle }: { courseId: string; courseTitle: string }) {
  const { data: students, isLoading: isLoadingStudents, isError: studentsFailed, refetch: refetchStudents } = useGetCourseStudents(courseId, {
    query: { enabled: !!courseId },
  });
  const { data: assignments, isLoading: isLoadingAssignments, isError: assignmentsFailed, refetch: refetchAssignments } = useListAssignments(courseId, {
    query: { enabled: !!courseId },
  });

  // Fetch submissions for all assignments
  // We store a map: assignmentId -> submissionId -> submission
  // For simplicity, fetch submissions per assignment lazily via a per-assignment hook list
  // Since hooks can't be called conditionally in a loop, we'll use a single "all submissions" approach
  // by fetching the first assignment and iterating. The existing API only exposes per-assignment.
  // We'll accumulate submission data keyed by [studentId][assignmentId].
  const [submissionCache, setSubmissionCache] = useState<
    Record<string, Record<string, { id: string; grade: number | null; rawGrade: number | null; submittedLate: boolean; daysLate: number; latePenaltyPercent: number; feedback: string | null; gradedAt: string | null; content: string | null; fileUrl: string | null; status: string; rubricScores: Record<string, { score: number }> | null }>>
  >({});

  const [selectedCell, setSelectedCell] = useState<CellSelection | null>(null);
  // Assignments whose grades have arrived: the export waits for all of them.
  const [loadedAssignments, setLoadedAssignments] = useState<Set<string>>(new Set());

  // Course averages from the server's grade engine (points-weighted, with
  // quizzes and any attendance weighting) — the same number the transcript,
  // progress report and certificates use. The page used to show its own
  // mean-of-percentages, which disagreed with all of them.
  const { data: serverGradebook } = useQuery({
    queryKey: ["gradebook-averages", courseId],
    queryFn: () =>
      authedApi<{
        students: { student_id: string; course_average: number | null; quizzes_waiting?: number }[];
        unpublished_quizzes?: { id: string; title: string; students: number }[];
      }>(
        `/gradebook?course_id=${encodeURIComponent(courseId)}`
      ),
    enabled: !!courseId,
  });
  const courseAverages = new Map((serverGradebook?.students ?? []).map((r) => [r.student_id, r.course_average]));
  const quizzesWaiting = new Map((serverGradebook?.students ?? []).map((r) => [r.student_id, r.quizzes_waiting ?? 0]));

  // Fetch submissions for all assignments on mount once assignments load
  // We use useListSubmissions per-assignment by rendering a hidden fetcher component
  const gradeSubmission = useGradeSubmission();

  const handleCellClick = useCallback(
    (
      studentId: string,
      studentName: string,
      assignment: { id: string; title: string; pointsPossible?: number | null; rubric?: RubricCriterion[] | null }
    ) => {
      const sub = submissionCache[studentId]?.[assignment.id];
      setSelectedCell({
        studentId,
        studentName,
        assignmentId: assignment.id,
        assignmentTitle: assignment.title,
        pointsPossible: assignment.pointsPossible ?? null,
        submissionId: sub?.id ?? null,
        // Edit the raw score: `grade` already has any late penalty applied,
        // and re-saving it would apply the penalty twice.
        currentGrade: sub?.rawGrade ?? sub?.grade ?? null,
        submittedLate: sub?.submittedLate ?? false,
        daysLate: sub?.daysLate ?? 0,
        latePenaltyPercent: sub?.latePenaltyPercent ?? 0,
        currentFeedback: sub?.feedback ?? null,
        gradedAt: sub?.gradedAt ?? null,
        content: sub?.content ?? null,
        fileUrl: sub?.fileUrl ?? null,
        rubric: assignment.rubric ?? null,
        currentRubricScores: sub?.rubricScores ?? null,
      });
    },
    [submissionCache]
  );

  const queryClient = useQueryClient();
  const handleGradeSaved = useCallback((saved?: unknown) => {
    // Refetch the graded assignment's submissions so the cell (and any other
    // page showing them) picks up the new grade — queries are cached for a
    // minute now, so nothing else would refresh them.
    if (selectedCell?.assignmentId) {
      refreshSubmissions(queryClient, selectedCell.assignmentId, saved);
    }
    refreshGraded(queryClient);
  }, [queryClient, selectedCell?.assignmentId]);

  if (isLoadingStudents || isLoadingAssignments) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if ((studentsFailed && !students) || (assignmentsFailed && !assignments)) {
    return <LoadFailed onRetry={() => { void refetchStudents(); void refetchAssignments(); }} />;
  }

  const assignmentList = assignments || [];
  const studentList = students || [];

  // Build submission map from cache
  // Exported before everything was there (or when a part never came), the file
  // had empty cells for graded work and averages of the page's own making.
  const exportReady = !!serverGradebook && assignmentList.every((a) => loadedAssignments.has(a.id));
  const handleExportCSV = () => {
    exportCSV(
      studentList,
      assignmentList,
      Object.fromEntries(
        Object.entries(submissionCache).map(([sid, amap]) => [
          sid,
          Object.fromEntries(Object.entries(amap).map(([aid, sub]) => [aid, { grade: sub.grade }])),
        ])
      ),
      courseAverages,
      quizzesWaiting
    );
  };

  return (
    <>
      {/* Submission fetchers (invisible) */}
      {assignmentList.map((a) => (
        <SubmissionFetcher
          key={a.id}
          assignmentId={a.id}
          onData={(subs) => {
            setLoadedAssignments((prev) => (prev.has(a.id) ? prev : new Set(prev).add(a.id)));
            setSubmissionCache((prev) => {
              const next = { ...prev };
              for (const sub of subs) {
                if (!next[sub.studentId]) next[sub.studentId] = {};
                next[sub.studentId][a.id] = {
                  id: sub.id,
                  grade: sub.grade ?? null,
                  rawGrade: (sub as any).rawGrade ?? null,
                  submittedLate: (sub as any).submittedLate === true,
                  daysLate: (sub as any).daysLate ?? 0,
                  latePenaltyPercent: (sub as any).latePenaltyPercent ?? 0,
                  feedback: (sub as any).feedback ?? null,
                  gradedAt: (sub as any).gradedAt ?? null,
                  content: (sub as any).content ?? null,
                  fileUrl: (sub as any).fileUrl ?? (sub as any).file_url ?? null,
                  status: sub.status,
                  // Kept so reopening a rubric-graded cell shows the saved
                  // per-criterion scores instead of a blank rubric.
                  rubricScores: (sub as any).rubricScores ?? null,
                };
              }
              return next;
            });
          }}
        />
      ))}

      <GradingPanel
        selection={selectedCell}
        onClose={() => setSelectedCell(null)}
        onSaved={handleGradeSaved}
      />

      <div className="space-y-4">
        {/* Toolbar */}
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            {t("teacher.gradebook.students", { count: studentList.length })} •{" "}
            {t("teacher.gradebook.assignments", { count: assignmentList.length })}
          </p>
          <Button variant="outline" size="sm" onClick={handleExportCSV} disabled={!exportReady}>
            <Download className="h-3.5 w-3.5 mr-1.5" />
            {t("teacher.gradebook.exportCsv")}
          </Button>
        </div>

        {/* In no average while unpublished: said here, or a teacher wonders where the points went. */}
        {(serverGradebook?.unpublished_quizzes ?? []).length > 0 && (
          <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm" data-testid="gradebook-unpublished-quizzes">
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-warning" />
            <div className="min-w-0">
              <p>{t("teacher.gradebook.unpublishedQuizzes")}</p>
              <ul className="mt-1 list-disc pl-5">
                {serverGradebook!.unpublished_quizzes!.map((q) => (
                  <li key={q.id} className="break-words">
                    {q.title}: {t("teacher.gradebook.unpublishedQuizResults", { count: q.students })}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {/* Table */}
        {studentList.length === 0 ? (
          <div className="text-center py-10 border border-dashed rounded-lg">
            <Users className="h-8 w-8 mx-auto text-muted-foreground/50 mb-2" />
            <EmptyState compact icon={Users} title={t("teacher.gradebook.noStudentsTitle")} description={t("teacher.gradebook.noStudentsBody")} />
          </div>
        ) : (
          <div className="rounded-lg border overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/30">
                  <TableHead className="min-w-[180px] sticky left-0 bg-muted/30 z-10">
                    {t("common.roles.student")}
                  </TableHead>
                  {assignmentList.map((a) => (
                    <TableHead
                      key={a.id}
                      className={cn("min-w-[130px] text-center text-xs", isScheduled((a as any).availableFrom) && "bg-muted/60")}
                    >
                      <div className="font-medium line-clamp-2">{a.title}</div>
                      {a.pointsPossible != null && (
                        <div className="text-muted-foreground font-normal">{t("quiz.pts", { count: a.pointsPossible })}</div>
                      )}
                      {/* Not open yet: nothing can be missing or late here. */}
                      {isScheduled((a as any).availableFrom) && (
                        <div className="text-primary font-normal" data-testid="gradebook-not-open">
                          {t("assignment.schedule.opens", { date: formatScheduleDate((a as any).availableFrom) })}
                        </div>
                      )}
                    </TableHead>
                  ))}
                  <TableHead className="min-w-[90px] text-center text-xs font-semibold">
                    {t("course.progress.average")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {studentList.map((student) => {
                  const studentSubs = submissionCache[student.id] || {};
                  // Only the school's own figure: none yet (or it can't be read) is "—".
                  const avg = courseAverages.get(student.id) ?? null;

                  return (
                    <TableRow key={student.id} className="hover:bg-muted/10">
                      <TableCell className="sticky left-0 bg-background z-10 border-r">
                        <div className="flex items-center gap-2">
                          <Avatar className="h-7 w-7 shrink-0">
                            <AvatarImage src={(student as any).avatarUrl || ""} />
                            <AvatarFallback className="text-xs">
                              {getInitials(student.firstName, student.lastName)}
                            </AvatarFallback>
                          </Avatar>
                          <span className="text-sm font-medium whitespace-nowrap">
                            {student.firstName} {student.lastName}
                          </span>
                          <MessagePersonButton
                            iconOnly
                            variant="ghost"
                            className="h-8 w-8 text-muted-foreground"
                            target={{ id: student.id, name: `${student.firstName ?? ""} ${student.lastName ?? ""}`.trim() || null, role: "student" }}
                          />
                        </div>
                      </TableCell>

                      {assignmentList.map((a) => {
                        const sub = studentSubs[a.id];
                        const graded = sub?.grade != null;
                        const pct =
                          graded && a.pointsPossible
                            ? Math.round((sub.grade! / a.pointsPossible) * 100)
                            : null;

                        const name = `${student.firstName || ""} ${student.lastName || ""}`.trim();
                        const openCell = () => handleCellClick(student.id, name, a);
                        return (
                          <TableCell
                            key={a.id}
                            className="text-center cursor-pointer hover:bg-primary/5 transition-colors"
                            onClick={openCell}
                          >
                            <div {...pressable(openCell)} aria-label={`${name}: ${a.title}, ${graded ? `${sub!.grade}/${a.pointsPossible ?? "?"}` : sub ? t("teacher.reminders.pending") : "—"}`} className="inline-block min-w-8 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                            {graded ? (
                              <div className="inline-flex flex-col items-center gap-0.5">
                                <span className={cn("text-sm", gradeColor(pct))}>
                                  {sub!.grade}/{a.pointsPossible ?? "?"}
                                </span>
                                {pct != null && (
                                  <span className={cn("text-xs", gradeColor(pct))}>{pct}%</span>
                                )}
                                {sub!.latePenaltyPercent > 0 && (
                                  <span className="text-[11px] font-medium text-warning" title={t("teacher.gradebook.rawScore", { score: sub!.rawGrade ?? "?" })}>
                                    {t("teacher.gradebook.lateMinus", { pct: sub!.latePenaltyPercent })}
                                  </span>
                                )}
                              </div>
                            ) : sub ? (
                              <Badge variant="secondary" className="text-xs">
                                <Clock className="h-2.5 w-2.5 mr-1" />
                                {t("teacher.reminders.pending")}
                              </Badge>
                            ) : isScheduled((a as any).availableFrom) ? (
                              <span className="text-xs text-muted-foreground" title={t("assignment.schedule.notOpenYet")}>
                                {t("assignment.schedule.notOpenYet")}
                              </span>
                            ) : (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                            </div>
                          </TableCell>
                        );
                      })}

                      <TableCell className="text-center border-l">
                        {avg != null ? (
                          <span className={cn("text-sm font-semibold", gradeColor(avg))}>{avg}%</span>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                        <QuizzesWaiting count={quizzesWaiting.get(student.id)} className="mt-0.5 flex justify-center" />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}

        <StudentsWhoLeft key={courseId} courseId={courseId} />

        {/* Legend */}
        <div className="flex items-center gap-4 text-xs text-muted-foreground">
          <span>{t("teacher.gradebook.legendClick")}</span>
          <div className="flex items-center gap-1">
            <span className="inline-block w-2.5 h-2.5 rounded-full bg-success" /> {t("teacher.gradebook.graded")}
          </div>
          <div className="flex items-center gap-1">
            <span className="inline-block w-2.5 h-2.5 rounded-full bg-muted-foreground/40" /> {t("teacher.reminders.pending")}
          </div>
        </div>
      </div>
    </>
  );
}

// Tiny helper component that fetches submissions for one assignment and calls onData
function SubmissionFetcher({
  assignmentId,
  onData,
}: {
  assignmentId: string;
  onData: (subs: any[]) => void;
}) {
  const { data, isError, refetch } = useListSubmissions(assignmentId, {
    query: {
      enabled: !!assignmentId,
    },
  });

  // Call onData whenever data arrives — use a ref so this doesn't trigger re-renders
  // (keyed on the data object itself, so a refetch after grading — same
  // length, new grade — still reaches the table)
  const calledKeyRef = useRef<unknown>(null);
  useEffect(() => {
    if (!data) return;
    if (calledKeyRef.current !== data) {
      calledKeyRef.current = data;
      onData(data);
    }
  }, [assignmentId, data, onData]);

  // Its column would read as "nobody handed anything in".
  return isError && !data ? <LoadFailed className="mb-3" onRetry={() => void refetch()} /> : null;
}

// ── Main Page ─────────────────────────────────────────────────────────────────

export default function TeacherGradebook() {
  const { data: courses, isLoading: isCoursesLoading, isError: coursesFailed, refetch: refetchCourses } = useGetMyCourses();
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);

  const selectedCourse = courses?.find((c) => c.id === selectedCourseId);

  return (
    <TeacherLayout>
      <div className="hidden md:block px-6 pt-4 pb-0">
        <Link href="/dashboard/teacher" className="flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors">
            <ArrowLeft className="h-4 w-4" />
            {t("teacher.backToDashboard")}
          </Link>
      </div>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight">{t("teacher.gradebook.title")}</h1>
              <HelpLink slug="teacher-gradebook-rubrics" label={t("teacher.gradebook.helpLabel")} />
            </div>
            <p className="text-muted-foreground mt-1">
              {t("teacher.gradebook.description")}
            </p>
          </div>
        </div>

        {isCoursesLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-28 w-full rounded-xl" />
            ))}
          </div>
        ) : courses && courses.length > 0 ? (
          <div className="space-y-6">
            {/* Course selector */}
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-sm font-medium whitespace-nowrap">{t("teacher.gradebook.courseLabel")}</label>
              <Select
                value={selectedCourseId || ""}
                onValueChange={(v) => setSelectedCourseId(v || null)}
              >
                <SelectTrigger aria-label={t("teacher.gradebook.courseLabel")} className="w-72 max-w-full">
                  <SelectValue placeholder={t("teacher.attendance.selectCoursePlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {courses.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.title}
                      {c.code ? ` (${c.code})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Course cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {courses.map((course) => (
                <button aria-pressed={selectedCourseId === course.id}
                  key={course.id}
                  onClick={() =>
                    setSelectedCourseId(selectedCourseId === course.id ? null : course.id)
                  }
                  className={cn(
                    "text-left rounded-xl border p-4 transition-all hover:shadow-sm",
                    selectedCourseId === course.id
                      ? "border-primary bg-primary/5 shadow-sm"
                      : "border-border hover:border-primary/40 bg-card"
                  )}
                >
                  <div className="flex items-start gap-3">
                    <div
                      className={cn(
                        "h-9 w-9 rounded-lg flex items-center justify-center shrink-0",
                        selectedCourseId === course.id
                          ? "bg-primary text-primary-foreground"
                          : "bg-primary/10"
                      )}
                    >
                      <ClipboardList
                        className={cn(
                          "h-4 w-4",
                          selectedCourseId === course.id ? "text-primary-foreground" : "text-primary"
                        )}
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="font-semibold text-sm line-clamp-1">{course.title}</div>
                      <div className="text-xs text-muted-foreground mt-0.5">
                        {course.code}
                        {course.term ? ` • ${course.term}` : ""}
                      </div>
                      <div className="flex items-center gap-1 mt-1 text-xs text-muted-foreground">
                        <Users className="h-3 w-3" />
                        {t("teacher.gradebook.students", { count: (course as any).studentCount || 0 })}
                      </div>
                    </div>
                  </div>
                </button>
              ))}
            </div>

            {/* Gradebook panel */}
            {selectedCourseId ? (
              <Card>
                <CardHeader className="border-b">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <CardTitle className="flex items-center gap-2">
                        <BookOpen className="h-4 w-4 text-primary" />
                        {selectedCourse?.title}
                      </CardTitle>
                      <CardDescription>
                        {selectedCourse?.code}
                        {selectedCourse?.term ? ` • ${selectedCourse.term}` : ""}
                      </CardDescription>
                    </div>
                    <Button variant="outline" size="sm" asChild>
                      <Link href={`/dashboard/teacher/courses/${selectedCourseId}`}>
                        {t("teacher.gradebook.courseDetail")}
                        <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                      </Link>
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="pt-5">
                  <CourseGradebook
                    courseId={selectedCourseId}
                    courseTitle={selectedCourse?.title || ""}
                  />
                </CardContent>
              </Card>
            ) : (
              <Card className="border-dashed">
                <CardContent className="text-center py-12">
                  <TrendingUp className="h-10 w-10 mx-auto text-muted-foreground/50 mb-3" />
                  <p className="text-base font-medium mb-1">{t("teacher.gradebook.selectCourse")}</p>
                  <p className="text-sm text-muted-foreground">
                    {t("teacher.gradebook.pickCourse")}
                  </p>
                </CardContent>
              </Card>
            )}
          </div>
        ) : coursesFailed ? (
          <LoadFailed onRetry={() => void refetchCourses()} />
        ) : (
          <Card className="border-dashed">
            <CardContent className="text-center py-16">
              <AlertCircle className="h-12 w-12 mx-auto text-muted-foreground/50 mb-4" />
              <h3 className="text-lg font-semibold mb-2">{t("teacher.overview.noCourses")}</h3>
              <p className="text-sm text-muted-foreground">
                {t("teacher.gradebook.notAssigned")}
              </p>
            </CardContent>
          </Card>
        )}
      </div>
    </TeacherLayout>
  );
}
