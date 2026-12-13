import { useEffect, useState } from "react";
import { AdminLayout } from "@/components/layout/AdminLayout";
import {
  useListApplications,
  getListApplicationsQueryKey,
  useGetMySchool,
} from "@workspace/api-client-react";
import type { Application as BaseApplication } from "@workspace/api-client-react";
import { supabase } from "@/lib/supabase";
import { api, ApiError, formatMoney, type FeeStatus } from "@/lib/admissions";
import { t } from "@/i18n";
import { formatDistance } from "@/i18n/format";

// Fee + approval-email fields GET /applications adds for admins.
type Application = BaseApplication & {
  feeStatus?: FeeStatus;
  feeAmountCents?: number | null;
  feeCurrency?: string | null;
  feePaidAt?: string | null;
  feeWaivedAt?: string | null;
  feeWaiverReason?: string | null;
  congratsEmailStatus?: "sent" | "failed" | null;
  congratsEmailSentAt?: string | null;
  congratsEmailError?: string | null;
  applicantEmail?: string | null;
};

interface StatusChangeOptions {
  waiveFee?: boolean;
  waiverReason?: string;
}

function FeeBadge({ app, testId = "fee-badge" }: { app: Application; testId?: string }) {
  const st = app.feeStatus ?? "not_required";
  if (st === "not_required") return <span className="text-xs text-muted-foreground">{t("admin.admissions.free")}</span>;
  const amount = app.feeAmountCents != null ? formatMoney(app.feeAmountCents, app.feeCurrency) : "";
  const cls =
    st === "paid"
      ? "bg-success/10 text-success border-success/30"
      : st === "waived"
      ? "bg-muted text-muted-foreground border-border"
      : "bg-warning/10 text-warning border-warning/40";
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border ${cls}`} data-testid={testId}>
      {t(`admin.admissions.fee.${st}`)}
      {amount && <span className="opacity-80">· {amount}</span>}
    </span>
  );
}

async function apiFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  return fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });
}
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  ClipboardList,
  ChevronRight,
  CheckCircle2,
  XCircle,
  Clock,
  AlertCircle,
  User,
  BookOpen,
  Loader2,
  FileText,
  Globe,
  Lock,
  ArrowLeft,
  CreditCard,
  Mail,
  RefreshCw,
  Settings2,
} from "lucide-react";
import { Link } from "wouter";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { BackLink } from "@/components/layout/BackLink";


// Labels below are translation keys; render them with t().
const STATUS_PIPELINE = ["received", "under_review", "finalizing", "approved"];

const STATUS_CONFIG: Record<
  string,
  { label: string; color: string; badgeClass: string; icon: React.ElementType }
> = {
  received: {
    label: "admin.admissions.status.received",
    color: "text-warning",
    badgeClass: "bg-warning/10 text-warning border-warning/30",
    icon: Clock,
  },
  under_review: {
    label: "admin.admissions.status.under_review",
    color: "text-primary",
    badgeClass: "bg-primary/10 text-primary border-primary/30",
    icon: AlertCircle,
  },
  finalizing: {
    label: "admin.admissions.status.finalizing",
    color: "text-foreground/70",
    badgeClass: "bg-muted text-foreground/80 border-border",
    icon: FileText,
  },
  approved: {
    label: "admin.admissions.status.approved",
    color: "text-success",
    badgeClass: "bg-success/10 text-success border-success/30",
    icon: CheckCircle2,
  },
  rejected: {
    label: "admin.admissions.status.rejected",
    color: "text-destructive",
    badgeClass: "bg-destructive/10 text-destructive border-destructive/30",
    icon: XCircle,
  },
};

function StatusBadge({ status }: { status: string }) {
  const cfg = STATUS_CONFIG[status?.toLowerCase()] || STATUS_CONFIG["received"];
  const Icon = cfg.icon;
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${cfg.badgeClass}`}
    >
      <Icon className="h-3 w-3" />
      {t(cfg.label)}
    </span>
  );
}

function getNextStatus(current: string): string | null {
  const idx = STATUS_PIPELINE.indexOf(current?.toLowerCase());
  if (idx === -1 || idx === STATUS_PIPELINE.length - 1) return null;
  return STATUS_PIPELINE[idx + 1];
}

function ApplicationDetailPanel({
  app,
  open,
  onClose,
  onStatusChange,
  updating,
  onChanged,
}: {
  app: Application | null;
  open: boolean;
  onClose: () => void;
  onStatusChange: (id: string, status: string, notes?: string, opts?: StatusChangeOptions) => void;
  updating: boolean;
  onChanged: (patch: Partial<Application>) => void;
}) {
  const [notes, setNotes] = useState("");
  const [waiveOpen, setWaiveOpen] = useState<null | "waive" | "approve">(null);
  const [waiverReason, setWaiverReason] = useState("");
  const [busy, setBusy] = useState(false);

  if (!app) return null;
  const feeUnpaid = app.feeStatus === "awaiting_payment";

  const waiveOnly = async () => {
    setBusy(true);
    try {
      await api(`/applications/${app.id}/waive-fee`, { method: "POST", body: JSON.stringify({ reason: waiverReason }) });
      toast.success(t("admin.admissions.feeWaived"));
      onChanged({ feeStatus: "waived", feeWaivedAt: new Date().toISOString(), feeWaiverReason: waiverReason || null });
      setWaiveOpen(null);
    } catch (err) {
      toast.error((err as Error).message || t("admin.admissions.waiveFailed"));
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setBusy(true);
    try {
      await api(`/applications/${app.id}/resend-congratulations`, { method: "POST" });
      toast.success(t("admin.admissions.congratsSent"));
      onChanged({ congratsEmailStatus: "sent", congratsEmailError: null, congratsEmailSentAt: new Date().toISOString() });
    } catch (err) {
      toast.error(t("admin.admissions.emailFailed", { error: (err as Error).message }));
      onChanged({ congratsEmailStatus: "failed", congratsEmailError: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const nextStatus = getNextStatus(app.status);
  const isRejected = app.status?.toLowerCase() === "rejected";
  const isApproved = app.status?.toLowerCase() === "approved";

  return (
    <Sheet open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{t("admin.admissions.details")}</SheetTitle>
        </SheetHeader>

        <div className="mt-6 space-y-6">
          {/* Applicant Info */}
          <div className="flex items-start gap-4">
            <div className="h-12 w-12 rounded-full bg-primary/10 flex items-center justify-center text-primary font-bold text-lg shrink-0">
              {(app.applicantName || "?")[0].toUpperCase()}
            </div>
            <div>
              <h3 className="font-semibold text-foreground text-lg">
                {app.applicantName || t("admin.admissions.unknownApplicant")}
              </h3>
              <p className="text-sm text-muted-foreground">{t("admin.admissions.applicationId", { id: app.id.slice(0, 8) })}</p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <StatusBadge status={app.status} />
                <FeeBadge app={app} />
              </div>
            </div>
          </div>

          <Separator />

          {/* Details */}
          <div className="space-y-4">
            <div>
              <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t("admin.admissions.programCourse")}
              </Label>
              <div className="mt-1.5 flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-muted-foreground" />
                <span className="text-sm">{app.programName || t("admin.admissions.generalAdmission")}</span>
              </div>
            </div>

            <div>
              <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t("admin.admissions.applicantId")}
              </Label>
              <div className="mt-1.5 flex items-center gap-2">
                <User className="h-4 w-4 text-muted-foreground" />
                <span className="text-sm font-mono text-xs">
                  {app.applicantId || t("admin.admissions.notLinked")}
                </span>
              </div>
            </div>
          </div>

          {/* Application fee */}
          {app.feeStatus && app.feeStatus !== "not_required" && (
            <div className={`rounded-lg border p-3 space-y-2 ${feeUnpaid ? "border-warning/50 bg-warning/5" : ""}`} data-testid="fee-panel">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium flex items-center gap-1.5">
                  <CreditCard className="h-4 w-4 text-muted-foreground" /> {t("admin.admissions.applicationFee")}
                  {app.feeAmountCents != null && <span className="text-muted-foreground font-normal">{formatMoney(app.feeAmountCents, app.feeCurrency)}</span>}
                </p>
                <FeeBadge app={app} />
              </div>
              {feeUnpaid && (
                <>
                  <p className="text-xs text-muted-foreground">
                    {t("admin.admissions.notPaidYet")}
                  </p>
                  {waiveOpen ? (
                    <div className="space-y-2">
                      <Label htmlFor="adminadmissions-waiver-reason" className="text-xs">{t("admin.admissions.waiverReason")}</Label>
                      <Textarea id="adminadmissions-waiver-reason" rows={2} maxLength={500} value={waiverReason} onChange={(e) => setWaiverReason(e.target.value)} placeholder={t("admin.admissions.waiverPlaceholder")} />
                      <div className="flex flex-wrap gap-2">
                        {waiveOpen === "approve" ? (
                          <Button
                            size="sm"
                            disabled={updating}
                            onClick={() => {
                              onStatusChange(app.id, "approved", notes, { waiveFee: true, waiverReason });
                              setWaiveOpen(null);
                            }}
                          >
                            {t("admin.admissions.waiveAndApprove")}
                          </Button>
                        ) : (
                          <Button size="sm" disabled={busy} onClick={waiveOnly}>
                            {busy && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                            {t("admin.admissions.waiveFee")}
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => setWaiveOpen(null)}>{t("common.cancel")}</Button>
                      </div>
                    </div>
                  ) : (
                    <Button size="sm" variant="outline" onClick={() => setWaiveOpen("waive")}>{t("admin.admissions.waiveFee")}</Button>
                  )}
                </>
              )}
              {app.feeStatus === "waived" && (
                <p className="text-xs text-muted-foreground">
                  {app.feeWaivedAt
                    ? app.feeWaiverReason
                      ? t("admin.admissions.waivedWhenReason", { when: formatDistance(app.feeWaivedAt, { addSuffix: true }), reason: app.feeWaiverReason })
                      : t("admin.admissions.waivedWhen", { when: formatDistance(app.feeWaivedAt, { addSuffix: true }) })
                    : app.feeWaiverReason
                      ? t("admin.admissions.waivedReason", { reason: app.feeWaiverReason })
                      : t("admin.admissions.waived")}
                </p>
              )}
              {app.feeStatus === "paid" && app.feePaidAt && (
                <p className="text-xs text-muted-foreground">{t("admin.admissions.paidWhen", { when: formatDistance(app.feePaidAt, { addSuffix: true }) })}</p>
              )}
            </div>
          )}

          {/* Status Pipeline */}
          <div>
            <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t("admin.admissions.statusProgress")}
            </Label>
            <div className="mt-3 flex items-center gap-1">
              {STATUS_PIPELINE.map((s, i) => {
                const currentIdx = STATUS_PIPELINE.indexOf(app.status?.toLowerCase());
                const isDone = i <= currentIdx;
                const cfg = STATUS_CONFIG[s];
                return (
                  <div key={s} className="flex items-center gap-1 flex-1">
                    <div
                      className={`h-2 flex-1 rounded-full ${
                        isDone ? "bg-primary" : "bg-muted"
                      }`}
                    />
                    {i < STATUS_PIPELINE.length - 1 && (
                      <ChevronRight className="h-3 w-3 text-muted-foreground/60 shrink-0" />
                    )}
                  </div>
                );
              })}
            </div>
            <div className="flex justify-between mt-1">
              {STATUS_PIPELINE.map((s) => {
                const cfg = STATUS_CONFIG[s];
                return (
                  <span key={s} className="text-xs text-muted-foreground">
                    {t(cfg.label)}
                  </span>
                );
              })}
            </div>
          </div>

          <Separator />

          {/* Notes */}
          <div className="space-y-1.5">
            <Label htmlFor="adminadmissions-add-notes">{t("admin.admissions.addNotes")}</Label>
            <Textarea id="adminadmissions-add-notes"
              placeholder={t("admin.admissions.notesPlaceholder")}
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>

          {/* Action Buttons */}
          {!isApproved && !isRejected && (
            <div className="space-y-2">
              {nextStatus && (
                <Button
                  className="w-full"
                  onClick={() => onStatusChange(app.id, nextStatus, notes)}
                  disabled={updating}
                >
                  {updating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {t("admin.admissions.advanceTo", { status: t(STATUS_CONFIG[nextStatus].label) })}
                  <ChevronRight className="ml-2 h-4 w-4" />
                </Button>
              )}
              <Button
                variant="outline"
                className="w-full border-success/30 text-success hover:bg-success/20"
                onClick={() => (feeUnpaid ? setWaiveOpen("approve") : onStatusChange(app.id, "approved", notes))}
                disabled={updating}
              >
                <CheckCircle2 className="mr-2 h-4 w-4" />
                {feeUnpaid ? t("admin.admissions.approveFeeUnpaid") : t("admin.admissions.approveApplication")}
              </Button>
              <Button
                variant="outline"
                className="w-full border-destructive/30 text-destructive hover:bg-destructive/20"
                onClick={() => onStatusChange(app.id, "rejected", notes)}
                disabled={updating}
              >
                <XCircle className="mr-2 h-4 w-4" />
                {t("admin.admissions.rejectApplication")}
              </Button>
            </div>
          )}

          {isApproved && (
            <div className="space-y-2">
              <div className="rounded-lg bg-success/10 border border-success/30 p-4 text-center">
                <CheckCircle2 className="h-6 w-6 text-success mx-auto mb-1" />
                <p className="text-sm font-medium text-success">{t("admin.admissions.applicationApproved")}</p>
              </div>
              <div className={`rounded-lg border p-3 text-sm ${app.congratsEmailStatus === "failed" ? "border-destructive/40 bg-destructive/5" : ""}`} data-testid="congrats-email">
                <p className="flex items-center gap-1.5 font-medium">
                  <Mail className="h-4 w-4 text-muted-foreground" /> {t("admin.admissions.congratsEmail")}
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  {app.congratsEmailStatus === "sent"
                    ? app.congratsEmailSentAt
                      ? t("admin.admissions.sentWhen", { when: formatDistance(app.congratsEmailSentAt, { addSuffix: true }) })
                      : t("admin.admissions.sent")
                    : app.congratsEmailStatus === "failed"
                    ? app.congratsEmailError
                      ? t("admin.admissions.couldNotSendError", { error: app.congratsEmailError })
                      : t("admin.admissions.couldNotSend")
                    : t("admin.admissions.noRecord")}
                </p>
                <Button size="sm" variant="outline" className="mt-2" onClick={resend} disabled={busy}>
                  {busy ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5 mr-1.5" />}
                  {t("admin.admissions.resendCongrats")}
                </Button>
              </div>
            </div>
          )}

          {isRejected && (
            <div className="space-y-2">
              <div className="rounded-lg bg-destructive/10 border border-destructive/30 p-4 text-center">
                <XCircle className="h-6 w-6 text-destructive mx-auto mb-1" />
                <p className="text-sm font-medium text-destructive">{t("admin.admissions.applicationRejected")}</p>
              </div>
              <Button
                variant="outline"
                className="w-full"
                onClick={() => onStatusChange(app.id, "received", notes)}
                disabled={updating}
              >
                {t("admin.admissions.reopen")}
              </Button>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

const FILTER_TABS = [
  { value: "all", label: "admin.admissions.status.all" },
  { value: "received", label: "admin.admissions.status.received" },
  { value: "under_review", label: "admin.admissions.status.under_review" },
  { value: "finalizing", label: "admin.admissions.status.finalizing" },
  { value: "approved", label: "admin.admissions.status.approved" },
  { value: "rejected", label: "admin.admissions.status.rejected" },
];

export default function AdminAdmissions() {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedApp, setSelectedApp] = useState<Application | null>(null);
  const [publishing, setPublishing] = useState(false);

  const { data: school, refetch: refetchSchool } = useGetMySchool();
  const isOpen = (school as any)?.applicationsOpen ?? false;

  const togglePublish = async () => {
    if (!school?.id) return;
    setPublishing(true);
    try {
      await apiFetch(`/api/schools/${school.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ applicationsOpen: !isOpen }),
      });
      await refetchSchool();
      toast.success(isOpen ? t("admin.admissions.closed") : t("admin.admissions.live"));
    } catch {
      toast.error(t("admin.admissions.toggleFailed"));
    } finally {
      setPublishing(false);
    }
  };

  const { data: applications, isLoading } = useListApplications(
    statusFilter !== "all" ? { status: statusFilter } : undefined
  );
  const [updating, setUpdating] = useState(false);

  // PATCH /applications/:id/status directly (not the generated hook) so the
  // fee gate's 409 code and the approval email result come through.
  const handleStatusChange = async (id: string, status: string, notes?: string, opts?: StatusChangeOptions) => {
    setUpdating(true);
    try {
      const result = await api<Application & { congratsEmail?: { status: "sent" | "failed"; error?: string } | null }>(
        `/applications/${id}/status`,
        {
          method: "PATCH",
          body: JSON.stringify({ status, ...(notes ? { notes } : {}), ...(opts?.waiveFee ? { waiveFee: true, waiverReason: opts.waiverReason } : {}) }),
        }
      );
      if (status === "approved" && result.congratsEmail?.status === "failed") {
        toast.warning(t("admin.admissions.approvedEmailFailed"), {
          description: t("admin.admissions.openToResend"),
        });
      } else if (status === "approved") {
        toast.success(t("admin.admissions.approvedToast"));
      } else {
        toast.success(t("admin.admissions.statusUpdated", { status: STATUS_CONFIG[status] ? t(STATUS_CONFIG[status].label) : status }));
      }
      queryClient.invalidateQueries({ queryKey: getListApplicationsQueryKey() });
      if (selectedApp?.id === id) {
        setSelectedApp((prev) =>
          prev
            ? {
                ...prev,
                status,
                feeStatus: (result.feeStatus as FeeStatus | undefined) ?? prev.feeStatus,
                congratsEmailStatus: result.congratsEmail?.status ?? result.congratsEmailStatus ?? prev.congratsEmailStatus,
                congratsEmailError: result.congratsEmail?.error ?? result.congratsEmailError ?? null,
                congratsEmailSentAt: result.congratsEmailSentAt ?? prev.congratsEmailSentAt,
                feeWaivedAt: result.feeWaivedAt ?? prev.feeWaivedAt,
                feeWaiverReason: result.feeWaiverReason ?? prev.feeWaiverReason,
              }
            : null
        );
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === "fee_unpaid") {
        toast.error(t("admin.admissions.feeUnpaid"), { description: t("admin.admissions.feeUnpaidDesc") });
        const app = (applications as Application[] | undefined)?.find((a) => a.id === id);
        if (app) setSelectedApp(app);
      } else {
        toast.error((err as Error).message || t("admin.admissions.updateFailed"));
      }
    } finally {
      setUpdating(false);
    }
  };

  const apps = (applications ?? []) as Application[];

  // Deep link from the dashboard: /dashboard/admin/admissions?review=<id>
  const [reviewHandled, setReviewHandled] = useState(false);
  useEffect(() => {
    if (reviewHandled || !applications) return;
    const id = new URLSearchParams(window.location.search).get("review");
    setReviewHandled(true);
    if (!id) return;
    const app = (applications as Application[]).find((a) => a.id === id);
    if (app) setSelectedApp(app);
  }, [applications, reviewHandled]);

  const counts = {
    all: apps.length,
    received: apps.filter((a) => a.status === "received").length,
    under_review: apps.filter((a) => a.status === "under_review").length,
    finalizing: apps.filter((a) => a.status === "finalizing").length,
    approved: apps.filter((a) => a.status === "approved").length,
    rejected: apps.filter((a) => a.status === "rejected").length,
  };

  return (
    <AdminLayout>
      <BackLink href="/dashboard/admin" label={t("admin.admissions.backToDashboard")} />
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h1>{t("admin.admissions.title")}</h1>
            <p className="text-muted-foreground">
              {t("admin.admissions.subtitle")}
            </p>
          </div>
          <div className="flex flex-col items-start gap-1.5 lg:items-end">
            <div className="flex flex-wrap gap-2 lg:justify-end">
            <Button asChild variant="outline" className="rounded-full">
              <Link href="/dashboard/admin/admissions/settings">
                <Settings2 className="h-4 w-4 mr-2" />
                {t("admin.admissions.settings")}
              </Link>
            </Button>
            <Button
              onClick={togglePublish}
              disabled={publishing}
              variant={isOpen ? "outline" : "default"}
              className={isOpen ? "rounded-full" : "rounded-full"}
            >
              {publishing ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : isOpen ? (
                <Lock className="h-4 w-4 mr-2" />
              ) : (
                <Globe className="h-4 w-4 mr-2" />
              )}
              {isOpen ? t("admin.admissions.closeApplications") : t("admin.admissions.publishNow")}
            </Button>
            </div>
            <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${isOpen ? "text-success" : "text-muted-foreground"}`}>
              <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${isOpen ? "bg-success" : "bg-muted-foreground/50"}`} />
              {isOpen ? t("admin.admissions.isLive") : t("admin.admissions.isClosed")}
            </span>
          </div>
        </div>

        {/* Summary cards */}
        <div className="grid grid-cols-3 lg:grid-cols-6 gap-2 sm:gap-3" role="group" aria-label={t("admin.admissions.filterByStatus")}>
          {FILTER_TABS.map((tab) => {
            const cfg = STATUS_CONFIG[tab.value] || { badgeClass: "bg-muted/50 text-foreground/80 border-border", icon: ClipboardList, color: "text-muted-foreground" };
            const Icon = cfg.icon || ClipboardList;
            const count = counts[tab.value as keyof typeof counts] ?? 0;
            return (
              <button
                key={tab.value}
                onClick={() => setStatusFilter(tab.value)}
                aria-pressed={statusFilter === tab.value}
                className={`group min-w-0 text-left px-3 py-2.5 sm:px-4 sm:py-3.5 rounded-xl sm:rounded-2xl border transition-colors ${
                  statusFilter === tab.value
                    ? "border-foreground/30 bg-card shadow-sm"
                    : "border-border bg-card/60 hover:bg-card hover:border-foreground/20"
                }`}
              >
                <p className="flex items-center justify-between gap-2 text-[11px] sm:text-xs font-medium text-muted-foreground">
                  <span className="truncate">{t(tab.label)}</span>
                  <Icon className={`hidden sm:block h-3.5 w-3.5 shrink-0 ${cfg.color ?? ""}`} aria-hidden="true" />
                </p>
                <p className="sq-numeral mt-1.5 sm:mt-2 text-[1.6rem] sm:text-[2rem] text-foreground">{count}</p>
                <span aria-hidden="true" className={`mt-2 block h-0.5 rounded-full transition-colors ${statusFilter === tab.value ? "bg-gold" : "bg-transparent"}`} />
              </button>
            );
          })}
        </div>

        {/* Table */}
        <Card className="border-0 shadow-sm overflow-hidden">
          <CardContent className="p-0">
            {isLoading ? (
              <div className="divide-y">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-4 p-4">
                    <Skeleton className="h-9 w-9 rounded-full" />
                    <div className="flex-1">
                      <Skeleton className="h-4 w-32 mb-1" />
                      <Skeleton className="h-3 w-24" />
                    </div>
                    <Skeleton className="h-6 w-20 rounded-full" />
                    <Skeleton className="h-8 w-20" />
                  </div>
                ))}
              </div>
            ) : apps.length === 0 ? (
              <div className="flex flex-col items-center px-6 py-16 text-center">
                <span className="flex h-12 w-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <ClipboardList className="h-5 w-5" aria-hidden="true" />
                </span>
                <p className="mt-4 font-serif text-xl font-semibold text-foreground">{t("admin.admissions.noneFound")}</p>
                <p className="mt-1 max-w-sm text-sm text-muted-foreground">
                  {statusFilter !== "all"
                    ? t("admin.admissions.noneWithStatus", { status: STATUS_CONFIG[statusFilter] ? t(STATUS_CONFIG[statusFilter].label) : statusFilter })
                    : isOpen
                    ? t("admin.admissions.noneSubmitted")
                    : t("admin.admissions.noneClosedNext")}
                </p>
                {statusFilter === "all" && !isOpen && (
                  <Button className="mt-5 rounded-full" onClick={togglePublish} disabled={publishing}>
                    <Globe className="h-4 w-4 mr-2" aria-hidden="true" />
                    {t("admin.admissions.publishNow")}
                  </Button>
                )}
              </div>
            ) : (
              <>
              <ul className="sm:hidden divide-y divide-border/70" data-testid="admissions-cards">
                {apps.map((app) => (
                  <li key={app.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedApp(app)}
                      className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-muted/40"
                    >
                      <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-foreground/80">
                        {(app.applicantName || "?")[0].toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-foreground">{app.applicantName || t("admin.admissions.unknown")}</span>
                        <span className="block truncate text-xs text-muted-foreground">{app.programName || t("admin.admissions.generalAdmission")}</span>
                        <span className="mt-2 flex flex-wrap items-center gap-1.5">
                          <StatusBadge status={app.status} />
                          <FeeBadge app={app} testId="fee-badge-card" />
                        </span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
              <div className="hidden sm:block">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/30">
                    <TableHead className="font-semibold">{t("admin.admissions.applicant")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.admissions.program")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.admissions.statusCol")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.admissions.feeCol")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.admissions.quickActions")}</TableHead>
                    <TableHead className="font-semibold text-right">{t("admin.admissions.detailsCol")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {apps.map((app) => {
                    const nextStatus = getNextStatus(app.status);
                    return (
                      <TableRow
                        key={app.id}
                        className="hover:bg-muted/30 cursor-pointer"
                        onClick={() => setSelectedApp(app)}
                      >
                        <TableCell>
                          <div className="flex items-center gap-3">
                            <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center text-primary font-semibold text-xs shrink-0">
                              {(app.applicantName || "?")[0].toUpperCase()}
                            </div>
                            <span className="font-medium text-sm text-foreground">
                              {app.applicantName || t("admin.admissions.unknown")}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {app.programName || t("admin.admissions.generalAdmission")}
                        </TableCell>
                        <TableCell>
                          <StatusBadge status={app.status} />
                        </TableCell>
                        <TableCell>
                          <FeeBadge app={app} />
                        </TableCell>
                        <TableCell onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center gap-1">
                            {nextStatus && app.status !== "approved" && app.status !== "rejected" && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs"
                                onClick={() => handleStatusChange(app.id, nextStatus)}
                                disabled={updating}
                              >
                                {updating ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <ChevronRight className="h-3 w-3 mr-1" />
                                )}
                                {t(STATUS_CONFIG[nextStatus].label)}
                              </Button>
                            )}
                            {app.status !== "approved" && app.status !== "rejected" && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-7 text-xs text-destructive hover:text-destructive hover:bg-destructive/20"
                                onClick={() => handleStatusChange(app.id, "rejected")}
                                disabled={updating}
                              >
                                <XCircle className="h-3 w-3 mr-1" />
                                {t("admin.admissions.reject")}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 text-xs gap-1"
                            onClick={() => setSelectedApp(app)}
                          >
                            {t("admin.admissions.view")}
                            <ChevronRight className="h-3 w-3" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Detail Panel */}
      <ApplicationDetailPanel
        app={selectedApp}
        open={!!selectedApp}
        onClose={() => setSelectedApp(null)}
        onStatusChange={handleStatusChange}
        updating={updating}
        onChanged={(patch) => {
          setSelectedApp((prev) => (prev ? { ...prev, ...patch } : prev));
          queryClient.invalidateQueries({ queryKey: getListApplicationsQueryKey() });
        }}
      />
    </AdminLayout>
  );
}
