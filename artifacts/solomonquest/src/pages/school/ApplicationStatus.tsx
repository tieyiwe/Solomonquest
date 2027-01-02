import { StillConfirming } from "@/components/payments/StillConfirming";
import { useCallback, useEffect, useRef, useState } from "react";
import { dropReturnParam } from "@/lib/returnParam";
import { paymentCodeMessage } from "@/lib/paymentErrors";
import { Link, useParams, useSearch } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { SchoolShell } from "@/components/public/SchoolTheme";
import { getGetMeQueryKey, getGetSchoolBySlugQueryKey, useGetSchoolBySlug } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { AlertCircle, CheckCircle2, Clock, CreditCard, Layers, Loader2, XCircle } from "lucide-react";
import { AdmissionPaymentPanel } from "@/components/admissions/AdmissionPaymentPanel";
import { api, ApiError, type ApplicationSummary } from "@/lib/admissions";
import { installmentText, priceText } from "@/components/admissions/pricingText";
import { t } from "@/i18n";
import { useAuth } from "@/contexts/AuthContext";
import { dashboardPathForRole } from "@/lib/roleHome";
import { formatMoneyCents } from "@/i18n/format";
import { ZellePayPanel } from "@/components/payments/zelle/ZellePayPanel";

// Labels are schoolSite.status.statuses.<status>, translated at render.
const STATUS_TEXT: Record<string, { tone: string; icon: React.ElementType }> = {
  submitted: { tone: "text-primary", icon: Clock },
  received: { tone: "text-primary", icon: Clock },
  under_review: { tone: "text-primary", icon: Clock },
  finalizing: { tone: "text-primary", icon: Clock },
  approved: { tone: "text-success", icon: CheckCircle2 },
  rejected: { tone: "text-destructive", icon: XCircle },
};

/**
 * An applicant's own application: status, program and price, and the
 * application fee with "Pay now" while it's unpaid. Stripe Checkout returns
 * here (?checkout=success|cancelled).
 */
export default function ApplicationStatus() {
  const params = useParams<{ id: string }>();
  const id = params.id ?? "";
  const { user } = useAuth();
  // An admin opening an applicant's status page goes back to their own dashboard.
  const role = (user as { role?: string | null } | null)?.role ?? null;
  const dashboardPath = dashboardPathForRole(role);
  const search = useSearch();
  const queryClient = useQueryClient();
  const [paying, setPaying] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const handledReturn = useRef(false);

  const {
    data: app,
    isLoading,
    isError,
    error,
    isFetching,
    refetch,
  } = useQuery<ApplicationSummary>({
    queryKey: ["application-summary", id],
    queryFn: () => api<ApplicationSummary>(`/applications/${id}/summary`),
    enabled: !!id,
    retry: false,
  });
  const payCall = useCallback(async (what: "terms" | "checkout" | "confirm") => {
    const paths = { terms: `/applications/${id}/admission-payment/terms`, checkout: `/applications/${id}/admission-payment/checkout`, confirm: `/applications/${id}/admission-payment/confirm` };
    try {
      return { ok: true, body: await api<Record<string, never>>(paths[what], { method: "POST" }) };
    } catch (err) {
      if (err instanceof ApiError) return { ok: false, body: err.body };
      throw err;
    }
  }, [id]);
  const refresh = useCallback(async () => {
    await queryClient.cancelQueries({ queryKey: ["application-summary", id] });
    await queryClient.invalidateQueries({ queryKey: ["application-summary", id] });
  }, [queryClient, id]);
  // The school's public record, for its logo and colours on this page.
  const schoolSlug = app?.schoolSlug ?? "";
  const { data: schoolData } = useGetSchoolBySlug(schoolSlug, {
    query: { queryKey: getGetSchoolBySlugQueryKey(schoolSlug), enabled: !!schoolSlug },
  });
  const schoolRecord = (schoolData ??
    (app ? { name: app.schoolName ?? t("schoolSite.status.yourSchool"), slug: app.schoolSlug } : null)) as
    | (Record<string, unknown> & { name?: string; slug?: string })
    | null;

  // Approved since the profile was loaded: the account is a student now, so
  // reload it (their dashboard link and access depend on it).
  const approvedNow = app?.status === "approved";
  useEffect(() => {
    if (approvedNow && !role) queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
  }, [approvedNow, role, queryClient]);

  // Back from Stripe: ask the server to check the session (the webhook may
  // not have arrived yet), then poll briefly until it reads "paid".
  useEffect(() => {
    if (handledReturn.current) return;
    const checkout = new URLSearchParams(search).get("checkout");
    if (!checkout) return;
    handledReturn.current = true;
    if (checkout === "cancelled") {
      toast.info(t("schoolSite.status.cancelledToast"));
      dropReturnParam("checkout");
      return;
    }
    if (checkout !== "success") return;
    setConfirming(true);
    let tries = 0;
    const tick = async () => {
      tries++;
      try {
        const r = await api<{ feeStatus: string }>(`/applications/${id}/fee-checkout/confirm`, { method: "POST" });
        // The page's first load may still be in flight with the pre-payment
        // status; an invalidate would just reuse it. Cancel it, then reload.
        await queryClient.cancelQueries({ queryKey: ["application-summary", id] });
        await queryClient.invalidateQueries({ queryKey: ["application-summary", id] });
        if (r.feeStatus === "paid" || tries >= 5) {
          setConfirming(false);
          if (r.feeStatus === "paid") { toast.success(t("schoolSite.status.paidToast")); dropReturnParam("checkout"); }
          else setUnconfirmed(true);
          return;
        }
      } catch {
        if (tries >= 5) {
          setConfirming(false);
          setUnconfirmed(true);
          return;
        }
      }
      setTimeout(tick, 2000);
    };
    tick();
  }, [search, id, queryClient]);

  const payNow = async () => {
    setPaying(true);
    try {
      const { url } = await api<{ url: string | null }>(`/applications/${id}/fee-checkout`, { method: "POST" });
      if (url) {
        window.location.href = url;
        return;
      }
      toast.error(t("schoolSite.status.openFailedRetry"));
    } catch (err: any) {
      toast.error(paymentCodeMessage(err?.code) ?? (err?.message || t("schoolSite.status.openFailed")));
    } finally {
      setPaying(false);
    }
  };

  if (isLoading) {
    return (
      <PublicLayout>
        <div className="container mx-auto px-4 py-12 max-w-2xl space-y-4">
          <Skeleton className="h-10 w-2/3" />
          <Skeleton className="h-40 w-full rounded-xl" />
        </div>
      </PublicLayout>
    );
  }

  // No answer, or a busy or failing server: the application is still there.
  const errStatus = error instanceof ApiError ? error.status : null;
  if (isError && !app && (errStatus === null || errStatus === 429 || errStatus >= 500)) {
    return (
      <PublicLayout>
        <div className="container mx-auto px-4 py-24 text-center max-w-md" data-testid="status-unreachable">
          <AlertCircle className="h-10 w-10 text-muted-foreground mx-auto mb-3" />
          <h1 className="text-xl font-bold mb-2">{t("schoolSite.guestStatus.unreachableTitle")}</h1>
          <p className="text-muted-foreground mb-6" role="alert">{t("schoolSite.guestStatus.unreachableBody")}</p>
          <Button variant="outline" disabled={isFetching} onClick={() => void refetch()}>{t("common.retry")}</Button>
        </div>
      </PublicLayout>
    );
  }

  if (isError || !app) {
    return (
      <PublicLayout>
        <div className="container mx-auto px-4 py-24 text-center max-w-md">
          <AlertCircle className="h-10 w-10 text-muted-foreground mx-auto mb-3" />
          <h1 className="text-xl font-bold mb-2">{t("schoolSite.status.notFoundTitle")}</h1>
          <p className="text-muted-foreground mb-6">
            {(error as Error)?.message || t("schoolSite.status.notFoundBody")}
          </p>
          <Button asChild variant="outline">
            <Link href={dashboardPath}>{t("schoolSite.status.goToDashboard")}</Link>
          </Button>
        </div>
      </PublicLayout>
    );
  }

  const statusKey = STATUS_TEXT[app.status] ? app.status : "submitted";
  const st = STATUS_TEXT[statusKey];
  const StatusIcon = st.icon;
  const fee = app.fee;
  // A stand-alone course enrollment: no review, enrolled once it's paid.
  const enrolling = app.kind === "enrollment";
  const statusLabel = enrolling
    ? t(statusKey === "approved" ? "schoolSite.enroll.statuses.enrolled" : statusKey === "rejected" ? "schoolSite.enroll.statuses.declined" : app.enrollment?.waitingApproval ? "schoolSite.prerequisite.waiting" : "schoolSite.enroll.statuses.pending")
    : t(`schoolSite.status.statuses.${statusKey}`);
  const feeAmount = fee.amountCents != null ? formatMoneyCents(fee.amountCents, fee.currency ?? undefined) : null;
  // Card checkout unless the server says only Zelle is available.
  const cardOk = app.paymentOptions ? app.paymentOptions.card || !app.paymentOptions.zelle : true;

  return (
    <SchoolShell school={schoolRecord}>
      <div className="container mx-auto px-4 py-10 sm:py-14 max-w-2xl space-y-5">
        <div className="pb-3">
          <p className="sq-eyebrow text-ink-soft">{enrolling ? t("schoolSite.enroll.statusEyebrow") : t("schoolSite.status.eyebrow")}</p>
          <h1 className="sq-h2 mt-3 text-[color:var(--school-heading)] break-words">{app.schoolName ?? t("schoolSite.status.theSchool")}</h1>
        </div>

        <Card>
          <CardContent className="p-5 flex items-center gap-3">
            <StatusIcon className={`h-6 w-6 shrink-0 ${st.tone}`} />
            <div className="min-w-0 break-words [overflow-wrap:anywhere]">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">{enrolling ? t("schoolSite.enroll.statusLabel") : t("schoolSite.status.label")}</p>
              <p className={`text-lg font-semibold ${st.tone}`} data-testid="application-status">
                {statusLabel}
              </p>
            </div>
          </CardContent>
        </Card>

        {enrolling && (
          <p className="text-sm text-muted-foreground px-1" data-testid="enrollment-note">
            {statusKey === "approved"
              ? t("schoolSite.enroll.statusEnrolledSignedIn", { course: app.enrollment?.course?.title ?? "" })
              : statusKey === "rejected"
                ? t("schoolSite.enroll.statusDeclined", { school: app.schoolName ?? "" })
                : app.enrollment?.waitingApproval ? t("schoolSite.prerequisite.waitingBody", { school: app.schoolName ?? "", course: app.enrollment?.course?.title ?? "", name: app.enrollment?.prerequisite?.name ?? "" }) : t("schoolSite.enroll.statusPending", { course: app.enrollment?.course?.title ?? "" })}
          </p>
        )}

        {(app.programClosed || app.noLongerAvailable) && (
          <Card className="border-warning/50" role="status" data-testid="program-closed">
            <CardContent className="p-5 text-sm text-foreground">{t(app.noLongerAvailable ? "schoolSite.status.noLongerAvailable" : "schoolSite.status.programClosed")}</CardContent>
          </Card>
        )}

        {app.admissionPayment && !(app.programClosed && app.admissionPayment.status === "due" && !app.admissionPayment.payable) && (
          <AdmissionPaymentPanel payment={app.admissionPayment} applicationStatus={app.status} school={app.schoolName ?? t("schoolSite.status.theSchool")} student={[user?.firstName, user?.lastName].filter(Boolean).join(" ")} call={payCall} refresh={refresh} />
        )}

        {/* Rejected / declined: nothing is asked for any more (the API refuses a checkout). */}
        {fee.status !== "not_required" && !((app.status === "rejected" || app.programClosed || app.noLongerAvailable) && fee.status === "awaiting_payment") && (
          <Card className={fee.status === "awaiting_payment" ? "border-warning/50" : ""} data-testid="fee-card">
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <CreditCard className="h-4 w-4 text-primary" />
                {enrolling ? t("schoolSite.enroll.dueToEnroll") : t("schoolSite.apply.applicationFee")}
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0 space-y-3">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium">{feeAmount}</span>
                {fee.status === "paid" && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2.5 py-0.5 text-xs font-medium text-success"
                    data-testid="fee-status"
                  >
                    <CheckCircle2 className="h-3 w-3" /> {t("schoolSite.apply.tuition.paid")}
                  </span>
                )}
                {fee.status === "waived" && (
                  <span
                    className="rounded-full border px-2.5 py-0.5 text-xs font-medium text-muted-foreground"
                    data-testid="fee-status"
                  >
                    {t("schoolSite.status.waived")}
                  </span>
                )}
                {fee.status === "awaiting_payment" && (
                  <span
                    className="rounded-full border border-warning/30 bg-warning/10 px-2.5 py-0.5 text-xs font-medium text-warning"
                    data-testid="fee-status"
                  >
                    {confirming ? t("schoolSite.status.checking") : t("schoolSite.status.awaiting")}
                  </span>
                )}
              </div>
              {fee.status === "awaiting_payment" && (
                <>
                  <p className="text-sm text-muted-foreground">
                    {enrolling ? t("schoolSite.enroll.payToEnroll") : cardOk ? t("schoolSite.status.savedBody") : t("zelle.fee.savedBodyZelle")}
                  </p>
                  {unconfirmed && <StillConfirming />}
                  {cardOk && (
                  <>
                  <Button onClick={payNow} disabled={paying || confirming} className="w-full sm:w-auto">
                    {paying || confirming ? (
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    ) : (
                      <CreditCard className="h-4 w-4 mr-2" />
                    )}
                    {t("schoolSite.status.payNow")}
                  </Button>
                  <p className="text-xs text-muted-foreground">
                    {t("schoolSite.status.stripeNote")}
                  </p>
                  </>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        )}

        {fee.status !== "not_required" && app.paymentOptions?.zelle !== false && (
          <ZellePayPanel
            purpose="application_fee"
            applicationId={app.id}
            onChanged={() => queryClient.invalidateQueries({ queryKey: ["application-summary", id] })}
          />
        )}

        {(app.programName || app.courses.length > 0) && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <Layers className="h-4 w-4 text-primary" />
                {app.programName ? t("schoolSite.pricing.program") : t("schoolSite.status.courses")}
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0 space-y-2">
              {app.programName && (
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                  <p className="min-w-0 font-medium [overflow-wrap:anywhere]">{app.programName}</p>
                  <div className="ml-auto min-w-0 text-right">
                    <p className="font-semibold">{t("schoolSite.apply.tuitionLine", { price: priceText(app.price) })}</p>
                    {installmentText(app.price) && (
                      <p className="text-xs text-muted-foreground">{installmentText(app.price)}</p>
                    )}
                  </div>
                </div>
              )}
              {app.courses.length > 0 && (
                <p className="text-sm text-muted-foreground">{app.courses.map((c) => c.title).join(", ")}</p>
              )}
            </CardContent>
          </Card>
        )}

        <div className="flex flex-wrap gap-2">
          {app.schoolSlug && (
            <Button asChild variant="outline">
              <Link href={`/${app.schoolSlug}`}>{t("schoolSite.apply.backTo", { school: app.schoolName ?? "" })}</Link>
            </Button>
          )}
          {/* An applicant without a role has no dashboard yet (it would bounce them home). */}
          {role && (
            <Button asChild variant="ghost">
              <Link href={dashboardPath}>{t("schoolSite.status.yourDashboard")}</Link>
            </Button>
          )}
        </div>
      </div>
    </SchoolShell>
  );
}
