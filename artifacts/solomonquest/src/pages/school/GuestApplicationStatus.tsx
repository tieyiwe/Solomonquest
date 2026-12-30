import { StillConfirming } from "@/components/payments/StillConfirming";
import { useCallback, useEffect, useRef, useState } from "react";
import { dropReturnParam } from "@/lib/returnParam";
import { paymentCodeMessage } from "@/lib/paymentErrors";
import { Link, useSearch } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { SchoolShell } from "@/components/public/SchoolTheme";
import { getGetSchoolBySlugQueryKey, useGetSchoolBySlug } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { AlertCircle, CheckCircle2, Clock, CreditCard, Landmark, Layers, Loader2, Mail, ShieldCheck, XCircle } from "lucide-react";
import type { ApplicationSummary } from "@/lib/admissions";
import { installmentText, priceText } from "@/components/admissions/pricingText";
import { codeIn, forgetStatusLink, openStatusLink, rememberStatusToken, useLeftUnused } from "@/lib/statusLink";
import { RecipientBlock } from "@/components/payments/zelle/ZellePayPanel";
import type { ZelleRecipient } from "@/components/payments/zelle/zelleApi";
import { AdmissionPaymentPanel } from "@/components/admissions/AdmissionPaymentPanel";
import { t } from "@/i18n";
import { formatMoneyCents } from "@/i18n/format";

/** POST /guest-applications/status: the summary plus what a guest needs. */
interface GuestStatus extends ApplicationSummary {
  reference: string;
  applicant: { firstName: string | null; lastName: string | null; email: string | null; emailVerified: boolean };
  accountReady: boolean;
  /** Made by a sponsor: this page is theirs (newer servers). */
  sponsorship?: { firstName: string; lastName: string; email: string; percent: number; confirmed: boolean } | null;
  payment: { zelle: ZelleRecipient | null; instructions: string | null } | null;
}

const STATUS_TEXT: Record<string, { tone: string; icon: React.ElementType }> = {
  submitted: { tone: "text-primary", icon: Clock },
  received: { tone: "text-primary", icon: Clock },
  under_review: { tone: "text-primary", icon: Clock },
  finalizing: { tone: "text-primary", icon: Clock },
  approved: { tone: "text-success", icon: CheckCircle2 },
  rejected: { tone: "text-destructive", icon: XCircle },
};

async function postToken<T>(path: string, token: string): Promise<{ ok: boolean; status: number; body: T & { error?: string; code?: string } }> {
  const res = await fetch(`/api${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string; code?: string };
  return { ok: res.ok, status: res.status, body };
}

/**
 * The private status page of an application made without an account
 * (/applications/status#<token>, linked from the "application received"
 * email): where it stands, the school, and how to pay an application fee.
 * Stripe Checkout returns here (?checkout=success|cancelled). Left 30 minutes
 * without use, it is cleared and asks for the link again (lib/statusLink.ts).
 */
export default function GuestApplicationStatus() {
  const [{ token, expired }, setLink] = useState(openStatusLink);
  const search = useSearch();
  const queryClient = useQueryClient();
  const [paying, setPaying] = useState(false);
  const [panelBusy, setPanelBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const handledReturn = useRef(false);

  // Only the server saying "no such link" makes it invalid; no answer, a busy or a failing server doesn't.
  const [unreachable, setUnreachable] = useState(false);
  const { data: app, isLoading, isError, isFetching, refetch } = useQuery<GuestStatus>({
    queryKey: ["guest-application-status", token],
    queryFn: async () => {
      let r;
      try {
        r = await postToken<GuestStatus>("/guest-applications/status", token!);
      } catch (err) {
        setUnreachable(true);
        throw err;
      }
      setUnreachable(!r.ok && (r.status === 429 || r.status >= 500));
      if (!r.ok) throw new Error(r.body.error || String(r.status));
      return r.body;
    },
    enabled: !!token,
    retry: false,
  });

  const payCall = useCallback(async (what: "terms" | "checkout" | "confirm") => {
    if (what === "terms") return postToken<Record<string, never>>("/guest-applications/admission-payment/terms", token!);
    if (what === "checkout") return postToken<Record<string, never>>("/guest-applications/admission-payment/checkout", token!);
    return postToken<Record<string, never>>("/guest-applications/admission-payment/confirm", token!);
  }, [token]);
  const refresh = useCallback(async () => {
    await queryClient.cancelQueries({ queryKey: ["guest-application-status", token] });
    await queryClient.invalidateQueries({ queryKey: ["guest-application-status", token] });
  }, [queryClient, token]);

  useLeftUnused(token, paying || confirming || panelBusy, () => {
    forgetStatusLink();
    setLink({ token: null, expired: true });
    // What was read stays in memory otherwise.
    void queryClient.cancelQueries({ queryKey: ["guest-application-status"] });
    queryClient.removeQueries({ queryKey: ["guest-application-status"] });
  });
  // The link opened again in this same tab: only its last part changes, so nothing reloads.
  useEffect(() => {
    const onHash = () => { if (codeIn(window.location.hash)) setLink(openStatusLink()); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const leaving = useCallback(() => { if (token) rememberStatusToken(token, true); }, [token]);

  const schoolSlug = app?.schoolSlug ?? "";
  const { data: schoolData } = useGetSchoolBySlug(schoolSlug, {
    query: { queryKey: getGetSchoolBySlugQueryKey(schoolSlug), enabled: !!schoolSlug },
  });
  const schoolRecord = (schoolData ?? (app ? { name: app.schoolName ?? t("schoolSite.status.yourSchool"), slug: app.schoolSlug } : null)) as
    | (Record<string, unknown> & { name?: string; slug?: string })
    | null;

  // Back from Stripe: ask the server to check the session, then poll briefly.
  useEffect(() => {
    if (handledReturn.current || !token) return;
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
        const r = await postToken<{ feeStatus: string }>("/guest-applications/fee-checkout/confirm", token);
        await queryClient.cancelQueries({ queryKey: ["guest-application-status", token] });
        await queryClient.invalidateQueries({ queryKey: ["guest-application-status", token] });
        if (r.body.feeStatus === "paid" || tries >= 5) {
          setConfirming(false);
          if (r.body.feeStatus === "paid") { toast.success(t("schoolSite.status.paidToast")); dropReturnParam("checkout"); }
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
  }, [search, token, queryClient]);

  const payNow = async () => {
    if (!token) return;
    setPaying(true);
    try {
      const r = await postToken<{ url?: string | null }>("/guest-applications/fee-checkout", token);
      if (r.ok && r.body.url) {
        leaving();
        window.location.href = r.body.url;
        return;
      }
      toast.error(r.body.code === "card_unavailable" ? t("schoolSite.guestStatus.cardUnavailable") : paymentCodeMessage((r.body as { code?: string }).code) ?? (r.body.error || t("schoolSite.status.openFailedRetry")));
    } catch {
      toast.error(t("schoolSite.status.openFailed"));
    } finally {
      setPaying(false);
    }
  };

  if (expired) return <PublicLayout><LinkAgain onCode={(code) => { rememberStatusToken(code); setLink({ token: code, expired: false }); }} /></PublicLayout>;

  if (token && isLoading) {
    return (
      <PublicLayout>
        <div className="container mx-auto px-4 py-12 max-w-2xl space-y-4" role="status" aria-label={t("schoolSite.loading")}>
          <Skeleton className="h-10 w-2/3" />
          <Skeleton className="h-40 w-full rounded-xl" />
        </div>
      </PublicLayout>
    );
  }

  if (token && unreachable && !app) {
    return (
      <PublicLayout>
        <div className="container mx-auto px-4 py-24 text-center max-w-md" data-testid="guest-status-unreachable">
          <AlertCircle className="h-10 w-10 text-muted-foreground mx-auto mb-3" aria-hidden="true" />
          <h1 className="text-xl font-bold mb-2">{t("schoolSite.guestStatus.unreachableTitle")}</h1>
          <p className="text-muted-foreground mb-6" role="alert">{t("schoolSite.guestStatus.unreachableBody")}</p>
          <Button variant="outline" disabled={isFetching} onClick={() => void refetch()}>
            {isFetching && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            {t("common.retry")}
          </Button>
        </div>
      </PublicLayout>
    );
  }

  if (!token || (isError && !unreachable) || !app) {
    return (
      <PublicLayout>
        <div className="container mx-auto px-4 py-24 text-center max-w-md" data-testid="guest-status-invalid">
          <AlertCircle className="h-10 w-10 text-muted-foreground mx-auto mb-3" aria-hidden="true" />
          <h1 className="text-xl font-bold mb-2">{t("schoolSite.guestStatus.invalidTitle")}</h1>
          <p className="text-muted-foreground mb-6">{t("schoolSite.guestStatus.invalidBody")}</p>
          <Button asChild variant="outline">
            <Link href="/onboarding/join">{t("auth.join.title")}</Link>
          </Button>
        </div>
      </PublicLayout>
    );
  }

  const statusKey = STATUS_TEXT[app.status] ? app.status : "submitted";
  const st = STATUS_TEXT[statusKey];
  const StatusIcon = st.icon;
  const fee = app.fee;
  const feeAmount = fee.amountCents != null ? formatMoneyCents(fee.amountCents, fee.currency ?? undefined) : null;
  const school = app.schoolName ?? t("schoolSite.status.theSchool");
  const cardOk = !!app.paymentOptions?.card;
  const zelle = app.payment?.zelle ?? null;
  const instructions = app.payment?.instructions ?? null;
  const name = [app.applicant.firstName, app.applicant.lastName].filter(Boolean).join(" ");
  const sponsor = app.sponsorship ?? null;
  // A stand-alone course enrollment: no review, enrolled once it's paid.
  const enrolling = app.kind === "enrollment";
  const courseTitle = app.enrollment?.course?.title ?? "";
  const statusLabel = enrolling
    ? t(statusKey === "approved" ? "schoolSite.enroll.statuses.enrolled" : statusKey === "rejected" ? "schoolSite.enroll.statuses.declined" : app.enrollment?.waitingApproval ? "schoolSite.prerequisite.waiting" : "schoolSite.enroll.statuses.pending")
    : t(`schoolSite.status.statuses.${statusKey}`);

  return (
    <SchoolShell school={schoolRecord}>
      <div className="container mx-auto px-4 py-10 sm:py-14 max-w-2xl space-y-5">
        <div className="pb-3">
          <p className="sq-eyebrow text-ink-soft">{enrolling ? t("schoolSite.enroll.statusEyebrow") : t("schoolSite.status.eyebrow")}</p>
          <h1 className="sq-h2 mt-3 text-[color:var(--school-heading)] break-words">{school}</h1>
        </div>

        <Card>
          <CardContent className="p-5 flex items-center gap-3">
            <StatusIcon className={`h-6 w-6 shrink-0 ${st.tone}`} aria-hidden="true" />
            <div className="min-w-0 break-words [overflow-wrap:anywhere]">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">{enrolling ? t("schoolSite.enroll.statusLabel") : t("schoolSite.status.label")}</p>
              <p className={`text-lg font-semibold ${st.tone}`} data-testid="application-status">
                {statusLabel}
              </p>
            </div>
          </CardContent>
        </Card>

        {app.status === "approved" ? (
          <Card className="border-success/40 bg-success/5" data-testid="guest-approved">
            <CardContent className="p-5 space-y-3">
              <p className="flex items-start gap-2 text-sm text-foreground">
                <Mail className="h-4 w-4 shrink-0 mt-0.5 text-success" aria-hidden="true" />
                {sponsor
                  ? t("giving.status.approved", { student: name, school, email: sponsor.email })
                  : enrolling
                  ? t("schoolSite.enroll.statusEnrolled", { course: courseTitle, email: app.applicant.email ?? "" })
                  : app.accountReady
                  ? t("schoolSite.guestStatus.approvedBody", { school, email: app.applicant.email ?? "" })
                  : t("schoolSite.guestStatus.approvedPending", { school })}
              </p>
              <Button asChild className="w-full sm:w-auto">
                <Link href={`/auth/login?redirect=${encodeURIComponent(sponsor ? "/dashboard/parent" : "/dashboard/student")}`}>{t("schoolSite.guestStatus.signIn")}</Link>
              </Button>
            </CardContent>
          </Card>
        ) : app.status === "rejected" ? (
          <Card data-testid="guest-rejected">
            <CardContent className="p-5 text-sm text-muted-foreground">{sponsor ? t("giving.status.declined", { student: name, school }) : enrolling ? t("schoolSite.enroll.statusDeclined", { school }) : t("schoolSite.guestStatus.rejectedBody", { school })}</CardContent>
          </Card>
        ) : (
          <p className="text-sm text-muted-foreground px-1" data-testid="guest-pending">{sponsor ? t("giving.status.pending", { student: name, school }) : enrolling && app.enrollment?.waitingApproval ? t("schoolSite.prerequisite.waitingBody", { school, course: courseTitle, name: app.enrollment?.prerequisite?.name ?? "" }) : enrolling ? t("schoolSite.enroll.statusPending", { course: courseTitle }) : t("schoolSite.guestStatus.pendingBody", { school })}</p>
        )}

        {(app.programClosed || app.noLongerAvailable) && (
          <Card className="border-warning/50" role="status" data-testid="program-closed">
            <CardContent className="p-5 text-sm text-foreground">{t(app.noLongerAvailable ? "schoolSite.status.noLongerAvailable" : "schoolSite.status.programClosed")}</CardContent>
          </Card>
        )}

        {app.admissionPayment && token && !(app.programClosed && app.admissionPayment.status === "due" && !app.admissionPayment.payable) && (
          <AdmissionPaymentPanel payment={app.admissionPayment} applicationStatus={app.status} school={school} student={name} call={payCall} refresh={refresh} onBusy={setPanelBusy} onLeave={leaving} />
        )}

        <Card>
          <CardContent className="p-5 space-y-1 text-sm">
            {sponsor && <p className="text-xs uppercase tracking-wide text-muted-foreground">{t("giving.status.student")}</p>}
            <p className="font-medium text-foreground break-words">{name}</p>
            <p className="text-muted-foreground break-all">{app.applicant.email}</p>
            {app.applicant.emailVerified && (
              <p className="inline-flex items-center gap-1 text-xs font-medium text-success">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> {t("schoolSite.guest.emailVerified")}
              </p>
            )}
            {sponsor && (
              <div className="pt-2" data-testid="status-sponsor">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">{t("giving.status.sponsor")}</p>
                <p className="font-medium text-foreground break-words">{sponsor.firstName} {sponsor.lastName}</p>
                <p className="text-muted-foreground">{t("giving.status.share", { percent: sponsor.percent })}</p>
              </div>
            )}
            <p className="pt-1 text-xs text-muted-foreground">
              {t("schoolSite.guestStatus.reference")} <span className="font-mono font-semibold text-foreground" data-testid="guest-reference">{app.reference}</span>
            </p>
          </CardContent>
        </Card>

        {/* Rejected / declined: nothing is asked for any more (the API refuses a checkout). */}
        {fee.status !== "not_required" && !((app.status === "rejected" || app.programClosed || app.noLongerAvailable) && fee.status === "awaiting_payment") && (
          <Card className={fee.status === "awaiting_payment" ? "border-warning/50" : ""} data-testid="fee-card">
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <CreditCard className="h-4 w-4 text-primary" aria-hidden="true" />
                {enrolling ? t("schoolSite.enroll.dueToEnroll") : t("schoolSite.apply.applicationFee")}
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0 space-y-4">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium">{feeAmount}</span>
                <span
                  className={
                    fee.status === "paid"
                      ? "inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2.5 py-0.5 text-xs font-medium text-success"
                      : fee.status === "waived"
                      ? "rounded-full border px-2.5 py-0.5 text-xs font-medium text-muted-foreground"
                      : "rounded-full border border-warning/30 bg-warning/10 px-2.5 py-0.5 text-xs font-medium text-warning"
                  }
                  data-testid="fee-status"
                >
                  {fee.status === "paid"
                    ? t("schoolSite.apply.tuition.paid")
                    : fee.status === "waived"
                    ? t("schoolSite.status.waived")
                    : confirming
                    ? t("schoolSite.status.checking")
                    : t("schoolSite.status.awaiting")}
                </span>
              </div>
              {fee.status === "awaiting_payment" && (
                <>
                  <p className="text-sm text-muted-foreground">{enrolling ? t("schoolSite.enroll.payToEnroll") : t("schoolSite.guestStatus.feeDue")}</p>
                  {unconfirmed && <StillConfirming />}
                  {cardOk && (
                    <div className="space-y-1.5">
                      <Button onClick={payNow} disabled={paying || confirming} className="w-full sm:w-auto" data-testid="guest-pay-card">
                        {paying || confirming ? <Loader2 className="h-4 w-4 mr-2 animate-spin" aria-hidden="true" /> : <CreditCard className="h-4 w-4 mr-2" aria-hidden="true" />}
                        {t("schoolSite.status.payNow")}
                      </Button>
                      <p className="text-xs text-muted-foreground">{t("schoolSite.status.stripeNote")}</p>
                    </div>
                  )}
                  {zelle && (
                    <div className="space-y-3 rounded-xl border border-border/70 p-3 sm:p-4" data-testid="guest-zelle">
                      <p className="text-sm font-semibold text-foreground">{t("zelle.pay.title")}</p>
                      <RecipientBlock zelle={zelle} amountCents={fee.amountCents} memoCode={app.reference} />
                      {zelle.instructions && (
                        <p className="text-sm text-muted-foreground whitespace-pre-wrap break-words">
                          {t("zelle.pay.schoolNote", { school })} {zelle.instructions}
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground">{enrolling ? t("schoolSite.enroll.zelleConfirm", { school }) : t("schoolSite.guestStatus.zelleConfirm", { school })}</p>
                    </div>
                  )}
                  {instructions && (
                    <div className="space-y-1 rounded-xl border border-border/70 p-3 sm:p-4" data-testid="guest-instructions">
                      <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
                        <Landmark className="h-4 w-4 text-primary" aria-hidden="true" />
                        {t("schoolSite.guestStatus.howToPay", { school })}
                      </p>
                      <p className="text-sm text-muted-foreground whitespace-pre-wrap break-words">{instructions}</p>
                      <p className="text-xs text-muted-foreground">{t("schoolSite.guestStatus.quoteReference", { reference: app.reference })}</p>
                    </div>
                  )}
                  {!cardOk && !zelle && !instructions && (
                    <p className="text-sm text-muted-foreground">{t("schoolSite.guestStatus.contactToPay", { school })}</p>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        )}

        {(app.programName || app.courses.length > 0) && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <Layers className="h-4 w-4 text-primary" aria-hidden="true" />
                {app.programName ? t("schoolSite.pricing.program") : t("schoolSite.status.courses")}
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0 space-y-2">
              {app.programName && (
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                  <p className="min-w-0 font-medium [overflow-wrap:anywhere]">{app.programName}</p>
                  <div className="ml-auto min-w-0 text-right">
                    <p className="font-semibold">{t("schoolSite.apply.tuitionLine", { price: priceText(app.price) })}</p>
                    {installmentText(app.price) && <p className="text-xs text-muted-foreground">{installmentText(app.price)}</p>}
                  </div>
                </div>
              )}
              {app.courses.length > 0 && <p className="text-sm text-muted-foreground">{app.courses.map((c) => c.title).join(", ")}</p>}
            </CardContent>
          </Card>
        )}

        <p className="text-xs text-muted-foreground px-1">{t("schoolSite.guestStatus.privateLink")}</p>

        {app.schoolSlug && (
          <Button asChild variant="outline">
            <Link href={`/${app.schoolSlug}`}>{t("schoolSite.apply.backTo", { school })}</Link>
          </Button>
        )}
      </div>
    </SchoolShell>
  );
}

/** Cleared after 30 minutes without use: why, and the link asked for again. */
function LinkAgain({ onCode }: { onCode: (code: string) => void }) {
  const [text, setText] = useState("");
  const [wrong, setWrong] = useState(false);
  return (
    <div className="container mx-auto px-4 py-24 text-center max-w-md" data-testid="guest-status-expired">
      <Clock className="h-10 w-10 text-muted-foreground mx-auto mb-3" aria-hidden="true" />
      <h1 className="text-xl font-bold mb-2">{t("schoolSite.guestStatus.expiredTitle")}</h1>
      <p className="text-muted-foreground mb-6" role="status">{t("schoolSite.guestStatus.expiredBody")}</p>
      <form
        className="space-y-2 text-left"
        onSubmit={(e) => {
          e.preventDefault();
          const code = codeIn(text);
          if (code) onCode(code);
          else setWrong(true);
        }}
      >
        <Label htmlFor="status-link">{t("schoolSite.guestStatus.linkLabel")}</Label>
        <Input id="status-link" value={text} onChange={(e) => { setText(e.target.value); setWrong(false); }} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-invalid={wrong} aria-describedby={wrong ? "status-link-wrong" : undefined} />
        {wrong && <p id="status-link-wrong" role="alert" className="text-sm text-destructive">{t("schoolSite.guestStatus.linkWrong")}</p>}
        <Button type="submit" className="w-full" disabled={!text.trim()}>{t("schoolSite.guestStatus.linkOpen")}</Button>
      </form>
    </div>
  );
}
