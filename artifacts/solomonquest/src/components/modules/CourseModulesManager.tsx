import { useMyFeatures } from "@/lib/roleFeatures";
import { useRef, useState } from "react";
import { isVideoOrAudio, videoUploadHint } from "@/lib/uploadPolicy";
import { shrinkImage, EXT_FOR_IMAGE_TYPE } from "@/lib/imageShrink";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  ClipboardList,
  FileQuestion,
  FileText,
  ImagePlus,
  Layers,
  Link2,
  ListOrdered,
  Loader2,
  Lock,
  Paperclip,
  Pencil,
  Plus,
  Trash2,
  Upload,
  Video,
  X,
} from "lucide-react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import { EmptyState, LoadFailed, LoadingRows } from "@/components/common/States";
import { supabase } from "@/lib/supabase";
import { cn } from "@/lib/utils";
import { SafeMarkdown, safeImageSrc } from "./SafeMarkdown";
import { canSaveVideoLink, parseVideoUrl } from "@/lib/videoUrl";
import { VideoLinkField } from "@/components/video/VideoLinkField";
import { VideoLengthMissing } from "@/components/video/VideoLengthMissing";
import { badVideoLength, formatVideoDuration, lengthAfterLinkChange, parseVideoDuration } from "@/lib/videoLength";
import {
  modulesApi,
  modulesKey,
  progressKey,
  type CourseModule,
  type Lesson,
  type LessonAttachment,
  type ModuleItem,
  type ModulesResponse,
  type PrerequisiteMode,
} from "./api";
import { t } from "@/i18n";
import { formatNumber } from "@/i18n/format";

const itemIcon = { lesson: BookOpen, assignment: ClipboardList, quiz: FileQuestion } as const;
const itemLabelKey = { lesson: "course.modules.itemType.lesson", assignment: "course.modules.itemType.assignment", quiz: "course.modules.itemType.quiz" } as const;

function swap<T>(list: T[], i: number, j: number): T[] {
  const next = list.slice();
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** Teacher / admin editor for a course's modules, lessons and module items. */
export function CourseModulesManager({ courseId }: { courseId: string }) {
  const { course_content: mayEdit } = useMyFeatures();
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery<ModulesResponse>({
    queryKey: modulesKey(courseId),
    queryFn: () => modulesApi<ModulesResponse>(`/courses/${courseId}/modules`),
    enabled: !!courseId,
  });
  const modules = data?.modules ?? [];

  const [moduleDialog, setModuleDialog] = useState<{ open: boolean; module: CourseModule | null }>({ open: false, module: null });
  const [lessonDialog, setLessonDialog] = useState<{ open: boolean; moduleId: string; lessonId: string | null }>({
    open: false,
    moduleId: "",
    lessonId: null,
  });
  const [attachDialog, setAttachDialog] = useState<{ open: boolean; moduleId: string }>({ open: false, moduleId: "" });
  const [confirm, setConfirm] = useState<{ title: string; description: string; run: () => Promise<void> } | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: modulesKey(courseId) });
    qc.invalidateQueries({ queryKey: progressKey(courseId) });
  };

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      if (ok) toast.success(ok);
    } catch (e) {
      toast.error((e as Error).message || t("common.errors.generic"));
    } finally {
      // Refused or not: a new order that wasn't saved must not stay on screen.
      refresh();
      setBusy(false);
    }
  };

  const moveModule = (idx: number, dir: -1 | 1) => {
    const next = swap(modules, idx, idx + dir);
    qc.setQueryData<ModulesResponse>(modulesKey(courseId), (old) => (old ? { ...old, modules: next } : old));
    run(() => modulesApi(`/courses/${courseId}/modules/order`, { method: "PUT", body: { moduleIds: next.map((m) => m.id) } }));
  };

  const moveItem = (mod: CourseModule, idx: number, dir: -1 | 1) => {
    const items = swap(mod.items, idx, idx + dir);
    qc.setQueryData<ModulesResponse>(modulesKey(courseId), (old) =>
      old ? { ...old, modules: old.modules.map((m) => (m.id === mod.id ? { ...m, items } : m)) } : old
    );
    run(() => modulesApi(`/modules/${mod.id}/items/order`, { method: "PUT", body: { itemIds: items.map((i) => i.id) } }));
  };

  if (isLoading) return <LoadingRows rows={3} />;
  if (error) {
    return (
      <EmptyState
        compact
        icon={Layers}
        title={t("course.modules.loadError")}
        description={(error as Error).message}
      />
    );
  }

  return (
    <div className="space-y-4" data-testid="modules-manager">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="font-serif text-xl font-semibold">{t("course.modules.heading")}</h3>
          <p className="text-sm text-muted-foreground">
            {t("course.modules.managerIntro")}
          </p>
        </div>
        {mayEdit && (
          <Button size="sm" onClick={() => setModuleDialog({ open: true, module: null })} className="shrink-0">
            <Plus className="mr-2 h-4 w-4" /> {t("course.modules.newModule")}
          </Button>
        )}
      </div>

      {modules.length === 0 ? (
        <EmptyState
          icon={Layers}
          title={t("course.modules.emptyTitle")}
          description={t("course.modules.emptyManager")}
          action={mayEdit &&
            <Button size="sm" onClick={() => setModuleDialog({ open: true, module: null })}>
              <Plus className="mr-2 h-4 w-4" /> {t("course.modules.createModule")}
            </Button>
          }
        />
      ) : (
        modules.map((mod, mIdx) => {
          const prereqTitle =
            mod.prerequisiteMode === "previous"
              ? mIdx > 0
                ? modules[mIdx - 1].title
                : null
              : mod.prerequisiteMode === "module"
                ? modules.find((m) => m.id === mod.prerequisiteModuleId)?.title ?? null
                : null;
          return (
            <Card key={mod.id} className={cn(!mod.isPublished && "border-dashed")} data-testid="module-card">
              <CardHeader className="space-y-2 pb-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold uppercase tracking-wide text-gold">{t("course.modules.moduleN", { n: mIdx + 1 })}</span>
                      {mod.isPublished ? (
                        <Badge className="bg-success/10 text-success border border-success/30 text-xs">{t("course.modules.published")}</Badge>
                      ) : (
                        <Badge variant="secondary" className="text-xs">{t("course.modules.draft")}</Badge>
                      )}
                      {prereqTitle && (
                        <Badge variant="outline" className="gap-1 text-xs">
                          <Lock className="h-3 w-3" /> {t("course.modules.requires", { title: prereqTitle })}
                        </Badge>
                      )}
                    </div>
                    <h4 className="mt-1 font-serif text-lg font-semibold leading-tight break-words">{mod.title}</h4>
                    {mod.description && <p className="text-sm text-muted-foreground mt-0.5">{mod.description}</p>}
                  </div>
                  {mayEdit && (
                    <div className="flex flex-wrap items-center gap-1 shrink-0">
                      <div className="flex items-center gap-2 mr-2">
                        <Switch
                          id={`pub-${mod.id}`}
                          checked={mod.isPublished}
                          disabled={busy}
                          onCheckedChange={(v) =>
                            run(() => modulesApi(`/modules/${mod.id}`, { method: "PATCH", body: { isPublished: v } }), v ? t("course.modules.toastModulePublished") : t("course.modules.toastModuleUnpublished"))
                          }
                        />
                        <Label htmlFor={`pub-${mod.id}`} className="text-xs">{t("course.modules.published")}</Label>
                      </div>
                      <Button variant="ghost" size="icon" className="h-10 w-10 sm:h-8 sm:w-8" aria-label={t("course.modules.moveModuleUp")} disabled={busy || mIdx === 0} onClick={() => moveModule(mIdx, -1)}>
                        <ArrowUp className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-10 w-10 sm:h-8 sm:w-8" aria-label={t("course.modules.moveModuleDown")} disabled={busy || mIdx === modules.length - 1} onClick={() => moveModule(mIdx, 1)}>
                        <ArrowDown className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-10 w-10 sm:h-8 sm:w-8" aria-label={t("course.modules.editModule")} onClick={() => setModuleDialog({ open: true, module: mod })}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-10 w-10 sm:h-8 sm:w-8 text-destructive hover:text-destructive"
                        aria-label={t("course.modules.deleteModule")}
                        onClick={() =>
                          setConfirm({
                            title: t("course.modules.confirmDeleteModule", { title: mod.title }),
                            description: t("course.modules.confirmDeleteModuleBody"),
                            run: () => run(() => modulesApi(`/modules/${mod.id}`, { method: "DELETE" }), t("course.modules.toastModuleDeleted")),
                          })
                        }
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-2">
                {mod.items.length === 0 ? (
                  <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
                    {t("course.modules.moduleEmpty")}
                  </p>
                ) : (
                  <ol className="space-y-2">
                    {mod.items.map((item, iIdx) => (
                      <ManagerItemRow
                        key={item.id}
                        item={item}
                        index={iIdx}
                        count={mod.items.length}
                        busy={busy}
                        readOnly={!mayEdit}
                        onMove={(dir) => moveItem(mod, iIdx, dir)}
                        onEdit={() => setLessonDialog({ open: true, moduleId: mod.id, lessonId: item.lessonId })}
                        onToggleSequential={(v) =>
                          run(() => modulesApi(`/module-items/${item.id}`, { method: "PATCH", body: { isSequential: v } }))
                        }
                        onTogglePublish={(v) =>
                          run(() => modulesApi(`/lessons/${item.lessonId}`, { method: "PATCH", body: { isPublished: v } }), v ? t("course.modules.toastLessonPublished") : t("course.modules.toastLessonUnpublished"))
                        }
                        onRemove={() =>
                          setConfirm({
                            title: item.itemType === "lesson" ? t("course.modules.confirmDeleteLesson", { title: item.title }) : t("course.modules.confirmRemoveItem", { title: item.title }),
                            description:
                              item.itemType === "lesson"
                                ? t("course.modules.confirmDeleteLessonBody")
                                : item.itemType === "quiz" ? t("course.modules.quizNotDeleted") : t("course.modules.assignmentNotDeleted"),
                            run: () => run(() => modulesApi(`/module-items/${item.id}`, { method: "DELETE" }), t("course.modules.toastRemoved")),
                          })
                        }
                      />
                    ))}
                  </ol>
                )}
                {mayEdit && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button size="sm" variant="outline" onClick={() => setLessonDialog({ open: true, moduleId: mod.id, lessonId: null })}>
                      <Plus className="mr-1.5 h-3.5 w-3.5" /> {t("course.modules.addLesson")}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setAttachDialog({ open: true, moduleId: mod.id })}>
                      <Link2 className="mr-1.5 h-3.5 w-3.5" /> {t("course.modules.addAssignmentQuiz")}
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })
      )}

      {moduleDialog.open && (
        <ModuleDialog
          courseId={courseId}
          module={moduleDialog.module}
          modules={modules}
          onClose={() => setModuleDialog({ open: false, module: null })}
          onSaved={refresh}
        />
      )}
      {lessonDialog.open && (
        <LessonDialog
          courseId={courseId}
          moduleId={lessonDialog.moduleId}
          lessonId={lessonDialog.lessonId}
          onClose={() => setLessonDialog({ open: false, moduleId: "", lessonId: null })}
          onSaved={refresh}
        />
      )}
      {attachDialog.open && (
        <AttachDialog
          courseId={courseId}
          module={modules.find((m) => m.id === attachDialog.moduleId) ?? null}
          onClose={() => setAttachDialog({ open: false, moduleId: "" })}
          onSaved={refresh}
        />
      )}

      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirm?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive hover:bg-destructive/90"
              onClick={() => {
                const c = confirm;
                setConfirm(null);
                c?.run();
              }}
            >
              {t("common.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ManagerItemRow({
  item,
  index,
  count,
  busy,
  readOnly,
  onMove,
  onEdit,
  onToggleSequential,
  onTogglePublish,
  onRemove,
}: {
  item: ModuleItem;
  index: number;
  count: number;
  busy: boolean;
  readOnly: boolean;
  onMove: (dir: -1 | 1) => void;
  onEdit: () => void;
  onToggleSequential: (v: boolean) => void;
  onTogglePublish: (v: boolean) => void;
  onRemove: () => void;
}) {
  const Icon = itemIcon[item.itemType];
  return (
    <li className="rounded-lg border bg-card p-3" data-testid="module-item">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <Icon className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{item.title}</p>
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span>{t(itemLabelKey[item.itemType])}</span>
              {item.hasVideo && (
                <span className="inline-flex items-center gap-0.5">
                  · <Video className="h-3 w-3" /> {item.requireVideoWatch ? t("course.modules.videoMustWatch") : t("course.modules.video")}
                </span>
              )}
              {item.videoLengthMissing && <VideoLengthMissing short />}
              {!item.isPublished && <Badge variant="secondary" className="h-5 px-1.5 text-[11px]">{t("course.modules.draft")}</Badge>}
              {item.isSequential && (
                <Badge variant="outline" className="h-5 gap-0.5 px-1.5 text-[11px]">
                  <ListOrdered className="h-2.5 w-2.5" /> {t("course.modules.sequential")}
                </Badge>
              )}
            </div>
          </div>
        </div>
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-1 sm:justify-end">
            {item.itemType === "lesson" && (
              <label className="mr-1 flex items-center gap-1.5 text-xs">
                <Switch checked={item.isPublished} disabled={busy} onCheckedChange={onTogglePublish} aria-label={t("course.modules.lessonPublished")} />
                {t("course.modules.published")}
              </label>
            )}
            <label className="mr-1 flex items-center gap-1.5 text-xs" title={t("course.modules.sequentialHint")}>
              <Switch checked={item.isSequential} disabled={busy || index === 0} onCheckedChange={onToggleSequential} aria-label={t("course.modules.sequential")} />
              {t("course.modules.sequential")}
            </label>
            <Button variant="ghost" size="icon" className="h-9 w-9 sm:h-7 sm:w-7" aria-label={t("course.modules.moveUp")} disabled={busy || index === 0} onClick={() => onMove(-1)}>
              <ArrowUp className="h-3.5 w-3.5" />
            </Button>
            <Button variant="ghost" size="icon" className="h-9 w-9 sm:h-7 sm:w-7" aria-label={t("course.modules.moveDown")} disabled={busy || index === count - 1} onClick={() => onMove(1)}>
              <ArrowDown className="h-3.5 w-3.5" />
            </Button>
            {item.itemType === "lesson" && (
              <Button variant="ghost" size="icon" className="h-9 w-9 sm:h-7 sm:w-7" aria-label={t("course.modules.editLesson")} onClick={onEdit}>
                <Pencil className="h-3.5 w-3.5" />
              </Button>
            )}
            <Button variant="ghost" size="icon" className="h-9 w-9 sm:h-7 sm:w-7 text-destructive hover:text-destructive" aria-label={t("common.remove")} onClick={onRemove}>
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}

function ModuleDialog({
  courseId,
  module,
  modules,
  onClose,
  onSaved,
}: {
  courseId: string;
  module: CourseModule | null;
  modules: CourseModule[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState(module?.title ?? "");
  const [description, setDescription] = useState(module?.description ?? "");
  const [isPublished, setIsPublished] = useState(module?.isPublished ?? false);
  const [mode, setMode] = useState<PrerequisiteMode>(module?.prerequisiteMode ?? "none");
  const [prereqId, setPrereqId] = useState<string>(module?.prerequisiteModuleId ?? "");
  const [saving, setSaving] = useState(false);
  const others = modules.filter((m) => m.id !== module?.id);

  const save = async () => {
    if (!title.trim()) {
      toast.error(t("course.modules.errTitle"));
      return;
    }
    if (mode === "module" && !prereqId) {
      toast.error(t("course.modules.errPrereq"));
      return;
    }
    setSaving(true);
    try {
      const body = {
        title,
        description: description || null,
        isPublished,
        prerequisiteMode: mode,
        prerequisiteModuleId: mode === "module" ? prereqId : null,
      };
      if (module) await modulesApi(`/modules/${module.id}`, { method: "PATCH", body });
      else await modulesApi(`/courses/${courseId}/modules`, { method: "POST", body });
      toast.success(module ? t("course.modules.toastModuleSaved") : t("course.modules.toastModuleCreated"));
      onSaved();
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-serif text-xl">{module ? t("course.modules.editModule") : t("course.modules.newModule")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="module-title">{t("course.modules.title")}</Label>
            <Input id="module-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("course.modules.titlePlaceholder")} maxLength={200} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="module-desc">{t("course.modules.descriptionOptional")}</Label>
            <Textarea id="module-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>{t("course.modules.prerequisite")}</Label>
            <Select value={mode} onValueChange={(v) => setMode(v as PrerequisiteMode)}>
              <SelectTrigger aria-label={t("course.modules.prerequisite")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{t("course.modules.prereqNone")}</SelectItem>
                <SelectItem value="previous">{t("course.modules.prereqPrevious")}</SelectItem>
                <SelectItem value="module" disabled={others.length === 0}>{t("course.modules.prereqModule")}</SelectItem>
              </SelectContent>
            </Select>
            {mode === "module" && (
              <Select value={prereqId} onValueChange={setPrereqId}>
                <SelectTrigger aria-label={t("course.modules.requiredModule")}>
                  <SelectValue placeholder={t("course.modules.chooseModule")} />
                </SelectTrigger>
                <SelectContent>
                  {others.map((m) => (
                    <SelectItem key={m.id} value={m.id}>{m.title}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={isPublished} onCheckedChange={setIsPublished} /> {t("course.modules.publishedVisible")}
          </label>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>{t("common.cancel")}</Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function formatSize(bytes: number | null): string {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${formatNumber(bytes / (1024 * 1024), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;
}

// ─── Lesson images ──────────────────────────────────────────────────────────

const LESSON_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const LESSON_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const LESSON_IMAGE_MAX_SIDE = 1600;
const LESSON_IMAGE_QUALITY = 0.82;

/**
 * Shrinks a large lesson image in the browser before it is uploaded: at most
 * 1600px on the long side, re-encoded at quality 0.82 (JPEG stays JPEG; PNG
 * and WebP become WebP so transparency survives). GIFs are left alone so
 * animations keep working, and the original is kept whenever re-encoding
 * would not make it smaller.
 */
const shrinkLessonImage = (file: File): Promise<Blob> =>
  shrinkImage(file, { maxSide: LESSON_IMAGE_MAX_SIDE, quality: LESSON_IMAGE_QUALITY, keepUnderBytes: 1024 * 1024 });

const EXT_FOR_TYPE = EXT_FOR_IMAGE_TYPE;

/** Alt text and URL made safe to sit inside ![alt](url). */
function imageMarkdown(alt: string, url: string): string {
  const cleanAlt = alt.replace(/[[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  const cleanUrl = url.trim().replace(/\s/g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
  return `![${cleanAlt}](${cleanUrl})`;
}

function LessonDialog({
  courseId,
  moduleId,
  lessonId,
  onClose,
  onSaved,
}: {
  courseId: string;
  moduleId: string;
  lessonId: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { data: existing, isError, refetch } = useQuery<Lesson>({
    queryKey: ["course-lesson-edit", lessonId],
    queryFn: () => modulesApi<Lesson>(`/lessons/${lessonId}`),
    enabled: !!lessonId,
    // Never a kept copy: the form starts from it, so the text from before the
    // last save would come back, and the next save would write it over the new one.
    gcTime: 0,
  });
  // One dialog from loading to form: a second one would not know which button to give the focus back to.
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        {lessonId && !existing ? (
          <>
            <DialogHeader>
              <DialogTitle>{isError ? t("course.modules.editLesson") : t("course.modules.loadingLesson")}</DialogTitle>
            </DialogHeader>
            {isError ? <LoadFailed onRetry={() => void refetch()} /> : <LoadingRows rows={3} />}
          </>
        ) : (
          <LessonForm courseId={courseId} moduleId={moduleId} lesson={existing ?? null} onClose={onClose} onSaved={onSaved} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function LessonForm({
  courseId,
  moduleId,
  lesson,
  onClose,
  onSaved,
}: {
  courseId: string;
  moduleId: string;
  lesson: Lesson | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState(lesson?.title ?? "");
  const [body, setBody] = useState(lesson?.body ?? "");
  const [videoUrl, setVideoUrl] = useState(lesson?.videoUrl ?? "");
  const [requireVideoWatch, setRequireVideoWatch] = useState(lesson?.requireVideoWatch ?? false);
  const [videoLength, setVideoLength] = useState(lesson?.videoDurationSeconds ? formatVideoDuration(lesson.videoDurationSeconds) : "");
  const [attachments, setAttachments] = useState<LessonAttachment[]>(lesson?.attachments ?? []);
  const [isPublished, setIsPublished] = useState(lesson?.isPublished ?? false);
  const [isSequential, setIsSequential] = useState(lesson?.isSequential ?? false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [imageUploading, setImageUploading] = useState(false);
  const [urlFormOpen, setUrlFormOpen] = useState(false);
  const [imageUrl, setImageUrl] = useState("");
  const [imageAlt, setImageAlt] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const imageRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const parsed = videoUrl.trim() ? parseVideoUrl(videoUrl.trim()) : null;
  // YouTube is followed; Drive asks students to confirm. A link saved
  // earlier (e.g. a direct file) keeps its setting until it is replaced.
  const savedVideo = lesson?.videoUrl ?? null;
  const videoAllowed = canSaveVideoLink(videoUrl, savedVideo);
  const canRequireWatch = !!parsed && parsed.kind !== "unsupported" && videoAllowed;
  const mustWatch = canRequireWatch && requireVideoWatch;
  // Saved so before a length was asked for: it may stay as it is.
  const savedWithoutLength = lesson?.videoLengthMissing === true && videoUrl.trim() === (savedVideo ?? "").trim();

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    if (Array.from(files).some(isVideoOrAudio)) {
      toast.error(videoUploadHint());
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    setUploading(true);
    try {
      const added: LessonAttachment[] = [];
      for (const file of Array.from(files)) {
        const safeName = file.name.replace(/[^\w.\- ]+/g, "_");
        const path = `courses/${courseId}/lessons/${Date.now()}_${safeName}`;
        const { data, error } = await supabase.storage.from("course-resources").upload(path, file, { upsert: false });
        if (error) throw error;
        const { data: pub } = supabase.storage.from("course-resources").getPublicUrl(data.path);
        added.push({ name: file.name, url: pub.publicUrl, size: file.size, contentType: file.type || null });
      }
      setAttachments((a) => [...a, ...added]);
      toast.success(t("course.modules.filesAttached", { count: added.length }));
    } catch (e) {
      toast.error((e as Error).message || t("course.modules.uploadFailed"));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  /** Puts an image on its own line at the cursor (or the end of the text). */
  const insertAtCursor = (snippet: string) => {
    const el = bodyRef.current;
    const start = el ? el.selectionStart : body.length;
    const end = el ? el.selectionEnd : body.length;
    const before = body.slice(0, start);
    const after = body.slice(end);
    const lead = before && !before.endsWith("\n") ? "\n\n" : before.endsWith("\n") && !before.endsWith("\n\n") ? "\n" : "";
    const trail = after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
    const next = before + lead + snippet + trail + after;
    setBody(next);
    const caret = (before + lead + snippet + trail).length;
    requestAnimationFrame(() => {
      if (!bodyRef.current) return;
      bodyRef.current.focus();
      bodyRef.current.setSelectionRange(caret, caret);
    });
  };

  const uploadImage = async (files: FileList | null) => {
    const file = files?.[0];
    if (imageRef.current) imageRef.current.value = "";
    if (!file) return;
    if (!LESSON_IMAGE_TYPES.includes(file.type)) {
      toast.error(t("course.modules.errImageType"));
      return;
    }
    if (file.size > LESSON_IMAGE_MAX_BYTES) {
      toast.error(t("course.modules.errImageSize"));
      return;
    }
    setImageUploading(true);
    try {
      const blob = await shrinkLessonImage(file);
      const type = blob.type || file.type;
      const base = file.name.replace(/\.[^.]+$/, "").replace(/[^\w.\- ]+/g, "_").trim().slice(0, 80) || "image";
      const path = `courses/${courseId}/lessons/images/${Date.now()}_${base.replace(/\s+/g, "_")}.${EXT_FOR_TYPE[type] ?? "img"}`;
      const { data, error } = await supabase.storage.from("course-resources").upload(path, blob, { upsert: false, contentType: type });
      if (error) throw error;
      const { data: pub } = supabase.storage.from("course-resources").getPublicUrl(data.path);
      insertAtCursor(imageMarkdown(base.replace(/_/g, " "), pub.publicUrl));
      toast.success(t("course.modules.imageInserted"));
    } catch (e) {
      toast.error((e as Error).message || t("course.modules.imageUploadFailed"));
    } finally {
      setImageUploading(false);
    }
  };

  const insertImageUrl = () => {
    if (!safeImageSrc(imageUrl)) {
      toast.error(t("course.modules.errImageLink"));
      return;
    }
    insertAtCursor(imageMarkdown(imageAlt, imageUrl));
    setImageUrl("");
    setImageAlt("");
    setUrlFormOpen(false);
  };

  const save = async () => {
    if (!title.trim()) {
      toast.error(t("course.modules.errLessonTitle"));
      return;
    }
    if (videoUrl.trim() && !parsed) {
      toast.error(t("course.modules.errVideoUrl"));
      return;
    }
    if (!videoAllowed) {
      toast.error(t("video.link.unsupported"));
      return;
    }
    const seconds = parsed ? parseVideoDuration(videoLength) : null;
    if (badVideoLength(seconds)) {
      toast.error(t("assignment.form.errVideoLength"));
      return;
    }
    if (mustWatch && seconds === null && !savedWithoutLength) {
      toast.error(t("video.link.lengthRequired"));
      return;
    }
    setSaving(true);
    try {
      const payload = {
        title,
        body,
        videoUrl: videoUrl.trim() || null,
        requireVideoWatch: mustWatch,
        videoDurationSeconds: seconds,
        attachments,
        isPublished,
        isSequential,
      };
      if (lesson) await modulesApi(`/lessons/${lesson.id}`, { method: "PATCH", body: payload });
      else await modulesApi(`/modules/${moduleId}/lessons`, { method: "POST", body: payload });
      toast.success(lesson ? t("course.modules.toastLessonSaved") : t("course.modules.toastLessonCreated"));
      onSaved();
      onClose();
    } catch (e) {
      const code = (e as { body?: { code?: unknown } }).body?.code;
      toast.error(code === "unsupported_video_link" ? t("video.link.unsupported") : code === "video_length_required" ? t("video.link.lengthRequired") : (e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
        <DialogHeader>
          <DialogTitle className="font-serif text-xl">{lesson ? t("course.modules.editLesson") : t("course.modules.newLesson")}</DialogTitle>
          <DialogDescription>{t("course.modules.markdownHint")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="lesson-title">{t("course.modules.title")}</Label>
            <Input id="lesson-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
          </div>
          <Tabs defaultValue="write">
            <TabsList>
              <TabsTrigger value="write">{t("course.modules.write")}</TabsTrigger>
              <TabsTrigger value="preview">{t("course.modules.preview")}</TabsTrigger>
            </TabsList>
            <TabsContent value="write" className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={imageRef}
                  type="file"
                  accept={LESSON_IMAGE_TYPES.join(",")}
                  className="hidden"
                  data-testid="lesson-image-input"
                  onChange={(e) => uploadImage(e.target.files)}
                />
                <Button type="button" variant="outline" size="sm" disabled={imageUploading} onClick={() => imageRef.current?.click()}>
                  {imageUploading ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="mr-2 h-3.5 w-3.5" />}
                  {t("course.modules.insertImage")}
                </Button>
                <Button type="button" variant="ghost" size="sm" aria-expanded={urlFormOpen} onClick={() => setUrlFormOpen((o) => !o)}>
                  <Link2 className="mr-2 h-3.5 w-3.5" /> {t("course.modules.imageFromLink")}
                </Button>
                <span className="text-xs text-muted-foreground">{t("course.modules.imageHint")}</span>
              </div>
              {urlFormOpen && (
                <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-2 sm:flex-row sm:items-end">
                  <div className="min-w-0 flex-1 space-y-1">
                    <Label htmlFor="lesson-image-url" className="text-xs">{t("course.modules.imageLink")}</Label>
                    <Input id="lesson-image-url" value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} placeholder="https://…/picture.png" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); insertImageUrl(); } }} />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <Label htmlFor="lesson-image-alt" className="text-xs">{t("course.modules.altText")}</Label>
                    <Input id="lesson-image-alt" value={imageAlt} maxLength={200} onChange={(e) => setImageAlt(e.target.value)} placeholder={t("course.modules.altPlaceholder")} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); insertImageUrl(); } }} />
                  </div>
                  <Button type="button" size="sm" onClick={insertImageUrl} disabled={!imageUrl.trim()}>{t("course.modules.insert")}</Button>
                </div>
              )}
              <Textarea ref={bodyRef} id="lesson-body" aria-label={t("course.modules.lessonContent")} rows={10} value={body} onChange={(e) => setBody(e.target.value)} className="font-mono text-sm" />
            </TabsContent>
            <TabsContent value="preview">
              <div className="min-h-[12rem] rounded-md border p-3">
                {body.trim() ? <SafeMarkdown source={body} /> : <p className="text-sm text-muted-foreground">{t("course.modules.nothingToPreview")}</p>}
              </div>
            </TabsContent>
          </Tabs>
          <div className="space-y-1.5">
            <VideoLinkField
              id="lesson-video"
              label={t("course.modules.videoUrl")}
              value={videoUrl}
              onChange={(v) => { setVideoLength(lengthAfterLinkChange(videoUrl, v, videoLength)); setVideoUrl(v); }}
              onDuration={(s, forUrl) => { if (forUrl === videoUrl.trim() && !badVideoLength(s)) setVideoLength(formatVideoDuration(s)); }}
              savedValue={savedVideo}
              requireWatch={mustWatch}
            />
            {parsed && (
              <div className="space-y-1.5">
                <Label htmlFor="lesson-video-length">{t("assignment.form.videoLength")}{mustWatch && " *"}</Label>
                <Input id="lesson-video-length" inputMode="numeric" placeholder="m:ss" className="w-32" value={videoLength} onChange={(e) => setVideoLength(e.target.value)} aria-describedby="lesson-video-length-help" aria-required={mustWatch} />
                <p id="lesson-video-length-help" className="text-xs text-muted-foreground">
                  {parsed.kind === "drive" ? t("assignment.form.lengthDrive") : t("video.link.lengthHelp")}
                </p>
                {mustWatch && savedWithoutLength && !videoLength.trim() && <VideoLengthMissing />}
              </div>
            )}
            <label className={cn("flex items-center gap-2 text-sm", !canRequireWatch && "opacity-50")}>
              <Switch checked={mustWatch} disabled={!canRequireWatch} onCheckedChange={setRequireVideoWatch} />
              {t("course.modules.requireWatch")}
            </label>
          </div>
          <div className="space-y-2">
            <Label>{t("course.modules.attachments")}</Label>
            {attachments.length > 0 && (
              <ul className="space-y-1">
                {attachments.map((a, i) => (
                  <li key={a.url} className="flex items-center gap-2 rounded-md border px-2 py-1.5 text-sm">
                    <Paperclip className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{a.name}</span>
                    <span className="text-xs text-muted-foreground">{formatSize(a.size)}</span>
                    <Button variant="ghost" size="icon" className="h-9 w-9 sm:h-6 sm:w-6" aria-label={t("course.modules.removeNamed", { name: a.name })} onClick={() => setAttachments((list) => list.filter((_, j) => j !== i))}>
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => upload(e.target.files)} />
            <Button type="button" variant="outline" size="sm" disabled={uploading} onClick={() => fileRef.current?.click()}>
              {uploading ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <Upload className="mr-2 h-3.5 w-3.5" />}
              {t("course.modules.uploadFiles")}
            </Button>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:gap-6">
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={isPublished} onCheckedChange={setIsPublished} /> {t("course.modules.published")}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={isSequential} onCheckedChange={setIsSequential} /> {t("course.modules.sequentialLong")}
            </label>
          </div>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>{t("common.cancel")}</Button>
          <Button onClick={save} disabled={saving || uploading || imageUploading}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} {t("course.modules.saveLesson")}
          </Button>
        </DialogFooter>
    </>
  );
}

function AttachDialog({
  courseId,
  module,
  onClose,
  onSaved,
}: {
  courseId: string;
  module: CourseModule | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [kind, setKind] = useState<"assignment" | "quiz">("assignment");
  const [targetId, setTargetId] = useState("");
  const [isSequential, setIsSequential] = useState(false);
  const [saving, setSaving] = useState(false);

  const { data: assignments = [], isLoading: aLoading, isError: aFailed, refetch: aAgain } = useQuery<{ id: string; title: string; isPublished?: boolean }[]>({
    queryKey: ["modules-attach-assignments", courseId],
    queryFn: () => modulesApi(`/courses/${courseId}/assignments`),
  });
  const { data: quizzes = [], isLoading: qLoading, isError: qFailed, refetch: qAgain } = useQuery<{ id: string; title: string; is_published?: boolean }[]>({
    queryKey: ["modules-attach-quizzes", courseId],
    queryFn: () => modulesApi(`/quizzes?course_id=${courseId}`),
  });

  const already = new Set(
    (module?.items ?? []).map((i) => (kind === "assignment" ? i.assignmentId : i.quizId)).filter(Boolean) as string[]
  );
  const options = (kind === "assignment" ? assignments : quizzes).filter((o) => !already.has(o.id));

  const save = async () => {
    if (!module || !targetId) return;
    setSaving(true);
    try {
      await modulesApi(`/modules/${module.id}/items`, {
        method: "POST",
        body: { itemType: kind, assignmentId: kind === "assignment" ? targetId : undefined, quizId: kind === "quiz" ? targetId : undefined, isSequential },
      });
      toast.success(kind === "assignment" ? t("course.modules.assignmentAdded") : t("course.modules.quizAdded"));
      onSaved();
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="font-serif text-xl">{t("course.modules.addTo", { title: module?.title ?? "" })}</DialogTitle>
          <DialogDescription>{t("course.modules.attachIntro")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <Button aria-pressed={kind === "assignment"} variant={kind === "assignment" ? "default" : "outline"} size="sm" onClick={() => { setKind("assignment"); setTargetId(""); }}>
              <FileText className="mr-1.5 h-3.5 w-3.5" /> {t("course.modules.itemType.assignment")}
            </Button>
            <Button aria-pressed={kind === "quiz"} variant={kind === "quiz" ? "default" : "outline"} size="sm" onClick={() => { setKind("quiz"); setTargetId(""); }}>
              <FileQuestion className="mr-1.5 h-3.5 w-3.5" /> {t("course.modules.itemType.quiz")}
            </Button>
          </div>
          {aLoading || qLoading ? (
            <LoadingRows rows={2} />
          ) : options.length === 0 && (kind === "assignment" ? aFailed : qFailed) ? (
            <LoadFailed onRetry={() => void (kind === "assignment" ? aAgain() : qAgain())} />
          ) : options.length === 0 ? (
            <p className="text-sm text-muted-foreground">{kind === "assignment" ? t("course.modules.noAssignmentsLeft") : t("course.modules.noQuizzesLeft")}</p>
          ) : (
            <Select value={targetId} onValueChange={setTargetId}>
              <SelectTrigger aria-label={kind === "assignment" ? t("course.modules.chooseAssignment") : t("course.modules.chooseQuiz")}>
                <SelectValue placeholder={kind === "assignment" ? t("course.modules.chooseAssignment") : t("course.modules.chooseQuiz")} />
              </SelectTrigger>
              <SelectContent>
                {options.map((o) => {
                  const published = "isPublished" in o ? o.isPublished : (o as { is_published?: boolean }).is_published;
                  return (
                    <SelectItem key={o.id} value={o.id}>
                      {o.title}
                      {published === false ? ` (${t("course.modules.draftLower")})` : ""}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          )}
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={isSequential} onCheckedChange={setIsSequential} /> {t("course.modules.sequentialLong")}
          </label>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>{t("common.cancel")}</Button>
          <Button onClick={save} disabled={saving || !targetId}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} {t("common.add")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
