import { PrerequisiteNote } from "@/components/public/PrerequisiteNote";
import { useCallback, useEffect, useState } from "react";
import { useKeptState, useOnChange } from "@/lib/keptState";
import { useSteps } from "@/lib/steps";
import { paymentCodeMessage } from "@/lib/paymentErrors";
import { LoadFailed } from "@/components/common/States";
import { loadFailed } from "@/lib/okJson";
import { SchoolUnavailable } from "@/components/public/SchoolUnavailable";
import { isSchoolUnavailable } from "@/lib/publicFetch";
import { Link, useLocation, useParams } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getGetSchoolBySlugQueryKey, useGetSchoolBySlug } from "@workspace/api-client-react";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { SchoolShell } from "@/components/public/SchoolTheme";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { AlertCircle, ArrowLeft, BookOpen, CheckCircle2, CreditCard, Landmark, Loader2, Mail, ShieldCheck } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { GuestDetailsStep, type GuestIdentity } from "@/components/admissions/GuestDetailsStep";
import { rememberStatusToken } from "@/lib/statusLink";
import { api, ApiError } from "@/lib/admissions";
import { enrollErrorText, enrollPriceText, enrollRestText, fetchStandaloneCourses, type StandaloneCourse } from "@/lib/standalone";
import { switchActiveSchool } from "@/lib/memberships";
import { getLocale, t } from "@/i18n";
import { formatMoneyCents } from "@/i18n/format";
import { cn } from "@/lib/utils";

/** POST /standalone-enrollments and /guest-enrollments (api-server routes/standalone-enrollment.ts). */
interface EnrollResult {
  /** null when the account was already in the course (nothing new was stored). */
  id: string | null;
  reference: string | null;
  statusToken: string | null;
  alreadyEnrolled?: boolean;
  status: "enrolled" | "awaiting_payment" | "awaiting_approval" | "declined";
  dueCents: number;
  currency: string;
  course: { id: string; title: string };
  school: { id: string; name: string; slug: string | null };
  accountCreated: boolean;
  accountExisted?: boolean;
  switchSchool?: boolean;
  paymentOptions: { card: boolean; zelle: boolean };
}

type PayWith = "card" | "zelle" | "other";

/**
 * Enrolling in one stand-alone course from the school's public page
 * (/:slug/enroll/:courseId). No application review: free courses enrol at
 * once; a paid one is paid by card (enrolled as soon as Stripe confirms) or
 * Zelle (enrolled when the school marks it received). Someone without an
 * account confirms their email with a 6-digit code first; their account is
 * made when they're enrolled.
 */
export default function SchoolEnroll() {
  const params = useParams<{ slug: string; courseId: string }>();
  const slug = params.slug ?? "";
  const courseId = params.courseId ?? "";
  const [path, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const { user, isLoading: isAuthLoading } = useAuth();
  const isGuest = !user;
  // Kept through a change of language (lib/keptState.ts).
  const keep = `enroll:${slug}:${courseId}:${user?.id ?? "guest"}:`;
  const [step, setStep] = useKeptState<"details" | "review">(keep + "step", isGuest ? "details" : "review");
  const [guest, setGuest] = useKeptState<GuestIdentity>(keep + "guest", { firstName: "", lastName: "", email: "", verification: null });
  const [payWith, setPayWith] = useKeptState<PayWith | null>(keep + "pay", null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useKeptState<EnrollResult | null>(keep + "done", null);
  const [error, setError] = useState<string | null>(null);
  useOnChange(() => setStep(isGuest ? "details" : "review"), [isGuest]);
  // A guest's two steps (someone signed in has one).
  const setStepNo = useCallback((n: number) => setStep(n > 0 ? "review" : "details"), [setStep]);
  const { goTo, heading: stepHeading, leaving } = useSteps<HTMLDivElement>(isGuest && step === "review" ? 1 : 0, setStepNo, isGuest && step === "review" && !done);

  const { data: school, isLoading: isSchoolLoading, error: schoolError, refetch: refetchSchool } = useGetSchoolBySlug(slug, { query: { queryKey: getGetSchoolBySlugQueryKey(slug), enabled: !!slug } });
  const schoolErr = schoolError as { status?: number; data?: unknown } | null;
  const { data: list, isLoading: isListLoading, refetch: refetchList } = useQuery({
    queryKey: ["standalone-courses", school?.id],
    queryFn: () => fetchStandaloneCourses(String(school!.id)),
    enabled: !!school?.id,
  });
  const course: StandaloneCourse | undefined = list?.courses.find((c) => c.id === courseId);
  const pricing = course?.pricing;
  const options = list?.paymentOptions ?? { card: false, zelle: false };
  const dueCurrency = pricing ? (pricing.mode === "fee" ? pricing.feeCurrency : pricing.currency) : "usd";
  const zelleOk = options.zelle && dueCurrency === "usd";
  const paid = !!pricing && pricing.mode !== "free";
  const choice: PayWith = payWith ?? (options.card ? "card" : zelleOk ? "zelle" : "other");

  const schoolRecord = (school ?? null) as (Record<string, unknown> & { name: string; slug: string }) | null;

  if (isSchoolLoading || isAuthLoading || (school && isListLoading)) {
    return (
      <PublicLayout>
        <div className="container mx-auto px-4 py-16 max-w-2xl" role="status" aria-label={t("schoolSite.loading")}>
          <Skeleton className="h-12 w-3/4 mb-4" />
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      </PublicLayout>
    );
  }

  // A suspended school: "temporarily unavailable" (platform staff may preview it).
  if (!school && isSchoolUnavailable(schoolErr?.status, schoolErr?.data)) return <SchoolUnavailable />;

  // No answer isn't "no such school" or "not open for enrollment".
  if ((!school && loadFailed(schoolErr)) || (school && !list)) {
    return (
      <PublicLayout>
        <div className="container mx-auto max-w-md px-4 py-24"><LoadFailed onRetry={() => void (school ? refetchList() : refetchSchool())} /></div>
      </PublicLayout>
    );
  }

  if (!school || !course || !pricing || list?.enrollmentOpen === false) {
    return (
      <PublicLayout>
        <div className="container mx-auto px-4 py-24 text-center max-w-md" data-testid="enroll-unavailable">
          <AlertCircle className="h-10 w-10 text-muted-foreground mx-auto mb-3" aria-hidden="true" />
          <h1 className="text-xl font-bold mb-2">{t("schoolSite.enroll.unavailableTitle")}</h1>
          <p className="text-muted-foreground mb-6">{list?.enrollmentOpen === false ? t("schoolSite.enroll.errors.unavailable") : t("schoolSite.enroll.unavailableBody")}</p>
          {school && (
            <Button asChild variant="outline">
              <Link href={`/${school.slug}`}>{t("schoolSite.apply.backTo", { school: school.name })}</Link>
            </Button>
          )}
        </div>
      </PublicLayout>
    );
  }

  const rest = enrollRestText(pricing);

  /** After the request: free -> done; paid -> Stripe, or the status page (Zelle / the school's instructions). */
  const afterRequest = async (r: EnrollResult) => {
    if (r.status === "enrolled") {
      setDone(r);
      return;
    }
    if (r.status === "awaiting_payment" && choice === "card" && r.paymentOptions.card) {
      try {
        const co = isGuest
          ? await fetch("/api/guest-applications/fee-checkout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: r.statusToken }) }).then(async (x) => ({ ok: x.ok, body: (await x.json().catch(() => ({}))) as { url?: string; code?: string } }))
          : await api<{ url?: string }>(`/applications/${r.id}/fee-checkout`, { method: "POST" }).then((b) => ({ ok: true, body: b as { url?: string; code?: string } }));
        if (co.ok && co.body.url) {
          leaving();
          if (isGuest && r.statusToken) rememberStatusToken(r.statusToken, true);
          window.location.href = co.body.url;
          return;
        }
        toast.error(co.body.code === "card_unavailable" ? t("schoolSite.guestStatus.cardUnavailable") : paymentCodeMessage(co.body.code) ?? t("schoolSite.status.openFailed"));
      } catch (err) {
        toast.error(paymentCodeMessage((err as { code?: string })?.code) ?? ((err as Error)?.message || t("schoolSite.status.openFailed")));
      }
    }
    setLocation(isGuest ? `/applications/status#${r.statusToken}` : `/applications/${r.id}`);
  };

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      let r: EnrollResult;
      if (isGuest) {
        if (!guest.verification) {
          goTo(0);
          toast.error(t("schoolSite.guest.verifyFirst"));
          return;
        }
        const res = await fetch("/api/guest-enrollments", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ verificationToken: guest.verification.token, firstName: guest.firstName.trim(), lastName: guest.lastName.trim(), courseId, locale: getLocale() }),
        });
        const body = (await res.json().catch(() => ({}))) as EnrollResult & { code?: string; error?: string };
        if (!res.ok) {
          if (body.code === "email_not_verified") {
            setGuest((g) => ({ ...g, verification: null }));
            goTo(0);
            toast.error(t("schoolSite.guest.verifyAgain"));
            return;
          }
          throw new ApiError(res.status, body as unknown as Record<string, unknown>);
        }
        r = body;
        if (r.statusToken) rememberStatusToken(r.statusToken);
      } else {
        r = await api<EnrollResult>("/standalone-enrollments", { method: "POST", body: JSON.stringify({ courseId }) });
      }
      await afterRequest(r);
    } catch (err) {
      const e = err as ApiError;
      setError(enrollErrorText(e.code, e.message));
    } finally {
      setSubmitting(false);
    }
  };

  const goStudy = async () => {
    if (done?.switchSchool) {
      try {
        await switchActiveSchool(done.school.id, queryClient, setLocation);
        return;
      } catch {
        /* the dashboard still works; they can switch from the menu */
      }
    }
    setLocation("/dashboard/student");
  };

  const signInHref = `/auth/login?redirect=${encodeURIComponent(path)}`;
  const dueNow = pricing.mode === "fee" ? formatMoneyCents(pricing.feeCents, pricing.feeCurrency) : formatMoneyCents(pricing.priceCents, pricing.currency);

  return (
    <SchoolShell school={schoolRecord}>
      <div className="container mx-auto px-4 py-10 sm:py-14 max-w-2xl">
        <Button variant="ghost" size="sm" asChild className="mb-6 -ml-2 min-h-11 text-ink-soft hover:text-ink">
          <Link href={`/${school.slug}`}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            {t("schoolSite.apply.backTo", { school: school.name })}
          </Link>
        </Button>

        <div className="text-center mb-8">
          <p className="sq-eyebrow text-ink-soft">{t("schoolSite.enroll.eyebrow")}</p>
          <h1 className="sq-h2 mt-3 text-[color:var(--school-heading)] break-words">{t("schoolSite.enroll.title", { course: course.title })}</h1>
          <p className="text-ink-soft mt-3">{t("schoolSite.enroll.lead", { school: school.name })}</p>
        </div>

        {done ? (
          <Card className="border-success/40 bg-success/5" data-testid="enroll-done">
            <CardContent className="p-6 space-y-4 text-center">
              <CheckCircle2 className="h-10 w-10 text-success mx-auto" aria-hidden="true" />
              <h2 className="text-xl font-semibold">{t("schoolSite.enroll.doneTitle", { course: done.course.title })}</h2>
              {isGuest ? (
                <p className="flex items-start justify-center gap-2 text-sm text-foreground">
                  <Mail className="h-4 w-4 shrink-0 mt-0.5 text-success" aria-hidden="true" />
                  <span className="[overflow-wrap:anywhere]">
                    {done.accountCreated
                      ? t("schoolSite.enroll.doneNewAccount", { email: guest.verification?.email ?? guest.email })
                      : t("schoolSite.enroll.doneExistingAccount", { email: guest.verification?.email ?? guest.email })}
                  </span>
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {done.switchSchool ? t("schoolSite.enroll.doneOtherSchool", { school: done.school.name }) : t("schoolSite.enroll.doneSignedIn")}
                </p>
              )}
              <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
                {isGuest ? (
                  <Button asChild>
                    <Link href={`/auth/login?redirect=${encodeURIComponent("/dashboard/student")}`}>{t("schoolSite.guestStatus.signIn")}</Link>
                  </Button>
                ) : (
                  <Button onClick={goStudy} data-testid="enroll-go">
                    {done.switchSchool ? t("schoolSite.enroll.switchAndGo", { school: done.school.name }) : t("schoolSite.enroll.goToCourse")}
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        ) : step === "details" && isGuest ? (
          <GuestDetailsStep
            schoolId={String(school.id)}
            schoolName={school.name}
            value={guest}
            onChange={setGuest}
            onContinue={() => goTo(1)}
            signInHref={signInHref}
            enrollCourseId={courseId}
          />
        ) : (
          <div className="space-y-5 focus:outline-none" data-testid="enroll-review" ref={stepHeading} tabIndex={-1} role="group" aria-label={t("schoolSite.apply.steps.review")}>
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base flex items-center gap-2">
                  <BookOpen className="h-4 w-4 text-primary" aria-hidden="true" />
                  {course.title}
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0 space-y-1 text-sm">
                {course.teacherName && <p className="text-muted-foreground">{t("schoolSite.page.taughtBy", { name: course.teacherName })}</p>}
                {course.description && <p className="text-muted-foreground line-clamp-4">{course.description}</p>}
                <PrerequisiteNote value={course.prerequisite} detail="enroll" className="pt-1 text-foreground" />
              </CardContent>
            </Card>

            <Card className={paid ? "border-warning/40" : "border-success/40"} data-testid="enroll-price">
              <CardContent className="p-5 space-y-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm font-medium">{paid ? t("schoolSite.enroll.dueNow") : t("schoolSite.enroll.cost")}</span>
                  <span className={cn("text-xl font-semibold tabular-nums", !paid && "text-success")}>{paid ? dueNow : enrollPriceText(pricing)}</span>
                </div>
                {rest && <p className="text-xs text-muted-foreground">{rest}</p>}
                {pricing.pricingNote && paid && <p className="text-xs text-muted-foreground">{pricing.pricingNote}</p>}
                {pricing.mode === "fee" && <p className="text-xs text-muted-foreground">{t("schoolSite.enroll.feeOncePerSchool")}</p>}
              </CardContent>
            </Card>

            {paid && (
              <fieldset className="space-y-2" data-testid="enroll-pay-with">
                <legend className="text-sm font-medium mb-1.5">{t("schoolSite.enroll.payWith")}</legend>
                <div role="radiogroup" aria-label={t("schoolSite.enroll.payWith")} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {options.card && (
                    <button type="button" role="radio" aria-checked={choice === "card"} onClick={() => setPayWith("card")} data-testid="pay-card"
                      className={cn("rounded-lg border p-3 text-left min-h-11", choice === "card" ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-input hover:bg-muted/50")}>
                      <span className="flex items-center gap-2 text-sm font-medium"><CreditCard className="h-4 w-4" aria-hidden="true" />{t("schoolSite.enroll.card")}</span>
                      <span className="block text-xs text-muted-foreground mt-0.5">{t("schoolSite.enroll.cardHint")}</span>
                    </button>
                  )}
                  {zelleOk && (
                    <button type="button" role="radio" aria-checked={choice === "zelle"} onClick={() => setPayWith("zelle")} data-testid="pay-zelle"
                      className={cn("rounded-lg border p-3 text-left min-h-11", choice === "zelle" ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-input hover:bg-muted/50")}>
                      <span className="flex items-center gap-2 text-sm font-medium"><Landmark className="h-4 w-4" aria-hidden="true" />Zelle</span>
                      <span className="block text-xs text-muted-foreground mt-0.5">{t("schoolSite.enroll.zelleHint", { school: school.name })}</span>
                    </button>
                  )}
                </div>
                {!options.card && !zelleOk && <p className="text-sm text-muted-foreground">{t("schoolSite.enroll.otherHint", { school: school.name })}</p>}
                {!options.card && <p className="text-xs text-muted-foreground">{t("schoolSite.enroll.cardOff")}</p>}
              </fieldset>
            )}

            <Card className="bg-muted/20 border-muted" data-testid="enroll-who">
              <CardContent className="p-4 text-sm">
                <p className="font-medium break-words">{isGuest ? `${guest.firstName} ${guest.lastName}` : `${user?.firstName ?? ""} ${user?.lastName ?? ""}`}</p>
                <p className="text-xs text-muted-foreground break-all">{isGuest ? guest.verification?.email : user?.email}</p>
                {isGuest && guest.verification && (
                  <p className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-success">
                    <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> {t("schoolSite.guest.emailVerified")}
                  </p>
                )}
              </CardContent>
            </Card>

            {error && (
              <p className="text-sm text-destructive" role="alert" data-testid="enroll-error">{error}</p>
            )}

            <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
              {isGuest ? (
                <Button variant="outline" onClick={() => goTo(0)}>
                  <ArrowLeft className="mr-2 h-4 w-4" />
                  {t("common.back")}
                </Button>
              ) : <span />}
              <Button onClick={submit} disabled={submitting} size="lg" data-testid="enroll-submit">
                {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                {!paid
                  ? t("schoolSite.enroll.enrollFree")
                  : choice === "card"
                    ? t("schoolSite.enroll.enrollPayCard", { amount: dueNow })
                    : choice === "zelle"
                      ? t("schoolSite.enroll.enrollPayZelle")
                      : t("schoolSite.enroll.enrollRequest")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </SchoolShell>
  );
}
