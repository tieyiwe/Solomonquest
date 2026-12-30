import { useMyFeatures } from "@/lib/roleFeatures";
import { useEffect, useState } from "react";
import { AnnouncementsPanel } from "@/components/AnnouncementsPanel";
import { ParentLayout } from "@/components/layout/ParentLayout";
import { supabase } from "@/lib/supabase";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { GraduationCap, CalendarCheck, Receipt, FileBarChart } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { LoadFailed } from "@/components/common/States";
import { t, hasKey } from "@/i18n";
import { formatMoneyCents } from "@/i18n/format";

interface Child {
  id: string;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
  uniqueStudentId: string | null;
  schoolId: string | null;
}

interface ChildOverview {
  recentGrades: {
    submissionId: string;
    grade: number | null;
    feedback?: string | null;
    pointsPossible: number | null;
    assignmentTitle: string;
    courseTitle: string | null;
  }[];
  attendanceSummary: { present: number; absent: number; late: number; total: number; excused?: number; percent?: number | null };
  tuition: {
    id: string;
    amountCents: number;
    currency: string;
    status: string;
    paymentMethod: string | null;
    createdAt: string;
  }[];
}

async function authedFetch(path: string) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const res = await fetch(`/api${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(t("parent.requestFailed", { status: String(res.status) }));
  return res.json();
}

export default function ParentOverview() {
  const features = useMyFeatures();
  const [children, setChildren] = useState<Child[] | null>(null);
  const [overviews, setOverviews] = useState<Record<string, ChildOverview>>({});
  const [isLoading, setIsLoading] = useState(true);
  // "No children linked" and "no grades yet" are only said when the school answered.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = () => { setIsLoading(true); setFailed(false); setAttempt((n) => n + 1); };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const kids: Child[] = await authedFetch("/parents/my-children");
        if (cancelled) return;
        setChildren(kids);
        const results = await Promise.all(
          kids.map((c) => authedFetch(`/parents/children/${c.id}/overview`).catch(() => null))
        );
        if (cancelled) return;
        const map: Record<string, ChildOverview> = {};
        kids.forEach((c, i) => {
          if (results[i]) map[c.id] = results[i];
        });
        setOverviews(map);
      } catch {
        if (!cancelled) setFailed(true);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const getInitials = (first?: string | null, last?: string | null) =>
    `${first?.[0] || ""}${last?.[0] || ""}`.toUpperCase() || "S";

  return (
    <ParentLayout>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t("parent.overview.title")}</h1>
          <p className="text-muted-foreground">{t("parent.overview.subtitle")}</p>
        </div>

        {isLoading ? (
          <div className="space-y-4">
            {[1, 2].map((i) => (
              <Skeleton key={i} className="h-40 w-full rounded-xl" />
            ))}
          </div>
        ) : failed ? (
          <LoadFailed onRetry={retry} />
        ) : !children || children.length === 0 ? (
          <Card>
            <CardContent className="py-10 text-center text-muted-foreground">
              {t("parent.overview.noChildren")}
            </CardContent>
          </Card>
        ) : (
          children.map((child) => {
            const overview = overviews[child.id];
            return (
              <Card key={child.id}>
                <CardHeader className="flex flex-row items-center gap-3 space-y-0">
                  <Avatar className="h-10 w-10 border">
                    <AvatarImage src={child.avatarUrl || ""} />
                    <AvatarFallback>{getInitials(child.firstName, child.lastName)}</AvatarFallback>
                  </Avatar>
                  <div>
                    <CardTitle className="text-lg">
                      {child.firstName} {child.lastName}
                    </CardTitle>
                    {child.uniqueStudentId && (
                      <p className="text-xs text-muted-foreground">{t("parent.overview.id", { id: child.uniqueStudentId })}</p>
                    )}
                  </div>
                  {features.grades && (
                    <Button asChild size="sm" variant="outline" className="ml-auto">
                      <Link href={`/reports/students/${child.id}`}>
                        <FileBarChart className="h-4 w-4 sm:mr-1.5" />
                        <span className="hidden sm:inline">{t("parent.overview.progressReport")}</span>
                        <span className="sr-only sm:hidden">{t("parent.overview.progressReport")}</span>
                      </Link>
                    </Button>
                  )}
                </CardHeader>
                {!overview ? <CardContent><LoadFailed onRetry={retry} /></CardContent> : (
                <CardContent className="grid grid-cols-1 gap-6 sm:grid-cols-3">
                  {features.grades && (
                    <div>
                      <div className="flex items-center gap-1.5 text-sm font-medium mb-2">
                        <GraduationCap className="h-4 w-4" /> {t("parent.overview.recentGrades")}
                      </div>
                      {overview && overview.recentGrades.length > 0 ? (
                        <ul className="space-y-1.5">
                          {overview.recentGrades.slice(0, 5).map((g) => (
                            <li key={g.submissionId} className="text-sm">
                              <span className="text-muted-foreground">{g.assignmentTitle}</span>
                              {": "}
                              <span className="font-medium">
                                {g.grade ?? "—"}
                                {g.pointsPossible ? ` / ${g.pointsPossible}` : ""}
                              </span>
                              {g.feedback && (
                                <p className="text-xs text-muted-foreground mt-0.5 line-clamp-3 whitespace-pre-wrap" data-testid="parent-grade-feedback">
                                  <span className="font-medium">{t("parent.overview.teacherFeedback")}</span> {g.feedback}
                                </p>
                              )}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-sm text-muted-foreground">{t("parent.overview.noGrades")}</p>
                      )}
                    </div>
                  )}

                  {features.attendance && (
                    <div>
                      <div className="flex items-center gap-1.5 text-sm font-medium mb-2">
                        <CalendarCheck className="h-4 w-4" /> {t("parent.overview.attendance30")}
                      </div>
                      {overview ? (
                        <div className="flex flex-wrap gap-1.5">
                          <Badge variant="outline">{t("parent.overview.present", { n: overview.attendanceSummary.present })}</Badge>
                          <Badge variant="outline">{t("parent.overview.absent", { n: overview.attendanceSummary.absent })}</Badge>
                          <Badge variant="outline">{t("parent.overview.late", { n: overview.attendanceSummary.late })}</Badge>
                          {!!overview.attendanceSummary.excused && (
                            <Badge variant="outline">{t("attendance.status.excused")} {overview.attendanceSummary.excused}</Badge>
                          )}
                          {overview.attendanceSummary.percent != null && (
                            <Badge variant="outline" className="font-semibold">{t("attendance.parent.rate", { percent: overview.attendanceSummary.percent })}</Badge>
                          )}
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">{t("parent.overview.noData")}</p>
                      )}
                    </div>
                  )}

                  <div>
                    <div className="flex items-center gap-1.5 text-sm font-medium mb-2">
                      <Receipt className="h-4 w-4" /> {t("parent.tuition.title")}
                    </div>
                    {overview && overview.tuition.length > 0 ? (
                      <ul className="space-y-1.5">
                        {overview.tuition.slice(0, 3).map((tp) => (
                          <li key={tp.id} className="text-sm flex items-center justify-between gap-2">
                            <span>{formatMoneyCents(tp.amountCents, tp.currency || "USD")}</span>
                            <Badge variant={tp.status === "paid" ? "default" : "outline"}>
                              {hasKey(`student.tuition.status.${tp.status}`) ? t(`student.tuition.status.${tp.status}`) : tp.status}
                            </Badge>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-sm text-muted-foreground">{t("parent.overview.noTuition")}</p>
                    )}
                    {overview && overview.tuition.length > 0 && (
                      <Link href={`/dashboard/parent/tuition?student=${child.id}`} className="mt-1 inline-flex min-h-10 items-center text-sm text-primary hover:underline">
                        {t("parent.overview.tuitionLink")}
                      </Link>
                    )}
                  </div>
                </CardContent>
                )}
              </Card>
            );
          })
        )}

        {features.announcements && <AnnouncementsPanel title={t("parent.overview.announcements")} limit={5} />}
      </div>
    </ParentLayout>
  );
}
