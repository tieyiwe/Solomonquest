import { useMyFeatures } from "@/lib/roleFeatures";
import { LoadFailed } from "@/components/common/States";
import { useEffect, useState } from "react";
import { Link, useParams } from "wouter";
import { fetchSubmissionFileUrl, openFreshLink } from "@/lib/privateFiles";
import { TeacherLayout } from "@/components/layout/TeacherLayout";
import { VideoLinkField } from "@/components/video/VideoLinkField";
import { canSaveVideoLink, parseVideoUrl } from "@/lib/videoUrl";
import { MAX_VIDEO_SECONDS, badVideoLength, formatVideoDuration, lengthAfterLinkChange, parseVideoDuration } from "@/lib/videoLength";
import { VideoLengthMissing } from "@/components/video/VideoLengthMissing";
import {
  useGetMyCourses,
  useListAssignments,
  useCreateAssignment,
  useUpdateAssignment,
  useListSubmissions,
  getListAssignmentsQueryKey,
  getListAssignmentsQueryOptions,
} from "@workspace/api-client-react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { authedApi } from "@/lib/authedApi";
import type { Assignment } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DeleteWorkDialog } from "@/components/deletion/DeleteWorkDialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Label } from "@/components/ui/label";
import {
  Plus,
  Loader2,
  FileText,
  Clock,
  Users,
  Eye,
  BookOpen,
  X,
  AlertCircle,
  Pencil,
  Trash2,
  ExternalLink,
  CheckCircle2,
  Video,
  Lock,
  ArrowLeft,
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import { ExtensionsPanel } from "@/components/assignments/ExtensionsPanel";
import { GradeBulkActions } from "@/components/bulk/GradeBulkActions";
import { useBulkSelection } from "@/components/bulk/useBulkSelection";
import { BulkHeaderCheckbox, BulkRowCheckbox } from "@/components/bulk/BulkActionBar";
import { refreshGraded } from "@/lib/gradesChanged";
import { useSaveMark } from "@/lib/saveMark";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";
import {
  ScheduleFields,
  ScheduleLine,
  ScheduledBadge,
  checkSchedule,
  isoToLocalInput,
  localInputToIso,
  scheduleApiError,
} from "@/components/assignments/Schedule";

interface RubricCriterionForm {
  id: string;
  name: string;
  maxPoints: string;
}

interface AssignmentFormData {
  title: string;
  description: string;
  instructions: string;
  file_url: string;
  /** Local "yyyy-MM-ddTHH:mm"; "" = open as soon as it is published. */
  available_from: string;
  due_date: string;
  points: string;
  assignment_type: "standard" | "video";
  video_url: string;
  require_full_watch: boolean;
  /** Video length as typed/shown ("m:ss", "h:mm:ss" or seconds); "" = unknown. */
  video_duration: string;
  rubric: RubricCriterionForm[];
  allow_late_submissions: boolean;
  late_penalty_per_day: string;
  late_penalty_max: string;
  late_cutoff_at: string;
  is_published: boolean;
}

const emptyForm: AssignmentFormData = {
  title: "",
  description: "",
  instructions: "",
  file_url: "",
  available_from: "",
  due_date: "",
  points: "100",
  assignment_type: "standard",
  video_url: "",
  require_full_watch: true,
  video_duration: "",
  rubric: [],
  allow_late_submissions: true,
  late_penalty_per_day: "0",
  late_penalty_max: "100",
  late_cutoff_at: "",
  is_published: false,
};

/**
 * Reads the video's real length in a hidden <video preload="metadata">, so
 * the server can check students' watch progress against it instead of the
 * length their own browser reports. Hosted pages (YouTube, Google Drive) and files
 * the browser can't open fail here; the teacher then types the length.
 */
function useVideoMetadataDuration(url: string) {
  const [src, setSrc] = useState("");
  const [state, setState] = useState<{ status: "idle" | "loading" | "ok" | "error"; seconds: number | null; for: string }>({
    status: "idle",
    seconds: null,
    for: "",
  });
  // Wait until the teacher stops typing before loading anything.
  useEffect(() => {
    const u = url.trim();
    const t = setTimeout(() => setSrc(/^https?:\/\/\S+$/i.test(u) ? u : ""), 500);
    return () => clearTimeout(t);
  }, [url]);
  useEffect(() => {
    setState({ status: src ? "loading" : "idle", seconds: null, for: src });
  }, [src]);
  const probe = src ? (
    <video
      key={src}
      src={src}
      preload="metadata"
      muted
      playsInline
      aria-hidden="true"
      className="hidden"
      data-testid="video-duration-probe"
      onLoadedMetadata={(e) => {
        const d = e.currentTarget.duration;
        if (Number.isFinite(d) && d > 0 && d <= MAX_VIDEO_SECONDS) setState({ status: "ok", seconds: d, for: src });
        else setState({ status: "error", seconds: null, for: src });
      }}
      onError={() => setState({ status: "error", seconds: null, for: src })}
    />
  ) : null;
  return { ...state, probe };
}

function toFormData(a: Assignment & { instructions?: string | null; fileUrl?: string | null }): AssignmentFormData {
  const rubric = (a as any).rubric as { id: string; name: string; maxPoints: number }[] | null;
  return {
    title: a.title ?? "",
    description: a.description ?? "",
    instructions: (a as any).instructions ?? "",
    file_url: (a as any).fileUrl ?? "",
    // Local time for the datetime-local input (slicing the UTC string
    // shifted the time by the teacher's UTC offset on every edit).
    due_date: isoToLocalInput(a.dueDate),
    available_from: isoToLocalInput((a as any).availableFrom),
    points: a.pointsPossible == null ? "" : String(a.pointsPossible),
    assignment_type: (a as any).assignmentType ?? "standard",
    video_url: (a as any).videoUrl ?? "",
    require_full_watch: (a as any).requireFullWatch ?? true,
    video_duration: (a as any).videoDurationSeconds ? formatVideoDuration((a as any).videoDurationSeconds) : "",
    rubric: (rubric ?? []).map((c) => ({ id: c.id, name: c.name, maxPoints: String(c.maxPoints) })),
    allow_late_submissions: (a as any).allowLateSubmissions !== false,
    late_penalty_per_day: String((a as any).latePenaltyPerDay ?? 0),
    late_penalty_max: String((a as any).latePenaltyMax ?? 100),
    late_cutoff_at: isoToLocalInput((a as any).lateCutoffAt),
    is_published: a.isPublished === true,
  };
}

const SUBMISSION_STATUSES = ["submitted", "graded", "pending", "late", "returned", "draft", "missing"];
function submissionStatusLabel(status: string): string {
  return SUBMISSION_STATUSES.includes(status) ? t(`assignment.status.${status}`) : status;
}

function SubmissionsPanel({
  assignmentId,
  assignmentTitle,
  pointsPossible,
  dueDate,
  onClose,
}: {
  assignmentId: string;
  assignmentTitle: string;
  pointsPossible?: number | null;
  dueDate?: string | null;
  onClose: () => void;
}) {
  const { data: submissions, isLoading, isError, refetch } = useListSubmissions(assignmentId, {
    query: { enabled: !!assignmentId },
  });
  const { assignments_grade: mayGrade } = useMyFeatures();
  const { saveMark, saving } = useSaveMark();
  const queryClient = useQueryClient();
  const selection = useBulkSelection((submissions ?? []).map((sub) => sub.id));

  const handleGrade = (submissionId: string, grade: number, seenGradedAt: string | null, onRefused: () => void) => {
    if (!Number.isFinite(grade) || grade < 0 || (pointsPossible != null && grade > pointsPossible)) {
      toast.error(t("teacher.gradebook.gradeRange", { max: pointsPossible ?? "∞" }));
      onRefused();
      return;
    }
    void saveMark(assignmentId, submissionId, grade, seenGradedAt, onRefused);
  };

  return (
    <Card className="border-primary/30 bg-primary/5">
      <CardHeader className="pb-3 flex flex-row items-center justify-between">
        <div>
          <CardTitle className="text-sm">{t("assignment.submissionsFor", { title: assignmentTitle })}</CardTitle>
          <CardDescription className="text-xs mt-0.5">
            {submissions && t("assignment.submissionCount", { count: submissions.length })}
          </CardDescription>
        </div>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label={t("common.close")}>
          <X className="h-4 w-4" />
        </Button>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="space-y-2">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        ) : !submissions ? (
          <LoadFailed onRetry={() => void refetch()} />
        ) : submissions.length > 0 ? (
          <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10"><BulkHeaderCheckbox selection={selection} /></TableHead>
                <TableHead className="text-xs">{t("common.roles.student")}</TableHead>
                <TableHead className="text-xs">{t("assignment.fileContent")}</TableHead>
                <TableHead className="text-xs">{t("teacher.attendance.status")}</TableHead>
                <TableHead className="text-xs w-36">{t("teacher.gradebook.gradeNoun")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {submissions.map((sub) => (
                <TableRow key={sub.id} data-state={selection.isSelected(sub.id) ? "selected" : undefined}>
                  <TableCell className="w-10 py-2">
                    <BulkRowCheckbox selection={selection} id={sub.id} name={sub.studentName || t("assignment.extensions.studentLower")} />
                  </TableCell>
                  <TableCell className="text-sm font-medium py-2">
                    {sub.studentName || sub.studentId}
                  </TableCell>
                  <TableCell className="py-2">
                    {/* A file submission can also carry a note — show both. */}
                    {(sub as any).fileUrl && (
                      <a
                        href={(sub as any).fileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => {
                          // Signed links expire after an hour; open a fresh one.
                          e.preventDefault();
                          void openFreshLink(() => fetchSubmissionFileUrl(sub.id), (sub as any).fileUrl);
                        }}
                        className="text-xs text-primary flex items-center gap-1 hover:underline"
                      >
                        <ExternalLink className="h-3 w-3" />
                        {(sub as any).fileName || t("common.download")}
                      </a>
                    )}
                    {sub.content ? (
                      <span className="text-xs text-muted-foreground line-clamp-2 max-w-[180px]">
                        {sub.content}
                      </span>
                    ) : !(sub as any).fileUrl ? (
                      <span className="text-xs text-muted-foreground">—</span>
                    ) : null}
                  </TableCell>
                  <TableCell className="py-2">
                    <div className="flex flex-col items-start gap-1">
                      <Badge
                        variant={
                          sub.status === "graded"
                            ? "default"
                            : sub.status === "submitted"
                            ? "secondary"
                            : "outline"
                        }
                        className="text-xs capitalize"
                      >
                        {submissionStatusLabel(sub.status)}
                      </Badge>
                      {(sub as any).submittedLate && (
                        <Badge variant="outline" className="text-[11px] border-warning/50 text-warning">
                          {t("assignment.late")} {(sub as any).daysLate ? t("assignment.daysShort", { count: (sub as any).daysLate }) : ""}
                          {(sub as any).latePenaltyPercent > 0 ? ` · −${(sub as any).latePenaltyPercent}%` : ""}
                        </Badge>
                      )}
                      {(sub as any).extension && (
                        <span className="text-[11px] text-muted-foreground">
                          {t("assignment.extTo", { date: formatDate((sub as any).extension.extendedDueAt, { month: "short", day: "numeric" }) })}
                          {(sub as any).extension.waivePenalty ? ` ${t("assignment.waived")}` : ""}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="py-2">
                    <div className="flex items-center gap-1">
                      <Input
                        // Remount when the saved score changes (a bulk grade) so the box shows it.
                        key={`${sub.id}:${(sub as any).rawGrade ?? sub.grade ?? ""}`}
                        type="number"
                        aria-label={t("assignment.scoreFor", { name: sub.studentName || t("assignment.extensions.studentLower") })}
                        // The raw (pre-penalty) score — grade has any late
                        // penalty applied already; re-saving it would
                        // apply the penalty twice.
                        defaultValue={(sub as any).rawGrade ?? sub.grade ?? ""}
                        className="h-7 w-16 text-xs"
                        // Enter saves too (it used to do nothing: the score was saved only on leaving the box).
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.currentTarget.blur();
                        }}
                        onBlur={(e) => {
                          // Only a changed score is saved: re-saving on every
                          // blur (tabbing through the column) re-sent the grade
                          // notification to the student and parents each time.
                          const current = (sub as any).rawGrade ?? sub.grade ?? null;
                          const box = e.target;
                          // Emptied or refused: the score that counts is shown again.
                          const back = () => { box.value = current == null ? "" : String(current); };
                          if (box.value === "") back();
                          else if (Number(box.value) !== (current == null ? null : Number(current))) handleGrade(sub.id, Number(box.value), (sub as any).gradedAt ?? null, back);
                        }}
                        disabled={!mayGrade || saving.includes(sub.id)}
                      />
                      <span className="text-xs text-muted-foreground">
                        /{pointsPossible ?? "?"}
                      </span>
                    </div>
                    {(sub as any).latePenaltyPercent > 0 && sub.grade != null && (
                      <p className="text-[11px] text-warning mt-0.5">{t("assignment.countsAs", { grade: sub.grade })}</p>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </div>
        ) : null}
        {!mayGrade && submissions?.length ? null : submissions && submissions.length > 0 ? (
          <GradeBulkActions
            submissions={submissions.map((sub) => ({ id: sub.id, studentName: sub.studentName || sub.studentId, hasRubricScores: Object.keys((sub as any).rubricScores ?? {}).length > 0 }))}
            pointsPossible={pointsPossible ?? null}
            selection={selection}
            onFinished={() => {
              refetch();
              refreshGraded(queryClient);
            }}
          />
        ) : submissions ? (
          <div className="text-center py-6">
            <Clock className="h-7 w-7 mx-auto text-muted-foreground/50 mb-2" />
            <p className="text-xs text-muted-foreground">{t("assignment.noSubmissions")}</p>
          </div>
        ) : null}
        {mayGrade && (
          <div className="mt-4">
            <ExtensionsPanel assignmentId={assignmentId} dueDate={dueDate} onChanged={() => refetch()} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AssignmentFormDialog({
  open,
  onOpenChange,
  courseId,
  editAssignment,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  courseId: string;
  editAssignment: (Assignment & { instructions?: string | null; fileUrl?: string | null }) | null;
  onSuccess: () => void;
}) {
  const createAssignment = useCreateAssignment();
  const updateAssignment = useUpdateAssignment();

  const [form, setForm] = useState<AssignmentFormData>(
    editAssignment ? toFormData(editAssignment) : emptyForm
  );

  // Reset when dialog opens/closes or editAssignment changes
  const handleOpenChange = (v: boolean) => {
    if (v) {
      setForm(editAssignment ? toFormData(editAssignment) : emptyForm);
    }
    onOpenChange(v);
  };

  const isEditing = !!editAssignment;
  // The link saved on this assignment: an older direct-file link may stay.
  const savedVideoUrl = ((editAssignment as any)?.videoUrl as string | null | undefined) ?? null;
  const isPending = createAssignment.isPending || updateAssignment.isPending;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) {
      toast.error(t("assignment.form.errTitle"));
      return;
    }
    // Start / due: due after start (a start in the past only warns).
    const schedule = checkSchedule(form.available_from, form.due_date, { creating: !isEditing });
    if (schedule.error) {
      toast.error(schedule.error);
      return;
    }

    const isVideo = form.assignment_type === "video";
    if (isVideo && !form.video_url.trim()) {
      toast.error(t("assignment.form.errVideoUrl"));
      return;
    }
    const parsedVideo = isVideo ? parseVideoUrl(form.video_url) : null;
    if (isVideo && (!parsedVideo || !canSaveVideoLink(form.video_url, savedVideoUrl))) {
      toast.error(t("video.link.unsupported"));
      return;
    }
    const videoDuration = isVideo ? parseVideoDuration(form.video_duration) : null;
    if (isVideo && badVideoLength(videoDuration)) {
      toast.error(t("assignment.form.errVideoLength"));
      return;
    }
    // "Must watch" needs the length: watching is checked against it, and Drive
    // can't report watching at all (students confirm once that time has
    // passed). One saved without it before may stay as it is.
    const savedWithout = (editAssignment as any)?.videoLengthMissing === true && form.video_url.trim() === (savedVideoUrl ?? "").trim();
    if (isVideo && form.require_full_watch && videoDuration === null && !savedWithout) {
      toast.error(parsedVideo?.kind === "drive" ? t("assignment.form.errDriveLength") : t("video.link.lengthRequired"));
      return;
    }

    const perDay = Number(form.late_penalty_per_day || 0);
    const maxPenalty = Number(form.late_penalty_max || 100);
    if (!Number.isFinite(perDay) || perDay < 0 || perDay > 100 || !Number.isFinite(maxPenalty) || maxPenalty < 0 || maxPenalty > 100) {
      toast.error(t("assignment.form.errPenalty"));
      return;
    }
    if (form.file_url.trim() && !/^https?:\/\/[^\s/]+/i.test(form.file_url.trim())) {
      toast.error(t("assignment.form.errLink"));
      return;
    }
    if (form.late_cutoff_at && isNaN(Date.parse(form.late_cutoff_at))) {
      toast.error(t("assignment.form.errCutoff"));
      return;
    }
    if (form.late_cutoff_at && form.due_date && Date.parse(form.late_cutoff_at) < Date.parse(form.due_date)) {
      toast.error(t("assignment.form.errCutoffAfter"));
      return;
    }

    const points = form.points.trim() === "" ? null : Number(form.points);
    if (points !== null && (!Number.isInteger(points) || points < 0 || points > 10000)) {
      toast.error(t("assignment.form.errPoints"));
      return;
    }

    const rubricRows = form.rubric.filter((c) => c.name.trim());
    for (const c of rubricRows) {
      const max = Number(c.maxPoints);
      if (!c.name.trim() || !Number.isFinite(max) || max <= 0) {
        toast.error(t("assignment.form.errCriterion", { name: c.name || t("assignment.form.unnamed") }));
        return;
      }
    }

    const payload = {
      course_id: courseId,
      title: form.title.trim(),
      // Emptied while editing: null clears it (undefined is left out of the
      // request, so the old text, or the old attachment, stayed).
      description: form.description || (isEditing ? null : undefined),
      instructions: form.instructions || (isEditing ? null : undefined),
      file_url: form.file_url.trim() || (isEditing ? null : undefined),
      // datetime-local is the teacher's local time; send an absolute time
      // (the server used to read it as UTC, moving deadlines by hours).
      due_date: form.due_date ? new Date(form.due_date).toISOString() : isEditing ? null : undefined,
      // Empty = available as soon as it is published (null clears it on edit).
      available_from: localInputToIso(form.available_from),
      points: points ?? (isEditing ? null : undefined),
      assignment_type: form.assignment_type,
      video_url: isVideo ? form.video_url.trim() : undefined,
      require_full_watch: isVideo ? form.require_full_watch : undefined,
      // The real length, checked by the server on every watch-progress report.
      videoDurationSeconds: isVideo ? videoDuration : undefined,
      // [] on edit clears a rubric the teacher removed.
      rubric: rubricRows.length > 0 ? rubricRows.map((c) => ({ id: c.id, name: c.name.trim(), maxPoints: Number(c.maxPoints) })) : isEditing ? [] : undefined,
      isPublished: form.is_published,
      allow_late_submissions: form.allow_late_submissions,
      late_penalty_per_day: form.allow_late_submissions ? perDay : 0,
      late_penalty_max: maxPenalty,
      late_cutoff_at: form.late_cutoff_at ? new Date(form.late_cutoff_at).toISOString() : null,
    };

    if (isEditing && editAssignment) {
      updateAssignment.mutate(
        {
          id: editAssignment.id,
          data: {
            title: payload.title,
            ...(payload as any),
          },
        },
        {
          onSuccess: () => {
            toast.success(t("assignment.form.updated"));
            onOpenChange(false);
            onSuccess();
          },
          onError: (err: any) => toast.error(err?.data?.code === "unsupported_video_link" ? t("video.link.unsupported") : err?.data?.code === "video_length_required" ? t("video.link.lengthRequired") : scheduleApiError(err?.data) ?? (["points_below_grades", "marks_not_updated"].includes(err?.data?.code) ? String(err.data.error) : t("assignment.form.updateError"))),
        }
      );
    } else {
      createAssignment.mutate(
        {
          courseId,
          data: {
            title: payload.title,
            ...(payload as any),
          },
        },
        {
          onSuccess: () => {
            toast.success(form.is_published ? t("course.detail.assignmentCreatedPublished") : t("course.detail.assignmentSavedDraft"));
            onOpenChange(false);
            onSuccess();
          },
          onError: (err: any) => toast.error(err?.data?.code === "unsupported_video_link" ? t("video.link.unsupported") : err?.data?.code === "video_length_required" ? t("video.link.lengthRequired") : scheduleApiError(err?.data) ?? t("assignment.form.createError")),
        }
      );
    }
  };

  const set = (key: keyof AssignmentFormData) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  // Only a direct file can be read by a hidden <video>; a YouTube length
  // comes from the preview player instead (onYouTubeDuration).
  const formVideo = form.assignment_type === "video" ? parseVideoUrl(form.video_url) : null;
  const meta = useVideoMetadataDuration(open && formVideo?.kind === "file" ? form.video_url : "");
  const [playerLengthFor, setPlayerLengthFor] = useState<string | null>(null);
  const onYouTubeDuration = (seconds: number, forUrl: string) => {
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_VIDEO_SECONDS) return;
    const text = formatVideoDuration(seconds);
    setForm((f) => (f.video_url.trim() !== forUrl || f.video_duration === text ? f : { ...f, video_duration: text }));
    setPlayerLengthFor(forUrl);
  };
  const lengthFromPlayer = playerLengthFor !== null && playerLengthFor === form.video_url.trim();
  // A length read from the file itself always wins over a typed one. A length
  // filled in automatically for a previous link is cleared if the new link
  // can't be read, so it never sticks to the wrong video.
  const [autoFilledFor, setAutoFilledFor] = useState<string | null>(null);
  useEffect(() => {
    if (meta.status === "ok" && meta.seconds) {
      const text = formatVideoDuration(meta.seconds);
      setForm((f) => (f.video_duration === text ? f : { ...f, video_duration: text }));
      setAutoFilledFor(meta.for);
    } else if (meta.status === "error" && autoFilledFor && autoFilledFor !== meta.for) {
      setForm((f) => ({ ...f, video_duration: "" }));
      setAutoFilledFor(null);
    }
  }, [meta.status, meta.seconds, meta.for]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEditing ? t("assignment.form.editTitle") : t("assignment.form.createTitle")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Assignment Type Selector */}
          <div className="space-y-1.5">
            <Label>{t("assignment.form.type")}</Label>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-2">
              {(["standard", "video"] as const).map((type) => (
                <button aria-pressed={form.assignment_type === type}
                  key={type}
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, assignment_type: type }))}
                  className={`flex min-h-11 min-w-0 items-center gap-2 px-3 py-2.5 rounded-lg border text-left text-sm font-medium transition-colors ${
                    form.assignment_type === type
                      ? "border-primary bg-primary/5 text-primary"
                      : "border-border text-muted-foreground hover:border-primary/50"
                  }`}
                >
                  {type === "video" ? <Video className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
                  {type === "standard" ? t("assignment.form.typeStandard") : t("assignment.form.typeVideo")}
                </button>
              ))}
            </div>
          </div>

          {/* Video URL + require full watch */}
          {form.assignment_type === "video" && (
            <div className="space-y-3 bg-muted/40 border border-dashed rounded-lg p-4">
              <VideoLinkField
                id="video_url"
                label={t("assignment.form.videoUrl")}
                value={form.video_url}
                onChange={(v) => setForm((f) => ({ ...f, video_url: v, video_duration: lengthAfterLinkChange(f.video_url, v, f.video_duration) }))}
                requireWatch={form.require_full_watch}
                onDuration={onYouTubeDuration}
                savedValue={savedVideoUrl}
              />
              <div className="space-y-1.5">
                <Label htmlFor="video_duration">{t("assignment.form.videoLength")}{form.require_full_watch && " *"}</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="video_duration"
                    inputMode="numeric"
                    placeholder="m:ss"
                    className="w-32"
                    value={form.video_duration}
                    onChange={set("video_duration")}
                    aria-describedby="video_duration_help"
                    aria-required={form.require_full_watch}
                  />
                  {meta.status === "loading" && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label={t("assignment.form.readingLength")} />}
                </div>
                <p id="video_duration_help" className="text-xs text-muted-foreground" aria-live="polite">
                  {lengthFromPlayer
                    ? t("assignment.form.lengthFromPlayer")
                    : formVideo?.kind === "drive"
                    ? t("assignment.form.lengthDrive")
                    : meta.status === "ok"
                    ? t("assignment.form.lengthRead")
                    : meta.status === "error"
                    ? t("assignment.form.lengthError")
                    : t("assignment.form.lengthAuto")}
                </p>
                {(editAssignment as any)?.videoLengthMissing && form.require_full_watch && !form.video_duration.trim() && <VideoLengthMissing />}
                {meta.probe}
              </div>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Lock className="h-4 w-4 text-warning" />
                  <div>
                    <p className="text-sm font-medium">{t("assignment.form.requireFullWatch")}</p>
                    <p className="text-xs text-muted-foreground">{t("assignment.form.requireFullWatchHint")}</p>
                  </div>
                </div>
                <Switch
                  checked={form.require_full_watch}
                  onCheckedChange={(v) => setForm((f) => ({ ...f, require_full_watch: v }))}
                />
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="title">{t("assignment.form.titleLabel")}</Label>
            <Input
              id="title"
              placeholder={t("assignment.form.titlePlaceholder")}
              value={form.title}
              onChange={set("title")}
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="description">{t("assignment.form.description")}</Label>
            <Textarea
              id="description"
              placeholder={t("assignment.form.descriptionPlaceholder")}
              className="resize-none"
              rows={3}
              value={form.description}
              onChange={set("description")}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="instructions">{t("assignment.form.instructions")}</Label>
            <Textarea
              id="instructions"
              placeholder={t("assignment.form.instructionsPlaceholder")}
              className="resize-none"
              rows={4}
              value={form.instructions}
              onChange={set("instructions")}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="file_url">{t("assignment.form.fileUrl")}</Label>
            <Input
              id="file_url"
              type="url"
              placeholder="https://..."
              value={form.file_url}
              onChange={set("file_url")}
            />
            <p className="text-xs text-muted-foreground">
              {t("assignment.form.fileUrlHint")}
            </p>
          </div>

          <ScheduleFields
            idPrefix="assignment"
            startId="available_from"
            dueId="due_date"
            start={form.available_from}
            due={form.due_date}
            onStartChange={(v) => setForm((f) => ({ ...f, available_from: v }))}
            onDueChange={(v) => setForm((f) => ({ ...f, due_date: v }))}
            creating={!isEditing}
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="points">{t("assignment.form.points")}</Label>
              <Input
                id="points"
                type="number"
                min={0}
                max={10000}
                step={1}
                value={form.points}
                onChange={set("points")}
                disabled={form.rubric.some((c) => c.name.trim())}
              />
              {form.rubric.some((c) => c.name.trim()) && (
                <p className="text-xs text-muted-foreground">{t("assignment.form.pointsFromRubric")}</p>
              )}
            </div>
          </div>

          <div className="space-y-3 rounded-lg border border-dashed p-4" data-testid="late-policy">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium">{t("assignment.form.acceptLate")}</p>
                <p className="text-xs text-muted-foreground">
                  {t("assignment.form.acceptLateHint")}
                </p>
              </div>
              <Switch
                aria-label={t("assignment.form.acceptLate")}
                checked={form.allow_late_submissions}
                onCheckedChange={(v) => setForm((f) => ({ ...f, allow_late_submissions: v }))}
              />
            </div>
            {form.allow_late_submissions && (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="late_penalty_per_day">{t("assignment.form.penaltyPerDay")}</Label>
                  <Input
                    id="late_penalty_per_day"
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    value={form.late_penalty_per_day}
                    onChange={set("late_penalty_per_day")}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="late_penalty_max">{t("assignment.form.penaltyMax")}</Label>
                  <Input
                    id="late_penalty_max"
                    type="number"
                    min={0}
                    max={100}
                    value={form.late_penalty_max}
                    onChange={set("late_penalty_max")}
                  />
                </div>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="late_cutoff_at">{t("assignment.form.cutoff")}</Label>
              <Input
                id="late_cutoff_at"
                type="datetime-local"
                value={form.late_cutoff_at}
                onChange={set("late_cutoff_at")}
              />
              <p className="text-xs text-muted-foreground">
                {t("assignment.form.cutoffHint")}
              </p>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label>{t("assignment.form.rubric")}</Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                onClick={() =>
                  setForm((f) => ({
                    ...f,
                    rubric: [...f.rubric, { id: crypto.randomUUID(), name: "", maxPoints: "10" }],
                  }))
                }
              >
                <Plus className="mr-1 h-3 w-3" />
                {t("assignment.form.addCriterion")}
              </Button>
            </div>
            {form.rubric.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("assignment.form.noRubric")}
              </p>
            ) : (
              <div className="space-y-2">
                {form.rubric.map((c, i) => (
                  <div key={c.id} className="flex items-center gap-2">
                    <Input
                      placeholder={t("assignment.form.criterionPlaceholder")}
                      value={c.name}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          rubric: f.rubric.map((r, ri) => (ri === i ? { ...r, name: e.target.value } : r)),
                        }))
                      }
                      className="flex-1"
                    />
                    <Input
                      type="number"
                      min={1}
                      placeholder={t("assignment.form.pts")}
                      value={c.maxPoints}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          rubric: f.rubric.map((r, ri) => (ri === i ? { ...r, maxPoints: e.target.value } : r)),
                        }))
                      }
                      className="w-20"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
                      onClick={() => setForm((f) => ({ ...f, rubric: f.rubric.filter((_, ri) => ri !== i) }))}
                        aria-label={t("assignment.form.removeCriterion")}
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
                <p className="text-xs text-muted-foreground">
                  {t("assignment.form.rubricTotal", { points: form.rubric.reduce((sum, c) => sum + (Number(c.maxPoints) || 0), 0), criteria: form.rubric.length })}
                </p>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border p-4">
            <div>
              <p className="text-sm font-medium">{t("assignment.form.publishLabel")}</p>
              <p className="text-xs text-muted-foreground">{t("assignment.form.publishHint")}</p>
            </div>
            <Switch
              aria-label={t("assignment.form.publishLabel")}
              checked={form.is_published}
              onCheckedChange={(v) => setForm((f) => ({ ...f, is_published: v }))}
              data-testid="assignment-publish-switch"
            />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {isEditing ? t("assignment.form.saveChanges") : t("assignment.form.createTitle")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** One course's assignments and their submissions (also on the admin's course page, without edit/delete). */
export function CourseAssignmentsPanel({
  courseId,
  courseName,
  onEdit,
  onDelete,
}: {
  courseId: string;
  courseName: string;
  onEdit?: (assignment: Assignment) => void;
  onDelete?: (assignment: Assignment) => void;
}) {
  const { assignments_manage: mayManage } = useMyFeatures();
  // A "new submission" notice links here with ?assignment=<id>: open its submissions.
  const [viewSubmissionsFor, setViewSubmissionsFor] = useState<string | null>(() => {
    try {
      return new URLSearchParams(window.location.search).get("assignment");
    } catch {
      return null;
    }
  });

  const { data: assignments, isLoading, isError, refetch } = useListAssignments(courseId, {
    query: { enabled: !!courseId },
  });

  const viewingAssignment = assignments?.find((a) => a.id === viewSubmissionsFor);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="h-6 w-6 rounded bg-primary/10 flex items-center justify-center shrink-0">
          <BookOpen className="h-3.5 w-3.5 text-primary" />
        </div>
        <span className="font-semibold text-sm">{courseName}</span>
        <Badge variant="outline" className="ml-1 text-xs">
          {assignments?.length ?? "—"}
        </Badge>
      </div>

      <div className="pl-2 space-y-2">
        {isLoading ? (
          <div className="space-y-2">
            {[1, 2].map((i) => (
              <Skeleton key={i} className="h-16 w-full rounded-lg" />
            ))}
          </div>
        ) : isError && !assignments ? (
          <LoadFailed onRetry={() => void refetch()} />
        ) : assignments && assignments.length > 0 ? (
          assignments.map((assignment) => (
            <Card
              key={assignment.id}
              className={cn(
                "hover:border-primary/40 transition-colors",
                viewSubmissionsFor === assignment.id && "border-primary"
              )}
            >
              <CardContent className="p-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="font-medium text-sm">{assignment.title}</h4>
                      {(assignment as any).assignmentType === "video" && (
                        <Badge variant="outline" className="text-xs gap-1 border-primary/30 text-primary">
                          <Video className="h-2.5 w-2.5" />
                          {t("assignment.list.video")}
                          {(assignment as any).requireFullWatch && <Lock className="h-2.5 w-2.5 ml-0.5" />}
                        </Badge>
                      )}
                      {(assignment as any).videoLengthMissing && <VideoLengthMissing short />}
                      {!assignment.isPublished && (
                        <Badge variant="secondary" className="text-xs">
                          {t("course.modules.draft")}
                        </Badge>
                      )}
                      <ScheduledBadge availableFrom={(assignment as any).availableFrom} />
                    </div>
                    <div className="flex gap-3 mt-1 text-xs text-muted-foreground flex-wrap">
                      <ScheduleLine availableFrom={(assignment as any).availableFrom} dueDate={assignment.dueDate} />
                      {assignment.pointsPossible != null && <span>{t("quiz.pts", { count: assignment.pointsPossible })}</span>}
                      {(assignment as any).allowLateSubmissions === false ? (
                        <span>{t("assignment.list.noLateWork")}</span>
                      ) : (assignment as any).latePenaltyPerDay > 0 ? (
                        <span>
                          {t("assignment.list.latePerDay", { pct: (assignment as any).latePenaltyPerDay })}
                          {(assignment as any).latePenaltyMax < 100 ? ` ${t("assignment.list.maxPct", { pct: (assignment as any).latePenaltyMax })}` : ""}
                        </span>
                      ) : null}
                      {(assignment as any).lateCutoffAt && (
                        <span>{t("assignment.list.cutoff", { date: formatDate((assignment as any).lateCutoffAt, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) })}</span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    {mayManage && onEdit && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => onEdit(assignment)}
                        className="h-8 px-2"
                        aria-label={t("common.edit")}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    {mayManage && onDelete && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => onDelete(assignment)}
                        className="h-8 px-2 text-destructive hover:text-destructive"
                        aria-label={t("common.delete")}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    <Button aria-expanded={viewSubmissionsFor === assignment.id}
                      size="sm"
                      variant={viewSubmissionsFor === assignment.id ? "default" : "outline"}
                      onClick={() =>
                        setViewSubmissionsFor(
                          viewSubmissionsFor === assignment.id ? null : assignment.id
                        )
                      }
                    >
                      <Eye className="h-3.5 w-3.5 mr-1.5" />
                      {viewSubmissionsFor === assignment.id ? t("assignment.list.hide") : t("assignment.list.submissions")}
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))
        ) : (
          <div className="text-center py-6 border border-dashed rounded-lg">
            <p className="text-sm text-muted-foreground">{t("assignment.list.noneInCourse")}</p>
          </div>
        )}

        {viewSubmissionsFor && viewingAssignment && (
          <SubmissionsPanel
            assignmentId={viewSubmissionsFor}
            assignmentTitle={viewingAssignment.title}
            pointsPossible={viewingAssignment.pointsPossible}
            dueDate={viewingAssignment.dueDate}
            onClose={() => setViewSubmissionsFor(null)}
          />
        )}
      </div>
    </div>
  );
}

export default function TeacherAssignments() {
  const { assignments_manage: mayManage, grades: seesGrades } = useMyFeatures();
  const queryClient = useQueryClient();
  // Also mounted at /dashboard/teacher/courses/:id/assignments (the course
  // page's "Assignments" link) — start filtered to that course instead of
  // ignoring the id and showing every course.
  const params = useParams<{ id?: string }>();
  const [selectedCourseId, setSelectedCourseId] = useState<string>(params.id ?? "");
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editAssignment, setEditAssignment] = useState<Assignment | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Assignment | null>(null);

  const { data: courses, isLoading: isCoursesLoading, isError: coursesFailed, refetch: refetchCourses } = useGetMyCourses();
  // The two summary tiles (they were a fixed "—"): every assignment of the
  // teacher's courses (the same lists the course panels load) and the
  // handed-in work still waiting for a mark.
  const courseIds = (courses ?? []).map((c) => c.id);
  const assignmentLists = useQueries({ queries: courseIds.map((id) => getListAssignmentsQueryOptions(id)) });
  const totalAssignments = assignmentLists.every((q) => q.isSuccess)
    ? assignmentLists.reduce((n, q) => n + (q.data?.length ?? 0), 0)
    : null;
  const { data: ungraded } = useQuery({
    queryKey: ["teacher-ungraded", courseIds.join(",")],
    enabled: courseIds.length > 0 && seesGrades,
    queryFn: () =>
      authedApi<{ submissions?: unknown[] }>(`/submissions?course_ids=${encodeURIComponent(courseIds.join(","))}&ungraded=1&limit=1000`).then(
        (d) => d.submissions?.length ?? 0
      ),
  });

  const handleCreate = () => {
    setEditAssignment(null);
    setIsFormOpen(true);
  };

  const handleEdit = (assignment: Assignment) => {
    setEditAssignment(assignment);
    setIsFormOpen(true);
  };

  const handleFormSuccess = () => {
    const courseId = editAssignment?.courseId || selectedCourseId;
    if (courseId) {
      queryClient.invalidateQueries({ queryKey: getListAssignmentsQueryKey(courseId) });
    }
    // Invalidate all course assignment queries to be safe
    courses?.forEach((c) => {
      queryClient.invalidateQueries({ queryKey: getListAssignmentsQueryKey(c.id) });
    });
  };

  const activeCourseId = selectedCourseId || courses?.[0]?.id || "";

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
            <h1 className="text-2xl font-bold tracking-tight text-foreground">{t("teacher.nav.assignments")}</h1>
            <p className="text-muted-foreground mt-1">
              {t("assignment.list.description")}
            </p>
          </div>
          {mayManage && (
            <Button onClick={handleCreate} disabled={!courses?.length} data-sq-action="new-assignment">
              <Plus className="mr-2 h-4 w-4" />
              {t("assignment.list.new")}
            </Button>
          )}
        </div>

        {/* Course Selector */}
        {!isCoursesLoading && courses && courses.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-sm font-medium text-muted-foreground whitespace-nowrap">
              {t("assignment.list.filterByCourse")}
            </label>
            <Select
              value={selectedCourseId || "__all__"}
              onValueChange={(v) => setSelectedCourseId(v === "__all__" ? "" : v)}
            >
              <SelectTrigger aria-label={t("assignment.list.filterByCourse")} className="w-64 max-w-full">
                <SelectValue placeholder={t("assignment.list.allCourses")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">{t("assignment.list.allCourses")}</SelectItem>
                {courses.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.title}
                    {(c as any).code ? ` (${(c as any).code})` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {/* Summary Stats */}
        {!isCoursesLoading && courses && courses.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
            <Card className="p-4">
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center">
                  <BookOpen className="h-4 w-4 text-primary" />
                </div>
                <div>
                  <div className="text-2xl font-bold">{courses.length}</div>
                  <div className="text-xs text-muted-foreground">{t("assignment.list.courses")}</div>
                </div>
              </div>
            </Card>
            <Card className="p-4">
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center">
                  <FileText className="h-4 w-4 text-primary" />
                </div>
                <div>
                  <div className="text-2xl font-bold" data-testid="total-assignments">{totalAssignments ?? "—"}</div>
                  <div className="text-xs text-muted-foreground">{t("assignment.list.totalAssignments")}</div>
                </div>
              </div>
            </Card>
            {seesGrades && <Card className="p-4 col-span-2 sm:col-span-1">
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-lg bg-warning/10 flex items-center justify-center">
                  <Users className="h-4 w-4 text-warning" />
                </div>
                <div>
                  <div className="text-2xl font-bold" data-testid="pending-grading">{ungraded ?? "—"}</div>
                  <div className="text-xs text-muted-foreground">{t("teacher.overview.pendingGrading")}</div>
                </div>
              </div>
            </Card>}
          </div>
        )}

        {/* Per-Course Assignments */}
        {isCoursesLoading ? (
          <div className="space-y-4">
            {[1, 2].map((i) => (
              <Skeleton key={i} className="h-32 w-full rounded-xl" />
            ))}
          </div>
        ) : courses && courses.length > 0 ? (
          <div className="space-y-6">
            {(selectedCourseId
              ? courses.filter((c) => c.id === selectedCourseId)
              : courses
            ).map((course) => (
              <CourseAssignmentsPanel
                key={course.id}
                courseId={course.id}
                courseName={course.title}
                onEdit={handleEdit}
                onDelete={setDeleteTarget}
              />
            ))}
          </div>
        ) : coursesFailed ? (
          <LoadFailed onRetry={() => void refetchCourses()} />
        ) : (
          <Card className="border-dashed">
            <CardContent className="text-center py-16">
              <AlertCircle className="h-12 w-12 mx-auto text-muted-foreground/50 mb-4" />
              <h3 className="font-semibold text-lg mb-2">{t("teacher.overview.noCourses")}</h3>
              <p className="text-muted-foreground text-sm">
                {t("assignment.list.needCourse")}
              </p>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Create / Edit Form Dialog */}
      {isFormOpen && (
        <AssignmentFormDialog
          open={isFormOpen}
          onOpenChange={setIsFormOpen}
          courseId={editAssignment?.courseId || activeCourseId}
          editAssignment={editAssignment}
          onSuccess={handleFormSuccess}
        />
      )}

      {/* Delete Confirm Dialog */}
      <DeleteWorkDialog
        kind="assignment"
        item={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDeleted={() => {
          if (deleteTarget) queryClient.invalidateQueries({ queryKey: getListAssignmentsQueryKey(deleteTarget.courseId) });
          setDeleteTarget(null);
        }}
      />
    </TeacherLayout>
  );
}
