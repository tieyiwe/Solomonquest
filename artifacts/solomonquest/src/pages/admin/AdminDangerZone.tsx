import { LoadFailed } from "@/components/common/States";
import { SchoolBeforeDeletion } from "@/components/deletion/SchoolBeforeDeletion";
import { okJson } from "@/lib/okJson";
import { useEffect, useState } from "react";
import { OwnerOnlyNote, useOwnerPowers } from "@/components/ownerPowers/ownerPowers";
import { Rich } from "@/components/accounting/Rich";
import { usePlatformStatus } from "@/lib/platformStatus";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";
import { statusText } from "./i18nHelpers";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { useGetMySchool } from "@workspace/api-client-react";
import { supabase } from "@/lib/supabase";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { AlertTriangle, ArrowLeft, CheckCircle2, XCircle, Loader2, Trash2 } from "lucide-react";
import { Link } from "wouter";
import { toast } from "sonner";
import { BackLink } from "@/components/layout/BackLink";
import { TransferOwnershipCard } from "@/components/ownership/TransferOwnershipCard";

// ─── helpers ─────────────────────────────────────────────────────────────────

async function apiFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const token = session?.access_token;
  return fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {}),
    },
  });
}

// ─── types ────────────────────────────────────────────────────────────────────

interface Counts {
  students: number;
  teachers: number;
  courses: number;
}

interface DeletionRequest {
  id: string;
  status: string;
  created_at: string;
  reason: string | null;
}

// ─── CheckRow ─────────────────────────────────────────────────────────────────

const CHECK_KEYS = {
  students: { none: "admin.danger.noStudents", some: "admin.danger.hasStudents" },
  teachers: { none: "admin.danger.noTeachers", some: "admin.danger.hasTeachers" },
  courses: { none: "admin.danger.noCourses", some: "admin.danger.hasCourses" },
} as const;

function CheckRow({
  kind,
  count,
  loading,
}: {
  kind: keyof typeof CHECK_KEYS;
  count: number;
  loading: boolean;
}) {
  const pass = count === 0;
  return (
    <div className="flex items-center gap-3 py-2">
      {loading ? (
        <Skeleton className="h-5 w-5 rounded-full shrink-0" />
      ) : pass ? (
        <CheckCircle2 className="h-5 w-5 text-success shrink-0" />
      ) : (
        <XCircle className="h-5 w-5 text-destructive shrink-0" />
      )}
      <span className={`text-sm ${pass ? "text-foreground/80" : "text-destructive font-medium"}`}>
        {loading ? (
          <Skeleton className="h-4 w-48 inline-block" />
        ) : pass ? (
          t(CHECK_KEYS[kind].none)
        ) : (
          t(CHECK_KEYS[kind].some, { count })
        )}
      </span>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

type Step = "info" | "confirm" | "reason" | "success";

export default function AdminDangerZone() {
  // Advanced Settings, Support Email; the usual address while none is set.
  const supportEmail = usePlatformStatus().supportEmail ?? "info@solomonquest.com";
  const { data: school, isLoading: schoolLoading, isError: schoolFailed, refetch: refetchSchool } = useGetMySchool();
  const schoolId = school?.id as string | undefined;
  // Asking for the school to be deleted is the owner's (or an admin they allow).
  const deletionLocked = useOwnerPowers(schoolId).locked("deletion");

  // counts
  const [counts, setCounts] = useState<Counts>({ students: 0, teachers: 0, courses: 0 });
  const [countsLoading, setCountsLoading] = useState(true);

  // existing deletion request
  const [existingRequest, setExistingRequest] = useState<DeletionRequest | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);

  // step flow
  const [step, setStep] = useState<Step>("info");
  const [dialogOpen, setDialogOpen] = useState(false);

  // step 2 — name confirmation
  const [nameInput, setNameInput] = useState("");

  // step 3 — reason
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // "0 students, 0 courses, ready to delete" is only said when the school answered.
  const [failed, setFailed] = useState(false);
  const [owesMoney, setOwesMoney] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // fetch counts
  useEffect(() => {
    if (!schoolId) return;
    setFailed(false);
    setCountsLoading(true);

    Promise.all([
      apiFetch(`/api/users?school_id=${schoolId}&role=student`).then(okJson),
      apiFetch(`/api/users?school_id=${schoolId}&role=teacher`).then(okJson),
      apiFetch(`/api/courses?school_id=${schoolId}`).then(okJson),
    ])
      .then(([students, teachers, courses]) => {
        const studentCount = Array.isArray(students)
          ? students.length
          : typeof students?.total === "number"
          ? students.total
          : typeof students?.count === "number"
          ? students.count
          : 0;
        const teacherCount = Array.isArray(teachers)
          ? teachers.length
          : typeof teachers?.total === "number"
          ? teachers.total
          : typeof teachers?.count === "number"
          ? teachers.count
          : 0;
        const courseCount = Array.isArray(courses)
          ? courses.length
          : typeof courses?.total === "number"
          ? courses.total
          : typeof courses?.count === "number"
          ? courses.count
          : 0;
        setCounts({ students: studentCount, teachers: teacherCount, courses: courseCount });
      })
      .catch(() => setFailed(true))
      .finally(() => setCountsLoading(false));
  }, [schoolId, attempt]);

  // fetch deletion request status
  useEffect(() => {
    if (!schoolId) return;
    setStatusLoading(true);
    apiFetch(`/api/schools/${schoolId}/deletion-status`)
      .then(okJson)
      .then((data) => {
        setExistingRequest(data?.request ?? null);
        if (data?.request) setStep("success");
      })
      .catch(() => setFailed(true))
      .finally(() => setStatusLoading(false));
  }, [schoolId, attempt]);

  const allClear =
    !countsLoading &&
    counts.students === 0 &&
    counts.teachers === 0 &&
    counts.courses === 0;

  const nameMatches =
    nameInput.trim().toLowerCase() === (school?.name ?? "").trim().toLowerCase();

  const handleRequestDeletion = () => {
    setStep("confirm");
    setDialogOpen(true);
  };

  const handleConfirmName = () => {
    if (!nameMatches) return;
    setStep("reason");
  };

  const handleSubmit = async () => {
    if (!schoolId) return;
    setSubmitting(true);
    try {
      const res = await apiFetch(`/api/schools/${schoolId}/request-deletion`, {
        method: "POST",
        body: JSON.stringify({ reason: reason.trim() || undefined }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data?.code === "money_owed" ? t("records.owed.titleSchool") : data?.error ?? t("admin.danger.deletionFailed"));
        return;
      }
      setExistingRequest({
        id: data.request_id,
        status: "pending",
        created_at: new Date().toISOString(),
        reason: reason.trim() || null,
      });
      setStep("success");
      setDialogOpen(false);
      toast.success(t("admin.danger.deletionSubmitted"));
    } catch {
      // Filed, and only the answer lost? Then it is waiting: that is what the page says.
      const filed = await apiFetch(`/api/schools/${schoolId}/deletion-status`).then(okJson).then((d) => (d?.request?.status === "pending" ? d.request : null)).catch(() => null);
      if (filed) {
        setExistingRequest(filed);
        setStep("success");
        setDialogOpen(false);
        toast.success(t("admin.danger.deletionSubmitted"));
      } else toast.error(t("admin.danger.deletionFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDialogClose = (open: boolean) => {
    if (!open) {
      setDialogOpen(false);
      // reset dialog-internal state but keep outer step if already success
      if (step !== "success") setStep("info");
      setNameInput("");
      setReason("");
    }
  };

  if (schoolFailed && !school) {
    return (
      <AdminLayout>
        <BackLink href="/dashboard/admin" label={t("admin.danger.backToDashboard")} />
        <LoadFailed onRetry={() => void refetchSchool()} />
      </AdminLayout>
    );
  }

  if (schoolLoading || statusLoading) {
    return (
      <AdminLayout>
        <BackLink href="/dashboard/admin" label={t("admin.danger.backToDashboard")} />
        <div className="space-y-4 max-w-2xl">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      </AdminLayout>
    );
  }

  return (
    <AdminLayout>
      <BackLink href="/dashboard/admin" label={t("admin.danger.backToDashboard")} />
      <div className="space-y-6 max-w-2xl">
        <div>
          <h1>{t("admin.danger.title")}</h1>
          <p className="text-muted-foreground mt-0.5">
            {t("admin.danger.subtitle")}
          </p>
        </div>

        {/* Success / existing request banner */}
        {step === "success" && existingRequest && (
          <div className="flex items-start gap-3 p-4 rounded-xl border border-success/30 bg-success/10 text-success">
            <CheckCircle2 className="h-5 w-5 mt-0.5 shrink-0 text-success" />
            <div className="space-y-1">
              <p className="font-semibold text-success">{t("admin.danger.requestSubmitted")}</p>
              <p className="text-sm">
                <Rich
                  text={t("admin.danger.teamNotified", { email: supportEmail })}
                  tags={{
                    link: (s) => (
                      <a href={`mailto:${supportEmail}`} className="underline font-medium">
                        {s}
                      </a>
                    ),
                  }}
                />
              </p>
              <div className="mt-2 flex items-center gap-4 text-xs text-success">
                <span>
                  {t("admin.danger.status")}
                  <span className="capitalize font-semibold">{statusText(existingRequest.status)}</span>
                </span>
                <span>
                  {t("admin.danger.submitted", { date: formatDate(existingRequest.created_at) })}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Transfer ownership: the owner only (the API decides; components/ownership). */}
        <TransferOwnershipCard schoolId={schoolId} />

        {/* Main deletion card */}
        {step !== "success" && failed && <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />}
        {step !== "success" && !failed && (
          <Card className="border border-destructive/30 shadow-sm">
            <CardHeader className="pb-3">
              <div className="flex items-center gap-2">
                <div className="flex items-center justify-center h-9 w-9 rounded-lg bg-destructive/10">
                  <Trash2 className="h-5 w-5 text-destructive" />
                </div>
                <div>
                  <CardTitle className="text-base text-foreground">{t("admin.danger.schoolDeletion")}</CardTitle>
                  <CardDescription>
                    {t("admin.danger.schoolDeletionDesc")}
                  </CardDescription>
                </div>
              </div>
            </CardHeader>

            <CardContent className="space-y-5">
              {deletionLocked && <OwnerOnlyNote />}
              {/* Warning */}
              <div className="flex items-start gap-3 p-3 rounded-lg bg-warning/10 border border-warning/30 text-warning text-sm">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <p>
                  <Rich text={t("admin.danger.deletionWarning")} tags={{ b: (s) => <strong>{s}</strong> }} />
                </p>
              </div>

              {/* Checklist */}
              <div className="divide-y rounded-lg border px-4">
                <CheckRow
                  kind="students"
                  count={counts.students}
                  loading={countsLoading}
                />
                <CheckRow
                  kind="teachers"
                  count={counts.teachers}
                  loading={countsLoading}
                />
                <CheckRow
                  kind="courses"
                  count={counts.courses}
                  loading={countsLoading}
                />
              </div>

              {schoolId && <SchoolBeforeDeletion schoolId={schoolId} onBlocked={setOwesMoney} />}

              <Button
                variant="destructive"
                disabled={!allClear || deletionLocked || owesMoney}
                onClick={handleRequestDeletion}
                className="w-full sm:w-auto"
              >
                <Trash2 className="mr-2 h-4 w-4" />
                {t("admin.danger.requestDeletion")}
              </Button>

              {!allClear && !countsLoading && (
                <p className="text-xs text-muted-foreground">
                  {t("admin.danger.resolveFirst")}
                </p>
              )}
            </CardContent>
          </Card>
        )}

        {/* Multi-step dialog */}
        <Dialog open={dialogOpen} onOpenChange={handleDialogClose}>
          <DialogContent className="sm:max-w-md">
            {/* Step 2: confirm school name */}
            {step === "confirm" && (
              <>
                <DialogHeader>
                  <DialogTitle className="text-destructive">{t("admin.danger.areYouSure")}</DialogTitle>
                  <DialogDescription>
                    {t("admin.danger.confirmDesc")}
                  </DialogDescription>
                </DialogHeader>

                <div className="space-y-4 pt-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="danger-school-name">
                      <Rich
                        text={t("admin.danger.typeToConfirm", { name: school?.name ?? t("admin.danger.yourSchoolName") })}
                        tags={{ b: (s) => <span className="font-semibold text-foreground">{s}</span> }}
                      />
                    </Label>
                    <Input
                      id="danger-school-name"
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value)}
                      placeholder={school?.name ?? ""}
                      autoFocus
                    />
                  </div>

                  <div className="flex gap-2 justify-end">
                    <Button variant="outline" onClick={() => handleDialogClose(false)}>
                      {t("common.cancel")}
                    </Button>
                    <Button
                      variant="destructive"
                      disabled={!nameMatches}
                      onClick={handleConfirmName}
                    >
                      {t("admin.danger.yesRequest")}
                    </Button>
                  </div>
                </div>
              </>
            )}

            {/* Step 3: reason */}
            {step === "reason" && (
              <>
                <DialogHeader>
                  <DialogTitle>{t("admin.danger.whyTitle")}</DialogTitle>
                  <DialogDescription>
                    {t("admin.danger.whyDesc")}
                  </DialogDescription>
                </DialogHeader>

                <div className="space-y-4 pt-2">
                  <Textarea
                    aria-label={t("admin.danger.whyTitle")}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder={t("admin.danger.reasonPlaceholder")}
                    rows={4}
                    autoFocus
                  />

                  <div className="flex gap-2 justify-end">
                    <Button
                      variant="outline"
                      onClick={() => {
                        setStep("confirm");
                      }}
                    >
                      {t("common.back")}
                    </Button>
                    <Button
                      variant="destructive"
                      onClick={handleSubmit}
                      disabled={submitting}
                    >
                      {submitting ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <Trash2 className="mr-2 h-4 w-4" />
                      )}
                      {t("admin.danger.submitRequest")}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </DialogContent>
        </Dialog>
      </div>
    </AdminLayout>
  );
}
