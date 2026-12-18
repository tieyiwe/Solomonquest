import { useEffect, useState } from "react";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_LABEL } from "@/lib/uploadPolicy";
import { Link } from "wouter";
import { StudentLayout } from "@/components/layout/StudentLayout";
import { supabase } from "@/lib/supabase";
import { VideoPlayer } from "@/components/video/VideoPlayer";
import {
  useListPendingAssignments,
  useSubmitAssignment,
  useGetMyCourses,
  useListAssignments,
  getListPendingAssignmentsQueryKey,
  getGetStudentStatsQueryKey,
  getListAssignmentsQueryKey,
} from "@workspace/api-client-react";
import type { Assignment } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  CheckCircle2,
  Clock,
  Calendar,
  AlertCircle,
  CheckSquare,
  FileText,
  Loader2,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Star,
  ExternalLink,
  Video,
  Lock,
  Upload,
  Send,
} from "lucide-react";
import { isPast, isToday, isWithinInterval, addDays, isValid } from "date-fns";
import { t } from "@/i18n";
import { formatDate, formatDateTime, formatTime } from "@/i18n/format";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/common/States";
import PageHeader from "@/components/layout/PageHeader";
import { formatScheduleDate } from "@/components/assignments/Schedule";

type DuePriority = "overdue" | "today" | "soon" | "future" | "none";

/** Late-work fields the API adds for students (dueDate is already the
 *  student's effective due date — their extension, if they have one). */
interface LateInfo {
  extendedDueDate?: string | null;
  originalDueDate?: string | null;
  penaltyWaived?: boolean;
  allowLateSubmissions?: boolean;
  latePenaltyPerDay?: number;
  latePenaltyMax?: number;
  lateCutoffAt?: string | null;
  submittedLate?: boolean;
  daysLate?: number;
  rawGrade?: number | null;
  latePenaltyPercent?: number;
}

function lateInfo(a: unknown): LateInfo {
  return (a ?? {}) as LateInfo;
}

/** The cutoff that applies to this student (an extension past it wins). */
function effectiveCutoff(info: LateInfo): string | null {
  if (!info.lateCutoffAt) return null;
  if (info.extendedDueDate && new Date(info.extendedDueDate) > new Date(info.lateCutoffAt)) return info.extendedDueDate;
  return info.lateCutoffAt;
}

/** Why the student can no longer submit, or null. */
function submissionClosedReason(a: { dueDate?: string | null }, info: LateInfo): string | null {
  const now = Date.now();
  const cutoff = effectiveCutoff(info);
  if (cutoff && now > new Date(cutoff).getTime()) return t("student.assignments.closedCutoff");
  if (info.allowLateSubmissions === false && a.dueDate && now > new Date(a.dueDate).getTime()) {
    return t("student.assignments.closedNoLate");
  }
  return null;
}

/** "Late work loses 10% per day (max 50%)" — null when there's no penalty. */
function latePolicyText(info: LateInfo): string | null {
  if (info.allowLateSubmissions === false) return t("student.assignments.lateNotAccepted");
  if (!info.latePenaltyPerDay) return null;
  if (info.penaltyWaived) return t("student.assignments.penaltyWaived");
  if (info.latePenaltyMax != null && info.latePenaltyMax < 100) {
    return t("student.assignments.latePolicyCapped", { pct: info.latePenaltyPerDay, max: info.latePenaltyMax });
  }
  return t("student.assignments.latePolicy", { pct: info.latePenaltyPerDay });
}

const SUBMIT_ERROR_CODES = ["empty", "watch_video", "not_enrolled", "locked", "already_graded", "deadline_passed", "late_not_accepted", "not_published", "not_open_yet"];

/** The server's reason for refusing a hand-in, in the student's language. */
export function submitErrorMessage(err: unknown): string {
  const code = (err as { data?: { code?: unknown } } | null)?.data?.code;
  return typeof code === "string" && SUBMIT_ERROR_CODES.includes(code)
    ? t(`student.assignments.errors.${code}`)
    : t("student.assignments.submitFailed");
}

function getDuePriority(dueDate?: string | null): DuePriority {
  if (!dueDate) return "none";
  const date = new Date(dueDate);
  if (!isValid(date)) return "none";
  if (isPast(date) && !isToday(date)) return "overdue";
  if (isToday(date)) return "today";
  if (isWithinInterval(date, { start: new Date(), end: addDays(new Date(), 7) })) return "soon";
  return "future";
}

function DueDateBadge({ dueDate, extended, done }: { dueDate?: string | null; extended?: boolean; done?: boolean }) {
  if (!dueDate) return <span className="text-xs text-muted-foreground">{t("student.assignments.noDueDate")}</span>;
  const date = new Date(dueDate);
  if (!isValid(date)) return <span className="text-xs text-muted-foreground">{t("student.assignments.noDueDate")}</span>;
  // Handed-in work is never "overdue".
  const priority: DuePriority = done ? "future" : getDuePriority(dueDate);

  const colorMap: Record<DuePriority, string> = {
    overdue: "text-destructive",
    today: "text-warning ",
    soon: "text-warning ",
    future: "text-muted-foreground",
    none: "text-muted-foreground",
  };

  const labelKey: Record<DuePriority, string> = {
    overdue: "student.assignments.dueLabel.overdue",
    today: "student.assignments.dueLabel.today",
    soon: "student.assignments.dueLabel.due",
    future: "student.assignments.dueLabel.due",
    none: "student.assignments.dueLabel.none",
  };
  const when = formatDateTime(date);

  return (
    <span className={cn("inline-flex items-center gap-1 text-xs font-medium", colorMap[priority])}>
      <Calendar className="h-3 w-3" />
      {extended
        ? t(priority === "overdue" ? "student.assignments.dueLabel.overdueExtended" : "student.assignments.dueLabel.extendedTo", { date: when })
        : t(labelKey[priority], { date: when })}
    </span>
  );
}

export function SubmitDialog({
  assignment,
  onClose,
}: {
  assignment: Assignment;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const submitAssignment = useSubmitAssignment();
  const [fileUrl, setFileUrl] = useState("");
  const [comment, setComment] = useState("");
  // An actual uploaded file (POST /assignments/:id/submissions/upload) —
  // before this the only option was pasting a link.
  const [attached, setAttached] = useState<{ filePath: string | null; fileUrl: string | null; fileName: string } | null>(null);
  const [uploading, setUploading] = useState(false);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > ATTACHMENT_MAX_BYTES) {
      toast.error(t("student.assignments.fileTooBig", { max: ATTACHMENT_MAX_LABEL }));
      return;
    }
    setUploading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`/api/assignments/${assignment.id}/submissions/upload`, {
        method: "POST",
        headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
        body: form,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          res.status === 413
            ? t("student.assignments.fileTooBig", { max: ATTACHMENT_MAX_LABEL })
            : res.status === 422
            ? t("student.assignments.fileRejected")
            : submitErrorMessage({ data: body })
        );
      }
      // filePath is what gets stored (the bucket is private); fileUrl is a
      // short-lived signed link, kept for older API versions.
      setAttached({ filePath: body.filePath ?? null, fileUrl: body.fileUrl ?? null, fileName: body.fileName ?? file.name });
    } catch (err: any) {
      toast.error(err.message || t("student.assignments.uploadFailed"));
    } finally {
      setUploading(false);
    }
  };
  const [videoWatched, setVideoWatched] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const isVideoType = (assignment as any).assignmentType === "video";
  const requireFullWatch = (assignment as any).requireFullWatch === true;
  const videoUrl = (assignment as any).videoUrl as string | undefined;
  const hasWork = !!attached || !!fileUrl.trim() || !!comment.trim();
  // Something to hand in (a video assignment's work is watching it), and
  // the video watched in full where that's required.
  const canSubmit = (isVideoType || hasWork) && (!isVideoType || !requireFullWatch || videoWatched);
  const instructions = ((assignment as any).instructions as string | null | undefined)?.trim();
  const handoutUrl = (assignment as any).fileUrl as string | null | undefined;

  // The server is the source of truth for "watched in full" (it refuses
  // submissions otherwise), so a student who finished the video earlier
  // isn't made to rewatch it after a reload.
  useEffect(() => {
    if (!isVideoType || !requireFullWatch) return;
    let cancelled = false;
    supabase.auth.getSession().then(({ data: { session } }) =>
      fetch(`/api/assignments/${assignment.id}/watch-progress`, {
        headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((p) => {
          if (!cancelled && p?.completed === true) setVideoWatched(true);
        })
        .catch(() => {})
    );
    return () => {
      cancelled = true;
    };
  }, [assignment.id, isVideoType, requireFullWatch]);

  const handleSubmit = () => {
    if (!canSubmit) {
      toast.error(t("student.assignments.errors.empty"));
      return;
    }
    submitAssignment.mutate(
      {
        assignmentId: assignment.id,
        data: {
          // Only what the student wrote or linked (an empty hand-in used to
          // be sent as the English text "Video watched").
          content: [fileUrl.trim(), comment.trim()].filter(Boolean).join("\n\n"),
          ...(attached
            ? attached.filePath
              ? { filePath: attached.filePath, fileName: attached.fileName }
              : { fileUrl: attached.fileUrl, fileName: attached.fileName }
            : {}),
        } as { content: string },
      },
      {
        onSuccess: () => {
          setSubmitted(true);
          queryClient.invalidateQueries({ queryKey: getListPendingAssignmentsQueryKey() });
          queryClient.invalidateQueries({ queryKey: getGetStudentStatsQueryKey() });
          // The course list shows the submitted / graded state.
          if (assignment.courseId) queryClient.invalidateQueries({ queryKey: getListAssignmentsQueryKey(assignment.courseId) });
          setTimeout(onClose, 2000);
        },
        onError: (err: unknown) => {
          toast.error(submitErrorMessage(err));
        },
      }
    );
  };

  const priority = getDuePriority(assignment.dueDate);
  const info = lateInfo(assignment);
  const closedReason = submissionClosedReason(assignment, info);
  const policyText = latePolicyText(info);

  if (submitted) {
    return (
      <DialogContent className="max-w-md">
        <div className="flex flex-col items-center justify-center py-10 text-center gap-4">
          <div className="h-20 w-20 rounded-full bg-success/10 flex items-center justify-center">
            <CheckCircle2 className="h-10 w-10 text-success" />
          </div>
          <div>
            <h3 className="text-xl font-bold text-foreground">{t("student.assignments.submittedTitle")}</h3>
            <p className="text-muted-foreground mt-1 text-sm">
              {t("student.assignments.submittedBodyBefore")}<strong>{assignment.title}</strong>{t("student.assignments.submittedBodyAfter")}
            </p>
          </div>
        </div>
      </DialogContent>
    );
  }

  return (
    <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
      <DialogHeader>
        <div className="flex items-start gap-3">
          <div className={`h-10 w-10 rounded-lg flex items-center justify-center shrink-0 ${isVideoType ? "bg-primary/10" : "bg-primary/10"}`}>
            {isVideoType ? <Video className="h-5 w-5 text-primary" /> : <FileText className="h-5 w-5 text-primary" />}
          </div>
          <div>
            <DialogTitle className="leading-tight">{assignment.title}</DialogTitle>
            {assignment.courseTitle && (
              <p className="text-sm text-primary font-medium mt-0.5">{assignment.courseTitle}</p>
            )}
          </div>
        </div>
      </DialogHeader>

      {/* Due date banner */}
      {assignment.dueDate && isValid(new Date(assignment.dueDate)) && (
        <div
          className={cn(
            "flex items-center gap-2 text-sm font-medium px-3 py-2 rounded-lg",
            priority === "overdue"
              ? "bg-destructive/10 text-destructive"
              : priority === "today"
              ? "bg-warning/10 text-warning"
              : "bg-muted/50 text-muted-foreground"
          )}
        >
          <Clock className="h-4 w-4 shrink-0" />
          {t(
            priority === "overdue" ? "student.assignments.banner.overdueSince" : info.extendedDueDate ? "student.assignments.banner.extendedTo" : "student.assignments.banner.due",
            {
              date: t("student.assignments.dateAt", {
                date: formatDate(assignment.dueDate, { weekday: "long", month: "long", day: "numeric", year: "numeric" }),
                time: formatTime(assignment.dueDate),
              }),
            },
          )}
          {assignment.pointsPossible != null && (
            <span className="ml-auto font-semibold">{t("student.assignments.pts", { count: assignment.pointsPossible })}</span>
          )}
        </div>
      )}

      {(policyText || info.extendedDueDate || closedReason) && (
        <div className="text-xs rounded-lg border px-3 py-2 space-y-0.5" data-testid="late-policy-note">
          {info.extendedDueDate && info.originalDueDate && (
            <p>
              {t("student.assignments.extensionNote", { date: formatDate(info.originalDueDate, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) })}
            </p>
          )}
          {policyText && <p className="text-muted-foreground">{policyText}</p>}
          {effectiveCutoff(info) && !closedReason && (
            <p className="text-muted-foreground">
              {t("student.assignments.noSubmissionsAfter", { date: formatDateTime(effectiveCutoff(info)) })}
            </p>
          )}
          {closedReason && <p className="font-semibold text-destructive">{closedReason}</p>}
        </div>
      )}

      {/* Description, the teacher's instructions and attached handout
          (instructions and the handout link were never shown before). */}
      {(assignment.description || instructions || handoutUrl) && (
        <div className="bg-muted/40 rounded-lg p-4 border border-border/50 space-y-3" data-testid="assignment-instructions">
          <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
            {t("student.assignments.instructions")}
          </p>
          {assignment.description && (
            <p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap">{assignment.description}</p>
          )}
          {instructions && (
            <p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap">{instructions}</p>
          )}
          {handoutUrl && /^https?:\/\//i.test(handoutUrl) && (
            <a
              href={handoutUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline break-all"
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              {t("student.assignments.openHandout")}
            </a>
          )}
        </div>
      )}

      {/* Video player for video assignments */}
      {isVideoType && videoUrl && (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-foreground/80">
            <Video className="h-4 w-4 text-primary" />
            {t("student.assignments.watchVideo")}
            {requireFullWatch && (
              <span className="flex items-center gap-1 text-xs text-warning font-normal ml-auto">
                <Lock className="h-3 w-3" /> {t("student.assignments.mustWatch")}
              </span>
            )}
          </div>
          <VideoPlayer
            url={videoUrl}
            title={assignment.title}
            requireWatch={requireFullWatch}
            fileAlwaysRequired
            assignmentId={assignment.id}
            knownDurationSeconds={(assignment as any).videoDurationSeconds ?? null}
            onComplete={() => setVideoWatched(true)}
          />
          {requireFullWatch && !videoWatched && (
            <p className="text-xs text-muted-foreground text-center">
              {t("student.assignments.watchToUnlock")}
            </p>
          )}
          {videoWatched && (
            <div className="flex items-center gap-2 text-xs text-success font-semibold bg-success/10 border border-success/30 rounded-lg px-3 py-2">
              <CheckCircle2 className="h-4 w-4" />
              {t("student.assignments.videoWatched")}
            </div>
          )}
        </div>
      )}

      {/* Submission inputs (hidden for video-only if requireFullWatch but no extra submission) */}
      {(!isVideoType || !requireFullWatch || videoWatched) && (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="submission_file" className="flex items-center gap-1.5">
              <Upload className="h-3.5 w-3.5" />
              {t("student.assignments.uploadFile")}
              <span className="text-muted-foreground font-normal text-xs">{t("student.assignments.optionalMax", { max: ATTACHMENT_MAX_LABEL })}</span>
            </Label>
            {attached ? (
              <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
                <span className="truncate">{attached.fileName}</span>
                <Button type="button" variant="ghost" size="sm" onClick={() => setAttached(null)}>
                  {t("common.remove")}
                </Button>
              </div>
            ) : (
              <Input
                id="submission_file"
                type="file"
                disabled={uploading}
                onChange={(e) => handleFile(e.target.files?.[0])}
              />
            )}
            {uploading && (
              <p className="text-xs text-muted-foreground flex items-center gap-1">
                <Loader2 className="h-3 w-3 animate-spin" /> {t("student.assignments.uploading")}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="file_url" className="flex items-center gap-1.5">
              <Upload className="h-3.5 w-3.5" />
              {t("student.assignments.orPasteLink")}
              {!isVideoType && <span className="text-muted-foreground font-normal text-xs">{t("student.assignments.optionalParen")}</span>}
            </Label>
            <Input
              id="file_url"
              type="url"
              placeholder={t("student.assignments.linkPlaceholder")}
              value={fileUrl}
              onChange={(e) => setFileUrl(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {t("student.assignments.linkHint")}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="comment">
              {t("student.assignments.noteToTeacher")}
              <span className="text-muted-foreground font-normal text-xs ml-1">{t("student.assignments.optionalParen")}</span>
            </Label>
            <Textarea
              id="comment"
              placeholder={t("student.assignments.notePlaceholder")}
              className="min-h-[80px] resize-none text-sm"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          </div>
        </div>
      )}

      <DialogFooter className="gap-2">
        <Button variant="outline" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button
          onClick={handleSubmit}
          disabled={submitAssignment.isPending || !canSubmit || uploading || !!closedReason}
          className="gap-2"
        >
          {submitAssignment.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Send className="h-4 w-4" />
          )}
          {t("student.assignments.submitToTeacher")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

interface EnrichedAssignment extends Assignment, LateInfo {
  submissionStatus?: "submitted" | "graded" | null;
  grade?: number | null;
  hasSubmitted?: boolean;
  feedback?: string | null;
  rubricScores?: Record<string, { score: number }> | null;
  rubric?: { id: string; name: string; maxPoints: number }[] | null;
  /** Start date still ahead: title and dates only, nothing to hand in yet. */
  notOpenYet?: boolean;
  opensAt?: string | null;
}

function AssignmentRow({
  assignment,
  onSubmit,
}: {
  assignment: EnrichedAssignment;
  onSubmit: () => void;
}) {
  const submitted = assignment.hasSubmitted || assignment.submissionStatus;
  const priority = submitted ? "future" : getDuePriority(assignment.dueDate);

  const borderClass =
    priority === "overdue"
      ? "border-destructive/40 bg-destructive/5"
      : priority === "today"
      ? "border-warning/30 bg-warning/10 "
      : "";

  const graded = assignment.submissionStatus === "graded" || assignment.grade != null;
  const closedReason = submitted ? null : submissionClosedReason(assignment, assignment);
  const penalty = assignment.latePenaltyPercent ?? 0;

  return (
    <Card className={cn("hover:border-primary/40 transition-colors", borderClass)}>
      <CardContent className="flex items-start gap-4 p-4">
        <div
          className={cn(
            "h-10 w-10 rounded-lg flex items-center justify-center shrink-0",
            submitted
              ? "bg-success/10 "
              : priority === "overdue"
              ? "bg-destructive/10"
              : priority === "today"
              ? "bg-warning/10 "
              : "bg-primary/10"
          )}
        >
          {submitted ? (
            <CheckCircle2
              className={cn("h-5 w-5", graded ? "text-chart-5" : "text-success ")}
            />
          ) : (
            <CheckSquare
              className={cn(
                "h-5 w-5",
                priority === "overdue"
                  ? "text-destructive"
                  : priority === "today"
                  ? "text-warning "
                  : "text-primary"
              )}
            />
          )}
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-start gap-2 justify-between flex-wrap">
            <div className="min-w-0">
              {assignment.courseTitle && (
                <p className="text-xs font-medium text-primary mb-0.5">{assignment.courseTitle}</p>
              )}
              <p className="font-semibold text-foreground">{assignment.title}</p>
            </div>
            {assignment.pointsPossible != null && (
              <Badge variant="secondary" className="shrink-0 text-xs">
                {t("student.assignments.pts", { count: assignment.pointsPossible })}
              </Badge>
            )}
          </div>

          {assignment.description && (
            <p className="text-sm text-muted-foreground mt-1 line-clamp-2">
              {assignment.description}
            </p>
          )}

          <div className="flex items-center justify-between mt-2 flex-wrap gap-2">
            <DueDateBadge dueDate={assignment.dueDate} extended={!!assignment.extendedDueDate} done={!!submitted} />

            {submitted ? (
              <div className="flex items-center gap-2 flex-wrap">
                {assignment.submittedLate && (
                  <Badge variant="outline" className="text-xs border-warning/50 text-warning" data-testid="late-badge">
                    {penalty > 0 ? t("student.assignments.latePenalty", { pct: penalty }) : assignment.penaltyWaived ? t("student.assignments.lateWaived") : t("student.assignments.late")}
                  </Badge>
                )}
                {graded && assignment.grade != null ? (
                  <span className="text-xs font-semibold text-chart-5 flex items-center gap-1">
                    <Star className="h-3 w-3" />
                    {t("student.assignments.grade", { grade: assignment.grade, max: assignment.pointsPossible ?? "?" })}
                    {penalty > 0 && assignment.rawGrade != null && (
                      <span className="font-normal text-muted-foreground">{t("student.assignments.raw", { raw: assignment.rawGrade })}</span>
                    )}
                  </span>
                ) : null}
                <Badge
                  variant="outline"
                  className={cn(
                    "text-xs",
                    graded
                      ? "border-chart-5/30 text-chart-5 "
                      : "border-success/30 text-success "
                  )}
                >
                  {graded ? t("student.assignments.graded") : t("student.assignments.submitted")} ✓
                </Badge>
                {/* Work can be replaced until the teacher grades it. */}
                {!graded && !submissionClosedReason(assignment, assignment) && (
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={onSubmit}>
                    {t("student.assignments.resubmit")}
                  </Button>
                )}
              </div>
            ) : assignment.notOpenYet ? (
              <span className="text-xs font-medium text-muted-foreground inline-flex items-center gap-1" data-testid="opens-label">
                <Lock className="h-3 w-3 shrink-0" />
                {t("assignment.schedule.opens", { date: formatScheduleDate(assignment.opensAt) })}
              </span>
            ) : closedReason ? (
              <span className="text-xs font-medium text-destructive">{closedReason}</span>
            ) : (
              <Button
                size="sm"
                onClick={onSubmit}
                variant={priority === "overdue" ? "destructive" : "default"}
              >
                {priority === "overdue" ? t("student.assignments.submitLate") : t("student.assignments.submitWork")}
                <ArrowRight className="ml-1.5 h-3 w-3" />
              </Button>
            )}
          </div>

          {graded && (assignment.feedback || (assignment.rubric?.length && assignment.rubricScores)) && (
            <div className="mt-3 rounded-lg border bg-muted/30 p-3 space-y-2" data-testid="student-feedback">
              {assignment.rubric?.length && assignment.rubricScores ? (
                <ul className="space-y-0.5 text-xs">
                  {assignment.rubric.map((c) => (
                    <li key={c.id} className="flex justify-between gap-3">
                      <span className="text-muted-foreground">{c.name}</span>
                      <span className="font-medium">
                        {assignment.rubricScores?.[c.id]?.score ?? "—"} / {c.maxPoints}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {assignment.feedback && (
                <div>
                  <p className="text-xs font-semibold text-muted-foreground">{t("student.assignments.teacherFeedback")}</p>
                  <p className="text-sm whitespace-pre-wrap break-words">{assignment.feedback}</p>
                </div>
              )}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export function CourseAssignmentsList({ courseId, courseName }: { courseId: string; courseName: string }) {
  const [submitTarget, setSubmitTarget] = useState<Assignment | null>(null);

  const { data: assignments, isLoading } = useListAssignments(courseId, {
    query: { enabled: !!courseId },
  });

  if (isLoading) {
    return (
      <div className="space-y-2">
        {[1, 2].map((i) => (
          <Skeleton key={i} className="h-20 w-full rounded-lg" />
        ))}
      </div>
    );
  }

  if (!assignments || assignments.length === 0) {
    return (
      <div className="text-center py-4 border border-dashed rounded-lg">
        <EmptyState compact icon={FileText} title={t("student.assignments.emptyTitle")} description={t("student.assignments.emptyDesc")} />
      </div>
    );
  }

  const sorted = [...assignments].sort((a, b) => {
    if (!a.dueDate) return 1;
    if (!b.dueDate) return -1;
    return new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
  });

  return (
    <>
      <div className="space-y-2">
        {sorted.map((assignment) => (
          <AssignmentRow
            key={assignment.id}
            assignment={assignment as EnrichedAssignment}
            onSubmit={() => setSubmitTarget(assignment)}
          />
        ))}
      </div>

      <Dialog open={!!submitTarget} onOpenChange={(v) => !v && setSubmitTarget(null)}>
        {submitTarget && (
          <SubmitDialog
            assignment={submitTarget}
            onClose={() => setSubmitTarget(null)}
          />
        )}
      </Dialog>
    </>
  );
}

export default function StudentAssignments() {
  const { data: pendingAssignments, isLoading: isPendingLoading } = useListPendingAssignments();
  const { data: courses, isLoading: isCoursesLoading } = useGetMyCourses();
  const [submitTarget, setSubmitTarget] = useState<Assignment | null>(null);
  const queryClient = useQueryClient();

  const now = new Date();
  const upcomingAssignments = pendingAssignments?.filter(
    (a) => a.dueDate && isWithinInterval(new Date(a.dueDate), { start: now, end: addDays(now, 7) })
  ) ?? [];
  const overdueAssignments = pendingAssignments?.filter(
    (a) => a.dueDate && isPast(new Date(a.dueDate)) && !isToday(new Date(a.dueDate))
  ) ?? [];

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
      <div className="space-y-6 max-w-5xl mx-auto">
        <PageHeader
          icon={FileText}
          title={t("student.assignments.title")}
          description={t("student.assignments.description")}
        />

        {/* Summary Stats */}
        <div className="grid grid-cols-3 gap-4">
          <Card className="border-destructive/30 bg-destructive/5">
            <CardContent className="p-4 text-center">
              <p className="text-2xl font-bold text-destructive">{overdueAssignments.length}</p>
              <p className="text-xs text-muted-foreground mt-0.5">{t("student.assignments.overdue")}</p>
            </CardContent>
          </Card>
          <Card className="border-warning/30 bg-warning/10  ">
            <CardContent className="p-4 text-center">
              <p className="text-2xl font-bold text-warning ">
                {upcomingAssignments.length}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">{t("student.assignments.dueThisWeek")}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4 text-center">
              <p className="text-2xl font-bold text-foreground">{pendingAssignments?.length ?? 0}</p>
              <p className="text-xs text-muted-foreground mt-0.5">{t("student.assignments.totalPending")}</p>
            </CardContent>
          </Card>
        </div>

        {/* Pending Assignments - quick view */}
        {isPendingLoading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-24 w-full rounded-xl" />
            ))}
          </div>
        ) : pendingAssignments && pendingAssignments.length > 0 ? (
          <div className="space-y-6">
            {overdueAssignments.length > 0 && (
              <section>
                <h2 className="text-sm font-semibold text-destructive uppercase tracking-wide mb-3 flex items-center gap-1.5">
                  <AlertCircle className="h-4 w-4" />
                  {t("student.assignments.overdue")}
                </h2>
                <div className="space-y-3">
                  {overdueAssignments.map((assignment) => (
                    <AssignmentRow
                      key={assignment.id}
                      assignment={assignment as EnrichedAssignment}
                      onSubmit={() => setSubmitTarget(assignment)}
                    />
                  ))}
                </div>
              </section>
            )}

            {upcomingAssignments.length > 0 && (
              <section>
                <h2 className="text-sm font-semibold text-warning uppercase tracking-wide mb-3 flex items-center gap-1.5">
                  <Clock className="h-4 w-4" />
                  {t("student.assignments.dueThisWeek")}
                </h2>
                <div className="space-y-3">
                  {upcomingAssignments.map((assignment) => (
                    <AssignmentRow
                      key={assignment.id}
                      assignment={assignment as EnrichedAssignment}
                      onSubmit={() => setSubmitTarget(assignment)}
                    />
                  ))}
                </div>
              </section>
            )}

            {(() => {
              const others = pendingAssignments.filter(
                (a) =>
                  !overdueAssignments.find((o) => o.id === a.id) &&
                  !upcomingAssignments.find((u) => u.id === a.id)
              );
              return others.length > 0 ? (
                <section>
                  <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3 flex items-center gap-1.5">
                    <FileText className="h-4 w-4" />
                    {t("student.assignments.other")}
                  </h2>
                  <div className="space-y-3">
                    {others.map((assignment) => (
                      <AssignmentRow
                        key={assignment.id}
                        assignment={assignment as EnrichedAssignment}
                        onSubmit={() => setSubmitTarget(assignment)}
                      />
                    ))}
                  </div>
                </section>
              ) : null;
            })()}
          </div>
        ) : (
          <Card className="border-dashed bg-muted/20">
            <CardContent className="flex flex-col items-center justify-center p-16 text-center">
              <CheckCircle2 className="h-14 w-14 text-success mb-4" />
              <h3 className="text-xl font-semibold text-foreground mb-1">{t("student.assignments.allCaughtUp")}</h3>
              <p className="text-muted-foreground max-w-sm">
                {t("student.assignments.noPending")}
              </p>
            </CardContent>
          </Card>
        )}

        {/* By Course — full view including submitted */}
        <div className="pt-4 border-t">
          <h2 className="text-lg font-semibold mb-4 flex items-center gap-2">
            <BookOpen className="h-5 w-5 text-primary" />
            {t("student.assignments.byCourse")}
          </h2>

          {isCoursesLoading ? (
            <div className="space-y-4">
              {[1, 2].map((i) => (
                <Skeleton key={i} className="h-32 w-full rounded-xl" />
              ))}
            </div>
          ) : courses && courses.length > 0 ? (
            <div className="space-y-8">
              {courses.map((course) => (
                <div key={course.id} className="space-y-3">
                  <div className="flex items-center gap-2">
                    <div className="h-6 w-6 rounded bg-primary/10 flex items-center justify-center shrink-0">
                      <BookOpen className="h-3.5 w-3.5 text-primary" />
                    </div>
                    <span className="font-semibold text-sm">{course.title}</span>
                  </div>
                  <div className="pl-2">
                    <CourseAssignmentsList courseId={course.id} courseName={course.title} />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <Card className="border-dashed">
              <CardContent className="text-center py-10">
                <p className="text-muted-foreground text-sm">
                  {t("student.assignments.notEnrolled")}
                </p>
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      {/* Submit dialog for pending section */}
      <Dialog open={!!submitTarget} onOpenChange={(v) => !v && setSubmitTarget(null)}>
        {submitTarget && (
          <SubmitDialog
            assignment={submitTarget}
            onClose={() => setSubmitTarget(null)}
          />
        )}
      </Dialog>
    </StudentLayout>
  );
}
