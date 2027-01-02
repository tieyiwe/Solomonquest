import { TimeZoneSelect } from "@/components/forms/TimeZoneSelect";
import { browserZone } from "@/lib/schoolDay";
import { useCallback, useEffect, useRef, useState } from "react";
import { PhoneInput } from "@/components/forms/PhoneInput";
import { CountrySelect } from "@/components/forms/CountrySelect";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { ArrowLeft, Check, CheckCircle2, Clock, Loader2, XCircle } from "lucide-react";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { Container, Eyebrow, PaperBackdrop, PaperCard, goldCta, inlineLink } from "@/components/public/Primitives";
import { authInput, authLabel, authSubmit } from "@/components/public/AuthShell";
import { supabase } from "@/lib/supabase";
import { Link, useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey } from "@workspace/api-client-react";
import { useSteps } from "@/lib/steps";
import { useKeptForm, useKeptState } from "@/lib/keptState";
import { LoadFailed } from "@/components/common/States";
import { useAuth } from "@/contexts/AuthContext";
import { platformRefusal, usePlatformStatus } from "@/lib/platformStatus";
import { acceptInvite, PENDING_INVITE_KEY, PENDING_SCHOOL_KEY } from "@/lib/joinSchool";
import { dashboardPathForRole } from "@/lib/roleHome";
import { rich } from "@/components/public/RichText";
import { SUPPORTED_LANGUAGES, t } from "@/i18n";
import { EmailCodeBox, useEmailVerification } from "@/components/account/EmailVerification";

// Built at render so validation messages are in the current language.
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/;

const makeRequestSchema = () =>
  z.object({
    name: z.string().min(2, t("auth.setup.nameRequired")),
    phone: z.string().optional(),
    suggestedSchoolName: z.string().min(2, t("auth.setup.schoolNameRequired")),
    requestedSlug: z.string().regex(SLUG_RE, t("auth.setup.slugInvalid")),
    country: z.string().optional(),
    website: z
      .string()
      .optional()
      .refine((v) => !v || /^https?:\/\/\S+\.\S+$/i.test(v), t("auth.setup.websiteInvalid")),
    expectedStudents: z
      .string()
      .optional()
      .refine((v) => !v || /^\d{1,7}$/.test(v), t("auth.setup.expectedInvalid")),
    defaultLocale: z.string().optional(),
    timeZone: z.string().optional(),
    reason: z.string().optional(),
  });

/** "École Saint-Jérôme" -> "ecole-saint-jerome" (same rule as the server). */
function slugify(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)+/g, "")
      .slice(0, 50)
      .replace(/-+$/g, "")
  );
}

type SlugState = "idle" | "checking" | "available" | "taken" | "reserved" | "invalid";

type RequestFormValues = z.infer<ReturnType<typeof makeRequestSchema>>;

interface SchoolRequest {
  id: string;
  status: "pending" | "approved" | "rejected";
  suggestedSchoolName: string;
  requestedSlug?: string | null;
  reviewNotes: string | null;
  createdAt: string;
  /** The requester confirmed their sign-in email (school-request-email-codes.sql). */
  emailVerifiedAt?: string | null;
}

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const token = session?.access_token;
  const res = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const e = new Error((err as any).error ?? (err as any).message ?? `Request failed: ${res.status}`) as Error & { field?: string; code?: string; data?: Record<string, unknown> };
    e.field = (err as any).field;
    e.code = (err as any).code;
    e.data = err as Record<string, unknown>;
    throw e;
  }
  return res.json() as Promise<T>;
}

export default function OnboardingSetup() {
  const { registrationOpen } = usePlatformStatus();
  const [existingRequest, setExistingRequest] = useState<SchoolRequest | null | undefined>(undefined);
  // A request sent before codes existed waits for the email to be confirmed.
  const emailVerification = useEmailVerification();
  const [submitting, setSubmitting] = useState(false);
  const [joiningPending, setJoiningPending] = useState(false);
  const { user, session } = useAuth();
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();

  // A read that failed is not "no request": the empty form would be filled in, and refused, a second time.
  const [requestFailed, setRequestFailed] = useState(false);
  const loadRequest = useCallback(() => {
    setRequestFailed(false);
    apiFetch<SchoolRequest | null>("/api/school-requests/mine")
      .then(setExistingRequest)
      .catch(() => setRequestFailed(true));
  }, []);
  useEffect(loadRequest, [loadRequest]);

  // An account made by the retired "Join a school" sign-up carries the school
  // it meant to join. Joining that way is gone (schools admit students by
  // application), so it is pointed to applying instead of being joined.
  const meta = session?.user?.user_metadata as Record<string, unknown> | undefined;
  const pendingSchoolId = meta?.[PENDING_SCHOOL_KEY];
  const wantedToJoin = typeof pendingSchoolId === "string" && !!pendingSchoolId && !user?.schoolId;
  const pendingInvite = meta?.[PENDING_INVITE_KEY];

  // Same for an invitation accepted before email confirmation.
  useEffect(() => {
    if (typeof pendingInvite !== "string" || !pendingInvite || user?.schoolId) return;
    let cancelled = false;
    setJoiningPending(true);
    acceptInvite(pendingInvite)
      .then(async (result) => {
        if (cancelled) return;
        if ("error" in result) {
          toast.error(result.error);
          setJoiningPending(false);
          return;
        }
        await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
        toast.success(t("auth.setup.inviteAccepted"));
        setLocation(dashboardPathForRole(result.role));
      })
      .catch(() => !cancelled && setJoiningPending(false));
    return () => {
      cancelled = true;
    };
  }, [pendingInvite, user?.schoolId, queryClient, setLocation]);


  // "Add another school" (from the school switcher / All my schools) opens
  // this page with ?new=1: an admin of one school asks for a second one.
  const wantsAnother = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("new") === "1";
  const fullName = [user?.firstName, user?.lastName].filter(Boolean).join(" ");

  const form = useForm<RequestFormValues>({
    resolver: zodResolver(makeRequestSchema()),
    defaultValues: {
      name: fullName,
      phone: "",
      suggestedSchoolName: "",
      requestedSlug: "",
      country: "",
      website: "",
      expectedStudents: "",
      defaultLocale: "en",
      timeZone: browserZone(),
      reason: "",
    },
  });
  useEffect(() => {
    if (fullName && !form.getValues("name")) form.setValue("name", fullName);
  }, [fullName, form]);

  // The web address follows the school name until the person edits it.
  const slugTouched = useRef(false);
  useKeptForm("setup:form", form, (v) => { slugTouched.current = v.requestedSlug !== slugify(v.suggestedSchoolName ?? ""); });
  const schoolName = form.watch("suggestedSchoolName");
  const slug = form.watch("requestedSlug");
  useEffect(() => {
    if (!slugTouched.current) form.setValue("requestedSlug", slugify(schoolName ?? ""), { shouldValidate: !!schoolName });
  }, [schoolName, form]);

  const [slugState, setSlugState] = useState<SlugState>("idle");
  useEffect(() => {
    if (!slug) return setSlugState("idle");
    if (!SLUG_RE.test(slug)) return setSlugState("invalid");
    setSlugState("checking");
    let wanted = true; // the answer for an address since changed says nothing about this one
    const timer = setTimeout(() => {
      apiFetch<{ available: boolean; reason?: string }>(`/api/schools/slug-check?slug=${encodeURIComponent(slug)}`)
        .then((r) => wanted && setSlugState(r.available ? "available" : r.reason === "reserved" ? "reserved" : r.reason === "invalid" ? "invalid" : "taken"))
        .catch(() => wanted && setSlugState("idle"));
    }, 350);
    return () => {
      wanted = false;
      clearTimeout(timer);
    };
  }, [slug]);

  // The request's email is confirmed with a 6-digit code sent to the
  // sign-in email (POST /school-requests/send-code), then sent with it.
  const [codeStep, setCodeStep] = useKeptState<{ values: RequestFormValues; email: string } | null>("setup:codeStep", null);
  const [code, setCode] = useKeptState("setup:code", "");
  const [codeError, setCodeError] = useState("");
  // The phone's Back button goes from the code to the form, not away from both.
  const lastCodeStep = useRef(codeStep);
  const setStepNo = useCallback((n: number) => setCodeStep(n === 0 ? null : lastCodeStep.current), [setCodeStep]);
  const { goTo } = useSteps(codeStep ? 1 : 0, setStepNo, (!!codeStep || !!schoolName) && existingRequest?.status !== "pending");
  const showCodeStep = (next: NonNullable<typeof codeStep>) => {
    lastCodeStep.current = next;
    setCodeStep(next);
    goTo(1);
  };
  const [resendWait, setResendWait] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  // On a phone the form is long: bring the code step into view and focus the box.
  const codeStepRef = useRef<HTMLDivElement | null>(null);
  const showingCodeStep = !!codeStep;
  useEffect(() => {
    if (!showingCodeStep) return;
    codeStepRef.current?.scrollIntoView({ block: "center" });
    (document.getElementById("setup-code") as HTMLInputElement | null)?.focus({ preventScroll: true });
  }, [showingCodeStep]);
  useEffect(() => {
    if (resendWait <= 0) return;
    const timer = setTimeout(() => setResendWait((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(timer);
  }, [resendWait]);

  const codeErrorText = (error: any): string => {
    switch (error?.code) {
      case "wrong_code": return t("auth.setup.code.wrong", { count: Number(error?.data?.attemptsLeft ?? 0) });
      case "code_expired": return t("auth.setup.code.expired");
      case "too_many_attempts": return t("auth.setup.code.tooMany");
      case "no_code": case "code_used": return t("auth.setup.code.noCode");
      case "email_code_required": return t("auth.setup.code.required");
      case "too_many_codes": return t("auth.setup.code.tooManyCodes");
      case "code_cooldown": return t("auth.setup.code.cooldown", { seconds: Number(error?.data?.retryAfterSeconds ?? 60) });
      default: return error?.message || t("auth.setup.code.sendFailed");
    }
  };

  /** Emails a code; true when one was sent now or a minute ago (the person can type it). */
  async function sendCode(values: RequestFormValues, resend: boolean): Promise<boolean> {
    setSendingCode(true);
    setCodeError("");
    try {
      const r = await apiFetch<{ email: string; resendAfterSeconds: number }>("/api/school-requests/send-code", {
        method: "POST",
        body: JSON.stringify({ suggestedSchoolName: values.suggestedSchoolName }),
      });
      showCodeStep({ values, email: r.email });
      setResendWait(r.resendAfterSeconds ?? 60);
      if (resend) toast.success(t("auth.setup.code.resent", { email: r.email }));
      return true;
    } catch (error: any) {
      if (error?.code === "code_cooldown" && typeof error?.data?.email === "string") {
        // A code went out less than a minute ago: type that one.
        showCodeStep({ values, email: error.data.email });
        setResendWait(Number(error.data.retryAfterSeconds ?? 60));
        if (resend) setCodeError(codeErrorText(error));
        return true;
      }
      if (codeStep) setCodeError(codeErrorText(error));
      else toast.error(codeErrorText(error));
      return false;
    } finally {
      setSendingCode(false);
    }
  }

  async function onSubmit(data: RequestFormValues) {
    if (slugState === "taken" || slugState === "reserved") {
      form.setError("requestedSlug", { message: t(slugState === "taken" ? "auth.setup.slugTaken" : "auth.setup.slugReserved") });
      return;
    }
    setCode("");
    await sendCode(data, false);
  }

  async function confirmCode() {
    if (!codeStep) return;
    if (!/^\d{6}$/.test(code.trim())) {
      setCodeError(t("auth.setup.code.required"));
      return;
    }
    const data = codeStep.values;
    setSubmitting(true);
    setCodeError("");
    try {
      const created = await apiFetch<SchoolRequest>("/api/school-requests", {
        method: "POST",
        body: JSON.stringify({ ...data, expectedStudents: data.expectedStudents ? Number(data.expectedStudents) : null, emailCode: code.trim() }),
      });
      setExistingRequest(created);
      setCodeStep(null);
      toast.success(t("auth.setup.submittedToast"));
    } catch (error: any) {
      // The request may have arrived although its answer didn't (or was refused as a second one): then it is under review.
      const mine = error?.field ? null : await apiFetch<SchoolRequest | null>("/api/school-requests/mine").catch(() => null);
      if (mine?.status === "pending") {
        setExistingRequest(mine);
        setCodeStep(null);
        toast.success(t("auth.setup.submittedToast"));
      } else if (error?.field === "requestedSlug" || error?.field === "suggestedSchoolName") {
        // A detail to fix: back to the form (the code still works).
        goTo(0);
        form.setError(error.field, { message: error.message });
        toast.error(error.message || t("auth.setup.submitFailed"));
      } else if (error?.code) {
        setCodeError(codeErrorText(error));
      } else {
        toast.error(error.message || t("auth.setup.submitFailed"));
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (requestFailed && existingRequest === undefined && !joiningPending) {
    return (
      <PublicLayout>
        <PaperBackdrop>
          <Container className="max-w-xl py-20 sm:py-28">
            <LoadFailed onRetry={loadRequest} />
          </Container>
        </PaperBackdrop>
      </PublicLayout>
    );
  }

  if (existingRequest === undefined || joiningPending) {
    return (
      <PublicLayout>
        <PaperBackdrop>
          <div className="flex justify-center py-32" role="status" aria-label={t("auth.setup.loading")}>
            <Loader2 className="h-6 w-6 animate-spin text-ink-soft" />
          </div>
        </PaperBackdrop>
      </PublicLayout>
    );
  }

  if (existingRequest && existingRequest.status !== "rejected" && !(wantsAnother && existingRequest.status === "approved")) {
    const pending = existingRequest.status === "pending";
    return (
      <PublicLayout>
        <PaperBackdrop>
          <Container className="max-w-xl py-20 sm:py-28">
            <PaperCard className="p-8 text-center sm:p-12">
              <span
                className={`mx-auto flex h-14 w-14 items-center justify-center rounded-full ${pending ? "bg-gold-fill/15 text-gold-ink" : "bg-verdant/10 text-verdant"}`}
              >
                {pending ? (
                  <Clock className="h-6 w-6" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
                )}
              </span>
              <Eyebrow className="mt-6 justify-center">{pending ? t("auth.setup.received") : t("auth.setup.approved")}</Eyebrow>
              <h1 className="sq-h2 mt-4 text-ink">
                {pending ? t("auth.setup.reviewingTitle") : t("auth.setup.readyTitle")}
              </h1>
              {pending ? (
                <>
                  <p className="mx-auto mt-4 max-w-md leading-relaxed text-ink-soft">
                    {rich(t("auth.setup.reviewingBody", { school: existingRequest.suggestedSchoolName }), {
                      b: (s) => <span className="font-semibold text-ink">{s}</span>,
                    })}
                  </p>
                  {existingRequest.requestedSlug && (
                    <p className="mx-auto mt-4 inline-flex max-w-full items-center gap-2 rounded-full border border-hairline px-4 py-1.5 text-sm text-ink-soft">
                      <span className="truncate">{t("auth.setup.addressPending", { address: `${window.location.host}/${existingRequest.requestedSlug}` })}</span>
                    </p>
                  )}
                  {!existingRequest.emailVerifiedAt && emailVerification.status?.available && emailVerification.status.email && !emailVerification.status.verified && (
                    <div className="mx-auto mt-8 max-w-md rounded-2xl border border-gold-fill/40 bg-gold-fill/10 p-5 text-left" data-testid="request-email-unverified">
                      <p className="font-semibold text-ink">{t("auth.emailVerify.requestTitle")}</p>
                      <p className="mt-1 mb-3 text-sm text-ink-soft">{t("auth.emailVerify.requestBody")}</p>
                      <EmailCodeBox
                        email={emailVerification.status.email}
                        sent={false}
                        testId="request-verify"
                        onVerified={() => {
                          emailVerification.setVerified();
                          setExistingRequest({ ...existingRequest, emailVerifiedAt: new Date().toISOString() });
                        }}
                      />
                    </div>
                  )}
                  {user?.schoolId && (
                    <div className="mt-8">
                      <Link href="/dashboard/admin" className={inlineLink}>
                        {t("auth.setup.backToSchool")}
                      </Link>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <p className="mx-auto mt-4 max-w-md leading-relaxed text-ink-soft">
                    {rich(t("auth.setup.readyBody", { school: existingRequest.suggestedSchoolName }), {
                      b: (s) => <span className="font-semibold text-ink">{s}</span>,
                    })}
                  </p>
                  <ol className="mx-auto mt-8 grid max-w-md gap-2 text-left">
                    {(["branding", "language", "programs", "admissions", "invite"] as const).map((k) => (
                      <li key={k} className="flex items-start gap-3 rounded-xl border border-hairline px-4 py-2.5 text-sm text-ink">
                        <Check className="mt-0.5 h-4 w-4 shrink-0 text-gold-ink" aria-hidden="true" />
                        {t(`auth.setup.next.${k}`)}
                      </li>
                    ))}
                  </ol>
                  <button
                    type="button"
                    onClick={() => (window.location.href = "/dashboard/admin")}
                    className={`${goldCta} mt-8`}
                    data-testid="setup-start"
                  >
                    {t("auth.setup.startSetup")}
                  </button>
                </>
              )}
            </PaperCard>
          </Container>
        </PaperBackdrop>
      </PublicLayout>
    );
  }

  if (!registrationOpen) {
    return (
      <PublicLayout>
        <PaperBackdrop>
          <Container className="max-w-xl py-20 sm:py-28">
            <PaperCard className="p-8 text-center sm:p-12">
              <h1 className="sq-h2 text-ink" data-testid="registration-closed">{t("platform.registrationClosedTitle")}</h1>
              <p className="mx-auto mt-4 max-w-md leading-relaxed text-ink-soft">{platformRefusal("registration_closed")}</p>
              <Link href={user?.schoolId ? "/dashboard/admin" : "/"} className={`${inlineLink} mt-6 inline-flex min-h-11 items-center`}>{t("common.back")}</Link>
            </PaperCard>
          </Container>
        </PaperBackdrop>
      </PublicLayout>
    );
  }

  return (
    <PublicLayout>
      <PaperBackdrop>
        <Container className="grid grid-cols-1 gap-12 py-14 sm:py-20 lg:grid-cols-12 lg:gap-16">
          <div className="lg:col-span-5 lg:pt-4">
            {user?.schoolId && (
              <Link href="/dashboard/admin" className={`${inlineLink} mb-6 inline-flex items-center gap-1.5 text-sm`}>
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                {t("auth.setup.backToSchool")}
              </Link>
            )}
            <Eyebrow>{user?.schoolId ? t("auth.setup.anotherEyebrow") : t("public.cta.createSchool")}</Eyebrow>
            <h1 className="sq-h2 mt-5 text-ink">{user?.schoolId ? t("auth.setup.anotherTitle") : t("auth.setup.title")}</h1>
            <p className="sq-lead mt-5 text-ink-soft">
              {user?.schoolId ? t("auth.setup.anotherLead") : t("auth.setup.lead")}
            </p>
            <ol className="mt-10 space-y-5 border-l border-hairline pl-6">
              {(["send", "review", "setup"] as const).map((step, i) => (
                <li key={step} className="relative">
                  <span className="absolute -left-[33px] top-0.5 flex h-5 w-5 items-center justify-center rounded-full border border-gold-fill bg-paper text-[10px] font-semibold text-gold-ink">
                    {i + 1}
                  </span>
                  <p className="font-semibold text-ink">{t(`auth.setup.steps.${step}.title`)}</p>
                  <p className="text-sm text-ink-soft">{t(`auth.setup.steps.${step}.body`)}</p>
                </li>
              ))}
            </ol>
            {wantedToJoin && (
              <div role="status" className="mt-10 rounded-2xl border border-gold-fill/40 bg-gold-fill/10 p-4 text-sm text-ink" data-testid="apply-instead">
                <p className="font-semibold">{t("auth.setup.applyInsteadTitle")}</p>
                <p className="mt-1 text-ink-soft">{t("auth.setup.applyInsteadBody")}</p>
                <Link href="/onboarding/join" className={`${inlineLink} mt-2 inline-block`}>
                  {t("auth.setup.applyInsteadCta")}
                </Link>
              </div>
            )}
            <p className={`mt-10 text-sm text-ink-soft ${user?.schoolId ? "hidden" : ""}`}>
              {rich(t("auth.setup.joinInstead"), {
                link: (s) => (
                  <Link href="/onboarding/join" className={inlineLink}>
                    {s}
                  </Link>
                ),
              })}
            </p>
          </div>

          <div className="lg:col-span-7">
            {existingRequest?.status === "rejected" && (
              <div
                role="alert"
                className="mb-6 rounded-2xl border border-destructive/30 bg-destructive/10 p-5 text-sm text-destructive"
              >
                <p className="flex items-center gap-1.5 font-semibold">
                  <XCircle className="h-4 w-4" aria-hidden="true" /> {t("auth.setup.rejectedTitle")}
                </p>
                {existingRequest.reviewNotes && <p className="mt-1">{existingRequest.reviewNotes}</p>}
                <p className="mt-1">{t("auth.setup.rejectedBody")}</p>
              </div>
            )}

            <PaperCard className="p-6 sm:p-10">
              {codeStep ? (
                <div ref={codeStepRef} className="space-y-5 scroll-mt-24" data-testid="setup-code-step">
                  <div>
                    <h2 className="font-serif text-2xl text-ink">{t("auth.setup.code.title")}</h2>
                    <p className="mt-2 text-ink-soft">
                      {rich(t("auth.setup.code.sentTo", { email: codeStep.email }), { b: (s) => <strong className="break-all text-ink">{s}</strong> })}
                    </p>
                    <p className="mt-1 text-sm text-ink-soft">{t("auth.setup.code.hint")}</p>
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="setup-code" className={authLabel}>{t("auth.setup.code.label")}</label>
                    <Input
                      id="setup-code"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      placeholder="000000"
                      className={`${authInput} font-mono tracking-[0.4em]`}
                      value={code}
                      onChange={(e) => { setCode(e.target.value.replace(/\D/g, "").slice(0, 6)); setCodeError(""); }}
                      onKeyDown={(e) => { if (e.key === "Enter") void confirmCode(); }}
                      aria-invalid={!!codeError}
                      aria-describedby={codeError ? "setup-code-error" : undefined}
                    />
                    {codeError && (
                      <p id="setup-code-error" role="alert" className="text-sm text-destructive" data-testid="setup-code-error">{codeError}</p>
                    )}
                  </div>
                  <button type="button" className={authSubmit} onClick={() => void confirmCode()} disabled={submitting || code.length !== 6} data-testid="setup-code-confirm">
                    {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                    {t("auth.setup.code.confirm")}
                  </button>
                  <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                    <button
                      type="button"
                      className={`${inlineLink} disabled:cursor-not-allowed disabled:opacity-60`}
                      onClick={() => void sendCode(codeStep.values, true)}
                      disabled={sendingCode || resendWait > 0}
                      data-testid="setup-code-resend"
                    >
                      {resendWait > 0 ? t("auth.setup.code.resendIn", { seconds: resendWait }) : t("auth.setup.code.resend")}
                    </button>
                    <button type="button" className={inlineLink} onClick={() => { goTo(0); setCodeError(""); }} data-testid="setup-code-back">
                      {t("auth.setup.code.back")}
                    </button>
                  </div>
                </div>
              ) : (
              <Form {...form}>
                <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5" noValidate>
                  <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                    <FormField
                      control={form.control}
                      name="name"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className={authLabel}>{t("auth.setup.fullName")}</FormLabel>
                          <FormControl>
                            <Input placeholder={t("auth.setup.fullNamePlaceholder")} autoComplete="name" className={authInput} {...field} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="phone"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className={authLabel}>
                            {t("auth.fields.phone")}{" "}
                            <span className="font-normal text-ink-soft">{t("auth.fields.optional")}</span>
                          </FormLabel>
                          <FormControl>
                            <PhoneInput
                              placeholder={t("auth.fields.phonePlaceholderAlt")}
                              className={authInput}
                              {...field}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <FormField
                    control={form.control}
                    name="suggestedSchoolName"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className={authLabel}>{t("auth.setup.schoolName")}</FormLabel>
                        <FormControl>
                          <Input
                            placeholder={t("auth.setup.schoolNamePlaceholder")}
                            autoComplete="organization"
                            className={authInput}
                            {...field}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="requestedSlug"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className={authLabel}>{t("auth.setup.slug")}</FormLabel>
                        <FormControl>
                          <div className={`${authInput} flex items-center gap-0 overflow-hidden border px-0 focus-within:border-gold-fill focus-within:ring-2 focus-within:ring-gold-fill/30`}>
                            <span className="hidden h-full shrink-0 select-none items-center border-r border-hairline bg-paper px-3 text-sm text-ink-soft sm:flex">
                              {window.location.host}/
                            </span>
                            <input
                              {...field}
                              onChange={(e) => {
                                slugTouched.current = true;
                                field.onChange(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"));
                              }}
                              inputMode="url"
                              autoCapitalize="none"
                              spellCheck={false}
                              aria-label={t("auth.setup.slug")}
                              aria-describedby="slug-status"
                              data-testid="slug-input"
                              className="h-full min-w-0 flex-1 bg-transparent px-4 text-ink outline-none sm:px-3"
                            />
                          </div>
                        </FormControl>
                        <p id="slug-status" aria-live="polite" className="text-xs" data-testid="slug-status">
                          {slugState === "checking" && <span className="text-ink-soft">{t("auth.setup.slugChecking")}</span>}
                          {slugState === "available" && <span className="text-verdant">{t("auth.setup.slugAvailable", { address: `${window.location.host}/${slug}` })}</span>}
                          {slugState === "taken" && <span className="text-destructive">{t("auth.setup.slugTaken")}</span>}
                          {slugState === "reserved" && <span className="text-destructive">{t("auth.setup.slugReserved")}</span>}
                          {slugState === "idle" && <span className="text-ink-soft">{t("auth.setup.slugHint")}</span>}
                        </p>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                    <FormField
                      control={form.control}
                      name="country"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className={authLabel}>
                            {t("auth.setup.country")} <span className="font-normal text-ink-soft">{t("auth.fields.optional")}</span>
                          </FormLabel>
                          <FormControl>
                            <CountrySelect value={field.value} onChange={field.onChange} className={authInput} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="defaultLocale"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className={authLabel}>{t("auth.setup.language")}</FormLabel>
                          <FormControl>
                            <select {...field} className={`${authInput} w-full border`} data-testid="school-language">
                              {SUPPORTED_LANGUAGES.filter((l) => l.ready).map((l) => (
                                <option key={l.code} value={l.code}>
                                  {l.nativeLabel}
                                </option>
                              ))}
                            </select>
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="timeZone"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className={authLabel}>
                            {t("auth.setup.timeZone")} <span className="font-normal text-ink-soft">{t("auth.fields.optional")}</span>
                          </FormLabel>
                          <FormControl>
                            <TimeZoneSelect value={field.value} onChange={field.onChange} className={authInput} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="website"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className={authLabel}>
                            {t("auth.setup.website")} <span className="font-normal text-ink-soft">{t("auth.fields.optional")}</span>
                          </FormLabel>
                          <FormControl>
                            <Input type="url" placeholder="https://" autoComplete="url" className={authInput} {...field} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="expectedStudents"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className={authLabel}>
                            {t("auth.setup.expectedStudents")} <span className="font-normal text-ink-soft">{t("auth.fields.optional")}</span>
                          </FormLabel>
                          <FormControl>
                            <Input inputMode="numeric" placeholder={t("auth.setup.expectedPlaceholder")} className={authInput} {...field} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <FormField
                    control={form.control}
                    name="reason"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className={authLabel}>
                          {t("auth.setup.purpose")}{" "}
                          <span className="font-normal text-ink-soft">{t("auth.fields.optional")}</span>
                        </FormLabel>
                        <FormControl>
                          <Textarea
                            placeholder={t("auth.setup.purposePlaceholder")}
                            rows={4}
                            className={`${authInput} h-auto min-h-[7.5rem] py-3`}
                            {...field}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <div className="pt-2">
                    <button type="submit" className={authSubmit} disabled={submitting || sendingCode} data-testid="setup-submit">
                      {(submitting || sendingCode) && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      {t("auth.setup.submit")}
                    </button>
                  </div>
                </form>
              </Form>
              )}
            </PaperCard>
          </div>
        </Container>
      </PaperBackdrop>
    </PublicLayout>
  );
}
