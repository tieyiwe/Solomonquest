import { useState, useEffect } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useKeptForm } from "@/lib/keptState";
import { supabase } from "@/lib/supabase";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Loader2, ArrowLeft, MailCheck } from "lucide-react";
import { AuthShell, AuthHeading, authInput, authLabel, authSubmit } from "@/components/public/AuthShell";
import { inlineLink } from "@/components/public/Primitives";
import { useAuth } from "@/contexts/AuthContext";
import { clearImpersonationState } from "@/lib/impersonation";
import { clearViewState } from "@/lib/viewOnly";
import { forgetHelping } from "@/lib/helpSession";
import { rich } from "@/components/public/RichText";
import { getLocale, t } from "@/i18n";
import { authErrorMessage } from "./authErrors";
import { safeRedirectPath } from "@/lib/roleHome";

// Built at render so validation messages are in the current language.
const makeLoginSchema = () =>
  z.object({
    email: z.string().email(t("auth.validation.email")),
    password: z.string().min(6, t("auth.validation.passwordMin", { count: 6 })),
  });

const makeResetSchema = () =>
  z.object({
    email: z.string().email(t("auth.validation.email")),
  });

type LoginFormValues = z.infer<ReturnType<typeof makeLoginSchema>>;
type ResetFormValues = z.infer<ReturnType<typeof makeResetSchema>>;

export default function Login() {
  const [isLoading, setIsLoading] = useState(false);
  // ?redirect=/path (or ?next=) sends the person there after signing in
  // (same site only); ?reset=1 opens "Forgot password?" straight away (the
  // "get a new link" button in the admission email); ?email= pre-fills.
  const search = useSearch();
  const params = new URLSearchParams(search);
  const redirectTo = safeRedirectPath(params.get("redirect") ?? params.get("next"));
  const presetEmail = (params.get("email") ?? "").slice(0, 254);
  const [showReset, setShowReset] = useState(params.get("reset") === "1");
  const [resetSent, setResetSent] = useState(false);
  const [_, setLocation] = useLocation();
  const { user, signOut, suspendedSchoolMessage } = useAuth();
  const [suspensionNotice, setSuspensionNotice] = useState<string | null>(null);

  // The user is still technically signed in to Supabase (a stale, still-valid
  // session) but their profile fetch keeps 403ing because their school was
  // suspended — sign them out cleanly so they land on a normal login form
  // instead of bouncing here forever, while still showing them why.
  useEffect(() => {
    if (suspendedSchoolMessage) {
      setSuspensionNotice(suspendedSchoolMessage);
      signOut();
    }
  }, [suspendedSchoolMessage, signOut]);

  useEffect(() => {
    if (!user) return;
    if (redirectTo) {
      setLocation(redirectTo);
    } else if (user.role === "platform_supervisor") {
      setLocation("/super_admin");
    } else if (user.role === "admin" || user.role === "super_admin") {
      setLocation("/dashboard/admin");
    } else if (user.role === "teacher") {
      setLocation("/dashboard/teacher");
    } else if (user.role === "student" || user.role === "staff") {
      setLocation("/dashboard/student");
    } else if (user.role === "parent") {
      setLocation("/dashboard/parent");
    } else {
      setLocation("/onboarding/setup");
    }
  }, [user, setLocation, redirectTo]);

  const form = useForm<LoginFormValues>({
    resolver: zodResolver(makeLoginSchema()),
    defaultValues: { email: presetEmail, password: "" },
  });
  useKeptForm("login:form", form);

  const resetForm = useForm<ResetFormValues>({
    resolver: zodResolver(makeResetSchema()),
    defaultValues: { email: presetEmail },
  });

  function redirectByRole(role: string | null | undefined) {
    if (redirectTo) {
      setLocation(redirectTo);
    } else if (role === "platform_supervisor") {
      setLocation("/super_admin");
    } else if (role === "admin" || role === "super_admin") {
      setLocation("/dashboard/admin");
    } else if (role === "teacher") {
      setLocation("/dashboard/teacher");
    } else if (role === "student" || role === "staff") {
      setLocation("/dashboard/student");
    } else if (role === "parent") {
      setLocation("/dashboard/parent");
    } else {
      setLocation("/onboarding/setup");
    }
  }

  async function onSubmit(data: LoginFormValues) {
    setIsLoading(true);
    try {
      const { data: authData, error } = await supabase.auth.signInWithPassword({
        email: data.email,
        password: data.password,
      });

      if (error) throw error;

      // A fresh login always takes over as this account, regardless of
      // whatever "View As" / Test Mode state a previous session on this
      // browser left behind (e.g. the tab was closed mid-impersonation
      // instead of clicking "Return to My Account").
      clearImpersonationState();
      clearViewState();
      forgetHelping();

      try {
        const token = authData.session?.access_token;
        const res = await fetch("/api/auth/me", {
          headers: { Authorization: `Bearer ${token}` },
        });
        const isJson = (res.headers.get("content-type") ?? "").includes("application/json");
        if (res.ok && isJson) {
          const profile = await res.json();
          toast.success(t("auth.login.welcomeToast"));
          redirectByRole(profile?.role);
          return;
        }
        // Signed in with Supabase, but our server couldn't load the account:
        // say so (with the code) instead of a misleading "success".
        const body = isJson ? await res.json().catch(() => null) : null;
        const detail = (body as { error?: string } | null)?.error ?? (isJson ? res.statusText : "no API response");
        toast.error(t("auth.login.profileFailed", { code: `${res.status} ${detail}`.trim() }), { duration: 15000 });
        return;
      } catch {
        toast.error(t("auth.login.profileFailed", { code: "network" }), { duration: 15000 });
        return;
      }
    } catch (error: unknown) {
      toast.error(authErrorMessage(error, t("auth.login.failed")));
    } finally {
      setIsLoading(false);
    }
  }

  async function onResetSubmit(data: ResetFormValues) {
    setIsLoading(true);
    try {
      // Sent by our own server, with the mail settings every other e-mail uses.
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: data.email, next: redirectTo ?? undefined, locale: getLocale() }),
      });
      if (!res.ok) {
        toast.error(t(res.status === 429 ? "auth.errors.rateLimited" : "auth.login.resetFailed"));
        return;
      }
      setResetSent(true);
    } catch (error: unknown) {
      toast.error(authErrorMessage(error, t("auth.login.resetFailed")));
    } finally {
      setIsLoading(false);
    }
  }

  const backToSignIn = () => {
    setShowReset(false);
    setResetSent(false);
    resetForm.reset();
  };

  return (
    <AuthShell>
      {showReset ? (
        /* ── Forgot password view ── */
        <>
          <button
            type="button"
            onClick={backToSignIn}
            className="-ml-3 mb-6 inline-flex min-h-11 py-2 text-center items-center gap-1.5 rounded-full px-3 text-sm text-ink-soft transition-colors hover:text-ink"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            {t("auth.backToSignIn")}
          </button>
          <AuthHeading eyebrow={t("auth.accountHelp")} title={t("auth.login.resetTitle")}>
            {t("auth.login.resetLead")}
          </AuthHeading>

          {resetSent ? (
            <div role="status" className="rounded-2xl border border-hairline bg-paper-card p-6">
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-verdant/10 text-verdant">
                <MailCheck className="h-5 w-5" aria-hidden="true" />
              </span>
              <p className="mt-4 font-serif text-2xl font-semibold text-ink">{t("auth.login.checkEmail")}</p>
              <p className="mt-2 text-sm leading-relaxed text-ink-soft">
                {rich(t("auth.login.resetSent", { email: resetForm.getValues("email") }), {
                  b: (s) => <strong className="font-semibold text-ink">{s}</strong>,
                })}
              </p>
              <button type="button" onClick={backToSignIn} className={`${authSubmit} mt-6`}>
                {t("auth.login.returnToSignIn")}
              </button>
            </div>
          ) : (
            <Form {...resetForm}>
              <form onSubmit={resetForm.handleSubmit(onResetSubmit)} className="space-y-6" noValidate>
                <FormField
                  control={resetForm.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className={authLabel}>{t("auth.fields.emailAddress")}</FormLabel>
                      <FormControl>
                        <Input
                          placeholder={t("auth.fields.emailPlaceholder")}
                          type="email"
                          autoComplete="email"
                          className={authInput}
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <button type="submit" className={authSubmit} disabled={isLoading}>
                  {isLoading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  {t("auth.login.sendResetLink")}
                </button>
              </form>
            </Form>
          )}
        </>
      ) : (
        /* ── Sign in view ── */
        <>
          <AuthHeading eyebrow={t("auth.login.eyebrow")} title={t("auth.login.title")}>
            {t("auth.login.lead")}
          </AuthHeading>

          {suspensionNotice && (
            <div
              role="alert"
              className="mb-6 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
            >
              {suspensionNotice}
            </div>
          )}

          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5" noValidate>
              <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className={authLabel}>{t("auth.fields.email")}</FormLabel>
                    <FormControl>
                      <Input
                        placeholder={t("auth.fields.emailPlaceholder")}
                        type="email"
                        autoComplete="email"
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
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <div className="flex items-center justify-between">
                      <FormLabel className={authLabel}>{t("auth.fields.password")}</FormLabel>
                      <button
                        type="button"
                        onClick={() => setShowReset(true)}
                        className="-my-2 -mr-2 inline-flex min-h-11 py-2 text-center items-center rounded-full px-2 text-sm font-medium text-gold-ink underline-offset-4 hover:underline"
                      >
                        {t("auth.login.forgot")}
                      </button>
                    </div>
                    <FormControl>
                      <Input
                        placeholder={t("auth.fields.yourPassword")}
                        type="password"
                        autoComplete="current-password"
                        className={authInput}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="pt-2">
                <button type="submit" className={authSubmit} disabled={isLoading}>
                  {isLoading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  {t("auth.login.submit")}
                </button>
              </div>
            </form>
          </Form>

          <div className="mt-8 border-t border-hairline pt-6 text-sm text-ink-soft">
            <p>
              {rich(t("auth.login.newHere"), {
                link: (s) => (
                  <Link href={redirectTo ? `/auth/register?next=${encodeURIComponent(redirectTo)}` : "/auth/register"} className={inlineLink}>
                    {s}
                  </Link>
                ),
              })}
            </p>
            <p className="mt-2">{t("auth.login.haveInvite")}</p>
          </div>
        </>
      )}
    </AuthShell>
  );
}
