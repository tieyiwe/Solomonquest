import { refreshAfterOwnWork } from "@/lib/gradesChanged";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  ClipboardList,
  Download,
  FileQuestion,
  Layers,
  Loader2,
  Lock,
  Paperclip,
  RotateCcw,
  Video,
} from "lucide-react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { EmptyState, LoadingRows } from "@/components/common/States";
import { cn } from "@/lib/utils";
import { useSteps } from "@/lib/steps";
import { SafeMarkdown } from "./SafeMarkdown";
import { LessonVideo, parseVideoUrl } from "./LessonVideo";
import {
  ApiError,
  lessonKey,
  modulesApi,
  modulesKey,
  type CourseModule,
  type CourseProgress,
  type Lesson,
  type ModuleItem,
  type ModulesResponse,
} from "./api";
import { formatScheduleDate } from "@/components/assignments/Schedule";
import { t } from "@/i18n";

const itemIcon = { lesson: BookOpen, assignment: ClipboardList, quiz: FileQuestion } as const;
const itemLabelKey = { lesson: "course.modules.itemType.lesson", assignment: "course.modules.itemType.assignment", quiz: "course.modules.itemType.quiz" } as const;

export function CourseProgressSummary({ progress, className }: { progress: CourseProgress; className?: string }) {
  return (
    <div className={cn("rounded-xl border bg-card p-4", className)} data-testid="course-progress">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-sm font-medium">{t("course.modules.courseProgress")}</p>
        <p className="font-serif text-2xl font-semibold tabular-nums">{progress.percent}%</p>
      </div>
      <Progress value={progress.percent} className="mt-2 h-2" />
      <p className="mt-1.5 text-xs text-muted-foreground">
        {t("course.modules.itemsComplete", { done: progress.completedItems, total: progress.totalItems })}
        {progress.completedAt ? ` · ${t("course.modules.courseComplete")}` : ""}
      </p>
    </div>
  );
}

/**
 * Student "Modules" tab: the module outline with completion + lock state,
 * and a lesson reader with prev/next navigation and "Mark complete".
 */
export function StudentModulesView({
  courseId,
  onOpenAssignment,
}: {
  courseId: string;
  onOpenAssignment?: (assignmentId: string) => void;
}) {
  const [lessonId, setLessonId] = useState<string | null>(null);
  // The phone's Back button goes from a lesson to the list of modules, not away from the course.
  const lastLesson = useRef<string | null>(null);
  const { goTo } = useSteps(lessonId ? 1 : 0, useCallback((n: number) => setLessonId(n === 0 ? null : lastLesson.current), []), false);
  const openLesson = (id: string) => {
    lastLesson.current = id;
    setLessonId(id);
    goTo(1);
  };
  const { data, isLoading, error, refetch } = useQuery<ModulesResponse>({
    queryKey: modulesKey(courseId),
    queryFn: () => modulesApi<ModulesResponse>(`/courses/${courseId}/modules`),
    enabled: !!courseId,
  });
  const modules = data?.modules ?? [];
  const flat = useMemo(
    () => modules.flatMap((m) => m.items.map((i) => ({ item: i, module: m }))),
    [modules]
  );

  if (isLoading) return <LoadingRows rows={4} />;
  if (error) return <EmptyState compact icon={Layers} title={t("course.modules.loadError")} description={(error as Error).message} action={<Button size="sm" variant="outline" onClick={() => void refetch()}>{t("common.retry")}</Button>} />;
  if (modules.length === 0) {
    return <EmptyState icon={Layers} title={t("course.modules.emptyTitle")} description={t("course.modules.emptyStudent")} />;
  }

  if (lessonId) {
    return (
      <LessonReader
        courseId={courseId}
        lessonId={lessonId}
        flat={flat}
        onNavigate={openLesson}
        onBack={() => goTo(0)}
        onOpenAssignment={onOpenAssignment}
      />
    );
  }

  return (
    <div className="space-y-4" data-testid="student-modules">
      {data?.progress && <CourseProgressSummary progress={data.progress} />}
      {modules.map((m, idx) => (
        <ModuleOutline
          key={m.id}
          module={m}
          index={idx}
          onOpenLesson={openLesson}
          onOpenAssignment={onOpenAssignment}
        />
      ))}
    </div>
  );
}


/** Why something is locked, in the student's language (the API's own
 *  lockReason text is English). */
function lockText(x: { lockTitle?: string | null; lockReason?: string | null; opensAt?: string | null }): string {
  // Not open yet (start date): "Opens Mon, Dec 21, 9:00 AM".
  if (x.opensAt) return t("assignment.schedule.opens", { date: formatScheduleDate(x.opensAt) });
  return x.lockTitle ? t("course.modules.finishFirst", { title: x.lockTitle }) : t("course.modules.locked");
}

function ItemLink({
  item,
  onOpenLesson,
  onOpenAssignment,
  children,
  className,
}: {
  item: ModuleItem;
  onOpenLesson: (id: string) => void;
  onOpenAssignment?: (id: string) => void;
  children: React.ReactNode;
  className?: string;
}) {
  if (item.locked) {
    return (
      <div className={cn(className, "cursor-not-allowed opacity-70")} aria-disabled="true" title={lockText(item)}>
        {children}
      </div>
    );
  }
  if (item.itemType === "quiz") {
    return (
      <Link href={`/dashboard/student/quiz/${item.targetId}`} className={className}>
        {children}
      </Link>
    );
  }
  return (
    <button
      type="button"
      className={cn(className, "w-full text-left")}
      onClick={() => (item.itemType === "lesson" ? onOpenLesson(item.targetId) : onOpenAssignment?.(item.targetId))}
    >
      {children}
    </button>
  );
}

function ModuleOutline({
  module: m,
  index,
  onOpenLesson,
  onOpenAssignment,
}: {
  module: CourseModule;
  index: number;
  onOpenLesson: (id: string) => void;
  onOpenAssignment?: (id: string) => void;
}) {
  const pct = m.totalItems ? Math.round(((m.completedItems ?? 0) / m.totalItems) * 100) : 0;
  return (
    <Card className={cn(m.locked && "bg-muted/30")} data-testid="student-module">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-gold">{t("course.modules.moduleN", { n: index + 1 })}</p>
            <h3 className="font-serif text-lg font-semibold leading-tight break-words">{m.title}</h3>
            {m.description && <p className="mt-0.5 text-sm text-muted-foreground">{m.description}</p>}
          </div>
          <div className="shrink-0 text-right">
            {m.locked ? (
              <Badge variant="outline" className="gap-1"><Lock className="h-3 w-3" /> {t("course.modules.locked")}</Badge>
            ) : m.completed && m.totalItems ? (
              <Badge className="gap-1 bg-success/10 text-success border border-success/30"><CheckCircle2 className="h-3 w-3" /> {t("course.modules.done")}</Badge>
            ) : (
              <span className="text-xs text-muted-foreground tabular-nums">{m.completedItems ?? 0}/{m.totalItems ?? 0}</span>
            )}
          </div>
        </div>
        {m.locked && (m.lockTitle || m.lockReason) && (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Lock className="h-3 w-3" /> {lockText(m)}</p>
        )}
        {!m.locked && (m.totalItems ?? 0) > 0 && <Progress value={pct} className="h-1.5" />}
      </CardHeader>
      <CardContent className="pt-0">
        {m.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("course.modules.nothingYet")}</p>
        ) : (
          <ol className="divide-y rounded-lg border">
            {m.items.map((item) => {
              const Icon = itemIcon[item.itemType];
              return (
                <li key={item.id} data-testid="student-item">
                  <ItemLink
                    item={item}
                    onOpenLesson={onOpenLesson}
                    onOpenAssignment={onOpenAssignment}
                    className="flex items-center gap-3 px-3 py-3 hover:bg-muted/40 transition-colors"
                  >
                    <span className="shrink-0">
                      {item.completed ? (
                        <CheckCircle2 className="h-5 w-5 text-success" aria-label={t("course.modules.complete")} />
                      ) : item.locked ? (
                        <Lock className="h-5 w-5 text-muted-foreground" aria-label={t("course.modules.locked")} />
                      ) : (
                        <Circle className="h-5 w-5 text-muted-foreground/50" aria-label={t("course.modules.notStarted")} />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium break-words line-clamp-2">{item.title}</span>
                      <span className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                        <Icon className="h-3 w-3" /> {t(itemLabelKey[item.itemType])}
                        {item.hasVideo && <><span>·</span><Video className="h-3 w-3" /> {t("course.modules.video")}</>}
                        {item.locked && (item.lockTitle || item.lockReason || item.opensAt) && <span className="basis-full sm:basis-auto">· {lockText(item)}</span>}
                      </span>
                    </span>
                    {!item.locked && <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
                  </ItemLink>
                </li>
              );
            })}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

function NavButton({
  entry,
  dir,
  onNavigate,
  onOpenAssignment,
}: {
  entry: { item: ModuleItem; module: CourseModule } | undefined;
  dir: "prev" | "next";
  onNavigate: (lessonId: string) => void;
  onOpenAssignment?: (id: string) => void;
}) {
  if (!entry) return <span />;
  const { item } = entry;
  const label = (
    <>
      {dir === "prev" && <ChevronLeft className="mr-1 h-4 w-4 shrink-0" />}
      <span className="min-w-0 truncate">
        <span className="hidden sm:inline">{dir === "prev" ? t("course.modules.previousPrefix") : t("course.modules.nextPrefix")}</span>
        {item.title}
      </span>
      {dir === "next" && (item.locked ? <Lock className="ml-1 h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="ml-1 h-4 w-4 shrink-0" />)}
    </>
  );
  const cls = cn("max-w-[48%] sm:max-w-[45%]", dir === "next" && "ml-auto");
  if (item.locked) {
    return (
      <Button variant="outline" size="sm" className={cls} disabled title={lockText(item)}>
        {label}
      </Button>
    );
  }
  if (item.itemType === "quiz") {
    return (
      <Button variant="outline" size="sm" className={cls} asChild>
        <Link href={`/dashboard/student/quiz/${item.targetId}`}>{label}</Link>
      </Button>
    );
  }
  return (
    <Button
      variant={dir === "next" ? "default" : "outline"}
      size="sm"
      className={cls}
      onClick={() => (item.itemType === "lesson" ? onNavigate(item.targetId) : onOpenAssignment?.(item.targetId))}
    >
      {label}
    </Button>
  );
}

function LessonReader({
  courseId,
  lessonId,
  flat,
  onNavigate,
  onBack,
  onOpenAssignment,
}: {
  courseId: string;
  lessonId: string;
  flat: { item: ModuleItem; module: CourseModule }[];
  onNavigate: (id: string) => void;
  onBack: () => void;
  onOpenAssignment?: (id: string) => void;
}) {
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [watched, setWatched] = useState(false);
  const { data: lesson, isLoading, error } = useQuery<Lesson, ApiError>({
    queryKey: lessonKey(lessonId),
    queryFn: () => modulesApi<Lesson>(`/lessons/${lessonId}`),
    retry: false,
  });

  useEffect(() => {
    setWatched(false);
    window.scrollTo?.({ top: 0, behavior: "smooth" });
  }, [lessonId]);

  const idx = flat.findIndex((e) => e.item.itemType === "lesson" && e.item.targetId === lessonId);
  const here = idx >= 0 ? flat[idx] : undefined;
  const prev = idx > 0 ? flat[idx - 1] : undefined;
  const next = idx >= 0 ? flat[idx + 1] : undefined;

  const setComplete = async (complete: boolean, source: "manual" | "video" = "manual") => {
    setSaving(true);
    try {
      await modulesApi(`/lessons/${lessonId}/complete`, { method: complete ? "POST" : "DELETE", body: complete ? { source } : undefined });
      await Promise.all([
        qc.invalidateQueries({ queryKey: lessonKey(lessonId) }),
        qc.invalidateQueries({ queryKey: modulesKey(courseId) }),
      ]);
      refreshAfterOwnWork(qc);
      if (complete) toast.success(source === "video" ? t("course.modules.toastVideoComplete") : t("course.modules.toastMarkedComplete"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const video = lesson?.videoUrl ? parseVideoUrl(lesson.videoUrl) : null;
  // YouTube and direct files are followed; Drive asks the student to confirm.
  const mustWatch = !!lesson?.requireVideoWatch && !!video && video.kind !== "unsupported";
  const canComplete = !mustWatch || watched;

  return (
    <div className="space-y-4" data-testid="lesson-reader">
      <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" onClick={onBack}>
        <ArrowLeft className="mr-2 h-4 w-4" /> {t("course.modules.allModules")}
      </Button>

      {isLoading ? (
        <LoadingRows rows={3} />
      ) : error ? (
        <EmptyState
          icon={error.status === 403 ? Lock : BookOpen}
          title={error.status === 403 ? t("course.modules.lessonLocked") : t("course.modules.lessonUnavailable")}
          description={error.message}
          action={<Button size="sm" variant="outline" onClick={onBack}>{t("course.modules.backToModules")}</Button>}
        />
      ) : lesson ? (
        <article className="space-y-5">
          <header>
            {here && <p className="text-xs font-semibold uppercase tracking-wide text-gold">{here.module.title}</p>}
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-serif text-2xl font-semibold leading-tight sm:text-3xl">{lesson.title}</h2>
              {lesson.completed && (
                <Badge className="gap-1 bg-success/10 text-success border border-success/30"><CheckCircle2 className="h-3 w-3" /> {t("course.modules.complete")}</Badge>
              )}
            </div>
          </header>

          {lesson.videoUrl && (
            <LessonVideo
              url={lesson.videoUrl}
              title={lesson.title}
              requireWatch={mustWatch}
              durationSeconds={lesson.videoDurationSeconds}
              onWatched={
                mustWatch
                  ? () => {
                      setWatched(true);
                      if (!lesson.completed) setComplete(true, "video");
                    }
                  : undefined
              }
            />
          )}

          {lesson.body?.trim() && (
            <Card>
              <CardContent className="p-4 sm:p-6">
                <SafeMarkdown source={lesson.body} />
              </CardContent>
            </Card>
          )}

          {lesson.attachments.length > 0 && (
            <div className="space-y-2">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold"><Paperclip className="h-4 w-4" /> {t("course.modules.attachments")}</h3>
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {lesson.attachments.map((a) => (
                  <li key={a.url}>
                    <a
                      href={a.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm hover:border-primary/40"
                    >
                      <Download className="h-4 w-4 shrink-0 text-primary" />
                      <span className="min-w-0 flex-1 truncate">{a.name}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-col gap-2 rounded-xl border bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between">
            {lesson.completed ? (
              <>
                <p className="flex items-center gap-2 text-sm"><CheckCircle2 className="h-4 w-4 text-success" /> {t("course.modules.youCompleted")}</p>
                <Button variant="ghost" size="sm" disabled={saving} onClick={() => setComplete(false)}>
                  <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> {t("course.modules.markNotComplete")}
                </Button>
              </>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  {canComplete ? t("course.modules.finishedReading") : t("course.modules.watchWholeVideo")}
                </p>
                <Button disabled={saving || !canComplete} onClick={() => setComplete(true, mustWatch ? "video" : "manual")} className="sm:shrink-0">
                  {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" />}
                  {t("course.modules.markComplete")}
                </Button>
              </>
            )}
          </div>
        </article>
      ) : null}

      <nav className="flex items-center gap-2 border-t pt-4" aria-label={t("course.modules.lessonNavigation")}>
        <NavButton entry={prev} dir="prev" onNavigate={onNavigate} onOpenAssignment={onOpenAssignment} />
        <NavButton entry={next} dir="next" onNavigate={onNavigate} onOpenAssignment={onOpenAssignment} />
      </nav>
    </div>
  );
}
