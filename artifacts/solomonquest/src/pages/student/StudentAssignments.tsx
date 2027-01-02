import { useMyFeatures } from "@/lib/roleFeatures";
import { refreshAfterOwnWork } from "@/lib/gradesChanged";
import { useEffect, useRef, useState } from "react";
import { attachmentMaxBytes, attachmentMaxLabel } from "@/lib/uploadPolicy";
import { usePlatformStatus } from "@/lib/platformStatus";
import { readAssignmentDraft, writeAssignmentDraft } from "@/lib/deviceDrafts";
import { useAuth } from "@/contexts/AuthContext";
import { Link } from "wouter";
import { StudentLayout } from "@/components/layout/StudentLayout";
import { supabase } from "@/lib/supabase";
import { VideoPlayer } from "@/components/video/VideoPlayer";
import {
  useListPendingAssignments,
  useSubmitAssignment,
  useGetMyCourses,
  useListAssignments,
  getGetStudentStatsQueryKey,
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
  Camera,
  RotateCcw,
} from "lucide-react";
import { isPast, isToday, isWithinInterval, addDays, isValid } from "date-fns";
import { t } from "@/i18n";
import { formatDate, formatDateTime, formatTime } from "@/i18n/format";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import { EmptyState, LoadFailed } from "@/components/common/States";
import PageHeader from "@/components/layout/PageHeader";
import { Progress } from "@/components/ui/progress";
import { DesktopSuggestion } from "@/components/common/DesktopSuggestion";
import { useKeyboardSafeDialogStyle } from "@/hooks/use-keyboard-safe-dialog";
import { LockedLabel, NotOpenYetNotice } from "@/components/assignments/Schedule";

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

export function lateInfo(a: unknown): LateInfo {
  return (a ?? {}) as LateInfo;
}

/** The cutoff that applies to this student (an extension past it wins). */
function effectiveCutoff(info: LateInfo): string | null {
  if (!info.lateCutoffAt) return null;
  if (info.extendedDueDate && new Date(info.extendedDueDate) > new Date(info.lateCutoffAt)) return info.extendedDueDate;
  return info.lateCutoffAt;
}

/** Why the student can no longer submit, or null. */
export function submissionClosedReason(a: { dueDate?: string | null }, info: LateInfo): string | null {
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

export function getDuePriority(dueDate?: string | null): DuePriority {
  if (!dueDate) return "none";
  const date = new Date(dueDate);
  if (!isValid(date)) return "none";
  if (isPast(date) && !isToday(date)) return "overdue";
  if (isToday(date)) return "today";
  if (isWithinInterval(date, { start: new Date(), end: addDays(new Date(), 7) })) return "soon";
  return "future";
}

export function DueDateBadge({ dueDate, extended, done }: { dueDate?: string | null; extended?: boolean; done?: boolean }) {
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

/** Past this many characters of typed answer, a phone suggests a laptop keyboard. */
const LONG_ANSWER_CHARS = 600;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Touch devices get a "Take a photo" shortcut (the file picker offers the camera too). */
function isTouchDevice(): boolean {
  try {
    return typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
  } catch {
    return false;
  }
}

type UploadResult = { filePath: string | null; fileUrl: string | null; fileName: string };

/** POST the file with upload progress (fetch can't report it). */
function uploadWithProgress(
  url: string,
  file: File,
  token: string | undefined,
  onProgress: (pct: number) => void,
  register: (xhr: XMLHttpRequest) => void,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    register(xhr);
    xhr.open("POST", url);
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
    };
    xhr.onload = () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(xhr.responseText || "{}");
      } catch {
        /* non-JSON error page */
      }
      resolve({ status: xhr.status, body });
    };
    xhr.onerror = () => reject(new Error("network"));
    xhr.onabort = () => reject(new Error("aborted"));
    const form = new FormData();
    form.append("file", file);
    xhr.send(form);
  });
}

export function SubmitDialog({
  assignment,
  onClose,
}: {
  assignment: Assignment;
  onClose: () => void;
}) {
  usePlatformStatus(); // the size limit
  const queryClient = useQueryClient();
  const submitAssignment = useSubmitAssignment();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [fileUrl, setFileUrl] = useState("");
  // The note is kept as a draft on this device, so closing the sheet (or the
  // phone locking) doesn't lose a half-written answer. It is this account's
  // draft only: a classmate signing in on the same computer starts empty.
  const [comment, setComment] = useState(() => readAssignmentDraft(userId, assignment.id));
  // An actual uploaded file (POST /assignments/:id/submissions/upload) —
  // before this the only option was pasting a link.
  const [attached, setAttached] = useState<(UploadResult & { size: number | null }) | null>(null);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploadError, setUploadError] = useState<{ message: string; file: File | null } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const touch = isTouchDevice();
  // iPhone keyboard: keep the sheet (and its Submit footer) in the visible area.
  const keyboardStyle = useKeyboardSafeDialogStyle();

  useEffect(() => {
    writeAssignmentDraft(userId, assignment.id, comment);
  }, [userId, assignment.id, comment]);

  // Leaving mid-upload aborts it.
  useEffect(() => () => xhrRef.current?.abort(), []);

  const pick = (camera: boolean) => {
    const el = fileInput.current;
    if (!el) return;
    if (camera) {
      el.setAttribute("capture", "environment");
      el.setAttribute("accept", "image/*");
    } else {
      el.removeAttribute("capture");
      el.removeAttribute("accept");
    }
    el.value = "";
    el.click();
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    if (file.size > attachmentMaxBytes()) {
      setUploadError({ message: t("student.assignments.fileTooBig", { max: attachmentMaxLabel() }), file: null });
      return;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setUploadError({ message: t("student.assignments.uploadOffline"), file });
      return;
    }
    setUploading(true);
    setProgress(0);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const { status, body } = await uploadWithProgress(
        `/api/assignments/${assignment.id}/submissions/upload`,
        file,
        session?.access_token,
        setProgress,
        (xhr) => (xhrRef.current = xhr),
      );
      if (status < 200 || status >= 300) {
        // Too big / wrong type: retrying the same file can't help.
        const permanent = status === 413 || status === 422;
        const code = typeof body.code === "string" ? body.code : null;
        const message =
          status === 413
            ? t("student.assignments.fileTooBig", { max: attachmentMaxLabel() })
            : status === 422
            ? t("student.assignments.fileRejected")
            : code && SUBMIT_ERROR_CODES.includes(code)
            ? submitErrorMessage({ data: body })
            : t("student.assignments.uploadFailed");
        setUploadError({ message, file: permanent || code ? null : file });
        return;
      }
      setProgress(100);
      // filePath is what gets stored (the bucket is private); fileUrl is a
      // short-lived signed link, kept for older API versions.
      setAttached({
        filePath: (body.filePath as string | undefined) ?? null,
        fileUrl: (body.fileUrl as string | undefined) ?? null,
        fileName: (body.fileName as string | undefined) ?? file.name,
        size: file.size,
      });
    } catch (err: any) {
      if (err?.message === "aborted") return;
      // Network drop (or anything unexpected): the same file can be retried.
      setUploadError({
        message: navigator.onLine === false ? t("student.assignments.uploadOffline") : t("student.assignments.uploadFailed"),
        file,
      });
    } finally {
      xhrRef.current = null;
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
          writeAssignmentDraft(userId, assignment.id, "");
          queryClient.invalidateQueries({ queryKey: getGetStudentStatsQueryKey() });
          // The lists show the submitted / graded state, and what waited for this work.
          refreshAfterOwnWork(queryClient);
        },
        onError: (err: unknown) => {
          toast.error(
            typeof navigator !== "undefined" && navigator.onLine === false
              ? t("student.assignments.submitOffline")
              : submitErrorMessage(err)
          );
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
        <div className="flex flex-col items-center justify-center py-8 text-center gap-4" role="status" aria-live="polite">
          <div className="h-20 w-20 rounded-full bg-success/10 flex items-center justify-center">
            <CheckCircle2 className="h-10 w-10 text-success" aria-hidden="true" />
          </div>
          <div>
            <DialogTitle className="text-xl font-bold text-foreground">{t("student.assignments.submittedTitle")}</DialogTitle>
            <p className="text-muted-foreground mt-1 text-sm">
              {t("student.assignments.submittedBodyBefore")}<strong>{assignment.title}</strong>{t("student.assignments.submittedBodyAfter")}
            </p>
            {attached && (
              <p className="mt-2 text-xs text-muted-foreground break-all">{t("student.assignments.submittedFile", { name: attached.fileName })}</p>
            )}
          </div>
          <Button onClick={onClose} className="min-w-32">{t("common.done")}</Button>
        </div>
      </DialogContent>
    );
  }

  // Start date still ahead: the sheet explains when it opens; nothing to hand in yet.
  const notOpen = (assignment as { notOpenYet?: boolean }).notOpenYet === true;
  const opensAt = (assignment as { opensAt?: string | null }).opensAt ?? null;
  const showForm = !notOpen && (!isVideoType || !requireFullWatch || videoWatched);

  return (
    // Phones: a near full-screen sheet whose body scrolls under a fixed
    // header and a footer that keeps "Submit" in reach.
    <DialogContent style={keyboardStyle} className="max-w-lg p-0 gap-0 flex flex-col overflow-hidden max-h-[calc(100dvh-1rem)] sm:max-h-[90vh]">
      <DialogHeader className="px-5 pt-5 pb-3 pr-12 sm:px-6 sm:pr-12 border-b text-left">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-lg flex items-center justify-center shrink-0 bg-primary/10" aria-hidden="true">
            {isVideoType ? <Video className="h-5 w-5 text-primary" /> : <FileText className="h-5 w-5 text-primary" />}
          </div>
          <div className="min-w-0">
            <DialogTitle className="leading-tight break-words">{assignment.title}</DialogTitle>
            {assignment.courseTitle && (
              <p className="text-sm text-primary font-medium mt-0.5">{assignment.courseTitle}</p>
            )}
          </div>
        </div>
      </DialogHeader>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6 space-y-4">
      {/* Due date banner */}
      {assignment.dueDate && isValid(new Date(assignment.dueDate)) && (
        <div
          className={cn(
            "flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium px-3 py-2 rounded-lg",
            priority === "overdue"
              ? "bg-destructive/10 text-destructive"
              : priority === "today"
              ? "bg-warning/10 text-warning"
              : "bg-muted/50 text-muted-foreground"
          )}
        >
          <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">
          {t(
            priority === "overdue" ? "student.assignments.banner.overdueSince" : info.extendedDueDate ? "student.assignments.banner.extendedTo" : "student.assignments.banner.due",
            {
              date: t("student.assignments.dateAt", {
                date: formatDate(assignment.dueDate, { weekday: "long", month: "long", day: "numeric", year: "numeric" }),
                time: formatTime(assignment.dueDate),
              }),
            },
          )}
          </span>
          {assignment.pointsPossible != null && (
            <span className="font-semibold">{t("student.assignments.pts", { count: assignment.pointsPossible })}</span>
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
            <p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap break-words">{assignment.description}</p>
          )}
          {instructions && (
            <p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap break-words">{instructions}</p>
          )}
          {handoutUrl && /^https?:\/\//i.test(handoutUrl) && (
            <a
              href={handoutUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-10 items-center gap-1.5 text-sm font-medium text-primary hover:underline break-all"
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {t("student.assignments.openHandout")}
            </a>
          )}
        </div>
      )}

      {notOpen && <NotOpenYetNotice opensAt={opensAt} kind="assignment" />}

      {/* Video player for video assignments */}
      {!notOpen && isVideoType && videoUrl && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground/80">
            <Video className="h-4 w-4 text-primary" aria-hidden="true" />
            {t("student.assignments.watchVideo")}
            {requireFullWatch && (
              <span className="flex items-center gap-1 text-xs text-warning font-normal sm:ml-auto">
                <Lock className="h-3 w-3" aria-hidden="true" /> {t("student.assignments.mustWatch")}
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
            <div className="flex items-center gap-2 text-xs text-success font-semibold bg-success/10 border border-success/30 rounded-lg px-3 py-2" role="status">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              {t("student.assignments.videoWatched")}
            </div>
          )}
        </div>
      )}

      {/* Submission inputs (hidden for video-only if requireFullWatch but no extra submission) */}
      {showForm && (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="submission_file" className="flex flex-wrap items-center gap-1.5">
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              {t("student.assignments.uploadFile")}
              <span className="text-muted-foreground font-normal text-xs">{t("student.assignments.optionalMax", { max: attachmentMaxLabel() })}</span>
            </Label>
            {/* One file input; the buttons below open it as a file picker or
                straight to the camera. */}
            <input
              ref={fileInput}
              id="submission_file"
              type="file"
              className="sr-only"
              tabIndex={-1}
              disabled={uploading}
              onChange={(e) => handleFile(e.target.files?.[0])}
            />
            {attached ? (
              <div className="flex items-center gap-3 rounded-lg border bg-success/5 border-success/30 px-3 py-2 text-sm" data-testid="attached-file">
                <CheckCircle2 className="h-5 w-5 shrink-0 text-success" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium break-all line-clamp-2">{attached.fileName}</span>
                  {attached.size != null && <span className="block text-xs text-muted-foreground">{formatBytes(attached.size)}</span>}
                </span>
                <Button type="button" variant="ghost" size="sm" onClick={() => setAttached(null)}>
                  {t("common.remove")}
                </Button>
              </div>
            ) : uploading ? (
              <div className="rounded-lg border px-3 py-3 space-y-2" role="status" aria-live="polite">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="flex items-center gap-2 text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                    {t("student.assignments.uploadingPct", { pct: progress })}
                  </span>
                  <Button type="button" variant="ghost" size="sm" onClick={() => xhrRef.current?.abort()}>
                    {t("common.cancel")}
                  </Button>
                </div>
                <Progress value={progress} className="h-1.5" aria-label={t("student.assignments.uploading")} />
              </div>
            ) : (
              <div className={cn("grid gap-2", touch && "grid-cols-2")}>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => pick(false)}
                  className="h-auto min-h-14 flex-col gap-0.5 border-dashed py-3 whitespace-normal"
                >
                  <span className="flex items-center gap-2 font-semibold"><Upload className="h-4 w-4" aria-hidden="true" /> {t("student.assignments.chooseFile")}</span>
                  <span className="text-xs font-normal text-muted-foreground">{t("student.assignments.chooseFileHint", { max: attachmentMaxLabel() })}</span>
                </Button>
                {touch && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => pick(true)}
                    className="h-auto min-h-14 flex-col gap-0.5 border-dashed py-3 whitespace-normal"
                  >
                    <span className="flex items-center gap-2 font-semibold"><Camera className="h-4 w-4" aria-hidden="true" /> {t("student.assignments.takePhoto")}</span>
                    <span className="text-xs font-normal text-muted-foreground">{t("student.assignments.takePhotoHint")}</span>
                  </Button>
                )}
              </div>
            )}
            {uploadError && !uploading && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive" role="alert" data-testid="upload-error">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 break-words">{uploadError.message}</span>
                {uploadError.file && (
                  <Button type="button" variant="outline" size="sm" className="bg-card" onClick={() => handleFile(uploadError.file ?? undefined)}>
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> {t("common.retry")}
                  </Button>
                )}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="file_url" className="flex flex-wrap items-center gap-1.5">
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              {t("student.assignments.orPasteLink")}
              {!isVideoType && <span className="text-muted-foreground font-normal text-xs">{t("student.assignments.optionalParen")}</span>}
            </Label>
            <Input
              id="file_url"
              type="url"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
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
              data-not-kept=""
              placeholder={t("student.assignments.notePlaceholder")}
              className="min-h-[96px] resize-y"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
            {comment.trim() && (
              <p className="text-xs text-muted-foreground">{t("student.assignments.draftKept")}</p>
            )}
          </div>

          {/* Long written answers: suggest a laptop keyboard, never require it. */}
          {comment.length >= LONG_ANSWER_CHARS && (
            <DesktopSuggestion id={`assignment-writing:${assignment.id}`} reason={t("student.assignments.longAnswerHint")} />
          )}
        </div>
      )}
      </div>

      <DialogFooter className="flex-row gap-2 sm:space-x-0 border-t bg-background px-5 py-3 sm:px-6 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <Button variant="outline" onClick={onClose} className="shrink-0">
          {t("common.cancel")}
        </Button>
        <Button
          onClick={handleSubmit}
          disabled={submitAssignment.isPending || !canSubmit || uploading || !!closedReason || notOpen}
          className="gap-2 flex-1 sm:flex-none"
        >
          {submitAssignment.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <Send className="h-4 w-4" aria-hidden="true" />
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
  /** Something earlier in the course has to be done first: likewise. */
  locked?: boolean;
  lockTitle?: string | null;
}

function AssignmentRow({
  assignment,
  onSubmit,
}: {
  assignment: EnrichedAssignment;
  onSubmit: () => void;
}) {
  const { assignments_submit: maySubmit } = useMyFeatures();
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
                  maySubmit && (
                    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={onSubmit}>
                      {t("student.assignments.resubmit")}
                    </Button>
                  )
                )}
              </div>
            ) : assignment.notOpenYet || assignment.locked ? (
              <LockedLabel opensAt={assignment.opensAt} lockTitle={assignment.lockTitle} />
            ) : closedReason ? (
              <span className="text-xs font-medium text-destructive">{closedReason}</span>
            ) : !maySubmit ? (
              <span className="text-xs text-muted-foreground">{t("permissions.viewOnly")}</span>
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

  const { data: assignments, isLoading, isError, refetch } = useListAssignments(courseId, {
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

  // Not "no assignments": they couldn't be asked for.
  if (isError && !assignments) return <LoadFailed onRetry={() => void refetch()} />;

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
  const { data: pendingAssignments, isLoading: isPendingLoading, isError, refetch: refetchPending } = useListPendingAssignments();
  const pendingFailed = isError && !pendingAssignments;
  const { data: courses, isLoading: isCoursesLoading, isError: coursesFailed, refetch: refetchCourses } = useGetMyCourses();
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
      <div className="hidden md:block px-6 pt-4 pb-0">
        <Link href="/dashboard/student" className="flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors">
            <ArrowLeft className="h-4 w-4" />
            {t("student.backToDashboard")}
          </Link>
      </div>
      <div className="space-y-6 max-w-5xl mx-auto">
        <PageHeader
          icon={FileText}
          title={t("student.assignments.title")}
          description={t("student.assignments.description")}
        />

        {/* Summary Stats */}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(5.25rem,1fr))] gap-3 sm:gap-4">
          <Card className="border-destructive/30 bg-destructive/5">
            <CardContent className="px-2 py-4 text-center sm:px-4">
              <p className="text-2xl font-bold text-destructive">{pendingFailed ? "—" : overdueAssignments.length}</p>
              <p className="text-xs text-muted-foreground mt-0.5">{t("student.assignments.overdue")}</p>
            </CardContent>
          </Card>
          <Card className="border-warning/30 bg-warning/10  ">
            <CardContent className="px-2 py-4 text-center sm:px-4">
              <p className="text-2xl font-bold text-warning ">
                {pendingFailed ? "—" : upcomingAssignments.length}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">{t("student.assignments.dueThisWeek")}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="px-2 py-4 text-center sm:px-4">
              <p className="text-2xl font-bold text-foreground">{pendingFailed ? "—" : pendingAssignments?.length ?? 0}</p>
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
        ) : pendingFailed ? (
          <LoadFailed onRetry={() => void refetchPending()} />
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
          ) : coursesFailed ? (
            <LoadFailed onRetry={() => void refetchCourses()} />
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
