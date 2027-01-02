import { LoadFailed } from "@/components/common/States";
import { InviteCoursesPicker, invitedTo, useTeacherInvites, useTeacherInvitesChanged } from "@/components/admin/InviteCourses";
import { PrerequisiteFields, prerequisiteProblem, readPrerequisite, savedChoice, type PrerequisiteValue } from "@/components/admin/PrerequisiteFields";
import { okJson } from "@/lib/okJson";
import { useState, useEffect } from "react";
import { installmentProblem, paymentCodeMessage } from "@/lib/paymentErrors";
import { Link } from "wouter";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StudentDetailDialog } from "@/components/StudentDetailDialog";
import { MessagePersonButton } from "@/components/chat/MessagePerson";
import { useBulkSelection } from "@/components/bulk/useBulkSelection";
import { BulkHeaderCheckbox, BulkRowCheckbox } from "@/components/bulk/BulkActionBar";
import { CoursesBulkActions } from "@/components/bulk/CoursesBulkActions";
import {
  useListCourses,
  useCreateCourse,
  useUpdateCourse,
  useDeleteCourse,
  useListUsers,
  useListPrograms,
  getListCoursesQueryKey,
} from "@workspace/api-client-react";
import { supabase } from "@/lib/supabase";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SelectGroup,
  SelectLabel,
} from "@/components/ui/select";
import {
  ArrowLeft,
  BookOpen,
  Plus,
  Search,
  Pencil,
  Trash2,
  Loader2,
  Users,
  GraduationCap,
  UserPlus,
  Radio,
  History,
  Layers,
} from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import type { Course } from "@workspace/api-client-react";
import { generateSemesterOptions, KEPT_SEMESTER_VALUE, NO_SEMESTER_VALUE, SCHOOL_TERM_PREFIX } from "@/lib/semesters";
import { LoadingRows } from "@/components/common/States";
import { Rich } from "@/components/accounting/Rich";
import { DeleteCourseRecordsDialog, type CourseImpact, type CourseRecordsInfo } from "@/components/admin/DeleteCourseRecordsDialog";
import { InstallmentChoice, installmentFields, MAX_INSTALLMENTS, type InstallmentMode } from "@/components/accounting/InstallmentChoice";
import { money } from "@/components/accounting/shared";
import { t } from "@/i18n";
import { formatDate, formatDateTime } from "@/i18n/format";
import { useAuth } from "@/contexts/AuthContext";
import { BackLink } from "@/components/layout/BackLink";

interface CourseFormData {
  title: string;
  code: string;
  term: string;
  termStartDate: string;
  termEndDate: string;
  termId: string;
  description: string;
  teacherId: string;
  programId: string;
  isPublished: boolean;
  isLive: boolean;
  classDate: string;
  classStartTime: string;
  classEndTime: string;
  attendanceWeightPercent: string;
  prerequisite: PrerequisiteValue;
}

const defaultForm: CourseFormData = {
  title: "",
  code: "",
  term: "",
  termStartDate: "",
  termEndDate: "",
  termId: "",
  description: "",
  teacherId: "",
  programId: "",
  isPublished: false,
  isLive: false,
  classDate: "",
  classStartTime: "",
  classEndTime: "",
  attendanceWeightPercent: "0",
  prerequisite: readPrerequisite(null, true),
};

interface ScheduleTerm {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  status: string;
}

/** The school's terms, read each time the form opens (one may just have been added); null while they load, `failed` when they can't be read. */
function useScheduleTerms(open: boolean) {
  const [terms, setTerms] = useState<ScheduleTerm[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open) return;
    setFailed(false);
    apiFetch("/api/terms")
      .then(okJson)
      .then((data) => setTerms((data ?? []).map((tm: any) => ({ id: tm.id, name: tm.name, startDate: String(tm.startDate ?? "").slice(0, 10), endDate: String(tm.endDate ?? "").slice(0, 10), status: tm.status }))))
      .catch(() => setFailed(true));
  }, [open, attempt]);
  return { terms, failed, retry: () => setAttempt((n) => n + 1) };
}

/** A class time saved by an older version was a whole date and time ("2027-02-03T11:00"). */
const timeOnly = (v?: string | null) => {
  const m = /(?:^|T|\s)(\d{1,2}):(\d{2})/.exec(v ?? "");
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : "";
};

async function apiFetch(path: string, options: RequestInit = {}) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session?.access_token}`,
      ...(options.headers ?? {}),
    },
  });
}

interface TuitionPlan {
  id: string;
  amountCents: number;
  currency?: string | null;
  allowFullPayment: boolean;
  allowInstallments: boolean;
  installmentCount: number;
  installmentMode?: InstallmentMode;
  balanceDueDate?: string | null;
}

/**
 * A stand-alone course's own price. A course inside a program has none: its
 * students are charged the program's tuition once (school > program >
 * course), so for those this only explains where the price is set, and
 * mentions an old price saved on the course that is not charged.
 */
function TuitionTab({ courseId, programId, programName }: { courseId: string; programId?: string | null; programName?: string | null }) {
  const [amount, setAmount] = useState("");
  const [allowFull, setAllowFull] = useState(true);
  const [allowInstallments, setAllowInstallments] = useState(false);
  const [installmentCount, setInstallmentCount] = useState("2");
  const [installmentMode, setInstallmentMode] = useState<InstallmentMode>("fixed");
  const [dueDate, setDueDate] = useState("");
  const [existingPlan, setExistingPlan] = useState<TuitionPlan | null>(null);
  const [existingPlanId, setExistingPlanId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const flexible = allowInstallments && installmentMode === "flexible";

  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setLoading(true);
    setFailed(false);
    apiFetch(`/api/tuition-plans?courseId=${courseId}`)
      .then(okJson)
      .then((plans: TuitionPlan[]) => {
        const plan = plans?.[0];
        if (plan) {
          setExistingPlan(plan);
          setExistingPlanId(plan.id);
          setAmount((plan.amountCents / 100).toFixed(2));
          setAllowFull(plan.allowFullPayment);
          setAllowInstallments(plan.allowInstallments);
          setInstallmentCount(String(Math.max(2, plan.installmentCount)));
          setInstallmentMode(plan.installmentMode === "flexible" ? "flexible" : "fixed");
          setDueDate(plan.balanceDueDate ?? "");
        }
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [courseId, attempt]);

  const handleSave = async () => {
    if (!amount.trim() || parseFloat(amount) < 0) {
      toast.error(t("admin.courses.validTuition"));
      return;
    }
    if (!allowFull && !allowInstallments) {
      toast.error(t("admin.courses.enableOption"));
      return;
    }
    if (!flexible && allowInstallments && parseInt(installmentCount, 10) > MAX_INSTALLMENTS) {
      toast.error(t("accounting.fees.badInstallmentCount", { max: MAX_INSTALLMENTS }));
      return;
    }
    const small = installmentProblem(Math.round(parseFloat(amount) * 100), { flexible, allowInstallments, count: installmentCount });
    if (small) {
      toast.error(small);
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch("/api/tuition-plans", {
        method: "POST",
        body: JSON.stringify({
          courseId,
          amountCents: Math.round(parseFloat(amount) * 100),
          allowFullPayment: allowFull || flexible,
          allowInstallments,
          ...installmentFields(allowInstallments, installmentMode, installmentCount, dueDate),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(paymentCodeMessage(err.code) ?? (err.error || t("admin.courses.tuitionFailed")));
      }
      const data = await res.json();
      setExistingPlanId(data.id);
      toast.success(t("admin.courses.tuitionSaved"));
    } catch (err: any) {
      toast.error(err.message || t("admin.courses.tuitionFailed"));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <LoadingRows rows={3} />;
  if (failed) return <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />;

  if (programId) {
    return (
      <div className="space-y-2 rounded-lg border p-3 text-sm" data-testid="course-tuition-from-program">
        <p>{programName ? t("admin.courses.tuitionFromProgram", { program: programName }) : t("admin.courses.tuitionFromProgramUnnamed")}</p>
        {existingPlan && existingPlan.amountCents > 0 && (
          <p className="text-xs text-muted-foreground" data-testid="course-own-price-unused">
            {t("admin.courses.ownPriceUnused", { amount: money(existingPlan.amountCents, existingPlan.currency) })}
          </p>
        )}
        <Button size="sm" variant="outline" asChild>
          <Link href="/dashboard/admin/programs">{t("admin.courses.setProgramPrice")}</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        {t("admin.courses.tuitionNote")}
      </p>
      <div className="space-y-1.5">
        <Label htmlFor="admincourses-tuition-amount-usd">{t("admin.courses.tuitionAmount")}</Label>
        <Input id="admincourses-tuition-amount-usd" type="number" min="0" step="0.01" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </div>
      <div className="flex items-center justify-between rounded-lg border p-3">
        <div>
          <p className="text-sm font-medium">{t("admin.courses.allowFull")}</p>
          <p className="text-xs text-muted-foreground">{t("admin.courses.allowFullHint")}</p>
        </div>
        <Switch checked={allowFull || flexible} disabled={flexible} onCheckedChange={setAllowFull} aria-label={t("admin.courses.allowFull")} />
      </div>
      <div className="flex items-center justify-between rounded-lg border p-3">
        <div>
          <p className="text-sm font-medium">{t("admin.courses.allowInstallments")}</p>
          <p className="text-xs text-muted-foreground">{t("admin.courses.allowInstallmentsHint")}</p>
        </div>
        <Switch checked={allowInstallments} onCheckedChange={setAllowInstallments} aria-label={t("admin.courses.allowInstallments")} />
      </div>
      {allowInstallments && (
        <InstallmentChoice
          idPrefix="admincourses-installments"
          mode={installmentMode}
          onModeChange={setInstallmentMode}
          count={installmentCount}
          onCountChange={setInstallmentCount}
          dueDate={dueDate}
          onDueDateChange={setDueDate}
          amountCents={Number.isFinite(parseFloat(amount)) ? Math.round(parseFloat(amount) * 100) : null}
        />
      )}
      <Button onClick={handleSave} disabled={saving} size="sm">
        {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        {existingPlanId ? t("admin.courses.updateTuition") : t("admin.courses.saveTuition")}
      </Button>
    </div>
  );
}

interface RosterStudent {
  id: string;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
}

interface CourseAuditLogEntry {
  id: string;
  action: "created" | "teacher_assigned" | "teacher_unassigned";
  performedByName: string | null;
  previousTeacherName: string | null;
  newTeacherName: string | null;
  createdAt: string;
}

function describeAuditEntry(entry: CourseAuditLogEntry): string {
  const actor = entry.performedByName ?? t("admin.courses.someone");
  if (entry.action === "created") {
    return entry.newTeacherName
      ? t("admin.courses.auditCreatedAssigned", { actor, teacher: entry.newTeacherName })
      : t("admin.courses.auditCreated", { actor });
  }
  if (entry.action === "teacher_assigned") {
    return entry.previousTeacherName
      ? t("admin.courses.auditReassigned", { actor, from: entry.previousTeacherName, to: entry.newTeacherName })
      : t("admin.courses.auditAssigned", { actor, teacher: entry.newTeacherName });
  }
  return t("admin.courses.auditRemoved", { actor, teacher: entry.previousTeacherName ?? t("admin.courses.theTeacher") });
}

function CourseHistoryDialog({ course }: { course: Course }) {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<CourseAuditLogEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    apiFetch(`/api/courses/${course.id}/audit-log`)
      .then(okJson)
      .then((data) => { setEntries(data); setFailed(false); })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [open, course.id, attempt]);

  const createdAt = (course as any).createdAt as string | null | undefined;
  const createdByName = (course as any).createdByName as string | null | undefined;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="h-8 w-8 p-0" title={t("admin.courses.courseHistory")} aria-label={t("admin.courses.courseHistory")}>
          <History className="h-3.5 w-3.5" />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("admin.courses.historyTitle", { title: course.title })}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          {createdAt && (
            <p className="text-sm text-muted-foreground">
              <Rich
                text={t("admin.courses.builtBy", { name: createdByName ?? t("admin.courses.unknown"), date: formatDateTime(createdAt) })}
                tags={{ b: (s) => <span className="font-medium text-foreground">{s}</span> }}
              />
            </p>
          )}
          <div className="border rounded-lg divide-y max-h-80 overflow-y-auto">
            {loading ? (
              <div className="p-4 space-y-2">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-3/4" />
              </div>
            ) : failed ? (
              <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />
            ) : !entries || entries.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">{t("admin.courses.noLog")}</p>
            ) : (
              entries.map((entry) => (
                <div key={entry.id} className="p-3 text-sm">
                  <p>{describeAuditEntry(entry)}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {formatDateTime(entry.createdAt)}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CourseRosterTab({ courseId }: { courseId: string }) {
  const [students, setStudents] = useState<RosterStudent[]>([]);
  const [loading, setLoading] = useState(true);
  const [viewStudentId, setViewStudentId] = useState<string | null>(null);

  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setLoading(true);
    setFailed(false);
    apiFetch(`/api/courses/${courseId}/students`)
      .then(okJson)
      .then((data) => setStudents(Array.isArray(data) ? data : []))
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [courseId, attempt]);

  if (loading) return <LoadingRows rows={3} />;
  if (failed) return <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />;

  return (
    <div>
      {students.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("admin.courses.noRoster")}</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {students.map((s) => (
            <li key={s.id} className="flex items-center gap-2 pr-2">
              <button
                className="min-w-0 flex-1 flex items-center gap-2.5 px-3 py-2 text-left hover:bg-muted/50"
                onClick={() => setViewStudentId(s.id)}
              >
                <div className="h-7 w-7 rounded-full bg-primary/10 text-primary text-xs font-semibold flex items-center justify-center shrink-0">
                  {`${s.firstName?.[0] ?? ""}${s.lastName?.[0] ?? ""}`.toUpperCase() || "S"}
                </div>
                <span className="text-sm font-medium text-foreground">
                  {s.firstName} {s.lastName}
                </span>
              </button>
              <MessagePersonButton
                labelFromSm
                target={{ id: s.id, name: `${s.firstName ?? ""} ${s.lastName ?? ""}`.trim() || null, role: "student" }}
              />
            </li>
          ))}
        </ul>
      )}
      <StudentDetailDialog
        studentId={viewStudentId}
        open={!!viewStudentId}
        onOpenChange={(v) => { if (!v) setViewStudentId(null); }}
      />
    </div>
  );
}

async function updateLiveSettings(
  courseId: string,
  payload: { is_live: boolean; class_date?: string | null; class_start_time?: string | null; class_end_time?: string | null }
) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const res = await fetch(`/api/courses/${courseId}/live-settings`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session?.access_token}`,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || err.message || t("admin.courses.liveFailed"));
  }
  return res.json();
}

/**
 * How people pay to enroll in a new stand-alone course (from the school's
 * public page, no application review): free, one price, or an enrollment fee
 * that secures the seat with the rest of the tuition paid later in fixed
 * installments or flexibly. Saved after the course is created, as the
 * course's tuition plan (POST /tuition-plans) and its enrollment fee (the
 * course's registration fee, PUT /tuition/registration-fee).
 */
type EnrollPricingMode = "free" | "price" | "fee";
interface EnrollPricingDraft {
  mode: EnrollPricingMode;
  price: string;
  fee: string;
  rest: string;
  installmentMode: InstallmentMode;
  count: string;
  payBy: string;
}
const defaultPricing: EnrollPricingDraft = { mode: "free", price: "", fee: "", rest: "", installmentMode: "fixed", count: "3", payBy: "" };
const toCentsOrNull = (v: string): number | null => {
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
};

/** The problem with a draft (translated), or null when it can be saved. */
function pricingProblem(d: EnrollPricingDraft, currency = "usd"): string | null {
  if (d.mode === "price" && !((toCentsOrNull(d.price) ?? 0) > 0)) return t("admin.courses.enrollPricing.needPrice");
  if (d.mode === "price") return installmentProblem(toCentsOrNull(d.price), { flexible: false, allowInstallments: false, count: 1, currency });
  if (d.mode === "fee") {
    if (!((toCentsOrNull(d.fee) ?? 0) > 0)) return t("admin.courses.enrollPricing.needFee");
    // A card payment can't be less than 0.50 (Stripe); the API refuses it too.
    if ((toCentsOrNull(d.fee) ?? 0) < 50) return t("accounting.fees.feeMinimum");
    if (toCentsOrNull(d.rest || "0") === null) return t("admin.courses.enrollPricing.needRest");
    if (d.installmentMode === "fixed" && (toCentsOrNull(d.rest || "0") ?? 0) > 0) {
      const n = parseInt(d.count, 10);
      if (!Number.isInteger(n) || n < 2 || n > MAX_INSTALLMENTS) return t("accounting.fees.badInstallmentCount", { max: MAX_INSTALLMENTS });
    }
    const small = installmentProblem(toCentsOrNull(d.rest || "0"), { flexible: d.installmentMode === "flexible", allowInstallments: true, count: d.count, currency });
    if (small) return small;
  }
  return null;
}

async function saveEnrollPricing(courseId: string, d: EnrollPricingDraft, currency: string): Promise<void> {
  const call = async (path: string, method: string, body: unknown) => {
    const res = await apiFetch(path, { method, body: JSON.stringify(body) });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(paymentCodeMessage(err.code, currency) ?? (err.error || t("admin.courses.tuitionFailed")));
    }
  };
  if (d.mode === "price") {
    await call("/api/tuition-plans", "POST", { courseId, amountCents: toCentsOrNull(d.price), currency, allowFullPayment: true, allowInstallments: false });
  } else if (d.mode === "fee") {
    const rest = toCentsOrNull(d.rest || "0") ?? 0;
    if (rest > 0) {
      const flexible = d.installmentMode === "flexible";
      await call("/api/tuition-plans", "POST", {
        courseId,
        amountCents: rest,
        currency,
        allowFullPayment: flexible,
        allowInstallments: true,
        ...installmentFields(true, d.installmentMode, d.count, d.payBy),
      });
    }
  }
  // Free and one price: no enrollment fee (not even the school's default registration fee).
  await call("/api/tuition/registration-fee", "PUT", { scope: "course", id: courseId, amountCents: d.mode === "fee" ? toCentsOrNull(d.fee) : 0, currency });
}

function EnrollPricingChooser({ value, onChange, currency }: { value: EnrollPricingDraft; onChange: (v: EnrollPricingDraft) => void; currency: string }) {
  const set = (patch: Partial<EnrollPricingDraft>) => onChange({ ...value, ...patch });
  const options: { k: EnrollPricingMode; title: string; body: string }[] = [
    { k: "free", title: t("admin.courses.enrollPricing.free"), body: t("admin.courses.enrollPricing.freeBody") },
    { k: "price", title: t("admin.courses.enrollPricing.price"), body: t("admin.courses.enrollPricing.priceBody") },
    { k: "fee", title: t("admin.courses.enrollPricing.fee"), body: t("admin.courses.enrollPricing.feeBody") },
  ];
  return (
    <fieldset className="space-y-2 pt-1" data-testid="enroll-pricing">
      <legend className="text-sm font-medium mb-1.5">{t("admin.courses.enrollPricing.question")}</legend>
      <div role="radiogroup" aria-label={t("admin.courses.enrollPricing.question")} className="grid gap-2">
        {options.map((o) => (
          <button
            key={o.k}
            type="button"
            role="radio"
            aria-checked={value.mode === o.k}
            data-testid={`enroll-pricing-${o.k}`}
            onClick={() => set({ mode: o.k })}
            className={`rounded-lg border p-3 text-left transition-colors ${value.mode === o.k ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-input hover:bg-muted/50"}`}
          >
            <span className="block text-sm font-medium">{o.title}</span>
            <span className="block text-xs text-muted-foreground mt-0.5">{o.body}</span>
          </button>
        ))}
      </div>
      {value.mode === "price" && (
        <div className="space-y-1.5">
          <Label htmlFor="enroll-pricing-price">{t("admin.courses.enrollPricing.priceLabel", { currency: currency.toUpperCase() })}</Label>
          <Input id="enroll-pricing-price" type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" value={value.price} onChange={(e) => set({ price: e.target.value })} />
        </div>
      )}
      {value.mode === "fee" && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="enroll-pricing-fee">{t("admin.courses.enrollPricing.feeLabel", { currency: currency.toUpperCase() })}</Label>
              <Input id="enroll-pricing-fee" type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" value={value.fee} onChange={(e) => set({ fee: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="enroll-pricing-rest">{t("admin.courses.enrollPricing.restLabel", { currency: currency.toUpperCase() })}</Label>
              <Input id="enroll-pricing-rest" type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" value={value.rest} onChange={(e) => set({ rest: e.target.value })} />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t("admin.courses.enrollPricing.feeOnce")}</p>
          {(toCentsOrNull(value.rest || "0") ?? 0) > 0 && (
            <InstallmentChoice
              idPrefix="enroll-pricing-installments"
              mode={value.installmentMode}
              onModeChange={(m) => set({ installmentMode: m })}
              count={value.count}
              onCountChange={(c) => set({ count: c })}
              dueDate={value.payBy}
              onDueDateChange={(d) => set({ payBy: d })}
              amountCents={toCentsOrNull(value.rest || "0")}
              currency={currency}
            />
          )}
        </div>
      )}
    </fieldset>
  );
}

function CourseFormDialog({
  mode,
  course,
  open,
  onOpenChange,
}: {
  mode: "create" | "edit";
  course?: Course;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const createCourse = useCreateCourse();
  const updateCourse = useUpdateCourse();
  const { data: teachers, isError: teachersFailed } = useListUsers({ role: "teacher" });
  const { data: programs, isError: programsFailed } = useListPrograms();
  const { terms: scheduleTerms, failed: termsFailed, retry: retryTerms } = useScheduleTerms(open);

  const semesterOptions = generateSemesterOptions(new Date().getFullYear());

  const [form, setForm] = useState<CourseFormData>(() =>
    course
      ? {
          title: course.title || "",
          code: course.code || "",
          term: course.term || "",
          termStartDate: (course as any).termStartDate || "",
          termEndDate: (course as any).termEndDate || "",
          termId: (course as any).termId || "",
          description: course.description || "",
          teacherId: course.teacherId || "",
          programId: (course as any).programId || "",
          isPublished: course.isPublished || false,
          isLive: (course as any).isLive || false,
          classDate: String((course as any).classDate || "").slice(0, 10),
          classStartTime: timeOnly((course as any).classStartTime),
          classEndTime: timeOnly((course as any).classEndTime),
          attendanceWeightPercent: String((course as any).attendanceWeightPercent ?? 0),
          prerequisite: readPrerequisite(course.prerequisiteCourseId, course.prerequisiteApproval),
        }
      : defaultForm
  );
  const { data: allCourses, isError: coursesFailed, refetch: refetchCourses } = useListCourses();
  // Teachers invited but not here yet: chosen like any other, they get the course when they accept.
  const { data: invites, isError: invitesFailed, refetch: refetchInvites } = useTeacherInvites(open);
  const invitesChanged = useTeacherInvitesChanged();
  const invitedNow = form.teacherId ? undefined : invitedTo(invites, course?.id);
  const [invitedChoice, setInvitedChoice] = useState<string | null>(null);
  const invitedId = invitedChoice ?? invitedNow?.id ?? "";
  /** After the course is saved. Says so when it failed: the course itself is safe. */
  const saveInvited = async (courseId: string) => {
    if (invitedChoice === null || invitedId === (invitedTo(invites, course?.id)?.id ?? "")) return;
    const res = await apiFetch(`/api/courses/${courseId}/invited-teacher`, { method: "PUT", body: JSON.stringify({ invitationId: invitedId || null }) }).catch(() => null);
    if (!res?.ok) toast.warning(t("admin.inviteCourses.notSavedOnCourse"), { description: (await res?.json().catch(() => null))?.error });
    void invitesChanged();
  };
  const [isSaving, setIsSaving] = useState(false);
  // How people pay to enroll in a new stand-alone course (admins set prices).
  const { user } = useAuth();
  const canPrice = user?.role === "admin" || user?.role === "super_admin";
  const [pricing, setPricing] = useState<EnrollPricingDraft>(defaultPricing);
  // null until the school's currency is known: a price is never saved in a guessed one.
  const [currency, setCurrency] = useState<string | null>(null);
  const [currencyFailed, setCurrencyFailed] = useState(false);
  const [currencyTry, setCurrencyTry] = useState(0);
  useEffect(() => {
    if (!open || mode !== "create" || !canPrice) return;
    setCurrencyFailed(false);
    apiFetch("/api/tuition/pricing")
      .then(okJson)
      .then((d) => setCurrency(String(d?.currency || "usd")))
      .catch(() => setCurrencyFailed(true));
  }, [open, mode, canPrice, currencyTry]);
  // School > program > course: every new course is either part of a program
  // (tuition comes from the program) or a standalone course (its own tuition).
  // The admin picks one explicitly; nothing is preselected on create.
  const [kind, setKind] = useState<"" | "program" | "standalone">(() =>
    course ? ((course as any).programId ? "program" : "standalone") : ""
  );

  // One list for the term: the school's own terms (Terms & Scheduling), then
  // the standard semesters. What is chosen is read from the form itself, so the
  // two never disagree. A course from before, with words typed by hand or a
  // semester of past years, keeps them until something else is chosen.
  const savedTerm = { term: course?.term || "", termStartDate: ((course as any)?.termStartDate || "") as string, termEndDate: ((course as any)?.termEndDate || "") as string };
  const isStandard = (name: string) => semesterOptions.some((o) => o.value === name);
  const semesterChoice = form.termId
    ? SCHOOL_TERM_PREFIX + form.termId
    : isStandard(form.term)
      ? form.term
      : form.term || form.termStartDate || form.termEndDate ? KEPT_SEMESTER_VALUE : "";
  const hasKept = !isStandard(savedTerm.term) && !!(savedTerm.term || savedTerm.termStartDate || savedTerm.termEndDate) &&
    !(form.termId && form.termId === (course as any)?.termId);
  const schoolTerm = scheduleTerms?.find((tm) => tm.id === form.termId);
  const termSpan = (start: string, end: string) => [start, end].filter(Boolean).map((d) => formatDate(d)).join(" – ");
  // Put in a term before the two were one list: its records can say something else.
  const saysOther = !!schoolTerm && !!form.term && (form.term !== schoolTerm.name || form.termStartDate !== schoolTerm.startDate || form.termEndDate !== schoolTerm.endDate);

  const set = (key: keyof CourseFormData, value: string | boolean) =>
    setForm((f) => ({ ...f, [key]: value }));

  // Another course has this code already: said at the box, which is brought into view.
  const [codeProblem, setCodeProblem] = useState<string | null>(null);
  const codeRefused = (err: any): boolean => {
    if (err?.data?.code !== "course_code_taken") return false;
    setCodeProblem(String(err.data.error));
    document.getElementById("admincourses-course-code")?.focus();
    return true;
  };

  const takeTerm = (tm: ScheduleTerm) => setForm((f) => ({ ...f, termId: tm.id, term: tm.name, termStartDate: tm.startDate, termEndDate: tm.endDate }));

  const handleSemesterChoice = (value: string) => {
    if (value.startsWith(SCHOOL_TERM_PREFIX)) {
      const tm = scheduleTerms?.find((x) => x.id === value.slice(SCHOOL_TERM_PREFIX.length));
      if (tm) takeTerm(tm);
      return;
    }
    if (value === KEPT_SEMESTER_VALUE) {
      setForm((f) => ({ ...f, termId: "", ...savedTerm }));
      return;
    }
    const option = semesterOptions.find((o) => o.value === value);
    setForm((f) => ({ ...f, termId: "", term: option?.label ?? "", termStartDate: option?.startDate ?? "", termEndDate: option?.endDate ?? "" }));
  };

  const handleSubmit = async () => {
    if (!kind) {
      toast.error(t("admin.courses.kindRequired"));
      return;
    }
    if (kind === "program" && !form.programId) {
      toast.error(t("admin.courses.programRequired"));
      return;
    }
    if (!form.title.trim()) {
      toast.error(t("admin.courses.titleRequired"));
      return;
    }

    const attendanceWeightPercent = form.attendanceWeightPercent === "" ? 0 : Number(form.attendanceWeightPercent);
    if (!Number.isFinite(attendanceWeightPercent) || attendanceWeightPercent < 0 || attendanceWeightPercent > 100) {
      toast.error(t("admin.courses.attendanceWeightInvalid"));
      return;
    }

    if (form.termStartDate && form.termEndDate && form.termEndDate < form.termStartDate) {
      toast.error(t("admin.courses.endBeforeStart"));
      return;
    }
    if (form.isLive && form.classStartTime && form.classEndTime && form.classEndTime <= form.classStartTime) {
      toast.error(t("admin.courses.classEndsBeforeStart"));
      return;
    }

    const needed = kind === "standalone" ? prerequisiteProblem(form.prerequisite) : null;
    if (needed) {
      toast.error(needed);
      return;
    }

    // What was taken off an existing course is sent as null: a field left out
    // changes nothing, so the old teacher, term or code used to stay.
    const none = mode === "edit" ? (null as unknown as undefined) : undefined;
    // In a term, with nothing said about it on the course yet: the term says it.
    const when = schoolTerm && !form.term
      ? { term: schoolTerm.name, termStartDate: schoolTerm.startDate, termEndDate: schoolTerm.endDate }
      : form;
    const corePayload = {
      title: form.title.trim(),
      code: form.code || none,
      term: when.term || none,
      termStartDate: when.termStartDate || none,
      termEndDate: when.termEndDate || none,
      termId: form.termId || none,
      description: form.description || none,
      teacherId: form.teacherId || none,
      // Standalone on edit clears the program (null); on create it's just omitted.
      programId: kind === "program" ? form.programId : mode === "edit" ? (null as unknown as string) : undefined,
      isPublished: form.isPublished,
      isLive: form.isLive,
      classDate: form.isLive && form.classDate ? form.classDate : undefined,
      classStartTime: form.isLive && form.classStartTime ? form.classStartTime : undefined,
      classEndTime: form.isLive && form.classEndTime ? form.classEndTime : undefined,
      attendanceWeightPercent,
      prerequisiteCourseId: kind === "standalone" && form.prerequisite.on ? form.prerequisite.id : null,
      prerequisiteApproval: form.prerequisite.approval,
    };

    const pricingFor = mode === "create" && kind === "standalone" && canPrice;
    if (pricingFor) {
      const problem = currency ? pricingProblem(pricing, currency) : pricing.mode === "free" ? null : t("common.loadFailed");
      if (problem) {
        toast.error(problem);
        return;
      }
    }

    if (mode === "create") {
      // A course people pay for goes public only once its price is saved:
      // created as a draft, priced, then published (else it would be free to join).
      const publishAfterPricing = pricingFor && pricing.mode !== "free" && form.isPublished;
      createCourse.mutate(
        { data: publishAfterPricing ? { ...corePayload, isPublished: false } : corePayload },
        {
          onSuccess: async (created) => {
            if (created?.id) await saveInvited(String(created.id));
            if (pricingFor && created?.id) {
              let priced = false;
              try {
                await saveEnrollPricing(String(created.id), pricing, currency ?? "usd");
                priced = true;
              } catch (err) {
                toast.warning(t(publishAfterPricing ? "admin.courses.enrollPricing.saveFailedDraft" : "admin.courses.enrollPricing.saveFailed"), { description: (err as Error).message });
              }
              if (priced && publishAfterPricing) {
                const res = await apiFetch(`/api/courses/${created.id}`, { method: "PATCH", body: JSON.stringify({ isPublished: true }) }).catch(() => null);
                if (!res?.ok) toast.warning(t("admin.courses.enrollPricing.publishFailed"));
              }
            }
            toast.success(t("admin.courses.created"));
            queryClient.invalidateQueries({ queryKey: getListCoursesQueryKey() });
            onOpenChange(false);
            setForm(defaultForm);
            setKind("");
            setPricing(defaultPricing);
          },
          onError: (err: any) => { if (!codeRefused(err)) toast.error(err.message || t("admin.courses.createFailed")); },
        }
      );
    } else if (course) {
      setIsSaving(true);
      try {
        await new Promise<void>((resolve, reject) => {
          updateCourse.mutate(
            { id: course.id, data: corePayload },
            {
              onSuccess: () => resolve(),
              onError: (err: any) => reject(err),
            }
          );
        });
        await updateLiveSettings(course.id, {
          is_live: form.isLive,
          // Switched off, the times stay for the next time it is switched on.
          ...(form.isLive ? { class_date: form.classDate || null, class_start_time: form.classStartTime || null, class_end_time: form.classEndTime || null } : {}),
        });
        await saveInvited(course.id);
        toast.success(t("admin.courses.updated"));
        queryClient.invalidateQueries({ queryKey: getListCoursesQueryKey() });
        onOpenChange(false);
      } catch (err: any) {
        if (!codeRefused(err)) toast.error(err.message || t("admin.courses.updateFailed"));
      } finally {
        setIsSaving(false);
      }
    }
  };

  const isPending = createCourse.isPending || updateCourse.isPending || isSaving;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{mode === "create" ? t("admin.courses.createTitle") : t("admin.courses.editTitle")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <fieldset className="space-y-2" data-testid="course-kind">
            <legend className="text-sm font-medium mb-1.5">{t("admin.courses.kindQuestion")}</legend>
            <div role="radiogroup" aria-label={t("admin.courses.kindQuestion")} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(["program", "standalone"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={kind === k}
                  data-testid={`course-kind-${k}`}
                  onClick={() => {
                    setKind(k);
                    if (k === "standalone") set("programId", "");
                  }}
                  className={`rounded-lg border p-3 text-left transition-colors ${
                    kind === k ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-input hover:bg-muted/50"
                  }`}
                >
                  <span className="block text-sm font-medium">{t(`admin.courses.kind.${k}.title`)}</span>
                  <span className="block text-xs text-muted-foreground mt-0.5">{t(`admin.courses.kind.${k}.body`)}</span>
                </button>
              ))}
            </div>
            {kind === "program" && (
              <div className="space-y-1.5 pt-1">
                <Label htmlFor="admincourses-program">{t("admin.courses.program")}</Label>
                {programs?.length === 0 ? (
                  <p className="text-sm text-muted-foreground" data-testid="course-kind-no-programs">
                    {t("admin.courses.noProgramsYet")}{" "}
                    <Link href="/dashboard/admin/programs" className="text-primary underline">{t("admin.courses.createProgramFirst")}</Link>
                  </p>
                ) : (
                  <Select value={form.programId} onValueChange={(v) => set("programId", v)}>
                    <SelectTrigger id="admincourses-program" data-testid="course-program-select">
                      <SelectValue placeholder={t("admin.courses.chooseProgram")} />
                    </SelectTrigger>
                    <SelectContent>
                      {savedChoice(form.programId, programs ?? (programsFailed ? [] : null))}
                      {(programs ?? []).map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                <p className="text-xs text-muted-foreground">{t("admin.courses.programHint")}</p>
                <p className="text-xs text-muted-foreground" data-testid="course-prerequisite-in-program">{t("admin.prerequisite.inProgram")}</p>
              </div>
            )}
            {kind === "standalone" && (
              <p className="text-xs text-muted-foreground pt-1" data-testid="course-kind-standalone-hint">
                {t("admin.courses.standaloneHint")}
              </p>
            )}
            {kind === "standalone" && mode === "create" && (canPrice ? (
              currency || !currencyFailed ? (
                <EnrollPricingChooser value={pricing} onChange={setPricing} currency={currency ?? ""} />
              ) : (
                <LoadFailed onRetry={() => setCurrencyTry((n) => n + 1)} />
              )
            ) : (
              <p className="text-xs text-muted-foreground" data-testid="enroll-pricing-admin-only">{t("admin.courses.enrollPricing.adminOnly")}</p>
            ))}
          </fieldset>
          {kind === "standalone" && (
            <PrerequisiteFields
              kind="course"
              value={form.prerequisite}
              onChange={(prerequisite) => setForm((f) => ({ ...f, prerequisite }))}
              options={allCourses?.filter((c) => c.id !== course?.id).map((c) => ({ id: c.id, label: c.code ? `${c.title} (${c.code})` : c.title }))}
              onRetry={coursesFailed ? () => void refetchCourses() : undefined}
            />
          )}
          <div className="space-y-1.5">
            <Label htmlFor="admincourses-course-title">{t("admin.courses.courseTitle")}</Label>
            <Input id="admincourses-course-title"
              placeholder={t("admin.courses.titlePlaceholder")}
              value={form.title}
              onChange={(e) => set("title", e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="admincourses-description">{t("admin.courses.description")}</Label>
            <Textarea id="admincourses-description"
              placeholder={t("admin.courses.descriptionPlaceholder")}
              rows={3}
              value={form.description}
              onChange={(e) => set("description", e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="admincourses-course-code">{t("admin.courses.courseCode")}</Label>
            <Input id="admincourses-course-code"
              placeholder="MATH101"
              value={form.code}
              aria-invalid={!!codeProblem}
              aria-describedby={codeProblem ? "admincourses-course-code-problem" : undefined}
              onChange={(e) => { set("code", e.target.value); setCodeProblem(null); }}
            />
            {codeProblem && <p id="admincourses-course-code-problem" role="alert" className="text-sm text-destructive">{codeProblem}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="admincourses-semester-term">{t("admin.courses.semesterTerm")}</Label>
            <Select value={semesterChoice} onValueChange={handleSemesterChoice}>
              <SelectTrigger id="admincourses-semester-term">
                <SelectValue placeholder={t("admin.courses.selectSemester")} />
              </SelectTrigger>
              <SelectContent>
                {semesterChoice && <SelectItem value={NO_SEMESTER_VALUE}>{t("admin.courses.noSemester")}</SelectItem>}
                <SelectGroup>
                  <SelectLabel>{t("admin.courses.customTerms")}</SelectLabel>
                  {form.termId && savedChoice(SCHOOL_TERM_PREFIX + form.termId, scheduleTerms ? scheduleTerms.map((tm) => ({ id: SCHOOL_TERM_PREFIX + tm.id })) : termsFailed ? [] : null, form.term)}
                  {(scheduleTerms ?? []).filter((tm) => tm.status !== "archived" || tm.id === form.termId).map((tm) => (
                    <SelectItem key={tm.id} value={SCHOOL_TERM_PREFIX + tm.id}>
                      {tm.name}
                    </SelectItem>
                  ))}
                  {hasKept && <SelectItem value={KEPT_SEMESTER_VALUE}>{savedTerm.term || termSpan(savedTerm.termStartDate, savedTerm.termEndDate)}</SelectItem>}
                  {!form.termId && !hasKept && !scheduleTerms?.length && (
                    <p className="py-1.5 pl-8 pr-2 text-sm text-muted-foreground">{t(scheduleTerms ? "admin.courses.noTermsShort" : termsFailed ? "common.loadFailed" : "common.loading")}</p>
                  )}
                </SelectGroup>
                <SelectGroup>
                  <SelectLabel>{t("admin.courses.standardSemesters")}</SelectLabel>
                  {semesterOptions.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{t("admin.courses.termHint", { terms: t("nav.termsScheduling") })}</p>
            {termsFailed && <LoadFailed onRetry={retryTerms} />}
            {!termsFailed && scheduleTerms?.length === 0 && (
              <p className="text-xs text-muted-foreground" data-testid="course-no-terms">
                {t("admin.courses.noTermsYet")}{" "}
                <Link href="/dashboard/admin/terms" className="text-primary underline">{t("admin.courses.addTermFirst")}</Link>
              </p>
            )}
            {schoolTerm && !saysOther && (
              <p className="text-xs font-medium" data-testid="course-term-dates">{termSpan(schoolTerm.startDate, schoolTerm.endDate)}</p>
            )}
            {schoolTerm && saysOther && (
              <div className="text-xs space-y-1" data-testid="course-term-says">
                <p>{t("admin.courses.termSays", { term: [form.term, termSpan(form.termStartDate, form.termEndDate)].filter(Boolean).join(", ") })}</p>
                <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 whitespace-normal text-left" onClick={() => takeTerm(schoolTerm)}>
                  {t("admin.courses.termUse", { term: schoolTerm.name })}
                </Button>
              </div>
            )}
            {semesterChoice && !form.termId && (
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-3 pt-1">
                <div className="space-y-1">
                  <Label htmlFor="admincourses-start-date" className="text-xs text-muted-foreground">{t("admin.courses.startDate")}</Label>
                  <Input id="admincourses-start-date"
                    type="date"
                    value={form.termStartDate}
                    onChange={(e) => set("termStartDate", e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="admincourses-end-date" className="text-xs text-muted-foreground">{t("admin.courses.endDate")}</Label>
                  <Input id="admincourses-end-date"
                    type="date"
                    value={form.termEndDate}
                    onChange={(e) => set("termEndDate", e.target.value)}
                  />
                </div>
              </div>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="admincourses-assign-teacher">{t("admin.courses.assignTeacher")}</Label>
            <Select
              value={invitedId ? `invite:${invitedId}` : form.teacherId}
              onValueChange={(v) => {
                const invited = v.startsWith("invite:");
                setInvitedChoice(invited ? v.slice(7) : "");
                set("teacherId", invited ? "" : v);
              }}
            >
              <SelectTrigger id="admincourses-assign-teacher">
                <SelectValue placeholder={t("admin.courses.selectTeacher")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="">{t("admin.courses.noTeacher")}</SelectItem>
                {savedChoice(form.teacherId, teachers ?? (teachersFailed ? [] : null), form.teacherId === course?.teacherId ? course?.teacherName : null)}
                {(teachers ?? []).map((tc) => (
                  <SelectItem key={tc.id} value={tc.id}>
                    {tc.firstName} {tc.lastName} {tc.email ? `(${tc.email})` : ""}
                  </SelectItem>
                ))}
                {(invites ?? []).map((i) => (
                  <SelectItem key={i.id} value={`invite:${i.id}`}>
                    {t("admin.inviteCourses.invitedOption", { email: i.email })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {invitesFailed && !invites && <LoadFailed onRetry={() => void refetchInvites()} />}
            {invitedId && <p className="text-xs text-muted-foreground" data-testid="course-invited-note">{t("admin.inviteCourses.invitedNote")}</p>}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="admincourses-attendance-weight-in-final-gra">{t("admin.courses.attendanceWeight")}</Label>
            <Input id="admincourses-attendance-weight-in-final-gra"
              type="number"
              min={0}
              max={100}
              placeholder="0"
              value={form.attendanceWeightPercent}
              onChange={(e) => set("attendanceWeightPercent", e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {t("admin.courses.attendanceWeightHint")}
            </p>
          </div>

          {/* Live Class Toggle */}
          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <p className="text-sm font-medium">{t("admin.courses.liveClass")}</p>
              <p className="text-xs text-muted-foreground">
                {t("admin.courses.liveClassHint")}
              </p>
            </div>
            <Switch
              aria-label={t("admin.courses.liveClass")}
              checked={form.isLive}
              onCheckedChange={(v) => set("isLive", v)}
            />
          </div>

          {/* Live Class Date/Time (conditional) */}
          {form.isLive && (
            <div className="space-y-3 rounded-lg border border-primary/30 bg-primary/10 p-3">
              <div className="space-y-1.5">
                <Label htmlFor="admincourses-class-date">{t("admin.courses.classDay")}</Label>
                <Input id="admincourses-class-date" type="date" value={form.classDate} onChange={(e) => set("classDate", e.target.value)} />
              </div>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="admincourses-start-time">{t("admin.courses.startTime")}</Label>
                  <Input id="admincourses-start-time" type="time" value={form.classStartTime} onChange={(e) => set("classStartTime", e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="admincourses-end-time">{t("admin.courses.endTime")}</Label>
                  <Input id="admincourses-end-time" type="time" value={form.classEndTime} onChange={(e) => set("classEndTime", e.target.value)} />
                </div>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <p className="text-sm font-medium">{t("admin.courses.published")}</p>
              <p className="text-xs text-muted-foreground">
                {t("admin.courses.publishedHint")}
              </p>
            </div>
            <Switch
              aria-label={t("admin.courses.published")}
              checked={form.isPublished}
              onCheckedChange={(v) => set("isPublished", v)}
            />
          </div>

          {mode === "edit" && course && (
            <>
              <div className="space-y-2 pt-2 border-t">
                <Label className="text-sm font-semibold">{t("admin.courses.enrolledStudents")}</Label>
                <CourseRosterTab courseId={course.id} />
              </div>
              <div className="space-y-2 pt-2 border-t">
                <Label className="text-sm font-semibold">{t("admin.courses.tuition")}</Label>
                <TuitionTab
                  courseId={course.id}
                  programId={(course as any).programId ?? null}
                  programName={(programs ?? []).find((p) => p.id === (course as any).programId)?.name ?? null}
                />
              </div>
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleSubmit} disabled={isPending}>
            {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {mode === "create" ? t("admin.courses.createCourse") : t("admin.courses.saveChanges")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function InviteTeacherDialog() {
  const [open, setOpen] = useState(false);
  const [courseIds, setCourseIds] = useState<string[]>([]);
  const invitesChanged = useTeacherInvitesChanged();
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);

  const handleInvite = async () => {
    if (!email.trim()) {
      toast.error(t("admin.courses.emailRequired"));
      return;
    }
    if (!courseIds.length) {
      toast.error(t("admin.inviteCourses.need"));
      return;
    }
    setLoading(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const res = await fetch("/api/invitations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({ email: email.trim(), role: "teacher", courseIds }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || err.message || t("admin.courses.inviteFailed"));
      }
      // Saved, but its e-mail didn't leave: it waits in the list as "not sent".
      if ((await res.json().catch(() => null))?.emailed === false) toast.warning(t("admin.users.invitationNotSent"));
      else toast.success(t("admin.courses.invitationSent", { email: email.trim() }));
      setEmail("");
      setCourseIds([]);
      void invitesChanged();
      setOpen(false);
    } catch (err: any) {
      toast.error(err.message || t("admin.courses.inviteFailed"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <UserPlus className="mr-2 h-4 w-4" />
          {t("admin.courses.inviteTeacher")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("admin.courses.inviteTeacher")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <p className="text-sm text-muted-foreground">
            {t("admin.courses.inviteDesc")}
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="admincourses-email-address">{t("admin.courses.emailAddress")}</Label>
            <Input id="admincourses-email-address"
              type="email"
              placeholder="teacher@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleInvite()}
            />
          </div>
          {open && <InviteCoursesPicker value={courseIds} onChange={setCourseIds} />}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={loading}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleInvite} disabled={loading || !email.trim() || !courseIds.length} data-testid="invite-teacher-send">
            {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t("admin.courses.sendInvitation")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function AdminCourses() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [editCourse, setEditCourse] = useState<Course | null>(null);

  const { data: courses, isLoading, isError: listFailed, refetch: refetchList } = useListCourses();
  const { data: programs } = useListPrograms();
  const { data: teacherInvites, isError: invitesFailed, refetch: refetchInvites } = useTeacherInvites();
  const deleteCourse = useDeleteCourse();
  const [recordsInfo, setRecordsInfo] = useState<CourseRecordsInfo | null>(null);

  const programNameById = (programs ?? []).reduce<Record<string, string>>((acc, p) => {
    acc[p.id] = p.name;
    return acc;
  }, {});

  const filtered = (courses ?? []).filter((c) =>
    `${c.title} ${c.code} ${c.teacherName}`.toLowerCase().includes(search.toLowerCase())
  );
  const selection = useBulkSelection(filtered.map((c) => c.id));

  const handleDelete = (id: string, title: string) => {
    deleteCourse.mutate(
      { id },
      {
        onSuccess: () => {
          toast.success(t("admin.courses.deleted", { title }));
          queryClient.invalidateQueries({ queryKey: getListCoursesQueryKey() });
        },
        onError: (err: any) => {
          const data = err?.data as { code?: string; impact?: CourseImpact; canForce?: boolean; confirmWith?: CourseRecordsInfo["confirmWith"] } | undefined;
          if ((data?.code === "course_has_records" || data?.code === "confirm_required") && data.impact) {
            setRecordsInfo({ id, title, impact: data.impact, canForce: !!data.canForce, confirmWith: data.confirmWith ?? "password" });
          } else {
            toast.error(data?.code === "course_has_records" ? t("admin.courses.deleteHasRecords") : err.message || t("admin.courses.deleteFailed"));
          }
        },
      }
    );
  };

  return (
    <AdminLayout>
      <BackLink href="/dashboard/admin" label={t("admin.courses.backToDashboard")} />
      <DeleteCourseRecordsDialog info={recordsInfo} onClose={() => setRecordsInfo(null)} onChanged={setRecordsInfo} />
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1>{t("admin.courses.title")}</h1>
            <p className="text-muted-foreground mt-0.5">
              {t("admin.courses.subtitle")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <InviteTeacherDialog />
            <Button onClick={() => setCreateOpen(true)} data-sq-action="new-course">
              <Plus className="mr-2 h-4 w-4" />
              {t("admin.courses.createCourse")}
            </Button>
          </div>
        </div>

        {/* Search */}
        <div className="relative max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            className="pl-9"
            placeholder={t("admin.courses.search")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {/* Without the invitations a course an invited teacher is waiting for would just say "unassigned". */}
        {invitesFailed && !teacherInvites && !!courses && <LoadFailed onRetry={() => void refetchInvites()} />}

        {/* Table */}
        <Card className="border-0 shadow-sm">
          <CardContent className="p-0">
            {isLoading ? (
              <div className="space-y-0 divide-y">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-4 p-4">
                    <Skeleton className="h-10 w-10 rounded-xl" />
                    <div className="flex-1">
                      <Skeleton className="h-4 w-40 mb-1.5" />
                      <Skeleton className="h-3 w-24" />
                    </div>
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-6 w-16 rounded-full" />
                    <Skeleton className="h-8 w-16" />
                  </div>
                ))}
              </div>
            ) : listFailed && !courses ? (
              <LoadFailed onRetry={() => void refetchList()} />
            ) : filtered.length === 0 ? (
              <div className="text-center py-20 text-muted-foreground">
                <BookOpen className="h-10 w-10 mx-auto mb-3 opacity-30" />
                <p className="font-medium">{t("admin.courses.noneFound")}</p>
                <p className="text-sm mt-1">
                  {search ? t("admin.courses.tryDifferent") : t("admin.courses.createFirst")}
                </p>
                {!search && (
                  <Button className="mt-4" size="sm" onClick={() => setCreateOpen(true)}>
                    <Plus className="mr-2 h-4 w-4" /> {t("admin.courses.createCourse")}
                  </Button>
                )}
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/30">
                    <TableHead className="w-10"><BulkHeaderCheckbox selection={selection} /></TableHead>
                    <TableHead className="font-semibold">{t("admin.courses.colCourse")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.courses.colTeacher")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.courses.colCodeTerm")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.courses.colStudents")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.courses.colStatus")}</TableHead>
                    <TableHead className="font-semibold text-right">{t("admin.courses.colActions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((course) => {
                    const isLive = !!(course as any).isLive;
                    return (
                      <TableRow key={course.id} className="hover:bg-muted/30" data-state={selection.isSelected(course.id) ? "selected" : undefined}>
                        <TableCell className="w-10">
                          <BulkRowCheckbox selection={selection} id={course.id} name={course.title} />
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-3">
                            <div className="h-9 w-9 rounded-xl bg-chart-5/10 flex items-center justify-center shrink-0">
                              <BookOpen className="h-4 w-4 text-chart-5" />
                            </div>
                            <div>
                              <div className="flex items-center gap-2 flex-wrap">
                                <p className="font-medium text-foreground text-sm">{course.title}</p>
                                {(course as any).programId && programNameById[(course as any).programId] && (
                                  <Badge className="bg-primary/10 text-primary border-primary/30 border text-xs">
                                    {programNameById[(course as any).programId]}
                                  </Badge>
                                )}
                                {isLive ? (
                                  <Badge className="bg-destructive/10 text-destructive border-destructive/30 border text-xs gap-1">
                                    <Radio className="h-3 w-3" />
                                    {t("admin.courses.live")}
                                  </Badge>
                                ) : (
                                  <Badge className="bg-muted text-muted-foreground border-border border text-xs">
                                    {t("admin.courses.nonLive")}
                                  </Badge>
                                )}
                              </div>
                              {course.description && (
                                <p className="text-xs text-muted-foreground line-clamp-1 max-w-xs">
                                  {course.description}
                                </p>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          {course.teacherName ? (
                            <div className="flex items-center gap-1.5 text-sm">
                              <Users className="h-3.5 w-3.5 text-muted-foreground" />
                              <span>{course.teacherName}</span>
                            </div>
                          ) : invitedTo(teacherInvites, course.id) ? (
                            <span className="block max-w-[14rem] text-sm text-muted-foreground" data-testid="course-invited">
                              {t("admin.inviteCourses.invitedOption", { email: invitedTo(teacherInvites, course.id)!.email })}
                            </span>
                          ) : (
                            <span className="text-sm text-muted-foreground italic">{t("admin.courses.unassigned")}</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {course.code && (
                              <Badge variant="outline" className="text-xs font-mono">
                                {course.code}
                              </Badge>
                            )}
                            {course.term && (
                              <span className="text-xs text-muted-foreground">{course.term}</span>
                            )}
                            {!course.code && !course.term && (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
                            <GraduationCap className="h-3.5 w-3.5" />
                            <span>{course.studentCount ?? 0}</span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge
                            className={
                              course.isPublished
                                ? "bg-success/10 text-success border-success/30 border"
                                : "bg-muted text-muted-foreground border-border border"
                            }
                          >
                            {course.isPublished ? t("admin.courses.published") : t("admin.courses.draft")}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            <CourseHistoryDialog course={course} />
                            <Button variant="ghost" size="sm" className="h-8 w-8 p-0" title={t("admin.courses.modulesProgress")} asChild>
                              <Link href={`/dashboard/admin/courses/${course.id}/modules`} aria-label={t("admin.courses.modulesProgress")}>
                                <Layers className="h-3.5 w-3.5" />
                              </Link>
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-8 w-8 p-0"
                              aria-label={t("admin.courses.editLabel", { title: course.title })}
                              onClick={() => setEditCourse(course)}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <AlertDialog>
                              <AlertDialogTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 w-8 p-0 text-destructive hover:text-destructive hover:bg-destructive/20"
                                  aria-label={t("admin.courses.deleteLabel", { title: course.title })}
                                  data-testid={`course-delete-${course.id}`}
                                  disabled={deleteCourse.isPending}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>{t("admin.courses.deleteTitle")}</AlertDialogTitle>
                                  <AlertDialogDescription>
                                    <Rich text={t("admin.courses.deleteDesc", { title: course.title })} tags={{ b: (s) => <strong>{s}</strong> }} />
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                                  <AlertDialogAction
                                    className="bg-destructive hover:bg-destructive/90"
                                    data-testid="course-delete-confirm"
                                    onClick={() => handleDelete(course.id, course.title)}
                                  >
                                    {t("common.delete")}
                                  </AlertDialogAction>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
        <CoursesBulkActions
          courses={filtered}
          selection={selection}
          onFinished={() => queryClient.invalidateQueries({ queryKey: getListCoursesQueryKey() })}
        />
      </div>

      {/* Create Dialog */}
      <CourseFormDialog
        mode="create"
        open={createOpen}
        onOpenChange={setCreateOpen}
      />

      {/* Edit Dialog */}
      {editCourse && (
        <CourseFormDialog
          mode="edit"
          course={editCourse}
          open={!!editCourse}
          onOpenChange={(v) => {
            if (!v) setEditCourse(null);
          }}
        />
      )}
    </AdminLayout>
  );
}
