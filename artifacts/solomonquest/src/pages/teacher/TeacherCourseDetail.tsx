import { TermLine } from "@/components/courses/TermLine";
import { pressable } from "@/lib/pressable";
import { loadFailed } from "@/lib/okJson";
import { useState, useRef } from "react";
import { openTab, useMyFeatures } from "@/lib/roleFeatures";
import { isVideoOrAudio, videoUploadHint, COURSE_RESOURCE_ACCEPT } from "@/lib/uploadPolicy";
import { AnnouncementsPanel } from "@/components/AnnouncementsPanel";
import { useParams, Link, useSearch } from "wouter";
import { TeacherLayout } from "@/components/layout/TeacherLayout";
import { StudentDetailDialog } from "@/components/StudentDetailDialog";
import { MessagePersonButton } from "@/components/chat/MessagePerson";
import { useAuth } from "@/contexts/AuthContext";
import { apiJson } from "@/lib/apiClient";
import {
  getGetMeQueryKey,
  useGetCourse,
  useGetCourseStudents,
  useListAssignments,
  useUpdateCourse,
  useCreateAssignment,
  useUpdateAssignment,
  useListSubmissions,
  useGetCourseAttendance,
  getGetCourseQueryKey,
  getListAssignmentsQueryKey,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TakeAttendanceCard } from "@/components/attendance/TakeAttendanceCard";
import { Skeleton } from "@/components/ui/skeleton";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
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
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Users,
  FileText,
  ArrowLeft,
  Video,
  Plus,
  Pencil,
  Check,
  X,
  Loader2,
  BookOpen,
  FolderOpen,
  ClipboardList,
  Clock,
  ExternalLink,
  Upload,
  Link2,
  Eye,
  EyeOff,
  CheckCircle2,
  UserCheck,
  Rocket,
  FileQuestion,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { useForm, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { EmptyState, LoadFailed } from "@/components/common/States";
import { CourseModulesManager } from "@/components/modules/CourseModulesManager";
import { CourseProgressTable } from "@/components/modules/CourseProgressTable";
import { refreshGraded } from "@/lib/gradesChanged";
import { useSaveMark } from "@/lib/saveMark";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";
import {
  ScheduleFields,
  ScheduleLine,
  ScheduledBadge,
  checkSchedule,
  localInputToIso,
  scheduleApiError,
} from "@/components/assignments/Schedule";

const makeAssignmentSchema = () => z.object({
  title: z.string().min(2, t("assignment.form.errTitle")),
  description: z.string().optional(),
  dueDate: z.string().optional(),
  availableFrom: z.string().optional(),
  // An empty box means "no maximum", as on the Assignments page, not zero (Number("") is 0).
  pointsPossible: z.union([z.string(), z.number()]).transform((v) => (String(v).trim() === "" ? undefined : Number(v)))
    .pipe(z.number({ error: t("assignment.form.errPoints") }).int(t("assignment.form.errPoints")).min(0, t("assignment.form.errPoints")).max(10000, t("assignment.form.errPoints")).optional()),
});

type AssignmentFormValues = z.infer<ReturnType<typeof makeAssignmentSchema>>;

const SUBMISSION_STATUSES = ["submitted", "graded", "pending", "late", "returned", "draft", "missing"];
function submissionStatusLabel(status: string): string {
  return SUBMISSION_STATUSES.includes(status) ? t(`assignment.status.${status}`) : status;
}

/** The score the teacher gave, before any late penalty. */
function rawGradeOf(sub: { grade?: number | null }): number | null {
  const v = (sub as { rawGrade?: number | null }).rawGrade ?? sub.grade;
  return v == null ? null : Number(v);
}

export default function TeacherCourseDetail() {
  const params = useParams();
  const courseId = params.id || "";
  const searchStr = useSearch();
  const searchParams = new URLSearchParams(searchStr);
  const [tab, setTab] = useState(searchParams.get("tab") || "overview");

  const { session, user } = useAuth();
  const bio = ((user as { bio?: string | null } | null)?.bio ?? "").trim();
  const queryClient = useQueryClient();

  const [viewStudentId, setViewStudentId] = useState<string | null>(null);
  const [isEditingDescription, setIsEditingDescription] = useState(false);
  const [editedDescription, setEditedDescription] = useState("");
  const [isEditingBio, setIsEditingBio] = useState(false);
  const [editedBio, setEditedBio] = useState("");
  const [savingBio, setSavingBio] = useState(false);
  const [isCreateAssignmentOpen, setIsCreateAssignmentOpen] = useState(false);
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string | null>(null);
  const [videoRoomUrl, setVideoRoomUrl] = useState<string | null>(null);
  const [isStartingVideo, setIsStartingVideo] = useState(false);
  const [resourceUrl, setResourceUrl] = useState("");
  const [resourceTitle, setResourceTitle] = useState("");
  const [resourceType, setResourceType] = useState<"link" | "file">("link");
  const [isUploadingResource, setIsUploadingResource] = useState(false);
  const [resourcePublishNow, setResourcePublishNow] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const features = useMyFeatures();
  const { data: course, isLoading: isCourseLoading, error: courseError, refetch: refetchCourse } = useGetCourse(courseId, {
    query: { enabled: !!courseId, queryKey: getGetCourseQueryKey(courseId) },
  });

  const { data: students, isLoading: isStudentsLoading, refetch: refetchStudents } = useGetCourseStudents(courseId, {
    query: { enabled: !!courseId },
  });

  const { data: assignments, isLoading: isAssignmentsLoading, refetch: refetchAssignments } = useListAssignments(courseId, {
    query: { enabled: !!courseId && features.assignments },
  });

  const { data: submissions, isLoading: isSubmissionsLoading, refetch: refetchSubmissions } = useListSubmissions(
    selectedAssignmentId || "",
    { query: { enabled: !!selectedAssignmentId } }
  );

  const { data: attendance } = useGetCourseAttendance(courseId, {
    query: { enabled: !!courseId && features.attendance },
  });

  const updateCourse = useUpdateCourse();
  const createAssignment = useCreateAssignment();
  const updateAssignment = useUpdateAssignment();
  const { saveMark, saving } = useSaveMark();

  const { data: resources, isLoading: isResourcesLoading, refetch: refetchResources } = useQuery<any[]>({
    queryKey: ["teacher-course-resources", courseId],
    queryFn: async () => {
      const res = await fetch(`/api/courses/${courseId}/resources`, {
        headers: { Authorization: `Bearer ${session?.access_token}` },
      });
      if (!res.ok) throw new Error(t("teacher.resources.loadError"));
      return res.json();
    },
    enabled: !!courseId && !!session && features.resources,
  });

  const { data: quizzes, isLoading: isQuizzesLoading, refetch: refetchQuizzes } = useQuery<any[]>({
    queryKey: ["teacher-course-quizzes", courseId],
    queryFn: async () => {
      const res = await fetch(`/api/quizzes?course_id=${courseId}`, {
        headers: { Authorization: `Bearer ${session?.access_token}` },
      });
      if (!res.ok) throw new Error(t("course.detail.quizzesLoadError"));
      return res.json();
    },
    enabled: !!courseId && !!session && features.quizzes,
  });

  const [publishOnCreate, setPublishOnCreate] = useState(false);

  const assignmentForm = useForm<AssignmentFormValues>({
    resolver: zodResolver(makeAssignmentSchema()) as Resolver<AssignmentFormValues>,
    defaultValues: { title: "", description: "", dueDate: "", availableFrom: "", pointsPossible: 100 },
  });

  const getInitials = (firstName?: string | null, lastName?: string | null) =>
    `${firstName?.[0] || ""}${lastName?.[0] || ""}`.toUpperCase() || "S";

  const handleSaveDescription = () => {
    updateCourse.mutate(
      { id: courseId, data: { description: editedDescription } },
      {
        onSuccess: () => {
          toast.success(t("course.detail.descriptionUpdated"));
          setIsEditingDescription(false);
          queryClient.invalidateQueries({ queryKey: getGetCourseQueryKey(courseId) });
        },
        onError: () => toast.error(t("course.detail.descriptionError")),
      }
    );
  };

  // The bio is the person's own, the one on My Profile. This card used to say
  // "Bio updated" without sending anything, and always showed "no bio yet".
  const handleSaveBio = async () => {
    if (!user?.id) return;
    setSavingBio(true);
    try {
      await apiJson(`/api/users/${user.id}`, { method: "PATCH", json: { bio: editedBio.trim() } });
      await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
      toast.success(t("course.detail.bioUpdated"));
      setIsEditingBio(false);
    } catch {
      toast.error(t("profile.saveFailed"));
    } finally {
      setSavingBio(false);
    }
  };

  const handleCreateAssignment = (data: AssignmentFormValues) => {
    const schedule = checkSchedule(data.availableFrom ?? "", data.dueDate ?? "", { creating: true });
    if (schedule.error) {
      toast.error(schedule.error);
      return;
    }
    createAssignment.mutate(
      {
        courseId,
        data: {
          ...data,
          // datetime-local is local time; send an absolute time (the server
          // read the bare value as UTC, shifting the deadline by hours).
          dueDate: data.dueDate ? new Date(data.dueDate).toISOString() : undefined,
          // Empty start = open as soon as it is published.
          availableFrom: localInputToIso(data.availableFrom ?? "") ?? undefined,
          isPublished: publishOnCreate,
        } as any,
      },
      {
        onSuccess: () => {
          toast.success(publishOnCreate ? t("course.detail.assignmentCreatedPublished") : t("course.detail.assignmentSavedDraft"));
          setIsCreateAssignmentOpen(false);
          assignmentForm.reset();
          setPublishOnCreate(false);
          queryClient.invalidateQueries({ queryKey: getListAssignmentsQueryKey(courseId) });
        },
        onError: (err: any) => toast.error(scheduleApiError(err?.data) ?? t("assignment.form.createError")),
      }
    );
  };

  const handleToggleAssignmentPublish = (assignmentId: string, publish: boolean) => {
    updateAssignment.mutate(
      { id: assignmentId, data: { isPublished: publish } as any },
      {
        onSuccess: () => {
          toast.success(publish ? t("course.detail.assignmentPublished") : t("course.detail.assignmentUnpublished"));
          queryClient.invalidateQueries({ queryKey: getListAssignmentsQueryKey(courseId) });
        },
        onError: () => toast.error(t("assignment.form.updateError")),
      }
    );
  };

  const handleToggleResourcePublish = async (resourceId: string, publish: boolean) => {
    try {
      const res = await fetch(`/api/courses/${courseId}/resources/${resourceId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({ isPublished: publish }),
      });
      if (!res.ok) throw new Error("Failed");
      toast.success(publish ? t("course.detail.resourcePublished") : t("course.detail.resourceUnpublished"));
      queryClient.invalidateQueries({ queryKey: ["teacher-course-resources", courseId] });
    } catch {
      toast.error(t("course.detail.resourceUpdateError"));
    }
  };

  const handleDeleteResource = async (resourceId: string) => {
    try {
      const res = await fetch(`/api/courses/${courseId}/resources/${resourceId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${session?.access_token}` },
      });
      if (!res.ok) throw new Error("Failed");
      toast.success(t("teacher.resources.removed"));
      queryClient.invalidateQueries({ queryKey: ["teacher-course-resources", courseId] });
    } catch {
      toast.error(t("teacher.resources.removeError"));
    }
  };

  // Unpublishing a quiz students have results on: the server says how many
  // stop counting, and does nothing until it is confirmed.
  const [unpublishQuiz, setUnpublishQuiz] = useState<{ id: string; title: string; students: number } | null>(null);

  const handleToggleQuizPublish = async (quizId: string, publish: boolean, confirmed = false) => {
    try {
      const res = await fetch(
        publish ? `/api/quizzes/${quizId}/publish` : `/api/quizzes/${quizId}`,
        {
          method: publish ? "POST" : "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session?.access_token}`,
          },
          body: publish ? undefined : JSON.stringify({ is_published: false, ...(confirmed ? { confirmUnpublish: true } : {}) }),
        }
      );
      if (res.status === 409) {
        const body = await res.json().catch(() => null);
        if (body?.code === "quiz_has_results") {
          setUnpublishQuiz({ id: quizId, title: quizzes?.find((q) => q.id === quizId)?.title ?? "", students: Number(body.students) || 0 });
          return;
        }
      }
      if (!res.ok) throw new Error("Failed");
      toast.success(publish ? t("course.detail.quizPublished") : t("course.detail.quizUnpublished"));
      queryClient.invalidateQueries({ queryKey: ["teacher-course-quizzes", courseId] });
      // Averages everywhere change with it.
      refreshGraded(queryClient);
    } catch {
      toast.error(t("course.detail.quizUpdateError"));
    }
  };

  const handleStartVideoClass = async () => {
    if (!courseId) return;
    setIsStartingVideo(true);
    try {
      // There is no /courses/:id/video/start route. POST /video/sessions
      // creates the video_sessions row that students' VideoTab polls for and
      // notifies enrolled students; joining a made-up room instead left
      // students with "No Active Session" and a different room.
      const res = await fetch(`/api/video/sessions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({ course_id: courseId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.room_name) {
        setVideoRoomUrl(`https://meet.jit.si/${data.room_name}`);
      } else {
        toast.error(data.error || t("course.detail.startLiveError"));
      }
    } catch {
      toast.error(t("course.detail.startLiveError"));
    } finally {
      setIsStartingVideo(false);
    }
  };

  const handleAddResource = async () => {
    if (!resourceTitle.trim()) {
      toast.error(t("teacher.resources.errTitle"));
      return;
    }
    if (resourceType === "link" && !resourceUrl.trim()) {
      toast.error(t("teacher.resources.errUrl"));
      return;
    }
    setIsUploadingResource(true);
    try {
      const res = await fetch(`/api/courses/${courseId}/resources`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({
          title: resourceTitle,
          resourceType: "link",
          externalUrl: resourceUrl,
          isPublished: resourcePublishNow,
        }),
      });
      if (!res.ok) throw new Error("Failed");
      toast.success(resourcePublishNow ? t("course.detail.resourceAddedPublished") : t("course.detail.resourceSavedDraft"));
      setResourceTitle("");
      setResourceUrl("");
      queryClient.invalidateQueries({ queryKey: ["teacher-course-resources", courseId] });
    } catch {
      toast.error(t("teacher.resources.addError"));
    } finally {
      setIsUploadingResource(false);
    }
  };

  const handleFileUpload = async (file: File) => {
    if (!file) return;
    if (isVideoOrAudio(file)) { toast.error(videoUploadHint()); return; }
    setIsUploadingResource(true);
    try {
      const filePath = `courses/${courseId}/${Date.now()}_${file.name}`;
      const { data, error } = await supabase.storage
        .from("course-resources")
        .upload(filePath, file, { upsert: false });

      if (error) throw error;

      const { data: publicData } = supabase.storage
        .from("course-resources")
        .getPublicUrl(data.path);

      const res = await fetch(`/api/courses/${courseId}/resources`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({
          title: resourceTitle || file.name,
          resourceType: "document",
          fileUrl: publicData.publicUrl,
          isPublished: resourcePublishNow,
        }),
      });
      if (!res.ok) throw new Error("Failed");
      toast.success(t("teacher.resources.uploaded"));
      setResourceTitle("");
      queryClient.invalidateQueries({ queryKey: ["teacher-course-resources", courseId] });
    } catch {
      toast.error(t("teacher.resources.uploadError"));
    } finally {
      setIsUploadingResource(false);
    }
  };

  const getAttendanceSummary = (studentId: string) => {
    if (!attendance) return { present: 0, total: 0 };
    // Same definition as the at-risk list: present + late attended, excused
    // left out of the count.
    const studentRecords = attendance.filter((r) => r.studentId === studentId && r.status !== "excused");
    return {
      present: studentRecords.filter((r) => r.status === "present" || r.status === "late").length,
      total: studentRecords.length,
    };
  };

  if (isCourseLoading) {
    return (
      <TeacherLayout>
        <div className="space-y-6">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-32 w-full rounded-xl" />
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      </TeacherLayout>
    );
  }

  // Without the course the page offered an empty description to edit, and
  // saving it replaced the real one.
  if (!course) {
    return (
      <TeacherLayout>
        {loadFailed(courseError)
          ? <LoadFailed onRetry={() => void refetchCourse()} />
          : <EmptyState icon={BookOpen} title={t("student.course.notFound")} />}
      </TeacherLayout>
    );
  }

  const selectedAssignment = assignments?.find((a) => a.id === selectedAssignmentId);

  return (
    <TeacherLayout>
      <div className="space-y-6 sq-wrap-buttons">
        {/* Back + Header */}
        <div>
          <Button variant="ghost" size="sm" asChild className="max-md:hidden mb-4 -ml-2 text-muted-foreground">
            <Link href="/dashboard/teacher">
              <ArrowLeft className="mr-2 h-4 w-4" />
              {t("teacher.nav.dashboard")}
            </Link>
          </Button>

          <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-2xl font-bold tracking-tight text-foreground">
                  {course?.title}
                </h1>
                <Badge variant={course?.isPublished ? "default" : "secondary"}>
                  {course?.isPublished ? t("course.modules.published") : t("course.modules.draft")}
                </Badge>
              </div>
              <p className="text-muted-foreground mt-1">
                {course?.code}
              </p>
              {course && <TermLine course={course} className="mt-1 text-sm" />}
            </div>

            <div className="flex flex-wrap items-center gap-2 md:shrink-0">
              {features.assignments && features.grades && features.assignments_grade && <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/teacher/courses/${courseId}/assignments`}>
                  <ClipboardList className="mr-2 h-4 w-4" />
                  {t("course.detail.gradeAssignments")}
                </Link>
              </Button>}
              {features.quizzes_manage && <Button variant="outline" size="sm" asChild>
                <Link href={`/dashboard/teacher/quiz-builder?courseId=${courseId}`}>
                  <Plus className="mr-2 h-4 w-4" />
                  {t("course.detail.createQuiz")}
                </Link>
              </Button>}
            </div>
          </div>

          {/* Quick Stats */}
          <div className="flex items-center gap-6 mt-4">
            <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <Users className="h-4 w-4" />
              <span className="font-medium text-foreground">{students?.length ?? "—"}</span> {t("course.detail.studentsWord", { count: students?.length || 0 })}
            </div>
            {features.assignments && <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <FileText className="h-4 w-4" />
              <span className="font-medium text-foreground">{assignments?.length || 0}</span> {t("course.detail.assignmentsWord", { count: assignments?.length || 0 })}
            </div>}
          </div>
        </div>

        {/* Session day: take the roll for this course (or start a session ad hoc). */}
        {features.attendance && <TakeAttendanceCard courseId={courseId} showEmpty />}

        {/* Tabs */}
        <Tabs value={openTab(tab, features)} onValueChange={setTab} className="space-y-4">
          <TabsList className="flex-wrap h-auto gap-1">
            <TabsTrigger value="overview">{t("course.detail.tabs.overview")}</TabsTrigger>
            <TabsTrigger value="students">
              {t("course.detail.tabs.students")} {students ? `(${students.length})` : ""}
            </TabsTrigger>
            <TabsTrigger value="modules">{t("course.detail.tabs.modules")}</TabsTrigger>
            <TabsTrigger value="progress">{t("course.detail.tabs.progress")}</TabsTrigger>
            {features.resources && <TabsTrigger value="resources">{t("course.detail.tabs.resources")}</TabsTrigger>}
            {features.assignments && (
              <TabsTrigger value="assignments">
                {t("course.detail.tabs.assignments")} {assignments ? `(${assignments.length})` : ""}
              </TabsTrigger>
            )}
            {features.quizzes && <TabsTrigger value="quizzes">{t("course.detail.tabs.quizzes")}</TabsTrigger>}
            {features.video && (
              <TabsTrigger value="video">
                <Video className="h-3.5 w-3.5 mr-1.5" />
                {t("course.detail.tabs.video")}
              </TabsTrigger>
            )}
          </TabsList>

          {/* MODULES TAB */}
          <TabsContent value="modules" className="space-y-4">
            <CourseModulesManager courseId={courseId} />
          </TabsContent>

          {/* PROGRESS TAB */}
          <TabsContent value="progress" className="space-y-4">
            <CourseProgressTable courseId={courseId} />
          </TabsContent>

          {/* OVERVIEW TAB */}
          <TabsContent value="overview" className="space-y-4">
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1 basis-40">
                  <CardTitle>{t("course.detail.courseDescription")}</CardTitle>
                  <CardDescription>{t("course.detail.courseDescriptionHint")}</CardDescription>
                </div>
                {features.course_content && !isEditingDescription && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setEditedDescription(course?.description || "");
                      setIsEditingDescription(true);
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5 mr-1.5" />
                    {t("common.edit")}
                  </Button>
                )}
              </CardHeader>
              <CardContent>
                {isEditingDescription ? (
                  <div className="space-y-3">
                    <Textarea
                      aria-label={t("course.detail.courseDescription")}
                      value={editedDescription}
                      onChange={(e) => setEditedDescription(e.target.value)}
                      rows={5}
                      className="resize-none"
                      placeholder={t("course.detail.descriptionPlaceholder")}
                    />
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        onClick={handleSaveDescription}
                        disabled={updateCourse.isPending}
                      >
                        {updateCourse.isPending ? (
                          <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                        ) : (
                          <Check className="h-3.5 w-3.5 mr-1.5" />
                        )}
                        {t("common.save")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setIsEditingDescription(false)}
                      >
                        <X className="h-3.5 w-3.5 mr-1.5" />
                        {t("common.cancel")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="text-foreground leading-relaxed">
                    {course?.description || (
                      <span className="text-muted-foreground italic">
                        {t("course.detail.noDescription")}
                      </span>
                    )}
                  </p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1 basis-40">
                  <CardTitle>{t("course.detail.bioTitle")}</CardTitle>
                  <CardDescription>{t("course.detail.bioHint")}</CardDescription>
                </div>
                {features.course_content && !isEditingBio && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setEditedBio(bio);
                      setIsEditingBio(true);
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5 mr-1.5" />
                    {t("common.edit")}
                  </Button>
                )}
              </CardHeader>
              <CardContent>
                {isEditingBio ? (
                  <div className="space-y-3">
                    <Textarea
                      aria-label={t("course.detail.bioTitle")}
                      value={editedBio}
                      onChange={(e) => setEditedBio(e.target.value)}
                      rows={4}
                      className="resize-none"
                      placeholder={t("course.detail.bioPlaceholder")}
                    />
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => void handleSaveBio()} disabled={savingBio}>
                        <Check className="h-3.5 w-3.5 mr-1.5" />
                        {t("common.save")}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setIsEditingBio(false)}>
                        <X className="h-3.5 w-3.5 mr-1.5" />
                        {t("common.cancel")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  bio ? (
                    <p className="whitespace-pre-line break-words text-sm text-foreground/80">{bio}</p>
                  ) : (
                    <p className="text-muted-foreground italic text-sm">
                      {t("course.detail.noBio")}
                    </p>
                  )
                )}
              </CardContent>
            </Card>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Card className="text-center p-6">
                <div className="text-3xl font-bold text-primary">{students?.length ?? "—"}</div>
                <div className="text-sm text-muted-foreground mt-1">{t("course.detail.enrolledStudents")}</div>
              </Card>
              {features.assignments && <Card className="text-center p-6">
                <div className="text-3xl font-bold text-primary">{assignments?.length ?? "—"}</div>
                <div className="text-sm text-muted-foreground mt-1">{t("course.detail.tabs.assignments")}</div>
              </Card>}
              {features.attendance && <Card className="text-center p-6">
                <div className="text-3xl font-bold text-success">
                  {attendance?.length ?? "—"}
                </div>
                <div className="text-sm text-muted-foreground mt-1">{t("course.detail.attendanceRecords")}</div>
              </Card>}
            </div>

            {features.announcements && <AnnouncementsPanel courseId={courseId} canPost={features.announcements_post} title={t("course.detail.announcements")} />}
          </TabsContent>

          {/* STUDENTS TAB */}
          <TabsContent value="students">
            <Card>
              <CardHeader>
                <CardTitle>{t("course.detail.enrolledStudents")}</CardTitle>
                <CardDescription>
                  {students && t("course.detail.studentsEnrolledIn", { count: students.length })}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {isStudentsLoading ? (
                  <div className="space-y-3">
                    {[1, 2, 3].map((i) => (
                      <Skeleton key={i} className="h-16 w-full rounded-lg" />
                    ))}
                  </div>
                ) : !students ? (
                  <LoadFailed onRetry={() => void refetchStudents()} />
                ) : students.length > 0 ? (
                  <div className="divide-y">
                    {students.map((student) => {
                      const att = getAttendanceSummary(student.id);
                      return (
                        <div key={student.id} className="flex items-center gap-2" data-testid="roster-row">
                        <button
                          onClick={() => setViewStudentId(student.id)}
                          className="min-w-0 flex-1 py-3 flex items-center justify-between gap-4 text-left hover:bg-muted/50 rounded-lg px-2 -ml-2 transition-colors"
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <Avatar className="h-9 w-9">
                              <AvatarImage src={student.avatarUrl || ""} />
                              <AvatarFallback className="text-xs">
                                {getInitials(student.firstName, student.lastName)}
                              </AvatarFallback>
                            </Avatar>
                            <div className="min-w-0 break-words">
                              <p className="font-medium text-sm">
                                {student.firstName} {student.lastName}
                              </p>
                              {student.email && <p className="text-xs text-muted-foreground">{student.email}</p>}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
                            {att.total > 0 && (
                              <div className="text-right">
                                <div className="text-sm font-medium">
                                  {att.present}/{att.total}
                                </div>
                                <div className="text-xs text-muted-foreground flex items-center gap-1">
                                  <UserCheck className="h-3 w-3" />
                                  {t("course.detail.attendance")}
                                </div>
                              </div>
                            )}
                            <Badge variant="outline" className="text-xs">
                              {t("course.detail.enrolled")}
                            </Badge>
                          </div>
                        </button>
                        <MessagePersonButton
                          labelFromSm
                          target={{ id: student.id, name: `${student.firstName ?? ""} ${student.lastName ?? ""}`.trim() || null, role: "student" }}
                        />
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="text-center py-12 border border-dashed rounded-lg">
                    <Users className="h-10 w-10 mx-auto text-muted-foreground/50 mb-3" />
                    <EmptyState compact icon={Users} title={t("teacher.gradebook.noStudentsTitle")} description={t("course.detail.noStudentsBody")} />
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* RESOURCES TAB */}
          <TabsContent value="resources" className="space-y-4">
            {features.resources_share && (
              <Card>
                <CardHeader>
                  <CardTitle>{t("teacher.resources.addResource")}</CardTitle>
                  <CardDescription>{t("teacher.resources.addResourceHint")}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex gap-2">
                    <Button aria-pressed={resourceType === "link"}
                      variant={resourceType === "link" ? "default" : "outline"}
                      size="sm"
                      onClick={() => setResourceType("link")}
                    >
                      <Link2 className="h-3.5 w-3.5 mr-1.5" />
                      {t("teacher.resources.link")}
                    </Button>
                    <Button aria-pressed={resourceType === "file"}
                      variant={resourceType === "file" ? "default" : "outline"}
                      size="sm"
                      onClick={() => setResourceType("file")}
                    >
                      <Upload className="h-3.5 w-3.5 mr-1.5" />
                      {t("teacher.resources.fileUpload")}
                    </Button>
                  </div>
  
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="teachercoursedetail-resource-title">{t("teacher.resources.resourceTitle")}</Label>
                      <Input id="teachercoursedetail-resource-title"
                        placeholder={t("teacher.resources.titlePlaceholder")}
                        value={resourceTitle}
                        onChange={(e) => setResourceTitle(e.target.value)}
                      />
                    </div>
  
                    {resourceType === "link" ? (
                      <div className="space-y-1.5">
                        <Label htmlFor="teachercoursedetail-url">URL</Label>
                        <Input id="teachercoursedetail-url"
                          placeholder="https://..."
                          value={resourceUrl}
                          onChange={(e) => setResourceUrl(e.target.value)}
                        />
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <Label>{t("course.detail.file")}</Label>
                        <div
                          className="border-2 border-dashed border-border rounded-lg p-6 text-center cursor-pointer hover:border-primary/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => fileInputRef.current?.click()}
                          {...pressable(() => fileInputRef.current?.click())}
                        >
                          <Upload className="h-8 w-8 mx-auto text-muted-foreground mb-2" />
                          <p className="text-sm text-muted-foreground">
                            {t("course.detail.clickToUpload")}
                          </p>
                          <p className="text-xs text-muted-foreground mt-1">
                            {t("teacher.resources.fileHint")}
                          </p>
                          <input
                            ref={fileInputRef}
                            type="file"
                            accept={COURSE_RESOURCE_ACCEPT}
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) handleFileUpload(file);
                            }}
                          />
                        </div>
                      </div>
                    )}
  
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id="publish-resource-now"
                        checked={resourcePublishNow}
                        onCheckedChange={(c) => setResourcePublishNow(c === true)}
                      />
                      <Label htmlFor="publish-resource-now" className="text-sm font-normal cursor-pointer">
                        {t("course.detail.publishImmediately")}
                      </Label>
                    </div>
  
                    {resourceType === "link" && (
                      <Button
                        onClick={handleAddResource}
                        disabled={isUploadingResource}
                        className="w-full sm:w-auto"
                      >
                        {isUploadingResource ? (
                          <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                        ) : (
                          <Plus className="h-4 w-4 mr-2" />
                        )}
                        {t("teacher.resources.addResource")}
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}

            <Card>
              <CardHeader>
                <CardTitle>{t("course.detail.courseResources")}</CardTitle>
                <CardDescription>
                  {t("course.detail.courseResourcesHint")}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {isResourcesLoading ? (
                  <div className="space-y-3">
                    {[1, 2].map((i) => (
                      <Skeleton key={i} className="h-16 w-full rounded-lg" />
                    ))}
                  </div>
                ) : !resources ? (
                  <LoadFailed onRetry={() => void refetchResources()} />
                ) : resources.length > 0 ? (
                  <div className="space-y-3">
                    {resources.map((resource) => (
                      <Card key={resource.id} className="hover:border-primary/40 transition-colors">
                        <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4">
                          <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                            <FileText className="h-5 w-5 text-primary" />
                          </div>
                          <div className="min-w-40 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2">
                              <p className="font-medium truncate">{resource.title}</p>
                              {resource.is_published ? (
                                <Badge className="bg-success hover:bg-success/90 text-success-foreground text-xs">
                                  {t("course.modules.published")}
                                </Badge>
                              ) : (
                                <Badge variant="secondary" className="text-xs">
                                  {t("course.modules.draft")}
                                </Badge>
                              )}
                            </div>
                            {(resource.external_url || resource.file_url) && (
                              <p className="text-xs text-muted-foreground truncate mt-0.5">
                                {resource.external_url || resource.file_url}
                              </p>
                            )}
                          </div>
                          <div className="ml-auto flex max-w-full flex-wrap justify-end gap-2">
                            {features.resources_share && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleToggleResourcePublish(resource.id, !resource.is_published)}
                              >
                                {resource.is_published ? (
                                  <>
                                    <EyeOff className="h-3.5 w-3.5 mr-1.5" />
                                    {t("course.detail.unpublish")}
                                  </>
                                ) : (
                                  <>
                                    <Rocket className="h-3.5 w-3.5 mr-1.5" />
                                    {t("course.detail.publish")}
                                  </>
                                )}
                              </Button>
                            )}
                            {features.resources_share && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => handleDeleteResource(resource.id)}
                                aria-label={t("common.delete")}
                              >
                                <Trash2 className="h-3.5 w-3.5 text-destructive" />
                              </Button>
                            )}
                          </div>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                ) : (
                  <div className="text-center py-10 border border-dashed rounded-lg">
                    <FolderOpen className="h-10 w-10 mx-auto text-muted-foreground/50 mb-3" />
                    <p className="text-muted-foreground text-sm">{t("course.detail.noResources")}</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      {t("course.detail.noResourcesHint")}
                    </p>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* ASSIGNMENTS TAB */}
          <TabsContent value="assignments" className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold">{t("course.detail.courseAssignments")}</h3>
              {features.assignments_manage && (
                <Dialog open={isCreateAssignmentOpen} onOpenChange={setIsCreateAssignmentOpen}>
                  <DialogTrigger asChild>
                    <Button size="sm">
                      <Plus className="h-4 w-4 mr-2" />
                      {t("assignment.list.new")}
                    </Button>
                  </DialogTrigger>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>{t("assignment.form.createTitle")}</DialogTitle>
                    </DialogHeader>
                    <Form {...assignmentForm}>
                      <form
                        onSubmit={assignmentForm.handleSubmit(handleCreateAssignment)}
                        className="space-y-4"
                      >
                        <FormField
                          control={assignmentForm.control}
                          name="title"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>{t("course.modules.title")}</FormLabel>
                              <FormControl>
                                <Input placeholder={t("assignment.form.titlePlaceholder")} {...field} />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={assignmentForm.control}
                          name="description"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>{t("assignment.form.instructions")}</FormLabel>
                              <FormControl>
                                <Textarea
                                  placeholder={t("course.detail.instructionsPlaceholder")}
                                  className="resize-none"
                                  rows={3}
                                  {...field}
                                />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                        <ScheduleFields
                          idPrefix="course-assignment"
                          start={assignmentForm.watch("availableFrom") ?? ""}
                          due={assignmentForm.watch("dueDate") ?? ""}
                          onStartChange={(v) => assignmentForm.setValue("availableFrom", v)}
                          onDueChange={(v) => assignmentForm.setValue("dueDate", v)}
                          creating
                        />
                        <div className="grid grid-cols-2 gap-4">
                          <FormField
                            control={assignmentForm.control}
                            name="pointsPossible"
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel>{t("assignment.form.points")}</FormLabel>
                                <FormControl>
                                  <Input type="number" {...field} />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <Checkbox
                            id="publish-assignment-now"
                            checked={publishOnCreate}
                            onCheckedChange={(c) => setPublishOnCreate(c === true)}
                          />
                          <Label htmlFor="publish-assignment-now" className="text-sm font-normal cursor-pointer">
                            {t("course.detail.publishImmediately")}
                          </Label>
                        </div>
                        <Button
                          type="submit"
                          className="w-full"
                          disabled={createAssignment.isPending}
                        >
                          {createAssignment.isPending && (
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          )}
                          {publishOnCreate ? t("course.detail.createPublish") : t("course.detail.saveDraft")}
                        </Button>
                      </form>
                    </Form>
                  </DialogContent>
                </Dialog>
              )}
            </div>

            {isAssignmentsLoading ? (
              <div className="space-y-3">
                {[1, 2].map((i) => (
                  <Skeleton key={i} className="h-20 w-full rounded-lg" />
                ))}
              </div>
            ) : !assignments ? (
              <LoadFailed onRetry={() => void refetchAssignments()} />
            ) : assignments.length > 0 ? (
              <div className="space-y-3">
                {assignments.map((assignment) => (
                  <Card key={assignment.id} className="hover:border-primary/40 transition-colors">
                    <CardContent className="p-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <h4 className="font-semibold">{assignment.title}</h4>
                            {!assignment.isPublished && (
                              <Badge variant="secondary" className="text-xs">
                                {t("course.modules.draft")}
                              </Badge>
                            )}
                            <ScheduledBadge availableFrom={(assignment as any).availableFrom} />
                          </div>
                          <div className="flex flex-wrap gap-x-4 gap-y-1 mt-1 text-sm text-muted-foreground">
                            <ScheduleLine availableFrom={(assignment as any).availableFrom} dueDate={assignment.dueDate} />
                            {assignment.pointsPossible != null && <span>{t("quiz.pts", { count: assignment.pointsPossible })}</span>}
                          </div>
                          {assignment.description && (
                            <p className="text-sm text-muted-foreground mt-1 line-clamp-2">
                              {assignment.description}
                            </p>
                          )}
                        </div>
                        <div className="flex gap-2 shrink-0">
                          {features.assignments_manage && (
                            <Button
                              size="sm"
                              variant={assignment.isPublished ? "outline" : "default"}
                              onClick={() =>
                                handleToggleAssignmentPublish(assignment.id, !assignment.isPublished)
                              }
                            >
                              {assignment.isPublished ? (
                                <>
                                  <EyeOff className="h-3.5 w-3.5 mr-1.5" />
                                  {t("course.detail.unpublish")}
                                </>
                              ) : (
                                <>
                                  <Rocket className="h-3.5 w-3.5 mr-1.5" />
                                  {t("course.detail.publish")}
                                </>
                              )}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setSelectedAssignmentId(assignment.id)}
                          >
                            <Eye className="h-3.5 w-3.5 mr-1.5" />
                            {t("assignment.list.submissions")}
                          </Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            ) : (
              <Card className="border-dashed">
                <CardContent className="text-center py-12">
                  <FileText className="h-10 w-10 mx-auto text-muted-foreground/50 mb-3" />
                  <EmptyState compact icon={FileText} title={t("course.detail.noAssignmentsTitle")} description={t("course.detail.noAssignmentsBody")} />
                  {features.assignments_manage && (
                    <Button
                      size="sm"
                      className="mt-3"
                      onClick={() => setIsCreateAssignmentOpen(true)}
                    >
                      <Plus className="h-4 w-4 mr-2" />
                      {t("course.detail.createFirstAssignment")}
                    </Button>
                  )}
                </CardContent>
              </Card>
            )}

            {/* Submissions Panel */}
            {selectedAssignmentId && (
              <Card>
                <CardHeader className="flex flex-row items-center justify-between">
                  <div>
                    <CardTitle>
                      {t("assignment.submissionsFor", { title: selectedAssignment?.title ?? "" })}
                    </CardTitle>
                    <CardDescription>
                      {t("course.detail.submissionsReceived", { count: submissions?.length || 0 })}
                    </CardDescription>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedAssignmentId(null)}
                    aria-label={t("common.close")}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </CardHeader>
                <CardContent>
                  {isSubmissionsLoading ? (
                    <div className="space-y-3">
                      {[1, 2, 3].map((i) => (
                        <Skeleton key={i} className="h-12 w-full" />
                      ))}
                    </div>
                  ) : !submissions ? (
                    <LoadFailed onRetry={() => void refetchSubmissions()} />
                  ) : submissions.length > 0 ? (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t("common.roles.student")}</TableHead>
                          <TableHead>{t("teacher.attendance.status")}</TableHead>
                          <TableHead>{t("course.detail.content")}</TableHead>
                          <TableHead className="w-36">{t("teacher.gradebook.gradeNoun")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {submissions.map((sub) => (
                          <TableRow key={sub.id}>
                            <TableCell className="font-medium text-sm">
                              {sub.studentName || sub.studentId}
                            </TableCell>
                            <TableCell>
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
                            </TableCell>
                            <TableCell className="max-w-xs">
                              {sub.content ? (
                                <p className="text-xs text-muted-foreground line-clamp-2">
                                  {sub.content}
                                </p>
                              ) : (
                                <span className="text-xs text-muted-foreground italic">
                                  {t("course.detail.noContent")}
                                </span>
                              )}
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center gap-1.5">
                                {/* As in TeacherAssignments: the score the teacher gave, not the one
                                    after the late penalty (saving that took the penalty off again each
                                    time), and only a changed score is saved, not every Tab through. */}
                                <Input
                                  key={`${sub.id}:${rawGradeOf(sub) ?? ""}`}
                                  aria-label={t("assignment.scoreFor", { name: sub.studentName || t("assignment.extensions.studentLower") })}
                                  type="number"
                                  defaultValue={rawGradeOf(sub) ?? ""}
                                  className="h-7 w-16 text-sm"
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") e.currentTarget.blur();
                                  }}
                                  onBlur={(e) => {
                                    const was = rawGradeOf(sub);
                                    const box = e.target;
                                    const back = () => { box.value = was == null ? "" : String(was); };
                                    // An emptied box isn't a grade: the one that counts is shown again.
                                    if (box.value === "") back();
                                    else if (Number(box.value) !== was) void saveMark(selectedAssignmentId!, sub.id, Number(box.value), (sub as any).gradedAt ?? null, back);
                                  }}
                                  disabled={!features.assignments_grade || saving.includes(sub.id)}
                                />
                                <span className="text-xs text-muted-foreground">
                                  /{selectedAssignment?.pointsPossible ?? "?"}
                                </span>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  ) : (
                    <div className="text-center py-8 border border-dashed rounded-lg">
                      <Clock className="h-8 w-8 mx-auto text-muted-foreground/50 mb-2" />
                      <p className="text-sm text-muted-foreground">{t("assignment.noSubmissions")}</p>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* QUIZZES TAB */}
          <TabsContent value="quizzes" className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold">{t("course.detail.tabs.quizzes")}</h3>
              {features.quizzes_manage && (
                <Button size="sm" asChild>
                  <Link href={`/dashboard/teacher/quiz-builder?courseId=${courseId}`}>
                    <Plus className="h-4 w-4 mr-2" />
                    {t("course.detail.newQuiz")}
                  </Link>
                </Button>
              )}
            </div>

            {isQuizzesLoading ? (
              <div className="space-y-3">
                {[1, 2].map((i) => (
                  <Skeleton key={i} className="h-20 w-full rounded-lg" />
                ))}
              </div>
            ) : !quizzes ? (
              <LoadFailed onRetry={() => void refetchQuizzes()} />
            ) : quizzes.length > 0 ? (
              <div className="space-y-3">
                {quizzes.map((quiz) => (
                  <Card key={quiz.id} className="hover:border-primary/40 transition-colors">
                    <CardContent className="p-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <h4 className="font-semibold">{quiz.title}</h4>
                            {quiz.is_published ? (
                              <Badge className="bg-success hover:bg-success/90 text-success-foreground text-xs">
                                {t("course.modules.published")}
                              </Badge>
                            ) : (
                              <Badge variant="secondary" className="text-xs">
                                {t("course.modules.draft")}
                              </Badge>
                            )}
                            <ScheduledBadge availableFrom={quiz.available_from} />
                          </div>
                          <div className="flex flex-wrap gap-x-4 gap-y-1 mt-1 text-sm text-muted-foreground">
                            {quiz.time_limit_minutes && (
                              <span className="flex items-center gap-1">
                                <Clock className="h-3 w-3" />
                                {t("quiz.minutes", { count: quiz.time_limit_minutes })}
                              </span>
                            )}
                            <ScheduleLine availableFrom={quiz.available_from} dueDate={quiz.due_date} />
                          </div>
                          {quiz.description && (
                            <p className="text-sm text-muted-foreground mt-1 line-clamp-2">
                              {quiz.description}
                            </p>
                          )}
                        </div>
                        <div className="flex gap-2 shrink-0">
                          {features.quizzes_manage && (
                            <Button
                              size="sm"
                              variant={quiz.is_published ? "outline" : "default"}
                              onClick={() => handleToggleQuizPublish(quiz.id, !quiz.is_published)}
                            >
                              {quiz.is_published ? (
                                <>
                                  <EyeOff className="h-3.5 w-3.5 mr-1.5" />
                                  {t("course.detail.unpublish")}
                                </>
                              ) : (
                                <>
                                  <Rocket className="h-3.5 w-3.5 mr-1.5" />
                                  {t("course.detail.publish")}
                                </>
                              )}
                            </Button>
                          )}
                          <Button size="sm" variant="outline" asChild>
                            <Link href={`/dashboard/teacher/quiz-builder?courseId=${courseId}&quizId=${quiz.id}`}>
                              <Pencil className="h-3.5 w-3.5 mr-1.5" />
                              {t("common.edit")}
                            </Link>
                          </Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            ) : (
              <Card className="border-dashed">
                <CardContent className="text-center py-12">
                  <FileQuestion className="h-10 w-10 mx-auto text-muted-foreground/50 mb-3" />
                  <EmptyState compact icon={ClipboardList} title={t("course.detail.noQuizzesTitle")} description={t("course.detail.noQuizzesBody")} />
                  {features.quizzes_manage && (
                    <Button size="sm" className="mt-3" asChild>
                      <Link href={`/dashboard/teacher/quiz-builder?courseId=${courseId}`}>
                        <Plus className="h-4 w-4 mr-2" />
                        {t("course.detail.buildFirstQuiz")}
                      </Link>
                    </Button>
                  )}
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* VIDEO TAB */}
          <TabsContent value="video" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Video className="h-5 w-5 text-primary" />
                  {t("course.detail.liveVideoClass")}
                </CardTitle>
                <CardDescription>
                  {t("course.detail.liveVideoHint")}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {!videoRoomUrl ? (
                  <div className="flex flex-col items-center gap-4 py-8">
                    <div className="h-20 w-20 rounded-full bg-primary/10 flex items-center justify-center">
                      <Video className="h-10 w-10 text-primary" />
                    </div>
                    <div className="text-center">
                      <h3 className="font-semibold text-lg">{t("course.detail.readyToGoLive")}</h3>
                      <p className="text-muted-foreground text-sm mt-1 max-w-sm">
                        {t("course.detail.readyHint")}
                      </p>
                    </div>
                    {features.video_start && (
                      <Button
                        size="lg"
                        onClick={handleStartVideoClass}
                        disabled={isStartingVideo}
                        className="gap-2"
                      >
                        {isStartingVideo ? (
                          <Loader2 className="h-5 w-5 animate-spin" />
                        ) : (
                          <Video className="h-5 w-5" />
                        )}
                        {isStartingVideo ? t("course.detail.starting") : t("teacher.overview.startLive")}
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <div className="h-2 w-2 rounded-full bg-destructive animate-pulse" />
                        <span className="font-medium text-sm">{t("course.detail.liveActive")}</span>
                      </div>
                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => window.open(videoRoomUrl, "_blank")}
                        >
                          <ExternalLink className="h-3.5 w-3.5 mr-1.5" />
                          {t("course.detail.openNewTab")}
                        </Button>
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => setVideoRoomUrl(null)}
                        >
                          {t("course.detail.endSession")}
                        </Button>
                      </div>
                    </div>
                    <div className="rounded-xl overflow-hidden border border-border bg-muted aspect-video">
                      <iframe
                        src={videoRoomUrl}
                        className="w-full h-full"
                        allow="camera; microphone; display-capture; fullscreen"
                        title={t("course.detail.jitsiTitle")}
                      />
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
      <StudentDetailDialog
        studentId={viewStudentId}
        open={!!viewStudentId}
        onOpenChange={(v) => { if (!v) setViewStudentId(null); }}
      />
      <AlertDialog open={!!unpublishQuiz} onOpenChange={(o) => !o && setUnpublishQuiz(null)}>
        <AlertDialogContent data-testid="unpublish-quiz-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("course.detail.unpublishQuizTitle", { title: unpublishQuiz?.title ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t("course.detail.unpublishQuizBody", { count: unpublishQuiz?.students ?? 0 })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { const q = unpublishQuiz; setUnpublishQuiz(null); if (q) void handleToggleQuizPublish(q.id, false, true); }}>
              {t("course.detail.unpublish")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TeacherLayout>
  );
}
