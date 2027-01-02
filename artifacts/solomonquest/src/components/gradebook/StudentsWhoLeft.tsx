import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Lock, UserMinus } from "lucide-react";
import { authedApi } from "@/lib/authedApi";
import { LoadFailed } from "@/components/common/States";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";

interface Work { id: string; title: string; pointsPossible: number | null; grade: number | null; submittedAt: string | null; waiting?: boolean }
interface Leaver {
  studentId: string;
  name: string | null;
  leftAt: string;
  shownUntil: string;
  grades: { average: number | null; attendance: number | null; assignments: Work[]; quizzes: Work[] } | null;
}

/**
 * Below the gradebook: the students who left the course in the past year,
 * with their grades as they were that day. A kept copy: nothing here can be
 * changed. Nothing is shown when nobody left.
 */
export function StudentsWhoLeft({ courseId }: { courseId: string }) {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const { data, isError, refetch } = useQuery({
    queryKey: ["gradebook-left", courseId],
    queryFn: () => authedApi<{ students: Leaver[] }>(`/gradebook/left?course_id=${encodeURIComponent(courseId)}`),
    enabled: !!courseId,
  });
  if (isError) return <LoadFailed onRetry={() => void refetch()} />;
  const students = data?.students ?? [];
  if (students.length === 0) return null;

  return (
    <section className="rounded-lg border border-dashed bg-muted/20" aria-labelledby="students-left" data-testid="students-left">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 p-3 min-h-11 text-left rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {open ? <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" /> : <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />}
        <UserMinus className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span id="students-left" className="font-medium text-sm">{t("teacher.gradebook.left.title", { count: students.length })}</span>
      </button>
      {open && (
        <div className="px-3 pb-3 space-y-3">
          <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
            <Lock className="h-3.5 w-3.5 mt-0.5 shrink-0" aria-hidden="true" />
            {t("teacher.gradebook.left.note")}
          </p>
          <ul className="divide-y rounded-lg border bg-background">
            {students.map((s) => {
              const isOpen = shown === s.studentId;
              const work = [...(s.grades?.assignments ?? []), ...(s.grades?.quizzes ?? [])];
              return (
                <li key={s.studentId}>
                  <button
                    type="button"
                    onClick={() => setShown(isOpen ? null : s.studentId)}
                    aria-expanded={isOpen}
                    className="flex w-full items-center gap-3 px-3 py-2 min-h-11 text-left hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium break-words">{s.name ?? t("common.unknown")}</span>
                      <span className="block text-xs text-muted-foreground">
                        {t("teacher.gradebook.left.dates", { left: formatDate(s.leftAt), until: formatDate(s.shownUntil) })}
                      </span>
                    </span>
                    <span className="text-sm font-semibold shrink-0">{s.grades?.average != null ? `${s.grades.average}%` : "—"}</span>
                  </button>
                  {isOpen && (
                    <div className="px-3 pb-3 text-sm" data-testid="left-grades">
                      {!s.grades ? (
                        <p className="text-muted-foreground">{t("teacher.gradebook.left.notKept")}</p>
                      ) : work.length === 0 ? (
                        <p className="text-muted-foreground">{t("teacher.gradebook.left.noWork")}</p>
                      ) : (
                        <ul className="space-y-1">
                          {work.map((w) => (
                            <li key={w.id} className="flex items-baseline justify-between gap-3">
                              <span className="min-w-0 break-words">{w.title}</span>
                              <span className="shrink-0 tabular-nums">
                                {w.grade != null ? `${w.grade}/${w.pointsPossible ?? "?"}` : w.waiting ? t("common.quizWaiting") : w.submittedAt ? t("teacher.gradebook.left.notGraded") : "—"}
                              </span>
                            </li>
                          ))}
                          {s.grades.attendance != null && (
                            <li className="flex items-baseline justify-between gap-3 text-muted-foreground">
                              <span>{t("teacher.gradebook.left.attendance")}</span>
                              <span className="tabular-nums">{s.grades.attendance}%</span>
                            </li>
                          )}
                        </ul>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
