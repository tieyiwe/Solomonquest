import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { CheckCircle2, Clock, Loader2, XCircle } from "lucide-react";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { Container, Eyebrow, PaperBackdrop, PaperCard, goldCta, inlineLink } from "@/components/public/Primitives";
import { authInput, authLabel, authSubmit } from "@/components/public/AuthShell";
import { supabase } from "@/lib/supabase";
import { Link, useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey } from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { acceptInvite, joinSchool, PENDING_INVITE_KEY, PENDING_SCHOOL_KEY } from "@/lib/joinSchool";
import { dashboardPathForRole } from "@/lib/roleHome";
import { rich } from "@/components/public/RichText";
import { t } from "@/i18n";

// Built at render so validation messages are in the current language.
const makeRequestSchema = () =>
  z.object({
    name: z.string().min(2, t("auth.setup.nameRequired")),
    phone: z.string().optional(),
    suggestedSchoolName: z.string().min(2, t("auth.setup.schoolNameRequired")),
    reason: z.string().optional(),
  });

type RequestFormValues = z.infer<ReturnType<typeof makeRequestSchema>>;

interface SchoolRequest {
  id: string;
  status: "pending" | "approved" | "rejected";
  suggestedSchoolName: string;
  reviewNotes: string | null;
  createdAt: string;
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
    throw new Error((err as any).error ?? (err as any).message ?? `Request failed: ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export default function OnboardingSetup() {
  const [existingRequest, setExistingRequest] = useState<SchoolRequest | null | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);
  const [joiningPending, setJoiningPending] = useState(false);
  const { user, session } = useAuth();
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();

  useEffect(() => {
    apiFetch<SchoolRequest | null>("/api/school-requests/mine")
      .then(setExistingRequest)
      .catch(() => setExistingRequest(null));
  }, []);

  // A student who signed up from "Join a school" with email confirmation on
  // gets no session at sign-up time, so the join couldn't happen then.
  // Register stashed the school in user_metadata; finish the join here,
  // which is where a school-less account lands after logging in.
  const meta = session?.user?.user_metadata as Record<string, unknown> | undefined;
  const pendingSchoolId = meta?.[PENDING_SCHOOL_KEY];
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

  useEffect(() => {
    if (typeof pendingInvite === "string" && pendingInvite) return; // invite wins
    if (typeof pendingSchoolId !== "string" || !pendingSchoolId || user?.schoolId) return;
    let cancelled = false;
    setJoiningPending(true);
    joinSchool(pendingSchoolId)
      .then(async (err) => {
        if (cancelled) return;
        if (err) {
          toast.error(err);
          setJoiningPending(false);
          return;
        }
        await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
        toast.success(t("auth.setup.joined"));
        setLocation("/dashboard/student");
      })
      .catch(() => !cancelled && setJoiningPending(false));
    return () => {
      cancelled = true;
    };
  }, [pendingSchoolId, pendingInvite, user?.schoolId, queryClient, setLocation]);

  const form = useForm<RequestFormValues>({
    resolver: zodResolver(makeRequestSchema()),
    defaultValues: { name: "", phone: "", suggestedSchoolName: "", reason: "" },
  });

  async function onSubmit(data: RequestFormValues) {
    setSubmitting(true);
    try {
      const created = await apiFetch<SchoolRequest>("/api/school-requests", {
        method: "POST",
        body: JSON.stringify(data),
      });
      setExistingRequest(created);
      toast.success(t("auth.setup.submittedToast"));
    } catch (error: any) {
      toast.error(error.message || t("auth.setup.submitFailed"));
    } finally {
      setSubmitting(false);
    }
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

  if (existingRequest && existingRequest.status !== "rejected") {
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
                <p className="mx-auto mt-4 max-w-md leading-relaxed text-ink-soft">
                  {rich(t("auth.setup.reviewingBody", { school: existingRequest.suggestedSchoolName }), {
                    b: (s) => <span className="font-semibold text-ink">{s}</span>,
                  })}
                </p>
              ) : (
                <>
                  <p className="mx-auto mt-4 max-w-md leading-relaxed text-ink-soft">
                    {rich(t("auth.setup.readyBody", { school: existingRequest.suggestedSchoolName }), {
                      b: (s) => <span className="font-semibold text-ink">{s}</span>,
                    })}
                  </p>
                  <button
                    type="button"
                    onClick={() => (window.location.href = "/dashboard/admin")}
                    className={`${goldCta} mt-8`}
                  >
                    {t("public.cta.goToDashboard")}
                  </button>
                </>
              )}
            </PaperCard>
          </Container>
        </PaperBackdrop>
      </PublicLayout>
    );
  }

  return (
    <PublicLayout>
      <PaperBackdrop>
        <Container className="grid gap-12 py-14 sm:py-20 lg:grid-cols-12 lg:gap-16">
          <div className="lg:col-span-5 lg:pt-4">
            <Eyebrow>{t("public.cta.createSchool")}</Eyebrow>
            <h1 className="sq-h2 mt-5 text-ink">{t("auth.setup.title")}</h1>
            <p className="sq-lead mt-5 text-ink-soft">
              {t("auth.setup.lead")}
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
            <p className="mt-10 text-sm text-ink-soft">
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
              <Form {...form}>
                <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5" noValidate>
                  <div className="grid gap-5 sm:grid-cols-2">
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
                            <Input
                              type="tel"
                              placeholder={t("auth.fields.phonePlaceholderAlt")}
                              autoComplete="tel"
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
                    <button type="submit" className={authSubmit} disabled={submitting}>
                      {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      {t("auth.setup.submit")}
                    </button>
                  </div>
                </form>
              </Form>
            </PaperCard>
          </div>
        </Container>
      </PaperBackdrop>
    </PublicLayout>
  );
}
