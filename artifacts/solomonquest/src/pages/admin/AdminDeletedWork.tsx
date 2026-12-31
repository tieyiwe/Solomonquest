import { AnswerHidden } from "@/components/quiz/HiddenAnswers";
import { useState } from "react";
import { Link, useSearch } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Download, ExternalLink, FileX2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { BackLink } from "@/components/layout/BackLink";
import { EmptyState, LoadFailed, LoadingRows } from "@/components/common/States";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { apiJson } from "@/lib/apiClient";
import { downloadFile } from "@/lib/downloadFile";
import { formatDate, formatDateTime } from "@/i18n/format";
import { t } from "@/i18n";

interface Work {
  id: string;
  kind: "quiz" | "assignment";
  title: string;
  courseTitle: string;
  teacherName: string | null;
  students: number;
  graded: number;
  source: "item" | "course" | "program";
  deletedByName: string | null;
  deletedAt: string;
  keptUntil: string;
}
interface Try {
  submittedAt: string | null;
  grade: number | null;
  outOf: number | null;
  feedback: string | null;
  content: string | null;
  fileName: string | null;
  fileUrl: string | null;
  answers: { question: string; answer: string; right: string; hidden?: boolean; score: number | null; outOf: number | null }[];
}
interface Detail extends Work {
  instructions: string | null;
  questions: { question: string; right: string; hidden?: boolean; points: number | null }[];
  work: { studentName: string; tries: Try[] }[];
}

const P = "records.deletedWork";
const PATH = "/dashboard/admin/deleted-work";

function About({ w }: { w: Work }) {
  return (
    <p className="text-sm text-muted-foreground break-words">
      {[w.courseTitle, w.teacherName].filter(Boolean).join(" · ")}
      {" · "}
      {w.deletedByName ? t(`${P}.by`, { name: w.deletedByName, date: formatDate(w.deletedAt) }) : t(`${P}.on`, { date: formatDate(w.deletedAt) })}
      {w.source !== "item" ? ` · ${t(`${P}.with.${w.source}`)}` : ""}
      {" · "}
      {t("records.kept.until", { date: formatDate(w.keptUntil) })}
    </p>
  );
}

function List() {
  const list = useQuery({ queryKey: ["deleted-work"], queryFn: () => apiJson<Work[]>("/api/deleted-work") });
  if (list.isError && !list.data) return <LoadFailed onRetry={() => void list.refetch()} />;
  if (!list.data) return <LoadingRows rows={3} />;
  if (!list.data.length) return <EmptyState icon={FileX2} title={t(`${P}.none`)} description={t(`${P}.noneBody`)} />;
  return (
    <ul className="space-y-3" data-testid="deleted-work-list">
      {list.data.map((w) => (
        <li key={w.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-4">
          <div className="min-w-0 flex-1 basis-56 space-y-1">
            <p className="flex flex-wrap items-center gap-2 font-medium text-foreground">
              <span className="break-words">{w.title}</span>
              <Badge variant="secondary">{t(`${P}.kinds.${w.kind}`)}</Badge>
              <Badge variant="outline">{t(`${P}.students`, { count: w.students })}</Badge>
            </p>
            <About w={w} />
          </div>
          <Button asChild variant="outline" size="sm" className="min-h-9">
            <Link href={`${PATH}?id=${w.id}`} data-testid="deleted-work-open">{t(`${P}.open`)}</Link>
          </Button>
        </li>
      ))}
    </ul>
  );
}

const outOf = (n: number | null, of: number | null) => (n === null ? "" : of === null ? String(n) : `${n} / ${of}`);

function One({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  const q = useQuery({ queryKey: ["deleted-work", id], queryFn: () => apiJson<Detail>(`/api/deleted-work/${encodeURIComponent(id)}`) });
  if (q.isError && !q.data) return <LoadFailed onRetry={() => void q.refetch()} />;
  if (!q.data) return <LoadingRows rows={4} />;
  const w = q.data;
  const save = async () => {
    setBusy(true);
    try {
      await downloadFile(`/api/deleted-work/${encodeURIComponent(id)}/export`, "deleted-work.csv");
    } catch {
      toast.error(t("records.books.failed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4" data-testid="deleted-work-one">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="text-xl font-semibold break-words">{w.title}</h2>
          <About w={w} />
        </div>
        <Button variant="outline" disabled={busy} onClick={() => void save()} data-testid="deleted-work-download">
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" aria-hidden="true" />}
          {t("records.kept.download")}
        </Button>
      </div>
      {w.instructions && <p className="whitespace-pre-wrap break-words text-sm text-foreground/80">{w.instructions}</p>}
      {w.questions.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">{t(`${P}.questions`)}</CardTitle></CardHeader>
          <CardContent>
            <ol className="list-decimal space-y-2 pl-5 text-sm">
              {w.questions.map((x, i) => (
                <li key={i} className="break-words">
                  {x.question}
                  {x.hidden && <AnswerHidden />}
                  {x.right && <span className="block text-muted-foreground">{t(`${P}.right`, { answer: x.right })}</span>}
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      )}
      {w.work.map((s, i) => (
        <Card key={i} data-testid="deleted-work-student">
          <CardHeader><CardTitle className="text-base break-words">{s.studentName}</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            {s.tries.map((x, j) => (
              <div key={j} className="space-y-2 text-sm">
                <p className="font-medium text-foreground">
                  {x.grade === null ? t(`${P}.noGrade`) : t(`${P}.grade`, { grade: w.kind === "quiz" ? `${x.grade}%` : outOf(x.grade, x.outOf) })}
                  <span className="font-normal text-muted-foreground"> · {x.submittedAt ? t(`${P}.handedIn`, { date: formatDateTime(x.submittedAt) }) : t(`${P}.notHandedIn`)}</span>
                </p>
                {x.content && <p className="whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-3">{x.content}</p>}
                {x.fileUrl && (
                  <a href={x.fileUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-9 items-center gap-1.5 text-primary underline underline-offset-2">
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    {x.fileName || t(`${P}.file`)}
                  </a>
                )}
                {x.feedback && <p className="break-words">{t(`${P}.feedback`, { text: x.feedback })}</p>}
                {x.answers.length > 0 && (
                  <ol className="list-decimal space-y-1.5 pl-5">
                    {x.answers.map((a, k) => (
                      <li key={k} className="break-words">
                        {a.question}
                        {a.hidden ? <AnswerHidden /> : <span className="block text-muted-foreground">
                          {t(`${P}.answer`, { answer: a.answer || t(`${P}.noAnswer`) })}
                          {a.score !== null ? ` (${outOf(a.score, a.outOf)})` : ""}
                        </span>}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

/** Copies of deleted quizzes and assignments students had worked on, for the school's admins (api-server lib/deletedWork.ts). */
export default function AdminDeletedWork() {
  const id = new URLSearchParams(useSearch()).get("id");
  return (
    <AdminLayout>
      {id ? <BackLink href={PATH} label={t(`${P}.back`)} /> : <BackLink href="/dashboard/admin/courses" label={t("nav.courses")} />}
      <div className="max-w-4xl space-y-6">
        {!id && (
          <div>
            <h1>{t(`${P}.title`)}</h1>
            <p className="mt-0.5 text-muted-foreground">{t(`${P}.lead`)}</p>
          </div>
        )}
        {id ? <One id={id} /> : <List />}
      </div>
    </AdminLayout>
  );
}
