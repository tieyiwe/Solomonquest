import { useMyFeatures } from "@/lib/roleFeatures";
import { useAuth } from "@/contexts/AuthContext";
import { SafeImage } from "@/components/common/SafeImage";
import { supabase } from "@/lib/supabase";
import { StudentLayout } from "@/components/layout/StudentLayout";
import { useQuery } from "@tanstack/react-query";
import { useGetMySchool } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  GraduationCap,
  BookOpen,
  Printer,
  AlertCircle,
  CheckCircle2,
  Clock,
  TrendingUp,
  ArrowLeft,
  ShieldCheck,
} from "lucide-react";
import { Link } from "wouter";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { QuizzesWaiting } from "@/components/quiz/QuizzesWaiting";
import { t } from "@/i18n";
import { formatDateLong, formatNumber } from "@/i18n/format";
import { TranscriptSharePanel } from "@/components/transcript/TranscriptSharePanel";

// ── Types ─────────────────────────────────────────────────────────────────────

interface TranscriptAssignment {
  id: string;
  title: string;
  grade: number | null;
  pointsPossible: number | null;
  submittedAt: string | null;
  status: string;
}

interface TranscriptCourse {
  id: string;
  title: string;
  code: string | null;
  term: string | null;
  teacherName: string | null;
  assignments: TranscriptAssignment[];
  courseAverage: number | null;
  academicPercent?: number | null;
  attendancePercent?: number | null;
  attendanceWeightPercent?: number;
  letterGrade?: string | null;
  /** Quizzes a teacher still has to mark: not in the average yet. */
  quizzesWaiting?: number;
  /** Permanently deleted course: the grade kept when it was deleted (read-only). */
  archived?: boolean;
  programName?: string | null;
  /** A grade from before the school used SolomonQuest (imported or added by an admin). */
  priorRecord?: boolean;
  sourceInstitution?: string | null;
  note?: string | null;
  credits?: number | null;
  completed?: boolean;
  /** GPA points the API counted for this course (prior records: from the percent, else the letter). */
  gpaPoints?: number | null;
}

interface TranscriptData {
  studentName: string;
  studentId: string;
  courses: TranscriptCourse[];
  overallPercent?: number | null;
  gpa?: number | null;
  creditsEarned?: number;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function percentToGpa(pct: number): number {
  if (pct >= 90) return 4.0;
  if (pct >= 80) return 3.0;
  if (pct >= 70) return 2.0;
  if (pct >= 60) return 1.0;
  return 0.0;
}

function gradeColor(pct: number | null) {
  if (pct == null) return "text-muted-foreground";
  if (pct >= 90) return "text-success";
  if (pct >= 80) return "text-primary";
  if (pct >= 70) return "text-warning";
  if (pct >= 60) return "text-warning";
  return "text-destructive";
}

function letterGrade(pct: number | null): string {
  if (pct == null) return "—";
  if (pct >= 90) return "A";
  if (pct >= 80) return "B";
  if (pct >= 70) return "C";
  if (pct >= 60) return "D";
  return "F";
}

function gpaColor(gpa: number) {
  if (gpa >= 3.5) return "text-success";
  if (gpa >= 2.5) return "text-primary";
  if (gpa >= 1.5) return "text-warning";
  return "text-destructive";
}

async function fetchTranscript(studentId: string): Promise<TranscriptData> {
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch(`/api/transcript/${studentId}`, {
    headers: { Authorization: `Bearer ${session?.access_token ?? ""}` },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? t("student.transcript.loadFailedStatus", { status: String(res.status) }));
  }
  return res.json();
}

/** A counted label with the number in bold ("<b>3</b> courses"); keys use {{n}} for the number. */
function boldCount(key: string, count: number) {
  const [before, after] = t(key, { count, n: "\u0000" }).split("\u0000");
  return (
    <>
      {before}
      <span className="font-medium text-foreground">{formatNumber(count)}</span>
      {after}
    </>
  );
}

// ── Course Card ───────────────────────────────────────────────────────────────

/** Colour for a letter-only prior record, from its base letter. */
function letterColor(letter: string | null | undefined) {
  const pct = { A: 95, B: 85, C: 75, D: 65, F: 0 }[(letter ?? "").charAt(0) as "A"] ?? null;
  return gradeColor(pct);
}

function CourseTranscriptCard({ course }: { course: TranscriptCourse }) {
  // Only the API's figure: a course with none (its graded work was unpublished)
  // showed a grade worked out here that the GPA above it didn't count.
  const average = course.courseAverage;
  const gpa = course.gpaPoints !== undefined ? course.gpaPoints : average != null ? percentToGpa(average) : null;
  // A prior record keeps the letter it was given (B+ stays B+).
  const letter = course.priorRecord && course.letterGrade ? course.letterGrade : letterGrade(average);
  const letterOnly = average == null && !!course.priorRecord && !!course.letterGrade;
  const gradedCount = course.assignments.filter((a) => a.grade != null).length;

  return (
    <Card className="print:shadow-none print:border">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <CardTitle className="text-base leading-tight flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-primary shrink-0" />
              {course.title}
            </CardTitle>
            <CardDescription className="mt-0.5">
              {[
                course.code,
                course.term,
                course.teacherName ? t("student.transcript.instructor", { name: course.teacherName }) : null,
                course.archived
                  ? course.programName
                    ? t("student.transcript.archivedProgram", { program: course.programName })
                    : t("student.transcript.archived")
                  : null,
                course.priorRecord
                  ? course.sourceInstitution
                    ? t("onboard.transcript.priorFrom", { school: course.sourceInstitution })
                    : t("onboard.transcript.prior")
                  : null,
                course.priorRecord && course.credits != null
                  ? t("onboard.transcript.credits", { count: course.credits })
                  : null,
              ]
                .filter(Boolean)
                .join(" • ")}
            </CardDescription>
            {course.priorRecord && course.note && (
              <p className="mt-1 text-xs text-muted-foreground italic">{course.note}</p>
            )}
            {course.priorRecord && course.completed === false && (
              <Badge variant="outline" className="mt-1.5 text-xs text-muted-foreground">{t("onboard.transcript.notCompleted")}</Badge>
            )}
          </div>

          <div className="text-right shrink-0">
            {letterOnly ? (
              <>
                <div className={cn("text-2xl font-bold", letterColor(course.letterGrade))}>{course.letterGrade}</div>
                {gpa != null && (
                  <div className="text-xs text-muted-foreground">{t("student.transcript.gpa", { gpa: formatNumber(gpa, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}</div>
                )}
              </>
            ) : average != null ? (
              <>
                <div className={cn("text-2xl font-bold", gradeColor(average))}>
                  {letter}
                </div>
                <div className={cn("text-sm font-semibold", gradeColor(average))}>
                  {average}%
                </div>
                {gpa != null && (
                  <div className="text-xs text-muted-foreground">{t("student.transcript.gpa", { gpa: formatNumber(gpa, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}</div>
                )}
              </>
            ) : (
              <div className="text-sm text-muted-foreground italic">{t("student.transcript.inProgress")}</div>
            )}
            <QuizzesWaiting count={course.quizzesWaiting} className="mt-1 max-w-36 text-left" />
          </div>
        </div>
      </CardHeader>

      {course.assignments.length > 0 && (
        <CardContent className="pt-0">
          <Separator className="mb-3" />
          <div className="space-y-1.5">
            {course.assignments.map((assignment) => {
              const pct =
                assignment.grade != null && assignment.pointsPossible
                  ? Math.round((assignment.grade / assignment.pointsPossible) * 100)
                  : null;
              const graded = assignment.grade != null;

              return (
                <div
                  key={assignment.id}
                  className="flex items-center justify-between gap-3 py-1 text-sm"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {graded ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" />
                    ) : (
                      <Clock className="h-3.5 w-3.5 text-muted-foreground/60 shrink-0" />
                    )}
                    <span className="truncate text-foreground/80">{assignment.title}</span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {graded ? (
                      <>
                        <span className="text-muted-foreground text-xs">
                          {assignment.grade}/{assignment.pointsPossible ?? "?"}
                        </span>
                        <span className={cn("text-xs font-semibold w-10 text-right", gradeColor(pct))}>
                          {pct != null ? `${pct}%` : "—"}
                        </span>
                      </>
                    ) : (
                      <Badge variant="outline" className="text-xs text-muted-foreground">
                        {assignment.status === "submitted" ? t("student.course.pending") : t("student.transcript.notSubmitted")}
                      </Badge>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-2 pt-2 border-t flex items-center justify-between text-xs text-muted-foreground flex-wrap gap-1">
            <span>
              {t("student.transcript.gradedOf", { graded: gradedCount, count: course.assignments.length })}
            </span>
            {!!course.attendanceWeightPercent && course.attendancePercent != null && (
              <span>
                {t("student.transcript.attendance", { pct: course.attendancePercent, weight: course.attendanceWeightPercent })}
              </span>
            )}
            {average != null && (
              <span className={cn("font-semibold", gradeColor(average))}>
                {t("student.transcript.courseAverage", { pct: average })}
              </span>
            )}
          </div>
        </CardContent>
      )}
    </Card>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

interface StudentTranscriptProps {
  /** When provided (admin/teacher viewing a specific student), overrides the current user. */
  studentId?: string;
  /** Set by the admin wrapper page — renders without StudentLayout's own chrome/back-link. */
  bare?: boolean;
}

export function TranscriptDocument({ studentId: studentIdProp, bare }: StudentTranscriptProps) {
  const features = useMyFeatures();
  const { user } = useAuth();
  const studentId = studentIdProp ?? user?.id;
  const { data: school } = useGetMySchool({ query: { enabled: !!user?.schoolId } });

  const {
    data: transcript,
    isLoading,
    isError,
    error,
  } = useQuery<TranscriptData, Error>({
    queryKey: ["transcript", studentId],
    queryFn: () => fetchTranscript(studentId!),
    enabled: !!studentId,
    retry: 1,
  });

  // The API (lib/gradingEngine.ts's computeCourseGrade, blending
  // assignments/quizzes/attendance) already returns the authoritative
  // overall percent and GPA — only fall back to a client recompute if an
  // older API response somehow doesn't include them.
  const gpaData = (() => {
    if (!transcript) return null;
    if (transcript.gpa != null) {
      // Letter-only prior records count in the GPA but have no percent.
      return { overallPct: transcript.overallPercent ?? null, gpa: transcript.gpa };
    }
    const averages = transcript.courses
      .map((c) => c.courseAverage)
      .filter((v): v is number => v != null);
    if (averages.length === 0) return null;
    const overallPct = averages.reduce((s, v) => s + v, 0) / averages.length;
    const gpa = averages.map(percentToGpa).reduce((s, v) => s + v, 0) / averages.length;
    return { overallPct: Math.round(overallPct), gpa: Math.round(gpa * 100) / 100 };
  })();

  const handlePrint = () => {
    window.print();
  };

  const body = (
    <div className="space-y-6 sq-wrap-buttons print:space-y-4 max-w-4xl mx-auto print:max-w-none">
      {/* Header — hidden when printing */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 print:hidden">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <GraduationCap className="h-6 w-6 text-primary" />
            {studentIdProp ? t("student.transcript.studentTitle") : t("student.transcript.myTitle")}
          </h1>
          <p className="text-muted-foreground mt-1">
            {school?.name ? `${school.name} — ` : ""}
            {t("student.transcript.subtitle")}
          </p>
        </div>
        <Button variant="outline" onClick={handlePrint} className="gap-2 self-start sm:self-auto">
          <Printer className="h-4 w-4" />
          {t("student.transcript.print")}
        </Button>
      </div>

      {/* Official letterhead — shown on screen too, styled like a real document header */}
      <div className="rounded-xl border-2 border-primary/15 bg-gradient-to-b from-primary/5 to-transparent px-6 py-5 print:border-b-2 print:border-black print:rounded-none print:bg-white print:px-0 print:pb-4">
        <div className="flex items-center gap-4">
          <SafeImage
            src={school?.logoUrl || undefined}
            alt={school?.name ?? t("student.transcript.schoolLogo")}
            width={56}
            height={56}
            className="h-14 w-14 rounded-lg object-cover border shrink-0 print:h-12 print:w-12"
            fallback={
              <div className="h-14 w-14 rounded-lg bg-primary/10 flex items-center justify-center shrink-0 print:h-12 print:w-12">
                <GraduationCap className="h-7 w-7 text-primary" />
              </div>
            }
          />
          <div className="min-w-0">
            <p className="text-lg font-bold tracking-tight leading-tight truncate">
              {school?.name ?? "SolomonQuest School"}
            </p>
            <p className="text-sm font-semibold text-primary uppercase tracking-wide">
              {t("student.transcript.official")}
            </p>
          </div>
        </div>
        {transcript && (
          <div className="mt-4 pt-4 border-t grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
            <div>
              <p className="text-xs text-muted-foreground uppercase tracking-wide">{t("common.roles.student")}</p>
              <p className="font-semibold">{transcript.studentName}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground uppercase tracking-wide">{t("student.transcript.issued")}</p>
              <p className="font-semibold">
                {formatDateLong(new Date())}
              </p>
            </div>
            <div className="flex items-start gap-1.5 col-span-2 sm:col-span-1">
              <ShieldCheck className="h-3.5 w-3.5 text-primary mt-0.5 shrink-0" />
              <div>
                <p className="text-xs text-muted-foreground uppercase tracking-wide">{t("student.transcript.verification")}</p>
                <p className="text-xs text-muted-foreground">{t("student.transcript.verifyAt")}</p>
              </div>
            </div>
          </div>
        )}
      </div>

      {isLoading ? (
          <div className="space-y-4">
            <Skeleton className="h-28 w-full rounded-xl" />
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-48 w-full rounded-xl" />
            ))}
          </div>
        ) : isError && !transcript ? (
          <Card className="border-destructive/30">
            <CardContent className="text-center py-12">
              <AlertCircle className="h-10 w-10 mx-auto text-destructive/60 mb-3" />
              <p role="alert" className="font-semibold text-destructive">{t("student.transcript.loadFailed")}</p>
              <p className="text-sm text-muted-foreground mt-1">
                {error?.message || t("student.transcript.unexpected")}
              </p>
            </CardContent>
          </Card>
        ) : transcript ? (
          <>
            {/* GPA Summary Card */}
            <Card className={cn("border-2", gpaData ? "border-primary/20" : "border-dashed")}>
              <CardContent className="py-5">
                <div className="flex flex-wrap items-center gap-6 justify-between">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <TrendingUp className="h-4 w-4 text-primary" />
                      <span className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                        {t("student.transcript.cumulativeGpa")}
                      </span>
                    </div>
                    {gpaData ? (
                      <>
                        <div className={cn("text-4xl font-bold", gpaColor(gpaData.gpa))}>
                          {formatNumber(gpaData.gpa, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </div>
                        {gpaData.overallPct != null && (
                          <div className="text-sm text-muted-foreground mt-0.5">
                            {t("student.transcript.overall", { pct: gpaData.overallPct })}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="text-lg text-muted-foreground">{t("student.transcript.noGrades")}</div>
                    )}
                  </div>

                  <div className="sm:text-right space-y-1 text-sm text-muted-foreground">
                    <div>
                      {boldCount("student.transcript.coursesLabel", transcript.courses.length)}
                    </div>
                    {!!transcript.creditsEarned && (
                      <div data-testid="credits-earned">
                        {boldCount("onboard.transcript.creditsEarned", transcript.creditsEarned)}
                      </div>
                    )}
                    <div>
                      {boldCount("student.transcript.totalAssignments", transcript.courses.reduce((s, c) => s + c.assignments.length, 0))}
                    </div>
                    <div>
                      {boldCount(
                        "student.transcript.gradedCount",
                        transcript.courses.reduce((s, c) => s + c.assignments.filter((a) => a.grade != null).length, 0)
                      )}
                    </div>
                  </div>

                  {/* GPA scale legend */}
                  <div className="hidden sm:block text-xs text-muted-foreground space-y-0.5 border-l pl-6">
                    <div className="font-semibold mb-1">{t("student.transcript.gpaScale")}</div>
                    {[
                      { label: "A (90%+)", gpa: "4.0", color: "text-success" },
                      { label: "B (80%+)", gpa: "3.0", color: "text-primary" },
                      { label: "C (70%+)", gpa: "2.0", color: "text-warning" },
                      { label: "D (60%+)", gpa: "1.0", color: "text-warning" },
                      { label: t("student.transcript.fBelow"), gpa: "0.0", color: "text-destructive" },
                    ].map((row) => (
                      <div key={row.gpa} className="flex gap-3 justify-between font-mono">
                        <span>{row.label}</span>
                        <span className={cn("font-medium", row.color)}>{row.gpa}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Per-course cards */}
            {transcript.courses.length === 0 ? (
              <Card className="border-dashed">
                <CardContent className="text-center py-12">
                  <BookOpen className="h-10 w-10 mx-auto text-muted-foreground/50 mb-3" />
                  <p className="font-medium">{t("student.transcript.empty")}</p>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-4">
                {transcript.courses.map((course) => (
                  <CourseTranscriptCard key={course.id} course={course} />
                ))}
              </div>
            )}
          </>
        ) : null}

      {/* Share codes for a university/employer — only on the student's own
          page, after the grades (on a phone the form used to push the
          transcript itself a full screen down). */}
      {!studentIdProp && !bare && features.grades_share && <TranscriptSharePanel />}
    </div>
  );

  if (bare) return body;

  return (
    <StudentLayout>
      <div className="hidden md:block px-6 pt-4 pb-0 print:hidden">
        <Link href="/dashboard/student" className="flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors">
            <ArrowLeft className="h-4 w-4" />
            {t("student.backToDashboard")}
          </Link>
      </div>
      {body}
    </StudentLayout>
  );
}

export default function StudentTranscript() {
  return <TranscriptDocument />;
}
