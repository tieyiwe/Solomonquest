import { pressable } from "@/lib/pressable";
import { useEffect, useRef, useState } from "react";
import { AdminLayout } from "@/components/layout/AdminLayout";
import {
  useListApplications,
  getListApplicationsQueryKey,
  useGetMySchool,
} from "@workspace/api-client-react";
import type { Application as BaseApplication } from "@workspace/api-client-react";
import { supabase } from "@/lib/supabase";
import { api, ApiError, formatMoney, type FeeStatus } from "@/lib/admissions";
import {
  AdmissionConfirmedDialog,
  type AdmissionResult,
  type AdmissionSummary,
  type CongratsEmailResult,
} from "@/components/admissions/AdmissionConfirmedDialog";
import { ScheduleOpening } from "@/components/waitlist/OpeningTime";
import { WAITLIST_KEY, type WaitlistResponse } from "@/lib/waitlist";
import { StudentDetailDialog } from "@/components/StudentDetailDialog";
import { AdmissionsBulkActions } from "@/components/admissions/AdmissionsBulkActions";
import { useBulkSelection } from "@/components/bulk/useBulkSelection";
import { BulkHeaderCheckbox, BulkRowCheckbox } from "@/components/bulk/BulkActionBar";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { BellRing, HeartHandshake } from "lucide-react";
import { SponsorContact } from "@/components/giving/SponsorContact";
import type { Sponsor } from "@/lib/giving";
import { AdmissionPaymentAdmin, AdmissionPaymentBadge, RefundsOwed } from "@/components/admissions/AdmissionPaymentAdmin";
import { admissionPaymentError, type AdminPayment } from "@/lib/admissionPayments";

/** The fee was paid by card while the admin was recording or waiving it: the text for that, else null. */
const paidByCard = (err: unknown): string | null => (err instanceof ApiError && err.code === "paid_by_card" ? admissionPaymentError(err.code) : null);
import { t } from "@/i18n";
import { LoadFailed } from "@/components/common/States";
import { formatDistance } from "@/i18n/format";

// Fee + approval-email fields GET /applications adds for admins.
type Application = BaseApplication & {
  feeStatus?: FeeStatus;
  feeAmountCents?: number | null;
  feeCurrency?: string | null;
  feePaidAt?: string | null;
  feeRefundedCents?: number | null;
  feeWaivedAt?: string | null;
  feeWaiverReason?: string | null;
  congratsEmailStatus?: "sent" | "failed" | null;
  congratsEmailSentAt?: string | null;
  congratsEmailError?: string | null;
  applicantEmail?: string | null;
  /** What must be paid to complete the admission (admission-payments.sql). */
  admissionPayment?: AdminPayment | null;
  /** Someone applied on their behalf and will pay a share of the tuition. */
  sponsor?: Sponsor | null;
  /** Applied without an account (apply-first-join.sql): the account is made on approval. */
  guestApplicant?: boolean;
  /** When the applicant proved they own applicantEmail (guest applications). */
  emailVerifiedAt?: string | null;
  /** The application form's questions and the applicant's answers, in the form's order. */
  answers?: { fieldId: string | null; question: string; type: string | null; value: string }[];
  /** The optional message from the apply page. */
  applicantMessage?: string | null;
  courseTitles?: string[];
  /** "enrollment": a stand-alone course enrollment from the school page (standalone-enrollment.sql). */
  kind?: "application" | "enrollment";
  enrollCourseId?: string | null;
  /** An enrollment without the prerequisite: "waiting" for the school, then "approved". */
  prerequisiteState?: "waiting" | "approved" | null;
};

function SponsoredBadge({ app }: { app: Application }) {
  if (!app.sponsor) return null;
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border border-primary/30 bg-primary/10 text-foreground" data-testid="sponsored-badge">
      <HeartHandshake className="h-3 w-3" aria-hidden="true" />
      {t("giving.admin.sponsoredBadge", { percent: app.sponsor.percent })}
    </span>
  );
}

/** "Course enrollment": no review, enrolled once it's paid. */
function EnrollmentBadge({ app }: { app: Application }) {
  if (app.kind !== "enrollment") return null;
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border border-gold/40 bg-gold/10 text-foreground" data-testid="enrollment-badge">
      <BookOpen className="h-3 w-3" aria-hidden="true" />
      {t("admin.admissions.enrollment.badge")}
    </span>
  );
}

/** An enrollment's status in its own words (it has no review steps). */
function enrollmentStatusText(app: Application): string {
  if (app.status === "approved") return t("admin.admissions.enrollment.enrolled");
  if (app.status === "rejected") return t("admin.admissions.enrollment.declined");
  if (app.prerequisiteState === "waiting") return t("admin.prerequisite.waiting");
  return app.feeStatus === "awaiting_payment" ? t("admin.admissions.enrollment.waiting") : t("admin.admissions.enrollment.notEnrolledYet");
}

/** A stored answer as the admin reads it (checkboxes are stored as "true"/"false"). */
function answerText(a: { type: string | null; value: string }): string {
  if (a.type === "checkbox" && (a.value === "true" || a.value === "false")) return a.value === "true" ? t("common.yes") : t("common.no");
  return a.type === "checkbox" ? a.value.split("\n").join(", ") : a.value;
}

interface StatusChangeOptions {
  /** Approve without the payment that completes the admission. */
  waivePayment?: boolean;
  waiveFee?: boolean;
  waiverReason?: string;
  /** The admin confirmed moving a student of another school to this one. */
  transferStudent?: boolean;
  /** The admin has spoken with the sponsor. */
  sponsorConfirmed?: boolean;
  /** The admin knows the student's address already has an account. */
  existingAccountConfirmed?: boolean;
  /** They haven't completed the prerequisite, and the school lets them in. */
  prerequisiteOverride?: boolean;
}

/** PATCH /applications/:id/status when approving. */
type StatusChangeResult = Application & {
  congratsEmail?: CongratsEmailResult | null;
  admission?: AdmissionSummary;
  profile?: AdmissionResult["profile"];
  tuition?: { outcome: string } | null;
  alreadyApproved?: boolean;
  /** Approved, but enrolled only once the payment arrives. */
  awaitingPayment?: boolean;
};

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

/** "Applied without an account · email verified" (guest applications). */
function GuestBadge({ app }: { app: Application }) {
  if (!app.guestApplicant) return null;
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border border-primary/25 bg-primary/5 text-primary" data-testid="guest-badge">
      <ShieldCheck className="h-3 w-3" aria-hidden="true" />
      {app.emailVerifiedAt ? t("admin.admissions.guest.verified") : t("admin.admissions.guest.label")}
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
  ShieldCheck,
  Landmark,
} from "lucide-react";
import { Link } from "wouter";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PrerequisiteAsk, prerequisiteMissing, type PrerequisiteMissing } from "@/components/admin/PrerequisiteFields";
import type { PublicPrerequisite } from "@/components/public/PrerequisiteNote";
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

// New applications arrive as "submitted": the same stage as "received".
function stageOf(status: string | null | undefined): string {
  const s = (status ?? "").toLowerCase();
  return s === "submitted" ? "received" : s;
}

function getNextStatus(current: string): string | null {
  const idx = STATUS_PIPELINE.indexOf(stageOf(current));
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
  onShowAdmission,
  keepOpen = () => false,
}: {
  app: Application | null;
  open: boolean;
  onClose: () => void;
  onStatusChange: (id: string, status: string, notes?: string, opts?: StatusChangeOptions) => void;
  updating: boolean;
  onChanged: (patch: Partial<Application>) => void;
  onShowAdmission: (id: string) => Promise<void>;
  /** A dialog opened over this panel is showing (or just closed): clicks in it mustn't close the panel. */
  keepOpen?: () => boolean;
}) {
  const [notes, setNotes] = useState("");
  const [waiveOpen, setWaiveOpen] = useState<null | "waive" | "approve">(null);
  const [waiverReason, setWaiverReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [receivedOpen, setReceivedOpen] = useState(false);
  const [receivedRef, setReceivedRef] = useState("");
  // What they still have to complete first; approving asks again, so a failed read says nothing here.
  const openId = app && app.status !== "approved" && app.status !== "rejected" ? app.id : null;
  const { data: summary } = useQuery({
    queryKey: ["application-prerequisite", openId, app?.prerequisiteState ?? null],
    queryFn: () => api<{ prerequisite?: PublicPrerequisite | null }>(`/applications/${openId}/summary`),
    enabled: !!openId,
  });
  const prerequisite = openId ? (summary?.prerequisite ?? null) : null;

  if (!app) return null;
  const feeUnpaid = app.feeStatus === "awaiting_payment";
  const enrolling = app.kind === "enrollment";
  // Approved already: the student is enrolled when the payment arrives.
  const awaiting = app.admissionPayment?.status === "due" && app.admissionPayment.accepted;
  const asksAfter = app.admissionPayment?.status === "due" && app.admissionPayment.when === "approval";

  const waiveOnly = async () => {
    setBusy(true);
    try {
      await api(`/applications/${app.id}/waive-fee`, { method: "POST", body: JSON.stringify({ reason: waiverReason }) });
      toast.success(t("admin.admissions.feeWaived"));
      onChanged({ feeStatus: "waived", feeWaivedAt: new Date().toISOString(), feeWaiverReason: waiverReason || null });
      setWaiveOpen(null);
    } catch (err) {
      toast.error(paidByCard(err) ?? ((err as Error).message || t("admin.admissions.waiveFailed")));
      if (paidByCard(err)) onChanged({ feeStatus: "paid", feePaidAt: new Date().toISOString() });
    } finally {
      setBusy(false);
    }
  };

  // A fee paid by Zelle outside the app (guests can't file a Zelle report): the school records it.
  const markReceived = async () => {
    setBusy(true);
    try {
      const r = await api<{ status?: string }>(`/applications/${app.id}/fee-received`, { method: "POST", body: JSON.stringify({ reference: receivedRef.trim() || undefined }) });
      toast.success(enrolling ? t("admin.admissions.enrollment.receivedDone") : t("admin.admissions.feeReceived.done"));
      onChanged({ feeStatus: "paid", feePaidAt: new Date().toISOString(), ...(r?.status ? { status: r.status } : {}) });
      setReceivedOpen(false);
    } catch (err) {
      toast.error(paidByCard(err) ?? ((err as Error).message || t("admin.admissions.feeReceived.failed")));
      if (paidByCard(err)) onChanged({ feeStatus: "paid", feePaidAt: new Date().toISOString() });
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
    <Sheet open={open} onOpenChange={(v) => { if (!v && !keepOpen()) onClose(); }}>
      <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{enrolling ? t("admin.admissions.enrollment.detailsTitle") : t("admin.admissions.details")}</SheetTitle>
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
              {app.applicantEmail && (
                <a href={`mailto:${app.applicantEmail}`} className="inline-flex min-h-6 items-center text-sm text-primary hover:underline break-all" data-testid="applicant-email">
                  {app.applicantEmail}
                </a>
              )}
              <p className="text-sm text-muted-foreground">{t("admin.admissions.applicationId", { id: app.id.slice(0, 8) })}</p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                {enrolling ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border" data-testid="enrollment-status">{enrollmentStatusText(app)}</span>
                ) : (
                  <StatusBadge status={app.status} />
                )}
                {(!app.admissionPayment || (app.feeStatus ?? "not_required") !== "not_required") && <FeeBadge app={app} />}
                <GuestBadge app={app} />
                <EnrollmentBadge app={app} />
                <SponsoredBadge app={app} />
                <AdmissionPaymentBadge payment={app.admissionPayment} applicationStatus={app.status} />
              </div>
            </div>
          </div>

          <Separator />

          {app.sponsor && <SponsorContact sponsor={app.sponsor} onChanged={(sponsor) => onChanged({ sponsor })} />}

          {/* Details */}
          <div className="space-y-4">
            <div>
              <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {enrolling ? t("admin.admissions.enrollment.course") : t("admin.admissions.programCourse")}
              </Label>
              <div className="mt-1.5 flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-muted-foreground" />
                <span className="text-sm">{app.programName || t("admin.admissions.generalAdmission")}</span>
              </div>
              {enrolling && app.prerequisiteState !== "waiting" && <p className="mt-1 text-xs text-muted-foreground">{t("admin.admissions.enrollment.explain")}</p>}
            </div>

            {(app.courseTitles?.length ?? 0) > 0 && app.programId && (
              <div>
                <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {t("admin.admissions.coursesChosen")}
                </Label>
                <p className="mt-1.5 text-sm">{app.courseTitles!.join(", ")}</p>
              </div>
            )}

            <div>
              <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t("admin.admissions.applicantId")}
              </Label>
              <div className="mt-1.5 flex items-center gap-2">
                <User className="h-4 w-4 text-muted-foreground" />
                {!app.applicantId && app.guestApplicant ? (
                  <span className="text-sm text-muted-foreground">{enrolling ? t("admin.admissions.enrollment.noAccountYet") : t("admin.admissions.guest.noAccountYet")}</span>
                ) : (
                  <span className="text-sm font-mono text-xs">
                    {app.applicantId || t("admin.admissions.notLinked")}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* What the applicant wrote: answers to the school's application questions, and their message */}
          {((app.answers?.length ?? 0) > 0 || app.applicantMessage) && (
            <div className="space-y-3" data-testid="application-answers">
              <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t("admin.admissions.answers")}
              </Label>
              <dl className="space-y-3">
                {(app.answers ?? []).map((a, i) => (
                  <div key={a.fieldId ?? `removed-${i}`} className="rounded-lg border bg-muted/20 px-3 py-2">
                    <dt className="text-xs font-medium text-muted-foreground">{a.question || t("admin.admissions.removedQuestion")}</dt>
                    <dd className="text-sm whitespace-pre-wrap break-words">{answerText(a) || "—"}</dd>
                  </div>
                ))}
                {app.applicantMessage && (
                  <div className="rounded-lg border bg-muted/20 px-3 py-2">
                    <dt className="text-xs font-medium text-muted-foreground">{t("admin.admissions.applicantMessage")}</dt>
                    <dd className="text-sm whitespace-pre-wrap break-words">{app.applicantMessage}</dd>
                  </div>
                )}
              </dl>
            </div>
          )}

          {prerequisite && !isApproved && !isRejected && (
            <div className="rounded-lg border border-warning/50 bg-warning/5 p-3 space-y-1" data-testid="prerequisite-panel">
              <p className="text-sm font-medium break-words">{t("admin.prerequisite.panelTitle", { name: prerequisite.name })}</p>
              <p className="text-xs text-muted-foreground">
                {t(!prerequisite.canApprove ? "admin.prerequisite.panelStrict" : app.prerequisiteState === "waiting" ? "admin.prerequisite.waitingBody" : "admin.prerequisite.panelBody")}
              </p>
            </div>
          )}

          {app.admissionPayment && !(isRejected && app.admissionPayment.status === "due") && (
            <AdmissionPaymentAdmin
              applicationId={app.id}
              applicationStatus={app.status}
              payment={app.admissionPayment}
              onChanged={(r) => onChanged({ admissionPayment: r.payment, ...(r.applicationStatus ? { status: r.applicationStatus } : {}) })}
            />
          )}

          {/* Application fee */}
          {app.feeStatus && app.feeStatus !== "not_required" && (
            <div className={`rounded-lg border p-3 space-y-2 ${feeUnpaid ? "border-warning/50 bg-warning/5" : ""}`} data-testid="fee-panel">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium flex items-center gap-1.5">
                  <CreditCard className="h-4 w-4 text-muted-foreground" /> {enrolling ? t("admin.admissions.enrollment.due") : t("admin.admissions.applicationFee")}
                  {app.feeAmountCents != null && <span className="text-muted-foreground font-normal">{formatMoney(app.feeAmountCents, app.feeCurrency)}</span>}
                </p>
                <FeeBadge app={app} />
              </div>
              {feeUnpaid && (
                <>
                  <p className="text-xs text-muted-foreground">
                    {enrolling ? t("admin.admissions.enrollment.notPaidYet") : t("admin.admissions.notPaidYet")}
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
                            {enrolling ? t("admin.admissions.enrollment.withoutPayment") : t("admin.admissions.waiveAndApprove")}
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
                  ) : receivedOpen ? (
                    <div className="space-y-2" data-testid="fee-received-form">
                      <Label htmlFor="adminadmissions-received-ref" className="text-xs">{t("admin.admissions.feeReceived.reference")}</Label>
                      <input
                        id="adminadmissions-received-ref"
                        className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                        maxLength={64}
                        value={receivedRef}
                        onChange={(e) => setReceivedRef(e.target.value)}
                        placeholder={app.id.slice(0, 8).toUpperCase()}
                      />
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" disabled={busy} onClick={markReceived}>
                          {busy && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                          {t("admin.admissions.feeReceived.confirm")}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setReceivedOpen(false)}>{t("common.cancel")}</Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => setWaiveOpen(enrolling ? "approve" : "waive")} data-testid={enrolling ? "enroll-without-payment" : undefined}>
                        {enrolling ? t("admin.admissions.enrollment.withoutPayment") : t("admin.admissions.waiveFee")}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setReceivedOpen(true)} data-testid="fee-received">
                        <Landmark className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />
                        {t("admin.admissions.feeReceived.button")}
                      </Button>
                    </div>
                  )}
                  {app.guestApplicant && (
                    <p className="text-xs text-muted-foreground">{t("admin.admissions.feeReceived.guestHint", { reference: app.id.slice(0, 8).toUpperCase() })}</p>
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
              {app.feeStatus === "paid" && !!app.feeRefundedCents && (
                <p className="text-xs text-muted-foreground" data-testid="fee-refunded">{t("admin.admissions.feeRefunded", { amount: formatMoney(app.feeRefundedCents, app.feeCurrency) })}</p>
              )}
            </div>
          )}

          {/* Status Pipeline (applications only: an enrollment has no review) */}
          {!enrolling && (
          <div>
            <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t("admin.admissions.statusProgress")}
            </Label>
            <div className="mt-3 flex items-center gap-1">
              {STATUS_PIPELINE.map((s, i) => {
                const currentIdx = STATUS_PIPELINE.indexOf(stageOf(app.status));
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
            <div className="flex justify-between gap-1 mt-1">
              {STATUS_PIPELINE.map((s, i) => {
                const cfg = STATUS_CONFIG[s];
                return (
                  <span key={s} className={`min-w-0 flex-1 text-xs text-muted-foreground [overflow-wrap:anywhere] ${i === 0 ? "text-left" : i === STATUS_PIPELINE.length - 1 ? "text-right" : "text-center"}`}>
                    {t(cfg.label)}
                  </span>
                );
              })}
            </div>
          </div>
          )}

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

          {/* An enrollment: enrol now (paid or free), enrol without payment, or decline */}
          {enrolling && !isApproved && !isRejected && (
            <div className="space-y-2" data-testid="enrollment-actions">
              {!feeUnpaid && (
                <Button className="w-full" onClick={() => onStatusChange(app.id, "approved", notes)} disabled={updating} data-testid="enroll-now">
                  {updating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  <CheckCircle2 className="mr-2 h-4 w-4" />
                  {app.prerequisiteState === "waiting" && prerequisite ? t("admin.prerequisite.letIn") : t("admin.admissions.enrollment.enrollNow")}
                </Button>
              )}
              <Button
                variant="outline"
                className="w-full border-destructive/30 text-destructive hover:bg-destructive/20"
                onClick={() => onStatusChange(app.id, "rejected", notes)}
                disabled={updating}
                data-testid="enrollment-decline"
              >
                <XCircle className="mr-2 h-4 w-4" />
                {t("admin.admissions.enrollment.decline")}
              </Button>
              {app.feeStatus === "paid" && <p className="text-xs text-muted-foreground">{t("admin.admissions.enrollment.refundHint")}</p>}
            </div>
          )}
          {enrolling && isApproved && (
            <div className="rounded-lg bg-success/10 border border-success/30 p-4 text-center" data-testid="enrollment-enrolled">
              <CheckCircle2 className="h-6 w-6 text-success mx-auto mb-1" />
              <p className="text-sm font-medium text-success">{t("admin.admissions.enrollment.enrolled")}</p>
              <p className="text-xs text-muted-foreground mt-1">{t("admin.admissions.enrollment.enrolledHint")}</p>
            </div>
          )}
          {enrolling && isRejected && (
            <div className="rounded-lg bg-destructive/10 border border-destructive/30 p-4 text-center">
              <XCircle className="h-6 w-6 text-destructive mx-auto mb-1" />
              <p className="text-sm font-medium text-destructive">{t("admin.admissions.enrollment.declined")}</p>
            </div>
          )}

          {/* Action Buttons */}
          {!enrolling && !isApproved && !isRejected && (
            <div className="space-y-2">
              {awaiting && (
                <Button variant="outline" className="w-full" onClick={() => onStatusChange(app.id, "under_review", notes)} disabled={updating} data-testid="take-back-approval">
                  {t("admissionPayments.admin.takeBack")}
                </Button>
              )}
              {nextStatus && !awaiting && (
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
              {!awaiting && <Button
                variant="outline"
                className="w-full border-success/30 text-success hover:bg-success/20"
                onClick={() => (feeUnpaid ? setWaiveOpen("approve") : onStatusChange(app.id, "approved", notes))}
                disabled={updating}
              >
                <CheckCircle2 className="mr-2 h-4 w-4" />
                {feeUnpaid ? t("admin.admissions.approveFeeUnpaid") : asksAfter ? t("admissionPayments.admin.approveAsk") : t("admin.admissions.approveApplication")}
              </Button>}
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

          {!enrolling && isApproved && (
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
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={resend} disabled={busy}>
                    {busy ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5 mr-1.5" />}
                    {t("admin.admissions.resendCongrats")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      setLoadingSummary(true);
                      try {
                        await onShowAdmission(app.id);
                      } finally {
                        setLoadingSummary(false);
                      }
                    }}
                    disabled={loadingSummary}
                  >
                    {loadingSummary ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <ClipboardList className="h-3.5 w-3.5 mr-1.5" />}
                    {t("admin.admissions.confirm.showSummary")}
                  </Button>
                </div>
              </div>
            </div>
          )}

          {!enrolling && isRejected && (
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
              <p className="text-xs text-muted-foreground" data-testid="reopen-hint">{t("admin.admissions.reopenHint")}</p>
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

  const { data: school, isError: schoolFailed, refetch: refetchSchool } = useGetMySchool();
  const isOpen = (school as any)?.applicationsOpen ?? false;

  const opensAt = ((school as { applicationsOpenAt?: string | null } | undefined)?.applicationsOpenAt) ?? null;
  // Who is waiting to be told (one e-mail each, the moment applications open).
  const { data: waitlist, refetch: refetchWaitlist } = useQuery<WaitlistResponse>({ queryKey: WAITLIST_KEY, queryFn: () => api<WaitlistResponse>("/admissions/waitlist") });
  const waiting = waitlist?.waiting ?? 0;
  const toTell = waitlist?.toTell ?? waiting;
  const [askOpen, setAskOpen] = useState(false);
  // Counted again now: somebody may have joined since this page was opened, and the e-mails can't be taken back.
  const wantOpen = async () => {
    setPublishing(true);
    const read = await refetchWaitlist();
    setPublishing(false);
    // Not known is not "nobody": opening would write to everyone who waits, unasked.
    if (read.isError) {
      toast.error(t("admin.admissions.toggleFailed"));
      return;
    }
    const now = read.data?.toTell ?? read.data?.waiting ?? 0;
    if (now > 0) setAskOpen(true);
    else void togglePublish();
  };

  const planOpening = async (at: string | null) => {
    if (!school?.id) return false;
    try {
      await api(`/schools/${school.id}`, { method: "PATCH", body: JSON.stringify({ applicationsOpenAt: at }) });
      toast.success(t(at ? "waitlist.schedule.savedToast" : "waitlist.schedule.cancelledToast"));
      return true;
    } catch (err) {
      toast.error((err as Error).message || t("admin.admissions.toggleFailed"));
      return false;
    } finally {
      await refetchSchool();
    }
  };

  const togglePublish = async () => {
    if (!school?.id) return;
    setPublishing(true);
    try {
      const res = await apiFetch(`/api/schools/${school.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ applicationsOpen: !isOpen }),
      });
      // A refused change used to show "live"/"closed" all the same.
      if (!res.ok) throw new Error(String(res.status));
      await refetchSchool();
      toast.success(isOpen ? t("admin.admissions.closed") : t("admin.admissions.live"));
      void queryClient.invalidateQueries({ queryKey: WAITLIST_KEY });
    } catch {
      toast.error(t("admin.admissions.toggleFailed"));
    } finally {
      setPublishing(false);
    }
  };

  // All of the school's applications (GET /applications has no status
  // filter); the tabs filter here, and the counts are over all of them.
  const { data: applications, isLoading, isError: applicationsFailed, refetch: refetchApplications } = useListApplications();
  const [updating, setUpdating] = useState(false);
  const [prerequisiteAsk, setPrerequisiteAsk] = useState<(PrerequisiteMissing & { id: string; notes?: string; opts?: StatusChangeOptions; student: string }) | null>(null);
  // After an approval: the confirmation dialog, and the student it opens.
  const [admitted, setAdmitted] = useState<AdmissionResult | null>(null);
  const [admittedOpen, setAdmittedOpenState] = useState(false);
  // The dialogs below open over the application panel. Closing one (a click
  // or the focus going back) reads as "outside the panel" to it, so the
  // panel ignores close requests while they're open and just after.
  const holdPanelUntil = useRef(0);
  const setAdmittedOpen = (v: boolean) => {
    if (!v) holdPanelUntil.current = Date.now() + 500;
    setAdmittedOpenState(v);
  };
  const [viewStudentId, setViewStudentId] = useState<string | null>(null);
  // A student of another school: confirm moving them before approving.
  const [sponsorAsk, setSponsorAsk] = useState<null | { code: "sponsor_unconfirmed" | "sponsored_account_exists" | "account_other_name"; accountName?: string; id: string; notes?: string; opts?: StatusChangeOptions; app?: Application }>(null);
  const [paymentAsk, setPaymentAsk] = useState<null | { code: "payment_unpaid" | "payment_returned"; id: string; notes?: string; opts?: StatusChangeOptions }>(null);
  const [transferAsk, setTransferAsk] = useState<null | { id: string; notes?: string; opts?: StatusChangeOptions; name: string }>(null);

  const syncEmailToPanel = (applicationId: string, r: AdmissionResult) => {
    const e = r.congratsEmail;
    const status = e?.status ?? r.admission.email.status;
    setSelectedApp((prev) =>
      prev && prev.id === applicationId
        ? {
            ...prev,
            congratsEmailStatus: status ?? prev.congratsEmailStatus,
            congratsEmailError: status === "failed" ? e?.error ?? r.admission.email.error ?? null : null,
            congratsEmailSentAt: r.admission.email.sentAt ?? prev.congratsEmailSentAt,
          }
        : prev
    );
  };

  const showAdmission = async (id: string) => {
    try {
      const { admission } = await api<{ admission: AdmissionSummary }>(`/applications/${id}/admission`);
      setAdmitted({ admission });
      setAdmittedOpen(true);
    } catch (err) {
      toast.error((err as Error).message || t("admin.admissions.confirm.summaryFailed"));
    }
  };

  // PATCH /applications/:id/status directly (not the generated hook) so the
  // fee gate's 409 code and the approval email result come through.
  const handleStatusChange = async (id: string, status: string, notes?: string, opts?: StatusChangeOptions) => {
    setUpdating(true);
    try {
      const result = await api<StatusChangeResult>(
        `/applications/${id}/status`,
        {
          method: "PATCH",
          body: JSON.stringify({
            status,
            ...(notes ? { notes } : {}),
            ...(opts?.waiveFee ? { waiveFee: true, waiverReason: opts.waiverReason } : {}),
            ...(opts?.waivePayment ? { waivePayment: true } : {}),
            ...(opts?.transferStudent ? { transferStudent: true } : {}),
            ...(opts?.sponsorConfirmed ? { sponsorConfirmed: true } : {}),
            ...(opts?.existingAccountConfirmed ? { existingAccountConfirmed: true } : {}),
            ...(opts?.prerequisiteOverride ? { prerequisiteOverride: true } : {}),
          }),
        }
      );
      if (status === "approved" && result.admission) {
        // What just happened, with the follow-ups (copy link, resend, preview).
        setAdmitted({
          admission: result.admission,
          congratsEmail: result.congratsEmail ?? null,
          profile: result.profile ?? null,
          tuitionOutcome: result.tuition?.outcome ?? null,
          alreadyApproved: result.alreadyApproved === true,
        });
        setAdmittedOpen(true);
      }
      const wasEnrollment = (applications as Application[] | undefined)?.find((a) => a.id === id)?.kind === "enrollment";
      if (wasEnrollment) {
        toast.success(result.awaitingPayment ? t("admin.prerequisite.allowedToast") : status === "approved" ? t("admin.admissions.enrollment.enrolledToast") : t("admin.admissions.enrollment.declinedToast"));
      } else if (result.awaitingPayment) {
        toast.success(t("admissionPayments.admin.approvedWaiting", { amount: formatMoney(result.admissionPayment?.amountCents ?? 0, result.admissionPayment?.currency) }));
      } else if (status === "approved" && result.congratsEmail?.status === "failed") {
        toast.warning(t("admin.admissions.approvedEmailFailed"), {
          description: t("admin.admissions.openToResend"),
        });
      } else if (status === "approved") {
        toast.success(t("admin.admissions.approvedToast"));
      } else {
        toast.success(t("admin.admissions.statusUpdated", { status: STATUS_CONFIG[status] ? t(STATUS_CONFIG[status].label) : status }));
      }
      queryClient.invalidateQueries({ queryKey: getListApplicationsQueryKey() });
      queryClient.invalidateQueries({ queryKey: ["admission-refunds"] });
      if (selectedApp?.id === id) {
        setSelectedApp((prev) =>
          prev
            ? {
                ...prev,
                status: result.awaitingPayment ? result.status : status,
                admissionPayment: result.admissionPayment !== undefined ? result.admissionPayment : prev.admissionPayment,
                feeStatus: (result.feeStatus as FeeStatus | undefined) ?? prev.feeStatus,
                feeAmountCents: result.feeAmountCents ?? prev.feeAmountCents,
                feeCurrency: result.feeCurrency ?? prev.feeCurrency,
                prerequisiteState: result.prerequisiteState !== undefined ? result.prerequisiteState : prev.prerequisiteState,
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
      const missing = err instanceof ApiError ? prerequisiteMissing(err.body) : null;
      if (missing) {
        setPrerequisiteAsk({ ...missing, id, notes, opts, student: (applications as Application[] | undefined)?.find((a) => a.id === id)?.applicantName || t("admin.admissions.confirm.theStudent") });
      } else if (err instanceof ApiError && err.code === "fee_unpaid") {
        toast.error(t("admin.admissions.feeUnpaid"), { description: t("admin.admissions.feeUnpaidDesc") });
        const app = (applications as Application[] | undefined)?.find((a) => a.id === id);
        if (app) setSelectedApp(app);
      } else if (err instanceof ApiError && (err.code === "payment_unpaid" || err.code === "payment_returned")) {
        setPaymentAsk({ code: err.code, id, notes, opts });
      } else if (err instanceof ApiError && err.code === "payment_refund_open") {
        toast.error(t("admissionPayments.errors.payment_refund_open"));
      } else if (err instanceof ApiError && err.code === "applicant_in_other_school") {
        const app = (applications as Application[] | undefined)?.find((a) => a.id === id);
        setTransferAsk({ id, notes, opts, name: app?.applicantName || t("admin.admissions.confirm.theStudent") });
      } else if (err instanceof ApiError && (err.code === "sponsor_unconfirmed" || err.code === "sponsored_account_exists" || err.code === "account_other_name")) {
        setSponsorAsk({ code: err.code, accountName: (err.body as { accountName?: string } | null)?.accountName, id, notes, opts, app: (applications as Application[] | undefined)?.find((a) => a.id === id) });
      } else if (err instanceof ApiError && (err.code === "applicant_is_staff_elsewhere" || err.code === "application_rejected" || err.code === "platform_account" || err.code === "applicant_missing" || err.code === "already_approved" || err.code === "program_deleted" || err.code === "program_gone" || err.code === "account_create_failed")) {
        toast.error(t(`admin.admissions.blocked.${err.code}`));
      } else {
        toast.error((err as Error).message || t("admin.admissions.updateFailed"));
      }
    } finally {
      setUpdating(false);
    }
  };

  const allApps = (applications ?? []) as Application[];
  const apps = statusFilter === "all" ? allApps : allApps.filter((a) => stageOf(a.status) === statusFilter);
  const selection = useBulkSelection(apps.map((a) => a.id));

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
    all: allApps.length,
    received: allApps.filter((a) => stageOf(a.status) === "received").length,
    under_review: allApps.filter((a) => a.status === "under_review").length,
    finalizing: allApps.filter((a) => a.status === "finalizing").length,
    approved: allApps.filter((a) => a.status === "approved").length,
    rejected: allApps.filter((a) => a.status === "rejected").length,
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
            <p className="mt-2 text-sm text-muted-foreground" data-testid="walk-in-hint">
              {t("admin.admissions.walkIn")}{" "}
              <Link href="/dashboard/admin/users?tab=students" className="font-medium text-foreground underline underline-offset-4 decoration-gold/70 hover:decoration-foreground">
                {t("admin.admissions.walkInLink")}
              </Link>
            </p>
          </div>
          <div className="flex flex-col items-start gap-1.5 lg:items-end">
            <div className="flex flex-wrap gap-2 lg:justify-end">
            <Button asChild variant="outline" className="h-auto min-h-9 max-w-full whitespace-normal rounded-full py-1.5 text-left">
              <Link href="/dashboard/admin/admissions/waitlist" data-testid="waitlist-link">
                <BellRing className="h-4 w-4 mr-2" />
                {t("waitlist.admin.title")}
                {waiting > 0 && <span className="ml-2 rounded-full bg-gold-fill/20 px-1.5 text-xs tabular-nums">{waiting}</span>}
              </Link>
            </Button>
            <Button asChild variant="outline" className="h-auto min-h-9 max-w-full whitespace-normal rounded-full py-1.5 text-left">
              <Link href="/dashboard/admin/admissions/settings">
                <Settings2 className="h-4 w-4 mr-2" />
                {t("admin.admissions.settings")}
              </Link>
            </Button>
            {school && <Button
              onClick={() => void (isOpen ? togglePublish() : wantOpen())}
              disabled={publishing}
              variant={isOpen ? "outline" : "default"}
              className="h-auto min-h-9 max-w-full whitespace-normal rounded-full py-1.5 text-left"
            >
              {publishing ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : isOpen ? (
                <Lock className="h-4 w-4 mr-2" />
              ) : (
                <Globe className="h-4 w-4 mr-2" />
              )}
              {isOpen ? t("admin.admissions.closeApplications") : t("admin.admissions.publishNow")}
            </Button>}
            </div>
            {/* Not read is not "closed". */}
            {!school && schoolFailed && <LoadFailed onRetry={() => void refetchSchool()} />}
            {school && <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${isOpen ? "text-success" : "text-muted-foreground"}`}>
              <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${isOpen ? "bg-success" : "bg-muted-foreground/50"}`} />
              {isOpen ? t("admin.admissions.isLive") : t("admin.admissions.isClosed")}
            </span>}
          </div>
        </div>

        {school && !isOpen && <ScheduleOpening opensAt={opensAt} onSave={planOpening} />}
        <AlertDialog open={askOpen} onOpenChange={setAskOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("waitlist.admin.openTitle")}</AlertDialogTitle>
              <AlertDialogDescription>{t("waitlist.admin.openBody", { count: toTell })}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction onClick={() => void togglePublish()}>{t("waitlist.admin.openConfirm")}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <RefundsOwed />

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
                <p className="sq-numeral mt-1.5 sm:mt-2 text-[1.6rem] sm:text-[2rem] text-foreground">{applications ? count : "—"}</p>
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
            ) : applicationsFailed && !applications ? (
              <LoadFailed className="m-4" onRetry={() => void refetchApplications()} />
            ) : apps.length === 0 ? (
              <div className="flex flex-col items-center px-6 py-16 text-center">
                <span className="flex h-12 w-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <ClipboardList className="h-5 w-5" aria-hidden="true" />
                </span>
                <p className="mt-4 font-serif text-xl font-semibold text-foreground">{t("admin.admissions.noneFound")}</p>
                <p className="mt-1 max-w-sm text-sm text-muted-foreground">
                  {statusFilter !== "all"
                    ? t("admin.admissions.noneWithStatus", { status: STATUS_CONFIG[statusFilter] ? t(STATUS_CONFIG[statusFilter].label) : statusFilter })
                    : isOpen || !school
                    ? t("admin.admissions.noneSubmitted")
                    : t("admin.admissions.noneClosedNext")}
                </p>
                {statusFilter === "all" && school && !isOpen && (
                  <Button className="mt-5 rounded-full" onClick={() => void wantOpen()} disabled={publishing}>
                    <Globe className="h-4 w-4 mr-2" aria-hidden="true" />
                    {t("admin.admissions.publishNow")}
                  </Button>
                )}
              </div>
            ) : (
              <>
              <label className="sm:hidden flex items-center gap-3 border-b px-4 py-2.5 text-sm text-muted-foreground">
                <BulkHeaderCheckbox selection={selection} />
                {t("bulk.bar.selectAllShown")}
              </label>
              <ul className="sm:hidden divide-y divide-border/70" data-testid="admissions-cards">
                {apps.map((app) => (
                  <li key={app.id} className="flex items-center pl-4">
                    <BulkRowCheckbox selection={selection} id={app.id} name={app.applicantName || t("admin.admissions.unknown")} />
                    <button
                      type="button"
                      onClick={() => setSelectedApp(app)}
                      className="flex min-w-0 flex-1 items-center gap-3 px-3 py-3.5 text-left hover:bg-muted/40"
                    >
                      <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-foreground/80">
                        {(app.applicantName || "?")[0].toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-foreground">{app.applicantName || t("admin.admissions.unknown")}</span>
                        <span className="block truncate text-xs text-muted-foreground">{app.programName || t("admin.admissions.generalAdmission")}</span>
                        <span className="mt-2 flex flex-wrap items-center gap-1.5">
                          {app.kind === "enrollment" ? (
                            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium border">{enrollmentStatusText(app)}</span>
                          ) : (
                            <StatusBadge status={app.status} />
                          )}
                          {(!app.admissionPayment || (app.feeStatus ?? "not_required") !== "not_required") && <FeeBadge app={app} testId="fee-badge-card" />}
                          <GuestBadge app={app} />
                          <EnrollmentBadge app={app} />
                          <SponsoredBadge app={app} />
                          <AdmissionPaymentBadge payment={app.admissionPayment} applicationStatus={app.status} />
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
                    <TableHead className="w-10"><BulkHeaderCheckbox selection={selection} /></TableHead>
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
                        data-state={selection.isSelected(app.id) ? "selected" : undefined}
                      >
                        <TableCell className="w-10" onClick={(e) => e.stopPropagation()}>
                          <BulkRowCheckbox selection={selection} id={app.id} name={app.applicantName || t("admin.admissions.unknown")} />
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-3">
                            <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center text-primary font-semibold text-xs shrink-0">
                              {(app.applicantName || "?")[0].toUpperCase()}
                            </div>
                            <span className="min-w-0">
                              <span {...pressable(() => setSelectedApp(app))} className="block rounded font-medium text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                                {app.applicantName || t("admin.admissions.unknown")}
                              </span>
                              {(app.guestApplicant || app.sponsor || app.kind === "enrollment") && (
                                <span className="mt-0.5 flex flex-wrap gap-1">
                                  <GuestBadge app={app} />
                                  <EnrollmentBadge app={app} />
                <SponsoredBadge app={app} />
                                </span>
                              )}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {app.programName || t("admin.admissions.generalAdmission")}
                        </TableCell>
                        <TableCell>
                          {app.kind === "enrollment" ? (
                            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium border">{enrollmentStatusText(app)}</span>
                          ) : (
                            <StatusBadge status={app.status} />
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col items-start gap-1">
                            {(!app.admissionPayment || (app.feeStatus ?? "not_required") !== "not_required") && <FeeBadge app={app} />}
                            <AdmissionPaymentBadge payment={app.admissionPayment} applicationStatus={app.status} />
                          </div>
                        </TableCell>
                        <TableCell onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center gap-1">
                            {nextStatus && app.kind !== "enrollment" && !(app.admissionPayment?.status === "due" && app.admissionPayment.accepted) && app.status !== "approved" && app.status !== "rejected" && (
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
        <AdmissionsBulkActions
          apps={apps}
          selection={selection}
          onFinished={() => {
            queryClient.invalidateQueries({ queryKey: getListApplicationsQueryKey() });
            // Declining several at once can leave money to send back, like declining one.
            queryClient.invalidateQueries({ queryKey: ["admission-refunds"] });
          }}
        />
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
        onShowAdmission={showAdmission}
        keepOpen={() => admittedOpen || !!viewStudentId || !!transferAsk || !!sponsorAsk || !!paymentAsk || !!prerequisiteAsk || Date.now() < holdPanelUntil.current}
      />

      <AdmissionConfirmedDialog
        result={admitted}
        open={admittedOpen}
        onOpenChange={setAdmittedOpen}
        onUpdated={(r) => {
          setAdmitted(r);
          syncEmailToPanel(r.admission.applicationId, r);
          queryClient.invalidateQueries({ queryKey: getListApplicationsQueryKey() });
        }}
        onViewStudent={(studentId) => {
          setAdmittedOpen(false);
          setViewStudentId(studentId);
        }}
      />
      <StudentDetailDialog
        studentId={viewStudentId}
        open={!!viewStudentId}
        onOpenChange={(v) => {
          if (!v) {
            holdPanelUntil.current = Date.now() + 500;
            setViewStudentId(null);
          }
        }}
      />

      <AlertDialog
        open={!!sponsorAsk}
        onOpenChange={(v) => {
          if (!v) {
            holdPanelUntil.current = Date.now() + 500;
            setSponsorAsk(null);
          }
        }}
      >
        <AlertDialogContent data-testid="sponsor-ask">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-serif text-xl font-medium">{sponsorAsk && t(`giving.ask.${sponsorAsk.code}.title`)}</AlertDialogTitle>
            <AlertDialogDescription>
              {sponsorAsk && t(`giving.ask.${sponsorAsk.code}.body`, {
                sponsor: sponsorAsk.app?.sponsor ? `${sponsorAsk.app.sponsor.firstName} ${sponsorAsk.app.sponsor.lastName}` : "",
                phone: sponsorAsk.app?.sponsor?.phone ?? "",
                email: sponsorAsk.app?.sponsor?.email ?? "",
                student: sponsorAsk.app?.applicantName ?? "",
                account: sponsorAsk.accountName ?? "",
                studentEmail: sponsorAsk.app?.applicantEmail ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const ask = sponsorAsk;
                holdPanelUntil.current = Date.now() + 500;
                setSponsorAsk(null);
                if (ask) handleStatusChange(ask.id, "approved", ask.notes, { ...ask.opts, ...(ask.code === "sponsor_unconfirmed" ? { sponsorConfirmed: true } : { existingAccountConfirmed: true }) });
              }}
            >
              {sponsorAsk && t(`giving.ask.${sponsorAsk.code}.confirm`)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <PrerequisiteAsk
        ask={prerequisiteAsk}
        student={prerequisiteAsk?.student ?? ""}
        onClose={() => {
          holdPanelUntil.current = Date.now() + 500;
          setPrerequisiteAsk(null);
        }}
        onLetIn={() => {
          const ask = prerequisiteAsk;
          holdPanelUntil.current = Date.now() + 500;
          setPrerequisiteAsk(null);
          if (ask) handleStatusChange(ask.id, "approved", ask.notes, { ...ask.opts, prerequisiteOverride: true });
        }}
      />

      <AlertDialog
        open={!!paymentAsk}
        onOpenChange={(v) => {
          if (!v) {
            holdPanelUntil.current = Date.now() + 500;
            setPaymentAsk(null);
          }
        }}
      >
        <AlertDialogContent data-testid="payment-ask">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-serif text-xl font-medium">{paymentAsk && t(`admissionPayments.admin.ask.${paymentAsk.code}.title`)}</AlertDialogTitle>
            <AlertDialogDescription>{paymentAsk && t(`admissionPayments.admin.ask.${paymentAsk.code}.body`)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const ask = paymentAsk;
                holdPanelUntil.current = Date.now() + 500;
                setPaymentAsk(null);
                if (ask) handleStatusChange(ask.id, "approved", ask.notes, { ...ask.opts, waivePayment: true });
              }}
            >
              {t("admissionPayments.admin.ask.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={!!transferAsk}
        onOpenChange={(v) => {
          if (!v) {
            holdPanelUntil.current = Date.now() + 500;
            setTransferAsk(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="font-serif text-xl font-medium">{t("admin.admissions.transfer.title", { name: transferAsk?.name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t("admin.admissions.transfer.body")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const ask = transferAsk;
                holdPanelUntil.current = Date.now() + 500;
                setTransferAsk(null);
                if (ask) handleStatusChange(ask.id, "approved", ask.notes, { ...ask.opts, transferStudent: true });
              }}
            >
              {t("admin.admissions.transfer.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminLayout>
  );
}
