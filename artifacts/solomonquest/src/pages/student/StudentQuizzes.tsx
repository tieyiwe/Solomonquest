import { LoadFailed } from "@/components/common/States";
import { okJson } from "@/lib/okJson";
import { Link } from "wouter";
import { useQueries } from "@tanstack/react-query";
import { useGetMyCourses } from "@workspace/api-client-react";
import { StudentLayout } from "@/components/layout/StudentLayout";
import PageHeader from "@/components/layout/PageHeader";
import { supabase } from "@/lib/supabase";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ClipboardList, Clock, FileQuestion } from "lucide-react";
import { t } from "@/i18n";
import { formatScheduleDate, LockedLabel } from "@/components/assignments/Schedule";

// Raw quizzes rows from GET /quizzes?course_id= (students only get
// published ones).
interface QuizRow {
  id: string;
  course_id: string;
  title: string;
  description?: string | null;
  time_limit_minutes?: number | null;
  attempt_limit?: number | null;
  due_date?: string | null;
  /** Set by the API before the quiz's start date (title and dates only). */
  not_open_yet?: boolean;
  opens_at?: string | null;
  /** ... or while something earlier in the course has to be done first. */
  locked?: boolean;
  lock_title?: string | null;
  /** Handed in, and a teacher still has to mark it. */
  waiting_for_marks?: boolean;
}

async function fetchQuizzes(courseId: string): Promise<QuizRow[]> {
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch(`/api/quizzes?course_id=${encodeURIComponent(courseId)}`, {
    headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
  });
  return okJson(res);
}

/**
 * Every published quiz across the student's courses. The sidebar's
 * "Quizzes" link used to render the Assignments page, which lists no
 * quizzes at all — quizzes were only reachable from inside each course.
 */
export default function StudentQuizzes() {
  const { data: courses, isLoading: coursesLoading, isError: coursesFailed, refetch } = useGetMyCourses();
  const courseList = courses ?? [];
  const results = useQueries({
    queries: courseList.map((c) => ({
      queryKey: ["course-quizzes", c.id],
      queryFn: () => fetchQuizzes(c.id),
    })),
  });

  const loading = coursesLoading || results.some((r) => r.isLoading);
  const groups = courseList
    .map((c, i) => ({ course: c, quizzes: (results[i]?.data ?? []) as QuizRow[] }))
    .filter((g) => g.quizzes.length > 0);

  // One course that can't be read doesn't hide the quizzes of the others.
  const failed = (coursesFailed && !courses) || results.some((r) => r.isError && !r.data);
  const retry = () => { if (coursesFailed) void refetch(); results.forEach((r) => { if (r.isError) void r.refetch(); }); };

  return (
    <StudentLayout>
      <div className="space-y-6">
        <PageHeader title={t("student.quizzes.title")} icon={ClipboardList} description={t("student.quizzes.description")} />

        {!loading && failed && <LoadFailed onRetry={retry} />}
        {loading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => <Skeleton key={i} className="h-20 w-full rounded-lg" />)}
          </div>
        ) : groups.length === 0 ? (failed ? null :
          <Card className="border-dashed bg-muted/20">
            <CardContent className="flex flex-col items-center justify-center p-12 text-center">
              <FileQuestion className="h-10 w-10 text-muted-foreground/40 mb-3" aria-hidden="true" />
              <p className="font-medium text-foreground">{t("student.quizzes.emptyTitle")}</p>
              <p className="text-sm text-muted-foreground mt-1">{t("student.quizzes.emptyDesc")}</p>
            </CardContent>
          </Card>
        ) : (
          groups.map(({ course, quizzes }) => (
            <section key={course.id} className="space-y-3">
              <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">{course.title}</h2>
              {quizzes.map((quiz) => (
                <Card key={quiz.id} className="hover:border-primary/40 transition-colors">
                  <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4">
                    <div className="flex-1 min-w-40">
                      <p className="font-medium text-foreground truncate">{quiz.title}</p>
                      <div className="flex items-center gap-3 mt-1 flex-wrap text-xs text-muted-foreground">
                        {quiz.time_limit_minutes ? (
                          <span className="flex items-center gap-1"><Clock className="h-3 w-3" />{t("student.minutes", { count: quiz.time_limit_minutes })}</span>
                        ) : null}
                        {quiz.attempt_limit ? <span>{t("student.quizzes.attempts", { count: quiz.attempt_limit })}</span> : null}
                        {quiz.waiting_for_marks ? <span className="font-medium text-warning" title={t("common.quizzesWaitingHint")} data-testid="quiz-waiting">{t("common.quizWaiting")}</span> : null}
                        {quiz.due_date ? <span>{t("assignment.schedule.dueOn", { date: formatScheduleDate(quiz.due_date) })}</span> : null}
                      </div>
                    </div>
                    {quiz.not_open_yet || quiz.locked ? (
                      <LockedLabel opensAt={quiz.opens_at} lockTitle={quiz.lock_title} />
                    ) : (
                      <Button size="sm" asChild className="shrink-0">
                        <Link href={`/dashboard/student/quiz/${quiz.id}`}>{t("common.open")}</Link>
                      </Button>
                    )}
                  </CardContent>
                </Card>
              ))}
            </section>
          ))
        )}
      </div>
    </StudentLayout>
  );
}
