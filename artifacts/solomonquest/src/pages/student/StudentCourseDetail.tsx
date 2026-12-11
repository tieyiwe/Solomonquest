import { useState } from "react";
import { AnnouncementsPanel } from "@/components/AnnouncementsPanel";
import { useParams, Link } from "wouter";
import { StudentLayout } from "@/components/layout/StudentLayout";
import { useAuth } from "@/contexts/AuthContext";
import {
  useGetCourse,
  useListAssignments,
  useSubmitAssignment,
  useGetCourseStudents,
  getListAssignmentsQueryKey,
  getGetStudentStatsQueryKey,
  getListPendingAssignmentsQueryKey,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  ArrowLeft,
  FileText,
  Calendar,
  Download,
  ExternalLink,
  Video,
  BookOpen,
  GraduationCap,
  FolderOpen,
  CheckSquare,
  PlayCircle,
  Users,
  Clock,
  Loader2,
  FileQuestion,
  AlertCircle,
  CheckCircle2,
} from "lucide-react";
import { isValid } from "date-fns";
import { t } from "@/i18n";
import { formatDate, formatTime } from "@/i18n/format";

type DateStyle = "date" | "dayLong" | "monthDay" | "time";
function safeFormat(value: string | null | undefined, style: DateStyle): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (!isValid(date)) return null;
  if (style === "time") return formatTime(date);
  if (style === "dayLong") return formatDate(date, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  if (style === "monthDay") return formatDate(date, { month: "short", day: "numeric" });
  return formatDate(date);
}
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import { StudentModulesView } from "@/components/modules/StudentModulesView";

interface Resource {
  id: string;
  title: string;
  url?: string;
  fileUrl?: string;
  type?: string;
  uploadedAt?: string;
  description?: string;
}

interface Quiz {
  id: string;
  title: string;
  description?: string;
  time_limit_minutes?: number;
  attempt_limit?: number;
  questions_count?: number;
  is_published: boolean;
  due_date?: string;
}

interface VideoSession {
  id: string;
  room_name: string;
  jitsi_url?: string;
  is_active: boolean;
  started_at?: string;
}

function ResourcesTab({ courseId }: { courseId: string }) {
  const { session } = useAuth();

  const { data: resources, isLoading } = useQuery<Resource[]>({
    queryKey: ["course-resources", courseId],
    queryFn: async () => {
      const res = await fetch(`/api/courses/${courseId}/resources`, {
        headers: { Authorization: `Bearer ${session?.access_token}` },
      });
      if (!res.ok) throw new Error("Failed to fetch resources");
      return res.json();
    },
    enabled: !!courseId && !!session,
  });

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-16 w-full rounded-lg" />
        ))}
      </div>
    );
  }

  if (!resources || resources.length === 0) {
    return (
      <Card className="border-dashed bg-muted/20">
        <CardContent className="flex flex-col items-center justify-center p-12 text-center">
          <FolderOpen className="h-10 w-10 text-muted-foreground/40 mb-3" />
          <p className="font-medium text-foreground">{t("student.course.noResources")}</p>
          <p className="text-sm text-muted-foreground mt-1">
            {t("student.course.noResourcesHint")}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      {resources.map((resource) => (
        <Card key={resource.id} className="hover:border-primary/40 transition-colors">
          <CardContent className="flex items-center gap-4 p-4">
            <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
              <FileText className="h-5 w-5 text-primary" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-medium text-foreground truncate">{resource.title}</p>
              {resource.description && (
                <p className="text-sm text-muted-foreground truncate">{resource.description}</p>
              )}
              {safeFormat(resource.uploadedAt, "date") && (
                <p className="text-xs text-muted-foreground mt-0.5">
                  {t("student.course.uploaded", { date: safeFormat(resource.uploadedAt, "date") })}
                </p>
              )}
            </div>
            {(resource.url || resource.fileUrl) && (
              <Button variant="outline" size="sm" asChild className="shrink-0">
                <a
                  href={resource.url || resource.fileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Download className="h-4 w-4 mr-1.5" />
                  {t("common.view")}
                </a>
              </Button>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function ClassmatesTab({ courseId }: { courseId: string }) {
  const { user } = useAuth();
  const { data: students, isLoading } = useGetCourseStudents(courseId, {
    query: { enabled: !!courseId },
  });

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-14 w-full rounded-lg" />
        ))}
      </div>
    );
  }

  const classmates = (students ?? []).filter((s) => s.id !== user?.id);

  if (classmates.length === 0) {
    return (
      <div className="text-center py-12 border border-dashed rounded-lg">
        <Users className="h-10 w-10 mx-auto text-muted-foreground/50 mb-3" />
        <p className="text-muted-foreground">{t("student.course.noClassmates")}</p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      {classmates.map((s) => (
        <div key={s.id} className="flex items-center gap-3 rounded-lg border p-3">
          <div className="h-9 w-9 rounded-full bg-primary/10 text-primary text-xs font-semibold flex items-center justify-center shrink-0">
            {`${s.firstName?.[0] ?? ""}${s.lastName?.[0] ?? ""}`.toUpperCase() || "S"}
          </div>
          <span className="text-sm font-medium">
            {s.firstName} {s.lastName}
          </span>
        </div>
      ))}
    </div>
  );
}

function AssignmentsTab({ courseId }: { courseId: string }) {
  const queryClient = useQueryClient();
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string | null>(null);
  const [submissionContent, setSubmissionContent] = useState("");

  const { data: assignments, isLoading } = useListAssignments(courseId, {
    query: { enabled: !!courseId },
  });

  const submitAssignment = useSubmitAssignment();

  const selectedAssignment = assignments?.find((a) => a.id === selectedAssignmentId);

  const handleSubmit = () => {
    if (!selectedAssignmentId || !submissionContent.trim()) {
      toast.error(t("student.course.enterSubmission"));
      return;
    }
    submitAssignment.mutate(
      { assignmentId: selectedAssignmentId, data: { content: submissionContent } },
      {
        onSuccess: () => {
          toast.success(t("student.course.submitted"));
          setSelectedAssignmentId(null);
          setSubmissionContent("");
          queryClient.invalidateQueries({ queryKey: getListPendingAssignmentsQueryKey() });
          queryClient.invalidateQueries({ queryKey: getGetStudentStatsQueryKey() });
          queryClient.invalidateQueries({ queryKey: getListAssignmentsQueryKey(courseId) });
        },
        onError: (err: any) => {
          toast.error(err.message || t("student.assignments.submitFailed"));
        },
      }
    );
  };

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[1, 2].map((i) => (
          <Skeleton key={i} className="h-24 w-full rounded-lg" />
        ))}
      </div>
    );
  }

  const visibleAssignments = (assignments ?? []).filter((a: any) => a.isPublished !== false);

  if (visibleAssignments.length === 0) {
    return (
      <Card className="border-dashed bg-muted/20">
        <CardContent className="flex flex-col items-center justify-center p-12 text-center">
          <FileText className="h-10 w-10 text-muted-foreground/40 mb-3" />
          <p className="font-medium text-foreground">{t("student.course.noAssignments")}</p>
          <p className="text-sm text-muted-foreground mt-1">
            {t("student.course.noAssignmentsHint")}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <div className="space-y-3">
        {visibleAssignments.map((assignment: any) => {
          const isSubmitted = !!assignment.hasSubmitted;
          const isOverdue =
            !isSubmitted && assignment.dueDate && new Date(assignment.dueDate) < new Date();

          return (
            <Card
              key={assignment.id}
              className={cn(
                "hover:border-primary/40 transition-colors cursor-pointer",
                isSubmitted && "border-success/30 bg-success/10 ",
                isOverdue && "border-destructive/30 "
              )}
              onClick={() => {
                setSelectedAssignmentId(assignment.id);
                setSubmissionContent("");
              }}
            >
              <CardContent className="flex items-start gap-4 p-4">
                <div
                  className={cn(
                    "h-10 w-10 rounded-lg flex items-center justify-center shrink-0",
                    isSubmitted
                      ? "bg-success/10 "
                      : "bg-warning/10 "
                  )}
                >
                  {isSubmitted ? (
                    <CheckCircle2 className="h-5 w-5 text-success " />
                  ) : (
                    <CheckSquare className="h-5 w-5 text-warning " />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-start justify-between gap-2 flex-wrap">
                    <p className="font-medium text-foreground">{assignment.title}</p>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isSubmitted ? (
                        <Badge className="bg-success hover:bg-success/90 text-success-foreground">
                          <CheckCircle2 className="h-3 w-3 mr-1" />
                          {t("student.course.completed")}
                        </Badge>
                      ) : isOverdue ? (
                        <Badge variant="destructive">{t("student.assignments.overdue")}</Badge>
                      ) : (
                        <Badge variant="secondary">{t("student.course.pending")}</Badge>
                      )}
                      {assignment.pointsPossible != null && (
                        <Badge variant="outline">{t("student.assignments.pts", { count: assignment.pointsPossible })}</Badge>
                      )}
                    </div>
                  </div>
                  {assignment.description && (
                    <p className="text-sm text-muted-foreground mt-1 line-clamp-2">
                      {assignment.description}
                    </p>
                  )}
                  {safeFormat(assignment.dueDate, "date") && (
                    <p
                      className={cn(
                        "text-xs flex items-center gap-1 mt-1.5 font-medium",
                        isOverdue
                          ? "text-destructive "
                          : "text-warning "
                      )}
                    >
                      <Calendar className="h-3 w-3" />
                      {t("student.course.due", { date: safeFormat(assignment.dueDate, "date") })}
                    </p>
                  )}
                </div>
                <Button size="sm" variant={isSubmitted ? "outline" : "default"} className="shrink-0">
                  {isSubmitted ? t("student.course.viewSubmission") : t("common.submit")}
                </Button>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Dialog
        open={!!selectedAssignmentId}
        onOpenChange={(open) => !open && setSelectedAssignmentId(null)}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{selectedAssignment?.title}</DialogTitle>
            {safeFormat(selectedAssignment?.dueDate, "dayLong") && (
              <p className="text-sm text-warning flex items-center gap-1 font-medium mt-1">
                <Calendar className="h-3.5 w-3.5" />
                {t("student.course.due", { date: safeFormat(selectedAssignment?.dueDate, "dayLong") })}
              </p>
            )}
          </DialogHeader>
          {selectedAssignment?.description && (
            <div className="bg-muted/40 rounded-lg p-4">
              <p className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-1">
                {t("student.assignments.instructions")}
              </p>
              <p className="text-sm text-foreground leading-relaxed">
                {selectedAssignment.description}
              </p>
            </div>
          )}
          {(selectedAssignment as any)?.hasSubmitted ? (
            <div className="flex items-center gap-2 rounded-lg border border-success/30 bg-success/10 p-4">
              <CheckCircle2 className="h-5 w-5 text-success shrink-0" />
              <p className="text-sm text-foreground">
                {t("student.course.alreadySubmitted")}
              </p>
            </div>
          ) : null}
          <div className="space-y-2">
            <label className="text-sm font-semibold text-foreground">
              {(selectedAssignment as any)?.hasSubmitted ? t("student.course.resubmit") : t("student.course.yourSubmission")}
            </label>
            <Textarea
              placeholder={t("student.course.submissionPlaceholder")}
              className="min-h-[150px] resize-none"
              value={submissionContent}
              onChange={(e) => setSubmissionContent(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setSelectedAssignmentId(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              onClick={handleSubmit}
              disabled={submitAssignment.isPending || !submissionContent.trim()}
            >
              {submitAssignment.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t("student.course.submitAssignment")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function QuizzesTab({ courseId }: { courseId: string }) {
  const { session } = useAuth();

  const { data: quizzes, isLoading } = useQuery<Quiz[]>({
    queryKey: ["course-quizzes", courseId],
    queryFn: async () => {
      const res = await fetch(`/api/quizzes?course_id=${courseId}`, {
        headers: { Authorization: `Bearer ${session?.access_token}` },
      });
      if (!res.ok) throw new Error("Failed to fetch quizzes");
      return res.json();
    },
    enabled: !!courseId && !!session,
  });

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[1, 2].map((i) => (
          <Skeleton key={i} className="h-20 w-full rounded-lg" />
        ))}
      </div>
    );
  }

  if (!quizzes || quizzes.length === 0) {
    return (
      <Card className="border-dashed bg-muted/20">
        <CardContent className="flex flex-col items-center justify-center p-12 text-center">
          <FileQuestion className="h-10 w-10 text-muted-foreground/40 mb-3" />
          <p className="font-medium text-foreground">{t("student.course.noQuizzes")}</p>
          <p className="text-sm text-muted-foreground mt-1">
            {t("student.course.noQuizzesHint")}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      {quizzes.filter((q) => q.is_published).map((quiz) => (
        <Card key={quiz.id} className="hover:border-primary/40 transition-colors">
          <CardContent className="flex items-center gap-4 p-4">
            <div className="h-10 w-10 rounded-lg bg-chart-5/10 flex items-center justify-center shrink-0">
              <FileQuestion className="h-5 w-5 text-chart-5 " />
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-medium text-foreground">{quiz.title}</p>
              <div className="flex items-center gap-3 mt-1 flex-wrap">
                {quiz.questions_count != null && (
                  <span className="text-xs text-muted-foreground flex items-center gap-1">
                    <FileText className="h-3 w-3" />
                    {t("student.course.questions", { count: quiz.questions_count })}
                  </span>
                )}
                {quiz.time_limit_minutes && (
                  <span className="text-xs text-muted-foreground flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    {t("student.minutes", { count: quiz.time_limit_minutes })}
                  </span>
                )}
                {safeFormat(quiz.due_date, "monthDay") && (
                  <span className="text-xs text-warning flex items-center gap-1 font-medium">
                    <Calendar className="h-3 w-3" />
                    {t("student.course.due", { date: safeFormat(quiz.due_date, "monthDay") })}
                  </span>
                )}
              </div>
            </div>
            <Button size="sm" asChild className="shrink-0">
              <Link href={`/dashboard/student/quiz/${quiz.id}`}>
                {t("student.course.takeQuiz")}
                <ArrowLeft className="ml-1.5 h-3 w-3 rotate-180" />
              </Link>
            </Button>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function VideoTab({ courseId }: { courseId: string }) {
  const { session } = useAuth();
  const [joining, setJoining] = useState(false);

  const { data: videoSession, isLoading, refetch } = useQuery<VideoSession | null>({
    queryKey: ["course-video", courseId],
    queryFn: async () => {
      // GET /video/sessions?course_id= returns the active session or null;
      // /courses/:id/video/active never existed, so this always 404'd.
      const res = await fetch(`/api/video/sessions?course_id=${encodeURIComponent(courseId)}`, {
        headers: { Authorization: `Bearer ${session?.access_token}` },
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error("Failed to fetch video session");
      return res.json();
    },
    enabled: !!courseId && !!session,
    // A live class starting is a rare, teacher-initiated event, not
    // something that needs near-real-time detection — this polls every
    // open student course page, so the interval directly multiplies
    // sustained query volume. Starting a class also sends every enrolled
    // student a notification with a join link, so this is only a fallback:
    // every 10 min, never in a hidden tab (each poll wakes the paid API),
    // plus the usual refetch when the tab regains focus with stale data.
    refetchInterval: 10 * 60 * 1000,
    refetchIntervalInBackground: false,
  });

  if (isLoading) {
    return <Skeleton className="h-48 w-full rounded-xl" />;
  }

  if (!videoSession || !videoSession.is_active) {
    return (
      <Card className="border-dashed bg-muted/20">
        <CardContent className="flex flex-col items-center justify-center p-12 text-center">
          <Video className="h-10 w-10 text-muted-foreground/40 mb-3" />
          <p className="font-medium text-foreground">{t("student.course.noSession")}</p>
          <p className="text-sm text-muted-foreground mt-1">
            {t("student.course.noSessionHint")}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-4"
            onClick={() => refetch()}
          >
            {t("student.course.checkAgain")}
          </Button>
        </CardContent>
      </Card>
    );
  }

  const jitsiUrl =
    videoSession.jitsi_url ||
    `https://meet.jit.si/${videoSession.room_name}`;

  return (
    <div className="space-y-4">
      <Card className="border-success/30 bg-success/10  ">
        <CardContent className="flex items-center gap-4 p-4">
          <div className="h-3 w-3 rounded-full bg-success animate-pulse shrink-0" />
          <div className="flex-1">
            <p className="font-semibold text-success ">{t("student.course.liveInProgress")}</p>
            {safeFormat(videoSession.started_at, "time") && (
              <p className="text-xs text-success ">
                {t("student.course.started", { time: safeFormat(videoSession.started_at, "time") })}
              </p>
            )}
          </div>
          <Button
            size="sm"
            className="bg-success hover:bg-success/90 text-success-foreground shrink-0"
            onClick={() => setJoining(true)}
          >
            <PlayCircle className="mr-1.5 h-4 w-4" />
            {t("student.course.joinClass")}
          </Button>
        </CardContent>
      </Card>

      {joining && (
        <div className="rounded-xl overflow-hidden border border-border aspect-video bg-black">
          <iframe
            src={jitsiUrl}
            className="w-full h-full"
            allow="camera; microphone; fullscreen; display-capture; autoplay"
            title={t("student.course.liveSessionTitle")}
          />
        </div>
      )}
    </div>
  );
}

export default function StudentCourseDetail() {
  const params = useParams();
  const courseId = params.id || "";
  const [activeTab, setActiveTab] = useState("overview");

  const { data: course, isLoading: isCourseLoading } = useGetCourse(courseId, {
    query: { enabled: !!courseId },
  });

  if (isCourseLoading) {
    return (
      <StudentLayout>
        <div className="space-y-6 max-w-5xl mx-auto">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-48 w-full rounded-xl" />
          <Skeleton className="h-10 w-full rounded-lg" />
        </div>
      </StudentLayout>
    );
  }

  if (!course) {
    return (
      <StudentLayout>
        <div className="max-w-5xl mx-auto text-center py-20">
          <AlertCircle className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
          <h2 className="text-xl font-semibold">{t("student.course.notFound")}</h2>
          <Button variant="outline" asChild className="mt-4">
            <Link href="/dashboard/student">{t("student.backToDashboard")}</Link>
          </Button>
        </div>
      </StudentLayout>
    );
  }

  return (
    <StudentLayout>
      <div className="space-y-6 max-w-5xl mx-auto">
        <Button
          variant="ghost"
          size="sm"
          asChild
          className="-ml-2 text-muted-foreground hover:text-foreground"
        >
          <Link href="/dashboard/student">
            <ArrowLeft className="mr-2 h-4 w-4" />
            {t("student.backToDashboard")}
          </Link>
        </Button>

        <div className="rounded-xl border bg-card overflow-hidden shadow-sm">
          <div className="h-24 bg-gradient-to-r from-primary/30 via-primary/20 to-primary/10" />
          <div className="p-6 -mt-6">
            <div className="flex items-start gap-4 flex-wrap">
              <div className="h-14 w-14 rounded-xl border-4 border-card bg-primary/10 flex items-center justify-center shrink-0 shadow-sm -mt-2">
                <BookOpen className="h-7 w-7 text-primary" />
              </div>
              <div className="flex-1 min-w-0 pt-2">
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  {course.code && (
                    <Badge variant="outline" className="text-xs">{course.code}</Badge>
                  )}
                  {course.term && (
                    <span className="text-xs text-muted-foreground">{course.term}</span>
                  )}
                </div>
                <h1 className="text-2xl font-bold text-foreground">{course.title}</h1>
                <div className="flex items-center gap-2 mt-1 text-muted-foreground">
                  <GraduationCap className="h-4 w-4" />
                  <span className="text-sm">
                    {t("student.course.instructor")}{" "}
                    <span className="font-medium text-foreground">{course.teacherName}</span>
                  </span>
                </div>
                {course.studentCount != null && (
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-1">
                    <Users className="h-3.5 w-3.5" />
                    {t("student.course.studentsEnrolled", { count: course.studentCount })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="w-full grid grid-cols-4 sm:grid-cols-7 h-auto p-1 gap-y-1">
            <TabsTrigger value="overview" className="text-xs sm:text-sm">{t("student.course.tabs.overview")}</TabsTrigger>
            <TabsTrigger value="modules" className="text-xs sm:text-sm">{t("student.course.tabs.modules")}</TabsTrigger>
            <TabsTrigger value="resources" className="text-xs sm:text-sm">{t("student.course.tabs.resources")}</TabsTrigger>
            <TabsTrigger value="assignments" className="text-xs sm:text-sm">{t("student.course.tabs.assignments")}</TabsTrigger>
            <TabsTrigger value="quizzes" className="text-xs sm:text-sm">{t("student.course.tabs.quizzes")}</TabsTrigger>
            <TabsTrigger value="classmates" className="text-xs sm:text-sm">{t("student.course.tabs.classmates")}</TabsTrigger>
            <TabsTrigger value="video" className="text-xs sm:text-sm">{t("student.course.tabs.live")}</TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="mt-6 space-y-4">
            {course.description ? (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">{t("student.course.description")}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-foreground leading-relaxed whitespace-pre-wrap">
                    {course.description}
                  </p>
                </CardContent>
              </Card>
            ) : (
              <Card className="border-dashed bg-muted/20">
                <CardContent className="p-8 text-center text-muted-foreground">
                  <BookOpen className="h-8 w-8 mx-auto mb-2 opacity-40" />
                  <p>{t("student.course.noDescription")}</p>
                </CardContent>
              </Card>
            )}

            <div className="grid sm:grid-cols-3 gap-4">
              <Card
                className="cursor-pointer hover:border-primary/50 transition-colors"
                onClick={() => setActiveTab("assignments")}
              >
                <CardContent className="flex items-center gap-3 p-4">
                  <CheckSquare className="h-8 w-8 text-warning shrink-0" />
                  <div>
                    <p className="font-semibold text-foreground">{t("student.course.tabs.assignments")}</p>
                    <p className="text-xs text-muted-foreground">{t("student.course.assignmentsCard")}</p>
                  </div>
                </CardContent>
              </Card>
              <Card
                className="cursor-pointer hover:border-primary/50 transition-colors"
                onClick={() => setActiveTab("quizzes")}
              >
                <CardContent className="flex items-center gap-3 p-4">
                  <FileQuestion className="h-8 w-8 text-chart-5 shrink-0" />
                  <div>
                    <p className="font-semibold text-foreground">{t("student.course.tabs.quizzes")}</p>
                    <p className="text-xs text-muted-foreground">{t("student.course.quizzesCard")}</p>
                  </div>
                </CardContent>
              </Card>
              <Card
                className="cursor-pointer hover:border-primary/50 transition-colors"
                onClick={() => setActiveTab("video")}
              >
                <CardContent className="flex items-center gap-3 p-4">
                  <Video className="h-8 w-8 text-success shrink-0" />
                  <div>
                    <p className="font-semibold text-foreground">{t("student.course.liveClass")}</p>
                    <p className="text-xs text-muted-foreground">{t("student.course.liveCard")}</p>
                  </div>
                </CardContent>
              </Card>
            </div>

            <AnnouncementsPanel courseId={courseId} title={t("student.course.announcements")} />
          </TabsContent>

          <TabsContent value="modules" className="mt-6">
            <StudentModulesView courseId={courseId} onOpenAssignment={() => setActiveTab("assignments")} />
          </TabsContent>

          <TabsContent value="resources" className="mt-6">
            <ResourcesTab courseId={courseId} />
          </TabsContent>

          <TabsContent value="assignments" className="mt-6">
            <AssignmentsTab courseId={courseId} />
          </TabsContent>

          <TabsContent value="quizzes" className="mt-6">
            <QuizzesTab courseId={courseId} />
          </TabsContent>

          <TabsContent value="classmates" className="mt-6">
            <ClassmatesTab courseId={courseId} />
          </TabsContent>

          <TabsContent value="video" className="mt-6">
            <VideoTab courseId={courseId} />
          </TabsContent>
        </Tabs>
      </div>
    </StudentLayout>
  );
}
