import { useSubmissionId } from "@/lib/submissionId";
import { PrerequisiteNote } from "@/components/public/PrerequisiteNote";
import { pressable } from "@/lib/pressable";
import { loadFailed, okJson } from "@/lib/okJson";
import { LoadFailed } from "@/components/common/States";
import { useState, useEffect } from "react";
import { paymentCodeMessage } from "@/lib/paymentErrors";
import { SafeImage } from "@/components/common/SafeImage";
import { useParams, Link, useLocation, useSearch } from "wouter";
import { useGetSchoolBySlug, type Course } from "@workspace/api-client-react";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { SchoolUnavailable } from "@/components/public/SchoolUnavailable";
import { isSchoolUnavailable, publicFetch } from "@/lib/publicFetch";
import { WaitlistForm } from "@/components/waitlist/WaitlistForm";
import { SchoolShell } from "@/components/public/SchoolTheme";
import { goldCta } from "@/components/public/Primitives";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import {
  Loader2,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Users,
  GraduationCap,
  CheckCircle2,
  FileText,
  Check,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useQuery } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import { AdmissionPaymentNotice } from "@/components/admissions/AdmissionPaymentPanel";
import { api, fetchPublicAdmissions, type FeeInfo, type PublicProgram } from "@/lib/admissions";
import { installmentText, priceText } from "@/components/admissions/pricingText";
import { rich } from "@/components/public/RichText";
import { day } from "@/components/accounting/shared";
import { getLocale, t } from "@/i18n";
import { formatMoneyCents } from "@/i18n/format";
import { CreditCard, Layers, MailCheck, ShieldCheck } from "lucide-react";
import { GuestDetailsStep, type GuestIdentity } from "@/components/admissions/GuestDetailsStep";
import { rememberStatusToken } from "@/lib/statusLink";

import { EMPTY_SPONSOR, SponsorStep, sponsorMissing, sponsorPercent, sponsorshipPayload, type SponsorDraft } from "@/components/giving/SponsorStep";
import { fetchPublicGiving, givingErrorText, moneyText, relationshipLabel, shareCents } from "@/lib/giving";
import { HeartHandshake } from "lucide-react";
import { useKeptState, useOnChange } from "@/lib/keptState";
import { useSteps } from "@/lib/steps";

interface ApplicationFormField {
  id: string;
  label: string;
  type: "text" | "paragraph" | "dropdown" | "checkbox" | "date" | "number" | "file";
  required?: boolean;
  placeholder?: string;
  options?: string[];
}

interface ApplicationFormConfig {
  fields: ApplicationFormField[];
}

// Labels are schoolSite.apply.steps.<key>, translated at render. Everyone
// first sees the school's programs and picks one; someone without an account
// then confirms their email ("details").
type StepKey = "details" | "courses" | "sponsor" | "form" | "review";
const ACCOUNT_STEPS: StepKey[] = ["courses", "form", "review"];
const GUEST_STEPS: StepKey[] = ["courses", "details", "form", "review"];
// Applying for someone they sponsor (?sponsor=1): the student and the pledge too.
const withSponsor = (steps: StepKey[]): StepKey[] => steps.flatMap((s): StepKey[] => (s === "form" ? ["sponsor", "form"] : [s]));

const stepName = (key: StepKey, hasPrograms: boolean) =>
  key === "courses" && hasPrograms ? t("schoolSite.apply.chooseProgram") : key === "sponsor" ? t("giving.sponsor.step") : t(`schoolSite.apply.steps.${key}`);

function StepIndicator({ steps, current, hasPrograms }: { steps: StepKey[]; current: number; hasPrograms: boolean }) {
  const STEPS = steps.map((key, i) => ({ id: i + 1, key }));
  return (
    <div className="flex max-w-full items-center justify-center mb-8" data-testid="apply-steps">
      {STEPS.map((step, idx) => (
        <div key={step.id} className="flex items-center" aria-current={step.id === current ? "step" : undefined}>
          <div className="flex flex-col items-center">
            <div
              className={cn(
                "h-9 w-9 shrink-0 rounded-full border-2 flex items-center justify-center text-sm font-semibold transition-colors",
                step.id < current
                  ? "bg-primary border-primary text-primary-foreground"
                  : step.id === current
                    ? "bg-primary/15 border-primary text-primary"
                    : "bg-muted border-muted-foreground/30 text-muted-foreground",
              )}
            >
              {step.id < current ? <Check className="h-4 w-4" /> : step.id}
            </div>
            <span
              className={cn(
                // On a phone only the numbers are seen; a screen reader still says which step it is.
                "sr-only text-xs font-medium text-center sm:not-sr-only sm:mt-1 sm:block",
                STEPS.length > 4 && "max-w-24",
                step.id <= current ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {stepName(step.key, hasPrograms)}
            </span>
          </div>
          {idx < STEPS.length - 1 && (
            <div
              className={cn(
                "h-0.5 mb-4 sm:mb-5 transition-colors",
                // Five steps still fit a 320px phone and a small tablet.
                STEPS.length > 4 ? "mx-0.5 w-[min(1rem,2vw)] sm:mx-1 sm:w-4 lg:mx-2 lg:w-12" : "mx-2",
                STEPS.length > 4 ? "" : STEPS.length > 3 ? "w-8 sm:w-16" : "w-12 sm:w-20",
                step.id < current ? "bg-primary" : "bg-muted",
              )}
            />
          )}
        </div>
      ))}
    </div>
  );
}

interface TuitionPlanInfo {
  id: string;
  courseId: string | null;
  amountCents: number;
  currency?: string;
  allowFullPayment: boolean;
  allowInstallments: boolean;
  installmentCount: number;
  installmentMode?: "fixed" | "flexible";
}

interface TuitionPaymentResult {
  status: "pending" | "partial" | "paid" | "failed";
  installments: { installmentNumber: number; status: string }[];
}

/**
 * Shows tuition for the courses the applicant selected and lets them try the
 * (currently simulated) payment flow. Purely informational for now -- not a
 * condition for submitting the application. That gate gets turned on later
 * once real payment processing is wired up.
 */
const isFlexible = (p: TuitionPlanInfo) => p.allowInstallments && p.installmentMode === "flexible";

function TuitionSummary({ courseIds, accessToken, onLeave }: { courseIds: string[]; accessToken: string; onLeave: () => void }) {
  const [plans, setPlans] = useState<TuitionPlanInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [methodByPlan, setMethodByPlan] = useState<Record<string, "full" | "installments" | "flexible">>({});
  const [paymentByPlan, setPaymentByPlan] = useState<Record<string, { id: string; result: TuitionPaymentResult }>>({});
  const [payingPlanId, setPayingPlanId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all(
      courseIds.map((courseId) =>
        fetch(`/api/tuition-plans?courseId=${courseId}`, { headers: { Authorization: `Bearer ${accessToken}` } })
          // 403: prices that aren't for this person's eyes. Anything else is "couldn't be read", never "free".
          .then((r) => (r.ok ? r.json() : r.status === 403 ? [] : null))
          .catch(() => null),
      ),
    ).then((results) => {
      if (cancelled) return;
      setFailed(results.some((x) => x === null));
      const found = results.flatMap((x) => x ?? []).filter((p: TuitionPlanInfo) => p.amountCents > 0);
      setPlans(found);
      setMethodByPlan(
        Object.fromEntries(found.map((p: TuitionPlanInfo) => [p.id, isFlexible(p) ? "flexible" : p.allowFullPayment ? "full" : "installments"])),
      );
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [courseIds.join(","), accessToken, again]);

  const handlePay = async (plan: TuitionPlanInfo) => {
    setPayingPlanId(plan.id);
    try {
      const existing = paymentByPlan[plan.id];
      let paymentId = existing?.id;

      if (!paymentId) {
        const res = await fetch("/api/tuition-payments", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({ tuitionPlanId: plan.id, paymentMethod: methodByPlan[plan.id] ?? "full" }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(paymentCodeMessage(err.code) ?? (err.error || t("schoolSite.apply.tuition.startFailed")));
        }
        const data = await res.json();
        paymentId = data.id;

        // The server now returns the student's existing payment for this
        // plan (e.g. after a reload following a Stripe redirect) instead of
        // creating a second one. If that payment is already settled there's
        // nothing to check out — show it instead of erroring.
        if (data.status === "paid") {
          setPaymentByPlan((prev) => ({ ...prev, [plan.id]: { id: paymentId as string, result: data } }));
          toast.success(t("schoolSite.apply.tuition.alreadyPaid"));
          return;
        }
      }

      // Try real Stripe checkout first — once STRIPE_SECRET_KEY is set on
      // the server this just starts working with no frontend change; until
      // then it 503s, and in development only we fall back to simulate-pay.
      const checkoutRes = await fetch(`/api/tuition-payments/${paymentId}/checkout-session`, {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (checkoutRes.ok) {
        const { url } = await checkoutRes.json();
        if (url) {
          onLeave();
          window.location.href = url;
          return;
        }
      } else {
        // A payment already going through (a bank debit takes days): say so, never fall back to the test path.
        const err = await checkoutRes.clone().json().catch(() => ({}));
        const busy = paymentCodeMessage(err.code === "payment_pending" || err.code === "payment_processing" ? err.code : null);
        if (busy) throw new Error(busy);
        // Only a developer's own server has test payments: people who apply are told what the server said.
        if (!import.meta.env.DEV) throw new Error(paymentCodeMessage(err.code) ?? (err.error || t("schoolSite.apply.tuition.payFailed")));
      }

      const payRes = await fetch(`/api/tuition-payments/${paymentId}/simulate-pay`, {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!payRes.ok) throw new Error((await payRes.json().catch(() => ({}))).error || t("schoolSite.apply.tuition.payFailed"));
      const payData = await payRes.json();

      setPaymentByPlan((prev) => ({ ...prev, [plan.id]: { id: paymentId as string, result: payData } }));
      toast.success(
        payData.status === "paid" ? t("schoolSite.apply.tuition.paidTest") : t("schoolSite.apply.tuition.installmentPaidTest"),
      );
    } catch (err: any) {
      toast.error(err.message || t("schoolSite.apply.tuition.payFailed"));
    } finally {
      setPayingPlanId(null);
    }
  };

  if (loading) return null;
  if (failed) return <LoadFailed onRetry={() => setAgain((n) => n + 1)} />;
  if (plans.length === 0) return null;

  // One total per currency: a school's prices aren't always in dollars, and two currencies are never added up.
  const totals = new Map<string, number>();
  for (const p of plans) totals.set(p.currency ?? "usd", (totals.get(p.currency ?? "usd") ?? 0) + p.amountCents);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{t("schoolSite.apply.tuition.title")}</CardTitle>
        <CardDescription>{t("schoolSite.apply.tuition.lead")}</CardDescription>
      </CardHeader>
      <CardContent className="pt-0 space-y-4">
        <div className="flex justify-between text-sm font-medium">
          <span>{t("schoolSite.apply.tuition.total")}</span>
          <span className="text-right" data-testid="apply-tuition-total">{Array.from(totals, ([currency, cents]) => formatMoneyCents(cents, currency)).join(" + ")}</span>
        </div>
        {plans.map((plan) => {
          const payment = paymentByPlan[plan.id];
          const isPaidInFull = payment?.result.status === "paid";
          const flexible = isFlexible(plan);
          return (
            <div key={plan.id} className="rounded-lg border p-3 space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium">{formatMoneyCents(plan.amountCents, plan.currency ?? "usd")}</span>
                {payment && (
                  <Badge variant={isPaidInFull ? "default" : "outline"} className="text-xs">
                    {isPaidInFull
                      ? t("schoolSite.apply.tuition.paid")
                      : flexible
                      ? t("schoolSite.apply.tuition.partlyPaid")
                      : t("schoolSite.apply.tuition.installmentProgress", {
                          paid: payment.result.installments.filter((i) => i.status === "paid").length,
                          total: payment.result.installments.length,
                        })}
                  </Badge>
                )}
              </div>
              {flexible && <p className="text-xs text-muted-foreground">{t("schoolSite.pricing.flexible")}</p>}
              {!isPaidInFull && (
                <>
                  {!flexible && plan.allowFullPayment && plan.allowInstallments && (
                    <div className="flex gap-3 text-xs">
                      <label className="flex items-center gap-1.5">
                        <input
                          type="radio"
                          checked={(methodByPlan[plan.id] ?? "full") === "full"}
                          onChange={() => setMethodByPlan((m) => ({ ...m, [plan.id]: "full" }))}
                        />
                        {t("schoolSite.apply.tuition.payInFull")}
                      </label>
                      <label className="flex items-center gap-1.5">
                        <input
                          type="radio"
                          checked={methodByPlan[plan.id] === "installments"}
                          onChange={() => setMethodByPlan((m) => ({ ...m, [plan.id]: "installments" }))}
                        />
                        {t("schoolSite.apply.tuition.installmentCount", { count: plan.installmentCount })}
                      </label>
                    </div>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={payingPlanId === plan.id}
                    onClick={() => handlePay(plan)}
                  >
                    {payingPlanId === plan.id ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : null}
                    {payment ? t("schoolSite.apply.tuition.payNext") : t("schoolSite.apply.tuition.payNow")}
                  </Button>
                </>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

function FormFieldRenderer({
  field,
  value,
  onChange,
}: {
  field: ApplicationFormField;
  value: string | string[] | boolean;
  onChange: (val: string | boolean) => void;
}) {
  switch (field.type) {
    case "text":
      return (
        <Input
          id={field.id}
          placeholder={field.placeholder || t("schoolSite.apply.enterField", { field: field.label.toLowerCase() })}
          value={(value as string) || ""}
          onChange={(e) => onChange(e.target.value)}
          required={field.required}
        />
      );
    case "paragraph":
      return (
        <Textarea
          id={field.id}
          placeholder={field.placeholder || t("schoolSite.apply.enterField", { field: field.label.toLowerCase() })}
          value={(value as string) || ""}
          onChange={(e) => onChange(e.target.value)}
          className="min-h-[100px]"
          required={field.required}
        />
      );
    case "dropdown":
      return (
        <Select value={(value as string) || ""} onValueChange={(v) => onChange(v)}>
          <SelectTrigger id={field.id} aria-required={field.required}>
            <SelectValue placeholder={field.placeholder || t("schoolSite.apply.selectOption")} />
          </SelectTrigger>
          <SelectContent>
            {field.options?.map((opt) => (
              <SelectItem key={opt} value={opt}>
                {opt}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    case "checkbox": {
      // With options: tick any of them (they were never shown, only one bare
      // box, so what the school asked could not be answered). One per line.
      const options = field.options ?? [];
      if (options.length) {
        const chosen = typeof value === "string" ? value.split("\n") : [];
        return (
          <div role="group" aria-labelledby={`${field.id}-label`} className="space-y-2">
            {options.map((opt, i) => (
              <div key={opt} className="flex items-center gap-2">
                <Checkbox
                  id={`${field.id}-${i}`}
                  checked={chosen.includes(opt)}
                  onCheckedChange={(on) => onChange(options.filter((o) => (o === opt ? !!on : chosen.includes(o))).join("\n"))}
                />
                <label htmlFor={`${field.id}-${i}`} className="text-sm text-foreground cursor-pointer">{opt}</label>
              </div>
            ))}
          </div>
        );
      }
      return (
        <div className="flex items-center gap-2">
          <Checkbox
            id={field.id}
            aria-required={field.required}
            checked={(value as boolean) || false}
            onCheckedChange={(checked) => onChange(!!checked)}
          />
          <label htmlFor={field.id} className="text-sm text-foreground cursor-pointer">
            {field.placeholder || field.label}
          </label>
        </div>
      );
    }
    case "file":
      // Applicants have nowhere to upload to yet. Nothing at all was shown
      // here, and when the school required it nobody could apply.
      return (
        <>
          <Input
            id={field.id}
            inputMode="url"
            maxLength={1000}
            aria-describedby={`${field.id}-hint`}
            value={(value as string) || ""}
            onChange={(e) => onChange(e.target.value)}
            required={field.required}
          />
          <p id={`${field.id}-hint`} className="text-xs text-muted-foreground">{t("schoolSite.apply.fileLinkHint")}</p>
        </>
      );
    case "date":
      return (
        <Input id={field.id}
          type="date"
          value={(value as string) || ""}
          onChange={(e) => onChange(e.target.value)}
          required={field.required}
        />
      );
    case "number":
      return (
        <Input
          id={field.id}
          type="number"
          placeholder={field.placeholder || "0"}
          value={(value as string) || ""}
          onChange={(e) => onChange(e.target.value)}
          required={field.required}
        />
      );
    default:
      return null;
  }
}

export default function SchoolApply() {
  const params = useParams();
  const slug = params.slug || "";
  const [applyPath, setLocation] = useLocation();
  const { user, session, isLoading: isAuthLoading } = useAuth();

  const isGuest = !user;
  const search = useSearch();
  const sponsoring = new URLSearchParams(search).get("sponsor") === "1";
  // What the person has filled in survives a change of language (lib/keptState.ts), per school and account.
  const keep = `apply:${slug}:${user?.id ?? "guest"}:`;
  const [sponsor, setSponsor] = useKeptState<SponsorDraft>(keep + "sponsor", EMPTY_SPONSOR);
  const baseSteps = isGuest ? GUEST_STEPS : ACCOUNT_STEPS;
  const steps = sponsoring ? withSponsor(baseSteps) : baseSteps;
  const [stepIdx, setStepIdx] = useKeptState(keep + "step", 0);
  const current = steps[Math.min(stepIdx, steps.length - 1)];
  const [closedMeanwhile, setClosedMeanwhile] = useKeptState(keep + "closed", false);
  const { goTo: goToStep, heading: stepHeading, leaving } = useSteps(stepIdx, setStepIdx, stepIdx > 0 && !closedMeanwhile);
  const goTo = (key: StepKey) => goToStep(Math.max(0, steps.indexOf(key)));
  // A visitor without an account: their name and their verified email.
  const [guest, setGuest] = useKeptState<GuestIdentity>(keep + "guest", { firstName: "", lastName: "", email: "", verification: null });
  // Signing in (or out) mid-way switches between the two step lists.
  useOnChange(() => {
    setStepIdx(0);
  }, [isGuest, sponsoring]);
  const [selectedCourseIds, setSelectedCourseIds] = useKeptState<string[]>(keep + "courses", []);
  const [formResponses, setFormResponses] = useKeptState<Record<string, string | boolean>>(keep + "answers", {});
  const [submitting, setSubmitting] = useState(false);
  const submission = useSubmissionId();
  const [message, setMessage] = useKeptState(keep + "message", "");
  const [selectedProgramId, setSelectedProgramId] = useKeptState<string | null>(keep + "program", null);
  // "Apply" on one program of the school's page (?program=): chosen already.
  const wantedProgramId = new URLSearchParams(search).get("program");
  // Applications closed while this one was being filled in: on to the waiting list.
  const [wantedDone, setWantedDone] = useKeptState(keep + "wanted", false);

  const { data: school, isLoading: isSchoolLoading, error: schoolError, refetch: refetchSchool } = useGetSchoolBySlug(slug, {
    query: { enabled: !!slug },
  });
  const schoolErr = schoolError as { status?: number; data?: unknown } | null;
  const unavailable = isSchoolUnavailable(schoolErr?.status, schoolErr?.data);

  // The school's published courses (public: the applicant isn't a member of
  // the school yet, so its own course list is the wrong one to read).
  const { data: courses, isLoading: isCoursesLoading, isError: coursesFailed, refetch: refetchCourses } = useQuery<Course[]>({
    queryKey: ["public-courses", school?.id],
    queryFn: async () => {
      const res = await publicFetch(`/api/courses/public?school_id=${encodeURIComponent(school!.id)}`);
      const rows = await okJson(res);
      return Array.isArray(rows) ? (rows as Course[]) : [];
    },
    // Closed, the page is the waiting list: it shows no courses.
    enabled: !!school?.id && !!(school as { applicationsOpen?: boolean }).applicationsOpen,
  });

  // The school's application questions (public: visitors answer them too).
  // Questions that can't be loaded are said so (with Try again), never taken for "no questions".
  const { data: formConfig, isLoading: isFormLoading, isError: formError, refetch: refetchForm } = useQuery<ApplicationFormConfig | null>({
    queryKey: ["application-form", school?.id],
    queryFn: async () => {
      if (!school?.id) return null;
      const res = await publicFetch(`/api/schools/${school.id}/application-form`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`application form ${res.status}`);
      // The backend returns a bare array of { id, label, fieldType,
      // isRequired, options }. Map it to the { fields: [...] } shape this
      // page renders, otherwise formConfig.fields is always undefined and
      // the school's custom questions never show.
      const rows: Array<{
        id: string;
        label: string;
        fieldType: ApplicationFormField["type"];
        isRequired?: boolean;
        options?: string[] | null;
      }> = await okJson(res);
      if (!Array.isArray(rows)) return null;
      return {
        fields: rows.map((f) => ({
          id: f.id,
          label: f.label,
          type: f.fieldType,
          required: !!f.isRequired,
          options: Array.isArray(f.options) ? f.options : undefined,
        })),
      };
    },
    enabled: !!school?.id,
  });

  const schoolCourses = (courses ?? []).filter((c) => c.schoolId === school?.id);

  // Programs with their prices + the application fee (public endpoint, so
  // it works before the applicant belongs to the school).
  const {
    data: admissions,
    isLoading: isProgramsLoading,
    isError: programsError,
    refetch: refetchPrograms,
  } = useQuery({
    queryKey: ["public-admissions", school?.id, wantedProgramId],
    // A failure is shown (with Try again), never taken for "no programs".
    queryFn: async () => {
      const found = await fetchPublicAdmissions(school!.id, wantedProgramId);
      if (!found) throw new Error("programs unavailable");
      return found;
    },
    enabled: !!school?.id,
    retry: 1,
  });
  const programs: PublicProgram[] = admissions?.programs ?? [];
  const selectedProgram = programs.find((p) => p.id === selectedProgramId) ?? null;
  // Courses that all belong to one program count as applying to it (the
  // server does the same), so its price and fee show here too.
  const impliedProgram = (() => {
    if (selectedProgram) return selectedProgram;
    const ids = new Set(schoolCourses.filter((c) => selectedCourseIds.includes(c.id)).map((c) => c.programId ?? null));
    const only = ids.size === 1 ? Array.from(ids)[0] : null;
    return only ? (programs.find((p) => p.id === only) ?? null) : null;
  })();
  // Whether (and for how much) people may sponsor a student here.
  const { data: giving, isError: givingError, refetch: refetchGiving } = useQuery({
    queryKey: ["public-giving", school?.id],
    queryFn: () => fetchPublicGiving(school!.id),
    enabled: !!school?.id,
    retry: 1,
  });
  // What was read once stays on the page when reading it again fails (the applicant is filling it in).
  const formFailed = formError && formConfig === undefined;
  const programsFailed = programsError && !admissions;
  const givingFailed = givingError && !giving;
  const sponsorOffer = giving?.sponsorship ?? null;
  const programOffer = sponsorOffer?.programs.find((p) => p.id === impliedProgram?.id) ?? null;
  const minPercent = programOffer?.minPercent ?? sponsorOffer?.minPercent ?? 5;
  const sponsoredTuition = programOffer?.tuition ?? null;
  const sponsorEmail = isGuest ? guest.verification?.email : user?.email;
  const fee: FeeInfo | null = impliedProgram ? impliedProgram.applicationFee : (admissions?.applicationFee ?? null);
  const standaloneSelected = selectedCourseIds.filter((id) => !schoolCourses.find((c) => c.id === id)?.programId);
  const feeDue = !!fee?.required;
  // What completes the admission (someone already studying here isn't registered twice).
  const quotes = (impliedProgram ? impliedProgram.admissionPayments : admissions?.admissionPayments) ?? null;
  const studiesHere = !!user && user.role === "student" && user.schoolId === school?.id;
  const paymentQuote = sponsoring ? quotes?.sponsor : studiesHere ? null : quotes?.applicant;
  // The fee can only be paid by Zelle (no card checkout yet): word it that way.
  const zelleOnly = !!admissions?.paymentOptions && !admissions.paymentOptions.card && admissions.paymentOptions.zelle;

  const hasPrograms = programs.length > 0;
  const programIds = new Set(programs.map((p) => p.id));
  /** Not part of a program on offer: can be applied to on its own. */
  const isStandalone = (courseId: string) => {
    const of = schoolCourses.find((c) => c.id === courseId)?.programId;
    return !of || !programIds.has(of);
  };
  // The chosen program's courses and the stand-alone ones; another program's
  // courses are reached by choosing that program.
  const shownCourses = hasPrograms ? schoolCourses.filter((c) => isStandalone(c.id) || c.programId === selectedProgramId) : schoolCourses;

  const [coursesOf, setCoursesOf] = useState<string | null>(null);
  useEffect(() => {
    if (!courses || !coursesOf) return;
    setCoursesOf(null);
    setSelectedCourseIds((prev) => [...new Set([...prev, ...schoolCourses.filter((c) => c.programId === coursesOf).map((c) => c.id)])]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courses, coursesOf]);
  const chooseProgram = (programId: string | null) => {
    setSelectedProgramId(programId);
    // Another program is another tuition and another smallest share: the sponsor's promise is asked again.
    setSponsor((sp) => (sp.responsible ? { ...sp, responsible: false } : sp));
    // Chosen before the courses arrived (a slow phone): they are added when they do.
    setCoursesOf(courses ? null : programId);
    if (programId) {
      // Picking a program selects its courses (still adjustable below).
      setSelectedCourseIds((prev) => [...prev.filter(isStandalone), ...schoolCourses.filter((c) => c.programId === programId).map((c) => c.id)]);
    } else {
      setSelectedCourseIds((prev) => prev.filter(isStandalone));
    }
  };
  useEffect(() => {
    if (wantedDone || !admissions || isCoursesLoading) return;
    setWantedDone(true);
    if (wantedProgramId && programs.some((p) => p.id === wantedProgramId)) chooseProgram(wantedProgramId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admissions, isCoursesLoading, wantedDone, wantedProgramId]);

  const toggleCourse = (courseId: string) => {
    setSelectedCourseIds((prev) =>
      prev.includes(courseId) ? prev.filter((id) => id !== courseId) : [...prev, courseId],
    );
  };

  const handleFieldChange = (fieldId: string, value: string | boolean) => {
    setFormResponses((prev) => ({ ...prev, [fieldId]: value }));
  };

  // Signing in comes back to the same choice.
  const backQuery = [selectedProgramId ? `program=${selectedProgramId}` : "", sponsoring ? "sponsor=1" : ""].filter(Boolean).join("&");

  const canProceedStep1 = selectedCourseIds.length > 0 || !!selectedProgramId;

  const unanswered = (formConfig?.fields ?? []).find((f) => {
    const val = formResponses[f.id];
    return f.required && (val === undefined || val === "" || val === false);
  });
  const canProceedStep2 = () => !isFormLoading && !formFailed && !unanswered;

  // The school added a question it must have since this page was opened.
  const answerRequired = (body: { code?: string; question?: string }) => {
    if (body.code !== "answer_required") return false;
    void refetchForm();
    goTo("form");
    toast.error(t("schoolSite.apply.answerRequired", { question: body.question ?? "" }));
    return true;
  };

  const nowClosed = () => {
    setClosedMeanwhile(true);
    void refetchSchool();
    void refetchPrograms();
    window.scrollTo({ top: 0 });
  };

  const handleSubmit = async () => {
    if (!school) return;
    if (!user || !session) {
      await submitAsGuest();
      return;
    }

    if (sponsoring) {
      await submitForStatusPage("/api/applications", { Authorization: `Bearer ${session.access_token}` }, {});
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        schoolId: school.id,
        programId: selectedProgramId ?? undefined,
        courseIds: selectedCourseIds,
        // POST /applications reads formResponses as [{ fieldId, value }]
        // and silently drops anything that isn't an array.
        formResponses: Object.entries(formResponses)
          .filter(([, value]) => value !== "" && value !== undefined)
          .map(([fieldId, value]) => ({ fieldId, value: String(value) })),
        message: message.trim() || undefined,
      };

      const res = await fetch("/api/applications", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        // The same id when it is sent again after a lost answer: one application.
        body: JSON.stringify({ ...payload, requestId: submission.idFor(payload) }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (answerRequired(err)) return;
        if (err.code === "applications_closed") return nowClosed();
        if (err.code === "program_closed") throw new Error(t("schoolSite.apply.programClosed"));
        throw new Error(err.error || err.message || t("schoolSite.apply.submitFailed"));
      }

      const created = (await res.json().catch(() => ({}))) as { id?: string; requiresPayment?: boolean };
      // Only Zelle (no card checkout): the status page shows how to pay.
      if (created.requiresPayment && created.id && admissions?.paymentOptions && !admissions.paymentOptions.card) {
        toast.success(t("schoolSite.apply.submittedToast", { school: school.name }));
        setLocation(`/applications/${created.id}`);
        return;
      }
      if (created.requiresPayment && created.id) {
        // Saved as "awaiting payment"; pay on the school's Stripe account.
        // If checkout can't start, the status page has a Pay now button.
        try {
          const { url } = await api<{ url: string | null }>(`/applications/${created.id}/fee-checkout`, {
            method: "POST",
          });
          if (url) {
            leaving();
            window.location.href = url;
            return;
          }
        } catch (err: any) {
          toast.error(err?.message || t("schoolSite.apply.paymentOpenFailed"));
        }
        setLocation(`/applications/${created.id}`);
        return;
      }

      toast.success(t("schoolSite.apply.submittedToast", { school: school.name }));
      // The application's own page: a new applicant has no student dashboard
      // until they're admitted (it would bounce them to the home page).
      setLocation(created.id ? `/applications/${created.id}` : "/dashboard/student");
    } catch (err: any) {
      toast.error(err.message || t("schoolSite.apply.submitFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  /** Someone without an account: their verified email stands in for one (POST /guest-applications). */
  const submitAsGuest = async () => {
    if (!school) return;
    if (!guest.verification) {
      toast.error(t("schoolSite.guest.verifyFirst"));
      goTo("details");
      return;
    }
    await submitForStatusPage("/api/guest-applications", {}, {
      verificationToken: guest.verification.token,
      firstName: guest.firstName.trim(),
      lastName: guest.lastName.trim(),
      locale: getLocale(),
    });
  };

  /** Submits an application whose private status page is opened next (a guest's, or one made by a sponsor). */
  const submitForStatusPage = async (url: string, headers: Record<string, string>, who: Record<string, unknown>) => {
    if (!school) return;
    if (sponsoring && sponsorMissing(sponsor, sponsorEmail)) {
      goTo("sponsor");
      return;
    }
    setSubmitting(true);
    try {
      const application = {
        ...who,
        ...(sponsoring ? { sponsorship: sponsorshipPayload(sponsor, minPercent) } : {}),
        schoolId: school.id,
        programId: selectedProgramId ?? undefined,
        courseIds: selectedCourseIds,
        formResponses: Object.entries(formResponses)
          .filter(([, value]) => value !== "" && value !== undefined)
          .map(([fieldId, value]) => ({ fieldId, value: String(value) })),
        message: message.trim() || undefined,
      };
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ ...application, requestId: submission.idFor(application) }),
      });
      const body = (await res.json().catch(() => ({}))) as { statusToken?: string; requiresPayment?: boolean; code?: string; question?: string; error?: string; minPercent?: number };
      if (!res.ok || !body.statusToken) {
        if (answerRequired(body)) return;
        if (body.code === "email_not_verified") {
          // The confirmation expired or was used: confirm the email again.
          setGuest((g) => ({ ...g, verification: null }));
          toast.error(t("schoolSite.guest.verifyAgain"));
          goTo("details");
          return;
        }
        if (body.code === "applications_closed") return nowClosed();
        if (body.code === "program_closed") throw new Error(t("schoolSite.apply.programClosed"));
        if (sponsoring && body.code) throw new Error(givingErrorText(body, body.error || t("schoolSite.apply.submitFailed")));
        throw new Error(body.error || t("schoolSite.apply.submitFailed"));
      }
      rememberStatusToken(body.statusToken);
      toast.success(t("schoolSite.apply.submittedToast", { school: school.name }));
      // A fee payable by card: straight to Stripe (the status page has Pay now too).
      if (body.requiresPayment && admissions?.paymentOptions?.card) {
        try {
          const co = await fetch("/api/guest-applications/fee-checkout", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token: body.statusToken }),
          });
          const { url } = (await co.json().catch(() => ({}))) as { url?: string | null };
          if (co.ok && url) {
            leaving();
            rememberStatusToken(body.statusToken, true);
            window.location.href = url;
            return;
          }
        } catch {
          /* the status page offers Pay now */
        }
      }
      setLocation(`/applications/status#${body.statusToken}`);
    } catch (err: any) {
      toast.error(err.message || t("schoolSite.apply.submitFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  if (isSchoolLoading || isAuthLoading) {
    return (
      <PublicLayout>
        <div className="container mx-auto px-4 py-16 max-w-3xl" role="status" aria-label={t("schoolSite.loading")}>
          <Skeleton className="h-12 w-3/4 mb-4" />
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      </PublicLayout>
    );
  }

  if (!school && unavailable) return <SchoolUnavailable />;

  // No answer isn't "no such school".
  if (!school && loadFailed(schoolErr)) {
    return (
      <PublicLayout>
        <div className="container mx-auto max-w-lg px-4 py-28"><LoadFailed onRetry={() => void refetchSchool()} /></div>
      </PublicLayout>
    );
  }

  if (!school) {
    return (
      <PublicLayout>
        <div className="container mx-auto px-4 py-28 text-center max-w-lg">
          <h1 className="sq-h2 text-ink mb-4">{t("schoolSite.notFound.eyebrow")}</h1>
          <p className="text-ink-soft mb-8">
            {t("schoolSite.apply.notFoundBody")}
          </p>
          <Link href="/onboarding/join" className={goldCta}>
            {t("auth.join.title")}
          </Link>
        </div>
      </PublicLayout>
    );
  }

  const schoolRecord = school as unknown as Record<string, unknown> & { name: string; slug: string };

  // Closed (the school, or the program they came for): leave a name and an address to be told.
  const schoolClosed = closedMeanwhile || !(school as any).applicationsOpen;
  const waitFor = !schoolClosed && !sponsoring && wantedProgramId ? (admissions?.opening ?? []).find((p) => p.id === wantedProgramId) : undefined;
  if (schoolClosed || waitFor) {
    if (isProgramsLoading) {
      return (
        <SchoolShell school={schoolRecord}>
          <div className="container mx-auto max-w-lg px-4 py-28" role="status" aria-label={t("schoolSite.loading")}><Skeleton className="h-64 w-full rounded-xl" /></div>
        </SchoolShell>
      );
    }
    // Without the programs and the school's own words they would join for something else than they came for.
    if (programsFailed) {
      return (
        <SchoolShell school={schoolRecord}>
          <div className="container mx-auto max-w-lg px-4 py-28"><LoadFailed onRetry={() => void refetchPrograms()} /></div>
        </SchoolShell>
      );
    }

    return (
      <SchoolShell school={schoolRecord}>
        <div className="container mx-auto max-w-lg px-4 py-16 sm:py-24">
          <WaitlistForm
            key={waitFor?.id ?? "school"}
            school={{ id: school.id, name: school.name }}
            programs={waitFor ? [waitFor] : [...programs.map((p) => ({ id: p.id, name: p.name })), ...(admissions?.opening ?? [])]}
            chosen={closedMeanwhile ? selectedProgramId : wantedProgramId}
            fixed={!!waitFor}
            words={admissions?.waitlist}
            meanwhile={closedMeanwhile ? (isGuest ? { name: `${guest.firstName} ${guest.lastName}`.trim(), email: guest.email.trim() } : { name: `${user?.firstName ?? ""} ${user?.lastName ?? ""}`.trim(), email: user?.email ?? "" }) : null}
            opensAt={(school as unknown as { applicationsOpenAt?: string | null }).applicationsOpenAt ?? null}
          />
          <div className="mt-8 flex flex-wrap justify-center gap-2">
            <Button asChild variant="outline">
              <Link href={`/${school.slug}`}>{t("schoolSite.apply.backTo", { school: school.name })}</Link>
            </Button>
            <Button asChild variant="ghost">
              <Link href="/onboarding/join">{t("schoolSite.apply.findAnother")}</Link>
            </Button>
          </div>
        </div>
      </SchoolShell>
    );
  }

  // A sponsor link to a school that doesn't offer it (any more): never a plain application in the student's place.
  if (sponsoring && !sponsorOffer) {
    return (
      <SchoolShell school={schoolRecord}>
        <div className="container mx-auto px-4 py-28 text-center max-w-lg">
          {!giving && !givingFailed ? (
            <Loader2 className="mx-auto h-6 w-6 animate-spin" aria-label={t("schoolSite.loading")} />
          ) : (
            <>
              <h1 className="sq-h2 text-[color:var(--school-heading)] mb-4">{t(givingFailed ? "giving.donate.failedTitle" : "giving.sponsor.offTitle")}</h1>
              <p className="text-muted-foreground mb-8" data-testid="sponsor-off">{t(givingFailed ? "giving.donate.failedBody" : "giving.sponsor.offBody", { school: school.name })}</p>
              {givingFailed ? (
                <Button variant="outline" onClick={() => void refetchGiving()}>{t("common.retry")}</Button>
              ) : (
                <Button asChild variant="outline"><Link href={`/${school.slug}`}>{t("schoolSite.apply.backTo", { school: school.name })}</Link></Button>
              )}
            </>
          )}
        </div>
      </SchoolShell>
    );
  }

  return (
    <SchoolShell school={schoolRecord}>
      <div className="container mx-auto px-4 py-10 sm:py-14 max-w-3xl">
        <Button variant="ghost" size="sm" asChild className="mb-6 -ml-2 min-h-11 text-ink-soft hover:text-ink">
          <Link href={`/${school.slug}`}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            {t("schoolSite.apply.backTo", { school: school.name })}
          </Link>
        </Button>

        <div className="text-center mb-10">
          <p className="sq-eyebrow text-ink-soft">{t(sponsoring ? "giving.sponsor.eyebrow" : "schoolSite.apply.eyebrow")}</p>
          <h1 className="sq-h2 mt-3 text-[color:var(--school-heading)]">
            {t(sponsoring ? "giving.sponsor.title" : "schoolSite.apply.title", { school: school.name })}
          </h1>
          <p className="text-ink-soft mt-3">{t(sponsoring ? "giving.sponsor.lead" : "schoolSite.apply.lead", { school: school.name })}</p>
          {sponsorOffer && (
            <p className="mt-3 text-sm text-ink-soft">
              <Link href={`${applyPath}${sponsoring ? "" : "?sponsor=1"}`} className="font-medium text-ink underline underline-offset-4" data-testid="sponsor-switch">
                {t(sponsoring ? "giving.sponsor.switchToSelf" : "giving.sponsor.switchToSponsor")}
              </Link>
            </p>
          )}
        </div>

        <StepIndicator steps={steps} current={stepIdx + 1} hasPrograms={hasPrograms} />
        <h2 ref={stepHeading} tabIndex={-1} className="sr-only" data-testid="apply-step-name">
          {`${t("help.player.stepOf", { n: stepIdx + 1, total: steps.length })}: ${stepName(current, hasPrograms)}`}
        </h2>

        {current === "details" && (
          <GuestDetailsStep
            schoolId={school.id}
            schoolName={school.name}
            value={guest}
            onChange={setGuest}
            sponsoring={sponsoring}
            onClosed={nowClosed}
            onContinue={() => goTo(sponsoring ? "sponsor" : "form")}
            signInHref={`/auth/login?redirect=${encodeURIComponent(applyPath + (backQuery ? `?${backQuery}` : ""))}`}
          />
        )}
        {current === "details" && (
          <Button variant="ghost" className="mt-4 -ml-2" onClick={() => goTo("courses")}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            {t("common.back")}
          </Button>
        )}

        {current === "sponsor" && (
          <SponsorStep
            schoolName={school.name}
            sponsorEmail={sponsorEmail}
            minPercent={minPercent}
            tuition={sponsoredTuition}
            value={sponsor}
            onChange={setSponsor}
            onBack={() => goTo(isGuest ? "details" : "courses")}
            onContinue={() => goTo("form")}
          />
        )}

        {current === "courses" && (
          <div className="space-y-6">
            {isProgramsLoading && <Skeleton className="h-40 w-full rounded-xl" />}
            {programsFailed && (
              <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 space-y-3" role="alert" data-testid="programs-failed">
                <p className="text-sm text-foreground">{t("schoolSite.apply.programsFailed")}</p>
                <Button variant="outline" size="sm" onClick={() => void refetchPrograms()}>{t("common.retry")}</Button>
              </div>
            )}
            {hasPrograms && (
              <div className="space-y-3" data-testid="program-picker">
                <div>
                  <h2 className="font-serif text-2xl sm:text-[1.75rem] font-semibold text-foreground mb-1">
                    {t("schoolSite.apply.chooseProgram")}
                  </h2>
                  <p className="text-muted-foreground text-sm">{t("schoolSite.apply.chooseProgramLead")}</p>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {programs.map((p) => {
                    const active = selectedProgramId === p.id;
                    const hint = installmentText(p.price);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => chooseProgram(active ? null : p.id)}
                        aria-pressed={active}
                        className={cn(
                          "min-w-0 text-left rounded-xl border-2 p-4 transition-all",
                          active ? "border-primary bg-primary/5" : "border-border hover:border-primary/50",
                        )}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                          <div className="min-w-0 flex-1 basis-32">
                            <p className="font-semibold text-foreground flex items-start gap-1.5">
                              <Layers className="h-4 w-4 text-primary shrink-0" />
                              <span className="min-w-0 break-words">{p.name}</span>
                            </p>
                            {p.level && <p className="text-xs text-muted-foreground mt-0.5">{p.level}</p>}
                            {p.startDate && p.endDate && (
                              <p className="text-xs text-muted-foreground mt-0.5" data-testid="apply-program-dates">
                                {t("schoolSite.pricing.dates", { start: day(p.startDate), end: day(p.endDate) })}
                              </p>
                            )}
                          </div>
                          <div className="text-right shrink-0">
                            <p
                              className={cn(
                                "font-bold",
                                p.price && p.price.amountCents > 0 ? "text-foreground" : "text-success",
                              )}
                            >
                              {priceText(p.price)}
                            </p>
                            {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
                          </div>
                        </div>
                        {p.description && <p className="text-sm text-muted-foreground mt-2 line-clamp-3">{p.description}</p>}
                        <PrerequisiteNote value={p.prerequisite} detail={active ? "apply" : undefined} className="text-xs text-foreground mt-2" />
                        {p.price?.pricingNote && p.price.amountCents > 0 && (
                          <p className="text-xs text-muted-foreground mt-2">{p.price.pricingNote}</p>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {feeDue && fee && (
              <div
                className="flex items-start gap-3 rounded-xl border border-warning/30 bg-warning/10 p-4"
                data-testid="fee-notice"
              >
                <CreditCard className="h-5 w-5 text-warning shrink-0 mt-0.5" />
                <p className="text-sm text-foreground">
                  {rich(t(zelleOnly ? "zelle.fee.notice" : "schoolSite.apply.feeNotice", { amount: formatMoneyCents(fee.amountCents, fee.currency) }), {
                    b: (s) => <strong>{s}</strong>,
                  })}
                </p>
              </div>
            )}

            <AdmissionPaymentNotice quote={paymentQuote} sponsoring={sponsoring} />

            {(!hasPrograms || shownCourses.length > 0) && !isProgramsLoading && !programsFailed && (
            <div>
              <h2 className="font-serif text-2xl sm:text-[1.75rem] font-semibold text-foreground mb-1">
                {t("schoolSite.apply.selectCourses")}
              </h2>
              <p className="text-muted-foreground text-sm">{t("schoolSite.apply.selectCoursesLead")}</p>
            </div>
            )}

            {isProgramsLoading || programsFailed ? null : coursesFailed && !courses ? (
              <LoadFailed onRetry={() => void refetchCourses()} />
            ) : hasPrograms && shownCourses.length === 0 ? null : isCoursesLoading ? (
              <div className="space-y-3">
                {[1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-20 w-full rounded-xl" />
                ))}
              </div>
            ) : schoolCourses.length === 0 ? (
              <Card className="border-dashed bg-muted/20">
                <CardContent className="flex flex-col items-center justify-center p-12 text-center">
                  <BookOpen className="h-10 w-10 text-muted-foreground/40 mb-3" />
                  <p className="font-medium text-foreground">{t("schoolSite.apply.noCoursesTitle")}</p>
                  <p className="text-sm text-muted-foreground mt-1">
                    {t("schoolSite.apply.noCoursesBody")}
                  </p>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-3">
                {shownCourses.map((course) => {
                  const isSelected = selectedCourseIds.includes(course.id);
                  return (
                    <Card
                      key={course.id}
                      className={cn(
                        "cursor-pointer transition-all border-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isSelected ? "border-primary bg-primary/5" : "border-border hover:border-primary/50",
                      )}
                      onClick={() => toggleCourse(course.id)}
                      {...pressable(() => toggleCourse(course.id), "checkbox")}
                      aria-checked={isSelected}
                      aria-label={course.title}
                    >
                      <CardContent className="flex items-center gap-4 p-4">
                        <div
                          className={cn(
                            "h-5 w-5 rounded border-2 flex items-center justify-center shrink-0 transition-colors",
                            isSelected ? "bg-primary border-primary" : "border-muted-foreground/40",
                          )}
                        >
                          {isSelected && <Check className="h-3 w-3 text-primary-foreground" />}
                        </div>
                        <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                          <BookOpen className="h-5 w-5 text-primary" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-start gap-2 flex-wrap">
                            <p className="min-w-0 break-words font-semibold text-foreground">{course.title}</p>
                            {course.code && (
                              <Badge variant="secondary" className="text-xs shrink-0">
                                {course.code}
                              </Badge>
                            )}
                          </div>
                          {course.teacherName && (
                            <p className="text-sm text-muted-foreground flex items-center gap-1 mt-0.5">
                              <GraduationCap className="h-3.5 w-3.5" />
                              {course.teacherName}
                            </p>
                          )}
                          {course.description && (
                            <p className="text-xs text-muted-foreground mt-1 line-clamp-1">{course.description}</p>
                          )}
                        </div>
                        {course.studentCount != null && (
                          <div className="text-right shrink-0 hidden sm:block">
                            <p className="text-xs text-muted-foreground flex items-center gap-1">
                              <Users className="h-3 w-3" />
                              {course.studentCount}
                            </p>
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}

            {selectedCourseIds.length > 0 && (
              <p className="text-sm text-primary font-medium">
                {t("schoolSite.apply.coursesSelected", { count: selectedCourseIds.length })}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
              {hasPrograms && !canProceedStep1 && (
                <p className="text-sm text-muted-foreground" data-testid="choose-program-hint">{t("schoolSite.apply.chooseToContinue")}</p>
              )}
              <Button
                onClick={() => goTo(isGuest ? "details" : sponsoring ? "sponsor" : "form")}
                disabled={isProgramsLoading || programsFailed || (!canProceedStep1 && (hasPrograms || schoolCourses.length > 0))}
                data-testid="apply-continue"
              >
                {t("common.continue")}
                <ArrowRight className="ml-2 h-4 w-4" />
              </Button>
            </div>
          </div>
        )}

        {current === "form" && (
          <div className="space-y-6">
            <div>
              <h2 className="font-serif text-2xl sm:text-[1.75rem] font-semibold text-foreground mb-1">
                {t("schoolSite.apply.steps.form")}
              </h2>
              <p className="text-muted-foreground text-sm">{sponsoring ? t("giving.sponsor.formLead", { student: sponsor.studentFirstName }) : t("schoolSite.apply.formLead")}</p>
            </div>

            {isFormLoading ? (
              <div className="space-y-4">
                {[1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-16 w-full rounded-lg" />
                ))}
              </div>
            ) : formFailed ? (
              <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 space-y-3" role="alert" data-testid="form-failed">
                <p className="text-sm text-foreground">{t("schoolSite.apply.formFailed")}</p>
                <Button variant="outline" size="sm" onClick={() => void refetchForm()}>{t("common.retry")}</Button>
              </div>
            ) : formConfig?.fields && formConfig.fields.length > 0 ? (
              <div className="space-y-5">
                {formConfig.fields.map((field) => (
                  <div key={field.id} className="space-y-1.5">
                    <Label id={`${field.id}-label`} htmlFor={field.id} className="text-sm font-medium">
                      {field.label}
                      {field.required && <span className="text-destructive ml-1">*</span>}
                    </Label>
                    <FormFieldRenderer
                      field={field}
                      value={formResponses[field.id] ?? ""}
                      onChange={(v) => handleFieldChange(field.id, v)}
                    />
                  </div>
                ))}
              </div>
            ) : (
              <Card className="bg-muted/20">
                <CardContent className="p-6">
                  <p className="text-sm text-muted-foreground text-center mb-4">
                    {t("schoolSite.apply.noFields")}
                  </p>
                  <div className="space-y-1.5">
                    <Label htmlFor="message">{t("schoolSite.apply.messageLabel")}</Label>
                    <Textarea
                      id="message"
                      placeholder={t("schoolSite.apply.messagePlaceholder")}
                      className="min-h-[120px]"
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                    />
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Why Review can't be pressed yet. */}
            {unanswered && !isFormLoading && !formFailed && (
              <p className="text-right text-sm text-muted-foreground" data-testid="apply-unanswered">{t("schoolSite.apply.answerRequired", { question: unanswered.label })}</p>
            )}
            <div className="flex justify-between pt-2">
              <Button variant="outline" onClick={() => goTo(sponsoring ? "sponsor" : isGuest ? "details" : "courses")}>
                <ArrowLeft className="mr-2 h-4 w-4" />
                {t("common.back")}
              </Button>
              <Button data-testid="apply-review" onClick={() => goTo("review")} disabled={!canProceedStep2() || (isGuest && !guest.verification)}>
                {t("schoolSite.apply.reviewButton")}
                <ArrowRight className="ml-2 h-4 w-4" />
              </Button>
            </div>
          </div>
        )}

        {current === "review" && (
          <div className="space-y-6">
            <div>
              <h2 className="font-serif text-2xl sm:text-[1.75rem] font-semibold text-foreground mb-1">
                {t("schoolSite.apply.reviewTitle")}
              </h2>
              <p className="text-muted-foreground text-sm">{t("schoolSite.apply.reviewLead")}</p>
            </div>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <GraduationCap className="h-4 w-4 text-primary" />
                  {t("schoolSite.apply.school")}
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                <p className="font-medium text-foreground">{school.name}</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <BookOpen className="h-4 w-4 text-primary" />
                  {t("schoolSite.apply.selectedCourses", { n: selectedCourseIds.length })}
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0 space-y-2">
                {selectedCourseIds.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("schoolSite.apply.noCoursesSelected")}</p>
                ) : (
                  schoolCourses
                    .filter((c) => selectedCourseIds.includes(c.id))
                    .map((c) => (
                      <div key={c.id} className="flex items-center gap-2">
                        <Check className="h-4 w-4 text-primary shrink-0" />
                        <span className="text-sm text-foreground">{c.title}</span>
                        {c.code && (
                          <Badge variant="outline" className="text-xs">
                            {c.code}
                          </Badge>
                        )}
                      </div>
                    ))
                )}
              </CardContent>
            </Card>

            {impliedProgram && (
              <Card data-testid="review-program">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base flex items-center gap-2">
                    <Layers className="h-4 w-4 text-primary" />
                    {t("schoolSite.pricing.program")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="pt-0 flex items-start justify-between gap-3">
                  <div>
                    <p className="font-medium text-foreground">{impliedProgram.name}</p>
                    {impliedProgram.price?.pricingNote && impliedProgram.price.amountCents > 0 && (
                      <p className="text-xs text-muted-foreground mt-0.5">{impliedProgram.price.pricingNote}</p>
                    )}
                  </div>
                  <div className="text-right">
                    <p className="font-bold">{t("schoolSite.apply.tuitionLine", { price: priceText(impliedProgram.price) })}</p>
                    {installmentText(impliedProgram.price) && (
                      <p className="text-xs text-muted-foreground">{installmentText(impliedProgram.price)}</p>
                    )}
                    <p className="text-xs text-muted-foreground mt-0.5">{t("schoolSite.apply.payableAfter")}</p>
                  </div>
                </CardContent>
              </Card>
            )}

            {feeDue && fee && (
              <Card className="border-warning/40" data-testid="review-fee">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base flex items-center gap-2">
                    <CreditCard className="h-4 w-4 text-warning" />
                    {t("schoolSite.apply.applicationFee")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="pt-0 space-y-1">
                  <div className="flex justify-between text-sm font-semibold">
                    <span>{t("schoolSite.apply.dueNow")}</span>
                    <span>{formatMoneyCents(fee.amountCents, fee.currency)}</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {zelleOnly ? t("zelle.fee.reviewBody", { school: school.name }) : t("schoolSite.apply.feeReviewBody", { school: school.name })}
                  </p>
                </CardContent>
              </Card>
            )}

            <AdmissionPaymentNotice quote={paymentQuote} sponsoring={sponsoring} testId="review-admission-payment" />

            {/* Stand-alone courses only: a course inside a program is billed the
                program's tuition, never a price of its own (the server refuses it too). */}
            {session && !sponsoring && standaloneSelected.length > 0 && !impliedProgram && (
              <TuitionSummary courseIds={standaloneSelected} accessToken={session.access_token} onLeave={leaving} />
            )}

            {formConfig?.fields && formConfig.fields.length > 0 && (
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base flex items-center gap-2">
                    <FileText className="h-4 w-4 text-primary" />
                    {t("schoolSite.apply.responses")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="pt-0 space-y-3">
                  {formConfig.fields.map((field) => {
                    const val = formResponses[field.id];
                    return (
                      <div key={field.id}>
                        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                          {field.label}
                        </p>
                        <p className="text-sm text-foreground mt-0.5 whitespace-pre-line break-words">
                          {val === undefined || val === ""
                            ? t("schoolSite.apply.notAnswered")
                            : typeof val === "boolean"
                              ? val
                                ? t("common.yes")
                                : t("common.no")
                              : String(val)}
                        </p>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            )}

            {message && (
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">{t("schoolSite.apply.yourMessage")}</CardTitle>
                </CardHeader>
                <CardContent className="pt-0">
                  <p className="text-sm text-foreground whitespace-pre-wrap">{message}</p>
                </CardContent>
              </Card>
            )}

            {sponsoring && (
              <Card className="border-primary/30 bg-primary/5" data-testid="review-sponsorship">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base flex items-center gap-2">
                    <HeartHandshake className="h-4 w-4 text-primary" />
                    {t("giving.sponsor.reviewStudent")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="pt-0 space-y-3 text-sm">
                  <div>
                    <p className="font-medium text-foreground break-words">{sponsor.studentFirstName} {sponsor.studentLastName}</p>
                    <p className="text-muted-foreground break-all">{sponsor.studentEmail}</p>
                  </div>
                  <p className="text-foreground">
                    {sponsoredTuition
                      ? t("giving.sponsor.reviewShareAmount", { percent: sponsorPercent(sponsor, minPercent), amount: moneyText(shareCents(sponsoredTuition.amountCents, sponsorPercent(sponsor, minPercent)), sponsoredTuition.currency) })
                      : t("giving.sponsor.reviewShare", { percent: sponsorPercent(sponsor, minPercent) })}
                  </p>
                  <p className="text-xs text-muted-foreground">{t("giving.sponsor.surprise", { school: school.name })}</p>
                  <Button variant="outline" size="sm" onClick={() => goTo("sponsor")}>{t("giving.sponsor.edit")}</Button>
                </CardContent>
              </Card>
            )}

            <Card className="bg-muted/20 border-muted" data-testid="review-applicant">
              <CardContent className="p-4">
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-full bg-muted flex items-center justify-center shrink-0">
                    <span className="text-sm font-bold text-foreground">
                      {(isGuest ? guest.firstName : user?.firstName)?.[0]}
                      {(isGuest ? guest.lastName : user?.lastName)?.[0]}
                    </span>
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground break-words">
                      {isGuest ? `${guest.firstName} ${guest.lastName}` : `${user?.firstName ?? ""} ${user?.lastName ?? ""}`}
                    </p>
                    <p className="text-xs text-muted-foreground break-all">{isGuest ? guest.verification?.email : user?.email}</p>
                    {sponsoring && <p className="text-xs text-muted-foreground">{t("giving.sponsor.reviewYou", { phone: sponsor.phone, relationship: relationshipLabel(sponsor) })}</p>}
                    {isGuest && guest.verification && (
                      <p className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-success">
                        <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        {t("schoolSite.guest.emailVerified")}
                      </p>
                    )}
                  </div>
                </div>
                {isGuest && !sponsoring && (
                  <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
                    <MailCheck className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                    {t("schoolSite.guest.afterSubmit", { school: school.name })}
                  </p>
                )}
              </CardContent>
            </Card>

            <p className="text-xs text-muted-foreground text-center">
              {t("schoolSite.apply.agree")}
            </p>

            <div className="flex justify-between pt-2">
              <Button variant="outline" onClick={() => goTo("form")}>
                <ArrowLeft className="mr-2 h-4 w-4" />
                {t("common.back")}
              </Button>
              <Button data-testid="apply-submit" onClick={handleSubmit} disabled={submitting} size="lg">
                {submitting ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    {t("schoolSite.apply.submitting")}
                  </>
                ) : feeDue && fee ? (
                  <>
                    {zelleOnly ? t("zelle.fee.submit") : t("schoolSite.apply.submitAndPay", { amount: formatMoneyCents(fee.amountCents, fee.currency) })}
                    <CreditCard className="ml-2 h-4 w-4" />
                  </>
                ) : (
                  <>
                    {t("schoolSite.apply.submit")}
                    <CheckCircle2 className="ml-2 h-4 w-4" />
                  </>
                )}
              </Button>
            </div>
          </div>
        )}
      </div>
    </SchoolShell>
  );
}
