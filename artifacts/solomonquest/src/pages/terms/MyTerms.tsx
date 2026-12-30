import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, CalendarRange, ChevronRight } from "lucide-react";
import { RoleLayout } from "@/components/layout/RoleLayout";
import { EmptyState, LoadFailed } from "@/components/common/States";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { termDay } from "@/components/courses/TermLine";
import { useAuth } from "@/contexts/AuthContext";
import { authedApi } from "@/lib/authedApi";
import { schoolToday } from "@/lib/schoolDay";
import { t } from "@/i18n";

/**
 * Students and teachers: the school's terms (Terms & Scheduling), each with
 * its start and finish and the courses in it, their own first. The API
 * decides what they get: published courses, and their own.
 */
interface Term { id: string; name: string; startDate: string | null; endDate: string | null; status: string }
interface Course { id: string; title: string; code: string | null; term: string | null; termStartDate: string | null; termEndDate: string | null; termId: string | null; teacherName: string | null; isPublished: boolean }
interface Group { key: string; name: string; start: string | null; end: string | null; mine: Course[]; others: Course[] }

const day = (v: string | null) => v?.slice(0, 10) ?? "";

/** The school's terms, then the semesters its courses name themselves. A past term nobody has a course in any more is left out. */
export function groupByTerm(terms: Term[], mine: Course[], all: Course[], today: string): Group[] {
  const own = new Set(mine.map((c) => c.id));
  const groups = new Map<string, Group>();
  for (const x of terms) groups.set(x.id, { key: x.id, name: x.name, start: x.startDate, end: x.endDate, mine: [], others: [] });
  const byWords = new Map<string, Group>();
  const place = (c: Course): Group | null => {
    const at = c.termId ? groups.get(c.termId) : undefined;
    if (at) return at;
    const words = c.term?.trim();
    if (!words) return null;
    const key = `${words.toLowerCase()}|${day(c.termStartDate)}|${day(c.termEndDate)}`;
    let g = byWords.get(key);
    if (!g) byWords.set(key, (g = { key, name: words, start: c.termStartDate, end: c.termEndDate, mine: [], others: [] }));
    return g;
  };
  for (const c of mine) place(c)?.mine.push(c);
  for (const c of all) if (!own.has(c.id) && c.isPublished) place(c)?.others.push(c);
  const hidden = new Set(terms.filter((x) => x.status === "archived").map((x) => x.id));
  const over = (g: Group) => !!g.end && day(g.end) < today;
  const shown = [...groups.values(), ...byWords.values()].filter((g) => g.mine.length > 0 || (!hidden.has(g.key) && !over(g)));
  for (const g of shown) for (const l of [g.mine, g.others]) l.sort((a, b) => a.title.localeCompare(b.title));
  // Now and next first (the soonest start on top), finished ones after (the latest first), those without dates last.
  const rank = (g: Group) => (over(g) ? 1 : g.start ? 0 : 2);
  return shown.sort((a, b) => rank(a) - rank(b) || (over(a) ? day(b.start).localeCompare(day(a.start)) : day(a.start).localeCompare(day(b.start))) || a.name.localeCompare(b.name));
}

function State({ g, today }: { g: Group; today: string }) {
  if (g.end && day(g.end) < today) return <Badge variant="outline" className="text-muted-foreground">{t("terms.finished")}</Badge>;
  if (!g.start) return null;
  if (day(g.start) > today) return <Badge variant="outline" className="border-primary/30 bg-primary/10 text-primary">{t("terms.upcoming")}</Badge>;
  return <Badge variant="outline" className="border-success/30 bg-success/10 text-success">{t("terms.now")}</Badge>;
}

function CourseList({ title, courses, open, teacher }: { title: string; courses: Course[]; open?: (id: string) => string; teacher: boolean }) {
  if (!courses.length) return null;
  return (
    <section className="space-y-1.5">
      <h3 className="sq-label text-muted-foreground">{title}</h3>
      <ul className="divide-y rounded-lg border">
        {courses.map((c) => {
          const body = (
            <>
              <BookOpen className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1 break-words">
                <span className="block text-sm font-medium text-foreground">{c.title}</span>
                <span className="block text-xs text-muted-foreground">{[c.code, teacher ? null : c.teacherName].filter(Boolean).join(" · ")}</span>
              </span>
              {!c.isPublished && <Badge variant="secondary" className="text-xs">{t("course.modules.draft")}</Badge>}
            </>
          );
          return (
            <li key={c.id} data-testid="term-course">
              {open ? (
                <Link href={open(c.id)} className="flex min-h-11 items-start gap-3 px-3 py-2.5 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {body}
                  <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                </Link>
              ) : (
                <div className="flex min-h-11 items-start gap-3 px-3 py-2.5">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default function MyTerms() {
  const { user } = useAuth();
  const isTeacher = user?.role === "teacher";
  const { data, isError, refetch } = useQuery({
    queryKey: ["my-terms", user?.id ?? "", user?.schoolId ?? "", user?.role ?? ""],
    queryFn: async () => {
      const [terms, mine, all] = await Promise.all([authedApi<Term[]>("/terms"), authedApi<Course[]>("/courses/my"), authedApi<Course[]>("/courses?published=true")]);
      return { terms, mine, all };
    },
  });
  const today = schoolToday();
  const groups = data ? groupByTerm(data.terms, data.mine, data.all, today) : [];
  const none = data?.mine.filter((c) => !c.term?.trim() && !data.terms.some((x) => x.id === c.termId)) ?? [];
  const open = (id: string) => `/dashboard/${isTeacher ? "teacher" : "student"}/courses/${id}`;

  return (
    <RoleLayout>
      <div className="mx-auto max-w-4xl space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">{t("terms.title")}</h1>
          <p className="text-muted-foreground">{t(isTeacher ? "terms.subtitleTeacher" : "terms.subtitle")}</p>
        </div>
        {isError ? (
          <LoadFailed onRetry={() => void refetch()} />
        ) : !data ? (
          <div className="space-y-4" role="status" aria-label={t("common.loading")}>
            {[0, 1].map((i) => <Skeleton key={i} className="h-40 w-full rounded-xl" />)}
          </div>
        ) : !groups.length && !none.length ? (
          <EmptyState icon={CalendarRange} title={t("terms.emptyTitle")} description={t("terms.emptyBody")} />
        ) : (
          <>
            {groups.map((g) => (
              <Card key={g.key} data-testid="term-card">
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <CardTitle className="min-w-0 break-words text-lg">{g.name}</CardTitle>
                    <State g={g} today={today} />
                  </div>
                  {(g.start || g.end) && (
                    <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm" data-testid="term-dates">
                      {g.start && <div className="flex gap-1.5"><dt className="text-muted-foreground">{t("terms.start")}</dt><dd className="font-medium">{termDay(g.start)}</dd></div>}
                      {g.end && <div className="flex gap-1.5"><dt className="text-muted-foreground">{t("terms.finish")}</dt><dd className="font-medium">{termDay(g.end)}</dd></div>}
                    </dl>
                  )}
                </CardHeader>
                <CardContent className="space-y-4">
                  <CourseList title={t("terms.yourCourses")} courses={g.mine} open={open} teacher={isTeacher} />
                  <CourseList title={t(g.mine.length ? "terms.otherCourses" : "terms.courses")} courses={g.others} teacher={false} />
                  {!g.mine.length && !g.others.length && <p className="text-sm text-muted-foreground">{t("terms.noCourses")}</p>}
                </CardContent>
              </Card>
            ))}
            {none.length > 0 && (
              <Card data-testid="term-card">
                <CardHeader className="pb-3"><CardTitle className="text-lg">{t("terms.noTerm")}</CardTitle></CardHeader>
                <CardContent><CourseList title={t("terms.yourCourses")} courses={none} open={open} teacher={isTeacher} /></CardContent>
              </Card>
            )}
          </>
        )}
      </div>
    </RoleLayout>
  );
}
