import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Loader2, RotateCcw, Clock, Layers } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { LoadFailed } from "@/components/common/States";
import { Rich } from "@/components/accounting/Rich";
import { ApiError, apiJson } from "@/lib/apiClient";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";

/**
 * Deleting a program (API: routes/programs.ts).
 * Two steps, always: what will happen and Delete, then the person's password.
 *   - Empty program: deleted at once (its courses are kept).
 *   - Program with people or records: the impact in plain words with real
 *     counts, then 10 days in "Deleted programs".
 */

export interface ProgramImpact {
  courses: number;
  students: number;
  formerStudents: number;
  teachers: number;
  applications: number;
  tuitionRecords: number;
  chatMessages: number;
  submissions: number;
  quizAttempts: number;
  attendanceRecords: number;
  grades: number;
  certificates: number;
  pendingInvitations: number;
  forumTopics: number;
  waiting: number;
}

interface DeletePreview {
  programId: string;
  name: string;
  impact: ProgramImpact;
  hasActivity: boolean;
  mode: "delete_now" | "soft_delete" | "blocked";
  confirmWith: "password" | "program_name";
  retentionDays: number;
}

const KEPT_KINDS = ["submissions", "grades", "quizAttempts", "attendanceRecords", "chatMessages", "applications", "tuitionRecords", "certificates", "waiting"] as const;

const P = "admin.programs.del";

export function DeleteProgramDialog({
  program,
  onClose,
  onDone,
  onArchive,
}: {
  program: { id: string; name: string } | null;
  onClose: () => void;
  onDone: (result: "deleted" | "scheduled") => void;
  onArchive: (id: string, name: string) => void;
}) {
  const open = !!program;
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    setConfirmed(false);
    setSecret("");
    setError(null);
    setBusy(false);
  }, [program?.id]);

  const { data: preview, isLoading, isError } = useQuery<DeletePreview>({
    queryKey: ["program-delete-preview", program?.id],
    enabled: open,
    staleTime: 0,
    gcTime: 0,
    queryFn: () => apiJson<DeletePreview>(`/api/programs/${program!.id}/delete-preview`),
  });

  const submit = async () => {
    if (!program || !preview) return;
    setBusy(true);
    setError(null);
    try {
      const body = preview.confirmWith === "password" ? { password: secret } : { confirmName: secret };
      const res = await apiJson<{ status: "deleted" | "scheduled" }>(`/api/programs/${program.id}`, { method: "DELETE", json: body });
      setSecret("");
      onDone(res?.status === "scheduled" ? "scheduled" : "deleted");
    } catch (err) {
      const e = err as ApiError;
      const code = (e?.body as { code?: string } | undefined)?.code;
      if (code === "password_incorrect" || code === "password_required") setError(t(`${P}.passwordIncorrect`));
      else if (code === "too_many_attempts") setError(t(`${P}.tooMany`));
      else if (code === "confirm_name_mismatch") setError(t(`${P}.nameMismatch`));
      else if (code === "password_check_unavailable") setError(t(`${P}.unavailable`));
      else toast.error(e?.message || t("admin.programs.deleteFailed"));
    } finally {
      setBusy(false);
    }
  };

  const i = preview?.impact;
  const keptParts = i ? KEPT_KINDS.filter((k) => i[k] > 0).map((k) => t(`${P}.kept.${k}`, { count: i[k] })) : [];
  const askSecret = confirmed && !!preview && preview.mode !== "blocked";
  const strong = { b: (s: ReactNode) => <strong className="text-foreground">{s}</strong> };

  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <AlertDialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">{t(`${P}.title`, { name: program?.name ?? "" })}</AlertDialogTitle>
          {(isLoading || !preview) && !isError ? (
            <AlertDialogDescription className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> {t(`${P}.checking`)}
            </AlertDialogDescription>
          ) : isError ? (
            <AlertDialogDescription>{t("admin.programs.deleteFailed")}</AlertDialogDescription>
          ) : askSecret ? (
            <AlertDialogDescription data-testid="program-delete-last-step">
              {preview!.mode === "delete_now" ? t(`${P}.lastStepNow`) : t(`${P}.lastStepBin`, { days: preview!.retentionDays })}
            </AlertDialogDescription>
          ) : preview!.mode === "delete_now" ? (
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>{t(`${P}.emptyBody`)}</p>
                {preview!.impact.courses > 0 && <p>{t(`${P}.emptyCourses`, { count: preview!.impact.courses })}</p>}
              </div>
            </AlertDialogDescription>
          ) : preview!.mode === "blocked" ? (
            <AlertDialogDescription>{t("admin.programs.blockedHistory")}</AlertDialogDescription>
          ) : (
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm text-left">
                <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 flex gap-2.5" data-testid="program-delete-impact">
                  <AlertTriangle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
                  <p className="text-foreground">
                    {i!.students + i!.teachers > 0 ? (
                      <Rich
                        text={t(`${P}.impact`, {
                          students: t(`${P}.students`, { count: i!.students }),
                          teachers: t(`${P}.teachers`, { count: i!.teachers }),
                          courses: t(`${P}.courses`, { count: i!.courses }),
                        })}
                        tags={strong}
                      />
                    ) : (
                      t(`${P}.impactNoPeople`)
                    )}
                  </p>
                </div>
                <p>
                  {t(`${P}.nothingRemoved`)}
                  {keptParts.length > 0 && <> {t(`${P}.keptList`, { list: keptParts.join(", ") })}</>}
                </p>
                <p>
                  <Rich text={t(`${P}.window`, { days: preview!.retentionDays })} tags={strong} />
                </p>
                <p>{t(`${P}.after`, { days: preview!.retentionDays })}</p>
              </div>
            </AlertDialogDescription>
          )}
        </AlertDialogHeader>

        {askSecret && preview && (
          <form
            className="space-y-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (secret && !busy) void submit();
            }}
          >
            <Label htmlFor="program-delete-secret">
              {preview.confirmWith === "password" ? t(`${P}.passwordLabel`) : t(`${P}.nameLabel`)}
            </Label>
            {preview.confirmWith === "program_name" && (
              <p className="text-xs text-muted-foreground break-words">{t(`${P}.nameHint`, { name: preview.name })}</p>
            )}
            <Input
              id="program-delete-secret"
              type={preview.confirmWith === "password" ? "password" : "text"}
              autoComplete={preview.confirmWith === "password" ? "current-password" : "off"}
              value={secret}
              onChange={(e) => {
                setSecret(e.target.value);
                setError(null);
              }}
              aria-invalid={!!error}
              aria-describedby={error ? "program-delete-error" : undefined}
              autoFocus
            />
            {error && (
              <p id="program-delete-error" role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </form>
        )}

        <AlertDialogFooter className="gap-2">
          <AlertDialogCancel disabled={busy}>{t("common.cancel")}</AlertDialogCancel>
          {preview?.mode === "blocked" ? (
            <Button onClick={() => program && onArchive(program.id, program.name)}>{t("admin.programs.archiveInstead")}</Button>
          ) : (
            <Button
              variant="destructive"
              disabled={!preview || busy || (askSecret && !secret)}
              onClick={() => (askSecret ? void submit() : setConfirmed(true))}
              data-testid={askSecret ? "program-delete-final" : "program-delete-confirm"}
            >
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t(`${P}.confirmDelete`)}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ─── Deleted programs ────────────────────────────────────────────────────────

export interface DeletedProgram {
  id: string;
  name: string;
  code?: string | null;
  deletedAt: string;
  purgeAfter: string;
  deletedByName: string | null;
  courses: number;
  students: number;
}

interface DeletedList {
  available: boolean;
  now: string;
  programs: DeletedProgram[];
}

export function useDeletedPrograms() {
  return useQuery<DeletedList & { offsetMs: number }>({
    queryKey: ["programs-deleted"],
    queryFn: async () => {
      const r = await apiJson<DeletedList>("/api/programs/deleted");
      // Count down on the server's clock, not a possibly-wrong device clock.
      return { ...r, offsetMs: Date.parse(r.now) - Date.now() };
    },
    refetchInterval: 5 * 60_000,
  });
}

/** "7 days 3 h", "5 h 12 min", "8 min". */
function remaining(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(min / 1440);
  const hours = Math.floor((min % 1440) / 60);
  const mins = min % 60;
  const B = "admin.programs.bin";
  if (days > 0) return [t(`${B}.days`, { count: days }), hours > 0 ? t(`${B}.hours`, { count: hours }) : ""].filter(Boolean).join(" ");
  if (hours > 0) return [t(`${B}.hours`, { count: hours }), mins > 0 ? t(`${B}.minutes`, { count: mins }) : ""].filter(Boolean).join(" ");
  return t(`${B}.minutes`, { count: Math.max(1, mins) });
}

function useNow(offsetMs: number, everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now() + offsetMs);
  useEffect(() => {
    setNow(Date.now() + offsetMs);
    const id = setInterval(() => setNow(Date.now() + offsetMs), everyMs);
    return () => clearInterval(id);
  }, [offsetMs, everyMs]);
  return now;
}

export function DeletedProgramsList({ onRestore, restoringId }: { onRestore: (p: DeletedProgram) => void; restoringId: string | null }) {
  const { data, isLoading, refetch } = useDeletedPrograms();
  const now = useNow(data?.offsetMs ?? 0);
  const B = "admin.programs.bin";

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground py-10 justify-center">
        <Loader2 className="h-4 w-4 animate-spin" /> {t("common.loading")}
      </div>
    );
  }
  if (!data) return <LoadFailed onRetry={() => void refetch()} />;
  if (!data.available) {
    return <p className="text-sm text-muted-foreground py-10 text-center">{t(`${B}.unavailable`)}</p>;
  }
  const list = data.programs ?? [];
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t(`${B}.intro`)}</p>
      {list.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground">
          <Layers className="h-10 w-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">{t(`${B}.empty`)}</p>
          <p className="text-sm mt-1">{t(`${B}.emptyHint`)}</p>
        </div>
      ) : (
        list.map((p) => {
          const left = Date.parse(p.purgeAfter) - now;
          const due = left <= 0;
          return (
            <Card key={p.id} className="border-0 shadow-sm" data-testid="deleted-program">
              <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center gap-3">
                <div className="flex-1 min-w-0 space-y-1">
                  <p className="font-medium text-foreground break-words">{p.name}</p>
                  <p className="text-xs text-muted-foreground break-words">
                    {p.deletedByName
                      ? t(`${B}.deletedBy`, { name: p.deletedByName, date: formatDate(p.deletedAt) })
                      : t(`${B}.deletedOn`, { date: formatDate(p.deletedAt) })}
                    {" · "}
                    {t(`${P}.courses`, { count: p.courses })}
                    {" · "}
                    {t(`${P}.students`, { count: p.students })}
                  </p>
                  <p
                    className={`inline-flex items-center gap-1.5 text-xs font-medium rounded-full px-2 py-0.5 ${
                      due || left < 86_400_000 ? "bg-destructive/10 text-destructive" : "bg-warning/10 text-warning"
                    }`}
                    data-testid="purge-countdown"
                    title={formatDate(p.purgeAfter, { day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" })}
                  >
                    <Clock className="h-3 w-3 shrink-0" />
                    {due ? t(`${B}.dueNow`) : t(`${B}.countdown`, { time: remaining(left) })}
                  </p>
                </div>
                <Button
                  variant="outline"
                  className="sm:self-center shrink-0"
                  disabled={restoringId === p.id}
                  onClick={() => onRestore(p)}
                  aria-label={t(`${B}.restoreLabel`, { name: p.name })}
                >
                  {restoringId === p.id ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RotateCcw className="mr-2 h-4 w-4" />}
                  {t(`${B}.restore`)}
                </Button>
              </CardContent>
            </Card>
          );
        })
      )}
    </div>
  );
}

