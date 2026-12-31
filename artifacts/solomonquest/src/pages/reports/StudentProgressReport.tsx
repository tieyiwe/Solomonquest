import { useMyFeatures } from "@/lib/roleFeatures";
import { useEffect, useState } from "react";
import { useParams } from "wouter";
import { QuizzesWaiting } from "@/components/quiz/QuizzesWaiting";
import { getLocale, t } from "@/i18n";
import { formatDate, formatDateLong, formatDateTime, formatDistance, formatPattern } from "@/i18n/format";
import { riskFlagLabel } from "./riskFlags";
import { AttendanceHistory } from "@/components/attendance/AttendanceHistory";
import {
  FileBarChart,
  Printer,
  Download,
  GraduationCap,
  CalendarCheck,
  AlertCircle,
  Clock,
  Activity,
  AlertTriangle,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { RoleLayout } from "@/components/layout/RoleLayout";
import PageHeader from "@/components/layout/PageHeader";
import { EmptyState, LoadingStats, LoadingRows } from "@/components/common/States";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { authedApi } from "@/lib/authedApi";
import { downloadCsv } from "@/lib/csv";
import { cn } from "@/lib/utils";

interface WorkItem {
  assignmentId: string;
  title: string;
  courseId: string;
  courseTitle: string | null;
  dueDate: string | null;
  extended: boolean;
  submittedAt: string | null;
  minutesLate: number;
  latePenaltyPercent: number;
}

interface ProgressReport {
  generatedAt: string;
  scope: "full" | "teacher";
  student: {
    id: string;
    name: string;
    email: string | null;
    avatarUrl: string | null;
    uniqueStudentId: string | null;
    schoolName: string | null;
  };
  summary: {
    averageGrade: number | null;
    attendancePercent: number | null;
    attendance: { present: number; absent: number; late: number; total: number };
    missingCount: number;
    lateCount: number;
    lastLoginAt: string | null;
    flags: { rule: string; label: string }[];
  };
  /** Attendance is switched off for the reader (Role Permissions): it isn't in the report. */
  closed?: { attendance: boolean };
  courses: {
    courseId: string;
    courseTitle: string;
    teacherName: string | null;
    gradePercent: number | null;
    letterGrade: string | null;
    attendancePercent: number | null;
    assignmentsPublished: number;
    assignmentsSubmitted: number;
    missingCount: number;
    lateCount: number;
    quizzesTaken: number;
    quizzesWaiting?: number;
    completionPercent: number | null;
  }[];
  missingWork: WorkItem[];
  lateWork: WorkItem[];
  recentActivity: { type: string; description: string; title?: string | null; at: string }[];
}

const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${v}%`);
/**
 * Dates: English keeps the report's own patterns; other languages use the
 * locale's usual order ("12 de mar. de 2026").
 */
type DtKind = "date" | "long" | "dateTime" | "full";
const DT_PATTERN: Record<DtKind, string> = { date: "MMM d, yyyy", long: "MMMM d, yyyy h:mm a", dateTime: "MMM d, yyyy h:mm a", full: "PPpp" };
const dt = (v: string | null | undefined, kind: DtKind = "date") => {
  if (!v) return "—";
  if (getLocale() === "en" || kind === "full") return formatPattern(v, DT_PATTERN[kind]);
  if (kind === "long") return `${formatDateLong(v)} ${formatDate(v, { hour: "numeric", minute: "2-digit" })}`;
  return kind === "dateTime" ? formatDateTime(v) : formatDate(v);
};
/** The API says what was done in English; the page says it in the reader's language. */
const activityText = (a: { type: string; description: string; title?: string | null }) =>
  a.type === "login" ? t("reports.progress.activityLogin")
  : a.title && (a.type === "submission" || a.type === "quiz") ? t(`reports.progress.${a.type === "quiz" ? "activityQuiz" : "activitySubmission"}`, { title: a.title })
  : a.description;
const daysLate = (mins: number) => Math.max(1, Math.ceil(mins / 1440));

function gradeTone(v: number | null) {
  if (v === null) return "text-muted-foreground";
  if (v >= 80) return "text-success";
  if (v >= 70) return "text-warning";
  return "text-destructive";
}

/** Hides app chrome when printing so the report prints on its own. */
const PRINT_CSS = `
@media print {
  aside, header, nav, [data-print-hide], .fixed { display: none !important; }
  html, body { background: #fff !important; }
  main { padding: 0 !important; margin: 0 !important; overflow: visible !important; }
  [data-report] { max-width: none !important; }
  [data-report] .rounded-lg, [data-report] .rounded-xl { box-shadow: none !important; }
  [data-report] section, [data-report] tr { break-inside: avoid; }
}
`;

function Stat({ icon: Icon, label, value, tone }: { icon: React.ComponentType<{ className?: string }>; label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg border bg-card p-4 flex flex-wrap items-center gap-3">
      <div className="h-10 w-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0 print:hidden">
        <Icon className="h-5 w-5" />
      </div>
      <div className="min-w-0 break-words">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className={cn("sq-numeral text-[1.75rem]", tone)}>{value}</p>
      </div>
    </div>
  );
}

function WorkTable({ items, kind }: { items: WorkItem[]; kind: "missing" | "late" }) {
  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">{kind === "missing" ? t("reports.progress.noMissing") : t("reports.progress.noLate")}</p>;
  }
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("reports.progress.assignment")}</TableHead>
            <TableHead>{t("reports.progress.course")}</TableHead>
            <TableHead>{t("reports.progress.due")}</TableHead>
            {kind === "late" && <TableHead>{t("reports.progress.late")}</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((w) => (
            <TableRow key={w.assignmentId}>
              <TableCell className="font-medium">{w.title}</TableCell>
              <TableCell>{w.courseTitle ?? "—"}</TableCell>
              <TableCell className="whitespace-nowrap">
                {dt(w.dueDate)}
                {w.extended && <span className="ml-1 text-xs text-muted-foreground">{t("reports.progress.extended")}</span>}
              </TableCell>
              {kind === "late" && (
                <TableCell className="whitespace-nowrap">
                  {t("reports.progress.daysLate", { count: daysLate(w.minutesLate) })}
                  {w.latePenaltyPercent > 0 && <span className="text-warning"> · −{w.latePenaltyPercent}%</span>}
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export default function StudentProgressReport() {
  const params = useParams<{ id: string }>();
  const { user } = useAuth();
  const features = useMyFeatures();
  const id = params.id ?? "me";
  const [report, setReport] = useState<ProgressReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    authedApi<ProgressReport>(`/students/${encodeURIComponent(id)}/progress-report`)
      .then((r) => !cancelled && setReport(r))
      .catch((err) => !cancelled && setError(err.message || t("reports.progress.loadFailed")))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [id]);

  const exportCsv = () => {
    if (!report) return;
    const r = report;
    const h = (k: string) => t(`reports.progress.${k}`);
    const rows: (string | number | null)[][] = [
      [h("csvProgressReport"), r.student.name],
      [h("csvStudentId"), r.student.uniqueStudentId],
      [h("csvSchool"), r.student.schoolName],
      [h("csvGenerated"), r.generatedAt],
      [],
      [h("csvSummary")],
      [h("csvAverage"), r.summary.averageGrade],
      ...(r.closed?.attendance ? [] : [[h("csvAttendance"), r.summary.attendancePercent]]),
      [h("csvMissingAssignments"), r.summary.missingCount],
      [h("csvLateSubmissions"), r.summary.lateCount],
      [h("csvLastLogin"), r.summary.lastLoginAt],
      [],
      ["course", "csvTeacher", "csvGrade", "csvLetter", ...(r.closed?.attendance ? [] : ["csvAttendance"]), "csvSubmitted", "csvPublished", "csvMissing", "csvLate", "csvQuizzes", "csvQuizzesWaiting", "csvCompletion"].map(h),
      ...r.courses.map((c) => [
        c.courseTitle,
        c.teacherName,
        c.gradePercent,
        c.letterGrade,
        ...(r.closed?.attendance ? [] : [c.attendancePercent]),
        c.assignmentsSubmitted,
        c.assignmentsPublished,
        c.missingCount,
        c.lateCount,
        c.quizzesTaken,
        c.quizzesWaiting ?? 0,
        c.completionPercent,
      ]),
      [],
      [h("csvMissingWork"), h("course"), h("csvDue")],
      ...r.missingWork.map((w) => [w.title, w.courseTitle, w.dueDate]),
      [],
      [h("csvLateWork"), h("course"), h("csvDue"), h("csvDaysLate"), h("csvPenalty")],
      ...r.lateWork.map((w) => [w.title, w.courseTitle, w.dueDate, daysLate(w.minutesLate), w.latePenaltyPercent]),
      [],
      [h("csvRecentActivity"), h("csvWhen")],
      ...r.recentActivity.map((a) => [activityText(a), a.at]),
    ];
    const safeName = r.student.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
    downloadCsv(t("reports.progress.csvFilename", { name: safeName, date: formatPattern(new Date(), "yyyy-MM-dd") }), rows);
  };

  const backHref =
    user?.role === "parent"
      ? "/dashboard/parent"
      : user?.role === "admin" || user?.role === "super_admin"
      ? "/dashboard/admin/at-risk"
      : user?.role === "teacher"
      ? (features.reports ? "/dashboard/teacher/at-risk" : "/dashboard/teacher")
      : "/dashboard/student";

  return (
    <RoleLayout>
      <style>{PRINT_CSS}</style>
      <div className="space-y-6 max-w-5xl mx-auto" data-report>
        <div data-print-hide>
          <PageHeader
            icon={FileBarChart}
            backHref={backHref}
            title={report ? t("reports.progress.titleFor", { name: report.student.name }) : t("reports.progress.title")}
            description={report?.scope === "teacher" ? t("reports.progress.descTeacher") : t("reports.progress.descFull")}
            actions={
              report && (
                <>
                  <Button variant="outline" size="sm" onClick={exportCsv}>
                    <Download className="h-4 w-4 mr-1.5" /> CSV
                  </Button>
                  <Button size="sm" onClick={() => window.print()}>
                    <Printer className="h-4 w-4 mr-1.5" /> {t("reports.progress.print")}
                  </Button>
                </>
              )
            }
          />
        </div>

        {loading ? (
          <>
            <LoadingStats />
            <LoadingRows rows={4} />
          </>
        ) : error || !report ? (
          <EmptyState icon={AlertCircle} title={t("reports.progress.unavailable")} description={error ?? t("reports.progress.notFound")} />
        ) : (
          <>
            {/* Print header */}
            <div className="hidden print:block border-b-2 border-black pb-3">
              <p className="text-xs uppercase tracking-wider">{report.student.schoolName ?? "SolomonQuest"}</p>
              <h1 className="text-2xl font-bold">{t("reports.progress.printTitle", { name: report.student.name })}</h1>
              <p className="text-xs">
                {report.student.uniqueStudentId ? t("reports.progress.studentIdPrefix", { id: report.student.uniqueStudentId }) : ""}
                {t("reports.progress.generated", { date: dt(report.generatedAt, "long") })}
              </p>
            </div>

            {report.summary.flags.length > 0 && (
              <div className="rounded-lg border border-warning/50 bg-warning/10 p-3 flex gap-2 items-start" role="note">
                <AlertTriangle className="h-4 w-4 text-warning mt-0.5 shrink-0" />
                <div className="text-sm">
                  <p className="font-semibold">{t("reports.progress.needsAttention")}</p>
                  <ul className="list-disc pl-4 text-xs text-muted-foreground">
                    {report.summary.flags.map((f) => (
                      <li key={f.rule}>{riskFlagLabel(f)}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <Stat icon={GraduationCap} label={t("reports.progress.averageGrade")} value={pct(report.summary.averageGrade)} tone={gradeTone(report.summary.averageGrade)} />
              {!report.closed?.attendance && <Stat icon={CalendarCheck} label={t("reports.progress.attendance")} value={pct(report.summary.attendancePercent)} />}
              <Stat icon={AlertCircle} label={t("reports.progress.missingWork")} value={String(report.summary.missingCount)} tone={report.summary.missingCount ? "text-destructive" : undefined} />
              <Stat icon={Clock} label={t("reports.progress.lateSubmissions")} value={String(report.summary.lateCount)} tone={report.summary.lateCount ? "text-warning" : undefined} />
            </div>

            <section className="min-w-0">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">{t("reports.progress.courses")}</CardTitle>
                </CardHeader>
                <CardContent>
                  {report.courses.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("reports.progress.notEnrolled")}</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>{t("reports.progress.course")}</TableHead>
                            <TableHead className="text-right">{t("reports.progress.grade")}</TableHead>
                            {!report.closed?.attendance && <TableHead className="text-right">{t("reports.progress.attendance")}</TableHead>}
                            <TableHead className="text-right">{t("reports.progress.submitted")}</TableHead>
                            <TableHead className="text-right">{t("reports.progress.missing")}</TableHead>
                            <TableHead className="text-right">{t("reports.progress.late")}</TableHead>
                            {/* Course completion % (modules/lessons) slots in here once available. */}
                            {report.courses.some((c) => c.completionPercent !== null) && (
                              <TableHead className="text-right">{t("reports.progress.completion")}</TableHead>
                            )}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {report.courses.map((c) => (
                            <TableRow key={c.courseId}>
                              <TableCell>
                                <p className="font-medium">{c.courseTitle}</p>
                                {c.teacherName && <p className="text-xs text-muted-foreground">{c.teacherName}</p>}
                              </TableCell>
                              <TableCell className={cn("text-right font-semibold whitespace-nowrap", gradeTone(c.gradePercent))}>
                                {pct(c.gradePercent)} {c.letterGrade && <span className="text-xs">({c.letterGrade})</span>}
                                <QuizzesWaiting count={c.quizzesWaiting} className="flex justify-end whitespace-normal" />
                              </TableCell>
                              {!report.closed?.attendance && <TableCell className="text-right">{pct(c.attendancePercent)}</TableCell>}
                              <TableCell className="text-right whitespace-nowrap">
                                {c.assignmentsSubmitted}/{c.assignmentsPublished}
                              </TableCell>
                              <TableCell className="text-right">{c.missingCount}</TableCell>
                              <TableCell className="text-right">{c.lateCount}</TableCell>
                              {report.courses.some((x) => x.completionPercent !== null) && (
                                <TableCell className="text-right">{pct(c.completionPercent)}</TableCell>
                              )}
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </CardContent>
              </Card>
            </section>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 [&>section]:min-w-0">
              <section>
                <Card className="h-full">
                  <CardHeader className="pb-2 flex flex-row items-center gap-2 space-y-0">
                    <CardTitle className="text-base">{t("reports.progress.missingWork")}</CardTitle>
                    <Badge variant="outline">{report.missingWork.length}</Badge>
                  </CardHeader>
                  <CardContent>
                    <WorkTable items={report.missingWork} kind="missing" />
                  </CardContent>
                </Card>
              </section>
              <section>
                <Card className="h-full">
                  <CardHeader className="pb-2 flex flex-row items-center gap-2 space-y-0">
                    <CardTitle className="text-base">{t("reports.progress.lateWork")}</CardTitle>
                    <Badge variant="outline">{report.lateWork.length}</Badge>
                  </CardHeader>
                  <CardContent>
                    <WorkTable items={report.lateWork} kind="late" />
                  </CardContent>
                </Card>
              </section>
            </div>

            {!report.closed?.attendance && (
              <section>
                <AttendanceHistory studentId={report.student.id} />
              </section>
            )}

            <section>
              <Card>
                <CardHeader className="pb-2 flex flex-row items-center gap-2 space-y-0">
                  <Activity className="h-4 w-4 text-primary" />
                  <CardTitle className="text-base">{t("reports.progress.recentActivity")}</CardTitle>
                  {!report.closed?.attendance && (
                    <span className="ml-auto text-xs text-muted-foreground">
                      {t("reports.progress.attendanceSummary", {
                        present: report.summary.attendance.present,
                        late: report.summary.attendance.late,
                        absent: report.summary.attendance.absent,
                      })}
                    </span>
                  )}
                </CardHeader>
                <CardContent>
                  {report.recentActivity.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("reports.progress.noActivity")}</p>
                  ) : (
                    <ul className="divide-y">
                      {report.recentActivity.map((a, i) => (
                        <li key={i} className="py-2 flex items-center justify-between gap-3 text-sm">
                          <span>{activityText(a)}</span>
                          <span className="text-xs text-muted-foreground whitespace-nowrap" title={dt(a.at, "full")}>
                            {formatDistance(a.at, { addSuffix: true })}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {report.summary.lastLoginAt && (
                    <p className="text-xs text-muted-foreground mt-3">{t("reports.progress.lastSignedIn", { date: dt(report.summary.lastLoginAt, "dateTime") })}</p>
                  )}
                </CardContent>
              </Card>
            </section>
          </>
        )}
      </div>
    </RoleLayout>
  );
}
