import { boxNumber } from "@/lib/numberBox";
import { useMyFeatures } from "@/lib/roleFeatures";
import { useEffect, useState, useCallback } from "react";
import { Link } from "wouter";
import { t } from "@/i18n";
import { formatDistance } from "@/i18n/format";
import { riskFlagLabel } from "./riskFlags";
import { AlertTriangle, Settings2, Loader2, FileBarChart, ShieldCheck, Download } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { RoleLayout } from "@/components/layout/RoleLayout";
import PageHeader from "@/components/layout/PageHeader";
import { EmptyState, LoadingRows } from "@/components/common/States";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { authedApi } from "@/lib/authedApi";
import { downloadCsv } from "@/lib/csv";
import { cn } from "@/lib/utils";
import { useLatest } from "@/lib/latest";

type RiskRule = "grade" | "attendance" | "absences" | "missing_late" | "inactive";

interface Thresholds {
  minGradePercent: number;
  minAttendancePercent: number;
  maxMissingOrLate: number;
  inactiveDays: number;
  maxConsecutiveAbsences?: number;
  lateGraceMinutes?: number;
  stored?: boolean;
}

interface AtRiskStudent {
  studentId: string;
  name: string;
  email: string | null;
  avatarUrl: string | null;
  flags: { rule: RiskRule; label: string }[];
  averageGrade: number | null;
  attendancePercent: number | null;
  recentMissingCount: number;
  recentLateCount: number;
  lastLoginAt: string | null;
  courses: { courseId: string; courseTitle: string; gradePercent: number | null }[];
}

interface AtRiskResponse {
  thresholds: Thresholds;
  recentWindowDays: number;
  totalStudents: number;
  courses: { id: string; title: string }[];
  students: AtRiskStudent[];
  /** Attendance is switched off for the reader's role: no figures, and not a reason. */
  closed?: { attendance: boolean };
}

// Translation keys, translated at render.
const RULE_LABEL: Record<RiskRule, string> = {
  grade: "reports.atRisk.ruleGrade",
  attendance: "reports.atRisk.ruleAttendance",
  absences: "attendance.risk.ruleAbsences",
  missing_late: "reports.atRisk.ruleMissingLate",
  inactive: "reports.atRisk.ruleInactive",
};

const RULE_STYLE: Record<RiskRule, string> = {
  grade: "border-destructive/40 text-destructive bg-destructive/5",
  attendance: "border-warning/50 text-warning bg-warning/10",
  absences: "border-destructive/40 text-destructive bg-destructive/5",
  missing_late: "border-primary/30 text-primary bg-primary/5",
  inactive: "border-border text-muted-foreground bg-muted/40",
};

function ThresholdsDialog({
  open,
  onOpenChange,
  initial,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  initial: Thresholds;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    minGradePercent: String(initial.minGradePercent),
    minAttendancePercent: String(initial.minAttendancePercent),
    maxMissingOrLate: String(initial.maxMissingOrLate),
    inactiveDays: String(initial.inactiveDays),
    maxConsecutiveAbsences: String(initial.maxConsecutiveAbsences ?? 3),
    lateGraceMinutes: String(initial.lateGraceMinutes ?? 10),
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setForm({
        minGradePercent: String(initial.minGradePercent),
        minAttendancePercent: String(initial.minAttendancePercent),
        maxMissingOrLate: String(initial.maxMissingOrLate),
        inactiveDays: String(initial.inactiveDays),
        maxConsecutiveAbsences: String(initial.maxConsecutiveAbsences ?? 3),
        lateGraceMinutes: String(initial.lateGraceMinutes ?? 10),
      });
    }
  }, [open, initial]);

  const save = async () => {
    setSaving(true);
    try {
      await authedApi("/at-risk/settings", {
        method: "PUT",
        body: JSON.stringify({
          minGradePercent: boxNumber(form.minGradePercent),
          minAttendancePercent: boxNumber(form.minAttendancePercent),
          maxMissingOrLate: boxNumber(form.maxMissingOrLate),
          inactiveDays: boxNumber(form.inactiveDays),
          maxConsecutiveAbsences: boxNumber(form.maxConsecutiveAbsences),
          lateGraceMinutes: boxNumber(form.lateGraceMinutes),
        }),
      });
      toast.success(t("reports.atRisk.thresholdsSaved"));
      onOpenChange(false);
      onSaved();
    } catch (err: any) {
      toast.error(err.message || t("reports.atRisk.thresholdsFailed"));
    } finally {
      setSaving(false);
    }
  };

  const field = (key: keyof typeof form, label: string, hint: string, props: { min: number; max: number; step?: string }) => (
    <div className="space-y-1.5">
      <Label htmlFor={`th-${key}`}>{label}</Label>
      <Input
        id={`th-${key}`}
        type="number"
        {...props}
        value={form[key]}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
      />
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("reports.atRisk.thresholdsTitle")}</DialogTitle>
          <DialogDescription>{t("reports.atRisk.thresholdsDesc")}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {field("minGradePercent", t("reports.atRisk.minGrade"), t("reports.atRisk.default", { value: 70 }), { min: 0, max: 100 })}
          {field("minAttendancePercent", t("reports.atRisk.minAttendance"), t("reports.atRisk.default", { value: 80 }), { min: 0, max: 100 })}
          {field("maxMissingOrLate", t("reports.atRisk.maxMissing"), t("reports.atRisk.missingHint"), { min: 1, max: 100, step: "1" })}
          {field("inactiveDays", t("reports.atRisk.inactiveDays"), t("reports.atRisk.default", { value: 14 }), { min: 1, max: 365, step: "1" })}
          {field("maxConsecutiveAbsences", t("attendance.risk.maxAbsences"), t("reports.atRisk.default", { value: 3 }), { min: 1, max: 60, step: "1" })}
          {field("lateGraceMinutes", t("attendance.risk.graceMinutes"), t("attendance.risk.graceHint"), { min: 0, max: 240, step: "1" })}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function AtRiskStudents() {
  const { user } = useAuth();
  const { grades } = useMyFeatures();
  const isAdmin = user?.role === "admin" || user?.role === "super_admin";
  const [data, setData] = useState<AtRiskResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [courseId, setCourseId] = useState("");
  const [ruleFilter, setRuleFilter] = useState<RiskRule | "">("");
  const [editOpen, setEditOpen] = useState(false);

  const latest = useLatest();
  const load = useCallback(async () => {
    const stillWanted = latest();
    setLoading(true);
    setError(null);
    try {
      const answer = await authedApi<AtRiskResponse>(`/at-risk${courseId ? `?courseId=${encodeURIComponent(courseId)}` : ""}`);
      if (stillWanted()) setData(answer);
    } catch (err: any) {
      if (stillWanted()) setError(err.message || t("reports.atRisk.loadFailed"));
    } finally {
      if (stillWanted()) setLoading(false);
    }
  }, [courseId, latest]);

  useEffect(() => {
    load();
  }, [load]);

  const noAttendance = data?.closed?.attendance === true;
  const students = (data?.students ?? []).filter((s) => !ruleFilter || s.flags.some((f) => f.rule === ruleFilter));
  const countByRule = (rule: RiskRule) => (data?.students ?? []).filter((s) => s.flags.some((f) => f.rule === rule)).length;

  const exportCsv = () => {
    // Teachers whose school hides students' e-mail addresses: no empty column.
    const withEmail = students.some((s) => s.email);
    downloadCsv(t("reports.atRisk.csvFilename"), [
      ["csvStudent", ...(withEmail ? ["csvEmail"] : []), "csvFlags", "csvAverage", ...(noAttendance ? [] : ["csvAttendance"]), "csvMissing", "csvLate", "csvLastLogin"].map((k) => t(`reports.atRisk.${k}`)),
      ...students.map((s) => [
        s.name,
        ...(withEmail ? [s.email] : []),
        s.flags.map((f) => riskFlagLabel(f)).join("; "),
        s.averageGrade,
        ...(noAttendance ? [] : [s.attendancePercent]),
        s.recentMissingCount,
        s.recentLateCount,
        s.lastLoginAt,
      ]),
    ]);
  };

  const thr = data?.thresholds;

  return (
    <RoleLayout>
      <div className="space-y-6 max-w-6xl mx-auto">
        <PageHeader
          icon={AlertTriangle}
          title={t("reports.atRisk.title")}
          description={isAdmin ? t("reports.atRisk.descAdmin") : t("reports.atRisk.descTeacher")}
          actions={
            <>
              <Button variant="outline" size="sm" onClick={exportCsv} disabled={!students.length}>
                <Download className="h-4 w-4 mr-1.5" /> CSV
              </Button>
              {isAdmin && thr && (
                <Button size="sm" onClick={() => setEditOpen(true)}>
                  <Settings2 className="h-4 w-4 mr-1.5" /> {t("reports.atRisk.thresholds")}
                </Button>
              )}
            </>
          }
        />

        {thr && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">{t("reports.atRisk.rules")}</CardTitle>
              <CardDescription className="text-xs">
                {t("reports.atRisk.clickToFilter")} {thr.stored ? t("reports.atRisk.customThresholds") : t("reports.atRisk.defaultThresholds")}
              </CardDescription>
            </CardHeader>
            <CardContent className={cn("grid grid-cols-2 gap-2", noAttendance ? "lg:grid-cols-3" : "lg:grid-cols-5")}>
              {(
                [
                  ["grade", t("reports.atRisk.ruleGradeText", { value: thr.minGradePercent })],
                  ["attendance", t("reports.atRisk.ruleAttendanceText", { value: thr.minAttendancePercent })],
                  ["absences", t("attendance.risk.ruleAbsencesText", { count: thr.maxConsecutiveAbsences ?? 3 })],
                  ["missing_late", t("reports.atRisk.ruleMissingText", { count: thr.maxMissingOrLate, days: data?.recentWindowDays ?? 14 })],
                  ["inactive", t("reports.atRisk.ruleInactiveText", { days: thr.inactiveDays })],
                ] as [RiskRule, string][]
              ).filter(([rule]) => !noAttendance || (rule !== "attendance" && rule !== "absences")).map(([rule, text]) => (
                <button
                  key={rule}
                  type="button"
                  onClick={() => setRuleFilter((r) => (r === rule ? "" : rule))}
                  aria-pressed={ruleFilter === rule}
                  className={cn(
                    "rounded-lg border p-3 text-left transition-colors",
                    ruleFilter === rule ? "border-primary ring-1 ring-primary" : "hover:border-primary/40"
                  )}
                >
                  <p className="sq-numeral text-[2rem]">{countByRule(rule)}</p>
                  <p className="text-xs font-medium">{t(RULE_LABEL[rule])}</p>
                  <p className="text-[11px] text-muted-foreground">{text}</p>
                </button>
              ))}
            </CardContent>
          </Card>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          {data && data.courses.length > 1 && (
            <Select value={courseId || "__all__"} onValueChange={(v) => setCourseId(v === "__all__" ? "" : v)}>
              <SelectTrigger className="w-full sm:w-72" aria-label={t("reports.atRisk.filterByCourse")}>
                <SelectValue placeholder={t("reports.atRisk.allCourses")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">{t("reports.atRisk.allCourses")}</SelectItem>
                {data.courses.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {data && (
            <p className="text-sm text-muted-foreground sm:ml-auto">
              {t("reports.atRisk.flagged", { flagged: data.students.length, count: data.totalStudents })}
            </p>
          )}
        </div>

        {loading ? (
          <LoadingRows rows={5} />
        ) : error ? (
          <EmptyState icon={AlertTriangle} title={t("reports.atRisk.loadErrorTitle")} description={error} action={<Button onClick={load}>{t("common.retry")}</Button>} />
        ) : students.length === 0 ? (
          <EmptyState
            icon={ShieldCheck}
            title={ruleFilter ? t("reports.atRisk.noRuleMatch") : t("reports.atRisk.noneFlagged")}
            description={t("reports.atRisk.allAbove")}
          />
        ) : (
          <ul className="space-y-3" data-testid="at-risk-list">
            {students.map((s) => (
              <li key={s.studentId}>
                <Card>
                  <CardContent className="p-4 flex flex-col gap-3 md:flex-row md:items-center">
                    <div className="flex items-center gap-3 min-w-0 md:w-64">
                      <Avatar className="h-9 w-9 border shrink-0">
                        <AvatarImage src={s.avatarUrl || ""} />
                        <AvatarFallback>{s.name.slice(0, 1).toUpperCase()}</AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <p className="font-medium truncate">{s.name}</p>
                        <p className="text-xs text-muted-foreground truncate">
                          {s.courses.map((c) => c.courseTitle).join(", ") || "—"}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5 flex-1">
                      {s.flags.map((f) => (
                        <Badge key={f.rule} variant="outline" className={cn("text-xs font-normal whitespace-normal", RULE_STYLE[f.rule])}>
                          {riskFlagLabel(f)}
                        </Badge>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 md:justify-end">
                      <dl className="flex gap-3 text-center text-xs">
                        <div>
                          <dt className="text-muted-foreground">{t("reports.atRisk.grade")}</dt>
                          <dd className="font-semibold">{s.averageGrade != null ? `${s.averageGrade}%` : "—"}</dd>
                        </div>
                        {!noAttendance && <div>
                          <dt className="text-muted-foreground">{t("reports.atRisk.attendShort")}</dt>
                          <dd className="font-semibold">{s.attendancePercent != null ? `${s.attendancePercent}%` : "—"}</dd>
                        </div>}
                        <div>
                          <dt className="text-muted-foreground">{t("reports.atRisk.login")}</dt>
                          <dd className="font-semibold whitespace-nowrap">
                            {s.lastLoginAt ? formatDistance(s.lastLoginAt, { addSuffix: false }) : t("reports.atRisk.loginOld")}
                          </dd>
                        </div>
                      </dl>
                      {grades && <Button asChild size="sm" variant="outline">
                        <Link href={`/reports/students/${s.studentId}`}>
                          <FileBarChart className="h-4 w-4 mr-1.5" /> {t("reports.atRisk.report")}
                        </Link>
                      </Button>}
                    </div>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </div>

      {isAdmin && thr && <ThresholdsDialog open={editOpen} onOpenChange={setEditOpen} initial={thr} onSaved={load} />}
    </RoleLayout>
  );
}
