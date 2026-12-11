import { useEffect, useState } from "react";
import { Rich } from "@/components/accounting/Rich";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";
import { roleText, statusText } from "./i18nHelpers";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { useAuth } from "@/contexts/AuthContext";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AlertTriangle, ArrowLeft, CheckCircle2, XCircle, Loader2, Trash2, Crown } from "lucide-react";
import { Link } from "wouter";
import { toast } from "sonner";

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

// ─── Transfer Ownership ────────────────────────────────────────────────────────

interface EligibleUser {
  id: string;
  firstName?: string | null;
  lastName?: string | null;
  role?: string | null;
  email?: string | null;
}

type TransferStep = "select" | "confirm";

function TransferOwnershipCard({
  schoolId,
  schoolName,
  isOwner,
}: {
  schoolId: string;
  schoolName: string;
  isOwner: boolean;
}) {
  const [users, setUsers] = useState<EligibleUser[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [step, setStep] = useState<TransferStep>("select");
  const [selectedUserId, setSelectedUserId] = useState("");
  const [nameInput, setNameInput] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!schoolId) return;
    setLoadingUsers(true);
    apiFetch(`/api/users`)
      .then((r) => r.json())
      .then((data: EligibleUser[]) => {
        setUsers(Array.isArray(data) ? data.filter((u) => u.role !== "student") : []);
      })
      .catch(() => {})
      .finally(() => setLoadingUsers(false));
  }, [schoolId]);

  const selectedUser = users.find((u) => u.id === selectedUserId);
  const nameMatches = nameInput.trim().toLowerCase() === schoolName.trim().toLowerCase();

  const handleOpen = () => {
    setStep("select");
    setSelectedUserId("");
    setNameInput("");
    setDialogOpen(true);
  };

  const handleConfirmSelection = () => {
    if (!selectedUserId) return;
    setStep("confirm");
  };

  const handleTransfer = async () => {
    if (!nameMatches || !selectedUserId) return;
    setSubmitting(true);
    try {
      const res = await apiFetch(`/api/schools/${schoolId}/transfer-ownership`, {
        method: "POST",
        body: JSON.stringify({ newOwnerId: selectedUserId, confirmSchoolName: nameInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data?.error ?? t("admin.danger.transferFailed"));
        return;
      }
      toast.success(
        t("admin.danger.transferred", {
          name: [selectedUser?.firstName, selectedUser?.lastName].filter(Boolean).join(" ") || t("admin.danger.theNewOwner"),
        })
      );
      setDialogOpen(false);
      // Reload so the rest of the app picks up the new owner/role state.
      window.location.reload();
    } catch {
      toast.error(t("admin.danger.transferFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOwner) return null;

  return (
    <>
      <Card className="border border-warning/30 shadow-sm">
        <CardHeader className="pb-3">
          <div className="flex items-center gap-2">
            <div className="flex items-center justify-center h-9 w-9 rounded-lg bg-warning/10">
              <Crown className="h-5 w-5 text-warning" />
            </div>
            <div>
              <CardTitle className="text-base text-foreground">{t("admin.danger.transferTitle")}</CardTitle>
              <CardDescription>
                {t("admin.danger.transferDesc")}
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-start gap-3 p-3 rounded-lg bg-warning/10 border border-warning/30 text-warning text-sm">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <p>
              {t("admin.danger.transferWarning")}
            </p>
          </div>
          <Button
            variant="outline"
            className="border-warning/30 text-warning hover:bg-warning/20 w-full sm:w-auto"
            onClick={handleOpen}
            disabled={loadingUsers || users.length === 0}
          >
            <Crown className="mr-2 h-4 w-4" />
            {t("admin.danger.transferOwnership")}
          </Button>
          {!loadingUsers && users.length === 0 && (
            <p className="text-xs text-muted-foreground">
              {t("admin.danger.noEligible")}
            </p>
          )}
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={(v) => !v && setDialogOpen(false)}>
        <DialogContent className="sm:max-w-md">
          {step === "select" && (
            <>
              <DialogHeader>
                <DialogTitle>{t("admin.danger.transferOwnership")}</DialogTitle>
                <DialogDescription>
                  {t("admin.danger.chooseOwner", { school: schoolName })}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 pt-2">
                <Select value={selectedUserId} onValueChange={setSelectedUserId}>
                  <SelectTrigger>
                    <SelectValue placeholder={t("admin.danger.selectOwner")} />
                  </SelectTrigger>
                  <SelectContent>
                    {users.map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        {[u.firstName, u.lastName].filter(Boolean).join(" ") || u.email}{" "}
                        <span className="text-muted-foreground capitalize">({roleText(u.role, "")})</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <div className="flex gap-2 justify-end">
                  <Button variant="outline" onClick={() => setDialogOpen(false)}>
                    {t("common.cancel")}
                  </Button>
                  <Button disabled={!selectedUserId} onClick={handleConfirmSelection}>
                    {t("common.continue")}
                  </Button>
                </div>
              </div>
            </>
          )}

          {step === "confirm" && (
            <>
              <DialogHeader>
                <DialogTitle className="text-warning">{t("admin.danger.areYouSure")}</DialogTitle>
                <DialogDescription>
                  <Rich
                    text={t("admin.danger.transferConfirm", {
                      school: schoolName,
                      name: [selectedUser?.firstName, selectedUser?.lastName].filter(Boolean).join(" "),
                    })}
                    tags={{ b: (s) => <strong>{s}</strong> }}
                  />
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 pt-2">
                <div className="space-y-1.5">
                  <Label>
                    <Rich text={t("admin.danger.typeToConfirm", { name: schoolName })} tags={{ b: (s) => <span className="font-semibold text-foreground">{s}</span> }} />
                  </Label>
                  <Input
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder={schoolName}
                    autoFocus
                  />
                </div>
                <div className="flex gap-2 justify-end">
                  <Button variant="outline" onClick={() => setStep("select")}>
                    {t("common.back")}
                  </Button>
                  <Button
                    className="bg-warning hover:bg-warning/90"
                    disabled={!nameMatches || submitting}
                    onClick={handleTransfer}
                  >
                    {submitting ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <Crown className="mr-2 h-4 w-4" />
                    )}
                    {t("admin.danger.transferOwnership")}
                  </Button>
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

type Step = "info" | "confirm" | "reason" | "success";

export default function AdminDangerZone() {
  const { user } = useAuth();
  const { data: school, isLoading: schoolLoading } = useGetMySchool();
  const schoolId = school?.id as string | undefined;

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

  // fetch counts
  useEffect(() => {
    if (!schoolId) return;
    setCountsLoading(true);

    Promise.all([
      apiFetch(`/api/users?school_id=${schoolId}&role=student`).then((r) => r.json()),
      apiFetch(`/api/users?school_id=${schoolId}&role=teacher`).then((r) => r.json()),
      apiFetch(`/api/courses?school_id=${schoolId}`).then((r) => r.json()),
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
      .catch(() => {})
      .finally(() => setCountsLoading(false));
  }, [schoolId]);

  // fetch deletion request status
  useEffect(() => {
    if (!schoolId) return;
    setStatusLoading(true);
    apiFetch(`/api/schools/${schoolId}/deletion-status`)
      .then((r) => r.json())
      .then((data) => {
        setExistingRequest(data?.request ?? null);
        if (data?.request) setStep("success");
      })
      .catch(() => {})
      .finally(() => setStatusLoading(false));
  }, [schoolId]);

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
        toast.error(data?.error ?? t("admin.danger.deletionFailed"));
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
      toast.error(t("admin.danger.deletionFailed"));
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

  if (schoolLoading || statusLoading) {
    return (
      <AdminLayout>
        <div className="px-6 pt-4 pb-0">
          <Link href="/dashboard/admin">
            <button className="flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors">
              <ArrowLeft className="h-4 w-4" />
              {t("admin.danger.backToDashboard")}
            </button>
          </Link>
        </div>
        <div className="space-y-4 max-w-2xl">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      </AdminLayout>
    );
  }

  return (
    <AdminLayout>
      <div className="px-6 pt-4 pb-0">
        <Link href="/dashboard/admin">
          <button className="flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors">
            <ArrowLeft className="h-4 w-4" />
            {t("admin.danger.backToDashboard")}
          </button>
        </Link>
      </div>
      <div className="space-y-6 max-w-2xl">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">{t("admin.danger.title")}</h1>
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
                  text={t("admin.danger.teamNotified", { email: "support@solomonquest.com" })}
                  tags={{
                    link: (s) => (
                      <a href="mailto:support@solomonquest.com" className="underline font-medium">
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

        {/* Transfer ownership */}
        {schoolId && school && (
          <TransferOwnershipCard
            schoolId={schoolId}
            schoolName={school.name}
            isOwner={
              (school as any).ownerId === user?.id ||
              (user as any)?.role === "super_admin"
            }
          />
        )}

        {/* Main deletion card */}
        {step !== "success" && (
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

              <Button
                variant="destructive"
                disabled={!allClear}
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
                    <Label>
                      <Rich
                        text={t("admin.danger.typeToConfirm", { name: school?.name ?? t("admin.danger.yourSchoolName") })}
                        tags={{ b: (s) => <span className="font-semibold text-foreground">{s}</span> }}
                      />
                    </Label>
                    <Input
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
